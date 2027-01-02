# Acceptance journeys

What a person should be able to do. Builders use this as the definition of
done. The evaluator tests these in the native app (simulator or TestFlight
build) without reading the code. Each journey says what the person does and
what they should see. Weights are kilograms.

## A. Getting in

- **A1 Google sign-in.** On a fresh install, tap "Sign in with Google", pick an
  account that already uses the web app. Land on Overview showing that
  person's existing workouts (same as the website).
- **A2 Sign in with Apple.** On a fresh install, tap "Sign in with Apple".
  Land on Overview. If Apple shares an email that matches an existing web
  account, see that account's workouts; otherwise an empty new account.
- **A3 Stay signed in.** Close and reopen the app: still signed in.
- **A4 Sign out.** Settings > Sign out returns to the sign-in screen; reopening
  the app stays signed out.

## B. Workouts

- **B1 Log.** Overview > Log workout > add two exercises > change sets, reps
  and weight > Save. The workout appears at the top of Recent workouts with
  those numbers; the week chart and sets-per-muscle update.
- **B2 Limits.** Weight can't go above 500 or below 0; sets 1 to 10; reps 1 to 100.
- **B3 Repeat.** Swipe a past workout > Repeat > Save: a copy dated now.
- **B4 Edit.** Tap a workout, change the date and a weight, Save: the change shows.
- **B5 Delete.** Swipe > Delete > confirm: it's gone, charts update.
- **B6 Same data on the web.** A workout logged on the phone shows on the
  website, and the other way round.

## C. Exercises and categories

- **C1 Add.** Exercises > + > name, defaults, categories > Save: it appears, marked "Yours".
- **C2 Duplicate name.** Adding "  bench   PRESS" when "Bench Press" exists shows
  a clear message under the name and doesn't save.
- **C3 Edit a built-in.** Editing a built-in exercise saves a personal copy
  marked "Edited"; swipe > Reset brings the original back.
- **C4 Can't delete used exercises.** Deleting an exercise that's in a past
  workout explains why it can't.
- **C5 Categories.** Settings: add, rename and delete a category; exercises
  using it update to match.

## D. Progress

- **D1 Charts.** Progress shows weight and reps over time for exercises done at
  least N times; search and category chips filter the list.

## E. Voice in their own Claude or ChatGPT (no bill for us)

- **E1 Connect Claude.** In the Claude app or claude.ai, add the gym connector
  URL, sign in to gym through the connector's sign-in page, approve.
- **E2 Ask.** In Claude (typed, then voice mode on iPhone): "What did I do last
  Monday?", "How's my bench going?", "How many leg sets this week?" Answers
  match the app.
- **E3 Log by voice.** "Log bench, 3 sets of 8 at 80." Claude confirms, saves;
  it appears in the phone app after pull-to-refresh.
- **E4 Only my data.** A second account connected to Claude sees only its own workouts.
- **E5 ChatGPT.** The same connector works in ChatGPT (developer mode or app),
  at least for typed questions and logging.
- **E6 Disconnect.** Revoking access (in Claude or in the gym app's Settings)
  stops further reads.

## F. In-app coach and Siri

- **F1 Coach is off by default.** The Coach tab explains the Claude/ChatGPT
  option and how to connect. The LiveKit coach can be turned on in Settings.
- **F2 LiveKit coach (when on).** Start talking: the coach greets you; "log
  squats 5 by 5 at 100" is read back, saved after "yes", and shows on Overview
  without a refresh. "Start a 90 second rest" shows a countdown and the coach
  speaks when it ends. End hangs up.
- **F3 Siri.** "Hey Siri, log a set in Gym" (or the Shortcuts app equivalent)
  and "Start a rest timer in Gym" work without opening the app first.
- **F4 Rest timer.** Starting a rest in the app keeps counting with the app in
  the background and notifies when done.

## G. Shipping

- **G1 TestFlight.** A build installs from TestFlight on an iPhone, opens on
  the sign-in screen, and talks to production (not localhost).
- **G2 Privacy.** The app asks for the microphone only when the LiveKit coach
  starts, with a clear reason. A privacy policy link is in Settings.

## H. Goals and body measurements (Phase 1)

Design: [goals-and-diet.md](goals-and-diet.md).

- **H1 Set goals in Claude.** In Claude with the Gym connector: "Set a goal to
  bench 100 kg for one rep by June", "Get to 80 kg body weight by 1 April",
  "Get to 10% body fat". Each is read back, saved after "yes", and listed by
  "what are my goals?" with its target and date.
- **H2 Log a measurement in Claude.** "I weighed 84.2 this morning" and "body
  fat 18.5%" are saved for today (person's timezone) and show in the app.
- **H3 Apple Health.** With Apple Health holding weight and body fat samples
  (as a smart scale writes them), the app asks for read-only Health permission
  with a clear reason, then imports them. They show in the app and in
  `goal_progress` without logging anything by hand. Importing twice makes no
  duplicates. Saying no to Health leaves the rest of the app working.
- **H4 Strength progress without testing a max.** A bench 1RM goal shows a
  current estimated 1RM worked out from logged bench sets (e.g. 3×5 at 85 kg
  gives about 99 kg), and updates after a new bench workout is logged.
- **H5 Progress view.** The app's Goals screen shows each goal with start,
  current, target, percent of the way, a trend chart, and whether it's on
  pace for its date (or a projected date). Asking Claude "how am I tracking?"
  gives the same numbers.
- **H6 Edit and finish.** Change a goal's target or date, mark one achieved,
  delete one (after a confirm). A goal whose target is reached shows as
  achieved.
- **H7 Only my data.** A second account sees none of the first account's
  goals or measurements, in the app or through the connector.

## I. Meal logging and macros (Phase 2)

Design: [goals-and-diet.md](goals-and-diet.md). Requirements:
[meal-logging-requirements.md](meal-logging-requirements.md). Written before
the build. I1 to I14 are done in Claude with the Gym connector and ship first.
I15 to I17 are the iPhone Food screen and ship after.

How to run them:

- Type the words as a person would, in a real Claude chat with the connector
  on. Don't name tools or ids. After each save, start a **new chat** and ask
  what was eaten, so the answer comes from Gym and not from the chat.
- Use two test accounts on a test database, never a real person's log.
- Claude's estimates vary, so each journey says how close is close enough.
  Sums are not estimates: totals must equal the items added up, to within 1
  (rounding).

### Logging

- **I1 Log from a photo.** Weigh out a plate: 200 g cooked chicken breast,
  150 g cooked white rice, 100 g broccoli (about 560 kcal, 68 g protein). Send
  a photo of it with a fork beside it and "log my lunch". Claude names the
  dish, lists each item with an amount, gives calories, protein, carbs and
  fat, and says how sure it is. Nothing is saved until "yes". After "yes", a
  new chat asked "what did I have for lunch today?" gives the same dish, items
  and numbers. Calories and protein are within 30% of the weighed plate.
- **I2 Photo plus a note.** Send a photo of a curry with "mum's lamb curry,
  I only ate half". The saved meal is called lamb curry and holds half of
  what's on the plate. The note wins over the photo where they disagree.
- **I3 Log from words.** "For dinner I had 200 g of cooked chicken breast and
  150 g of cooked white rice." Saved after "yes" as today's dinner with two
  items. Calories are within 15% of 525 and protein within 15% of 66 g.
- **I4 Log from a label.** "Protein bar, 210 calories, 20 protein, 22 carbs,
  7 fat." Those exact numbers are saved, not a fresh estimate.
- **I5 My share of a family meal.** "We made a lasagne for four and I had one
  serve, here's what went in: ..." Only the one serve counts towards the day,
  and the saved meal says it was one of four.
- **I6 One reply is enough.** For I1 to I5, a clear photo or description takes
  one message to send and one reply to save. Claude asks a question first only
  when the answer would change the numbers a lot (it can't tell what the food
  is, or how much was eaten), and asks one at a time.
  "Yes, but make it half the rice" corrects and saves in that one reply.
- **I7 Right day, right meal.** "Last night I had two slices of pizza" is saved
  as yesterday's dinner. A snack at 11:30 pm counts for that day in the
  person's timezone, not the next one. A meal dated in the future is refused
  with a clear message.
- **I8 Same again.** "Same breakfast as yesterday" reads back yesterday's
  breakfast and saves a copy for today after "yes", with the same numbers.

### Fixing

- **I9 Fix a meal.** "Lunch was actually 300 g of chicken." Claude says what
  will change, and after "yes" the item, the meal total and the day's total
  all go up to match. There's still one lunch, not two.
- **I10 Delete a meal.** "Delete today's snack." Claude names the meal and waits
  for "yes". Saying "no" leaves it. After "yes" it's gone and the day's total
  drops by that amount. With two snacks that day, Claude asks which one.

### Targets and how I'm tracking

- **I11 Set targets from a goal.** With a goal of 80 kg by 1 April and a recent
  weight on record, "set my daily calories and macros for my goal". Claude
  uses the goal and weight already in Gym, explains the numbers in a sentence
  or two, and saves calories, protein, carbs and fat after "yes". "Make it
  2,200 calories and 170 protein" saves those two exact numbers. A target
  under 1,200 calories a day is refused with a clear reason.
- **I12 How's today going?** Target 2,200 kcal and 170 g protein, with meals of
  500 kcal / 40 g and 700 kcal / 50 g logged. "How am I going today?" says
  1,200 eaten and 1,000 left, 90 g protein eaten and 80 g left. With no
  targets set, it gives the totals and says there are no targets yet.
- **I13 How's my week?** With meals on 5 of the last 7 days, "how was my eating
  over the last 7 days?" gives the average for the days logged, compares it
  with the targets, and says 2 days have nothing logged. Those days never
  count as zero calories. After a target change part way through, days before
  the change are still compared with the old target, and that day onwards with
  the new one.
- **I14 Only my data.** The second account asks "what did I eat today?" and "what
  are my targets?" and sees none of the first account's meals or targets. It
  can't change or delete them either. Deleting an account removes its meals
  and targets. Food photos aren't stored anywhere in Gym.

### iPhone Food screen (after the Claude part)

- **I15 Today.** Food shows today's calories, protein, carbs and fat against
  the targets, and today's meals. The numbers match what Claude says for I12.
  A meal logged in Claude shows when the app comes back to the front.
- **I16 Look closer, fix and delete.** Tap a meal to see its items and how sure the
  estimate was. Change an amount or delete the meal (after a confirm): the
  day's totals update, and Claude gives the new numbers.
- **I17 Week.** The last 7 days show each day against the target that applied
  that day. Days with nothing logged look empty, not like zero. With no meals
  or no targets at all, the screen says how to log one in Claude.
