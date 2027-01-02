import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { execSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createClient } from '@supabase/supabase-js'
import PrivacyPage from '@/app/privacy/page'
import { handleDeleteAccount } from '@/lib/native/handlers'
import { signSupabaseToken } from '@/lib/native/tokens'
import { supabaseUserStore } from '@/lib/native/users'
import { approve, checkAuthorizeRequest, handleRegister, handleToken } from './oauth'
import { handleMcp, type McpDeps } from './handler'
import { supabaseRepo, type GymRepo } from './repo'
import { supabaseOAuthStore } from './store'

// Meal logging through the connector, against the local database
// (scripts/localdb/localdb.sh start). Skipped when it isn't running. Names
// like I4, F9 and N7 are in docs/acceptance-journeys.md and
// docs/meal-logging-requirements.md. The clock is fixed in every call.

const LOCALDB = path.resolve(__dirname, '../../.localdb')
function localEnv(): Record<string, string> | null {
  try {
    const env: Record<string, string> = {}
    for (const line of readFileSync(path.join(LOCALDB, 'env'), 'utf8').split('\n')) {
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
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback'
const TZ = 'Australia/Melbourne'
/** 1:00 pm on Saturday 2 January 2027 in Melbourne. */
const SAT_1PM = '2027-01-02T02:00:00Z'

type Args = Record<string, unknown>
type Item = { name: string; amount: string; kcal: number; protein_g: number; carbs_g: number; fat_g: number; from_label?: boolean }
type Meal = {
  id: string; date: string; time: string; slot: string; dish: string; description: string | null; items: Item[]
  totals: { kcal: number; protein_g: number; carbs_g: number; fat_g: number }; confidence: string | null; share: { ate: number; of: number } | null
}

const chicken: Item = { name: 'Cooked chicken breast', amount: '200 g', kcal: 330, protein_g: 62, carbs_g: 0, fat_g: 7.2 }
const rice: Item = { name: 'Cooked white rice', amount: '150 g', kcal: 195, protein_g: 4, carbs_g: 42, fat_g: 0.5 }
const bar: Item = { name: 'Protein bar', amount: '1 bar', kcal: 210, protein_g: 20, carbs_g: 22, fat_g: 7, from_label: true }
const plate = (kcal: number, protein_g: number): Item => ({ name: 'Plate', amount: '1 plate', kcal, protein_g, carbs_g: 10, fat_g: 5 })
const dinner = { slot: 'dinner', dish: 'Chicken and rice', items: [chicken, rice], confidence: 'high' }
const quick = (kcal: number, protein: number, over: Args = {}) =>
  ({ slot: 'lunch', dish: `Plate ${kcal}`, items: [plate(kcal, protein)], confidence: 'medium', ...over })

let deps: McpDeps
let rpcId = 0

async function rpc(token: string, method: string, params: Args, d: McpDeps) {
  const res = await handleMcp(new Request(`${ORIGIN}/api/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25', authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  }), d)
  expect(res.status).toBe(200)
  return (await res.json()).result
}

/** A person with the connector on. `call` runs a tool at a fixed moment. */
async function person(label: string, tz = TZ) {
  const auth = createClient(env!.API_URL, env!.SERVICE_ROLE_KEY, { db: { schema: 'next_auth' }, auth: { persistSession: false } })
  const email = `${label}-${randomBytes(4).toString('hex')}@example.test`
  const { data, error } = await auth.from('users').insert({ email, name: label }).select('id').single()
  if (error) throw error
  const id = data.id as string
  const client = await (await handleRegister(new Request(`${ORIGIN}/oauth/register`, {
    method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CALLBACK] }),
  }), deps)).json()
  const verifier = randomBytes(32).toString('base64url')
  const check = await checkAuthorizeRequest(new URLSearchParams({
    client_id: client.client_id, redirect_uri: CALLBACK, response_type: 'code', state: 's', scope: 'gym', resource: `${ORIGIN}/api/mcp`,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  }), deps)
  if (!check.ok) throw new Error('authorize check failed')
  const code = new URL(await approve(check.params, id, tz, deps)).searchParams.get('code')!
  const tokens = await (await handleToken(new Request(`${ORIGIN}/oauth/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: CALLBACK, resource: `${ORIGIN}/api/mcp`,
    }).toString(),
  }), deps)).json()
  const token = tokens.access_token as string
  const { accessToken } = await signSupabaseToken({ id, email, name: null }, env!.JWT_SECRET)
  return {
    id, email, token, accessToken,
    /** Straight to the database as this person, past the connector. */
    db: createClient(env!.API_URL, env!.ANON_KEY, { global: { headers: { Authorization: `Bearer ${accessToken}` } }, auth: { persistSession: false } }),
    async call(name: string, args: Args = {}, at = SAT_1PM, extra: Partial<McpDeps> = {}) {
      const r = await rpc(token, 'tools/call', { name, arguments: args }, { ...deps, now: () => new Date(at), ...extra })
      return { text: r.content[0].text as string, data: r.structuredContent, isError: !!r.isError }
    },
    async mealsOn(date = 'today', at = SAT_1PM): Promise<Meal[]> {
      const r = await this.call('meals_on_date', { date }, at)
      expect(r.isError, r.text).toBe(false)
      return r.data.meals
    },
    async log(args: Args, at = SAT_1PM): Promise<Meal> {
      const r = await this.call('log_meal', args, at)
      expect(r.isError, r.text).toBe(false)
      return r.data.meal
    },
  }
}
type Person = Awaited<ReturnType<typeof person>>
const admin = () => createClient(env!.API_URL, env!.SERVICE_ROLE_KEY, { auth: { persistSession: false } })

/** Runs the calls in parallel, and holds each one's first `read` until all have read, so they all see the log as it was before any of them wrote. */
async function atOnce<T>(read: 'mealsBetween' | 'targetsUpTo', calls: ((extra: Partial<McpDeps>) => Promise<T>)[]): Promise<T[]> {
  let waiting = calls.length
  let release = () => {}
  const everyone = new Promise<void>(resolve => { release = resolve })
  return Promise.all(calls.map(call => {
    let first = true
    return call({
      makeRepo: async userId => {
        const repo = await supabaseRepo({ ...deps.supabase, userId })
        const held = async (from: string, to: never) => {
          const rows = await (repo[read] as (a: string, b: never) => Promise<unknown>)(from, to)
          if (first) {
            first = false
            if (--waiting === 0) release()
            await everyone
          }
          return rows
        }
        return { ...repo, [read]: held } as GymRepo
      },
    })
  }))
}

describe.skipIf(!env)('meal logging against local Supabase', () => {
  let me: Person

  beforeAll(() => {
    deps = {
      config: { origin: ORIGIN, formSecret: 'test-form-secret' },
      store: supabaseOAuthStore(env!.API_URL, env!.SERVICE_ROLE_KEY),
      supabase: { url: env!.API_URL, anonKey: env!.ANON_KEY, jwtSecret: env!.JWT_SECRET },
    }
  })
  beforeEach(async () => { me = await person('eater') })

  describe('logging', () => {
    it('I3, F1, F2, F3: saves a meal with its items, and Gym adds up the totals', async () => {
      const r = await me.call('log_meal', { ...dinner, time: '12:40', description: 'At home' })
      expect(r.isError, r.text).toBe(false)
      expect(r.text).toMatch(/^Saved/)
      const [meal] = await me.mealsOn()
      expect(meal).toMatchObject({
        id: r.data.meal.id, date: '2027-01-02', time: '12:40', slot: 'dinner', dish: 'Chicken and rice', description: 'At home', confidence: 'high', share: null,
        items: [chicken, rice], totals: { kcal: 525, protein_g: 66, carbs_g: 42, fat_g: 7.7 },
      })
    })

    it('the text alone has all of it, for clients that only pass the text on', async () => {
      const meal = await me.log({ ...dinner, description: 'At home' })
      const { text } = await me.call('meals_on_date', { date: 'today' })
      for (const part of ['Chicken and rice', 'At home', '525 kcal', '66 g protein', 'Cooked chicken breast, 200 g', '330 kcal', '7.2', 'Cooked white rice, 150 g', meal.id]) expect(text).toContain(part)
    })

    it('F3: a total sent along is ignored', async () => {
      const meal = await me.log({ ...dinner, kcal: 1, total_kcal: 1, totals: { kcal: 1, protein_g: 1 } })
      expect(meal.totals.kcal).toBe(525)
      expect((await me.mealsOn())[0].totals).toEqual({ kcal: 525, protein_g: 66, carbs_g: 42, fat_g: 7.7 })
    })

    it('I4, F4, N4: label numbers stay exactly as given and are not called an estimate', async () => {
      const exact = { ...bar, kcal: 210.55, protein_g: 20.25, fat_g: 7.125 }
      const r = await me.call('log_meal', { slot: 'snack', dish: 'Protein bar', items: [exact] })
      expect(r.isError, r.text).toBe(false)
      const [meal] = await me.mealsOn()
      expect(meal.items).toEqual([exact])
      for (const text of [r.text, (await me.call('meals_on_date', { date: 'today' })).text]) {
        expect(text).not.toMatch(/estimate/i)
        expect(text).toMatch(/label/)
        expect(text).toContain('210.55 kcal')
      }
    })

    it('N4: everything else is called an estimate, with how sure it is', async () => {
      expect((await me.call('log_meal', dinner)).text).toMatch(/estimate, high confidence/)
      const mixed = await me.call('log_meal', { slot: 'snack', dish: 'Bar and rice', items: [bar, rice], confidence: 'low' })
      expect(mixed.text).toMatch(/estimate, low confidence/)
      expect(mixed.text).toMatch(/Protein bar.*from the label/)
      const unsure = await me.call('log_meal', { ...dinner, dish: 'Something', confidence: undefined })
      expect(unsure.isError).toBe(true)
      expect(unsure.text).toMatch(/^Not saved.*confidence/)
    })

    it('I2, I5, F5: only the share counts, and the meal says what share it was', async () => {
      const serve = { name: 'Lasagne', amount: '1 serve', kcal: 600, protein_g: 35, carbs_g: 50, fat_g: 28 }
      const r = await me.call('log_meal', { slot: 'dinner', dish: 'Lasagne', items: [serve], confidence: 'medium', share: { ate: 1, of: 4 } })
      expect(r.text).toContain('1 of 4')
      const [meal] = await me.mealsOn()
      expect(meal.share).toEqual({ ate: 1, of: 4 })
      expect((await me.call('meals_on_date', { date: 'today' })).text).toContain('1 of 4')
      expect((await me.call('nutrition_summary', {})).data.day.totals.kcal).toBe(600)
      const { body } = await describeTool(me, 'log_meal')
      expect(body).toMatch(/only what the person ate/i)
    })

    it('I8, F7: what a past meal returns can be logged again for today with the same numbers', async () => {
      await me.log({ slot: 'breakfast', dish: 'Oats', description: 'With milk', date: 'yesterday', items: [{ ...rice, name: 'Oats', kcal: 389.5 }, bar], confidence: 'medium', share: { ate: 1, of: 2 } })
      const [y] = await me.mealsOn('yesterday')
      const copy = await me.log({ slot: y.slot, dish: y.dish, description: y.description, items: y.items, confidence: y.confidence, share: y.share })
      expect(copy).toEqual({ ...y, id: expect.any(String), date: '2027-01-02', time: '13:00' })
      expect(copy.id).not.toBe(y.id)
      expect(await me.mealsOn('yesterday')).toEqual([y])
    })
  })

  describe('the right day (I7, F6)', () => {
    const DATE = (m: Meal) => `${m.date} ${m.time}`

    it('today, yesterday, a day name or a date', async () => {
      expect((await me.log(dinner)).date).toBe('2027-01-02')
      expect((await me.log({ ...dinner, date: 'yesterday' })).date).toBe('2027-01-01')
      expect((await me.log({ ...dinner, date: 'monday' })).date).toBe('2026-12-28')
      expect((await me.log({ ...dinner, date: '2026-12-25' })).date).toBe('2026-12-25')
      const unclear = await me.call('log_meal', { ...dinner, date: 'the other day' })
      expect(unclear.isError).toBe(true)
      expect(unclear.text).toMatch(/^Not saved/)
    })

    it('a snack at 11:30 pm counts for that day, not the next one', async () => {
      const late = '2027-01-02T12:30:00Z' // 11:30 pm on the 2nd in Melbourne
      expect(DATE(await me.log({ ...dinner, slot: 'snack' }, late))).toBe('2027-01-02 23:30')
      const nextMorning = '2027-01-02T22:00:00Z'
      expect(await me.mealsOn('today', nextMorning)).toEqual([])
      expect(await me.mealsOn('yesterday', nextMorning)).toHaveLength(1)
      // Half an hour after midnight is the next day, though it's still the 2nd in UTC.
      expect(DATE(await me.log({ ...dinner, slot: 'snack' }, '2027-01-02T13:30:00Z'))).toBe('2027-01-03 00:30')
    })

    it('uses the timezone given, when the person is away', async () => {
      const r = await me.call('log_meal', { ...dinner, timezone: 'America/Los_Angeles' }) // 6 pm on the 1st there
      expect(DATE(r.data.meal)).toBe('2027-01-01 18:00')
    })

    it('on the short and the long day of the clock changes, late meals stay on their day', async () => {
      // Sunday 4 October 2026 has 23 hours in Melbourne, Sunday 4 April 2027 has 25.
      for (const [late, day, next] of [
        ['2026-10-04T12:30:00Z', '2026-10-04', '2026-10-04T13:30:00Z'],
        ['2027-04-04T13:30:00Z', '2027-04-04', '2027-04-04T14:30:00Z'],
      ]) {
        expect(DATE(await me.log({ ...dinner, slot: 'snack' }, late))).toBe(`${day} 23:30`)
        expect((await me.log({ ...dinner, slot: 'snack' }, next)).date).not.toBe(day)
        expect(await me.mealsOn(day, next)).toHaveLength(1)
      }
    })

    it('refuses a future day, and a time today that has not come yet', async () => {
      const tomorrow = await me.call('log_meal', { ...dinner, date: '2027-01-03' })
      expect(tomorrow.isError).toBe(true)
      expect(tomorrow.text).toMatch(/^Not saved.*hasn't happened yet/)
      // "11:30 last night", said at 9 am with no date, must not land on tonight.
      const tonight = await me.call('log_meal', { ...dinner, time: '23:30' }, '2027-01-01T22:00:00Z')
      expect(tonight.isError).toBe(true)
      expect(tonight.text).toMatch(/yesterday/)
      const odd = await me.call('log_meal', { ...dinner, time: '25:00' })
      expect(odd.isError).toBe(true)
      expect(await me.mealsOn()).toEqual([])
      expect((await me.db.from('meals').select('id')).data).toEqual([])
    })
  })

  describe('repeats (F9) and limits (F10)', () => {
    it('F9: the same meal sent five times at the same instant is saved once', async () => {
      const results = await atOnce('mealsBetween', Array.from({ length: 5 }, () => extra => me.call('log_meal', dinner, SAT_1PM, extra)))
      expect(results.filter(r => !r.isError)).toHaveLength(1)
      for (const r of results.filter(r => r.isError)) expect(r.text).toMatch(/^Not saved.*already there.*second_one/)
      expect(await me.mealsOn()).toHaveLength(1)
      // A second and a third are still fine when the person says so, even at the same instant.
      const more = await Promise.all([1, 2].map(() => me.call('log_meal', { ...dinner, second_one: true })))
      expect(more.map(r => r.isError)).toEqual([false, false])
      expect(await me.mealsOn()).toHaveLength(3)
    })

    it('F9: different meals at the same instant are all saved', async () => {
      const results = await atOnce('mealsBetween', [dinner, { ...dinner, slot: 'lunch' }, { ...dinner, dish: 'Leftovers' }, { ...dinner, date: 'yesterday' }]
        .map(m => extra => me.call('log_meal', m, SAT_1PM, extra)))
      expect(results.map(r => r.isError)).toEqual([false, false, false, false])
    })

    it('F9: a meal that was changed or deleted since is not a repeat, and is still saved only once', async () => {
      for (const undo of [
        (id: string) => me.call('update_meal', { meal_id: id, dish: `Was ${id}` }),
        (id: string) => me.call('delete_meal', { meal_id: id }),
      ]) {
        const old = await me.log(dinner)
        expect((await undo(old.id)).isError).toBe(false)
        const results = await atOnce('mealsBetween', [1, 2, 3].map(() => extra => me.call('log_meal', dinner, SAT_1PM, extra)))
        expect(results.filter(r => !r.isError)).toHaveLength(1)
        const now = (await me.mealsOn()).filter(m => m.dish === dinner.dish)
        expect(now).toHaveLength(1)
        await me.call('delete_meal', { meal_id: now[0].id })
      }
    })

    it('asks before saving an exact repeat, and saves it when it really is a second one', async () => {
      await me.log(dinner)
      const again = await me.call('log_meal', { ...dinner, dish: 'chicken  AND rice' })
      expect(again.isError).toBe(true)
      expect(again.text).toMatch(/^Not saved.*already/)
      expect(await me.mealsOn()).toHaveLength(1)
      await me.log({ ...dinner, second_one: true })
      expect(await me.mealsOn()).toHaveLength(2)
      // A different slot, day or amount is not a repeat.
      await me.log({ ...dinner, slot: 'lunch' })
      await me.log({ ...dinner, date: 'yesterday' })
      await me.log({ ...dinner, items: [chicken, { ...rice, fat_g: 0.6 }] })
    })

    it.each([
      ['no items', { items: [] }, /item/],
      ['a negative number', { items: [chicken, { ...rice, carbs_g: -1 }] }, /Cooked white rice.*negative/],
      ['31 items', { items: Array.from({ length: 31 }, () => ({ ...rice, kcal: 1 })) }, /30/],
      ['over 5,000 kcal', { items: [plate(3000, 1), plate(2001, 1)] }, /5,000/],
      ['20,000 g of protein', { items: [chicken, { ...rice, protein_g: 20000 }] }, /Cooked white rice.*20,000 g protein.*1,000 g/],
      ['too many grams of carbs', { items: [{ ...rice, carbs_g: 1000.5 }] }, /Cooked white rice.*carbs.*1,000 g/],
      ['too many grams of fat', { items: [{ ...rice, fat_g: 1001 }] }, /Cooked white rice.*fat.*1,000 g/],
    ])('refuses %s, says what to fix, and saves nothing', async (_name, bad, says) => {
      const r = await me.call('log_meal', { ...dinner, ...bad })
      expect(r.isError).toBe(true)
      expect(r.text).toMatch(/^Not saved/)
      expect(r.text).toMatch(says)
      expect(await me.mealsOn()).toEqual([])
      const meal = await me.log(dinner)
      const change = await me.call('update_meal', { meal_id: meal.id, ...bad })
      expect(change.isError).toBe(true)
      expect(change.text).toMatch(/^Not changed/)
      expect(change.text).toMatch(says)
      expect(await me.mealsOn()).toEqual([meal])
    })
  })

  describe('fixing', () => {
    it('I9, F11: more chicken updates the item, the meal and the day, and there is still one lunch', async () => {
      await me.log(quick(500, 40, { slot: 'breakfast' }))
      const lunch = await me.log({ ...dinner, slot: 'lunch' })
      const r = await me.call('update_meal', { meal_id: lunch.id, items: [{ ...chicken, amount: '300 g', kcal: 495, protein_g: 93, fat_g: 10.8 }, rice] })
      expect(r.isError, r.text).toBe(false)
      expect(r.text).toMatch(/^Changed/)
      expect(r.text).toContain('1,190 kcal') // the day: 500 + 690
      const lunches = (await me.mealsOn()).filter(m => m.slot === 'lunch')
      expect(lunches).toHaveLength(1)
      expect(lunches[0]).toMatchObject({ id: lunch.id, dish: lunch.dish, confidence: 'high', totals: { kcal: 690, protein_g: 97 } })
      expect(lunches[0].items.map(i => i.amount)).toEqual(['300 g', '150 g'])
      expect((await me.call('nutrition_summary')).data.day.totals).toMatchObject({ kcal: 1190, protein_g: 137 })
    })

    it('F11: changes the day, slot, dish, time or description and leaves the rest alone', async () => {
      const meal = await me.log({ ...dinner, description: 'At home' })
      const r = await me.call('update_meal', { meal_id: meal.id, date: 'yesterday', slot: 'lunch', dish: 'Chicken bowl', time: '12:15', description: '' })
      expect(r.isError, r.text).toBe(false)
      expect(await me.mealsOn()).toEqual([])
      expect(await me.mealsOn('yesterday')).toEqual([{ ...meal, date: '2027-01-01', time: '12:15', slot: 'lunch', dish: 'Chicken bowl', description: null }])
      const ahead = await me.call('update_meal', { meal_id: meal.id, date: '2027-01-03' })
      expect(ahead.isError).toBe(true)
      expect(ahead.text).toMatch(/^Not changed/)
      expect((await me.call('update_meal', { meal_id: meal.id })).text).toMatch(/Nothing to change/)
      expect(await me.mealsOn('yesterday')).toHaveLength(1)
    })

    it('F6: moving a meal to today keeps its time, so it is refused until that time has come', async () => {
      const morning = '2027-01-01T22:00:00Z' // 9 am on the 2nd
      const meal = await me.log({ ...dinner, slot: 'snack', date: 'yesterday', time: '23:50' }, morning)
      for (const date of ['today', '2027-01-02']) {
        const r = await me.call('update_meal', { meal_id: meal.id, date }, morning)
        expect(r.isError).toBe(true)
        expect(r.text).toMatch(/^Not changed\. It isn't 23:50 yet today/)
      }
      expect(await me.mealsOn('yesterday', morning)).toEqual([meal])
      // With a time that has come, or once it has come, it moves.
      const sent = await me.call('update_meal', { meal_id: meal.id, date: 'today', time: '08:30' }, morning)
      expect(sent.data?.meal, sent.text).toMatchObject({ date: '2027-01-02', time: '08:30' })
      await me.call('update_meal', { meal_id: meal.id, date: 'yesterday', time: '23:50' }, morning)
      const late = await me.call('update_meal', { meal_id: meal.id, date: 'today' }, '2027-01-02T12:55:00Z') // 11:55 pm
      expect(late.data?.meal, late.text).toMatchObject({ date: '2027-01-02', time: '23:50' })
    })

    it('a new share needs the new numbers too, so the two never disagree', async () => {
      const meal = await me.log({ ...dinner, share: { ate: 1, of: 4 } })
      const alone = await me.call('update_meal', { meal_id: meal.id, share: { ate: 2, of: 4 } })
      expect(alone.isError).toBe(true)
      expect(alone.text).toMatch(/^Not changed.*items/)
      expect(await me.mealsOn()).toEqual([meal])
      const both = await me.call('update_meal', { meal_id: meal.id, share: { ate: 2, of: 4 }, items: [{ ...chicken, kcal: 660 }] })
      expect(both.data.meal).toMatchObject({ share: { ate: 2, of: 4 }, totals: { kcal: 660 } })
    })

    it('I10, F12: deletes one snack and the day drops by that much', async () => {
      await me.log(quick(500, 40))
      const snack = await me.log({ slot: 'snack', dish: 'Protein bar', items: [bar] })
      const other = await me.log({ slot: 'snack', dish: 'Apple', items: [{ ...bar, name: 'Apple', kcal: 95, from_label: false }], confidence: 'high' })
      expect((await me.call('nutrition_summary')).data.day.totals.kcal).toBe(805)
      const r = await me.call('delete_meal', { meal_id: snack.id })
      expect(r.isError, r.text).toBe(false)
      expect(r.text).toMatch(/^Deleted.*Protein bar/)
      expect((await me.mealsOn()).map(m => m.dish).sort()).toEqual([other.dish, 'Plate 500'])
      expect((await me.call('nutrition_summary')).data.day.totals.kcal).toBe(595)
      for (const id of [snack.id, 'not-an-id']) {
        const gone = await me.call('delete_meal', { meal_id: id })
        expect(gone.isError).toBe(true)
        expect(gone.text).toMatch(/Couldn't find that meal/)
      }
    })
  })

  describe('targets', () => {
    const shown = async () => (await me.call('nutrition_summary')).data.day.targets

    it('I11, F13: saves the numbers given; any can be left out', async () => {
      const r = await me.call('set_nutrition_targets', { kcal: 2200, protein_g: 170 })
      expect(r.isError, r.text).toBe(false)
      expect(r.text).toContain('2,200 kcal')
      expect(await shown()).toEqual({ kcal: 2200, protein_g: 170, carbs_g: null, fat_g: null, from: '2027-01-02' })
      await me.call('set_nutrition_targets', { carbs_g: 220, fat_g: 70 })
      expect(await shown()).toMatchObject({ kcal: 2200, protein_g: 170, carbs_g: 220, fat_g: 70 })
      await me.call('set_nutrition_targets', { fat_g: null })
      expect(await shown()).toMatchObject({ kcal: 2200, protein_g: 170, carbs_g: 220, fat_g: null })
      expect((await me.call('set_nutrition_targets', {})).isError).toBe(true)
    })

    it('F13, F14: changes to different numbers at the same instant both stick', async () => {
      const set = (args: Args) => (extra: Partial<McpDeps>) => me.call('set_nutrition_targets', args, SAT_1PM, extra)
      const both = async (...changes: Args[]) => {
        const results = await atOnce('targetsUpTo', changes.map(set))
        expect(results.map(r => r.isError), results.map(r => r.text).join('\n')).toEqual(changes.map(() => false))
      }
      // No targets at all yet.
      await both({ kcal: 2000 }, { protein_g: 150 })
      expect(await shown()).toMatchObject({ kcal: 2000, protein_g: 150, carbs_g: null, fat_g: null })
      // Already changed today, with one taken off.
      await both({ kcal: null }, { protein_g: 160 }, { fat_g: 70 })
      expect(await shown()).toMatchObject({ kcal: null, protein_g: 160, carbs_g: null, fat_g: 70 })
    })

    it('F14: the first changes of a day, at the same instant, both stick and keep the rest from earlier', async () => {
      await me.call('set_nutrition_targets', { kcal: 2500, protein_g: 150, carbs_g: 250, fat_g: 80 }, '2026-12-30T02:00:00Z')
      const results = await atOnce('targetsUpTo', [{ kcal: 2000 }, { protein_g: 170 }, { fat_g: null }]
        .map(args => extra => me.call('set_nutrition_targets', args, SAT_1PM, extra)))
      expect(results.map(r => r.isError)).toEqual([false, false, false])
      expect(await shown()).toEqual({ kcal: 2000, protein_g: 170, carbs_g: 250, fat_g: null, from: '2027-01-02' })
      expect((await me.call('nutrition_summary', { date: 'yesterday' })).data.day.targets).toMatchObject({ kcal: 2500, protein_g: 150, carbs_g: 250, fat_g: 80 })
    })

    it.each([['protein_g', 'protein'], ['carbs_g', 'carbs'], ['fat_g', 'fat']])('F15: refuses an impossible %s target and keeps the old one', async (key, name) => {
      await me.call('set_nutrition_targets', { [key]: 1000 })
      const r = await me.call('set_nutrition_targets', { [key]: 20000 })
      expect(r.isError).toBe(true)
      expect(r.text).toMatch(new RegExp(`^Not saved.*${name} target.*1,000 g`))
      expect(await shown()).toMatchObject({ [key]: 1000 })
    })

    it('works with only a protein target', async () => {
      await me.call('set_nutrition_targets', { protein_g: 170 })
      await me.log(quick(500, 40))
      const r = await me.call('nutrition_summary')
      expect(r.data.day.left).toEqual({ kcal: null, protein_g: 130, carbs_g: null, fat_g: null })
    })

    it.each([[1199, /1,200/], [6001, /6,000/], [-5, /1,200/]])('F15: refuses %i kcal with a clear reason and keeps the old target', async (kcal, says) => {
      await me.call('set_nutrition_targets', { kcal: 2000 })
      const r = await me.call('set_nutrition_targets', { kcal, protein_g: 100 })
      expect(r.isError).toBe(true)
      expect(r.text).toMatch(/^Not saved/)
      expect(r.text).toMatch(says)
      expect(await shown()).toMatchObject({ kcal: 2000, protein_g: null })
    })

    it('F15: 1,200 and 6,000 themselves are fine', async () => {
      expect((await me.call('set_nutrition_targets', { kcal: 1200 })).isError).toBe(false)
      expect((await me.call('set_nutrition_targets', { kcal: 6000 })).isError).toBe(false)
      expect(await shown()).toMatchObject({ kcal: 6000 })
    })
  })

  describe('how am I going', () => {
    it('I12, F16: 1,200 eaten and 1,000 left, 90 g protein eaten and 80 g left', async () => {
      await me.call('set_nutrition_targets', { kcal: 2200, protein_g: 170 })
      await me.log(quick(500, 40, { slot: 'breakfast' }))
      await me.log(quick(700, 50))
      const r = await me.call('nutrition_summary')
      expect(r.data.day).toMatchObject({ date: '2027-01-02', totals: { kcal: 1200, protein_g: 90 }, left: { kcal: 1000, protein_g: 80 } })
      expect(r.data.day.meals).toHaveLength(2)
      expect(r.text).toMatch(/1,200 of 2,200 kcal \(1,000 left\)/)
      expect(r.text).toMatch(/90 of 170 g protein \(80 left\)/)
      expect(r.text).toContain('Plate 700')
    })

    it('says how far over', async () => {
      await me.call('set_nutrition_targets', { kcal: 1200 })
      await me.log(quick(1350, 40))
      const r = await me.call('nutrition_summary')
      expect(r.data.day.left.kcal).toBe(-150)
      expect(r.text).toMatch(/1,350 of 1,200 kcal \(150 over\)/)
    })

    it('F18: with no targets, gives the totals and says none are set', async () => {
      await me.log(quick(500, 40))
      for (const period of ['day', 'week']) {
        const r = await me.call('nutrition_summary', { period })
        expect(r.isError).toBe(false)
        expect(r.text).toMatch(/500 kcal/)
        expect(r.text).toMatch(/No targets set yet/)
      }
    })

    it('a day with nothing logged is said to be empty, not zero', async () => {
      const r = await me.call('nutrition_summary')
      expect(r.text).toMatch(/Nothing logged/)
      expect(r.data.day).toMatchObject({ logged: false, totals: null })
      expect((await me.call('nutrition_summary', { date: '2027-01-03' })).isError).toBe(true)
    })

    it('I13, F14, F17: each day against its own target, averages over logged days, 2 days with nothing', async () => {
      // 2,500 from 20 December, changed to 2,000 on Wednesday 30 December.
      await me.call('set_nutrition_targets', { kcal: 2500, protein_g: 150 }, '2026-12-20T02:00:00Z')
      await me.call('set_nutrition_targets', { kcal: 2000 }, '2026-12-30T02:00:00Z')
      const eaten: Record<string, number> = { '2026-12-26': 4000, '2026-12-27': 2400, '2026-12-29': 2600, '2026-12-30': 2100, '2027-01-01': 1900, '2027-01-02': 1500 }
      for (const [date, kcal] of Object.entries(eaten)) await me.log(quick(kcal, 100, { date }))
      await me.log(quick(500, 50, { slot: 'dinner' })) // today is 2,000 in two meals

      const r = await me.call('nutrition_summary', { period: 'week' })
      const week = r.data.week
      expect(week.days.map((d: { date: string; totals: { kcal: number } | null; targets: { kcal: number }; left: { kcal: number } | null }) =>
        [d.date, d.totals?.kcal ?? null, d.targets.kcal, d.left?.kcal ?? null])).toEqual([
        ['2026-12-27', 2400, 2500, 100],
        ['2026-12-28', null, 2500, null],
        ['2026-12-29', 2600, 2500, -100],
        ['2026-12-30', 2100, 2000, -100],
        ['2026-12-31', null, 2000, null],
        ['2027-01-01', 1900, 2000, 100],
        ['2027-01-02', 2000, 2000, 0],
      ])
      expect(week).toMatchObject({ daysLogged: 5, daysNotLogged: 2, average: { kcal: 2200, protein_g: 110 }, averageLeft: { kcal: 0, protein_g: 40 } })
      expect(r.text).toMatch(/2 days have nothing logged/)
      expect(r.text).toMatch(/Average over the 5 days logged: 2,200 kcal/)
      expect(r.text).toMatch(/2026-12-29.*2,600 of 2,500 kcal \(100 over\)/)
      expect(r.text).toMatch(/2026-12-30.*2,100 of 2,000 kcal \(100 over\)/)
      expect(r.text).toMatch(/2026-12-31.*nothing logged/)
      // The protein target set first still applies after only the calories changed.
      expect(week.days[6].targets.protein_g).toBe(150)
    })

    it('days before the first target say so, and do not count towards the comparison', async () => {
      await me.log(quick(3000, 100, { date: 'yesterday' }))
      await me.call('set_nutrition_targets', { kcal: 2000 })
      await me.log(quick(1800, 100))
      const { data, text } = await me.call('nutrition_summary', { period: 'week' })
      expect(data.week.days[5].targets).toBeNull()
      expect(data.week).toMatchObject({ average: { kcal: 2400 }, averageLeft: { kcal: 200, protein_g: null } })
      expect(text).toMatch(/2027-01-01.*3,000 kcal.*no target/)
    })

    it('no days logged at all', async () => {
      const r = await me.call('nutrition_summary', { period: 'week' })
      expect(r.data.week).toMatchObject({ daysLogged: 0, daysNotLogged: 7, average: null })
      expect(r.text).toMatch(/Nothing logged/)
    })
  })

  describe('only my data (I14, N7)', () => {
    it('the connector shows a second person nothing, and will not change or delete', async () => {
      const meal = await me.log(dinner)
      await me.call('set_nutrition_targets', { kcal: 2200 })
      const other = await person('other')
      expect(await other.mealsOn()).toEqual([])
      const s = await other.call('nutrition_summary')
      expect(s.text).toMatch(/Nothing logged/)
      expect(s.text).toMatch(/No targets set yet/)
      for (const [tool, args] of [['update_meal', { dish: 'Mine now' }], ['delete_meal', {}]] as const) {
        const r = await other.call(tool, { meal_id: meal.id, ...args })
        expect(r.isError, tool).toBe(true)
        expect(r.text).toMatch(/Couldn't find that meal/)
      }
      await other.call('set_nutrition_targets', { kcal: 1500 })
      expect(await me.mealsOn()).toEqual([meal])
      expect((await me.call('nutrition_summary')).data.day.targets.kcal).toBe(2200)
    })

    it('so does the database itself, for reading, adding, changing and deleting', async () => {
      const meal = await me.log(dinner)
      await me.call('set_nutrition_targets', { kcal: 2200 })
      const other = await person('other')
      const theirs = await other.log(dinner)
      const before = {
        meals: (await admin().from('meals').select('*').eq('user_id', me.id)).data,
        targets: (await admin().from('nutrition_targets').select('*').eq('user_id', me.id)).data,
      }
      expect(before.meals).toHaveLength(1)
      expect(before.targets).toHaveLength(1)
      const row = { eaten_on: '2027-01-02', eaten_time: '12:00', slot: 'lunch', dish: 'Sneaky', confidence: 'low', items: [{ ...rice, from_label: false }] }

      // Read, items included (they live in the meal's own row).
      expect((await other.db.from('meals').select('id, items').eq('id', meal.id)).data).toEqual([])
      expect((await other.db.from('nutrition_targets').select('*').eq('user_id', me.id)).data).toEqual([])
      // Add.
      expect((await other.db.from('meals').insert({ ...row, user_id: me.id })).error?.message).toMatch(/row-level security/)
      expect((await other.db.from('nutrition_targets').insert({ user_id: me.id, effective_from: '2026-01-01', kcal: 1500 })).error?.message).toMatch(/row-level security/)
      // Change: their rows aren't there to change, and your own can't be handed over.
      expect((await other.db.from('meals').update({ items: row.items }).eq('id', meal.id).select('id')).data).toEqual([])
      expect((await other.db.from('nutrition_targets').update({ kcal: 1300 }).eq('user_id', me.id).select('kcal')).data).toEqual([])
      expect((await other.db.from('meals').update({ user_id: me.id }).eq('id', theirs.id)).error?.message).toMatch(/row-level security/)
      // Taking over the row by saving over its id.
      expect((await other.db.from('meals').upsert({ ...row, id: meal.id, user_id: other.id })).error).not.toBeNull()
      // Delete.
      expect((await other.db.from('meals').delete().eq('id', meal.id).select('id')).data).toEqual([])
      expect((await other.db.from('nutrition_targets').delete().eq('user_id', me.id).select('kcal')).data).toEqual([])
      // Not signed in at all.
      const anon = createClient(env!.API_URL, env!.ANON_KEY, { auth: { persistSession: false } })
      expect((await anon.from('meals').select('id')).data ?? []).toEqual([])
      expect((await anon.from('nutrition_targets').select('kcal')).data ?? []).toEqual([])
      expect((await anon.from('meals').insert({ ...row, user_id: me.id })).error).not.toBeNull()

      expect((await admin().from('meals').select('*').eq('user_id', me.id)).data).toEqual(before.meals)
      expect((await admin().from('nutrition_targets').select('*').eq('user_id', me.id)).data).toEqual(before.targets)
      // And the owner can do all four directly, as the iPhone app will.
      expect((await me.db.from('meals').update({ dish: 'Mine' }).eq('id', meal.id).select('dish')).data).toEqual([{ dish: 'Mine' }])
      expect((await me.db.from('meals').insert({ ...row, user_id: me.id })).error).toBeNull()
      expect((await me.db.from('meals').delete().eq('id', meal.id).select('id')).data).toHaveLength(1)
    })

    it('N9: deleting the account deletes its meals and targets, and nobody else\'s', async () => {
      await me.log(dinner)
      await me.call('set_nutrition_targets', { kcal: 2200 })
      const other = await person('other')
      await other.log(dinner)
      const res = await handleDeleteAccount(new Request('http://x', { method: 'POST', headers: { authorization: `Bearer ${me.accessToken}` }, body: '{}' }), {
        config: { jwtSecret: env!.JWT_SECRET, googleAudiences: [], appleAudiences: [], devLoginEnabled: false, livekit: null },
        users: supabaseUserStore(env!.API_URL, env!.SERVICE_ROLE_KEY),
      })
      expect(res.status).toBe(200)
      expect((await admin().from('meals').select('id').eq('user_id', me.id)).data).toEqual([])
      expect((await admin().from('nutrition_targets').select('kcal').eq('user_id', me.id)).data).toEqual([])
      expect(await other.mealsOn()).toHaveLength(1)
    })
  })

  describe('all or nothing (N10)', () => {
    /** The real repo, with the last item spoiled on its way to the database, so the save fails part way through the items. */
    const spoiled: Partial<McpDeps> = {
      makeRepo: async userId => {
        const repo = await supabaseRepo({ ...deps.supabase, userId })
        const spoil = <T extends { items?: Item[] }>(m: T): T => ({ ...m, items: m.items?.map((i, n, all) => (n === all.length - 1 ? { ...i, kcal: -1 } : i)) })
        return {
          ...repo,
          insertMeal: (m: Parameters<GymRepo['insertMeal']>[0]) => repo.insertMeal(spoil(m)),
          updateMeal: (id: string, p: Parameters<GymRepo['updateMeal']>[1]) => repo.updateMeal(id, spoil(p)),
        }
      },
    }

    it('a save that fails part way leaves no meal, and says it was not saved', async () => {
      const r = await me.call('log_meal', dinner, SAT_1PM, spoiled)
      expect(r.isError).toBe(true)
      expect(r.text).toMatch(/^Not saved/)
      expect((await admin().from('meals').select('id').eq('user_id', me.id)).data).toEqual([])
    })

    it('a change that fails part way leaves the meal as it was, and says so', async () => {
      const meal = await me.log(dinner)
      const r = await me.call('update_meal', { meal_id: meal.id, dish: 'Half done', items: [{ ...chicken, kcal: 495 }, rice] }, SAT_1PM, spoiled)
      expect(r.isError).toBe(true)
      expect(r.text).toMatch(/^Not changed/)
      expect(await me.mealsOn()).toEqual([meal])
    })

    it('failed deletes and target saves say so too', async () => {
      const meal = await me.log(dinner)
      const broken: Partial<McpDeps> = {
        makeRepo: async userId => ({
          ...(await supabaseRepo({ ...deps.supabase, userId })),
          deleteMeal: async () => { throw new Error('boom') },
          saveTargets: async () => { throw new Error('boom') },
        }),
      }
      const d = await me.call('delete_meal', { meal_id: meal.id }, SAT_1PM, broken)
      expect(d.isError).toBe(true)
      expect(d.text).toMatch(/^Not deleted/)
      const t = await me.call('set_nutrition_targets', { kcal: 2000 }, SAT_1PM, broken)
      expect(t.isError).toBe(true)
      expect(t.text).toMatch(/^Not saved/)
    })

    it('a change that worked is not called a failure because the day total could not be read after it', async () => {
      const meal = await me.log(dinner)
      const noTotals: Partial<McpDeps> = {
        makeRepo: async userId => ({ ...(await supabaseRepo({ ...deps.supabase, userId })), targetsUpTo: async () => { throw new Error('boom') } }),
      }
      const r = await me.call('update_meal', { meal_id: meal.id, slot: 'lunch' }, SAT_1PM, noTotals)
      expect(r.isError).toBe(false)
      expect(r.text).toMatch(/^Changed/)
      expect((await me.mealsOn())[0].slot).toBe('lunch')
    })

    it('the database refuses a bad meal or target whoever writes it', async () => {
      const good = { user_id: me.id, eaten_on: '2027-01-02', eaten_time: '12:00', slot: 'lunch', dish: 'Rice', confidence: 'low', items: [{ ...rice, from_label: false }] }
      const withItem = (over: Args) => ({ ...good, items: [good.items[0], { ...good.items[0], ...over }] })
      for (const [why, row] of Object.entries({
        'no items': { ...good, items: [] },
        'items not a list': { ...good, items: { name: 'Rice' } },
        'an item that is not an object': { ...good, items: [1] },
        '31 items': { ...good, items: Array.from({ length: 31 }, () => good.items[0]) },
        'negative kcal': withItem({ kcal: -1 }),
        'words for a number': withItem({ protein_g: 'lots' }),
        'a missing number': withItem({ fat_g: undefined }),
        'no name': withItem({ name: '' }),
        'no amount': withItem({ amount: undefined }),
        'over 5,000 kcal': withItem({ kcal: 4900 }),
        'an unknown slot': { ...good, slot: 'brunch' },
        'an estimate with no confidence': { ...good, confidence: null },
        'more than the whole dish': { ...good, share_ate: 5, share_of: 4 },
        'half a share': { ...good, share_ate: 1 },
      })) {
        expect((await me.db.from('meals').insert(row)).error, why).not.toBeNull()
      }
      for (const bad of [{ kcal: 1199 }, { kcal: 6001 }, { protein_g: -1 }]) {
        expect((await me.db.from('nutrition_targets').insert({ user_id: me.id, effective_from: '2027-01-02', ...bad })).error).not.toBeNull()
      }
      expect((await admin().from('meals').select('id').eq('user_id', me.id)).data).toEqual([])
      expect((await me.db.from('meals').insert(good)).error).toBeNull()
    })
  })

  describe('privacy (N8)', () => {
    afterEach(() => { vi.restoreAllMocks() })

    it('no meal tool takes a photo, a file or a link', async () => {
      const { tools } = await rpc(me.token, 'tools/list', {}, deps)
      const mine = (tools as { name: string; inputSchema: object }[]).filter(t => /meal|nutrition/.test(t.name))
      expect(mine).toHaveLength(6)
      const keys: string[] = []
      JSON.stringify(mine.map(t => t.inputSchema), (k, v) => { keys.push(k); return v })
      expect(keys.filter(k => /photo|image|picture|file|url|base64/i.test(k))).toEqual([])
    })

    it('what was eaten is not written to any log, even when a save fails', async () => {
      const marker = `zzfood${randomBytes(6).toString('hex')}`
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => vi.spyOn(console, m))
      const secret = { ...dinner, dish: marker, description: marker, items: [{ ...chicken, name: marker, amount: marker }] }
      const meal = await me.log(secret)
      await me.call('log_meal', secret) // the repeat check
      await me.call('update_meal', { meal_id: meal.id, dish: `${marker} 2` })
      await me.call('nutrition_summary', { period: 'week' })
      // Refused by the database, straight past the connector's own checks.
      const bad = await me.db.from('meals').insert({ user_id: me.id, eaten_on: '2027-01-02', eaten_time: '12:00', slot: 'lunch', dish: marker, items: [{ name: marker, kcal: marker }] })
      expect(bad.error).not.toBeNull()
      expect(JSON.stringify(bad.error)).not.toContain(marker)
      await me.call('delete_meal', { meal_id: meal.id })
      expect(JSON.stringify(spies.flatMap(s => s.mock.calls))).not.toContain(marker)
      for (const log of ['postgres.log', 'postgrest.log', 'proxy.log'].map(f => path.join(LOCALDB, f)).filter(existsSync)) {
        expect(readFileSync(log, 'utf8').includes(marker), log).toBe(false)
      }
    })

    it('a null character never reaches the database, so it cannot fail there and be logged', async () => {
      const marker = `zzfood${randomBytes(6).toString('hex')}`
      const odd = `${marker}\u0000 pie`
      const clean = `${marker} pie`
      const words = { dish: odd, description: odd, items: [{ ...chicken, name: odd, amount: odd }] }
      const saved = { dish: clean, description: clean, items: [{ ...chicken, name: clean, amount: clean }] }
      const logged = await me.call('log_meal', { ...dinner, ...words })
      const other = await me.log({ ...dinner, slot: 'lunch' })
      const changed = await me.call('update_meal', { meal_id: other.id, ...words })
      for (const log of ['postgres.log', 'postgrest.log', 'proxy.log'].map(f => path.join(LOCALDB, f)).filter(existsSync)) {
        expect(readFileSync(log, 'utf8').includes(marker), log).toBe(false)
      }
      for (const r of [logged, changed]) {
        expect(r.isError, r.text).toBe(false)
        expect(r.data.meal).toMatchObject(saved)
      }
      // Nothing but null characters is the same as empty.
      const empty = await me.call('log_meal', { ...dinner, dish: '\u0000' })
      expect(empty.isError).toBe(true)
      expect(empty.text).toMatch(/^Not saved.*dish needs a name/)
    })

    it('N9: the privacy page covers food', () => {
      const text = renderToStaticMarkup(createElement(PrivacyPage)).replace(/<[^>]+>/g, ' ')
      expect(text).toMatch(/Your meals/)
      expect(text).toMatch(/nutrition targets/i)
      expect(text).toMatch(/photos? .*never/i)
      expect(text).toMatch(/delete your account and all your workouts, meals/)
    })
  })

  describe('what Claude is told', () => {
    it('hints: which tools only read, which add, which change or delete', async () => {
      const { tools } = await rpc(me.token, 'tools/list', {}, deps)
      const hints = Object.fromEntries((tools as { name: string; title: string; annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean } }[])
        .filter(t => /meal|nutrition/.test(t.name))
        .map(t => [t.name, [!!t.title && t.title === t.annotations.title, t.annotations.readOnlyHint, t.annotations.destructiveHint]]))
      expect(hints).toEqual({
        log_meal: [true, false, false],
        update_meal: [true, false, true],
        delete_meal: [true, false, true],
        meals_on_date: [true, true, false],
        nutrition_summary: [true, true, false],
        set_nutrition_targets: [true, false, true],
      })
    })

    it('the instructions cover the journeys, and stay short', async () => {
      const { instructions } = await rpc(me.token, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } }, deps)
      for (const [journey, says] of Object.entries({
        'I1, I6 read back and wait for a yes': /before saving a meal, read back .*get a yes/i,
        'I2 the words beat the photo': /beats the photo/i,
        'I4 labels': /label/i,
        'I5 share': /share/i,
        'I6 one question': /one question/i,
        'I8 same again': /same/i,
        'I10 which one': /ask which/i,
        'N10 never say saved': /only (when|if|after) the tool says/i,
        'N11 a guide': /not medical advice/i,
        'N11 a professional': /pregnan.*eating disorder.*medical condition.*(doctor|dietitian)/i,
      })) expect(instructions, journey).toMatch(says)
      expect(instructions.length).toBeLessThan(4500)
    })
  })

  it('N5: with a year of meals, 95 in 100 calls to each tool answer within 2 seconds', async () => {
    const start = Date.UTC(2026, 0, 4)
    const slots = ['breakfast', 'lunch', 'dinner', 'snack']
    const rows = Array.from({ length: 1500 }, (_, i) => ({
      user_id: me.id, eaten_on: new Date(start + Math.floor((i * 364) / 1500) * 86_400_000).toISOString().slice(0, 10), eaten_time: '12:00',
      slot: slots[i % 4], dish: `Meal ${i}`, confidence: 'medium', items: [chicken, rice, { ...rice, name: 'Peas' }].map(x => ({ ...x, from_label: false })),
    }))
    expect((await admin().from('meals').insert(rows)).error).toBeNull()
    await me.call('set_nutrition_targets', { kcal: 2200, protein_g: 170 }, '2026-01-04T02:00:00Z')

    const ids: string[] = []
    const calls: Record<string, (i: number) => Promise<{ isError: boolean; text: string; data?: Args }>> = {
      log_meal: i => me.call('log_meal', { ...dinner, dish: `Timed ${i}` }),
      meals_on_date: () => me.call('meals_on_date', { date: 'yesterday' }),
      nutrition_summary: i => me.call('nutrition_summary', { period: i % 2 ? 'week' : 'day' }),
      update_meal: i => me.call('update_meal', { meal_id: ids[i], slot: 'lunch' }),
      set_nutrition_targets: i => me.call('set_nutrition_targets', { kcal: 2000 + i }),
      delete_meal: i => me.call('delete_meal', { meal_id: ids[i] }),
    }
    for (const [tool, run] of Object.entries(calls)) {
      const took: number[] = []
      for (let i = 0; i < 100; i++) {
        const t = performance.now()
        const r = await run(i)
        took.push(performance.now() - t)
        expect(r.isError, `${tool}: ${r.text}`).toBe(false)
        if (tool === 'log_meal') ids.push((r.data!.meal as Meal).id)
      }
      expect(took.sort((a, b) => a - b)[94], tool).toBeLessThan(2000)
    }
  }, 180_000)
})

async function describeTool(me: Person, name: string) {
  const { tools } = await rpc(me.token, 'tools/list', {}, deps)
  return { body: JSON.stringify((tools as { name: string }[]).find(t => t.name === name) ?? '') }
}
