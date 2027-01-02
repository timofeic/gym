import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { signSupabaseToken } from '@/lib/native/tokens'
import type { Exercise, HistoryEntry, WorkoutRow } from './logic'
import type { Confidence, MealItem, Slot, TargetRow, Targets } from './nutrition'

// Talks to Supabase as one user, with a short-lived token for that user, so row
// level security limits every query to their own data. Mirrors agent/gym_agent/data.py.

const WORKOUT_SELECT = 'id,user_id,date,workout_exercises(id,exercise_id,sets,reps,weight,exercises(id,name,categories))'
const MEAL_SELECT = 'id,user_id,eaten_on,eaten_time,slot,dish,description,items,confidence,share_ate,share_of'
const TARGET_SELECT = 'effective_from,kcal,protein_g,carbs_g,fat_g'

export type Category = { id: string; name: string }
export type Entry = { exercise_id: string; sets: number; reps: number; weight: number }
export type EntryRow = Entry & { id: string; workout_id: string; workouts: { id: string; user_id: string; date: string } | null }

export type GoalStatus = 'active' | 'achieved' | 'dropped'
export type GoalRow = {
  id: string
  user_id: string
  metric: string
  exercise_id: string | null
  start_value: number | string | null
  target_value: number | string
  target_date: string | null
  status: GoalStatus
  note: string | null
  started_at: string
  achieved_at: string | null
  created_at: string
  updated_at: string
}
export type NewGoal = Pick<GoalRow, 'metric' | 'exercise_id' | 'target_date' | 'note'> & { start_value: number | null; target_value: number }
export type GoalPatch = Partial<Pick<GoalRow, 'target_date' | 'status' | 'note' | 'achieved_at'>> & { target_value?: number; start_value?: number }

export type MeasurementRow = {
  id: string
  user_id: string
  kind: string
  value: number | string
  measured_at: string
  source: 'manual' | 'apple_health'
  source_sample_id: string | null
  note: string | null
  /** Set when an Apple Health reading is deleted: the row stays so a later import skips it. */
  deleted_at?: string | null
}

export type MealRow = {
  id: string
  user_id: string
  /** The day on the person's own clock, YYYY-MM-DD. */
  eaten_on: string
  /** HH:MM, or HH:MM:SS as the database returns it. */
  eaten_time: string
  slot: Slot
  dish: string
  description: string | null
  items: MealItem[]
  confidence: Confidence | null
  share_ate: number | null
  share_of: number | null
}
export type NewMeal = Omit<MealRow, 'id' | 'user_id'>

export interface GymRepo {
  userId: string
  allExercises(): Promise<Exercise[]>
  categories(): Promise<Category[]>
  addCategory(name: string): Promise<Category>
  insertExercise(row: Partial<Exercise>): Promise<Exercise>
  updateExercise(id: string, patch: Partial<Exercise>): Promise<Exercise>
  logWorkout(entries: Entry[], when?: Date): Promise<{ id: string; date: string }>
  recentWorkouts(limit: number): Promise<WorkoutRow[]>
  workoutsBetween(start: Date, end: Date): Promise<WorkoutRow[]>
  /** How many workouts fall after `after` and up to `upTo`. A count, so no row limit applies. */
  countWorkouts(after: Date, upTo: Date): Promise<number>
  exerciseHistory(exerciseId: string): Promise<HistoryEntry[]>
  // Changing workouts. Row level security hides other people's rows, so these
  // find nothing (and change nothing) for someone else's ids.
  getWorkout(id: string): Promise<WorkoutRow | null>
  getEntry(id: string): Promise<EntryRow | null>
  addEntries(workoutId: string, entries: Entry[]): Promise<void>
  updateEntry(id: string, patch: Partial<Entry>): Promise<void>
  deleteEntry(id: string): Promise<void>
  setWorkoutDate(id: string, when: Date): Promise<void>
  deleteWorkout(id: string): Promise<void>
  moveEntries(fromWorkoutIds: string[], toWorkoutId: string): Promise<void>
  // Goals and body measurements. Row level security again keeps these to the person.
  goals(): Promise<GoalRow[]>
  getGoal(id: string): Promise<GoalRow | null>
  insertGoal(row: NewGoal): Promise<GoalRow>
  updateGoal(id: string, patch: GoalPatch): Promise<GoalRow | null>
  deleteGoal(id: string): Promise<boolean>
  /** Newest first; readings at the same moment by id. */
  measurements(opts: { kind?: string; since?: Date; limit?: number }): Promise<MeasurementRow[]>
  /** The earliest reading of this kind on or after `since`, whatever the history size. */
  firstMeasurement(kind: string, since: Date): Promise<MeasurementRow | null>
  /** The latest reading: newest moment, and at the same moment the highest id, as progress and the app pick it. */
  latestMeasurement(kind: string): Promise<MeasurementRow | null>
  insertMeasurement(row: { kind: string; value: number; measured_at?: string; note?: string | null }): Promise<MeasurementRow>
  getMeasurement(id: string): Promise<MeasurementRow | null>
  updateMeasurement(id: string, patch: { value?: number; measured_at?: string; note?: string | null }): Promise<MeasurementRow | null>
  /** Removes a reading logged by hand. */
  deleteMeasurement(id: string): Promise<boolean>
  /** Hides an imported reading, keeping its row so importing again doesn't bring it back. */
  hideMeasurement(id: string): Promise<boolean>
  // Meals and nutrition targets. A meal's items are in its own row, so each
  // save or change below happens completely or not at all. What was eaten only
  // ever goes in a request body, never in a filter: filters are part of the
  // URL, which servers log.
  /** Earliest first, both days included. */
  mealsBetween(from: string, to: string): Promise<MealRow[]>
  getMeal(id: string): Promise<MealRow | null>
  /** With an id, saves nothing and gives null if a meal already has that id. */
  insertMeal(row: NewMeal & { id?: string }): Promise<MealRow | null>
  updateMeal(id: string, patch: Partial<NewMeal>): Promise<MealRow | null>
  deleteMeal(id: string): Promise<boolean>
  /** Target changes up to this day, newest first. `days` of them are enough to cover that many days, since a day has one at most. */
  targetsUpTo(date: string, days: number): Promise<TargetRow[]>
  /**
   * Sets the targets from this day on. `targets` is all four, for the first
   * change of the day; if the day already has a row, only `changes` are written,
   * so two changes at the same instant can't undo each other.
   */
  saveTargets(from: string, targets: Targets, changes: Partial<Targets>): Promise<TargetRow>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (id: string) => UUID.test(id)

function must<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data as T
}

export async function supabaseRepo(opts: {
  url: string
  anonKey: string
  jwtSecret: string
  userId: string
}): Promise<GymRepo> {
  // Five minutes is plenty for one MCP request.
  const { accessToken } = await signSupabaseToken({ id: opts.userId, email: '', name: null }, opts.jwtSecret, 300)
  const db: SupabaseClient = createClient(opts.url, opts.anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const userId = opts.userId

  return {
    userId,
    async allExercises() {
      return must(await db.from('exercises').select('*').order('name'))
    },
    async categories() {
      return must(await db.from('categories').select('id,name').order('name'))
    },
    async addCategory(name) {
      return must(await db.from('categories').insert({ name }).select('id,name').single())
    },
    async insertExercise(row) {
      return must(await db.from('exercises').insert({ ...row, user_id: userId, is_default: false }).select('*').single())
    },
    async updateExercise(id, patch) {
      const rows = must(await db.from('exercises').update(patch).eq('id', id).select('*'))
      if (!rows.length) throw new Error("That exercise can't be changed.")
      return rows[0]
    },
    async logWorkout(entries, when) {
      const body: Record<string, unknown> = { user_id: userId }
      if (when) body.date = when.toISOString()
      const workout = must(await db.from('workouts').insert(body).select('id,date').single()) as { id: string; date: string }
      const res = await db.from('workout_exercises').insert(entries.map(e => ({ workout_id: workout.id, ...e })))
      if (res.error) {
        await db.from('workouts').delete().eq('id', workout.id)
        throw new Error(res.error.message)
      }
      return workout
    },
    async recentWorkouts(limit) {
      return must(await db.from('workouts').select(WORKOUT_SELECT).order('date', { ascending: false }).limit(limit)) as unknown as WorkoutRow[]
    },
    async workoutsBetween(start, end) {
      return must(
        await db.from('workouts').select(WORKOUT_SELECT)
          .gte('date', start.toISOString()).lt('date', end.toISOString())
          .order('date', { ascending: false }),
      ) as unknown as WorkoutRow[]
    },
    async countWorkouts(after, upTo) {
      const res = await db.from('workouts').select('id', { count: 'exact', head: true })
        .gt('date', after.toISOString()).lte('date', upTo.toISOString())
      if (res.error) throw new Error(res.error.message)
      return res.count ?? 0
    },
    async exerciseHistory(exerciseId) {
      const rows = must(
        await db.from('workout_exercises').select('sets,reps,weight,workouts(date)').eq('exercise_id', exerciseId),
      ) as unknown as { sets: number; reps: number; weight: number; workouts: { date: string } | null }[]
      return rows
        .filter(r => r.workouts)
        .map(r => ({ sets: r.sets, reps: r.reps, weight: r.weight, date: r.workouts!.date }))
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    },
    async getWorkout(id) {
      if (!isUuid(id)) return null
      return must(await db.from('workouts').select(WORKOUT_SELECT).eq('id', id).maybeSingle()) as unknown as WorkoutRow | null
    },
    async getEntry(id) {
      if (!isUuid(id)) return null
      return must(
        await db.from('workout_exercises').select('id,workout_id,exercise_id,sets,reps,weight,workouts(id,user_id,date)').eq('id', id).maybeSingle(),
      ) as unknown as EntryRow | null
    },
    async addEntries(workoutId, entries) {
      must(await db.from('workout_exercises').insert(entries.map(e => ({ workout_id: workoutId, ...e }))))
    },
    async updateEntry(id, patch) {
      const rows = must(await db.from('workout_exercises').update(patch).eq('id', id).select('id'))
      if (!rows.length) throw new Error("Couldn't find that entry.")
    },
    async deleteEntry(id) {
      must(await db.from('workout_exercises').delete().eq('id', id))
    },
    async setWorkoutDate(id, when) {
      const rows = must(await db.from('workouts').update({ date: when.toISOString() }).eq('id', id).select('id'))
      if (!rows.length) throw new Error("Couldn't find that workout.")
    },
    async deleteWorkout(id) {
      must(await db.from('workouts').delete().eq('id', id))
    },
    async moveEntries(fromWorkoutIds, toWorkoutId) {
      must(await db.from('workout_exercises').update({ workout_id: toWorkoutId }).in('workout_id', fromWorkoutIds))
    },
    async goals() {
      return must(await db.from('goals').select('*').order('created_at'))
    },
    async getGoal(id) {
      if (!isUuid(id)) return null
      return must(await db.from('goals').select('*').eq('id', id).maybeSingle())
    },
    async insertGoal(row) {
      return must(await db.from('goals').insert({ ...row, user_id: userId }).select('*').single())
    },
    async updateGoal(id, patch) {
      if (!isUuid(id)) return null
      const rows = must(await db.from('goals').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).select('*')) as GoalRow[]
      return rows[0] ?? null
    },
    async deleteGoal(id) {
      if (!isUuid(id)) return false
      const rows = must(await db.from('goals').delete().eq('id', id).select('id')) as { id: string }[]
      return rows.length > 0
    },
    async measurements({ kind, since, limit }) {
      let q = db.from('body_measurements').select('*').is('deleted_at', null)
      if (kind) q = q.eq('kind', kind)
      if (since) q = q.gte('measured_at', since.toISOString())
      // Ties on the same moment break by id, as the app does, so both pick the same latest and first reading.
      return must(await q.order('measured_at', { ascending: false }).order('id', { ascending: true }).limit(limit ?? 1000))
    },
    async firstMeasurement(kind, since) {
      const rows = must(
        await db.from('body_measurements').select('*').is('deleted_at', null).eq('kind', kind)
          .gte('measured_at', since.toISOString()).order('measured_at', { ascending: true }).order('id', { ascending: true }).limit(1),
      ) as MeasurementRow[]
      return rows[0] ?? null
    },
    async latestMeasurement(kind) {
      const rows = must(
        await db.from('body_measurements').select('*').is('deleted_at', null).eq('kind', kind)
          .order('measured_at', { ascending: false }).order('id', { ascending: false }).limit(1),
      ) as MeasurementRow[]
      return rows[0] ?? null
    },
    async insertMeasurement(row) {
      return must(await db.from('body_measurements').insert({ ...row, user_id: userId, source: 'manual' }).select('*').single())
    },
    async getMeasurement(id) {
      if (!isUuid(id)) return null
      return must(await db.from('body_measurements').select('*').eq('id', id).is('deleted_at', null).maybeSingle()) as MeasurementRow | null
    },
    async updateMeasurement(id, patch) {
      if (!isUuid(id)) return null
      const rows = must(await db.from('body_measurements').update(patch).eq('id', id).is('deleted_at', null).select('*')) as MeasurementRow[]
      return rows[0] ?? null
    },
    async deleteMeasurement(id) {
      if (!isUuid(id)) return false
      const rows = must(await db.from('body_measurements').delete().eq('id', id).select('id')) as { id: string }[]
      return rows.length > 0
    },
    async hideMeasurement(id) {
      if (!isUuid(id)) return false
      const rows = must(await db.from('body_measurements').update({ deleted_at: new Date().toISOString() }).eq('id', id).is('deleted_at', null).select('id')) as { id: string }[]
      return rows.length > 0
    },
    async mealsBetween(from, to) {
      return must(
        await db.from('meals').select(MEAL_SELECT).gte('eaten_on', from).lte('eaten_on', to)
          .order('eaten_on').order('eaten_time').order('created_at'),
      ) as unknown as MealRow[]
    },
    async getMeal(id) {
      if (!isUuid(id)) return null
      return must(await db.from('meals').select(MEAL_SELECT).eq('id', id).maybeSingle()) as unknown as MealRow | null
    },
    async insertMeal(row) {
      const rows = must(await db.from('meals').upsert({ ...row, user_id: userId }, { onConflict: 'id', ignoreDuplicates: true }).select(MEAL_SELECT)) as unknown as MealRow[]
      return rows[0] ?? null
    },
    async updateMeal(id, patch) {
      if (!isUuid(id)) return null
      const rows = must(await db.from('meals').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).select(MEAL_SELECT)) as unknown as MealRow[]
      return rows[0] ?? null
    },
    async deleteMeal(id) {
      if (!isUuid(id)) return false
      const rows = must(await db.from('meals').delete().eq('id', id).select('id')) as { id: string }[]
      return rows.length > 0
    },
    async targetsUpTo(date, days) {
      return must(
        await db.from('nutrition_targets').select(TARGET_SELECT).lte('effective_from', date).order('effective_from', { ascending: false }).limit(days),
      ) as unknown as TargetRow[]
    },
    async saveTargets(from, targets, changes) {
      const added = must(
        await db.from('nutrition_targets').upsert({ ...targets, user_id: userId, effective_from: from }, { onConflict: 'user_id,effective_from', ignoreDuplicates: true })
          .select(TARGET_SELECT),
      ) as unknown as TargetRow[]
      if (added.length) return added[0]
      return must(
        await db.from('nutrition_targets').update({ ...changes, updated_at: new Date().toISOString() }).eq('user_id', userId).eq('effective_from', from)
          .select(TARGET_SELECT).single(),
      ) as unknown as TargetRow
    },
  }
}
