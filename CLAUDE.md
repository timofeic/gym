# CLAUDE.md

Gym is a personal workout, goals and diet tracker. Most use is through Claude
with the Gym connector; the iPhone app is for reviewing the data.

| Part | Folder | Goes live by |
| - | - | - |
| Web app, sign-in service, Claude connector (Next.js) | `gym-app/` | Merging to `main` (Vercel deploys it) |
| Database (Supabase) | `gym-app/supabase/migrations/` | Running the migration on production, before the merge |
| iPhone app (SwiftUI) | `ios/` | `ios/scripts/release-ios.sh` on the owner's Mac |
| Voice coach (Python, LiveKit) | `agent/` | `lk agent deploy`, see `agent/README.md` |

There is no dev environment. **Merging to `main` is a production release.**
This file's release rules replace any general "merge to dev, then promote" or
"flag high risk" rules for this repo.

## Who does the work

- **Orchestrator**: the chat the owner is talking to. It agrees the journeys,
  briefs the agents, checks their results, merges, releases and reports. It
  doesn't write feature code. Lookups, one-line fixes and docs are fine.
- **Builder**: a subagent that writes the tests and the code, in its own
  worktree. It works on the local database only, and doesn't merge or release.
- **Blind evaluator**: a different, fresh subagent. It gets the requirements,
  the journeys and the branch to run. Never give it the builder's report, the
  orchestrator's opinion or a list of suspected problems. It doesn't fix
  anything.

Use a stronger model for the evaluator and for hard builds (migrations,
sign-in, unclear bugs). Run at most two agents at once, and only one doing a
heavy job (`xcodebuild`, a simulator or `next build`).

## Every change, in this order

1. **Journeys and requirements first.** Add or update the user journeys in
   `docs/acceptance-journeys.md`. For a new feature, also write its functional
   and non-functional requirements (as in `docs/meal-logging-requirements.md`)
   and name the journey or test that proves each one. For non-functional ones,
   cover speed, security, privacy, reliability, accuracy, accessibility and
   compatibility where they apply, with a number that can be checked. Show the
   owner new journeys before building. A bug fix needs the journey it broke.
2. **Worktree and branch.** Branch `claude/<topic>` from the latest
   `origin/main`.
3. **Failing tests.** Write tests from the journeys and requirements, run them,
   see them fail for the right reason, and commit them on their own.
4. **Code.** The smallest change that makes them pass.
5. **Full test suite**, on the finished branch (see Tests).
6. **Dev evidence** from the blind evaluator (see below).
7. **Gaps go back to a builder**, then a fresh evaluation. Repeat until it
   passes. After two failed rounds on the same gap, use a stronger model.
8. **Pull request**, with the evaluator's evidence in it, then release.

## Dev evidence

Nothing merges to `main` until this passes. It comes from the blind evaluator,
never from a builder, and runs locally on the exact commit to be merged. If
the code changes afterwards, check the affected journeys again.

- Every journey in scope: what was typed or tapped, what came back, and pass
  or fail. Connector journeys use a real Claude session talking to the local
  connector, in a person's own words. iPhone journeys use the simulator.
- Every requirement in scope, functional and non-functional, with the
  measured number.
- The full test suite output, and the older journeys the change could break.
- Screenshots for anything on a screen.
- Anything not tested, and why. "Not tested" is not a pass.

Show the evidence to the owner in the chat, not as file paths.

## Release

Once the dev evidence passes, do all of this without asking:

1. **Database.** If there's a migration, run it on production first, then check
   the tables, the row level security and that existing row counts haven't
   changed. Migrations must only add things and be safe to run twice, so the
   live code keeps working between this step and the merge.
2. **Merge** the pull request to `main`. Wait for Vercel's Production
   deployment of that commit to succeed.
3. **Check production** with read-only calls: the site loads, and the connector
   lists the new tools. Don't create test data in a real account.
4. **iPhone.** If anything under `ios/` changed, run
   `ios/scripts/release-ios.sh --wait` on the Mac from a clean worktree of the
   merged `main`. It rebuilds the Xcode project, archives, and uploads to App
   Store Connect, where TestFlight picks it up. Then get its build number
   commit into `main`.
5. **Voice coach.** If `agent/` changed, deploy it too.
6. **Report**: what's live, the TestFlight build number, and what isn't.

If production breaks, roll back to the last good Vercel deployment first, then
find the cause.

**Stop and ask the owner** before:

- a migration that deletes, renames or rewrites existing data
- submitting a version for App Store review, or releasing it to the public
- publishing App Privacy answers, or changing anything in Apple's developer
  portal (the API key can't do these, so they need the owner's sign-in)
- anything that costs money, or changes who can sign in

If a sign-in or a permission blocks a step, say which step is waiting. Don't
work around it.

## Tests

Start the local database, then run everything:

```bash
scripts/test.sh
```

- That covers the web app and connector (vitest), the voice coach (pytest) and
  the shared Swift code. Also run `npx tsc --noEmit` and `npx next build` in
  `gym-app/`.
- iPhone UI tests are separate and slower. Run them when `ios/` changes:
  commands in `ios/README.md`.
- Each worktree needs its own database ports, or it will use another one's
  data. Set `LOCALDB_PG_PORT`, `LOCALDB_REST_PORT` and `LOCALDB_API_PORT`.
- Run `npm ci` in each worktree. Don't link `node_modules`.
- Test behaviour through the connector or the app, not implementation details.
  A test must fail when the behaviour breaks.

## Rules that are easy to break

- **This repo is public.** Never commit keys, `.env` files, a person's real
  workouts, food or body data, or screenshots that show them.
- Never run tests against production.
- Every table holding personal data limits rows to their owner in the database,
  and deleting an account deletes its rows.
- Progress and totals are worked out twice: `gym-app/lib/mcp/logic.ts` and
  `ios/Packages/GymCore`. Change both, with the same test cases, so Claude and
  the app show the same numbers. Workout rules also live in
  `agent/gym_agent/logic.py`.
- Connector tools need a title and the right read or write hint, and
  `docs/connector.md` must list them.
- When the app collects something new, update the privacy page and
  `PrivacyInfo.xcprivacy`.

## Writing and tidying up

- Plain English and short sentences, in the app, the docs and the chat.
- Smallest change that works. No extra features, and no hidden errors.
- Only claim what was run and seen.
- After a merge, remove the worktree (`git worktree remove <path>`) and stop any
  database, server or simulator you started.
