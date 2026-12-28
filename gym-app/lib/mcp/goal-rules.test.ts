import { describe, it, expect, beforeEach } from 'vitest'
import { GymTools } from './tools'
import type { Exercise } from './logic'
import type { GoalRow, GymRepo, MeasurementRow } from './repo'

// The one-active-goal rule in the connector, against an in-memory repo:
// a built-in exercise and the person's edited copy are one lift, and an
// achieved or dropped goal can't be made active over a newer active one.

const ME = '11111111-1111-4111-8111-111111111111'
const BENCH = '22222222-2222-4222-8222-222222222222'
const MY_BENCH = '33333333-3333-4333-8333-333333333333'
const SQUAT = '44444444-4444-4444-8444-444444444444'
const NOW = new Date('2026-12-28T00:00:00Z')

const goalRow = (g: Partial<GoalRow>): GoalRow => ({
  id: 'g', user_id: ME, metric: 'weight_kg', exercise_id: null, start_value: null, target_value: 80, target_date: null,
  status: 'active', note: null, started_at: NOW.toISOString(), achieved_at: null, created_at: NOW.toISOString(),
  updated_at: NOW.toISOString(), ...g,
})

function fakeRepo(exercises: Exercise[], measurements: MeasurementRow[] = [], workoutDates: string[] = []) {
  const goals: GoalRow[] = []
  const goalWrites: string[] = []
  let n = 0
  const nope = () => { throw new Error('not used here') }
  const repo = {
    userId: ME,
    goals,
    allExercises: async () => exercises,
    exerciseHistory: async () => [],
    workoutsBetween: async (from: Date, to: Date) => workoutDates
      .filter(d => new Date(d) >= from && new Date(d) < to).map((date, i) => ({ id: `w${i}`, date })),
    measurements: async () => [...measurements].filter(m => !m.deleted_at)
      .sort((a, b) => (a.measured_at < b.measured_at ? 1 : -1)),
    insertMeasurement: async (row: Partial<MeasurementRow>) => {
      const m = {
        id: `m${measurements.length + 1}`, user_id: ME, source: 'manual', source_sample_id: null, note: null, deleted_at: null,
        measured_at: NOW.toISOString(), ...row,
      } as MeasurementRow
      measurements.push(m)
      return m
    },
    getMeasurement: async (id: string) => measurements.find(m => m.id === id && !m.deleted_at) ?? null,
    updateMeasurement: async (id: string, patch: Partial<MeasurementRow>) => {
      const m = measurements.find(x => x.id === id && !x.deleted_at)
      if (!m) return null
      Object.assign(m, patch)
      return m
    },
    deleteMeasurement: async (id: string) => {
      const i = measurements.findIndex(x => x.id === id)
      if (i >= 0) measurements.splice(i, 1)
      return i >= 0
    },
    hideMeasurement: async (id: string) => {
      const m = measurements.find(x => x.id === id)
      if (m) m.deleted_at = NOW.toISOString()
      return !!m
    },
    getGoal: async (id: string) => goals.find(g => g.id === id) ?? null,
    insertGoal: async (row: Partial<GoalRow>) => {
      const g = {
        id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, user_id: ME, status: 'active', start_value: null,
        started_at: NOW.toISOString(), achieved_at: null, created_at: NOW.toISOString(), updated_at: NOW.toISOString(),
        target_date: null, note: null, exercise_id: null, ...row,
      } as GoalRow
      goals.push(g)
      return g
    },
    updateGoal: async (id: string, patch: Partial<GoalRow>) => {
      goalWrites.push(id)
      const g = goals.find(x => x.id === id)
      if (!g) return null
      Object.assign(g, patch)
      return g
    },
    deleteGoal: nope, categories: nope, addCategory: nope, insertExercise: nope, updateExercise: nope, logWorkout: nope,
    recentWorkouts: nope, getWorkout: nope, getEntry: nope, addEntries: nope, updateEntry: nope, deleteEntry: nope,
    setWorkoutDate: nope, deleteWorkout: nope, moveEntries: nope,
  }
  return { repo: { ...repo, goals: async () => goals } as unknown as GymRepo, goals, measurements, goalWrites }
}

describe('one active goal per metric', () => {
  const builtIn: Exercise = { id: BENCH, name: 'Bench Press', is_default: true, user_id: null, parent_exercise_id: null }
  const copy: Exercise = { id: MY_BENCH, name: 'Bench Press', is_default: false, user_id: ME, parent_exercise_id: BENCH }
  const squat: Exercise = { id: SQUAT, name: 'Squat', is_default: true, user_id: null, parent_exercise_id: null }
  let tools: GymTools
  let goals: GoalRow[]

  beforeEach(() => {
    const f = fakeRepo([builtIn, copy, squat])
    tools = new GymTools(f.repo, 'Australia/Melbourne', () => NOW)
    goals = f.goals
  })

  it('treats a goal on the built-in as a goal on the edited copy', async () => {
    // A goal set before the person edited Bench Press points at the built-in;
    // "bench press" now finds their copy.
    goals.push(goalRow({ id: 'g1', user_id: ME, metric: 'exercise_1rm', exercise_id: BENCH, status: 'active', target_value: 100 }))
    const again = await tools.setGoal({ exercise: 'bench press', target: 110 })
    expect(again.isError).toBe(true)
    expect(again.text).toContain('already an active goal')
    expect(goals).toHaveLength(1)
  })

  it('still allows a goal on another exercise', async () => {
    goals.push(goalRow({ id: 'g1', user_id: ME, metric: 'exercise_1rm', exercise_id: BENCH, status: 'active' }))
    const r = await tools.setGoal({ exercise: 'squat', target: 150 })
    expect(r.isError).toBeFalsy()
  })

  it("won't make an old goal active again over a newer active one", async () => {
    const old = (await tools.setGoal({ metric: 'weight_kg', target: 85 })).data!.goal as { id: string }
    await tools.updateGoal({ goalId: old.id, status: 'dropped' })
    const newer = await tools.setGoal({ metric: 'weight_kg', target: 80 })
    expect(newer.isError).toBeFalsy()
    const r = await tools.updateGoal({ goalId: old.id, status: 'active' })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/already an active goal/i)
    expect(goals.find(g => g.id === old.id)!.status).toBe('dropped')
  })

  it("won't make an old 1RM goal active again over a newer one on the edited copy", async () => {
    goals.push(goalRow({ id: 'old', user_id: ME, metric: 'exercise_1rm', exercise_id: BENCH, status: 'achieved', target_value: 90 }))
    goals.push(goalRow({ id: 'new', user_id: ME, metric: 'exercise_1rm', exercise_id: MY_BENCH, status: 'active', target_value: 110 }))
    const r = await tools.updateGoal({ goalId: 'old', status: 'active' })
    expect(r.isError).toBe(true)
    expect(goals.find(g => g.id === 'old')!.status).toBe('achieved')
  })

  it('makes a goal active again when nothing else is active', async () => {
    const old = (await tools.setGoal({ metric: 'weight_kg', target: 85 })).data!.goal as { id: string }
    await tools.updateGoal({ goalId: old.id, status: 'achieved' })
    const r = await tools.updateGoal({ goalId: old.id, status: 'active' })
    expect(r.isError).toBeFalsy()
    expect(goals.find(g => g.id === old.id)!.status).toBe('active')
  })
})

describe('list_goals', () => {
  it('shows each goal\'s status and start', async () => {
    const f = fakeRepo([])
    const tools = new GymTools(f.repo, 'Australia/Melbourne', () => NOW)
    f.goals.push(goalRow({ id: 'a', metric: 'weight_kg', start_value: 84.2, target_value: 80, status: 'active' }))
    f.goals.push(goalRow({ id: 'b', metric: 'body_fat_pct', start_value: null, target_value: 15, status: 'achieved' }))
    const r = await tools.listGoals()
    expect(r.text).toMatch(/Body weight: 80 kg.*start 84\.2 kg.*active/)
    expect(r.text).toMatch(/Body fat: 15%.*no start yet.*achieved/)
  })
})

describe('a goal set with nothing on record', () => {
  const at = (h: number, day = 27) => new Date(Date.UTC(2026, 11, day, h)).toISOString()
  const m = (id: string, h: number, value: number, source: 'manual' | 'apple_health' = 'manual') =>
    ({ id, user_id: ME, kind: 'weight_kg', value, measured_at: at(h), source, source_sample_id: null, note: null, deleted_at: null })
  const W1 = '77777777-7777-4777-8777-777777777771', W2 = '77777777-7777-4777-8777-777777777772'
  let f: ReturnType<typeof fakeRepo>
  let tools: GymTools
  const start = async () => (await tools.goalProgress('g')).data!.goals as { start: number; current: number; reached: boolean }[]

  beforeEach(() => {
    f = fakeRepo([], [m('m1', 9, 70, 'apple_health'), m(W1, 11, 84.2), m('m3', 12, 83.9, 'apple_health')])
    tools = new GymTools(f.repo, 'Australia/Melbourne', () => NOW)
    f.goals.push(goalRow({ id: 'g', metric: 'weight_kg', start_value: null, target_value: 80, started_at: at(10) }))
  })

  it('starts from the first reading after it was set, ignoring older ones, and goal_progress saves nothing', async () => {
    expect(await start()).toMatchObject([{ start: 84.2, current: 83.9, reached: false }])
    expect(f.goals[0].start_value).toBeNull()
    expect(f.goalWrites).toEqual([])
  })

  it('an earlier reading that is still after the goal, arriving later, becomes the start', async () => {
    await start()
    f.measurements.push({ ...m(W2, 10, 85, 'apple_health'), measured_at: new Date(Date.UTC(2026, 11, 27, 10, 30)).toISOString() })
    expect((await start())[0].start).toBe(85)
  })

  it('correcting or deleting the reading that was the start moves the start', async () => {
    await start()
    expect((await tools.updateMeasurement({ measurementId: W1, value: 84.6 })).isError).toBeFalsy()
    expect((await start())[0].start).toBe(84.6)
    expect((await tools.deleteMeasurement(W1)).isError).toBeFalsy()
    expect((await start())[0].start).toBe(83.9)
    expect(f.goalWrites).toEqual([])
  })
})

describe('setting goals', () => {
  const bench: Exercise = { id: BENCH, name: 'Bench Press', is_default: true, user_id: null, parent_exercise_id: null }

  it('a workouts-per-week goal saves the last 7 days\' count as its start, 0 with none', async () => {
    const none = fakeRepo([])
    const r0 = await new GymTools(none.repo, 'Australia/Melbourne', () => NOW).setGoal({ metric: 'workouts_per_week', target: 4 })
    expect(r0.data!.goal).toMatchObject({ start: 0 })
    const days = ['2026-12-10', '2026-12-22', '2026-12-24', '2026-12-26'].map(d => `${d}T00:00:00Z`)
    const some = fakeRepo([], [], days)
    const r = await new GymTools(some.repo, 'Australia/Melbourne', () => NOW).setGoal({ metric: 'workouts_per_week', target: 4 })
    expect(r.data!.goal).toMatchObject({ start: 3 })
  })

  it('caps a 1RM target at 500 kg, the same as logging', async () => {
    const tools = new GymTools(fakeRepo([bench]).repo, 'Australia/Melbourne', () => NOW)
    const r = await tools.setGoal({ exercise: 'bench press', target: 1000 })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('between 1 and 500 kg')
    expect((await tools.setGoal({ exercise: 'bench press', target: 500 })).isError).toBeFalsy()
  })

  it('names the exercise and says 1RM when nothing is logged for it yet', async () => {
    const tools = new GymTools(fakeRepo([bench]).repo, 'Australia/Melbourne', () => NOW)
    const r = await tools.setGoal({ exercise: 'bench press', target: 100 })
    expect(r.text).toContain('No Bench Press 1RM (estimated) on record yet')
  })
})

describe('progress text by status', () => {
  const reachedGoal = (status: GoalRow['status']) => {
    const f = fakeRepo([], [{ id: 'r', user_id: ME, kind: 'weight_kg', value: 79, measured_at: '2026-12-27T00:00:00Z', source: 'manual', source_sample_id: null, note: null, deleted_at: null }])
    f.goals.push(goalRow({ id: 'g', start_value: 84, target_value: 80, status }))
    return new GymTools(f.repo, 'Australia/Melbourne', () => NOW).goalProgress('g')
  }

  it('says Achieved only for an achieved goal, Target reached for an active one, Dropped for a dropped one', async () => {
    expect((await reachedGoal('achieved')).text).toContain('. Achieved.')
    const active = (await reachedGoal('active')).text
    expect(active).toContain('Target reached')
    expect(active).not.toContain('Achieved')
    const dropped = (await reachedGoal('dropped')).text
    expect(dropped).toContain('. Dropped.')
    expect(dropped).not.toMatch(/Target reached|Achieved|pace/i)
  })
})

describe('correcting body measurements', () => {
  const at = new Date('2026-12-27T21:00:00Z').toISOString()
  const row = (id: string, source: 'manual' | 'apple_health') =>
    ({ id, user_id: ME, kind: 'weight_kg', value: 84.2, measured_at: at, source, source_sample_id: source === 'apple_health' ? 'hk-1' : null, note: null, deleted_at: null })
  const M1 = '55555555-5555-4555-8555-555555555555', H1 = '66666666-6666-4666-8666-666666666666'
  let f: ReturnType<typeof fakeRepo>
  let tools: GymTools
  beforeEach(() => {
    f = fakeRepo([], [row(M1, 'manual'), row(H1, 'apple_health')])
    tools = new GymTools(f.repo, 'Australia/Melbourne', () => NOW)
  })

  it('measurements shows each reading\'s id', async () => {
    const r = await tools.measurements({})
    expect(r.text).toContain(M1)
    expect(r.text).toContain(H1)
  })

  it('deletes a reading logged by hand', async () => {
    const r = await tools.deleteMeasurement(M1)
    expect(r.isError).toBeFalsy()
    expect(f.measurements.map(m => m.id)).toEqual([H1])
  })

  it('hides an Apple Health reading so the next import does not bring it back', async () => {
    const r = await tools.deleteMeasurement(H1)
    expect(r.isError).toBeFalsy()
    expect(r.text).toMatch(/Apple Health/)
    expect(f.measurements.find(m => m.id === H1)!.deleted_at).toBeTruthy()
    expect((await tools.measurements({})).text).not.toContain(H1)
  })

  it('says day names with a capital inside sentences', async () => {
    f.measurements.push({ ...row('88888888-8888-4888-8888-888888888888', 'manual'), measured_at: '2026-12-26T01:00:00Z' })
    expect((await tools.deleteMeasurement('88888888-8888-4888-8888-888888888888')).text).toContain('from Saturday (2026-12-26)')
    expect((await tools.logMeasurement({ kind: 'weight', value: 84, date: '2026-12-14' })).text).toContain('for Monday 14 December (2026-12-14)')
    expect((await tools.logMeasurement({ kind: 'weight', value: 84 })).text).toContain('for today (2026-12-28)')
  })

  it('needs a real id', async () => {
    expect((await tools.deleteMeasurement('nope')).isError).toBe(true)
  })

  it('corrects a value or date, with the same limits as logging', async () => {
    const r = await tools.updateMeasurement({ measurementId: M1, value: 83.4 })
    expect(r.isError).toBeFalsy()
    expect(Number(f.measurements[0].value)).toBe(83.4)
    expect((await tools.updateMeasurement({ measurementId: M1, value: 8000 })).isError).toBe(true)
    expect((await tools.updateMeasurement({ measurementId: M1 })).isError).toBe(true)
    const d = await tools.updateMeasurement({ measurementId: M1, date: '2026-12-20' })
    expect(d.isError).toBeFalsy()
    expect(f.measurements[0].measured_at.slice(0, 10)).toBe('2026-12-20') // midday on the 20th in Melbourne
    expect((await tools.updateMeasurement({ measurementId: M1, date: '2027-01-30' })).isError).toBe(true)
  })
})
