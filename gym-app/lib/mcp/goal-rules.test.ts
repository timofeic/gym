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

function fakeRepo(exercises: Exercise[], measurements: MeasurementRow[] = []) {
  const goals: GoalRow[] = []
  let n = 0
  const nope = () => { throw new Error('not used here') }
  const repo = {
    userId: ME,
    goals,
    allExercises: async () => exercises,
    exerciseHistory: async () => [],
    workoutsBetween: async () => [],
    measurements: async () => measurements,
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
      const g = goals.find(x => x.id === id)
      if (!g) return null
      Object.assign(g, patch)
      return g
    },
    deleteGoal: nope, categories: nope, addCategory: nope, insertExercise: nope, updateExercise: nope, logWorkout: nope,
    recentWorkouts: nope, getWorkout: nope, getEntry: nope, addEntries: nope, updateEntry: nope, deleteEntry: nope,
    setWorkoutDate: nope, deleteWorkout: nope, moveEntries: nope, insertMeasurement: nope,
  }
  return { repo: { ...repo, goals: async () => goals } as unknown as GymRepo, goals }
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
