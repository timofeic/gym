import { isoDate, normalizeName, parseIsoDate, round1 } from './logic'

// Pure rules for meals and nutrition targets. No network here. The iPhone Food
// screen will need the same rules: keep the two in step.

export const MEAL_LIMITS = { items: 30, kcal: 5000 } as const
/** The most protein, carbs or fat in one item, and in a daily target. Generous: it's there to catch typos. */
export const MAX_GRAMS = 1000
export const KCAL_TARGET = [1200, 6000] as const

export const SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'] as const
export type Slot = (typeof SLOTS)[number]
export const CONFIDENCES = ['low', 'medium', 'high'] as const
export type Confidence = (typeof CONFIDENCES)[number]

export const NUTRIENTS = ['kcal', 'protein_g', 'carbs_g', 'fat_g'] as const
export type Nutrient = (typeof NUTRIENTS)[number]
export type Totals = Record<Nutrient, number>
/** Null for a number that has no target. */
export type Targets = Record<Nutrient, number | null>

/** One food, in the amount the person ate. from_label: the numbers were read off a label, not estimated. */
export type MealItem = Totals & { name: string; amount: string; from_label: boolean }
/** The part of a bigger dish: 1 of 4 serves. */
export type Share = { ate: number; of: number }
export type TargetRow = Targets & { effective_from: string }

const NAMES: Record<Nutrient, string> = { kcal: 'calories', protein_g: 'protein', carbs_g: 'carbs', fat_g: 'fat' }

const perNutrient = <T>(f: (key: Nutrient) => T) => Object.fromEntries(NUTRIENTS.map(k => [k, f(k)])) as Record<Nutrient, T>

/** Adds up items (of one meal, or of a whole day). Rounded once, at the end, to one decimal. */
export function totalsOf(items: Totals[]): Totals {
  return perNutrient(k => round1(items.reduce((sum, i) => sum + i[k], 0)))
}

const isEstimate = (i: MealItem) => !i.from_label
export const hasEstimate = (items: MealItem[]) => items.some(isEstimate)

/** What's wrong with a meal, in words that say what to fix. Empty when it can be saved. */
export function mealIssues(meal: { dish: string; items: MealItem[]; confidence: Confidence | null; share: Share | null }): string[] {
  const issues: string[] = []
  if (!meal.dish.trim()) issues.push('the dish needs a name')
  if (!meal.items.length) issues.push('a meal needs at least one item')
  if (meal.items.length > MEAL_LIMITS.items) {
    issues.push(`that's ${meal.items.length} items and a meal can have ${MEAL_LIMITS.items} at most: group small ones together`)
  }
  meal.items.forEach((item, n) => {
    const name = item.name.trim() || `item ${n + 1}`
    if (!item.name.trim()) issues.push(`item ${n + 1} needs a name`)
    if (!item.amount.trim()) issues.push(`${name} needs an amount, like "200 g" or "1 slice"`)
    for (const k of NUTRIENTS) {
      if (!(item[k] >= 0)) issues.push(`${name}: ${NAMES[k]} can't be negative`)
      else if (k !== 'kcal' && item[k] > MAX_GRAMS) {
        issues.push(`${name}: ${num(item[k])} ${UNITS[k]} is too much, one item can have ${num(MAX_GRAMS)} g at most: check the number, and that it's in grams`)
      }
    }
  })
  const kcal = meal.items.reduce((sum, i) => sum + i.kcal, 0)
  if (kcal > MEAL_LIMITS.kcal) {
    issues.push(`that adds up to ${num(round1(kcal))} kcal and one meal can have ${num(MEAL_LIMITS.kcal)} kcal at most: check the amounts, and that only what the person ate is counted`)
  }
  if (!meal.confidence && hasEstimate(meal.items)) issues.push('an estimate needs a confidence: low, medium or high')
  if (meal.share && !(meal.share.ate > 0 && meal.share.ate <= meal.share.of)) {
    issues.push('the share must be more than 0 and no more than the whole dish, like 1 of 4')
  }
  return issues
}

export function targetIssues(t: Targets): string[] {
  const issues: string[] = []
  const [lo, hi] = KCAL_TARGET
  if (t.kcal !== null && !(t.kcal >= lo)) {
    issues.push(`a target under ${num(lo)} kcal a day is too low to eat well on without a doctor or dietitian watching over it, so Gym doesn't save one`)
  } else if (t.kcal !== null && t.kcal > hi) {
    issues.push(`a target over ${num(hi)} kcal a day is more than Gym saves: check the number is in kcal, not kilojoules`)
  }
  for (const k of NUTRIENTS) {
    const grams = t[k]
    if (k === 'kcal' || grams === null) continue
    if (!(grams >= 0)) issues.push(`the ${NAMES[k]} target can't be negative`)
    else if (grams > MAX_GRAMS) issues.push(`the ${NAMES[k]} target is ${num(grams)} g and Gym saves ${num(MAX_GRAMS)} g a day at most: check the number, and that it's in grams`)
  }
  return issues
}

const hasAny = (t: Targets) => NUTRIENTS.some(k => t[k] !== null)

/** The targets in force on a day: the newest set on or before it. Null when there were none. */
export function targetOn(rows: TargetRow[], date: string): TargetRow | null {
  let best: TargetRow | null = null
  for (const r of rows) if (r.effective_from <= date && (!best || r.effective_from > best.effective_from)) best = r
  return best && hasAny(best) ? best : null
}

/** Target minus eaten, for the numbers that have a target. Negative means over. */
export function leftOf(totals: Totals, targets: Targets): Targets {
  return perNutrient(k => (targets[k] === null ? null : round1(targets[k] - totals[k])))
}

/** The n calendar days ending on `end`, oldest first. Calendar maths only, so clock changes don't matter. */
export function lastDays(end: string, n: number): string[] {
  const d = parseIsoDate(end)!
  return Array.from({ length: n }, (_, i) => {
    const t = new Date(Date.UTC(d.year, d.month - 1, d.day - (n - 1 - i)))
    return isoDate({ year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() })
  })
}

export type Day = { date: string; totals: Totals | null; targets: TargetRow | null; left: Targets | null }

/** One day against its own target. Nothing logged gives null totals, never zero. */
export function daySummary(date: string, meals: { items: MealItem[] }[], rows: TargetRow[]): Day {
  const targets = targetOn(rows, date)
  const totals = meals.length ? totalsOf(meals.flatMap(m => m.items)) : null
  return { date, totals, targets, left: totals && targets ? leftOf(totals, targets) : null }
}

/**
 * Averages over the days with something logged. averageLeft compares each of
 * those days with its own target, so a target change part way through is fair
 * to both halves; days with no target don't count towards it.
 */
export function averages(days: Day[]): { daysLogged: number; average: Totals | null; averageLeft: Targets | null } {
  const logged = days.filter(d => d.totals)
  if (!logged.length) return { daysLogged: 0, average: null, averageLeft: null }
  const mean = (xs: number[]) => round1(xs.reduce((a, b) => a + b, 0) / xs.length)
  return {
    daysLogged: logged.length,
    average: perNutrient(k => mean(logged.map(d => d.totals![k]))),
    averageLeft: perNutrient(k => {
      const left = logged.map(d => d.left?.[k] ?? null).filter((x): x is number => x !== null)
      return left.length ? mean(left) : null
    }),
  }
}

type Repeatable = { date: string; slot: Slot; dish: string; items: MealItem[] }

/** What makes two meals the same one twice: day, slot, dish and numbers. */
export function repeatKey(m: Repeatable): string {
  const totals = totalsOf(m.items)
  return JSON.stringify([m.date, m.slot, normalizeName(m.dish), ...NUTRIENTS.map(k => totals[k])])
}

export const isRepeat = (a: Repeatable, b: Repeatable) => repeatKey(a) === repeatKey(b)

// --- Words ------------------------------------------------------------------

/** 1,234.5. Nothing is rounded away, so label numbers read exactly as saved. */
export const num = (x: number) => x.toLocaleString('en-AU', { maximumFractionDigits: 6 })

const UNITS: Record<Nutrient, string> = { kcal: 'kcal', protein_g: 'g protein', carbs_g: 'g carbs', fat_g: 'g fat' }

/** "525 kcal, 66 g protein, 42 g carbs, 7.7 g fat", leaving out the ones with no number. */
export function describeNumbers(t: Targets): string {
  return NUTRIENTS.filter(k => t[k] !== null).map(k => `${num(t[k]!)} ${UNITS[k]}`).join(', ')
}

const leftText = (x: number) => (x < 0 ? `${num(-x)} over` : `${num(x)} left`)

/** "1,200 of 2,200 kcal (1,000 left), 90 of 170 g protein (80 left), 42 g carbs, 8 g fat". */
export function describeAgainst(totals: Totals, targets: Targets | null): string {
  if (!targets) return describeNumbers(totals)
  const left = leftOf(totals, targets)
  return NUTRIENTS.map(k => (targets[k] === null
    ? `${num(totals[k])} ${UNITS[k]}`
    : `${num(totals[k])} of ${num(targets[k])} ${UNITS[k]} (${leftText(left[k]!)})`)).join(', ')
}

/** "150 kcal under, 20 g protein over" for an average against the targets. */
export function describeAverageLeft(left: Targets): string {
  return NUTRIENTS.filter(k => left[k] !== null)
    .map(k => (left[k] === 0 ? `${UNITS[k].replace(/^g /, '')} spot on` : `${num(Math.abs(left[k]!))} ${UNITS[k]} ${left[k]! < 0 ? 'over' : 'under'}`)).join(', ')
}

/** "estimate, high confidence", "from the label", or both for a mixed meal. */
export function describeSource(items: MealItem[], confidence: Confidence | null): string {
  if (!hasEstimate(items)) return 'from the label'
  return `estimate, ${confidence} confidence${items.every(isEstimate) ? '' : ', partly from labels'}`
}

/** "23:30" from "23:30", "9:05" or "09:05"; null if it isn't a 24-hour time. */
export function parseTime(text: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim())
  return m && +m[1] < 24 && +m[2] < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : null
}
