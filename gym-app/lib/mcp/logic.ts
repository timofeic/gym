// Pure rules shared with the app and the voice agent. A TypeScript port of
// agent/gym_agent/logic.py: keep the two in step. No network here.

export const LIMITS = { sets: [1, 10], reps: [1, 100], weight: [0, 500] } as const
export const WEIGHT_STEP_KG = 2.5

export type Exercise = {
  id: string
  name: string
  sets?: number | null
  reps?: number | null
  weight?: number | string | null
  categories?: string[] | null
  user_id?: string | null
  parent_exercise_id?: string | null
  is_default?: boolean | null
}

export type WorkoutRow = {
  id: string
  user_id?: string
  date: string
  workout_exercises?: {
    id?: string
    exercise_id?: string
    sets: number
    reps: number
    weight: number | string
    exercises?: { id?: string; name: string; categories?: string[] | null } | null
  }[] | null
}

export type HistoryEntry = { sets: number; reps: number; weight: number | string; date: string }

/** Same rule as the web app and the database column: trim, lower, single spaces. */
export function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** The user's own exercises plus built-in ones they haven't replaced with a copy. */
export function visibleExercises<T extends Exercise>(rows: T[], userId: string): T[] {
  const replaced = new Set(rows.filter(r => r.user_id === userId && r.parent_exercise_id).map(r => r.parent_exercise_id))
  return rows
    .filter(r => r.user_id === userId || (r.is_default && !replaced.has(r.id)))
    .sort((a, b) => cmp(a.name.toLowerCase(), b.name.toLowerCase()))
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

// --- Fuzzy matching (a port of Python's difflib.get_close_matches) -----------

function matchingBlocksSize(a: string, b: string): number {
  // Ratcliff/Obershelp: find the longest common run, then recurse either side.
  let total = 0
  const stack: [number, number, number, number][] = [[0, a.length, 0, b.length]]
  while (stack.length) {
    const [alo, ahi, blo, bhi] = stack.pop()!
    let bestI = alo, bestJ = blo, bestK = 0
    let prev = new Map<number, number>()
    for (let i = alo; i < ahi; i++) {
      const next = new Map<number, number>()
      for (let j = blo; j < bhi; j++) {
        if (a[i] !== b[j]) continue
        const k = (prev.get(j - 1) ?? 0) + 1
        next.set(j, k)
        if (k > bestK) { bestI = i - k + 1; bestJ = j - k + 1; bestK = k }
      }
      prev = next
    }
    if (!bestK) continue
    total += bestK
    if (alo < bestI && blo < bestJ) stack.push([alo, bestI, blo, bestJ])
    if (bestI + bestK < ahi && bestJ + bestK < bhi) stack.push([bestI + bestK, ahi, bestJ + bestK, bhi])
  }
  return total
}

export function similarity(a: string, b: string): number {
  const len = a.length + b.length
  return len ? (2 * matchingBlocksSize(a, b)) / len : 1
}

export function closeMatches(word: string, options: string[], n = 3, cutoff = 0.6): string[] {
  return options
    .map(o => ({ o, s: similarity(word, o) }))
    .filter(x => x.s >= cutoff)
    .sort((x, y) => y.s - x.s || cmp(y.o, x.o))
    .slice(0, n)
    .map(x => x.o)
}

export type Match<T> = { exercise: T | null; candidates: T[] }

const singular = (s: string) => s.replace(/s\b/g, '')

/** Find the exercise someone named. Ambiguous answers come back as candidates. */
export function matchExercise<T extends Exercise>(spoken: string, exercises: T[]): Match<T> {
  const target = normalizeName(spoken)
  if (!target) return { exercise: null, candidates: [] }
  const byNorm = new Map<string, T>()
  for (const e of exercises) byNorm.set(normalizeName(e.name), e)

  const exact = byNorm.get(target)
  if (exact) return { exercise: exact, candidates: [] }

  // Plural slips: "squats" -> "squat", "curls" -> "curl".
  for (const [norm, ex] of byNorm) if (singular(norm) === singular(target)) return { exercise: ex, candidates: [] }

  const contains = [...byNorm].filter(([n]) =>
    n.includes(target) || target.includes(n) || singular(n).includes(singular(target)) || singular(target).includes(singular(n)),
  ).map(([, e]) => e)
  if (contains.length === 1) return { exercise: contains[0], candidates: [] }
  if (contains.length > 1) {
    // "bench" matches "Bench Press" and "Incline Bench": prefer a word-start hit if unique.
    const starts = contains.filter(e => normalizeName(e.name).startsWith(target))
    if (starts.length === 1) return { exercise: starts[0], candidates: [] }
    return { exercise: null, candidates: contains }
  }

  const names = [...byNorm.keys()]
  const close = closeMatches(target, names, 3, 0.75)
  if (close.length === 1) return { exercise: byNorm.get(close[0])!, candidates: [] }
  if (close.length) return { exercise: null, candidates: close.map(c => byNorm.get(c)!) }
  return { exercise: null, candidates: closeMatches(target, names, 3, 0.5).map(c => byNorm.get(c)!) }
}

/** Problems in plain words; empty means fine. */
export function validateEntry(sets: number, reps: number, weight: number): string[] {
  const problems: string[] = []
  for (const [label, value] of [['sets', sets], ['reps', reps], ['weight', weight]] as const) {
    const [lo, hi] = LIMITS[label]
    if (!Number.isFinite(value) || value < lo || value > hi) {
      problems.push(`${label} must be between ${lo} and ${hi}${label === 'weight' ? ' kg' : ''}`)
    }
  }
  return problems
}

// --- Dates in the user's timezone -------------------------------------------

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number }

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function partsIn(when: Date, tz: string): Parts {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', weekday: 'short',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  })
  const p: Record<string, string> = {}
  for (const { type, value } of f.formatToParts(when)) p[type] = value
  return {
    year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, second: +p.second,
    weekday: WEEKDAYS.indexOf(p.weekday),
  }
}

/** The instant when the wall clock in `tz` reads the given local time. */
export function zonedTime(year: number, month: number, day: number, tz: string, hour = 0): Date {
  const guess = Date.UTC(year, month - 1, day, hour)
  let t = guess
  for (let i = 0; i < 3; i++) {
    const p = partsIn(new Date(t), tz)
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
    t += guess - shown
  }
  return new Date(t)
}

export type LocalDate = { year: number; month: number; day: number }

export function localDate(when: Date, tz: string): LocalDate {
  const p = partsIn(when, tz)
  return { year: p.year, month: p.month, day: p.day }
}

/** The wall clock time in `tz`, like "23:30". */
export function localTime(when: Date, tz: string): string {
  const p = partsIn(when, tz)
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

export function parseIsoDate(s: string): LocalDate | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim())
  if (!m) return null
  const [year, month, day] = [+m[1], +m[2], +m[3]]
  const check = new Date(Date.UTC(year, month - 1, day))
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  return { year, month, day }
}

export const isoDate = (d: LocalDate) =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`

function addDays(d: LocalDate, n: number): LocalDate {
  const t = new Date(Date.UTC(d.year, d.month - 1, d.day + n))
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() }
}

/** Start and end (exclusive) of a local day, as instants. */
export function dayBounds(d: LocalDate, tz: string): [Date, Date] {
  const next = addDays(d, 1)
  return [zonedTime(d.year, d.month, d.day, tz), zonedTime(next.year, next.month, next.day, tz)]
}

/** Midnight on the most recent Sunday in the user's timezone. */
export function weekStart(now: Date, tz: string): Date {
  const p = partsIn(now, tz)
  const sunday = addDays({ year: p.year, month: p.month, day: p.day }, -p.weekday)
  return zonedTime(sunday.year, sunday.month, sunday.day, tz)
}

/** Sets per category across the given workouts. Every category counts, whatever it's called. */
export function weeklySets(workouts: WorkoutRow[]): Record<string, number> {
  const totals: Record<string, number> = {}
  for (const w of workouts) {
    for (const we of w.workout_exercises ?? []) {
      for (const cat of we.exercises?.categories ?? []) {
        totals[cat] = (totals[cat] ?? 0) + Number(we.sets)
      }
    }
  }
  return Object.fromEntries(Object.entries(totals).sort(([a, x], [b, y]) => y - x || cmp(a, b)))
}

/**
 * Simple progressive overload. history is oldest first.
 * If the last two sessions both hit the target reps at the same weight, add 2.5 kg.
 * Otherwise repeat the last weight.
 */
export function suggestNextWeight(history: HistoryEntry[], targetReps: number, defaultWeight: number): { weight: number; why: string } {
  if (!history.length) return { weight: Number(defaultWeight), why: 'No history yet, so start at your usual weight.' }
  const last = history[history.length - 1]
  const lastW = Number(last.weight)
  if (history.length >= 2) {
    const prev = history[history.length - 2]
    if (Number(prev.weight) === lastW && Number(prev.reps) >= targetReps && Number(last.reps) >= targetReps) {
      return { weight: lastW + WEIGHT_STEP_KG, why: `You hit ${targetReps} reps at ${fmtKg(lastW)} twice in a row, so go up 2.5.` }
    }
  }
  return { weight: lastW, why: `Stay at ${fmtKg(lastW)} until you hit ${targetReps} reps two sessions running.` }
}

export function fmtKg(weight: number | string): string {
  return `${Number(weight)} kg`
}

export function describeEntry(name: string, sets: number, reps: number, weight: number | string): string {
  const base = `${name ? `${name}, ` : ''}${sets} set${Number(sets) === 1 ? '' : 's'} of ${reps}`
  return Number(weight) === 0 ? base : `${base} at ${fmtKg(weight)}`
}

const LONG_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const dayNumber = (d: LocalDate) => Date.UTC(d.year, d.month - 1, d.day) / 86_400_000

/** "today", "yesterday", "Monday" (this past week), else "Monday 3 November". Always with the ISO date. */
export function friendlyDate(when: Date, tz: string, now: Date): string {
  const local = localDate(when, tz)
  const delta = dayNumber(localDate(now, tz)) - dayNumber(local)
  const weekday = LONG_WEEKDAYS[new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay()]
  const label =
    delta === 0 ? 'Today' : delta === 1 ? 'Yesterday' : delta > 1 && delta < 7 ? weekday : `${weekday} ${local.day} ${MONTHS[local.month - 1]}`
  return `${label} (${isoDate(local)})`
}

/** friendlyDate for the middle of a sentence: "today (…)", "yesterday (…)", but "Saturday (…)". */
export function friendlyDateInSentence(when: Date, tz: string, now: Date): string {
  const text = friendlyDate(when, tz, now)
  return /^(Today|Yesterday) /.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text
}

/** "on Saturday (…)", but "today (…)" and "yesterday (…)" with no "on". */
export function onDay(when: Date, tz: string, now: Date): string {
  const text = friendlyDateInSentence(when, tz, now)
  return /^(today|yesterday) /.test(text) ? text : `on ${text}`
}

/** "today's workout (…)", "yesterday's workout (…)", else "the workout on Saturday (…)". */
export function workoutOnDay(when: Date, tz: string, now: Date): string {
  const text = friendlyDateInSentence(when, tz, now)
  const m = /^(today|yesterday) (.*)$/.exec(text)
  return m ? `${m[1]}'s workout ${m[2]}` : `the workout on ${text}`
}

/** One line per workout, eg "Yesterday (2026-11-13): Bench Press, 3 sets of 8 at 60 kg." */
export function summariseWorkout(w: WorkoutRow, tz: string, now: Date): string {
  const when = friendlyDate(new Date(w.date), tz, now)
  const parts = (w.workout_exercises ?? []).map(we => describeEntry(we.exercises?.name ?? 'an exercise', we.sets, we.reps, we.weight))
  return parts.length ? `${when}: ${parts.join('; ')}.` : `${when}: an empty workout.`
}

// --- Goals and body measurements ----------------------------------------------
// Not in the Python agent yet. The iPhone app has the same rules in
// ios/Packages/GymCore/Sources/GymCore/Goals.swift: keep the two in step, so the
// app and Claude show the same numbers.

export type Point = { date: Date; value: number }

/** Epley: weight × (1 + reps / 30). A single is just the weight lifted. */
export function estimatedOneRepMax(weight: number, reps: number): number {
  return reps <= 1 ? weight : weight * (1 + reps / 30)
}

/** Best estimated 1RM per local day, oldest first. Each point is dated at that day's best set. */
export function oneRepMaxSeries(sets: HistoryEntry[], tz: string): Point[] {
  const best = new Map<string, Point>()
  for (const s of sets) {
    if (Number(s.weight) <= 0 || Number(s.reps) < 1) continue
    const date = new Date(s.date)
    const key = isoDate(localDate(date, tz))
    const value = estimatedOneRepMax(Number(s.weight), Number(s.reps))
    const had = best.get(key)
    if (!had || value > had.value) best.set(key, { date, value })
  }
  return [...best.values()].sort((a, b) => a.date.getTime() - b.date.getTime())
}

const DAY_MS = 86_400_000

/**
 * Workouts per Sunday-start week, from the week of the first workout to last
 * week (zeros included), then a final point at `now` counting the last 7 days.
 */
export function workoutsPerWeekSeries(workoutDates: string[], now: Date, tz: string): Point[] {
  const times = workoutDates.map(d => new Date(d).getTime()).filter(t => t <= now.getTime()).sort((a, b) => a - b)
  const recent = times.filter(t => t > now.getTime() - 7 * DAY_MS).length
  if (!times.length) return []
  const thisWeek = weekStart(now, tz)
  const points: Point[] = []
  let week = weekStart(new Date(times[0]), tz)
  while (week < thisWeek) {
    const d = localDate(week, tz)
    const n = addDays(d, 7)
    const next = zonedTime(n.year, n.month, n.day, tz)
    points.push({ date: week, value: times.filter(t => t >= week.getTime() && t < next.getTime()).length })
    week = next
  }
  points.push({ date: now, value: recent })
  return points
}

/** Workouts in the 7 days up to `at`: a weekly goal's start, saved when it's set. */
export function workoutsInWeekTo(workoutDates: string[], at: Date): number {
  const t = at.getTime()
  return workoutDates.map(d => new Date(d).getTime()).filter(x => x <= t && x > t - 7 * DAY_MS).length
}

export const KIND_ALIASES: Record<string, string> = {
  weight: 'weight_kg', body_weight: 'weight_kg', bodyweight: 'weight_kg', body_mass: 'weight_kg', mass: 'weight_kg', weight_kgs: 'weight_kg',
  body_fat: 'body_fat_pct', bodyfat: 'body_fat_pct', fat: 'body_fat_pct', bf: 'body_fat_pct', body_fat_percent: 'body_fat_pct',
  body_fat_percentage: 'body_fat_pct', fat_pct: 'body_fat_pct',
  waist: 'waist_cm', waist_size: 'waist_cm', waist_circumference: 'waist_cm',
}

/** "Body fat" → body_fat_pct, "weight" → weight_kg, anything else → snake_case. */
export function normalizeKind(name: string): string {
  const k = name.trim().toLowerCase().replace(/%/g, ' pct ').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
  return KIND_ALIASES[k] ?? k
}

const KIND_RANGES: Record<string, [number, number, string, string]> = {
  weight_kg: [20, 400, 'weight', 'kg'],
  body_fat_pct: [2, 75, 'body fat', '%'],
  waist_cm: [30, 250, 'waist', 'cm'],
}

/** Problems in plain words; empty means fine. */
export function measurementIssues(kind: string, value: number): string[] {
  const range = KIND_RANGES[kind]
  if (range) {
    const [lo, hi, label, unit] = range
    return Number.isFinite(value) && value >= lo && value <= hi ? [] : [`${label} must be between ${lo} and ${hi}${unit === '%' ? '%' : ` ${unit}`}`]
  }
  if (!Number.isFinite(value) || value <= 0) return [`${kind.replace(/_/g, ' ')} must be more than 0`]
  if (value >= 10000) return [`${kind.replace(/_/g, ' ')} must be less than 10000`]
  return []
}

export const ONE_REP_MAX = 'exercise_1rm'
export const WORKOUTS_PER_WEEK = 'workouts_per_week'

export function metricLabel(metric: string, exerciseName?: string | null): string {
  if (metric === 'weight_kg') return 'Body weight'
  if (metric === 'body_fat_pct') return 'Body fat'
  if (metric === 'waist_cm') return 'Waist'
  if (metric === ONE_REP_MAX) return `${exerciseName ?? 'Exercise'} 1RM (estimated)`
  if (metric === WORKOUTS_PER_WEEK) return 'Workouts per week'
  const words = metric.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function metricUnit(metric: string): string {
  if (metric === 'weight_kg' || metric === ONE_REP_MAX || metric.endsWith('_kg')) return 'kg'
  if (metric === 'body_fat_pct' || metric.endsWith('_pct')) return '%'
  if (metric.endsWith('_cm')) return 'cm'
  return ''
}

/** "84.2 kg", "18.5%", "4 workouts". */
export function fmtValue(value: number, metric: string): string {
  const unit = metricUnit(metric)
  const v = round1(value)
  if (unit === '%') return `${v}%`
  if (metric === WORKOUTS_PER_WEEK) return `${v} workout${v === 1 ? '' : 's'}`
  return unit ? `${v} ${unit}` : `${v}`
}

/** Rounds half away from zero, like Swift's .rounded(), so the app and Claude agree. */
function roundTo(x: number, places: number): number {
  const f = 10 ** places
  return (Math.sign(x) * Math.round(Math.abs(x) * f)) / f + 0
}
export const round1 = (x: number) => roundTo(x, 1)

export type Pace = 'reached' | 'on_pace' | 'behind' | 'not_moving' | 'not_enough_data' | 'no_data'

export type GoalProgress = {
  start: number | null
  current: number | null
  target: number
  percent: number | null
  reached: boolean
  /** Change per week over the last 4 weeks; null without two readings at least 2 days apart. */
  trendPerWeek: number | null
  pace: Pace
  /** When the trend reaches the target (local date), if it's heading there. */
  projectedDate: string | null
  /** Change per week still needed to make the target date. */
  neededPerWeek: number | null
  points: Point[]
}

export const TREND_DAYS = 28
const MIN_TREND_SPAN_DAYS = 2
const MAX_PROJECTION_DAYS = 3650

/** Least-squares slope, in value per day. */
function slopePerDay(points: Point[]): number {
  const xs = points.map(p => p.date.getTime() / DAY_MS)
  const ys = points.map(p => p.value)
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length
  const my = ys.reduce((a, b) => a + b, 0) / ys.length
  let num = 0, den = 0
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i] - mx) * (ys[i] - my)
    den += (xs[i] - mx) ** 2
  }
  return den === 0 ? 0 : num / den
}

/**
 * A goal's start: the one saved, else the first reading on or after the goal
 * was set. Worked out on every read and never saved, so it follows edits,
 * deletes, backdated logs and late Apple Health imports. Readings from before
 * the goal never define where it started, or which way it's going. Null
 * until such a reading exists. Not for workouts per week: see weeklyGoalStart.
 */
export function goalStart(startValue: number | null, startedAt: Date, points: Point[]): number | null {
  if (startValue !== null) return startValue
  const after = [...points].sort((a, b) => a.date.getTime() - b.date.getTime()).find(p => p.date.getTime() >= startedAt.getTime())
  return after ? round1(after.value) : null
}

/**
 * A workouts-per-week goal's start: the one saved (set_goal saves the last 7
 * days' count), else the count in the 7 days up to when it was set. Never
 * from the weekly series, whose points sit on Sunday week starts.
 */
export function weeklyGoalStart(startValue: number | null, startedAt: Date, workoutDates: string[]): number {
  return startValue ?? workoutsInWeekTo(workoutDates, startedAt)
}

/** What a new goal saves as its start: the last 7 days' count for workouts per week, else the latest reading, else null. */
export function newGoalStart(metric: string, points: Point[], workoutDates: string[], now: Date): number | null {
  if (metric === WORKOUTS_PER_WEEK) return workoutsInWeekTo(workoutDates, now)
  const sorted = [...points].sort((a, b) => a.date.getTime() - b.date.getTime())
  return sorted.length ? round1(sorted[sorted.length - 1].value) : null
}

/** "needs to drop 0.31 kg a week", "needs to rise 2.5 kg a week". */
export function neededText(perWeek: number, metric: string): string {
  const unit = metricUnit(metric)
  return `needs to ${perWeek < 0 ? 'drop' : 'rise'} ${Math.abs(perWeek)}${unit === '%' ? ' points' : unit ? ` ${unit}` : ''} a week`
}

/**
 * Where a goal stands. `points` is the metric's history, oldest first. The
 * start is goalStart(); with only readings from before the goal, it's the
 * latest one (so 0% of the way). Weekly goals pass weeklyGoalStart(). The trend is the least-squares slope over the last 4
 * weeks. On pace means the trend reaches the target by the end of its date.
 */
export function goalProgress(input: {
  startValue: number | null
  targetValue: number
  targetDate: string | null
  startedAt: Date
  points: Point[]
  now: Date
  tz: string
}): GoalProgress {
  const { targetValue: target, now, tz } = input
  const points = [...input.points].sort((a, b) => a.date.getTime() - b.date.getTime())
  const base: GoalProgress = {
    start: input.startValue, current: null, target, percent: null, reached: false,
    trendPerWeek: null, pace: 'no_data', projectedDate: null, neededPerWeek: null, points,
  }
  if (!points.length) return { ...base, start: input.startValue === null ? null : round1(input.startValue) }

  const start = goalStart(input.startValue, input.startedAt, points) ?? points[points.length - 1].value
  const current = points[points.length - 1].value
  const up = target >= start
  const reached = up ? current >= target : current <= target
  const percent = target === start
    ? (reached ? 100 : 0)
    : Math.max(0, Math.min(100, Math.round(((current - start) / (target - start)) * 100)))

  const recent = points.filter(p => p.date.getTime() >= now.getTime() - TREND_DAYS * DAY_MS)
  const span = recent.length ? (recent[recent.length - 1].date.getTime() - recent[0].date.getTime()) / DAY_MS : 0
  const slope = recent.length >= 2 && span >= MIN_TREND_SPAN_DAYS ? slopePerDay(recent) : null

  let neededPerWeek: number | null = null
  let targetEnd: Date | null = null
  if (input.targetDate) {
    const d = parseIsoDate(input.targetDate)
    if (d) {
      targetEnd = dayBounds(d, tz)[1]
      const daysLeft = (targetEnd.getTime() - now.getTime()) / DAY_MS
      if (!reached && daysLeft > 0) neededPerWeek = roundTo(((target - current) / daysLeft) * 7, 2)
    }
  }

  let pace: Pace
  let projectedDate: string | null = null
  if (reached) pace = 'reached'
  else if (slope === null) pace = 'not_enough_data'
  else {
    const toGo = target - current
    const days = slope === 0 || toGo * slope <= 0 ? Infinity : toGo / slope
    if (days > MAX_PROJECTION_DAYS) pace = 'not_moving'
    else {
      const when = new Date(now.getTime() + days * DAY_MS)
      projectedDate = isoDate(localDate(when, tz))
      pace = targetEnd ? (when.getTime() <= targetEnd.getTime() ? 'on_pace' : 'behind') : 'on_pace'
    }
  }

  return {
    start: round1(start), current: round1(current), target, percent, reached,
    trendPerWeek: slope === null ? null : roundTo(slope * 7, 2),
    pace, projectedDate, neededPerWeek, points,
  }
}
