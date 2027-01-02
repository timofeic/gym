# Gym connector for Claude and ChatGPT

People can talk to their gym data from their own Claude or ChatGPT app, on
their own plan. Gym pays no model bill: the thinking and the voice happen in
Claude or ChatGPT. Gym only answers tool calls.

The connector is a remote MCP server at:

```txt
https://gym-overload.vercel.app/api/mcp
```

## Add it to Claude

Works on Free (one custom connector), Pro, Max, Team and Enterprise. Once added
on the web it also shows in the Claude desktop and iPhone apps, including voice
mode.

1. In Claude, go to **Customize > Connectors**, then **Add > Add custom connector**.
2. Name: `Gym`. URL: `https://gym-overload.vercel.app/api/mcp`. Click **Continue**, keep
   the options marked **Detected**, then **Add**.
3. Click **Connect**. A Gym page opens: sign in the way you do in the Gym app
   (Google, or Apple once it's switched on, see below), then press **Allow**.
4. In a chat, ask "What did I do last Monday?" or "Log bench, 3 sets of 8 at 60".
   Claude asks before running a tool that saves anything.

On Team and Enterprise, an Owner adds it under **Organisation settings >
Connectors**, then each person clicks **Connect**.

## Add it to ChatGPT

Needs Developer mode, which is on the web for Plus, Pro, Business, Enterprise
and Education. OpenAI's own pages disagree on whether Plus and Pro can use
tools that save data, so logging may only work on Business and up for now.

1. **Settings > Apps & Connectors > Advanced settings**: turn on **Developer mode**.
2. **Settings > Apps & Connectors > Create** (or **Add app**). Name `Gym`, URL
   `https://gym-overload.vercel.app/api/mcp`, authentication **OAuth**. Tick that you
   trust it, then **Create**.
3. Sign in with Google on the Gym page and press **Allow**.
4. In a new chat, pick Gym from the **+** menu (Developer mode) and ask a question.

## Disconnect

Any of these stops access straight away:

- Gym iPhone app: **Settings > Connected apps**, swipe to remove.
- Claude: **Customize > Connectors > Gym > Disconnect** (or Remove).
- ChatGPT: **Settings > Apps & Connectors > Gym > Disconnect**.

Disconnecting in Claude or ChatGPT throws away their keys. Removing it in the
Gym app also cancels the keys on our side.

## What it can do

| Tool | What it does | Hint |
| - | - | - |
| `list_exercises` | Exercise library, optionally by category | read only |
| `recent_workouts` | Latest workouts, newest first | read only |
| `workouts_on_date` | One day, in your timezone ("monday" = the last one) | read only |
| `exercise_history` | Every session of one exercise, trend, heaviest | read only |
| `weekly_sets_per_muscle` | Sets per category since Sunday, no Upper/Lower/Push/Pull | read only |
| `suggest_next_weight` | +2.5 kg after hitting target reps twice running | read only |
| `list_categories` | Categories | read only |
| `log_workout` | Log exercises into that day's workout (a new one only if there isn't one, or if asked). Sets 1 to 10, reps 1 to 100, weight 0 to 500 kg | write |
| `update_workout_entry` | Change one logged exercise: exercise, sets, reps or weight | write, destructive |
| `remove_workout_entry` | Remove one logged exercise (and the workout, if it was the last) | write, destructive |
| `change_workout_date` | Move a workout to another day | write, destructive |
| `merge_workouts` | Combine workouts into one, at the earliest one's time | write, destructive |
| `delete_workout` | Delete a whole workout | write, destructive |
| `add_exercise` | New exercise, unique name | write |
| `update_exercise` | Change one. Built-ins get a personal copy | write, destructive |
| `add_category` | New category (shared by everyone) | write |
| `log_measurement` | Body measurement the person tells Claude: `weight_kg` (20 to 400), `body_fat_pct` (2 to 75), `waist_cm` (30 to 250) or any other kind. Today unless a date is given | write |
| `measurements` | Body measurements, newest first, with their source (by hand or Apple Health) and ids | read only |
| `update_measurement` | Correct a measurement's value (same limits as logging), date or note | write, destructive |
| `delete_measurement` | Delete a measurement. An Apple Health one is hidden, not removed, so the next import doesn't bring it back (it stays in the Health app) | write, destructive |
| `set_goal` | Goal for a measurement kind, an exercise's estimated 1RM, or workouts per week, with an optional date. Starts from the latest value. One active goal per metric | write |
| `list_goals` | Goals with target, date, start (or "no start yet"), status and ids | read only |
| `goal_progress` | Start, current, target, percent, 4-week trend, on pace or projected date, and chart points | read only |
| `update_goal` | Change target, date (`none` clears it), start, note or status (active, achieved, dropped) | write, destructive |
| `delete_goal` | Delete a goal (measurements and workouts stay) | write, destructive |
| `log_meal` | One meal: slot, dish, 1 to 30 items with amount, kcal, protein, carbs and fat, confidence, and the share of a bigger dish. At most 5,000 kcal, and 1,000 g of protein, carbs or fat in one item. Not in the future. An exact repeat is refused unless `second_one` is true | write |
| `meals_on_date` | A day's meals with every item, number, share and id | read only |
| `update_meal` | Change a meal's day, time, slot, dish, description, items, confidence or share. Same limits as logging | write, destructive |
| `delete_meal` | Delete a meal | write, destructive |
| `nutrition_summary` | A day against its targets (eaten, left or over), or 7 days: each against its own targets, the average over logged days, and days with nothing logged | read only |
| `set_nutrition_targets` | Daily calories (1,200 to 6,000), protein, carbs and fat (up to 1,000 g each), from today on. Any can be left out (it stays as it was); `null` takes one off | write, destructive |

**One gym visit is one workout.** `log_workout` adds to the newest workout on
that day in the person's timezone, so Claude can log each exercise or set as
it happens. Another set of the same exercise at the same reps and weight adds
to that line's sets (up to 10). `new_workout: true` starts a separate one, and
`workout_id` adds to a chosen one. The read tools show workout and entry ids
(in the text too, since some clients only pass the text to the model), which
the editing tools take. Every editing tool checks the workout belongs to the
signed-in person; someone else's ids get "Couldn't find that workout".

**Goals and measurements** (design: [goals-and-diet.md](goals-and-diet.md)).
Estimated 1RM is Epley, `weight × (1 + reps / 30)` (a single is the weight),
best set per day in the person's timezone, counting the built-in exercise and
the person's edited copy of it. Current is the latest day's best. Progress
starts from the goal's start value, saved only when the person gives one or
when the goal is set and a value exists then (for workouts per week, the
count in the last 7 days). A goal set with nothing on record works its start
out on every read, never saved: the first reading on or after it was set,
ignoring deleted ones. So it follows corrections, deletes, backdated logs and
late Apple Health imports, and a reading dated before the goal never moves
the start or flips the direction. `goal_progress` only reads. The
trend is the least-squares slope of the last 28 days (needs two readings at
least 2 days apart), and "on pace" means that trend reaches the target by the
end of the target date. Workouts per week counts the last 7 days. The iPhone
app has the same rules in `GymCore/Goals.swift`, so both show the same numbers.
Apple Health readings are imported by the iPhone app (source `apple_health`,
keyed on the HealthKit sample id, so re-importing adds nothing).

**Meals and targets** (design: [goals-and-diet.md](goals-and-diet.md), rules:
`gym-app/lib/mcp/nutrition.ts`). Claude reads the photo or the words and
estimates; Gym never gets a photo and calls no AI model. Gym adds up every
total from the items and ignores any total sent to it. Items hold only what the
person ate: for one serve of four, Claude sends the one serve, and `share`
records "1 of 4" (Gym doesn't divide by it). Items read off a label are marked
`from_label`, kept exactly and never called an estimate; anything else needs a
confidence. A meal is saved under the day and time on the person's own clock,
so an 11:30 pm snack stays on its day through clock changes and travel. With no
time given, it's now for today, and a usual time for that meal on a past day.
Targets apply from the day they're set; earlier days keep the ones they had.
Days with nothing logged are left out of averages, never counted as zero. To
change one item, Claude sends the meal's full list of items. What was eaten is
only ever sent to the database in a request body, never in a URL, so it stays
out of the request logs.

Exercises and categories can't be deleted through the connector. The rules are the same as the app
and the voice coach (`gym-app/lib/mcp/logic.ts` is a port of
`agent/gym_agent/logic.py`; keep them in step).

## How it works

```txt
Claude / ChatGPT ──► POST /api/mcp (Bearer gym_at_…)
                      ├─ token checked in oauth_tokens (hash, expiry, audience, not revoked)
                      ├─ 5 minute Supabase token minted for that user
                      └─ tools query Supabase as that user, so row level security applies
```

- **MCP**: Streamable HTTP, stateless, JSON responses, official TypeScript SDK
  (`@modelcontextprotocol/sdk` 1.32). It speaks protocol versions up to
  `2025-11-25`. The newer `2026-07-28` revision is stateless with no
  `initialize`; clients that speak both fall back to `2025-11-25` on our 400,
  as that spec describes. Move to the SDK's modern mode when it ships.
- **OAuth 2.1** (MCP authorization spec):
  - `/.well-known/oauth-protected-resource/api/mcp` (RFC 9728). The 401 from
    `/api/mcp` points at it in `WWW-Authenticate`.
  - `/.well-known/oauth-authorization-server` (RFC 8414). The issuer is the site origin.
  - `/oauth/register`: dynamic client registration (RFC 7591). Public clients by
    default; a secret if the client asks for `client_secret_post`/`_basic`.
  - Client ID metadata documents: an `https://` `client_id` is fetched and
    checked (this is what "Use Claude's published identity" uses).
  - `/oauth/authorize`: the sign-in and consent page (Auth.js Google session).
    PKCE S256 only. `resource` must be this server. Every redirect carries
    `iss` (RFC 9207). Loopback redirects match on any port (Claude Code).
  - `/oauth/token`: authorisation code and refresh token grants. Access tokens
    last 1 hour, refresh tokens 90 days and rotate on every use. A reused code
    cuts off the connection it made.
  - `/oauth/revoke` (RFC 7009) removes the connection.
- **Storage**: migration `20261114_connector_oauth.sql`. Tables `oauth_clients`,
  `oauth_connections`, `oauth_codes`, `oauth_tokens`. Codes and tokens are
  SHA-256 hashes. Row level security is on with no policies, so only the
  service role reads them.
- **Timezone**: the consent page saves the browser's timezone on the
  connection. Tools take an optional `timezone` to override it.

### Sign in with Apple on the consent page

The consent page offers Google, and Apple once these are set on Vercel:

- `AUTH_APPLE_ID`: a Services ID (eg `com.timofeic.gym.web`).
- `AUTH_APPLE_SECRET`: a client secret JWT. Make it with
  `node gym-app/scripts/apple-client-secret.mjs <team id> <key id> <AuthKey.p8> <services id>`.
  It lasts 6 months; make a new one before it runs out.

Setting up in the Apple Developer site (Certificates, IDs & Profiles):

1. **Identifiers > + > Services IDs**: create one, tick **Sign in with Apple**,
   **Configure**: primary App ID `com.timofeic.gym` (so it's in the same group
   as the iPhone app), domain `gym-overload.vercel.app`, return URL
   `https://gym-overload.vercel.app/api/auth/callback/apple`.
2. **Keys > +**: tick **Sign in with Apple**, pick the same primary App ID,
   download the `.p8` (once only) and note the Key ID.

Apple gives a person the same user id across apps in one developer team, and
the iPhone app stores it the same way Auth.js does (`next_auth.accounts`,
provider `apple`), so someone who joined with Apple on the iPhone lands in the
same account. Apple only works over https (it returns with a cross-site POST,
so the state, nonce and callback cookies are `SameSite=None; Secure`).

### Connected apps API (for the iPhone app)

Bearer: the iPhone app's access token from `/api/native/session`.

- `GET /api/connections` → `200 [{ "id", "clientName", "createdAt", "lastUsedAt" }]`
- `DELETE /api/connections/{id}` → `204`, or `404` if it isn't yours.

## Going live

1. Apply `gym-app/supabase/migrations/20261114_connector_oauth.sql`,
   `20261228_goals_measurements.sql` (goals, body measurements) and
   `20270102_meals_nutrition.sql` (meals, nutrition targets) to the production
   Supabase project, before deploying the code that needs them.
2. Vercel env: `AUTH_SECRET` (already set) signs the consent form. Optional:
   `AUTH_APPLE_ID` and `AUTH_APPLE_SECRET` to offer Apple (above). Also optional:
   `CONNECTOR_ORIGIN` to pin the issuer to one domain (otherwise it's the host
   the request came to), `NEXT_PUBLIC_PRIVACY_CONTACT` for the privacy page.
3. Deploy. The production Google OAuth client already allows the site's
   `/api/auth/callback/google`, which the consent page uses.

Preview deployments work for testing only if Vercel Deployment Protection is
off for them (Claude and ChatGPT can't get past it) and their URL is allowed
in the Google OAuth client.

## Testing

- `cd gym-app && npx vitest run lib/mcp`: rules, every tool, the OAuth flow,
  row level security and revoking, against the local database
  (`scripts/localdb/localdb.sh start`).
- `node gym-app/scripts/connector-e2e.mjs <base url> <session token>`: the full
  flow over HTTP with the official MCP client, the way Claude does it.
- MCP Inspector: `npx @modelcontextprotocol/inspector`, Streamable HTTP, URL above.
- Trying it in Claude against the local database: run the app locally, expose
  it with `cloudflared tunnel --url http://localhost:3000`, and set
  `CONNECTOR_DEV_LOGIN_EMAIL=lifter@example.test` in `.env.local`. The consent
  page then shows "Continue as lifter@example.test (local test only)", since
  Google sign-in won't accept a tunnel address. It's ignored in production.
  Dev mode compiles routes on first use, which can exceed Claude's 10 second
  limit on a busy machine: load each route once before connecting.

## Listing it in the directories

### Claude Connectors Directory

Submit at [claude.ai/directory/manage](https://claude.ai/directory/manage) >
**Submit new > MCP connector** (any paid plan). Needs:

- A public `https://` URL (production, not a tunnel).
- Every tool with a `title` and `readOnlyHint` or `destructiveHint`. Done.
- OAuth that works for Claude's client (DCR or CIMD). Done.
- Documentation URL (this page, published), privacy policy URL (`/privacy`),
  support contact, an icon, name, one-liner, description, categories.
- Confirming you ran every tool in Claude as a custom connector.
- Seven policy acknowledgements. It's listed as a Community connector after
  an automatic scan; Verified review asks for a test account by email.

Directory guidance prefers CIMD over DCR for busy servers, because DCR adds a
client row per connection. We support both.

### ChatGPT app directory

Submit through the OpenAI Platform dashboard. Needs:

- A verified individual or organisation on the OpenAI Platform.
- Privacy policy (data, purposes, recipients, retention, controls) and a
  support contact.
- `readOnlyHint`, `destructiveHint` and `openWorldHint` set to explicit true or
  false on every tool. Done.
- **A demo login and password** with sample data. Gym only has Google and
  Apple sign-in, so make a dedicated Google account for reviewers (no 2FA
  prompts they can't pass) and give it sample workouts.
- Works on desktop and mobile.

## Sources

- MCP authorization spec 2026-07-28: <https://modelcontextprotocol.io/specification/latest/basic/authorization>
- Claude custom connectors: <https://claude.com/docs/connectors/custom>
- Claude connector authentication: <https://claude.com/docs/connectors/building/authentication.md>
- Claude directory submission: <https://claude.com/docs/connectors/building/submission.md>
- ChatGPT Apps SDK auth: <https://developers.openai.com/apps-sdk/build/auth>
- ChatGPT submission guidelines: <https://developers.openai.com/apps-sdk/app-submission-guidelines>
- ChatGPT Developer mode: <https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-connectors-in-chatgpt>
