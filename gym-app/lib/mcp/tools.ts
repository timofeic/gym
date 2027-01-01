import * as logic from './logic'
import type { Exercise, LocalDate } from './logic'
import type { Entry, GoalPatch, GoalRow, GoalStatus, GymRepo, MeasurementRow } from './repo'

// What the connector can do. Framework free, so tests call it with a real or
// fake repo. Mirrors agent/gym_agent/tools.py. Each method returns a short
// plain-English answer plus structured data for clients that use it.

export type ToolResult = { text: string; data?: Record<string, unknown>; isError?: boolean }

const ok = (text: string, data?: Record<string, unknown>): ToolResult => ({ text, data })
const problem = (text: string): ToolResult => ({ text, isError: true })
/** Problems joined for the start of a sentence: "Not saved. A 1RM target must be…". */
const issueText = (issues: string[]) => { const t = issues.join('; '); return t.charAt(0).toUpperCase() + t.slice(1) }

function entryIssues(sets: number, reps: number, weight: number) {
  const issues = logic.validateEntry(sets, reps, weight)
  if (!Number.isInteger(sets) || !Number.isInteger(reps)) issues.push('sets and reps must be whole numbers')
  return issues
}

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

export type LogEntryInput = { exercise: string; sets: number; reps: number; weight: number }

const METRIC_ALIASES: Record<string, string> = {
  '1rm': logic.ONE_REP_MAX, e1rm: logic.ONE_REP_MAX, one_rep_max: logic.ONE_REP_MAX, '1_rep_max': logic.ONE_REP_MAX,
  max: logic.ONE_REP_MAX, strength: logic.ONE_REP_MAX, exercise_1rm: logic.ONE_REP_MAX, estimated_1rm: logic.ONE_REP_MAX,
  workouts: logic.WORKOUTS_PER_WEEK, workouts_per_week: logic.WORKOUTS_PER_WEEK, sessions_per_week: logic.WORKOUTS_PER_WEEK,
  gym_sessions_per_week: logic.WORKOUTS_PER_WEEK, workouts_a_week: logic.WORKOUTS_PER_WEEK,
}
const GOAL_STATUSES: GoalStatus[] = ['active', 'achieved', 'dropped']
const SOURCE_NAMES: Record<string, string> = { manual: 'logged by hand', apple_health: 'Apple Health' }

export class GymTools {
  constructor(
    private repo: GymRepo,
    private tz: string,
    private now: () => Date = () => new Date(),
  ) {}

  private zone(override?: string) {
    return override && logic.isValidTimeZone(override) ? override : this.tz
  }

  private async visible() {
    return logic.visibleExercises(await this.repo.allExercises(), this.repo.userId)
  }

  private async resolve(name: string): Promise<{ ex: Exercise | null; why: string }> {
    const m = logic.matchExercise(name, await this.visible())
    if (m.exercise) return { ex: m.exercise, why: '' }
    if (m.candidates.length) {
      return { ex: null, why: `"${name}" could be ${m.candidates.slice(0, 3).map(c => c.name).join(', ')}. Ask which one.` }
    }
    return { ex: null, why: `No exercise called "${name}" in the library. Offer to add it.` }
  }

  /** "2026-11-09", "today", "yesterday", "monday" or "last monday" (the most recent one before today). */
  resolveDay(text: string, tz: string): LocalDate | null {
    const t = text.trim().toLowerCase()
    const iso = logic.parseIsoDate(t)
    if (iso) return iso
    const today = logic.localDate(this.now(), tz)
    const shift = (n: number) => {
      const d = new Date(Date.UTC(today.year, today.month - 1, today.day - n))
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
    }
    if (t === 'today') return today
    if (t === 'yesterday') return shift(1)
    const wd = DAY_NAMES.indexOf(t.replace(/^(last|on)\s+/, ''))
    if (wd < 0) return null
    const todayWd = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay()
    return shift(((todayWd - wd + 7) % 7) || 7)
  }

  private dateLine(tz: string) {
    const d = logic.localDate(this.now(), tz)
    const weekday = new Date(Date.UTC(d.year, d.month - 1, d.day)).toLocaleDateString('en-AU', { weekday: 'long', timeZone: 'UTC' })
    return `(Today is ${weekday} ${logic.isoDate(d)}, ${tz}.)`
  }

  // Reading ------------------------------------------------------------------

  async listExercises(category?: string): Promise<ToolResult> {
    let rows = await this.visible()
    if (category?.trim()) {
      const want = category.trim().toLowerCase()
      rows = rows.filter(r => (r.categories ?? []).some(c => c.toLowerCase() === want))
    }
    if (!rows.length) return ok(category ? `No exercises in ${category}.` : 'The library is empty.', { exercises: [] })
    const exercises = rows.map(r => ({
      name: r.name,
      categories: r.categories ?? [],
      defaults: { sets: r.sets, reps: r.reps, weight: Number(r.weight ?? 0) },
      kind: r.user_id ? (r.parent_exercise_id ? 'edited' : 'yours') : 'built-in',
    }))
    return ok(`Exercises: ${rows.map(r => r.name).join(', ')}.`, { exercises })
  }

  async listCategories(): Promise<ToolResult> {
    const cats = await this.repo.categories()
    return ok(cats.length ? `Categories: ${cats.map(c => c.name).join(', ')}.` : 'No categories yet.', {
      categories: cats.map(c => c.name),
    })
  }

  async recentWorkouts(limit = 5, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const n = Math.max(1, Math.min(Math.trunc(limit) || 5, 20))
    const rows = await this.repo.recentWorkouts(n)
    if (!rows.length) return ok('No workouts logged yet.', { workouts: [] })
    const now = this.now()
    return ok(`${rows.map(w => this.listing(w, tz, now)).join('\n')}\n${this.dateLine(tz)}`, {
      workouts: rows.map(w => this.workoutData(w, tz)),
    })
  }

  async workoutsOn(day: string, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const d = this.resolveDay(day, tz)
    if (!d) return problem(`Give the date as year-month-day, like 2026-11-09, or a day name. ${this.dateLine(tz)}`)
    const [start, end] = logic.dayBounds(d, tz)
    const rows = await this.repo.workoutsBetween(start, end)
    if (!rows.length) return ok(`No workout ${logic.onDay(start, tz, this.now())}. ${this.dateLine(tz)}`, { date: logic.isoDate(d), workouts: [] })
    const now = this.now()
    return ok(`${rows.map(w => this.listing(w, tz, now)).join('\n')}`, {
      date: logic.isoDate(d),
      workouts: rows.map(w => this.workoutData(w, tz)),
    })
  }

  private workoutData(w: logic.WorkoutRow, tz: string) {
    return {
      id: w.id,
      date: logic.isoDate(logic.localDate(new Date(w.date), tz)),
      exercises: (w.workout_exercises ?? []).map(we => ({
        entryId: we.id, name: we.exercises?.name ?? null, sets: we.sets, reps: we.reps, weightKg: Number(we.weight),
      })),
    }
  }

  /** One workout as text, with the ids the editing tools need on a second line. */
  private listing(w: logic.WorkoutRow, tz: string, now: Date) {
    const ids = (w.workout_exercises ?? []).map(we => `${we.exercises?.name ?? 'entry'} ${we.id}`).join(', ')
    return `${logic.summariseWorkout(w, tz, now)}\n  ids: workout ${w.id}${ids ? `; entries: ${ids}` : ''}`
  }

  /** The workout if it exists and belongs to this person. */
  private async ownWorkout(id: string) {
    const w = await this.repo.getWorkout(String(id ?? ''))
    return w && (!w.user_id || w.user_id === this.repo.userId) ? w : null
  }

  async exerciseHistory(exercise: string, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const { ex, why } = await this.resolve(exercise)
    if (!ex) return problem(why)
    const hist = await this.repo.exerciseHistory(ex.id)
    if (!hist.length) return ok(`No ${ex.name} logged yet.`, { exercise: ex.name, sessions: [] })
    const now = this.now()
    const recent = hist.slice(-5)
    const parts = recent.map(h => `${logic.friendlyDate(new Date(h.date), tz, now)} ${logic.describeEntry('', h.sets, h.reps, h.weight)}`)
    const first = Number(hist[0].weight), last = Number(hist[hist.length - 1].weight)
    const best = Math.max(...hist.map(h => Number(h.weight)))
    let trend = 'flat'
    let trendText = ''
    if (hist.length > 1 && last !== first) {
      trend = last > first ? 'up' : 'down'
      trendText = ` Overall ${trend} from ${logic.fmtKg(first)} to ${logic.fmtKg(last)} over ${hist.length} sessions.`
    }
    return ok(`${ex.name}, last ${recent.length}: ${parts.join('; ')}.${trendText} Heaviest: ${logic.fmtKg(best)}.`, {
      exercise: ex.name,
      trend,
      sessionCount: hist.length,
      heaviestKg: best,
      sessions: hist.map(h => ({
        date: logic.isoDate(logic.localDate(new Date(h.date), tz)), sets: h.sets, reps: h.reps, weightKg: Number(h.weight),
      })),
    })
  }

  async weeklySets(timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const now = this.now()
    const start = logic.weekStart(now, tz)
    const rows = await this.repo.workoutsBetween(start, new Date(now.getTime() + 86_400_000))
    const totals = logic.weeklySets(rows)
    const since = logic.isoDate(logic.localDate(start, tz))
    if (!Object.keys(totals).length) return ok(`No sets logged since Sunday (${since}).`, { weekStart: since, sets: {} })
    return ok(`Sets since Sunday (${since}): ${Object.entries(totals).map(([k, v]) => `${k} ${v}`).join(', ')}.`, {
      weekStart: since,
      sets: totals,
    })
  }

  async suggestWeight(exercise: string): Promise<ToolResult> {
    const { ex, why } = await this.resolve(exercise)
    if (!ex) return problem(why)
    const hist = await this.repo.exerciseHistory(ex.id)
    const reps = ex.reps || 8
    const { weight, why: reason } = logic.suggestNextWeight(hist, reps, Number(ex.weight ?? 0))
    const sets = hist.length ? hist[hist.length - 1].sets : ex.sets || 3
    return ok(`${ex.name}: try ${logic.describeEntry('', sets, reps, weight)}. ${reason}`, {
      exercise: ex.name, sets, reps, weightKg: weight, reason,
    })
  }

  // Writing ------------------------------------------------------------------

  /** Checks entries and turns names into exercises. Saves nothing. */
  private async checkEntries(entries: LogEntryInput[]) {
    const visible = await this.visible()
    const rows: Entry[] = []
    const names: string[] = []
    const problems: string[] = []
    for (const e of entries) {
      const m = logic.matchExercise(String(e.exercise ?? ''), visible)
      if (!m.exercise) {
        problems.push(m.candidates.length
          ? `"${e.exercise}" could be ${m.candidates.slice(0, 3).map(c => c.name).join(', ')}`
          : `"${e.exercise}" isn't in the library`)
        continue
      }
      const sets = Number(e.sets), reps = Number(e.reps), weight = Number(e.weight ?? 0)
      const issues = entryIssues(sets, reps, weight)
      if (issues.length) {
        problems.push(`${m.exercise.name}: ${issues.join('; ')}`)
        continue
      }
      rows.push({ exercise_id: m.exercise.id, sets, reps, weight })
      names.push(m.exercise.name)
    }
    return { rows, names, problems }
  }

  /**
   * Logs exercises. By default they go into the person's workout for that day
   * if there is one, so logging set by set through one gym visit stays one
   * workout. `newWorkout` starts a separate one; `workoutId` picks one.
   */
  async logWorkout(
    entries: LogEntryInput[], day?: string, timezone?: string,
    opts: { workoutId?: string; newWorkout?: boolean } = {},
  ): Promise<ToolResult> {
    if (!entries?.length) return problem('Nothing to log.')
    const tz = this.zone(timezone)
    const { rows, names, problems } = await this.checkEntries(entries)
    if (problems.length) return problem(`Not saved. ${problems.join('. ')}.`)
    const said = rows.map((r, i) => logic.describeEntry(names[i], r.sets, r.reps, r.weight))
    const now = this.now()

    let target: logic.WorkoutRow | null = null
    let when: Date | undefined
    if (opts.workoutId) {
      target = await this.ownWorkout(opts.workoutId)
      if (!target) return problem("Not saved. Couldn't find that workout. Use recent_workouts or workouts_on_date to get its id.")
    } else {
      const today = logic.localDate(now, tz)
      let d = today
      if (day?.trim()) {
        const r = this.resolveDay(day, tz)
        if (!r) return problem('Not saved. Give the date as year-month-day.')
        if (logic.isoDate(r) > logic.isoDate(today)) return problem("Not saved. That date hasn't happened yet.")
        d = r
      }
      // Midday local time keeps a past day on the right day in every view.
      if (logic.isoDate(d) !== logic.isoDate(today)) when = logic.zonedTime(d.year, d.month, d.day, tz, 12)
      if (!opts.newWorkout) {
        const [start, end] = logic.dayBounds(d, tz)
        target = (await this.repo.workoutsBetween(start, end))[0] ?? null // newest that day
      }
    }

    if (!target) {
      const workout = await this.repo.logWorkout(rows, when)
      const dateLabel = logic.friendlyDateInSentence(new Date(workout.date), tz, now)
      return ok(`Saved a new workout for ${dateLabel}: ${said.join('; ')}.\n  ids: workout ${workout.id}`, {
        workoutId: workout.id, date: logic.isoDate(logic.localDate(new Date(workout.date), tz)), addedToExisting: false,
      })
    }

    // Same exercise, reps and weight as a line already there: count it as more sets.
    const lines = (target.workout_exercises ?? []).map(we => ({ id: we.id!, exercise_id: we.exercise_id ?? we.exercises?.id, sets: we.sets, reps: we.reps, weight: Number(we.weight) }))
    const inserts: Entry[] = []
    for (const r of rows) {
      const same = lines.find(l => l.exercise_id === r.exercise_id && l.reps === r.reps && l.weight === r.weight && l.sets + r.sets <= logic.LIMITS.sets[1])
      if (same) {
        same.sets += r.sets
        await this.repo.updateEntry(same.id, { sets: same.sets })
      } else {
        const fresh = inserts.find(l => l.exercise_id === r.exercise_id && l.reps === r.reps && l.weight === r.weight && l.sets + r.sets <= logic.LIMITS.sets[1])
        if (fresh) fresh.sets += r.sets
        else inserts.push({ ...r })
      }
    }
    if (inserts.length) await this.repo.addEntries(target.id, inserts)
    const updated = (await this.repo.getWorkout(target.id)) ?? target
    const where = logic.workoutOnDay(new Date(updated.date), tz, now)
    return ok(`Added to ${where}: ${said.join('; ')}. It now has ${this.entriesText(updated)}.\n${this.listing(updated, tz, now).split('\n')[1]}`, {
      workoutId: updated.id, date: logic.isoDate(logic.localDate(new Date(updated.date), tz)), addedToExisting: true,
      workout: this.workoutData(updated, tz),
    })
  }

  private entriesText(w: logic.WorkoutRow) {
    const parts = (w.workout_exercises ?? []).map(we => logic.describeEntry(we.exercises?.name ?? 'an exercise', we.sets, we.reps, we.weight))
    return parts.length ? parts.join('; ') : 'nothing in it'
  }

  async updateEntry(input: { entryId: string; exercise?: string; sets?: number; reps?: number; weight?: number }): Promise<ToolResult> {
    const entry = await this.repo.getEntry(String(input.entryId ?? ''))
    if (!entry || (entry.workouts && entry.workouts.user_id !== this.repo.userId)) {
      return problem("Couldn't find that entry. Use workouts_on_date or recent_workouts to get its id.")
    }
    const patch: Partial<Entry> = {}
    let name: string | undefined
    if (input.exercise?.trim()) {
      const { ex, why } = await this.resolve(input.exercise)
      if (!ex) return problem(`Not changed. ${why}`)
      patch.exercise_id = ex.id
      name = ex.name
    }
    if (input.sets !== undefined) patch.sets = Number(input.sets)
    if (input.reps !== undefined) patch.reps = Number(input.reps)
    if (input.weight !== undefined) patch.weight = Number(input.weight)
    if (!Object.keys(patch).length) return problem('Nothing to change.')
    const merged = { sets: patch.sets ?? entry.sets, reps: patch.reps ?? entry.reps, weight: patch.weight ?? Number(entry.weight) }
    const issues = entryIssues(merged.sets, merged.reps, merged.weight)
    if (issues.length) return problem(`Not changed. ${issueText(issues)}.`)
    await this.repo.updateEntry(entry.id, patch)
    if (!name) {
      const w = await this.repo.getWorkout(entry.workout_id)
      name = w?.workout_exercises?.find(we => we.id === entry.id)?.exercises?.name ?? 'That entry'
    }
    const text = logic.describeEntry(name, merged.sets, merged.reps, merged.weight)
    return ok(`Changed to ${text}.`, { entryId: entry.id, workoutId: entry.workout_id, name, sets: merged.sets, reps: merged.reps, weightKg: merged.weight })
  }

  async removeEntry(entryId: string): Promise<ToolResult> {
    const entry = await this.repo.getEntry(String(entryId ?? ''))
    if (!entry || (entry.workouts && entry.workouts.user_id !== this.repo.userId)) {
      return problem("Couldn't find that entry. Use workouts_on_date or recent_workouts to get its id.")
    }
    const before = await this.repo.getWorkout(entry.workout_id)
    const line = before?.workout_exercises?.find(we => we.id === entry.id)
    const text = logic.describeEntry(line?.exercises?.name ?? 'an exercise', entry.sets, entry.reps, entry.weight)
    await this.repo.deleteEntry(entry.id)
    const after = await this.repo.getWorkout(entry.workout_id)
    if (after && !(after.workout_exercises ?? []).length) {
      await this.repo.deleteWorkout(after.id)
      return ok(`Removed ${text}. That was the only thing in the workout, so the workout is gone too.`, { workoutId: entry.workout_id, workoutDeleted: true })
    }
    return ok(`Removed ${text}.${after ? ` The workout now has ${this.entriesText(after)}.` : ''}`, { workoutId: entry.workout_id, workoutDeleted: false })
  }

  async changeWorkoutDate(workoutId: string, day: string, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const w = await this.ownWorkout(workoutId)
    if (!w) return problem("Couldn't find that workout. Use recent_workouts or workouts_on_date to get its id.")
    const d = this.resolveDay(day, tz)
    if (!d) return problem(`Not changed. Give the date as year-month-day, like 2026-11-09, or a day name. ${this.dateLine(tz)}`)
    const now = this.now()
    const when = logic.isoDate(d) === logic.isoDate(logic.localDate(now, tz)) ? now : logic.zonedTime(d.year, d.month, d.day, tz, 12)
    await this.repo.setWorkoutDate(w.id, when)
    return ok(`Moved the workout (${this.entriesText(w)}) to ${logic.friendlyDateInSentence(when, tz, now)}.`, { workoutId: w.id, date: logic.isoDate(d) })
  }

  async deleteWorkout(workoutId: string, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const w = await this.ownWorkout(workoutId)
    if (!w) return problem("Couldn't find that workout. Use recent_workouts or workouts_on_date to get its id.")
    await this.repo.deleteWorkout(w.id)
    return ok(`Deleted the workout from ${logic.friendlyDateInSentence(new Date(w.date), tz, this.now())}: ${this.entriesText(w)}.`, { workoutId: w.id, deleted: true })
  }

  async mergeWorkouts(workoutIds: string[], timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const ids = [...new Set((workoutIds ?? []).map(String))]
    const found = await Promise.all(ids.map(id => this.ownWorkout(id)))
    if (found.some(w => !w)) return problem("Couldn't find one of those workouts. Use recent_workouts or workouts_on_date to get their ids.")
    if (ids.length < 2) return problem('Give two or more different workouts to merge.')
    const workouts = (found as logic.WorkoutRow[]).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    const [keep, ...rest] = workouts // the earliest one: when the visit started
    await this.repo.moveEntries(rest.map(w => w.id), keep.id)
    for (const w of rest) await this.repo.deleteWorkout(w.id)
    const merged = (await this.repo.getWorkout(keep.id))!
    const now = this.now()
    return ok(`Merged ${workouts.length} workouts into one ${logic.onDay(new Date(merged.date), tz, now)}: ${this.entriesText(merged)}.\n${this.listing(merged, tz, now).split('\n')[1]}`, {
      workoutId: merged.id, mergedFrom: rest.map(w => w.id), workout: this.workoutData(merged, tz),
    })
  }

  private async knownCategories(wanted: string[]): Promise<{ cats: string[]; unknown: string[] }> {
    if (!wanted.length) return { cats: [], unknown: [] }
    const byLower = new Map((await this.repo.categories()).map(c => [c.name.toLowerCase(), c.name]))
    const cats: string[] = [], unknown: string[] = []
    for (const w of wanted) {
      const hit = byLower.get(w.trim().toLowerCase())
      if (hit) cats.push(hit)
      else if (w.trim()) unknown.push(w.trim())
    }
    return { cats, unknown }
  }

  async addExercise(input: { name: string; categories?: string[]; sets?: number; reps?: number; weight?: number }): Promise<ToolResult> {
    const name = input.name.trim().replace(/\s+/g, ' ')
    if (!name) return problem('The exercise needs a name.')
    const norm = logic.normalizeName(name)
    const clash = (await this.visible()).find(e => logic.normalizeName(e.name) === norm)
    if (clash) return problem(`There's already an exercise called "${clash.name}".`)
    const sets = input.sets ?? 3, reps = input.reps ?? 10, weight = input.weight ?? 0
    const issues = logic.validateEntry(sets, reps, weight)
    if (issues.length) return problem(`Not added. ${issueText(issues)}.`)
    const { cats, unknown } = await this.knownCategories(input.categories ?? [])
    if (unknown.length) return problem(`Not added. Unknown categories: ${unknown.join(', ')}. Add them first or pick from list_categories.`)
    await this.repo.insertExercise({ name, categories: cats, sets, reps, weight })
    return ok(`Added ${name}${cats.length ? ` under ${cats.join(', ')}` : ''}.`, { name, categories: cats, sets, reps, weightKg: weight })
  }

  async updateExercise(input: {
    exercise: string; newName?: string; categories?: string[]; sets?: number; reps?: number; weight?: number
  }): Promise<ToolResult> {
    const { ex, why } = await this.resolve(input.exercise)
    if (!ex) return problem(why)
    const patch: Partial<Exercise> = {}
    if (input.newName?.trim() && input.newName.trim() !== ex.name) {
      const name = input.newName.trim().replace(/\s+/g, ' ')
      const norm = logic.normalizeName(name)
      const skip = new Set([ex.id, ex.parent_exercise_id])
      const clash = (await this.visible()).find(e => !skip.has(e.id) && logic.normalizeName(e.name) === norm)
      if (clash) return problem(`There's already an exercise called "${clash.name}".`)
      patch.name = name
    }
    if (input.categories) {
      const { cats, unknown } = await this.knownCategories(input.categories)
      if (unknown.length) return problem(`Not changed. Unknown categories: ${unknown.join(', ')}.`)
      patch.categories = cats
    }
    if (input.sets !== undefined) patch.sets = input.sets
    if (input.reps !== undefined) patch.reps = input.reps
    if (input.weight !== undefined) patch.weight = input.weight
    if (!Object.keys(patch).length) return problem('Nothing to change.')
    const merged = {
      sets: Number(patch.sets ?? ex.sets ?? 3), reps: Number(patch.reps ?? ex.reps ?? 10), weight: Number(patch.weight ?? ex.weight ?? 0),
    }
    const issues = logic.validateEntry(merged.sets, merged.reps, merged.weight)
    if (issues.length) return problem(`Not changed. ${issueText(issues)}.`)

    const finalName = patch.name ?? ex.name
    if (ex.is_default && !ex.user_id) {
      // Built-in exercise: save a personal copy, like the app does.
      await this.repo.insertExercise({
        name: finalName,
        categories: patch.categories ?? ex.categories ?? [],
        ...merged,
        parent_exercise_id: ex.id,
      })
      return ok(`Updated ${finalName}. It's a built-in exercise, so this saved your own edited copy; resetting it in the app brings the original back.`, {
        name: finalName, copiedFromBuiltIn: true,
      })
    }
    await this.repo.updateExercise(ex.id, patch)
    return ok(`Updated ${finalName}.`, { name: finalName, copiedFromBuiltIn: false })
  }

  // Goals and body measurements ------------------------------------------------

  private dayInput(day: string | undefined, tz: string): { d: logic.LocalDate; when?: Date } | null {
    const today = logic.localDate(this.now(), tz)
    if (!day?.trim()) return { d: today }
    const d = this.resolveDay(day, tz)
    if (!d) return null
    // Midday local time keeps a past day on the right day in every view.
    return { d, when: logic.isoDate(d) === logic.isoDate(today) ? undefined : logic.zonedTime(d.year, d.month, d.day, tz, 12) }
  }

  private measurementData(m: MeasurementRow, tz: string) {
    return {
      id: m.id, kind: m.kind, value: Number(m.value), unit: logic.metricUnit(m.kind),
      date: logic.isoDate(logic.localDate(new Date(m.measured_at), tz)), measuredAt: m.measured_at,
      source: m.source, note: m.note,
    }
  }

  async logMeasurement(input: { kind: string; value: number; date?: string; note?: string }, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const kind = logic.normalizeKind(String(input.kind ?? ''))
    if (!kind) return problem('Not saved. Say what was measured, eg weight, body fat or waist.')
    const value = Number(input.value)
    const issues = logic.measurementIssues(kind, value)
    if (issues.length) return problem(`Not saved. ${issueText(issues)}.`)
    const day = this.dayInput(input.date, tz)
    if (!day) return problem(`Not saved. Give the date as year-month-day, like 2026-11-09, or a day name. ${this.dateLine(tz)}`)
    if (logic.isoDate(day.d) > logic.isoDate(logic.localDate(this.now(), tz))) return problem("Not saved. That date hasn't happened yet.")
    const row = await this.repo.insertMeasurement({
      kind, value, ...(day.when ? { measured_at: day.when.toISOString() } : {}), note: input.note?.trim() || null,
    })
    const label = logic.metricLabel(kind).toLowerCase()
    const when = logic.friendlyDateInSentence(new Date(row.measured_at), tz, this.now())
    return ok(`Saved ${label} ${logic.fmtValue(value, kind)} for ${when}.\n  id: measurement ${row.id}`, this.measurementData(row, tz))
  }

  async measurements(input: { kind?: string; days?: number; limit?: number }, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const kind = input.kind?.trim() ? logic.normalizeKind(input.kind) : undefined
    const days = Math.max(1, Math.min(Math.trunc(input.days ?? 90) || 90, 3650))
    const limit = Math.max(1, Math.min(Math.trunc(input.limit ?? 50) || 50, 500))
    const since = new Date(this.now().getTime() - days * 86_400_000)
    const rows = await this.repo.measurements({ kind, since, limit })
    const what = kind ? logic.metricLabel(kind).toLowerCase() : 'body measurements'
    if (!rows.length) {
      return ok(`No ${what} in the last ${days} days. ${this.dateLine(tz)}`, { measurements: [] })
    }
    const now = this.now()
    const lines = rows.map(m =>
      `${logic.friendlyDate(new Date(m.measured_at), tz, now)}: ${logic.metricLabel(m.kind)} ${logic.fmtValue(Number(m.value), m.kind)} (${SOURCE_NAMES[m.source] ?? m.source}) id ${m.id}`)
    return ok(`${lines.join('\n')}\n${this.dateLine(tz)}`, { measurements: rows.map(m => this.measurementData(m, tz)) })
  }

  async deleteMeasurement(measurementId: string, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const m = await this.repo.getMeasurement(String(measurementId ?? ''))
    if (!m || m.user_id !== this.repo.userId) return problem("Couldn't find that measurement. Use measurements to get its id.")
    const what = `${logic.metricLabel(m.kind).toLowerCase()} ${logic.fmtValue(Number(m.value), m.kind)} from ${logic.friendlyDateInSentence(new Date(m.measured_at), tz, this.now())}`
    if (m.source === 'apple_health') {
      if (!(await this.repo.hideMeasurement(m.id))) return problem("Couldn't find that measurement. Use measurements to get its id.")
      return ok(`Deleted ${what}. It came from Apple Health: Gym won't import it again, but it's still in the Health app.`, { measurementId: m.id, deleted: true })
    }
    if (!(await this.repo.deleteMeasurement(m.id))) return problem("Couldn't find that measurement. Use measurements to get its id.")
    return ok(`Deleted ${what}.`, { measurementId: m.id, deleted: true })
  }

  async updateMeasurement(input: { measurementId: string; value?: number; date?: string; note?: string }, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const m = await this.repo.getMeasurement(String(input.measurementId ?? ''))
    if (!m || m.user_id !== this.repo.userId) return problem("Couldn't find that measurement. Use measurements to get its id.")
    const patch: { value?: number; measured_at?: string; note?: string | null } = {}
    if (input.value !== undefined) {
      const issues = logic.measurementIssues(m.kind, Number(input.value))
      if (issues.length) return problem(`Not changed. ${issueText(issues)}.`)
      patch.value = Number(input.value)
    }
    if (input.date !== undefined) {
      const day = this.dayInput(input.date, tz)
      if (!day) return problem(`Not changed. Give the date as year-month-day, like 2026-11-09, or a day name. ${this.dateLine(tz)}`)
      if (logic.isoDate(day.d) > logic.isoDate(logic.localDate(this.now(), tz))) return problem("Not changed. That date hasn't happened yet.")
      patch.measured_at = (day.when ?? this.now()).toISOString()
    }
    if (input.note !== undefined) patch.note = input.note.trim() || null
    if (!Object.keys(patch).length) return problem('Nothing to change. Give a new value, date or note.')
    const row = await this.repo.updateMeasurement(m.id, patch)
    if (!row) return problem("Couldn't find that measurement. Use measurements to get its id.")
    const when = logic.friendlyDateInSentence(new Date(row.measured_at), tz, this.now())
    return ok(`Changed. ${logic.metricLabel(row.kind)} ${logic.fmtValue(Number(row.value), row.kind)} for ${when}.\n  id: measurement ${row.id}`, this.measurementData(row, tz))
  }

  private metricOf(text: string): string {
    const k = logic.normalizeKind(text)
    return METRIC_ALIASES[k] ?? k
  }

  /** The goal's exercise and every version of it (a built-in and the person's edited copy log under different ids). */
  private async exerciseFamily(exerciseId: string) {
    const all = await this.repo.allExercises()
    const ex = all.find(e => e.id === exerciseId)
    const root = ex?.parent_exercise_id ?? exerciseId
    const family = all.filter(e => e.id === root || e.parent_exercise_id === root)
    const shown = logic.visibleExercises(family, this.repo.userId)[0] ?? ex
    return { ids: [...new Set([exerciseId, ...family.map(e => e.id)])], name: shown?.name ?? null }
  }

  /** The metric's history, oldest first, and the exercise name for 1RM goals. */
  private async series(metric: string, exerciseId: string | null, tz: string): Promise<{
    points: logic.Point[]; exerciseName: string | null; workoutDates: string[]
  }> {
    if (metric === logic.ONE_REP_MAX && exerciseId) {
      const { ids, name } = await this.exerciseFamily(exerciseId)
      const sets = (await Promise.all(ids.map(id => this.repo.exerciseHistory(id)))).flat()
      return { points: logic.oneRepMaxSeries(sets, tz), exerciseName: name, workoutDates: [] }
    }
    if (metric === logic.WORKOUTS_PER_WEEK) {
      const now = this.now()
      const window = now.getTime() - 26 * 7 * 86_400_000
      const rows = await this.repo.workoutsBetween(new Date(window), new Date(now.getTime() + 86_400_000))
      const dates = rows.map(r => r.date)
      return { points: logic.workoutsPerWeekSeries(dates, now, tz), exerciseName: null, workoutDates: dates }
    }
    // Newest first: the server returns at most 1000 rows, and these are the ones progress needs.
    // Oldest first here, readings at the same moment by id like the app, so both pick the same latest.
    const rows = await this.repo.measurements({ kind: metric, limit: 1000 })
    const oldestFirst = [...rows].sort((a, b) =>
      new Date(a.measured_at).getTime() - new Date(b.measured_at).getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    return {
      points: oldestFirst.map(m => ({ date: new Date(m.measured_at), value: Number(m.value) })),
      exerciseName: null, workoutDates: [],
    }
  }

  /**
   * The start a goal shows everywhere (list_goals, set_goal, update_goal, goal_progress): the saved one, else worked
   * out on every read and never saved. Measurements: the first reading on or after the goal was set, fetched directly
   * so a long history can't move it; with only older readings, the latest. Weekly goals: the count of workouts in the
   * 7 days up to when it was set. Null until there is something to start from.
   */
  private async derivedStart(g: GoalRow, tz: string, loaded?: logic.Point[]): Promise<number | null> {
    const saved = g.start_value === null ? null : Number(g.start_value)
    if (saved !== null) return saved
    const startedAt = new Date(g.started_at)
    if (g.metric === logic.WORKOUTS_PER_WEEK) {
      return this.repo.countWorkouts(new Date(startedAt.getTime() - 7 * 86_400_000), startedAt)
    }
    if (g.metric === logic.ONE_REP_MAX) {
      const points = loaded ?? (g.exercise_id ? (await this.series(g.metric, g.exercise_id, tz)).points : [])
      return logic.goalStart(null, startedAt, points) ?? (points.length ? logic.round1(points[points.length - 1].value) : null)
    }
    const first = await this.repo.firstMeasurement(g.metric, startedAt)
    if (first) return logic.round1(Number(first.value))
    const latest = loaded ? loaded[loaded.length - 1]?.value : (await this.repo.latestMeasurement(g.metric))?.value
    return latest === undefined ? null : logic.round1(Number(latest))
  }

  private targetIssues(metric: string, target: number): string[] {
    if (!Number.isFinite(target)) return ['the target must be a number']
    const maxKg = logic.LIMITS.weight[1]
    if (metric === logic.ONE_REP_MAX) return target > 0 && target <= maxKg ? [] : [`a 1RM target must be between 1 and ${maxKg} kg`]
    if (metric === logic.WORKOUTS_PER_WEEK) return target >= 1 && target <= 14 ? [] : ['workouts per week must be between 1 and 14']
    return logic.measurementIssues(metric, target).map(i => `target ${i}`)
  }

  /** The start follows the target's range for the metric (a 1RM start must be 1 to 500 kg), except a weekly count may start at 0. */
  private startIssues(metric: string, start: number): string[] {
    if (!Number.isFinite(start)) return ['the start must be a number']
    if (metric === logic.WORKOUTS_PER_WEEK) return start >= 0 && start <= 14 ? [] : ['the start must be between 0 and 14 workouts']
    if (metric === logic.ONE_REP_MAX) return start >= 1 && start <= logic.LIMITS.weight[1] ? [] : [`a 1RM start must be between 1 and ${logic.LIMITS.weight[1]} kg`]
    return logic.measurementIssues(metric, start).map(i => `start ${i}`)
  }

  private goalData(g: GoalRow, exerciseName: string | null, tz: string, start: number | null = g.start_value === null ? null : Number(g.start_value)) {
    return {
      id: g.id, metric: g.metric, label: logic.metricLabel(g.metric, exerciseName), unit: logic.metricUnit(g.metric),
      exercise: exerciseName, exerciseId: g.exercise_id,
      start: start === null ? null : logic.round1(start), target: Number(g.target_value),
      targetDate: g.target_date, status: g.status, note: g.note,
      startedOn: logic.isoDate(logic.localDate(new Date(g.started_at), tz)), achievedAt: g.achieved_at,
    }
  }

  /** "target 80 kg by 2027-06-30, start 84 kg, active (id …)." */
  private goalDetail(g: GoalRow, derived: number | null) {
    const target = `target ${logic.fmtValue(Number(g.target_value), g.metric)}${g.target_date ? ` by ${g.target_date}` : ''}`
    const start = derived === null ? 'no start yet (the first reading after it was set)' : `start ${logic.fmtValue(derived, g.metric)}`
    return `${target}, ${start}, ${g.status} (id ${g.id}).`
  }

  private goalLine(g: GoalRow, exerciseName: string | null, derived: number | null) {
    return `${logic.metricLabel(g.metric, exerciseName)}: ${this.goalDetail(g, derived)}`
  }

  /** The goal's name for the middle of a sentence: "body weight", "Bench Press 1RM". */
  private goalNameInSentence(g: GoalRow, exerciseName: string | null) {
    return g.metric === logic.ONE_REP_MAX ? logic.metricLabel(g.metric, exerciseName) : logic.metricLabel(g.metric).toLowerCase()
  }

  private async exerciseNames(goals: GoalRow[]) {
    const names = new Map<string, string | null>()
    for (const g of goals) {
      if (g.exercise_id && !names.has(g.exercise_id)) names.set(g.exercise_id, (await this.exerciseFamily(g.exercise_id)).name)
    }
    return (g: GoalRow) => (g.exercise_id ? names.get(g.exercise_id) ?? null : null)
  }

  /** Another active goal on the same metric. For 1RM goals the whole exercise family counts: a built-in and the person's edited copy are one lift. */
  private async activeClash(metric: string, exerciseId: string | null, ignoring?: string): Promise<GoalRow | null> {
    const family = exerciseId ? new Set((await this.exerciseFamily(exerciseId)).ids) : null
    return (await this.repo.goals()).find(g =>
      g.status === 'active' && g.metric === metric && g.id !== ignoring &&
      (family ? g.exercise_id !== null && family.has(g.exercise_id) : g.exercise_id === null)) ?? null
  }

  private async ownGoal(id: string) {
    const g = await this.repo.getGoal(String(id ?? ''))
    return g && g.user_id === this.repo.userId ? g : null
  }

  private checkTargetDate(text: string | undefined | null, tz: string): { date: string | null; error?: string } {
    if (text === undefined || text === null || !String(text).trim() || /^(none|no date|clear|null)$/i.test(String(text).trim())) return { date: null }
    const d = logic.parseIsoDate(String(text))
    if (!d) return { date: null, error: `Give the target date as year-month-day, like 2027-06-30. ${this.dateLine(tz)}` }
    if (logic.isoDate(d) < logic.isoDate(logic.localDate(this.now(), tz))) return { date: null, error: `The target date has already passed. ${this.dateLine(tz)}` }
    return { date: logic.isoDate(d) }
  }

  async setGoal(input: {
    metric?: string; exercise?: string; target: number; targetDate?: string; start?: number; note?: string
  }, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    let metric = input.metric?.trim() ? this.metricOf(input.metric) : input.exercise?.trim() ? logic.ONE_REP_MAX : ''
    if (!metric) return problem('Not saved. Say what the goal is for: a body measurement like weight_kg or body_fat_pct, exercise_1rm with an exercise, or workouts_per_week.')
    let exerciseId: string | null = null
    if (metric === logic.ONE_REP_MAX) {
      if (!input.exercise?.trim()) return problem('Not saved. A 1RM goal needs an exercise, eg "bench press".')
      const { ex, why } = await this.resolve(input.exercise)
      if (!ex) return problem(`Not saved. ${why}`)
      exerciseId = ex.id
    }
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(metric)) metric = ''
    if (!metric) return problem('Not saved. That metric name is not usable; try weight_kg, body_fat_pct or waist_cm.')
    const target = Number(input.target)
    const issues = this.targetIssues(metric, target)
    if (issues.length) return problem(`Not saved. ${issueText(issues)}.`)
    const date = this.checkTargetDate(input.targetDate, tz)
    if (date.error) return problem(`Not saved. ${date.error}`)

    const existing = await this.activeClash(metric, exerciseId)
    if (existing) {
      const names = await this.exerciseNames([existing])
      return problem(`Not saved. There's already an active goal for ${this.goalNameInSentence(existing, names(existing))}: ${this.goalDetail(existing, await this.derivedStart(existing, tz))} Use update_goal to change it.`)
    }

    const { points, exerciseName, workoutDates } = await this.series(metric, exerciseId, tz)
    let start: number | null = null
    if (input.start !== undefined && input.start !== null) {
      start = Number(input.start)
      const startIssues = this.startIssues(metric, start)
      if (startIssues.length) return problem(`Not saved. ${issueText(startIssues)}.`)
    } else {
      // Saved once, now. A goal with nothing on record works its start out on every read.
      start = logic.newGoalStart(metric, points, workoutDates, this.now())
    }
    const row = await this.repo.insertGoal({
      metric, exercise_id: exerciseId, start_value: start, target_value: target, target_date: date.date, note: input.note?.trim() || null,
    })
    const startText = start === null
      ? ` No ${metric === logic.ONE_REP_MAX ? logic.metricLabel(metric, exerciseName) : logic.metricLabel(metric).toLowerCase()} on record yet, so it starts from the first one logged after now.`
      : ''
    const shown = await this.derivedStart(row, tz)
    return ok(`Saved the goal. ${this.goalLine(row, exerciseName, shown)}${startText}`, { goal: this.goalData(row, exerciseName, tz, shown) })
  }

  async listGoals(status?: string, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    let goals = await this.repo.goals()
    const want = status?.trim().toLowerCase()
    if (want && want !== 'all') {
      if (!GOAL_STATUSES.includes(want as GoalStatus)) return problem('status must be active, achieved, dropped or all.')
      goals = goals.filter(g => g.status === want)
    }
    const order = (g: GoalRow) => GOAL_STATUSES.indexOf(g.status)
    goals = [...goals].sort((a, b) => order(a) - order(b))
    if (!goals.length) return ok(want && want !== 'all' ? `No ${want} goals.` : 'No goals yet.', { goals: [] })
    const names = await this.exerciseNames(goals)
    const starts = await Promise.all(goals.map(g => this.derivedStart(g, tz)))
    return ok(`Goals:\n${goals.map((g, i) => this.goalLine(g, names(g), starts[i])).join('\n')}\n${this.dateLine(tz)}`, {
      goals: goals.map((g, i) => this.goalData(g, names(g), tz, starts[i])),
    })
  }

  async updateGoal(input: {
    goalId: string; target?: number; targetDate?: string | null; status?: string; note?: string; start?: number
  }, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const g = await this.ownGoal(input.goalId)
    if (!g) return problem("Couldn't find that goal. Use list_goals to get its id.")
    const patch: GoalPatch = {}
    if (input.target !== undefined) {
      const issues = this.targetIssues(g.metric, Number(input.target))
      if (issues.length) return problem(`Not changed. ${issueText(issues)}.`)
      patch.target_value = Number(input.target)
    }
    if (input.targetDate !== undefined) {
      const date = this.checkTargetDate(input.targetDate, tz)
      if (date.error) return problem(`Not changed. ${date.error}`)
      patch.target_date = date.date
    }
    if (input.start !== undefined) {
      const start = Number(input.start)
      // A start already saved and sent back as it is never blocks the edit: one saved automatically can sit outside the range a new start must be in.
      const unchanged = g.start_value !== null && Number.isFinite(start) && Math.abs(Number(g.start_value) - start) < 0.005
      const issues = unchanged ? [] : this.startIssues(g.metric, start)
      if (issues.length) return problem(`Not changed. ${issueText(issues)}.`)
      if (!unchanged) patch.start_value = start
    }
    if (input.status !== undefined) {
      const st = String(input.status).trim().toLowerCase() as GoalStatus
      if (!GOAL_STATUSES.includes(st)) return problem('Not changed. status must be active, achieved or dropped.')
      if (st === 'active' && g.status !== 'active') {
        const other = await this.activeClash(g.metric, g.exercise_id, g.id)
        if (other) {
          const names = await this.exerciseNames([other])
          return problem(`Not changed. There's already an active goal for ${this.goalNameInSentence(other, names(other))}: ${this.goalDetail(other, await this.derivedStart(other, tz))} Mark that one achieved or dropped first, or change its target with update_goal.`)
        }
      }
      patch.status = st
      patch.achieved_at = st === 'achieved' ? (g.achieved_at ?? this.now().toISOString()) : null
    }
    if (input.note !== undefined) patch.note = input.note.trim() || null
    if (!Object.keys(patch).length) return problem('Nothing to change.')
    const updated = await this.repo.updateGoal(g.id, patch)
    if (!updated) return problem("Couldn't find that goal. Use list_goals to get its id.")
    const names = await this.exerciseNames([updated])
    const shown = await this.derivedStart(updated, tz)
    return ok(`Changed. ${this.goalLine(updated, names(updated), shown)}`, { goal: this.goalData(updated, names(updated), tz, shown) })
  }

  async deleteGoal(goalId: string, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    const g = await this.ownGoal(goalId)
    if (!g) return problem("Couldn't find that goal. Use list_goals to get its id.")
    const names = await this.exerciseNames([g])
    const line = this.goalLine(g, names(g), await this.derivedStart(g, tz))
    if (!(await this.repo.deleteGoal(g.id))) return problem("Couldn't find that goal. Use list_goals to get its id.")
    return ok(`Deleted the goal: ${line}`, { goalId: g.id, deleted: true })
  }

  private progressText(label: string, metric: string, p: logic.GoalProgress, targetDate: string | null, status: GoalStatus) {
    const fmt = (v: number) => logic.fmtValue(v, metric)
    if (status === 'dropped') {
      return p.current === null
        ? `${label}: target ${fmt(p.target)}${targetDate ? ` by ${targetDate}` : ''}. Dropped.`
        : `${label}: ${fmt(p.start ?? p.current)} → ${fmt(p.current)} of ${fmt(p.target)} (${p.percent}%). Dropped.`
    }
    if (p.current === null) {
      const how = metric === logic.ONE_REP_MAX ? 'Log a workout with this exercise' : metric === logic.WORKOUTS_PER_WEEK ? 'Log a workout' : metric === 'weight_kg' || metric === 'body_fat_pct' ? 'Log one with log_measurement, or import from Apple Health in the app' : 'Log one with log_measurement'
      return `${label}: nothing logged yet; target ${fmt(p.target)}${targetDate ? ` by ${targetDate}` : ''}. ${how}.`
    }
    let text = `${label}: ${fmt(p.start ?? p.current)} → ${fmt(p.current)} of ${fmt(p.target)} (${p.percent}%)`
    const unit = logic.metricUnit(metric)
    if (p.trendPerWeek !== null) {
      const t = p.trendPerWeek
      text += t === 0 ? ', flat over the last 4 weeks' : `, ${t > 0 ? 'up' : 'down'} ${Math.abs(t)}${unit === '%' ? ' points' : unit ? ` ${unit}` : ''} a week over the last 4 weeks`
    }
    const per = (v: number) => logic.neededText(v, metric)
    switch (p.pace) {
      case 'reached':
        text += status === 'achieved' ? '. Achieved.' : '. Target reached: mark it achieved with update_goal if the person agrees.'
        break
      case 'on_pace':
        text += targetDate ? `. On pace for ${targetDate} (projected ${p.projectedDate}).` : `. Projected to get there by ${p.projectedDate}.`
        break
      case 'behind':
        text += `. Behind: projected ${p.projectedDate}${p.neededPerWeek !== null ? `; ${per(p.neededPerWeek)} to make ${targetDate}` : `, after the ${targetDate} target date`}.`
        break
      case 'not_moving':
        text += `. Not heading towards the target over the last 4 weeks${p.neededPerWeek !== null ? `; ${per(p.neededPerWeek)} to make ${targetDate}` : ''}.`
        break
      case 'not_enough_data':
        text += `. Not enough readings in the last 4 weeks for a trend${p.neededPerWeek !== null ? `; ${per(p.neededPerWeek)} to make ${targetDate}` : ''}.`
        break
    }
    return text
  }

  /** Progress for one goal, or every active goal. */
  async goalProgress(goalId?: string, timezone?: string): Promise<ToolResult> {
    const tz = this.zone(timezone)
    let goals: GoalRow[]
    if (goalId?.trim()) {
      const g = await this.ownGoal(goalId)
      if (!g) return problem("Couldn't find that goal. Use list_goals to get its id.")
      goals = [g]
    } else {
      goals = (await this.repo.goals()).filter(g => g.status === 'active')
      if (!goals.length) return ok('No active goals. Set one with set_goal.', { goals: [] })
    }
    const now = this.now()
    const out = []
    const lines = []
    for (const g of goals) {
      const startedAt = new Date(g.started_at)
      const { points, exerciseName } = await this.series(g.metric, g.exercise_id, tz)
      // Read only: a goal saved without a start works it out here every time.
      const p = logic.goalProgress({
        startValue: await this.derivedStart(g, tz, points),
        targetValue: Number(g.target_value),
        targetDate: g.target_date, startedAt, points, now, tz,
      })
      const label = logic.metricLabel(g.metric, exerciseName)
      lines.push(`${this.progressText(label, g.metric, p, g.target_date, g.status)} Goal id: ${g.id}`)
      // Enough history for a chart: from 4 weeks before the goal was set.
      const from = Math.min(startedAt.getTime(), now.getTime()) - logic.TREND_DAYS * 86_400_000
      const shown = p.points.filter(pt => pt.date.getTime() >= from).slice(-200)
      out.push({
        ...this.goalData(g, exerciseName, tz),
        start: p.start, current: p.current, percent: p.percent, reached: p.reached,
        trendPerWeek: p.trendPerWeek, pace: p.pace, projectedDate: p.projectedDate, neededPerWeek: p.neededPerWeek,
        points: shown.map(pt => ({ date: logic.isoDate(logic.localDate(pt.date, tz)), value: logic.round1(pt.value) })),
      })
    }
    return ok(`${lines.join('\n')}\n${this.dateLine(tz)}`, { goals: out })
  }

  async addCategory(name: string): Promise<ToolResult> {
    const clean = name.trim().replace(/\s+/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase())
    if (!clean) return problem('The category needs a name.')
    const existing = await this.repo.categories()
    if (existing.some(c => c.name.toLowerCase() === clean.toLowerCase())) return ok(`${clean} already exists.`, { name: clean, created: false })
    await this.repo.addCategory(clean)
    return ok(`Added the ${clean} category.`, { name: clean, created: true })
  }
}
