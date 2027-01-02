import { describe, it, expect } from 'vitest'
import * as food from './nutrition'

// Pure food rules. The iPhone Food screen must give the same numbers for the
// same cases (requirement N3), so keep these easy to copy across.

const item = (over: Partial<food.MealItem> = {}): food.MealItem =>
  ({ name: 'Rice', amount: '150 g', kcal: 195, protein_g: 4, carbs_g: 42, fat_g: 0.5, from_label: false, ...over })
const target = (from: string, kcal: number | null, protein: number | null = null): food.TargetRow =>
  ({ effective_from: from, kcal, protein_g: protein, carbs_g: null, fat_g: null })

describe('totals', () => {
  it('adds up the items, without floating point crumbs', () => {
    expect(food.totalsOf([item({ fat_g: 0.1 }), item({ kcal: 330.5, protein_g: 62, carbs_g: 0, fat_g: 0.2 })]))
      .toEqual({ kcal: 525.5, protein_g: 66, carbs_g: 42, fat_g: 0.3 })
  })

  it('rounds once, at the end: many small items do not drift', () => {
    const crumbs = Array.from({ length: 30 }, () => item({ kcal: 0.04, protein_g: 0.04, carbs_g: 0.04, fat_g: 0.04 }))
    expect(food.totalsOf(crumbs)).toEqual({ kcal: 1.2, protein_g: 1.2, carbs_g: 1.2, fat_g: 1.2 })
  })
})

describe('meal limits', () => {
  const ok = { dish: 'Rice', items: [item()], confidence: 'medium' as const, share: null }
  it('accepts 30 items and exactly 5,000 kcal', () => {
    expect(food.mealIssues(ok)).toEqual([])
    expect(food.mealIssues({ ...ok, items: Array.from({ length: 30 }, () => item({ kcal: 10 })) })).toEqual([])
    expect(food.mealIssues({ ...ok, items: [item({ kcal: 5000 })] })).toEqual([])
    expect(food.mealIssues({ ...ok, items: [item({ kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 })] })).toEqual([])
  })

  it('says what to fix', () => {
    expect(food.mealIssues({ ...ok, items: [] })[0]).toMatch(/at least one item/)
    expect(food.mealIssues({ ...ok, items: Array.from({ length: 31 }, () => item({ kcal: 1 })) })[0]).toMatch(/31 items.*30/)
    expect(food.mealIssues({ ...ok, items: [item({ kcal: 2500 }), item({ kcal: 2500.5 })] })[0]).toMatch(/5,000 kcal/)
    for (const key of ['kcal', 'protein_g', 'carbs_g', 'fat_g'] as const) {
      expect(food.mealIssues({ ...ok, items: [item(), item({ name: 'Peas', [key]: -1 })] })[0], key).toMatch(/Peas.*can't be negative/)
    }
    expect(food.mealIssues({ ...ok, dish: '  ' })[0]).toMatch(/dish/)
    expect(food.mealIssues({ ...ok, items: [item({ name: ' ' })] })[0]).toMatch(/name/)
    expect(food.mealIssues({ ...ok, items: [item({ amount: ' ' })] })[0]).toMatch(/amount/)
  })

  it('1,000 g of protein, carbs or fat at most in one item', () => {
    for (const key of ['protein_g', 'carbs_g', 'fat_g'] as const) {
      expect(food.mealIssues({ ...ok, items: [item({ [key]: 1000 })] }), key).toEqual([])
      expect(food.mealIssues({ ...ok, items: [item(), item({ name: 'Peas', [key]: 1000.1 })] })[0], key).toMatch(/Peas.*1,000\.1 g.*1,000 g/)
    }
  })

  it('an estimate needs a confidence; a meal all from labels does not', () => {
    expect(food.mealIssues({ ...ok, confidence: null })[0]).toMatch(/confidence/)
    expect(food.mealIssues({ ...ok, confidence: null, items: [item({ from_label: true })] })).toEqual([])
    expect(food.mealIssues({ ...ok, confidence: null, items: [item({ from_label: true }), item()] })[0]).toMatch(/confidence/)
  })

  it('a share is part of a bigger dish', () => {
    expect(food.mealIssues({ ...ok, share: { ate: 1, of: 4 } })).toEqual([])
    expect(food.mealIssues({ ...ok, share: { ate: 1.5, of: 4 } })).toEqual([])
    for (const share of [{ ate: 5, of: 4 }, { ate: 0, of: 4 }, { ate: -1, of: 4 }]) {
      expect(food.mealIssues({ ...ok, share })[0]).toMatch(/share/)
    }
  })
})

describe('target limits', () => {
  it('1,200 to 6,000 kcal, both ends allowed; no negative macros', () => {
    const none = { kcal: null, protein_g: null, carbs_g: null, fat_g: null }
    expect(food.targetIssues({ ...none, kcal: 1200 })).toEqual([])
    expect(food.targetIssues({ ...none, kcal: 6000 })).toEqual([])
    expect(food.targetIssues({ ...none, protein_g: 170 })).toEqual([])
    expect(food.targetIssues({ ...none, kcal: 1199 })[0]).toMatch(/1,200/)
    expect(food.targetIssues({ ...none, kcal: 6001 })[0]).toMatch(/6,000/)
    expect(food.targetIssues({ ...none, protein_g: -1 })[0]).toMatch(/protein/)
  })
})

describe('target grams', () => {
  it('1,000 g a day at most, for each of protein, carbs and fat', () => {
    const none = { kcal: null, protein_g: null, carbs_g: null, fat_g: null }
    for (const key of ['protein_g', 'carbs_g', 'fat_g'] as const) {
      expect(food.targetIssues({ ...none, [key]: 1000 }), key).toEqual([])
      expect(food.targetIssues({ ...none, [key]: 1001 })[0], key).toMatch(/1,001 g.*1,000 g/)
    }
  })
})

describe('the target for a day', () => {
  const rows = [target('2026-12-20', 2500), target('2026-12-30', 2200)]
  it('is the newest one on or before it', () => {
    expect(food.targetOn(rows, '2026-12-19')).toBeNull()
    expect(food.targetOn(rows, '2026-12-20')?.kcal).toBe(2500)
    expect(food.targetOn(rows, '2026-12-29')?.kcal).toBe(2500)
    expect(food.targetOn([...rows].reverse(), '2026-12-30')?.kcal).toBe(2200)
    expect(food.targetOn(rows, '2027-01-02')?.kcal).toBe(2200)
  })
  it('is none when every number was taken off', () => {
    expect(food.targetOn([...rows, target('2027-01-01', null)], '2027-01-02')).toBeNull()
  })
})

describe('days', () => {
  it('the last 7 days end on the day given, across a year end', () => {
    expect(food.lastDays('2027-01-02', 7)).toEqual(['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'])
  })
  it('neither clock change loses or repeats a day', () => {
    expect(food.lastDays('2026-10-07', 7)).toEqual(['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07'])
    expect(food.lastDays('2027-04-06', 4)).toEqual(['2027-04-03', '2027-04-04', '2027-04-05', '2027-04-06'])
  })
})

describe('repeats', () => {
  const meal = { date: '2027-01-02', slot: 'snack' as const, dish: 'Protein  Bar', items: [item()] }
  it('same day, slot, dish (ignoring case and spaces) and numbers', () => {
    expect(food.isRepeat(meal, { ...meal, dish: 'protein bar' })).toBe(true)
    expect(food.isRepeat(meal, { ...meal, date: '2027-01-01' })).toBe(false)
    expect(food.isRepeat(meal, { ...meal, slot: 'lunch' })).toBe(false)
    expect(food.isRepeat(meal, { ...meal, dish: 'Muesli bar' })).toBe(false)
    for (const key of ['kcal', 'protein_g', 'carbs_g', 'fat_g'] as const) {
      expect(food.isRepeat(meal, { ...meal, items: [item({ [key]: 43 })] }), key).toBe(false)
    }
  })
})
