# Daily English (Daily5MinutesEnglish)

A bilingual (English / Arabic) micro-learning app for daily five-minute English
quizzes. Students take one shared quiz per day; teachers manage the question
bank, publish the exam and follow results.

## Run it locally

```bash
npm install
npm start
```

Open <http://localhost:3000>. No database setup is needed: the server seeds
itself from `db.json` into `data/db.local.json` and keeps writing there.

| Page | Purpose |
|------|---------|
| `index.html` | Landing page |
| `login.html` | Student sign in / registration |
| `admin-login.html` | Teacher sign in |
| `student.html` | Daily quiz, profile, points |
| `teacher.html` | Exam builder, question bank, students, settings |
| `leaderboard.html` | Class rankings |

The teacher account comes from `db.json`. To set its password:

```bash
node scripts/set-password.js <teacher-email> "<new-password>"
```

## How sign-in works

* `POST /api/auth` verifies the password (SHA-256 hash, server-side) and sets a
  signed, HttpOnly session cookie.
* `GET /api/db` returns the class data to a signed-in user, and a public
  leaderboard (names and points only) to a signed-out visitor.
* `POST /api/db` is refused without a session. The server decides what each
  role may change:
  * **teacher** - questions, exam settings, student profiles, results, new
    teacher accounts (`POST /api/auth` with `action: "create-teacher"`).
  * **student** - their own name and their own result for a day that has no
    result yet. Points are always recomputed on the server from the saved
    results, so a second tab or a second device cannot add points twice.
* `POST /api/auth` with `action: "session"` reports the current user, so a
  login survives clearing site data. `action: "logout"` clears the cookie.

`SESSION_SECRET` signs the cookie. Set it in production; changing it signs
everybody out.

## Storage

`lib/db-store.js` picks the first store that is configured:

1. `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (Upstash, Vercel Marketplace)
2. `KV_REST_API_URL` + `KV_REST_API_TOKEN` (Vercel KV)
3. `REDIS_URL` (any Redis over TCP)
4. otherwise a local JSON file at `data/db.local.json`

The whole class document lives under the key `daily_english_db`, with up to five
timestamped backups under `daily_english_backup:*`.

## Deploy on Vercel

1. Import the repository and set **Root Directory** to `Daily5MinutesEnglish`.
2. Framework preset: **Other**, no build command.
3. Add storage: **Storage → Upstash Redis** (or Vercel KV), linked to
   Production and Preview.
4. Add `SESSION_SECRET` under **Settings → Environment Variables**.
5. Redeploy.

`vercel.json` routes `/api/*` to the serverless handlers in `api/`.

> The API used to be protected by a shared key that shipped inside
> `js/db-service.js`. If a deployment still answers `401 Unauthorized` on
> `/api/db`, that is the old build: redeploy the current code. There is no
> client-side key to keep in sync any more.

## Tests

```bash
npm run test:e2e
```

Playwright drives the real server on port 3100 with a throwaway data directory
(`.test-data`, wiped at the start of every run) and a throwaway teacher account
that the suite creates for itself.
It needs Chrome; on a machine without it run `npx playwright install chromium`
and set `E2E_BROWSER_CHANNEL=` to use the bundled browser.

The suite covers: registration and login, taking a quiz, the result screen,
points surviving a fresh browser profile, the leaderboard, the double-submit
guard, a teacher seeing a submission, adding a question, publishing an exam,
creating a teacher account that can sign in, signing out, and anonymous writes
being refused.

## Project layout

```
api/            serverless handlers: auth.js, db.js, health.js
lib/            db-store.js (Redis or file), db-merge.js (write rules), session.js
js/             db-service.js (client data layer) + one module per page
css/style.css   single stylesheet, light and dark themes, RTL
tests/e2e/      Playwright flows
scripts/        seed sync, password reset
db.json         seed data
```
