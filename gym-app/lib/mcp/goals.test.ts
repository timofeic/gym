import { describe, it, expect } from 'vitest'
import * as logic from './logic'

// Goal and measurement rules. The iPhone app has the same cases in
// ios/Packages/GymCore/Tests/GymCoreTests/GoalTests.swift, so both show the same numbers.

const TZ = 'Australia/Melbourne'
const day = (iso: string, hour = 8) => logic.zonedTime(+iso.slice(0, 4), +iso.slice(5, 7), +iso.slice(8, 10), TZ, hour)

describe('estimated 1RM', () => {
  it('uses Epley: weight × (1 + reps / 30)', () => {
    expect(logic.estimatedOneRepMax(85, 5)).toBeCloseTo(99.1667, 3)
    expect(logic.estimatedOneRepMax(60, 8)).toBe(76)
  })

  it('a single is the weight lifted', () => {
    expect(logic.estimatedOneRepMax(100, 1)).toBe(100)
  })

  it('takes the best set of each day, in the person\'s timezone', () => {
    const sets = [
      { date: day('2026-12-01').toISOString(), sets: 3, reps: 5, weight: 85 }, // 99.17
      { date: day('2026-12-01', 9).toISOString(), sets: 1, reps: 1, weight: 95 }, // 95
      { date: day('2026-12-04').toISOString(), sets: 3, reps: 8, weight: 60 }, // 76
      // 11 pm on the 4th in Melbourne is still the 4th.
      { date: day('2026-12-04', 23).toISOString(), sets: 3, reps: 3, weight: 80 }, // 88
    ]
    const series = logic.oneRepMaxSeries(sets, TZ)
    expect(series.map(p => Math.round(p.value * 10) / 10)).toEqual([99.2, 88])
    expect(series).toHaveLength(2)
  })
})

describe('measurement kinds', () => {
  it('turns loose names into kinds', () => {
    expect(logic.normalizeKind('Weight')).toBe('weight_kg')
    expect(logic.normalizeKind('body weight')).toBe('weight_kg')
    expect(logic.normalizeKind('Body fat')).toBe('body_fat_pct')
    expect(logic.normalizeKind('body_fat_pct')).toBe('body_fat_pct')
    expect(logic.normalizeKind('waist')).toBe('waist_cm')
    expect(logic.normalizeKind('Resting heart rate')).toBe('resting_heart_rate')
    expect(logic.normalizeKind('  ')).toBe('')
  })

  it('checks values are believable', () => {
    expect(logic.measurementIssues('weight_kg', 84.2)).toEqual([])
    expect(logic.measurementIssues('weight_kg', 8420)).toEqual(['weight must be between 20 and 400 kg'])
    expect(logic.measurementIssues('body_fat_pct', 0.185)).toEqual(['body fat must be between 2 and 75 %'])
    expect(logic.measurementIssues('waist_cm', 90)).toEqual([])
    expect(logic.measurementIssues('resting_heart_rate', -1)).toEqual(['resting heart rate must be more than 0'])
  })

  it('labels and units', () => {
    expect(logic.metricLabel('weight_kg')).toBe('Body weight')
    expect(logic.metricLabel('body_fat_pct')).toBe('Body fat')
    expect(logic.metricLabel('exercise_1rm', 'Bench Press')).toBe('Bench Press 1RM (estimated)')
    expect(logic.metricLabel('workouts_per_week')).toBe('Workouts per week')
    expect(logic.metricLabel('resting_heart_rate')).toBe('Resting heart rate')
    expect(logic.metricUnit('weight_kg')).toBe('kg')
    expect(logic.metricUnit('exercise_1rm')).toBe('kg')
    expect(logic.metricUnit('body_fat_pct')).toBe('%')
    expect(logic.metricUnit('waist_cm')).toBe('cm')
    expect(logic.metricUnit('workouts_per_week')).toBe('')
  })
})

describe('workouts per week', () => {
  it('counts the last 7 days, and weekly counts from Sunday', () => {
    const now = day('2026-12-17', 12) // a Thursday
    const dates = ['2026-12-01', '2026-12-03', '2026-12-08', '2026-12-10', '2026-12-12', '2026-12-15', '2026-12-16'].map(d => day(d).toISOString())
    const series = logic.workoutsPerWeekSeries(dates, now, TZ)
    // Weeks starting Sunday 29 Nov, 6 Dec, then the last 7 days.
    expect(series.map(p => p.value)).toEqual([2, 3, 3])
    expect(logic.isoDate(logic.localDate(series[0].date, TZ))).toBe('2026-11-29')
    expect(series[2].date.getTime()).toBe(now.getTime())
  })
})

describe('workouts per week goals', () => {
  // Thursday 17 Dec, a goal set midweek. Week points are dated at their
  // Sunday, so they must never define the start.
  const set = day('2026-12-17', 12)
  const dates = ['2026-12-08', '2026-12-10', '2026-12-12', '2026-12-15', '2026-12-16'].map(d => day(d).toISOString())

  it('a new goal starts from the workouts in the last 7 days, 0 when there are none', () => {
    expect(logic.workoutsInWeekTo(dates, set)).toBe(3) // 12, 15 and 16 Dec
    expect(logic.newGoalStart('workouts_per_week', [], dates, set)).toBe(3)
    expect(logic.newGoalStart('workouts_per_week', [], [], set)).toBe(0)
  })

  it('other goals start from the latest reading, or nothing', () => {
    const pts = [{ date: day('2026-12-01'), value: 88 }, { date: day('2026-12-10'), value: 87.25 }]
    expect(logic.newGoalStart('weight_kg', pts, [], set)).toBe(87.3)
    expect(logic.newGoalStart('weight_kg', [], [], set)).toBeNull()
  })

  it('a weekly goal saved without a start counts the 7 days to when it was set', () => {
    const now = day('2026-12-24', 12)
    const all = [...dates, ...['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23'].map(d => day(d).toISOString())]
    const start = logic.weeklyGoalStart(null, set, all)
    expect(start).toBe(3)
    expect(logic.weeklyGoalStart(2, set, all)).toBe(2)
    const p = logic.goalProgress({
      startValue: start, targetValue: 5, targetDate: null, startedAt: set,
      points: logic.workoutsPerWeekSeries(all, now, TZ), now, tz: TZ,
    })
    expect(p.start).toBe(3)
    expect(p.current).toBe(4) // 18, 21, 22 and 23 Dec
    expect(p.percent).toBe(50)
  })
})

describe('goal progress', () => {
  const now = day('2026-12-28', 12)

  it('losing weight: start, current, percent, trend and projected date', () => {
    const points = [
      { date: day('2026-12-01'), value: 88 },
      { date: day('2026-12-07'), value: 87 },
      { date: day('2026-12-14'), value: 86 },
      { date: day('2026-12-21'), value: 85 },
      { date: day('2026-12-28'), value: 84 },
    ]
    const p = logic.goalProgress({
      startValue: 88, targetValue: 80, targetDate: '2027-04-01', startedAt: day('2026-12-01'), points, now, tz: TZ,
    })
    expect(p.start).toBe(88)
    expect(p.current).toBe(84)
    expect(p.percent).toBe(50)
    expect(p.reached).toBe(false)
    // About 1 kg a week down.
    expect(p.trendPerWeek).toBeCloseTo(-1, 1)
    expect(p.pace).toBe('on_pace')
    // 4 kg to go at 1 kg a week: late January.
    expect(p.projectedDate! >= '2027-01-24' && p.projectedDate! <= '2027-01-27').toBe(true)
    expect(p.neededPerWeek).toBeCloseTo(-4 / (94 / 7), 1)
  })

  it('behind when the trend reaches the target after its date', () => {
    const points = [
      { date: day('2026-12-01'), value: 88 },
      { date: day('2026-12-28'), value: 87.5 },
    ]
    const p = logic.goalProgress({ startValue: 88, targetValue: 80, targetDate: '2027-01-31', startedAt: day('2026-12-01'), points, now, tz: TZ })
    expect(p.pace).toBe('behind')
    expect(p.projectedDate! > '2027-01-31').toBe(true)
  })

  it('not moving when the trend goes the wrong way', () => {
    const points = [
      { date: day('2026-12-10'), value: 84 },
      { date: day('2026-12-27'), value: 85 },
    ]
    const p = logic.goalProgress({ startValue: 84, targetValue: 80, targetDate: null, startedAt: day('2026-12-10'), points, now, tz: TZ })
    expect(p.pace).toBe('not_moving')
    expect(p.projectedDate).toBeNull()
    expect(p.percent).toBe(0) // never below 0
  })

  it('only the last 4 weeks count for the trend', () => {
    const points = [
      { date: day('2026-10-01'), value: 100 }, // ignored for the trend
      { date: day('2026-12-14'), value: 86 },
      { date: day('2026-12-28'), value: 86 },
    ]
    const p = logic.goalProgress({ startValue: 100, targetValue: 80, targetDate: null, startedAt: day('2026-10-01'), points, now, tz: TZ })
    expect(p.trendPerWeek).toBe(0)
    expect(p.pace).toBe('not_moving')
  })

  it('not enough data for a trend from one reading', () => {
    const p = logic.goalProgress({
      startValue: null, targetValue: 10, targetDate: null, startedAt: day('2026-12-20'),
      points: [{ date: day('2026-12-27'), value: 18.5 }], now, tz: TZ,
    })
    expect(p.start).toBe(18.5) // first reading, since none was given
    expect(p.current).toBe(18.5)
    expect(p.trendPerWeek).toBeNull()
    expect(p.pace).toBe('not_enough_data')
  })

  it('no data at all', () => {
    const p = logic.goalProgress({ startValue: null, targetValue: 10, targetDate: null, startedAt: now, points: [], now, tz: TZ })
    expect(p.current).toBeNull()
    expect(p.percent).toBeNull()
    expect(p.pace).toBe('no_data')
  })

  it('with no start given, starts from the first reading on or after the goal was set', () => {
    // A goal is only saved without a start when nothing was on record, so
    // readings dated earlier arrived later (eg an Apple Health import) and
    // must not redefine where it started.
    const points = [
      { date: day('2026-12-01'), value: 90 },
      { date: day('2026-12-10'), value: 88 },
      { date: day('2026-12-20'), value: 86 },
    ]
    const p = logic.goalProgress({ startValue: null, targetValue: 80, targetDate: null, startedAt: day('2026-12-12'), points, now, tz: TZ })
    expect(p.start).toBe(86)
    expect(logic.goalStart(null, day('2026-12-12'), points)).toBe(86)
    expect(logic.goalStart(84, day('2026-12-12'), points)).toBe(84)
    expect(logic.goalStart(null, day('2026-12-21'), points)).toBeNull()
  })

  it('a startless goal\'s start is worked out on every read, so it corrects itself', () => {
    // Nothing saved: an earlier reading that is still after the goal (a late
    // Apple Health import, or a backdated log) becomes the start.
    const set = day('2026-12-12')
    const later = [{ date: day('2026-12-20'), value: 86 }]
    expect(logic.goalProgress({ startValue: null, targetValue: 80, targetDate: null, startedAt: set, points: later, now, tz: TZ }).start).toBe(86)
    const withEarlier = [{ date: day('2026-12-14'), value: 87 }, ...later]
    expect(logic.goalProgress({ startValue: null, targetValue: 80, targetDate: null, startedAt: set, points: withEarlier, now, tz: TZ }).start).toBe(87)
    // Correcting or deleting the reading that was the start moves it too.
    expect(logic.goalStart(null, set, [{ date: day('2026-12-14'), value: 86.5 }, ...later])).toBe(86.5)
    expect(logic.goalStart(null, set, later)).toBe(86)
  })

  it('a reading imported later, timed before the goal, never flips its direction', () => {
    // Weight 80 by 2027-04-01 set with nothing on record; 84.2 logged; then
    // Apple Health brings 70 from earlier that day and 83.9 from later.
    const set = day('2026-12-28', 9)
    const points = [
      { date: day('2026-12-28', 7), value: 70 },
      { date: day('2026-12-28', 10), value: 84.2 },
      { date: day('2026-12-28', 11), value: 83.9 },
    ]
    const p = logic.goalProgress({ startValue: null, targetValue: 80, targetDate: '2027-04-01', startedAt: set, points, now, tz: TZ })
    expect(p.start).toBe(84.2)
    expect(p.current).toBe(83.9)
    expect(p.reached).toBe(false)
    expect(p.percent).toBe(7)
    expect(p.pace).not.toBe('reached')
  })

  it('says which way the pace needs to go', () => {
    const p = logic.goalProgress({
      startValue: 84, targetValue: 80, targetDate: '2027-04-01', startedAt: day('2026-12-20'),
      points: [{ date: day('2026-12-27'), value: 84 }], now, tz: TZ,
    })
    expect(logic.neededText(p.neededPerWeek!, 'weight_kg')).toMatch(/^needs to drop 0\.\d+ kg a week$/)
    expect(logic.neededText(2.5, 'exercise_1rm')).toBe('needs to rise 2.5 kg a week')
    expect(logic.neededText(-0.4, 'body_fat_pct')).toBe('needs to drop 0.4 points a week')
  })

  it('reaching the target: an increase goal like a bench 1RM', () => {
    const points = [
      { date: day('2026-12-01'), value: 92.5 },
      { date: day('2026-12-28'), value: 101.3 },
    ]
    const p = logic.goalProgress({ startValue: 92.5, targetValue: 100, targetDate: '2027-06-30', startedAt: day('2026-12-01'), points, now, tz: TZ })
    expect(p.reached).toBe(true)
    expect(p.percent).toBe(100)
    expect(p.pace).toBe('reached')
  })

  it('rounds values to one decimal place', () => {
    const p = logic.goalProgress({
      startValue: 92.5, targetValue: 100, targetDate: null, startedAt: day('2026-12-01'),
      points: [{ date: day('2026-12-28'), value: logic.estimatedOneRepMax(85, 5) }], now, tz: TZ,
    })
    expect(p.current).toBe(99.2)
    expect(p.percent).toBe(89)
  })
})
