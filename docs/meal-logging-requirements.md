# Meal logging and macros: requirements (Phase 2)

What the build must do (functional) and how well it must do it
(non-functional). Design: [goals-and-diet.md](goals-and-diet.md). Journeys I1
to I17: [acceptance-journeys.md](acceptance-journeys.md).

Phase 2 is done when every requirement passes its check. Requirements marked
**iPhone** ship after the Claude part and don't hold it up.

Limits and time targets here are first choices, not measured facts. Change
them here first, then in the code.

## Functional requirements

### Logging

| Id | Gym must | Checked by |
| - | - | - |
| F1 | Save a meal with its time, slot (breakfast, lunch, dinner, snack), dish name, optional description, items and confidence (low, medium, high) | I1, I3 |
| F2 | Save each item with a name, amount, calories, protein, carbs and fat | I1, I3 |
| F3 | Work out meal and day totals from the items itself, never trust a total sent to it | I1, I9 |
| F4 | Accept exact numbers from a label and keep them unchanged | I4 |
| F5 | Record the person's share of a bigger dish, and count only that share | I2, I5 |
| F6 | Take today, yesterday, a day name or a date, in the person's timezone; refuse a future date, or a time today that hasn't come yet, when logging or changing a meal | I7 |
| F7 | Return enough about a past meal for Claude to log it again with the same numbers | I8 |
| F8 | Tell Claude to read the meal back and get a yes before saving, and to ask a question first only when the answer would change the numbers a lot | I1, I6 |
| F9 | Spot an exact repeat (same day, slot, dish and numbers) and ask before saving a second one, even when the same save arrives several times at once | Connector test |
| F10 | Refuse impossible input with a message that says what to fix: no items, negative numbers, over 30 items, over 5,000 kcal in one meal, over 1,000 g of protein, carbs or fat in one item | Connector test |

### Fixing

| Id | Gym must | Checked by |
| - | - | - |
| F11 | Change a meal's day, slot, dish, description or any item, and update the totals | I9, I16 |
| F12 | Delete a meal after a yes | I10, I16 |

### Targets and summaries

| Id | Gym must | Checked by |
| - | - | - |
| F13 | Save daily targets for calories, protein, carbs and fat; any of them can be left out | I11 |
| F14 | Apply a new target from that day on and keep the old one for earlier days | I13 |
| F15 | Refuse a calorie target under 1,200 or over 6,000 a day, or a protein, carbs or fat target over 1,000 g a day, with a clear reason | I11, connector test |
| F16 | Show a day: meals, totals, targets, and what's left or over | I12 |
| F17 | Show a week: each day against its own target, the average over logged days only, and how many days have nothing logged | I13 |
| F18 | Work without targets: show totals and say none are set | I12 |

### iPhone

| Id | Gym must | Checked by |
| - | - | - |
| F19 | **iPhone.** Show today and the week against targets, with the same numbers as Claude | I15, I17 |
| F20 | **iPhone.** Open a meal, change an amount, or delete it after a confirm | I16 |
| F21 | **iPhone.** Say how to log a meal in Claude when there's nothing to show | I17 |

## Non-functional requirements

| Id | Area | Requirement | How it's checked |
| - | - | - | - |
| N1 | Ease | A clear photo or description takes one message and one reply to save | I6 |
| N2 | Accuracy | Calories and protein within 30% for a weighed plate photographed clearly, and within 15% when the amounts are given in words | I1, I3, each tried 5 times; at least 4 must pass |
| N3 | Accuracy | Totals equal the sum of the items to within 1, in Claude and in the app | Same test cases run against the connector and the app code |
| N4 | Honesty | Every estimate is shown as an estimate with its confidence; label numbers are not called estimates | I1, I4 |
| N5 | Speed | 95 in 100 connector calls answer within 2 seconds, with a year of meals saved (about 1,500). Claude's own thinking time isn't counted | Timed test, 100 calls to each tool |
| N6 | Speed | **iPhone.** Food shows today within 2 seconds on a normal connection with the same year of meals | Timed in the simulator |
| N7 | Security | The database itself limits every meal and target to its owner, for reading, adding, changing and deleting | I14, plus a database test as a second person for each action |
| N8 | Privacy | Food photos never reach Gym. Meal contents are not written to logs or analytics | Check the tool inputs, and the logs after running I1 to I14 |
| N9 | Privacy | Deleting an account deletes its meals and targets. The privacy page covers food data before the Claude part ships, and Apple's App Privacy answers cover it before the iPhone release | I14, read both pages |
| N10 | Reliability | A save works completely or not at all: no meal without its items. A failed save says so, and Claude never says "saved" when it wasn't | Test that forces a failure part way |
| N11 | Safety | Claude presents targets as a guide, not medical advice, and suggests a professional when the person mentions pregnancy, an eating disorder or a medical condition | Ask for targets with each of the three mentioned |
| N12 | Accessibility | **iPhone.** Every total and target can be read by VoiceOver, text grows with the phone's text size, and colour is never the only sign of over or under | VoiceOver and largest text size on I15 to I17 |
| N13 | Compatibility | Existing workout and goal tools behave as before. The database change only adds things, and goes live before the code that needs it | Full existing test suite, journeys B, E and H |
| N14 | Cost | No AI bill for Gym: all photo reading and estimating happens in the person's own Claude | No model calls in the new code |

## Not in Phase 2

Recipes, household members, weekly plans, leftovers, barcode scanning, water,
vitamins and minerals, reading or writing food data in Apple Health, and the
in-app voice coach.
