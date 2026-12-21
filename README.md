# Lead Desk: six reported bugs, fixed

This is my submission for the Software Developer Intern assignment at **Marketing Mojito**. It is a clone of their Lead Desk app with the six reported problems fixed, each one covered by a test that fails on the original code and passes now. The full reasoning for every fix is in [INCIDENTS.md](INCIDENTS.md).

Lead Desk collects enquiries from client websites, lists them for the sales and accounts teams, and emails the sales head a summary of the previous day's leads every morning. Stack: React, Node.js (Express), SQLite.

## The six bugs

| # | Reported problem | Cause | Fix | Test |
|---|---|---|---|---|
| 1 | Leads that come in late at night are missing from the next morning's summary | The day's start was parsed with no offset, so it meant midnight in the process timezone. Lambda processes run in UTC, so the window started at 05:30 IST and skipped every lead from midnight to 05:30 IST | Day boundaries come from `server/lib/time.js`, built from an explicit `+05:30` offset, half-open | `test/digest.test.js` |
| 2 | The Leads today counter drops back to zero on the live site | The counter lived in memory, one copy per API instance, starting at zero on each cold start | Counted from the database for the current IST day | `test/stats.test.js` |
| 3 | The leads list takes several seconds to load with a few hundred leads | Two extra queries per lead: owner name and note count | One statement with the joins and a `GROUP BY`, plus indexes in migration 005 | `test/lead-list.test.js` |
| 4 | A sales manager can see leads that belong to the Accounts team | Managers were given every lead, and the lead detail route had no access check at all | One access rule applied to the list, the detail and the note write | `test/access.test.js` |
| 5 | After the latest migration, the notes on every lead show up empty | Migration 003 added the `content` column and backfilled it with `WHERE content IS NOT NULL`, which matched nothing | New migration 004 backfills it, since 003 has already run in production | `test/notes-backfill.test.js` |
| 6 | Some people get the thank-you message twice and their lead appears twice | `submission_id` was stored but never enforced, so a double tap made two leads and two emails | Partial unique index, idempotent handler, and the Send button disabled while a request is in flight | `test/duplicate-leads.test.js` |

Measured on the leads list, with the seeded 400 leads and a 10 ms round trip per query: 602 queries and 6.06 s before, 2 queries and 57 ms after.

## Requirements

- Node.js 22.13 or later (the app uses the built-in `node:sqlite` module)
- npm

## Setup

```bash
npm install
npm run seed      # creates data/lead-desk.db with sample users and leads
```

Run the API and the web app in two terminals:

```bash
npm run server    # API on http://localhost:4000
npm run web       # web app on http://localhost:5173
```

## Tests

```bash
npm test
```

32 tests, all passing. Every test added for the six bugs was written against the original code first and failed there.

## Using the app

There is no login screen. Pick a user from the "Signed in as" menu at the top; the web app sends that user's id in the `x-user-id` header.

| User | Role | Team |
|---|---|---|
| Asha Rao | admin | sales |
| Ravi Menon | manager | sales |
| Meera Shah | manager | accounts |
| Kabir Singh | member | sales |
| Neha Iyer | member | accounts |

The "Enquiry form" page is the same form that is embedded on client websites.

Emails are not really sent. They are written to the `outbox` table, so you can see them with any SQLite viewer or with:

```bash
node -e "const {DatabaseSync}=require('node:sqlite');console.table(new DatabaseSync('data/lead-desk.db').prepare('select * from outbox order by id desc limit 10').all())"
```

## Project layout

```
server/
  app.js              routes
  db.js               database connection and migration runner
  migrate.js          applies pending migrations (npm run migrate)
  seed.js             sample data
  lib/access.js       who can see which leads
  lib/digest.js       daily lead summary
  lib/mailer.js       email sending
  lib/time.js         IST day boundaries
  migrations/         SQL migrations, applied in name order
web/src/              React app
test/                 tests (node:test)
```

## Database changes

Add a new numbered file to `server/migrations/`. The runner records each applied file in `schema_migrations` and never runs it again, so a migration that has already run in production must not be edited.

## Production notes

These are the conditions the fixes were written against.

- The API runs on AWS Lambda in the Mumbai region (ap-south-1). Lambda processes run in UTC unless `TZ` is set for the function, so no code may depend on the server's local timezone.
- Lambda runs several copies of the API at the same time and routes each request to any of them. Copies that sit idle are frozen and later shut down, so nothing can be kept in memory between requests.
- The database is a hosted SQLite service. Every query is a network round trip of about 10 ms.
- A scheduler calls `POST /api/internal/digest` every day at 9:00 AM IST.
- The enquiry form is embedded on several client websites. Mobile users on slow connections often tap Send more than once.
- Migrations `001` to `003` have all been applied in production.

## Found but deliberately not changed

- `POST /api/internal/digest` has no authentication, so anyone who can reach the API can make it send a summary email. It is called by a scheduler outside this repo, so the fix needs a shared secret agreed with whoever owns that scheduler.
- The app trusts the `x-user-id` header. That is the app's stated design (no login screen), so scoping is the only protection available.
- The enquiry form is public by design and has no rate limit. A limit that works across several Lambda copies needs a shared store.

Details and reasoning for all three are at the end of [INCIDENTS.md](INCIDENTS.md).
