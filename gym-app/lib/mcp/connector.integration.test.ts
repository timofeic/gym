import { describe, it, expect, beforeAll } from 'vitest'
import { execSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { signSupabaseToken } from '@/lib/native/tokens'
import {
  approve, authorizationServerMetadata, checkAuthorizeRequest, deny, handleRegister, handleRevoke, handleToken,
  protectedResourceMetadata, signConsent, verifyConsent,
} from './oauth'
import { handleDeleteConnection, handleListConnections, handleMcp, type McpDeps } from './handler'
import { supabaseOAuthStore } from './store'

// The whole connector, end to end, against a local database
// (scripts/localdb/localdb.sh start). Skipped when it isn't running.
// Each run makes two fresh people, so results don't depend on seed data.

function localEnv(): Record<string, string> | null {
  try {
    const text = readFileSync(path.resolve(__dirname, '../../.localdb/env'), 'utf8')
    const env: Record<string, string> = {}
    for (const line of text.split('\n')) {
      const m = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim())
      if (m) env[m[1]] = m[2]
    }
    execSync(`curl -sf -o /dev/null ${env.API_URL}/rest/v1/`)
    return env
  } catch {
    return null
  }
}

const env = localEnv()
const ORIGIN = 'https://gym.test'
const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback'
const TZ = 'Australia/Melbourne'

let deps: McpDeps

const b64url = (b: Buffer) => b.toString('base64url')
function pkce() {
  const verifier = b64url(randomBytes(32))
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) }
}

async function newUser(label: string) {
  const admin = createClient(env!.API_URL, env!.SERVICE_ROLE_KEY, { db: { schema: 'next_auth' }, auth: { persistSession: false } })
  const email = `${label}-${randomBytes(4).toString('hex')}@example.test`
  const { data, error } = await admin.from('users').insert({ email, name: label }).select('id').single()
  if (error) throw error
  return { id: data.id as string, email }
}

async function register(body: Record<string, unknown> = { client_name: 'Claude', redirect_uris: [CLAUDE_CALLBACK] }) {
  const res = await handleRegister(new Request(`${ORIGIN}/oauth/register`, { method: 'POST', body: JSON.stringify(body) }), deps)
  return { status: res.status, body: await res.json() }
}

const form = (fields: Record<string, string>) =>
  new Request(`${ORIGIN}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  })

function authorizeQuery(clientId: string, challenge: string, extra: Record<string, string> = {}) {
  return new URLSearchParams({
    client_id: clientId, redirect_uri: CLAUDE_CALLBACK, response_type: 'code', state: 'st4te',
    code_challenge: challenge, code_challenge_method: 'S256', resource: `${ORIGIN}/api/mcp`, scope: 'gym', ...extra,
  })
}

/** Runs the whole OAuth dance for a person and returns their tokens. */
async function connect(userId: string, tz = TZ, d: McpDeps = deps) {
  const { body: client } = await register()
  const { verifier, challenge } = pkce()
  const check = await checkAuthorizeRequest(authorizeQuery(client.client_id, challenge), deps)
  if (!check.ok) throw new Error('authorize check failed')
  const back = new URL(await approve(check.params, userId, tz, d))
  const res = await handleToken(form({
    grant_type: 'authorization_code', code: back.searchParams.get('code')!, code_verifier: verifier,
    client_id: client.client_id, redirect_uri: CLAUDE_CALLBACK, resource: `${ORIGIN}/api/mcp`,
  }), d)
  expect(res.status).toBe(200)
  return { clientId: client.client_id as string, ...(await res.json()) as { access_token: string; refresh_token: string } }
}

let rpcId = 0
async function mcp(token: string | null, method: string, params: Record<string, unknown> = {}, d: McpDeps = deps) {
  const res = await handleMcp(new Request(`${ORIGIN}/api/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  }), d)
  return { status: res.status, headers: res.headers, body: res.status === 200 ? await res.json() : await res.text() }
}

async function call(token: string, name: string, args: Record<string, unknown> = {}, d: McpDeps = deps) {
  const { status, body } = await mcp(token, 'tools/call', { name, arguments: args }, d)
  expect(status).toBe(200)
  const result = body.result
  return { text: result.content[0].text as string, data: result.structuredContent, isError: !!result.isError }
}

describe.skipIf(!env)('gym connector against local Supabase', () => {
  beforeAll(() => {
    deps = {
      config: {
        origin: ORIGIN,
        formSecret: 'test-form-secret',
        fetchClientMetadata: async url => {
          if (url === 'https://client.example.com/oauth/client.json') {
            return { client_id: url, client_name: 'Example CIMD client', redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: 'none' }
          }
          if (url === 'https://evil.example.com/client.json') return { client_id: 'https://someone-else.example.com/client.json', redirect_uris: [CLAUDE_CALLBACK] }
          throw new Error('not found')
        },
      },
      store: supabaseOAuthStore(env!.API_URL, env!.SERVICE_ROLE_KEY),
      supabase: { url: env!.API_URL, anonKey: env!.ANON_KEY, jwtSecret: env!.JWT_SECRET },
    }
  })

  describe('discovery', () => {
    it('publishes protected resource and authorisation server metadata', () => {
      const prm = protectedResourceMetadata(ORIGIN)
      expect(prm.resource).toBe(`${ORIGIN}/api/mcp`)
      expect(prm.authorization_servers).toEqual([ORIGIN])
      const as = authorizationServerMetadata(ORIGIN)
      expect(as.issuer).toBe(ORIGIN)
      expect(as.code_challenge_methods_supported).toEqual(['S256'])
      expect(as.registration_endpoint).toBe(`${ORIGIN}/oauth/register`)
      expect(as.client_id_metadata_document_supported).toBe(true)
      expect(as.token_endpoint_auth_methods_supported).toContain('none')
      expect(as.authorization_response_iss_parameter_supported).toBe(true)
    })

    it('answers an MCP call without a token with 401 and a pointer to the metadata', async () => {
      const res = await mcp(null, 'tools/list')
      expect(res.status).toBe(401)
      const challenge = res.headers.get('www-authenticate')!
      expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`)
      expect(challenge).toContain('scope="gym"')
      expect((await mcp('gym_at_made_up', 'tools/list')).status).toBe(401)
    })
  })

  describe('OAuth', () => {
    it('registers clients with https redirects only', async () => {
      expect((await register({ client_name: 'Bad', redirect_uris: ['http://evil.example.com/cb'] })).status).toBe(400)
      expect((await register({ client_name: 'No URIs' })).status).toBe(400)
      const ok = await register()
      expect(ok.status).toBe(201)
      expect(ok.body.token_endpoint_auth_method).toBe('none')
      expect(ok.body.client_secret).toBeUndefined()
      const confidential = await register({ client_name: 'Secret', redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: 'client_secret_post' })
      expect(confidential.body.client_secret).toMatch(/^gym_cs_/)
    })

    it('refuses bad authorisation requests, with the issuer on every error redirect', async () => {
      const { body: client } = await register()
      const { challenge } = pkce()
      const wrongRedirect = await checkAuthorizeRequest(authorizeQuery(client.client_id, challenge, { redirect_uri: 'https://evil.example.com/cb' }), deps)
      expect(wrongRedirect).toMatchObject({ ok: false, message: expect.any(String) })
      const unknown = await checkAuthorizeRequest(authorizeQuery('nope', challenge), deps)
      expect(unknown).toMatchObject({ ok: false, message: expect.any(String) })

      const noPkce = await checkAuthorizeRequest(authorizeQuery(client.client_id, challenge, { code_challenge_method: 'plain' }), deps)
      expect(noPkce.ok).toBe(false)
      const back = new URL((noPkce as { redirect: string }).redirect)
      expect(back.origin + back.pathname).toBe(CLAUDE_CALLBACK)
      expect(back.searchParams.get('error')).toBe('invalid_request')
      expect(back.searchParams.get('state')).toBe('st4te')
      expect(back.searchParams.get('iss')).toBe(ORIGIN)

      const wrongResource = await checkAuthorizeRequest(authorizeQuery(client.client_id, challenge, { resource: 'https://other.example.com/mcp' }), deps)
      expect(new URL((wrongResource as { redirect: string }).redirect).searchParams.get('error')).toBe('invalid_target')
    })

    it('says no cleanly when the person cancels', async () => {
      const { body: client } = await register()
      const check = await checkAuthorizeRequest(authorizeQuery(client.client_id, pkce().challenge), deps)
      if (!check.ok) throw new Error('expected ok')
      const back = new URL(deny(check.params, deps))
      expect(back.searchParams.get('error')).toBe('access_denied')
      expect(back.searchParams.get('iss')).toBe(ORIGIN)
    })

    it('signs the consent form to the signed-in person', async () => {
      const { body: client } = await register()
      const check = await checkAuthorizeRequest(authorizeQuery(client.client_id, pkce().challenge), deps)
      if (!check.ok) throw new Error('expected ok')
      const exp = Math.floor(Date.now() / 1000) + 60
      const token = signConsent(check.params, 'person-a', 's3cret', exp)
      expect(verifyConsent(token, 'person-a', 's3cret', Date.now())).toEqual(check.params)
      expect(verifyConsent(token, 'person-b', 's3cret', Date.now())).toBeNull()
      expect(verifyConsent(token, 'person-a', 'other', Date.now())).toBeNull()
      expect(verifyConsent(token, 'person-a', 's3cret', (exp + 1) * 1000)).toBeNull()
    })

    it('checks PKCE, and a reused code cuts off the connection it made', async () => {
      const user = await newUser('pkce')
      const { body: client } = await register()
      const { verifier, challenge } = pkce()
      const check = await checkAuthorizeRequest(authorizeQuery(client.client_id, challenge), deps)
      if (!check.ok) throw new Error('expected ok')
      const code = new URL(await approve(check.params, user.id, TZ, deps)).searchParams.get('code')!
      const base = { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: CLAUDE_CALLBACK }

      const wrong = await handleToken(form({ ...base, code_verifier: pkce().verifier }), deps)
      expect(wrong.status).toBe(400)
      expect((await wrong.json()).error).toBe('invalid_grant')

      // The failed try used the code up, so start again.
      const second = await checkAuthorizeRequest(authorizeQuery(client.client_id, challenge), deps)
      if (!second.ok) throw new Error('expected ok')
      const code2 = new URL(await approve(second.params, user.id, TZ, deps)).searchParams.get('code')!
      const good = await handleToken(form({ ...base, code: code2, code_verifier: verifier }), deps)
      expect(good.status).toBe(200)
      const tokens = await good.json()
      expect(tokens.token_type).toBe('Bearer')
      expect(tokens.expires_in).toBe(3600)
      expect((await mcp(tokens.access_token, 'tools/list')).status).toBe(200)

      const replay = await handleToken(form({ ...base, code: code2, code_verifier: verifier }), deps)
      expect(replay.status).toBe(400)
      expect((await mcp(tokens.access_token, 'tools/list')).status).toBe(401)
    })

    it('needs the secret for clients that registered with one', async () => {
      const user = await newUser('secret')
      const { body: client } = await register({ client_name: 'Secret', redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: 'client_secret_basic' })
      const { verifier, challenge } = pkce()
      const check = await checkAuthorizeRequest(authorizeQuery(client.client_id, challenge), deps)
      if (!check.ok) throw new Error('expected ok')
      const code = new URL(await approve(check.params, user.id, TZ, deps)).searchParams.get('code')!
      const fields = { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: CLAUDE_CALLBACK }
      const noSecret = await handleToken(form({ ...fields, client_id: client.client_id }), deps)
      expect(noSecret.status).toBe(401)
      const req = form(fields)
      req.headers.set('authorization', `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString('base64')}`)
      expect((await handleToken(req, deps)).status).toBe(200)
    })

    it('rotates refresh tokens: the new one works, the old one does not', async () => {
      const user = await newUser('refresh')
      const first = await connect(user.id)
      const res = await handleToken(form({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: first.clientId }), deps)
      expect(res.status).toBe(200)
      const next = await res.json()
      expect(next.refresh_token).not.toBe(first.refresh_token)
      expect((await mcp(next.access_token, 'tools/list')).status).toBe(200)
      const again = await handleToken(form({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: first.clientId }), deps)
      expect(again.status).toBe(400)
      expect((await again.json()).error).toBe('invalid_grant')
    })

    it('accepts clients identified by a metadata document URL (CIMD)', async () => {
      const user = await newUser('cimd')
      const { verifier, challenge } = pkce()
      const clientId = 'https://client.example.com/oauth/client.json'
      const check = await checkAuthorizeRequest(authorizeQuery(clientId, challenge), deps)
      if (!check.ok) throw new Error('expected ok')
      expect(check.client.client_name).toBe('Example CIMD client')
      const code = new URL(await approve(check.params, user.id, TZ, deps)).searchParams.get('code')!
      const res = await handleToken(form({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: CLAUDE_CALLBACK }), deps)
      expect(res.status).toBe(200)
      // A document whose client_id doesn't match its own URL is refused.
      const evil = await checkAuthorizeRequest(authorizeQuery('https://evil.example.com/client.json', challenge), deps)
      expect(evil.ok).toBe(false)
    })
  })

  describe('tools', () => {
    let alice: { id: string }
    let token: string

    beforeAll(async () => {
      alice = await newUser('alice')
      token = (await connect(alice.id)).access_token
    })

    it('lists every tool with a title and the right hints', async () => {
      const { body } = await mcp(token, 'tools/list')
      const tools = body.result.tools as { name: string; title?: string; annotations: Record<string, unknown> }[]
      const byName = Object.fromEntries(tools.map(t => [t.name, t]))
      expect(Object.keys(byName).sort()).toEqual([
        'add_category', 'add_exercise', 'change_workout_date', 'delete_goal', 'delete_meal', 'delete_measurement', 'delete_workout', 'exercise_history',
        'goal_progress', 'list_categories', 'list_exercises', 'list_goals', 'log_meal', 'log_measurement', 'log_workout', 'meals_on_date', 'measurements',
        'merge_workouts', 'nutrition_summary', 'recent_workouts', 'remove_workout_entry', 'set_goal', 'set_nutrition_targets', 'suggest_next_weight',
        'update_exercise', 'update_goal', 'update_meal', 'update_measurement', 'update_workout_entry', 'weekly_sets_per_muscle', 'workouts_on_date',
      ])
      for (const t of tools) {
        expect(t.title, t.name).toBeTruthy()
        expect(t.annotations.title, t.name).toBeTruthy()
        expect(typeof t.annotations.readOnlyHint, t.name).toBe('boolean')
        expect(typeof t.annotations.destructiveHint, t.name).toBe('boolean')
        expect(t.annotations.openWorldHint, t.name).toBe(false)
      }
      for (const n of ['list_exercises', 'recent_workouts', 'workouts_on_date', 'exercise_history', 'weekly_sets_per_muscle', 'suggest_next_weight', 'list_categories', 'list_goals', 'measurements', 'goal_progress']) {
        expect(byName[n].annotations.readOnlyHint, n).toBe(true)
      }
      for (const n of ['log_workout', 'add_exercise', 'add_category', 'set_goal', 'log_measurement']) {
        expect(byName[n].annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false })
      }
      for (const n of ['update_exercise', 'update_workout_entry', 'remove_workout_entry', 'change_workout_date', 'delete_workout', 'merge_workouts', 'update_goal', 'delete_goal', 'update_measurement', 'delete_measurement']) {
        expect(byName[n].annotations, n).toMatchObject({ readOnlyHint: false, destructiveHint: true })
      }
    })

    it('starts empty for a new person', async () => {
      expect((await call(token, 'recent_workouts')).text).toBe('No workouts logged yet.')
      expect((await call(token, 'weekly_sets_per_muscle')).text).toMatch(/^No sets logged since Sunday/)
    })

    it('lists exercises and categories', async () => {
      const all = await call(token, 'list_exercises')
      expect(all.text).toContain('Bench Press')
      expect(all.data.exercises.find((e: { name: string }) => e.name === 'Bench Press').kind).toBe('built-in')
      const legs = await call(token, 'list_exercises', { category: 'legs' })
      expect(legs.text).toContain('Back Squat')
      expect(legs.text).not.toContain('Bench Press')
      expect((await call(token, 'list_categories')).data.categories).toEqual(expect.arrayContaining(['Chest', 'Legs']))
    })

    it('refuses entries outside the limits and saves nothing', async () => {
      const r = await call(token, 'log_workout', { entries: [
        { exercise: 'bench', sets: 11, reps: 8, weight: 60 },
        { exercise: 'squat', sets: 3, reps: 0, weight: 501 },
      ] })
      expect(r.isError).toBe(true)
      expect(r.text).toContain('Not saved')
      expect(r.text).toContain('sets must be between 1 and 10')
      expect(r.text).toContain('reps must be between 1 and 100')
      expect(r.text).toContain('weight must be between 0 and 500 kg')
      expect((await call(token, 'recent_workouts')).text).toBe('No workouts logged yet.')
      // The input schema rejects fractional sets before the tool runs.
      const frac = await mcp(token, 'tools/call', { name: 'log_workout', arguments: { entries: [{ exercise: 'bench', sets: 2.5, reps: 8, weight: 60 }] } })
      expect(frac.body.result?.isError ?? !!frac.body.error).toBe(true)
    })

    it('asks which one when a name is unclear, and saves nothing', async () => {
      const r = await call(token, 'log_workout', { entries: [{ exercise: 'zercher carry', sets: 3, reps: 8, weight: 60 }] })
      expect(r.isError).toBe(true)
      expect(r.text).toContain("isn't in the library")
    })

    it('logs "bench 3 sets of 8 at 60" with a loose name', async () => {
      const r = await call(token, 'log_workout', { entries: [{ exercise: 'bench', sets: 3, reps: 8, weight: 60 }] })
      expect(r.isError).toBe(false)
      expect(r.text).toMatch(/^Saved a new workout for today \(\d{4}-\d{2}-\d{2}\): Bench Press, 3 sets of 8 at 60 kg\.\n  ids: workout [0-9a-f-]{36}$/)
      const recent = await call(token, 'recent_workouts', { limit: 1 })
      expect(recent.text).toContain('Bench Press, 3 sets of 8 at 60 kg')
      expect(recent.data.workouts[0].exercises).toEqual([{ entryId: expect.any(String), name: 'Bench Press', sets: 3, reps: 8, weightKg: 60 }])
    })

    // Its own person and a fixed clock, so no other workout (like today's bench,
    // saved at the real time) can land in the day being checked. Melbourne is
    // UTC+11 in November; Monday 16 Nov 2026 is the "last Monday" for most clocks.
    it.each([
      ['Mon 16 Nov 23:30', '2026-11-16T23:30:00+11:00', '2026-11-09'],
      ['Tue 17 Nov 00:30', '2026-11-17T00:30:00+11:00', '2026-11-16'],
      ['Tue 17 Nov 06:00', '2026-11-17T06:00:00+11:00', '2026-11-16'],
      ['Tue 17 Nov 10:00', '2026-11-17T10:00:00+11:00', '2026-11-16'],
      ['Tue 17 Nov 15:00', '2026-11-17T15:00:00+11:00', '2026-11-16'],
      ['Tue 17 Nov 21:30', '2026-11-17T21:30:00+11:00', '2026-11-16'],
      ['Tue 17 Nov 23:59', '2026-11-17T23:59:00+11:00', '2026-11-16'],
      ['Wed 18 Nov 08:00', '2026-11-18T08:00:00+11:00', '2026-11-16'],
      ['Sun 22 Nov 18:00', '2026-11-22T18:00:00+11:00', '2026-11-16'],
    ])('logs on a past day and finds it by day name in the person’s timezone (clock %s)', async (_label, clock, monday) => {
      const fixed: McpDeps = { ...deps, now: () => new Date(clock) }
      const person = await newUser('tz')
      const t = (await connect(person.id, TZ, fixed)).access_token
      const at = (name: string, args: Record<string, unknown> = {}) => call(t, name, args, fixed)

      const r = await at('log_workout', { entries: [{ exercise: 'squats', sets: 5, reps: 5, weight: 100 }], date: 'last monday' })
      expect(r.isError).toBe(false)
      expect(r.data.date).toBe(monday)
      const onMonday = await at('workouts_on_date', { date: 'monday' })
      expect(onMonday.data.date).toBe(monday)
      expect(onMonday.text).toContain('Back Squat, 5 sets of 5 at 100 kg')
      expect((await at('workouts_on_date', { date: monday })).text).toContain('Back Squat')
      // The same instant (midday Monday in Melbourne) is Sunday in Pago Pago (UTC-11).
      const sunday = new Date(Date.parse(`${monday}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
      expect((await at('workouts_on_date', { date: monday, timezone: 'Pacific/Pago_Pago' })).text).toContain('No workout')
      const there = await at('workouts_on_date', { date: sunday, timezone: 'Pacific/Pago_Pago' })
      expect(there.data.date).toBe(sunday)
      expect(there.text).toContain('Back Squat')
      expect((await at('workouts_on_date', { date: 'someday' })).isError).toBe(true)
    })

    it('shows exercise history and the trend', async () => {
      await call(token, 'log_workout', { entries: [{ exercise: 'bench press', sets: 3, reps: 8, weight: 60 }], date: 'yesterday' })
      await call(token, 'log_workout', { entries: [{ exercise: 'bench press', sets: 3, reps: 8, weight: 55 }], date: '2026-01-05' })
      const h = await call(token, 'exercise_history', { exercise: 'bench' })
      expect(h.data.exercise).toBe('Bench Press')
      expect(h.data.sessionCount).toBe(3)
      expect(h.data.trend).toBe('up')
      expect(h.data.sessions[0]).toMatchObject({ date: '2026-01-05', weightKg: 55 })
      expect(h.text).toContain('Overall up from 55 kg to 60 kg over 3 sessions')
    })

    it('suggests the next weight: up 2.5 after hitting the reps twice', async () => {
      const s = await call(token, 'suggest_next_weight', { exercise: 'bench' })
      expect(s.data).toMatchObject({ exercise: 'Bench Press', weightKg: 62.5, sets: 3, reps: 8 })
    })

    it('counts weekly sets per category, Upper and Push included', async () => {
      const w = await call(token, 'weekly_sets_per_muscle')
      // Today's bench (3 sets: Chest, Upper, Push). Other workouts may or may not fall in this week.
      for (const cat of ['Chest', 'Upper', 'Push']) expect(w.data.sets[cat], cat).toBeGreaterThanOrEqual(3)
    })

    it('adds an exercise and refuses a duplicate name', async () => {
      const name = `Cable Fly ${randomBytes(2).toString('hex')}`
      const added = await call(token, 'add_exercise', { name: `  ${name.toLowerCase()}  `.replace('fly', 'fly'), categories: ['chest'], sets: 3, reps: 12, weight: 15 })
      expect(added.isError).toBe(false)
      expect(added.data.categories).toEqual(['Chest'])
      const dup = await call(token, 'add_exercise', { name: `  ${name.toUpperCase().replace(' ', '   ')}` })
      expect(dup.isError).toBe(true)
      expect(dup.text).toContain('already an exercise')
      expect((await call(token, 'add_exercise', { name: 'Bench   PRESS' })).isError).toBe(true)
      expect((await call(token, 'add_exercise', { name: 'Heavy Thing', weight: 501 })).isError).toBe(true)
      expect((await call(token, 'add_exercise', { name: 'Odd Thing', categories: ['Nonsense'] })).isError).toBe(true)
    })

    it('editing a built-in exercise saves a personal copy (copy-on-write)', async () => {
      const r = await call(token, 'update_exercise', { exercise: 'overhead press', weight: 45 })
      expect(r.isError).toBe(false)
      expect(r.data.copiedFromBuiltIn).toBe(true)
      const list = await call(token, 'list_exercises')
      const ohp = list.data.exercises.filter((e: { name: string }) => e.name === 'Overhead Press')
      expect(ohp).toHaveLength(1)
      expect(ohp[0]).toMatchObject({ kind: 'edited', defaults: { weight: 45 } })
      // Editing the copy again changes it in place.
      const again = await call(token, 'update_exercise', { exercise: 'overhead press', reps: 6 })
      expect(again.data.copiedFromBuiltIn).toBe(false)
      expect((await call(token, 'update_exercise', { exercise: 'overhead press', sets: 0 })).isError).toBe(true)
    })

    it('adds a category once', async () => {
      const name = `grip ${randomBytes(2).toString('hex')}`
      const first = await call(token, 'add_category', { name })
      expect(first.data.created).toBe(true)
      const second = await call(token, 'add_category', { name: name.toUpperCase() })
      expect(second.data.created).toBe(false)
    })

    it('another person sees only their own workouts (row level security)', async () => {
      const bob = await newUser('bob')
      const bobToken = (await connect(bob.id)).access_token
      expect((await call(bobToken, 'recent_workouts')).text).toBe('No workouts logged yet.')
      const list = await call(bobToken, 'list_exercises')
      const ohp = list.data.exercises.find((e: { name: string }) => e.name === 'Overhead Press')
      expect(ohp.kind).toBe('built-in') // Alice's copy stays hers
      expect((await call(token, 'recent_workouts', { limit: 10 })).data.workouts.length).toBeGreaterThan(0)
    })
  })

  describe('one gym visit is one workout', () => {
    let gina: { id: string }
    let token: string
    const today = async () => (await call(token, 'workouts_on_date', { date: 'today' })).data.workouts as {
      id: string; date: string; exercises: { entryId: string; name: string; sets: number; reps: number; weightKg: number }[]
    }[]

    beforeAll(async () => {
      gina = await newUser('gina')
      token = (await connect(gina.id)).access_token
    })

    it('logging twice on the same day adds to the same workout', async () => {
      const first = await call(token, 'log_workout', { entries: [{ exercise: 'bench', sets: 3, reps: 8, weight: 60 }] })
      expect(first.isError).toBe(false)
      const second = await call(token, 'log_workout', { entries: [{ exercise: 'barbell row', sets: 3, reps: 10, weight: 50 }] })
      expect(second.isError).toBe(false)
      expect(second.data.workoutId).toBe(first.data.workoutId)
      expect(second.data.addedToExisting).toBe(true)
      expect(second.text).toMatch(/^Added to today's workout/)
      const workouts = await today()
      expect(workouts).toHaveLength(1)
      expect(workouts[0].exercises.map(e => e.name).sort()).toEqual(['Barbell Row', 'Bench Press'])
    })

    it('says "yesterday\'s workout", never "on Yesterday", and refuses future dates', async () => {
      const first = await call(token, 'log_workout', { date: 'yesterday', entries: [{ exercise: 'bench', sets: 3, reps: 8, weight: 60 }] })
      expect(first.isError).toBe(false)
      expect(first.text).toMatch(/for yesterday \(/)
      const more = await call(token, 'log_workout', { date: 'yesterday', entries: [{ exercise: 'barbell row', sets: 3, reps: 10, weight: 50 }] })
      expect(more.text).toMatch(/^Added to yesterday's workout \(\d{4}-\d{2}-\d{2}\)/)
      const on = await call(token, 'workouts_on_date', { date: 'yesterday' })
      expect(on.text).not.toMatch(/\bon (Today|Yesterday|today|yesterday)\b/)
      const none = await call(token, 'workouts_on_date', { date: '2020-01-01' })
      expect(none.text).not.toMatch(/\bon (Today|Yesterday|today|yesterday)\b/)
      const future = await call(token, 'log_workout', { date: '2999-01-01', entries: [{ exercise: 'bench', sets: 3, reps: 8, weight: 60 }] })
      expect(future.isError).toBe(true)
      expect(future.text).toMatch(/hasn't happened yet/)
      const wid = more.data.workoutId as string
      const moved = await call(token, 'change_workout_date', { workout_id: wid, date: 'today' })
      expect(moved.text).not.toMatch(/\bon (Today|Yesterday|today|yesterday)\b/)
      const del = await call(token, 'delete_workout', { workout_id: wid })
      expect(del.text).not.toMatch(/\bon (Today|Yesterday|today|yesterday)\b|\b(Today|Yesterday)\b/)
    })

    it('one more set of the same thing at the same weight adds a set', async () => {
      const r = await call(token, 'log_workout', { entries: [{ exercise: 'bench press', sets: 1, reps: 8, weight: 60 }] })
      expect(r.isError).toBe(false)
      const [w] = await today()
      expect(w.exercises.filter(e => e.name === 'Bench Press')).toEqual([expect.objectContaining({ sets: 4, reps: 8, weightKg: 60 })])
      // A different weight is its own line.
      await call(token, 'log_workout', { entries: [{ exercise: 'bench press', sets: 1, reps: 6, weight: 65 }] })
      expect((await today())[0].exercises.filter(e => e.name === 'Bench Press')).toHaveLength(2)
    })

    it('starts a separate workout only when asked', async () => {
      const r = await call(token, 'log_workout', { entries: [{ exercise: 'squat', sets: 3, reps: 5, weight: 100 }], new_workout: true })
      expect(r.isError).toBe(false)
      expect(r.data.addedToExisting).toBe(false)
      const workouts = await today()
      expect(workouts).toHaveLength(2)
      // The next log goes to the newest one.
      const next = await call(token, 'log_workout', { entries: [{ exercise: 'deadlift', sets: 1, reps: 5, weight: 140 }] })
      expect(next.data.workoutId).toBe(r.data.workoutId)
      // Merge them back into one.
      const merged = await call(token, 'merge_workouts', { workout_ids: workouts.map(w => w.id) })
      expect(merged.isError).toBe(false)
      const after = await today()
      expect(after).toHaveLength(1)
      expect(after[0].exercises.map(e => e.name)).toEqual(expect.arrayContaining(['Bench Press', 'Barbell Row', 'Back Squat', 'Deadlift']))
    })

    it('adds to a chosen workout by id, even on another day', async () => {
      const past = await call(token, 'log_workout', { entries: [{ exercise: 'squat', sets: 5, reps: 5, weight: 90 }], date: '2026-01-07' })
      const r = await call(token, 'log_workout', { entries: [{ exercise: 'overhead press', sets: 3, reps: 10, weight: 20 }], workout_id: past.data.workoutId })
      expect(r.isError).toBe(false)
      expect(r.data.workoutId).toBe(past.data.workoutId)
      const day = await call(token, 'workouts_on_date', { date: '2026-01-07' })
      expect(day.data.workouts[0].exercises).toHaveLength(2)
    })

    it('changes an entry, checking the limits', async () => {
      const [w] = await today()
      const row = w.exercises.find(e => e.name === 'Barbell Row')!
      const r = await call(token, 'update_workout_entry', { entry_id: row.entryId, sets: 4, weight: 52.5 })
      expect(r.isError).toBe(false)
      expect(r.text).toContain('Barbell Row, 4 sets of 10 at 52.5 kg')
      const bad = await call(token, 'update_workout_entry', { entry_id: row.entryId, reps: 0 })
      expect(bad.isError).toBe(true)
      const swapped = await call(token, 'update_workout_entry', { entry_id: row.entryId, exercise: 'curl' })
      expect(swapped.isError).toBe(false)
      expect((await today())[0].exercises.find(e => e.entryId === row.entryId)).toMatchObject({ name: 'Bicep Curl', sets: 4, reps: 10, weightKg: 52.5 })
    })

    it('removes an entry, and removing the last one removes the workout', async () => {
      const [w] = await today()
      const target = w.exercises.find(e => e.name === 'Deadlift')!
      const r = await call(token, 'remove_workout_entry', { entry_id: target.entryId })
      expect(r.isError).toBe(false)
      expect((await today())[0].exercises.some(e => e.name === 'Deadlift')).toBe(false)
      const lone = await call(token, 'log_workout', { entries: [{ exercise: 'plank', sets: 3, reps: 1, weight: 0 }], date: '2026-01-09' })
      const [entry] = (await call(token, 'workouts_on_date', { date: '2026-01-09' })).data.workouts[0].exercises
      const gone = await call(token, 'remove_workout_entry', { entry_id: entry.entryId })
      expect(gone.data.workoutDeleted).toBe(true)
      expect((await call(token, 'workouts_on_date', { date: '2026-01-09' })).data.workouts).toEqual([])
      expect(lone.isError).toBe(false)
    })

    it('moves a workout to another day, then deletes it', async () => {
      const made = await call(token, 'log_workout', { entries: [{ exercise: 'bench', sets: 3, reps: 8, weight: 50 }], date: '2026-02-02' })
      const moved = await call(token, 'change_workout_date', { workout_id: made.data.workoutId, date: '2026-02-03' })
      expect(moved.isError).toBe(false)
      expect((await call(token, 'workouts_on_date', { date: '2026-02-02' })).data.workouts).toEqual([])
      expect((await call(token, 'workouts_on_date', { date: '2026-02-03' })).data.workouts[0].id).toBe(made.data.workoutId)
      expect((await call(token, 'change_workout_date', { workout_id: made.data.workoutId, date: 'someday' })).isError).toBe(true)
      const del = await call(token, 'delete_workout', { workout_id: made.data.workoutId })
      expect(del.isError).toBe(false)
      expect(del.text).toContain('Bench Press')
      expect((await call(token, 'workouts_on_date', { date: '2026-02-03' })).data.workouts).toEqual([])
    })

    it("can't touch someone else's workout", async () => {
      const [w] = await today()
      const henry = await newUser('henry')
      const other = (await connect(henry.id)).access_token
      const entryId = w.exercises[0].entryId
      for (const [name, args] of [
        ['update_workout_entry', { entry_id: entryId, sets: 1 }],
        ['remove_workout_entry', { entry_id: entryId }],
        ['change_workout_date', { workout_id: w.id, date: '2026-01-01' }],
        ['delete_workout', { workout_id: w.id }],
        ['log_workout', { entries: [{ exercise: 'bench', sets: 1, reps: 1, weight: 1 }], workout_id: w.id }],
        ['merge_workouts', { workout_ids: [w.id, w.id] }],
      ] as const) {
        const r = await call(other, name, args)
        expect(r.isError, name).toBe(true)
        expect(r.text, name).toMatch(/couldn't find/i)
      }
      expect(await today()).toEqual([w])
    })

    it('shows workout and entry ids in the text, so the model can change them', async () => {
      const r = await call(token, 'workouts_on_date', { date: 'today' })
      const [w] = r.data.workouts
      expect(r.text).toContain(w.id)
      expect(r.text).toContain(w.exercises[0].entryId)
    })
  })

  describe('goals and body measurements', () => {
    let hana: { id: string }
    let token: string
    const admin = () => createClient(env!.API_URL, env!.SERVICE_ROLE_KEY, { auth: { persistSession: false } })
    const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date())

    beforeAll(async () => {
      hana = await newUser('hana')
      token = (await connect(hana.id)).access_token
    })

    it('logs a measurement for today, with loose kind names', async () => {
      const w = await call(token, 'log_measurement', { kind: 'weight', value: 84.2 })
      expect(w.isError).toBe(false)
      expect(w.data).toMatchObject({ kind: 'weight_kg', value: 84.2, date: todayIso(), source: 'manual' })
      expect(w.text).toMatch(/^Saved body weight 84.2 kg for today/)
      const bf = await call(token, 'log_measurement', { kind: 'body fat', value: 18.5 })
      expect(bf.data).toMatchObject({ kind: 'body_fat_pct', value: 18.5 })
      const list = await call(token, 'measurements', {})
      expect(list.data.measurements.map((m: { kind: string }) => m.kind).sort()).toEqual(['body_fat_pct', 'weight_kg'])
      expect(list.text).toContain('84.2 kg')
      expect(list.text).toContain(w.data.id)
      const onlyWeight = await call(token, 'measurements', { kind: 'Weight' })
      expect(onlyWeight.data.measurements).toHaveLength(1)
    })

    it('refuses unbelievable measurements and saves nothing', async () => {
      const r = await call(token, 'log_measurement', { kind: 'weight', value: 842 })
      expect(r.isError).toBe(true)
      expect(r.text).toMatch(/^Not saved. Weight must be between 20 and 400 kg/)
      const r2 = await call(token, 'log_measurement', { kind: 'body fat', value: 0.18 })
      expect(r2.isError).toBe(true)
      expect((await call(token, 'measurements', { kind: 'weight' })).data.measurements).toHaveLength(1)
    })

    it('logs a measurement on a past day', async () => {
      const r = await call(token, 'log_measurement', { kind: 'weight', value: 86, date: '2026-12-01' })
      expect(r.data.date).toBe('2026-12-01')
      await call(token, 'log_measurement', { kind: 'weight', value: 85.5, date: '2026-12-08' })
      expect((await call(token, 'measurements', { kind: 'weight', days: 3650 })).data.measurements).toHaveLength(3)
    })

    it('sets a body weight goal, starting from the latest weight', async () => {
      const r = await call(token, 'set_goal', { metric: 'weight', target: 80, target_date: '2027-04-01' })
      expect(r.isError).toBe(false)
      expect(r.data.goal).toMatchObject({ metric: 'weight_kg', start: 84.2, target: 80, targetDate: '2027-04-01', status: 'active' })
      expect(r.text).toContain('Body weight')
      expect(r.text).toContain('80 kg by 2027-04-01')
      // The same goal twice is refused, so a retry doesn't make a copy.
      const again = await call(token, 'set_goal', { metric: 'weight_kg', target: 79 })
      expect(again.isError).toBe(true)
      expect(again.text).toContain('update_goal')
    })

    it('sets a body fat goal with no date', async () => {
      const r = await call(token, 'set_goal', { metric: 'body fat', target: 10 })
      expect(r.data.goal).toMatchObject({ metric: 'body_fat_pct', start: 18.5, target: 10, targetDate: null })
    })

    it('refuses a target date in the past and an unknown exercise', async () => {
      expect((await call(token, 'set_goal', { metric: 'waist', target: 80, target_date: '2020-01-01' })).isError).toBe(true)
      expect((await call(token, 'set_goal', { metric: 'exercise_1rm', exercise: 'underwater basket weaving', target: 100 })).isError).toBe(true)
      expect((await call(token, 'set_goal', { metric: 'exercise_1rm', target: 100 })).isError).toBe(true)
    })

    it('a bench 1RM goal works out the current 1RM from logged sets, and updates after a new workout', async () => {
      await call(token, 'log_workout', { entries: [{ exercise: 'bench', sets: 3, reps: 8, weight: 70 }], date: '2026-12-10' })
      const r = await call(token, 'set_goal', { exercise: 'bench', target: 100, target_date: '2027-06-30' })
      expect(r.isError).toBe(false)
      expect(r.data.goal).toMatchObject({ metric: 'exercise_1rm', exercise: 'Bench Press', start: 88.7, target: 100 })
      await call(token, 'log_workout', { entries: [{ exercise: 'bench press', sets: 3, reps: 5, weight: 85 }] })
      const p = await call(token, 'goal_progress', { goal_id: r.data.goal.id })
      expect(p.data.goals[0]).toMatchObject({ current: 99.2, start: 88.7, target: 100, reached: false })
      expect(p.data.goals[0].points.length).toBe(2)
      expect(p.text).toContain('Bench Press 1RM (estimated): 88.7 kg → 99.2 kg of 100 kg (93%)')
      await call(token, 'log_workout', { entries: [{ exercise: 'bench press', sets: 1, reps: 1, weight: 102.5 }] })
      const after = await call(token, 'goal_progress', { goal_id: r.data.goal.id })
      expect(after.data.goals[0]).toMatchObject({ current: 102.5, reached: true, percent: 100, pace: 'reached' })
    })

    it('counts sets of an edited copy of the exercise towards the goal', async () => {
      await call(token, 'update_exercise', { exercise: 'bench press', weight: 80 }) // makes a personal copy
      await call(token, 'log_workout', { entries: [{ exercise: 'bench press', sets: 1, reps: 1, weight: 105 }] })
      const goals = (await call(token, 'list_goals', {})).data.goals as { id: string; metric: string }[]
      const bench = goals.find(g => g.metric === 'exercise_1rm')!
      const p = await call(token, 'goal_progress', { goal_id: bench.id })
      expect(p.data.goals[0].current).toBe(105)
    })

    it('lists goals and shows progress for all of them', async () => {
      const list = await call(token, 'list_goals', {})
      expect(list.data.goals).toHaveLength(3)
      expect(list.text).toContain('Body weight')
      expect(list.text).toContain('80 kg by 2027-04-01')
      for (const g of list.data.goals) expect(list.text).toContain(g.id)
      const all = await call(token, 'goal_progress', {})
      const weight = all.data.goals.find((g: { metric: string }) => g.metric === 'weight_kg')
      // 86 on 1 Dec, 85.5 on 8 Dec, 84.2 today.
      expect(weight).toMatchObject({ start: 84.2, current: 84.2, target: 80, percent: 0 })
      expect(weight.points.length).toBeGreaterThanOrEqual(1)
      expect(['on_pace', 'behind', 'not_moving', 'not_enough_data']).toContain(weight.pace)
    })

    it('changes a goal, marks one achieved, and deletes one', async () => {
      const goals = (await call(token, 'list_goals', {})).data.goals as { id: string; metric: string }[]
      const weight = goals.find(g => g.metric === 'weight_kg')!
      const fat = goals.find(g => g.metric === 'body_fat_pct')!
      const u = await call(token, 'update_goal', { goal_id: weight.id, target: 78, target_date: '2027-05-01' })
      expect(u.isError).toBe(false)
      expect(u.data.goal).toMatchObject({ target: 78, targetDate: '2027-05-01' })
      const cleared = await call(token, 'update_goal', { goal_id: weight.id, target_date: 'none' })
      expect(cleared.data.goal.targetDate).toBeNull()
      const done = await call(token, 'update_goal', { goal_id: fat.id, status: 'achieved' })
      expect(done.data.goal.status).toBe('achieved')
      expect(done.data.goal.achievedAt).toBeTruthy()
      expect((await call(token, 'list_goals', { status: 'active' })).data.goals.map((g: { id: string }) => g.id)).not.toContain(fat.id)
      const del = await call(token, 'delete_goal', { goal_id: fat.id })
      expect(del.isError).toBe(false)
      expect((await call(token, 'list_goals', {})).data.goals).toHaveLength(2)
      expect((await call(token, 'delete_goal', { goal_id: fat.id })).isError).toBe(true)
    })

    it('a goal set with nothing on record shows the same derived start in list_goals and goal_progress', async () => {
      const ivy = await newUser('ivy')
      const t = (await connect(ivy.id)).access_token
      const set = await call(t, 'set_goal', { metric: 'waist', target: 80 })
      expect(set.text).toContain('no start yet')
      await call(t, 'log_measurement', { kind: 'waist', value: 90.4 })
      await call(t, 'log_measurement', { kind: 'waist', value: 89.8 })
      const list = await call(t, 'list_goals', {})
      expect(list.text).toContain('start 90.4 cm')
      expect(list.data.goals[0].start).toBe(90.4)
      const p = await call(t, 'goal_progress', { goal_id: set.data.goal.id })
      expect(p.data.goals[0]).toMatchObject({ start: 90.4, current: 89.8 })
      expect((await call(t, 'update_goal', { goal_id: set.data.goal.id, target: 78 })).text).toContain('start 90.4 cm')
    })

    it('a startless goal with only older readings falls back to the same latest reading as goal_progress, ties going to the highest id', async () => {
      const db = admin()
      const jo = await newUser('jo')
      const t = (await connect(jo.id)).access_token
      const set = await call(t, 'set_goal', { metric: 'waist', target: 80 })
      expect(set.text).toContain('no start yet')
      const at = new Date(Date.now() - 3 * 86_400_000).toISOString()
      const lo = '00000000-0000-4000-8000-0000000000c1', hi = '00000000-0000-4000-8000-0000000000d2'
      const rows = [
        { id: hi, user_id: jo.id, kind: 'waist_cm', value: 91, measured_at: at, source: 'manual' },
        { id: lo, user_id: jo.id, kind: 'waist_cm', value: 90, measured_at: at, source: 'manual' },
      ]
      expect((await db.from('body_measurements').insert(rows)).error).toBeNull()
      const list = await call(t, 'list_goals', {})
      expect(list.data.goals[0].start).toBe(91)
      const p = await call(t, 'goal_progress', { goal_id: set.data.goal.id })
      expect(p.data.goals[0]).toMatchObject({ start: 91, current: 91 })
      expect((await call(t, 'update_goal', { goal_id: set.data.goal.id, target: 78 })).text).toContain('start 91 cm')
      await db.from('body_measurements').delete().in('id', [lo, hi])
    })

    it('a saved start outside the range a new start must be in does not block other edits; changing it is still checked', async () => {
      const db = admin()
      const kai = await newUser('kai')
      const t = (await connect(kai.id)).access_token
      // A start saved automatically: 20 workouts in the 7 days before the goal was set.
      const ins = await db.from('goals').insert({ user_id: kai.id, metric: 'workouts_per_week', start_value: 20, target_value: 5 }).select('id').single()
      expect(ins.error).toBeNull()
      const id = ins.data!.id as string
      const kept = await call(t, 'update_goal', { goal_id: id, target: 6 })
      expect(kept.isError).toBe(false)
      expect(kept.data.goal.start).toBe(20)
      expect((await call(t, 'update_goal', { goal_id: id, target: 7, start: 20 })).isError).toBe(false) // sent back unchanged
      const changed = await call(t, 'update_goal', { goal_id: id, start: 21 })
      expect(changed.isError).toBe(true)
      expect(changed.text).toMatch(/between 0 and 14/)
      expect((await call(t, 'update_goal', { goal_id: id, start: 3 })).data.goal.start).toBe(3)
    })

    it('Apple Health samples (imported by the app) count, and the same sample twice is one row', async () => {
      const db = admin()
      const row = { user_id: hana.id, kind: 'weight_kg', value: 83.9, measured_at: new Date().toISOString(), source: 'apple_health', source_sample_id: 'HK-SAMPLE-1' }
      expect((await db.from('body_measurements').insert(row)).error).toBeNull()
      const dup = await db.from('body_measurements').insert(row)
      expect(dup.error?.message).toMatch(/duplicate key/)
      const up = await db.from('body_measurements').upsert(row, { onConflict: 'user_id,source,source_sample_id', ignoreDuplicates: true })
      expect(up.error).toBeNull()
      const list = await call(token, 'measurements', { kind: 'weight' })
      expect(list.data.measurements.filter((m: { source: string }) => m.source === 'apple_health')).toHaveLength(1)
      expect(list.text).toContain('Apple Health')
      const goals = (await call(token, 'list_goals', {})).data.goals as { id: string; metric: string }[]
      const p = await call(token, 'goal_progress', { goal_id: goals.find(g => g.metric === 'weight_kg')!.id })
      expect(p.data.goals[0].current).toBe(83.9)
    })

    it('corrects and deletes measurements; a deleted Apple Health reading stays gone after another import', async () => {
      const db = admin()
      const typo = await call(token, 'log_measurement', { kind: 'waist', value: 9 }) // refused: not believable
      expect(typo.isError).toBe(true)
      const waist = (await call(token, 'log_measurement', { kind: 'waist', value: 91 })).data
      const fixed = await call(token, 'update_measurement', { measurement_id: waist.id, value: 89 })
      expect(fixed.isError).toBe(false)
      expect(fixed.data).toMatchObject({ id: waist.id, value: 89 })
      expect((await call(token, 'delete_measurement', { measurement_id: waist.id })).isError).toBe(false)
      expect((await call(token, 'measurements', { kind: 'waist' })).data.measurements).toEqual([])
      expect((await db.from('body_measurements').select('id').eq('id', waist.id)).data).toEqual([]) // gone for real

      const hk = { user_id: hana.id, kind: 'body_fat_pct', value: 30, measured_at: new Date().toISOString(), source: 'apple_health', source_sample_id: 'HK-BAD-SCALE' }
      const id = (await db.from('body_measurements').insert(hk).select('id').single()).data!.id as string
      const del = await call(token, 'delete_measurement', { measurement_id: id })
      expect(del.text).toMatch(/Apple Health/)
      // The app imports the same sample again: still hidden.
      expect((await db.from('body_measurements').upsert(hk, { onConflict: 'user_id,source,source_sample_id', ignoreDuplicates: true })).error).toBeNull()
      const bf = (await call(token, 'measurements', { kind: 'body fat' })).data.measurements as { id: string }[]
      expect(bf.map(m => m.id)).not.toContain(id)
      expect((await call(token, 'update_measurement', { measurement_id: id, value: 20 })).isError).toBe(true)
    })

    it('readings at the same moment come back in id order, and the latest is the highest id', async () => {
      const db = admin()
      const at = '2026-12-20T00:00:00Z'
      const lo = '00000000-0000-4000-8000-0000000000a1', hi = '00000000-0000-4000-8000-0000000000b2'
      const rows = [
        { id: hi, user_id: hana.id, kind: 'waist_cm', value: 91, measured_at: at, source: 'manual' },
        { id: lo, user_id: hana.id, kind: 'waist_cm', value: 90, measured_at: at, source: 'manual' },
      ]
      expect((await db.from('body_measurements').insert(rows)).error).toBeNull()
      const list = await call(token, 'measurements', { kind: 'waist' })
      expect((list.data.measurements as { id: string }[]).map(m => m.id)).toEqual([lo, hi])
      const g = await call(token, 'set_goal', { metric: 'waist_cm', target: 85 })
      expect(g.isError).toBe(false)
      const p = await call(token, 'goal_progress', { goal_id: g.data.goal.id })
      expect(p.data.goals[0].current).toBe(91)
      await call(token, 'delete_goal', { goal_id: g.data.goal.id })
      await db.from('body_measurements').delete().in('id', [lo, hi])
    })

    it('resetting an edited exercise moves its goal to the built-in; deleting a custom exercise with a goal is refused', async () => {
      const { accessToken } = await signSupabaseToken({ id: hana.id, email: '', name: null }, env!.JWT_SECRET)
      const asHana = createClient(env!.API_URL, env!.ANON_KEY, { global: { headers: { Authorization: `Bearer ${accessToken}` } }, auth: { persistSession: false } })
      const squat = (await asHana.from('exercises').select('id').eq('name', 'Back Squat').eq('is_default', true).single()).data!
      const copy = (await asHana.from('exercises').insert({ name: 'Back Squat', user_id: hana.id, parent_exercise_id: squat.id, is_default: false, categories: [] }).select('id').single()).data!
      const g = await call(token, 'set_goal', { exercise: 'back squat', target: 150 })
      expect(g.data.goal.exerciseId).toBe(copy.id)
      expect((await call(token, 'set_goal', { metric: 'exercise_1rm', exercise: 'back squat', target: 160 })).isError).toBe(true)
      expect((await asHana.from('exercises').delete().eq('id', copy.id)).error).toBeNull() // reset to default
      const moved = (await asHana.from('goals').select('exercise_id, status').eq('id', g.data.goal.id).single()).data!
      expect(moved).toEqual({ exercise_id: squat.id, status: 'active' })

      const own = (await asHana.from('exercises').insert({ name: 'Zercher hold', user_id: hana.id, is_default: false, categories: [] }).select('id').single()).data!
      const og = await call(token, 'set_goal', { exercise: 'zercher hold', target: 100 })
      expect(og.isError).toBe(false)
      const refused = await asHana.from('exercises').delete().eq('id', own.id)
      expect(refused.error?.message).toMatch(/has a 1RM goal/)
      expect((await asHana.from('goals').select('id').eq('id', og.data.goal.id)).data).toHaveLength(1)
      await call(token, 'delete_goal', { goal_id: og.data.goal.id })
      await call(token, 'delete_goal', { goal_id: g.data.goal.id })
      expect((await asHana.from('exercises').delete().eq('id', own.id)).error).toBeNull()
    })

    it("another person sees none of these goals or measurements, and can't change them", async () => {
      const ivan = await newUser('ivan')
      const ivanToken = (await connect(ivan.id)).access_token
      expect((await call(ivanToken, 'list_goals', {})).data.goals).toEqual([])
      expect((await call(ivanToken, 'measurements', {})).data.measurements).toEqual([])
      expect((await call(ivanToken, 'goal_progress', {})).data.goals).toEqual([])
      const hanaGoal = ((await call(token, 'list_goals', {})).data.goals as { id: string }[])[0]
      expect((await call(ivanToken, 'update_goal', { goal_id: hanaGoal.id, target: 1 })).isError).toBe(true)
      expect((await call(ivanToken, 'delete_goal', { goal_id: hanaGoal.id })).isError).toBe(true)
      expect((await call(ivanToken, 'goal_progress', { goal_id: hanaGoal.id })).isError).toBe(true)
      // Straight to the database with Ivan's token: row level security hides Hana's rows.
      const { accessToken } = await signSupabaseToken({ id: ivan.id, email: '', name: null }, env!.JWT_SECRET)
      const asIvan = createClient(env!.API_URL, env!.ANON_KEY, { global: { headers: { Authorization: `Bearer ${accessToken}` } }, auth: { persistSession: false } })
      expect((await asIvan.from('goals').select('id')).data).toEqual([])
      expect((await asIvan.from('body_measurements').select('id')).data).toEqual([])
      const sneaky = await asIvan.from('body_measurements').insert({ user_id: hana.id, kind: 'weight_kg', value: 50 })
      expect(sneaky.error).not.toBeNull()
      expect((await call(token, 'list_goals', {})).data.goals[0].target).not.toBe(1)
    })
  })

  describe('connected apps API and revoking', () => {
    it('lists connections for the iPhone app and revoking stops further reads', async () => {
      const carol = await newUser('carol')
      const { access_token } = await connect(carol.id)
      await mcp(access_token, 'tools/list') // sets lastUsedAt
      const { accessToken: phone } = await signSupabaseToken({ id: carol.id, email: carol.email, name: null }, env!.JWT_SECRET)
      const cdeps = { store: deps.store, jwtSecret: env!.JWT_SECRET }
      const auth = { authorization: `Bearer ${phone}` }

      expect((await handleListConnections(new Request('http://x/api/connections'), cdeps)).status).toBe(401)
      const listed = await handleListConnections(new Request('http://x/api/connections', { headers: auth }), cdeps)
      expect(listed.status).toBe(200)
      const rows = await listed.json()
      expect(rows).toHaveLength(1)
      expect(Object.keys(rows[0]).sort()).toEqual(['clientName', 'createdAt', 'id', 'lastUsedAt'])
      expect(rows[0].clientName).toBe('Claude')
      expect(rows[0].lastUsedAt).toBeTruthy()

      // Someone else can't revoke Carol's connection.
      const dave = await newUser('dave')
      const { accessToken: davePhone } = await signSupabaseToken({ id: dave.id, email: dave.email, name: null }, env!.JWT_SECRET)
      const notTheirs = await handleDeleteConnection(new Request('http://x', { method: 'DELETE', headers: { authorization: `Bearer ${davePhone}` } }), rows[0].id, cdeps)
      expect(notTheirs.status).toBe(404)

      const del = await handleDeleteConnection(new Request('http://x', { method: 'DELETE', headers: auth }), rows[0].id, cdeps)
      expect(del.status).toBe(204)
      expect((await mcp(access_token, 'tools/list')).status).toBe(401)
      expect(await (await handleListConnections(new Request('http://x/api/connections', { headers: auth }), cdeps)).json()).toEqual([])
    })

    it('RFC 7009 revocation from the client also disconnects', async () => {
      const erin = await newUser('erin')
      const t = await connect(erin.id)
      const res = await handleRevoke(form({ token: t.refresh_token, client_id: t.clientId }), deps)
      expect(res.status).toBe(200)
      expect((await mcp(t.access_token, 'tools/list')).status).toBe(401)
    })

    it('a token issued for another server is refused (audience check)', async () => {
      const frank = await newUser('frank')
      const t = await connect(frank.id)
      const elsewhere: McpDeps = { ...deps, config: { ...deps.config, origin: 'https://other.test' } }
      const res = await handleMcp(new Request('https://other.test/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${t.access_token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }), elsewhere)
      expect(res.status).toBe(401)
    })
  })
})
