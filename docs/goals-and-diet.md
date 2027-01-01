# Goals, progress and diet

The person logs through Claude (the Gym connector). Claude does the thinking:
reading food photos, estimating portions, reading their Google Calendar,
planning. Gym stores the data, answers tool calls, and shows it in the iPhone
app. The iPhone app is where the data is reviewed; the web app gets the MCP
tools only.

## Decisions (28 Dec 2026)

- Screens: iPhone app.
- Body data: Apple Health (the person's smart scale writes to it) plus logging
  by hand through Claude.
- Food photos: not stored. Claude logs its estimate (dish, items, calories,
  protein, carbs, fat, confidence).
- Family: members under the person's account with a rough portion size; only
  the person tracks macros.
- Recipes come from what's eaten. Dishes that recur get suggested as recipes;
  the old Trello recipe board can be imported once, no sync.

## Phase 1: goals, measurements, progress

Built: migration `20261228_goals_measurements.sql`, the connector tools
([connector.md](connector.md)), and the iPhone Goals tab ([../ios/README.md](../ios/README.md)).

- `body_measurements`: user, kind (weight_kg, body_fat_pct, waist_cm, or any
  other name), value, measured_at, source (`manual`, `apple_health`), and the
  source's own sample id so imports don't duplicate.
- `goals`: user, metric (body measurement kind, `exercise_1rm` with an
  exercise id, or `workouts_per_week`), start value, target value, target
  date, status (active, achieved, dropped), note.
- Estimated 1RM from logged sets: Epley, `weight × (1 + reps / 30)`, best set
  per day.
- Progress: start, current, target, percent, trend over the last 4 weeks,
  on pace or projected date.
- MCP tools: `set_goal`, `list_goals`, `update_goal`, `delete_goal`,
  `log_measurement`, `measurements`, `goal_progress`.
- iPhone: Goals screen; Apple Health read of body mass and body fat
  percentage.

## Phase 2: meal logging and macros

The Claude part is built: migration `20270102_meals_nutrition.sql` and the
connector tools ([connector.md](connector.md)). The iPhone Food screen is not
built yet. Requirements:
[meal-logging-requirements.md](meal-logging-requirements.md). Acceptance:
journeys I1 to I17 in [acceptance-journeys.md](acceptance-journeys.md).

- `meals`: the day and time on the person's own clock, slot (breakfast, lunch,
  dinner, snack), dish name, description, items (name, amount, kcal, protein,
  carbs, fat, from a label or not), confidence, and the share of a bigger dish
  (1 of 4). The items are a list inside the meal's row, so a meal and its items
  are always saved together or not at all. Totals aren't stored: they're added
  up from the items each time. The plan slot a meal came from waits for Phase 3.
- `nutrition_targets`: daily calories, protein, carbs and fat with the day they
  start, set by Claude from the person's goals. A change applies from that day
  on; earlier days keep the targets they had.
- Tools: `log_meal`, `update_meal`, `delete_meal`, `meals_on_date`,
  `nutrition_summary` (day or last 7 days vs targets), `set_nutrition_targets`.
- iPhone (to build): Food screen with today's totals vs targets and the week.
  Same rules as `gym-app/lib/mcp/nutrition.ts`.

## Phase 3: household, recipes, weekly plan

- `household_members`: name, portion factor.
- `recipes`: name, servings, ingredients, macros per serve, tags; created by
  hand, imported from Trello, or promoted from recurring dishes
  (`recurring_dishes` tool suggests them).
- `meal_plans` for a week, made of:
  - cook sessions: a recipe, when, portions made (e.g. Sunday prep, 10
    portions);
  - slots: a day and meal, who's eating, and where the food comes from (a
    cook session's portion, eating out, someone else cooking, skip).
- Portions ledger: planned portions minus eaten (meals logged against them)
  minus thrown out, so leftovers are always visible.
- Weekly review: eaten vs planned, wasted, off-plan dishes that recur. The
  next week's plan starts from it.
- Claude reads Google Calendar itself to see busy nights, eating out and who's
  home; no calendar integration in Gym.
