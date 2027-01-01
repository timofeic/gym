import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { CONFIDENCES, SLOTS } from './nutrition'
import type { GymTools, ToolResult } from './tools'

// The MCP server: tool names, descriptions, input schemas and hints. Every
// request gets a fresh server bound to one user's GymTools.

export const SERVER_INFO = { name: 'gym', title: 'Gym', version: '1.0.0' }

const INSTRUCTIONS = `Gym is a workout and meal log. Weights are kilograms.
Use it to answer questions about the person's own workouts and meals, and to log and fix them.
One gym visit is one workout. log_workout adds to the person's workout for that day if there is one, so log each exercise or set as they go; don't start a new workout unless they say it's a separate session.
Before logging, read the entry back in one short sentence. Exercise names can be loose ("bench" for "Bench Press").
To fix a mistake, get ids from workouts_on_date or recent_workouts, then use update_workout_entry, remove_workout_entry, change_workout_date, merge_workouts or delete_workout. Say what will change and get a yes before removing, deleting or merging.
Dates are in the person's timezone; tools accept YYYY-MM-DD or day names like "monday" (the most recent one before today).
Goals: set_goal for a body measurement (weight_kg, body_fat_pct, waist_cm or any other kind), an exercise's estimated 1RM (from logged sets, so no max test is needed), or workouts per week. Turn "by June" into a date yourself. Read the goal back and get a yes before saving. "How am I tracking?" is goal_progress.
Body measurements: log_measurement for readings the person tells you ("I weighed 84.2 this morning"). Readings from Apple Health (smart scales) arrive through the iPhone app; don't log those again. To fix a wrong reading, get its id from measurements, then update_measurement or delete_measurement (get a yes before deleting).
Meals: work out each item's amount, kcal, protein, carbs and fat yourself, from the photo or the words, then use log_meal. What the person says beats the photo. Numbers read off a label go in exactly, with from_label; don't call those estimates. Call everything else an estimate and say how sure you are. For a share of a bigger dish, the items hold only what they ate, and share says which part (1 of 4).
Before saving a meal, read back the dish, day, items with amounts, and the calories, protein, carbs and fat, and get a yes. "Yes, but half the rice" is a yes: correct it and save. Ask a question first only when the answer would change the numbers a lot (what the food is, how much they ate), and one question at a time.
"Same breakfast as yesterday": find it with meals_on_date, read it back, then log the same numbers for today. To fix or delete a meal, get its id from meals_on_date, name the meal, say what will change and get a yes; if more than one fits, ask which one. Say a meal is saved, changed or deleted only when the tool says so; if it failed, tell them.
"How am I going today?" or "this week?" is nutrition_summary. A day with nothing logged is unknown, not zero.
Nutrition targets: for "targets for my goal", use list_goals and measurements, explain the numbers in a sentence or two, and get a yes before set_nutrition_targets. Targets are a guide, not medical advice: say so. If the person mentions pregnancy, an eating disorder or a medical condition, suggest a doctor or dietitian sets them, and don't work out targets or a calorie deficit yourself.`

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const ADD = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
const CHANGE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }

const timezone = z.string().optional().describe('IANA timezone, eg Australia/Melbourne. Leave out to use the one saved when the person connected.')
const workoutId = z.string().min(1).describe('Workout id from workouts_on_date or recent_workouts')
const entryId = z.string().min(1).describe('Entry id (one exercise line in a workout) from workouts_on_date or recent_workouts')
const exercise = z.string().min(1).describe('Exercise name. Loose names work, eg "bench" or "squats".')

function reply(r: ToolResult) {
  return {
    content: [{ type: 'text' as const, text: r.text }],
    ...(r.data ? { structuredContent: r.data } : {}),
    ...(r.isError ? { isError: true } : {}),
  }
}

export function createGymServer(tools: GymTools): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS, capabilities: { tools: {} } })

  server.registerTool('list_exercises', {
    title: 'List exercises',
    description: "The person's exercise library: built-in exercises plus their own, with categories and default sets, reps and weight.",
    inputSchema: { category: z.string().optional().describe('Only exercises in this category, eg Chest') },
    annotations: { title: 'List exercises', ...READ },
  }, async ({ category }) => reply(await tools.listExercises(category)))

  server.registerTool('recent_workouts', {
    title: 'Recent workouts',
    description: 'The most recent workouts, newest first, with each exercise, sets, reps and weight.',
    inputSchema: {
      limit: z.number().int().min(1).max(20).optional().describe('How many workouts (default 5)'),
      timezone,
    },
    annotations: { title: 'Recent workouts', ...READ },
  }, async ({ limit, timezone }) => reply(await tools.recentWorkouts(limit ?? 5, timezone)))

  server.registerTool('workouts_on_date', {
    title: 'Workouts on a date',
    description: 'Workouts done on one day in the person\'s timezone. Use for questions like "what did I do last Monday?".',
    inputSchema: {
      date: z.string().min(1).describe('YYYY-MM-DD, "today", "yesterday", or a day name like "monday" (the most recent one before today)'),
      timezone,
    },
    annotations: { title: 'Workouts on a date', ...READ },
  }, async ({ date, timezone }) => reply(await tools.workoutsOn(date, timezone)))

  server.registerTool('exercise_history', {
    title: 'Exercise history and trend',
    description: 'Every session of one exercise, oldest first, with the trend and heaviest weight. Use for "how is my bench going?".',
    inputSchema: { exercise, timezone },
    annotations: { title: 'Exercise history and trend', ...READ },
  }, async ({ exercise, timezone }) => reply(await tools.exerciseHistory(exercise, timezone)))

  server.registerTool('weekly_sets_per_muscle', {
    title: 'Weekly sets per muscle',
    description: 'Sets per muscle group (category) this week. The week starts on Sunday. Every category with sets counts.',
    inputSchema: { timezone },
    annotations: { title: 'Weekly sets per muscle', ...READ },
  }, async ({ timezone }) => reply(await tools.weeklySets(timezone)))

  server.registerTool('suggest_next_weight', {
    title: 'Suggest next weight',
    description: 'Suggests sets, reps and weight for the next session of an exercise, using simple progressive overload (add 2.5 kg after hitting the target reps twice in a row).',
    inputSchema: { exercise },
    annotations: { title: 'Suggest next weight', ...READ },
  }, async ({ exercise }) => reply(await tools.suggestWeight(exercise)))

  server.registerTool('list_categories', {
    title: 'List categories',
    description: 'The muscle group categories exercises can belong to.',
    inputSchema: {},
    annotations: { title: 'List categories', ...READ },
  }, async () => reply(await tools.listCategories()))

  server.registerTool('log_workout', {
    title: 'Log exercises',
    description: "Logs one or more exercises. If the person already has a workout on that day, they're added to it (the newest one that day), so one gym visit stays one workout: call this after each exercise or set. Another set of the same exercise at the same reps and weight adds to that line's sets. Set new_workout only when the person says it's a separate session. Limits: sets 1 to 10, reps 1 to 100, weight 0 to 500 kg. Nothing is saved if any entry is invalid or an exercise name is unclear.",
    inputSchema: {
      entries: z.array(z.object({
        exercise,
        sets: z.number().int().describe('1 to 10'),
        reps: z.number().int().describe('1 to 100'),
        weight: z.number().describe('Kilograms, 0 to 500. 0 for bodyweight.'),
      })).min(1).max(20),
      date: z.string().optional().describe('Leave out for today. Otherwise YYYY-MM-DD, "yesterday" or a day name.'),
      workout_id: z.string().optional().describe('Add to this workout instead (id from workouts_on_date or recent_workouts). Overrides date.'),
      new_workout: z.boolean().optional().describe('true starts a separate workout even if there is one that day. Only when the person asks.'),
      timezone,
    },
    annotations: { title: 'Log exercises', ...ADD },
  }, async ({ entries, date, workout_id, new_workout, timezone }) =>
    reply(await tools.logWorkout(entries, date, timezone, { workoutId: workout_id, newWorkout: new_workout })))

  server.registerTool('update_workout_entry', {
    title: 'Change a logged exercise',
    description: 'Changes one exercise line in a workout: the exercise, sets, reps or weight. Same limits as logging.',
    inputSchema: {
      entry_id: entryId,
      exercise: z.string().optional().describe('A different exercise, if it was the wrong one'),
      sets: z.number().int().optional(),
      reps: z.number().int().optional(),
      weight: z.number().optional().describe('Kilograms'),
    },
    annotations: { title: 'Change a logged exercise', ...CHANGE },
  }, async ({ entry_id, ...rest }) => reply(await tools.updateEntry({ entryId: entry_id, ...rest })))

  server.registerTool('remove_workout_entry', {
    title: 'Remove a logged exercise',
    description: 'Removes one exercise line from a workout. If it was the only one, the workout is removed too. Confirm with the person first.',
    inputSchema: { entry_id: entryId },
    annotations: { title: 'Remove a logged exercise', ...CHANGE },
  }, async ({ entry_id }) => reply(await tools.removeEntry(entry_id)))

  server.registerTool('change_workout_date', {
    title: 'Change a workout\'s date',
    description: 'Moves a whole workout to another day.',
    inputSchema: {
      workout_id: workoutId,
      date: z.string().min(1).describe('YYYY-MM-DD, "today", "yesterday" or a day name'),
      timezone,
    },
    annotations: { title: 'Change a workout\'s date', ...CHANGE },
  }, async ({ workout_id, date, timezone }) => reply(await tools.changeWorkoutDate(workout_id, date, timezone)))

  server.registerTool('merge_workouts', {
    title: 'Merge workouts',
    description: 'Combines two or more workouts into one, kept at the earliest one\'s time. Use when one gym visit was logged as several workouts. Confirm with the person first.',
    inputSchema: {
      workout_ids: z.array(z.string().min(1)).min(2).max(20).describe('Workout ids from workouts_on_date or recent_workouts'),
      timezone,
    },
    annotations: { title: 'Merge workouts', ...CHANGE },
  }, async ({ workout_ids, timezone }) => reply(await tools.mergeWorkouts(workout_ids, timezone)))

  server.registerTool('delete_workout', {
    title: 'Delete a workout',
    description: 'Deletes a whole workout and everything in it. This cannot be undone. Read back what is in it and get a clear yes first.',
    inputSchema: { workout_id: workoutId, timezone },
    annotations: { title: 'Delete a workout', ...CHANGE },
  }, async ({ workout_id, timezone }) => reply(await tools.deleteWorkout(workout_id, timezone)))

  server.registerTool('add_exercise', {
    title: 'Add an exercise',
    description: "Adds a new exercise to the person's library. Names must be unique (ignoring case and extra spaces). Categories must already exist.",
    inputSchema: {
      name: z.string().min(1),
      categories: z.array(z.string()).optional().describe('Existing category names, eg ["Chest"]'),
      sets: z.number().int().optional().describe('Default sets, 1 to 10 (default 3)'),
      reps: z.number().int().optional().describe('Default reps, 1 to 100 (default 10)'),
      weight: z.number().optional().describe('Default weight in kg, 0 to 500 (default 0)'),
    },
    annotations: { title: 'Add an exercise', ...ADD },
  }, async args => reply(await tools.addExercise(args)))

  server.registerTool('update_exercise', {
    title: 'Update an exercise',
    description: "Changes an exercise's name, categories or default sets, reps and weight. Editing a built-in exercise saves the person's own copy; the original stays and can be restored in the app.",
    inputSchema: {
      exercise,
      newName: z.string().optional(),
      categories: z.array(z.string()).optional().describe('Replaces the categories'),
      sets: z.number().int().optional(),
      reps: z.number().int().optional(),
      weight: z.number().optional(),
    },
    annotations: { title: 'Update an exercise', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async args => reply(await tools.updateExercise(args)))

  server.registerTool('add_category', {
    title: 'Add a category',
    description: 'Adds a muscle group category. Does nothing if it already exists.',
    inputSchema: { name: z.string().min(1) },
    annotations: { title: 'Add a category', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ name }) => reply(await tools.addCategory(name)))

  // Goals and body measurements ---------------------------------------------

  const goalId = z.string().min(1).describe('Goal id from list_goals or goal_progress')

  server.registerTool('log_measurement', {
    title: 'Log a body measurement',
    description: 'Saves one body measurement the person tells you, eg "I weighed 84.2 this morning" or "body fat 18.5%". Kinds: weight_kg, body_fat_pct, waist_cm, or any other name (loose names like "weight" or "body fat" work). Body fat is a percentage (18.5, not 0.185). Leave the date out for today.',
    inputSchema: {
      kind: z.string().min(1).describe('weight_kg, body_fat_pct, waist_cm, or another name, eg resting_heart_rate'),
      value: z.number().describe('Kilograms for weight, percent for body fat, centimetres for waist'),
      date: z.string().optional().describe('Leave out for today. Otherwise YYYY-MM-DD, "yesterday" or a day name.'),
      note: z.string().max(500).optional(),
      timezone,
    },
    annotations: { title: 'Log a body measurement', ...ADD },
  }, async ({ kind, value, date, note, timezone }) => reply(await tools.logMeasurement({ kind, value, date, note }, timezone)))

  server.registerTool('measurements', {
    title: 'Body measurements',
    description: 'Body measurements, newest first: weight, body fat and anything else logged by hand or imported from Apple Health, with where each came from.',
    inputSchema: {
      kind: z.string().optional().describe('Only this kind, eg weight_kg or "body fat". Leave out for all.'),
      days: z.number().int().min(1).max(3650).optional().describe('How far back, in days (default 90)'),
      limit: z.number().int().min(1).max(500).optional().describe('Most to return (default 50)'),
      timezone,
    },
    annotations: { title: 'Body measurements', ...READ },
  }, async ({ kind, days, limit, timezone }) => reply(await tools.measurements({ kind, days, limit }, timezone)))

  const measurementId = z.string().min(1).describe('Measurement id from measurements')

  server.registerTool('update_measurement', {
    title: 'Correct a body measurement',
    description: 'Corrects one body measurement: its value (same limits as logging), date or note. Say what will change first.',
    inputSchema: {
      measurement_id: measurementId,
      value: z.number().optional(),
      date: z.string().optional().describe('YYYY-MM-DD, "yesterday" or a day name'),
      note: z.string().max(500).optional(),
      timezone,
    },
    annotations: { title: 'Correct a body measurement', ...CHANGE },
  }, async ({ measurement_id, value, date, note, timezone }) =>
    reply(await tools.updateMeasurement({ measurementId: measurement_id, value, date, note }, timezone)))

  server.registerTool('delete_measurement', {
    title: 'Delete a body measurement',
    description: 'Deletes one body measurement. One imported from Apple Health stays in the Health app but Gym won\'t import it again. Read it back and get a clear yes first.',
    inputSchema: { measurement_id: measurementId, timezone },
    annotations: { title: 'Delete a body measurement', ...CHANGE },
  }, async ({ measurement_id, timezone }) => reply(await tools.deleteMeasurement(measurement_id, timezone)))

  server.registerTool('set_goal', {
    title: 'Set a goal',
    description: 'Saves a goal. metric is a body measurement kind (weight_kg, body_fat_pct, waist_cm, ...), exercise_1rm with an exercise (progress uses the estimated 1RM from logged sets: Epley, best set per day), or workouts_per_week. The start is the latest value on record (for workouts_per_week, the workouts in the last 7 days) unless given; with nothing on record, progress starts from the first reading after the goal was set. One active goal per metric (and exercise). Read it back and get a yes first.',
    inputSchema: {
      metric: z.string().optional().describe('weight_kg, body_fat_pct, waist_cm, another measurement kind, exercise_1rm or workouts_per_week. Leave out with an exercise for a 1RM goal.'),
      exercise: z.string().optional().describe('For exercise_1rm: the exercise, loose names work, eg "bench"'),
      target: z.number().describe('Target value: kg for weight and 1RM, percent for body fat, cm for waist, count for workouts per week'),
      target_date: z.string().optional().describe('YYYY-MM-DD. Leave out for no date.'),
      start: z.number().optional().describe('Starting value, only if the person gives one. Default: the latest value on record.'),
      note: z.string().max(500).optional(),
      timezone,
    },
    annotations: { title: 'Set a goal', ...ADD },
  }, async ({ metric, exercise, target, target_date, start, note, timezone }) =>
    reply(await tools.setGoal({ metric, exercise, target, targetDate: target_date, start, note }, timezone)))

  server.registerTool('list_goals', {
    title: 'List goals',
    description: "The person's goals with their target, date, start and status (active, achieved or dropped), and ids. Use goal_progress for how they're tracking.",
    inputSchema: {
      status: z.enum(['active', 'achieved', 'dropped', 'all']).optional().describe('Default all'),
      timezone,
    },
    annotations: { title: 'List goals', ...READ },
  }, async ({ status, timezone }) => reply(await tools.listGoals(status, timezone)))

  server.registerTool('goal_progress', {
    title: 'Goal progress',
    description: 'How the person is tracking: for each active goal (or one goal), the start, current value, target, percent of the way, the trend over the last 4 weeks, whether it is on pace for its date, and a projected date. Current 1RM is estimated from the latest day of logged sets.',
    inputSchema: {
      goal_id: z.string().optional().describe('One goal (id from list_goals). Leave out for every active goal.'),
      timezone,
    },
    annotations: { title: 'Goal progress', ...READ },
  }, async ({ goal_id, timezone }) => reply(await tools.goalProgress(goal_id, timezone)))

  server.registerTool('update_goal', {
    title: 'Change a goal',
    description: 'Changes a goal: its target, target date ("none" removes it), start, note, or status (achieved, dropped, or active again). Say what will change first.',
    inputSchema: {
      goal_id: goalId,
      target: z.number().optional(),
      target_date: z.string().optional().describe('YYYY-MM-DD, or "none" for no date'),
      start: z.number().optional(),
      status: z.enum(['active', 'achieved', 'dropped']).optional(),
      note: z.string().max(500).optional(),
      timezone,
    },
    annotations: { title: 'Change a goal', ...CHANGE },
  }, async ({ goal_id, target, target_date, start, status, note, timezone }) =>
    reply(await tools.updateGoal({ goalId: goal_id, target, targetDate: target_date, start, status, note }, timezone)))

  server.registerTool('delete_goal', {
    title: 'Delete a goal',
    description: 'Deletes a goal. Measurements and workouts stay. This cannot be undone: read the goal back and get a clear yes first.',
    inputSchema: { goal_id: goalId },
    annotations: { title: 'Delete a goal', ...CHANGE },
  }, async ({ goal_id }) => reply(await tools.deleteGoal(goal_id)))

  // Meals and nutrition targets ---------------------------------------------

  const grams = z.number().describe('Grams')
  const mealFields = {
    slot: z.enum(SLOTS),
    dish: z.string().max(120).describe('Short name, eg "Lamb curry"'),
    items: z.array(z.object({
      name: z.string().max(120),
      amount: z.string().max(120).describe('What they ate, eg "200 g" or "2 slices"'),
      kcal: z.number().describe('Calories for that amount (kilojoules ÷ 4.184)'),
      protein_g: grams, carbs_g: grams, fat_g: grams,
      from_label: z.boolean().optional().describe('true when the numbers came from a label or the person, unchanged. Leave out for an estimate.'),
    })).describe('1 to 30 items, holding only what the person ate: for a share of a dish, already cut down to it. Gym adds up the totals.'),
    time: z.string().optional().describe('24-hour HH:MM, if the person says when'),
    description: z.string().max(500).nullable().optional(),
    confidence: z.enum(CONFIDENCES).nullable().optional().describe('How sure the estimate is. Needed unless every item is from a label.'),
    share: z.object({ ate: z.number(), of: z.number() }).nullable().optional()
      .describe('Their part of a bigger dish: one of four serves is {ate: 1, of: 4}, half is {ate: 1, of: 2}. A record only: Gym does not divide the items by it.'),
  }
  const mealId = z.string().min(1).describe('Meal id from meals_on_date')

  server.registerTool('log_meal', {
    title: 'Log a meal',
    description: 'Saves one meal, all of it or nothing. Read it back and get a yes first. At most 5,000 kcal. An exact repeat of a meal already saved that day is not saved unless second_one is true.',
    inputSchema: {
      ...mealFields,
      date: z.string().optional().describe('Leave out for today. Otherwise YYYY-MM-DD, "yesterday" (also for last night) or a day name. Not in the future.'),
      second_one: z.boolean().optional().describe('true only when the person says they really had the same meal twice'),
      timezone,
    },
    annotations: { title: 'Log a meal', ...ADD },
  }, async ({ second_one, timezone, ...meal }) => reply(await tools.logMeal({ ...meal, secondOne: second_one }, timezone)))

  server.registerTool('meals_on_date', {
    title: 'Meals on a date',
    description: 'Meals eaten on one day, with every item, number, share and id. Use for "what did I have for lunch?", to log the same meal again, and before changing or deleting one.',
    inputSchema: {
      date: z.string().optional().describe('Leave out for today. Otherwise YYYY-MM-DD, "yesterday" or a day name.'),
      timezone,
    },
    annotations: { title: 'Meals on a date', ...READ },
  }, async ({ date, timezone }) => reply(await tools.mealsOn(date, timezone)))

  server.registerTool('update_meal', {
    title: 'Change a meal',
    description: 'Changes a logged meal; anything left out stays as it is. To change, add or remove an item, send the full list of items, with the others exactly as meals_on_date gave them. Say what will change and get a yes first.',
    inputSchema: {
      meal_id: mealId,
      ...mealFields,
      slot: mealFields.slot.optional(),
      dish: mealFields.dish.optional(),
      items: mealFields.items.optional(),
      date: z.string().optional().describe('YYYY-MM-DD, "today", "yesterday" or a day name'),
      timezone,
    },
    annotations: { title: 'Change a meal', ...CHANGE },
  }, async ({ meal_id, timezone, ...rest }) => reply(await tools.updateMeal({ mealId: meal_id, ...rest }, timezone)))

  server.registerTool('delete_meal', {
    title: 'Delete a meal',
    description: 'Deletes one meal. This cannot be undone: name the meal and get a clear yes first.',
    inputSchema: { meal_id: mealId, timezone },
    annotations: { title: 'Delete a meal', ...CHANGE },
  }, async ({ meal_id, timezone }) => reply(await tools.deleteMeal(meal_id, timezone)))

  server.registerTool('nutrition_summary', {
    title: 'Nutrition summary',
    description: "Calories, protein, carbs and fat against the targets: one day (meals, totals, what's left or over), or 7 days (each day against its own targets, the average over the days logged, and how many have nothing logged).",
    inputSchema: {
      period: z.enum(['day', 'week']).optional().describe('day (default), or week for the 7 days ending on the date'),
      date: z.string().optional().describe('Leave out for today. Otherwise YYYY-MM-DD, "yesterday" or a day name.'),
      timezone,
    },
    annotations: { title: 'Nutrition summary', ...READ },
  }, async ({ period, date, timezone }) => reply(await tools.nutritionSummary(period, date, timezone)))

  const targetGrams = z.number().nullable().optional().describe('Grams a day')
  server.registerTool('set_nutrition_targets', {
    title: 'Set nutrition targets',
    description: 'Sets daily targets from today on; earlier days keep the ones they had. Any can be left out: it stays as it was, and null takes it off. Calories must be 1,200 to 6,000. Read them back and get a yes first.',
    inputSchema: {
      kcal: z.number().nullable().optional().describe('Calories a day, 1200 to 6000'),
      protein_g: targetGrams, carbs_g: targetGrams, fat_g: targetGrams,
      timezone,
    },
    annotations: { title: 'Set nutrition targets', ...CHANGE },
  }, async ({ timezone, ...targets }) => reply(await tools.setTargets(targets, timezone)))

  return server
}
