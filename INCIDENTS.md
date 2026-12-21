# INCIDENTS

Six problems were reported for Lead Desk 1.4.0. This is what each one was, how I found it, what I changed, and the test that now keeps it fixed.

Two notes from the README shape all six:

- The API runs on AWS Lambda, several copies at the same time. Idle copies are frozen and later shut down.
- The database is a hosted SQLite service. Every query is a network round trip of about 10 ms.

| # | Reported problem | Cause | Test |
|---|---|---|---|
| 1 | Late-night leads missing from the morning summary | Day boundaries built from the server's local timezone | `test/digest.test.js` |
| 2 | "Leads today" drops to zero on the live site | Counter kept in memory, per API instance | `test/stats.test.js` |
| 3 | Leads list takes seconds to load | One or two extra queries per lead (N+1) | `test/lead-list.test.js` |
| 4 | A sales manager sees Accounts leads | Access rule gave managers everything, and the detail route had no rule at all | `test/access.test.js` |
| 5 | Notes empty after the last migration | The backfill UPDATE in migration 003 matched no rows | `test/notes-backfill.test.js` |
| 6 | Duplicate thank-you email and duplicate lead | `submission_id` was stored but never enforced | `test/duplicate-leads.test.js` |

Each fix is one commit, in this order. `npm test` runs everything.

## Setup, and one thing that was already broken

```bash
npm install
npm run seed
npm test
```

`npm test` did not run at all on Node 22.24 as the project stood. The script was `node --test test/`, and Node treats that as a module path: `Error: Cannot find module .../test`. The README says the tests pass with the commands in the README, so the first commit changes the script to `node --test "test/**/*.test.js"` and nothing else.

## 1. Leads that come in late at night are missing from the next morning's summary

**How I reproduced it.** Pin the clock to 09:00 IST on 22 December, put a lead in the database at 01:15 IST on 21 December, run `POST /api/internal/digest` with the process timezone set to UTC. The lead is not in the summary and not in the email body.

**Cause.** `digestWindow()` worked out the date correctly but built the start of the day like this:

```js
const start = new Date(`${ymd}T00:00:00`);
```

A date and time with no offset is read in the process's local timezone. The README says the server clock is in IST because the function runs in Mumbai, and that is not how Lambda works: a Lambda process runs in UTC unless `TZ` is set for the function, whatever the region. So `start` was midnight UTC, which is 05:30 IST. The other end of the same window was written with an explicit `+05:30`. The window was 05:30 IST to 23:59:59.999 IST, and every lead that arrived between midnight and 05:30 IST was dropped. Silently, every day.

The `end` also stopped at `23:59:59.999`, which leaves a 1 ms hole at the end of each day.

**Fix.** `server/lib/time.js` now owns the IST day: `istDateKey()` and `istDayWindow()`, both built from an explicit `+05:30` offset, with a half-open window `[start, end)` so consecutive days meet exactly. `digest.js` uses it, so nothing in the digest depends on the process timezone any more. The dashboard counter uses the same helper (incident 2).

**Test.** `test/digest.test.js` runs the digest in a child process with `TZ=UTC`, which is the production condition, and asserts the 01:15 IST lead is in yesterday's summary. On the old code it is missing. A second test checks the edges: 00:00:00.000 and 23:59:59.999 of the day are in, the seconds either side of them are out.

## 2. The "Leads today" counter sometimes drops back to zero on the live site

**Cause.** `leadsToday` was a `let` in the app closure. Each API instance kept its own number and started at zero. Lambda runs several copies, freezes idle ones and starts new ones, so the dashboard showed whatever the copy that answered happened to have counted, and a cold start showed 0. On a laptop there is one process that never restarts, which is why it looked fine there.

**Fix.** Count from the database for the current IST day:

```sql
SELECT COUNT(*) AS count FROM leads WHERE created_at >= ? AND created_at < ?
```

Every instance answers the same number, cold starts included. This costs one indexed query per dashboard poll, which the dashboard already does every 10 seconds.

**Test.** `test/stats.test.js` runs two servers against one database: the instance that did not take the submission still reports 1, and a third fresh instance reports 1 as well. Other tests cover the IST day boundary (00:30 IST today counts, 23:30 IST yesterday does not) and the count going back to 0 at midnight.

## 3. The leads list takes several seconds to load now that we have a few hundred leads

**Cause.** N+1 queries. For every lead the handler ran one query for the owner's name and one for the note count. 400 leads meant hundreds of round trips at 10 ms each.

I measured it with the seeded 400 leads and a simulated 10 ms round trip per query:

| | queries | time |
|---|---|---|
| before | 602 | 6.06 s |
| after | 2 | 57 ms |

(602 rather than 801 because the old code skipped the owner query for unassigned leads.)

**Fix.** One statement for the whole page:

```sql
SELECT leads.*, users.name AS owner_name, COUNT(notes.id) AS notes_count
FROM leads
LEFT JOIN users ON users.id = leads.owner_id
LEFT JOIN notes ON notes.lead_id = leads.id
WHERE <the same access clause as before>
GROUP BY leads.id
ORDER BY leads.created_at DESC, leads.id DESC
```

Migration `005_lead_list_indexes.sql` adds the indexes this join and the sort need: `notes(lead_id)`, `leads(created_at)`, `leads(team, created_at)`, `leads(owner_id)`.

**Test.** `test/lead-list.test.js` counts `db.prepare` calls during one `GET /api/leads` with 60 leads and fails above 3 (one sign-in lookup plus the list). The old code made 92. A second test keeps the response honest: owner name, note count and order are all still right.

**Not changed: pagination.** The page still returns every lead in scope. The sales head asked for the whole list, and the single query plus indexes fixes what was reported. If the list reaches a few thousand leads I would add a cursor (`?before=<created_at>`) rather than an offset, because an offset re-scans on every page.

## 4. A sales manager can see leads that belong to the Accounts team

**Cause.** Two faults with one root: the access rule was applied in one place only.

```js
if (user.role === 'admin' || user.role === 'manager') return { where: '1 = 1', params: [] };
```

Managers got every lead in the company. And the lead detail route never used `leadScope` at all, so any signed-in user could open any lead by id, and could add a note to it.

**Fix.** `leadScope()` gives an admin every lead, a manager their own team, a member their own team's leads that are theirs or unassigned. The detail route and the note route now use the same clause, so the rule lives in one function and applies to reads and writes. A lead outside your scope answers 404 rather than 403, so the API does not confirm that a lead with that id exists.

**Test.** `test/access.test.js` covers a sales manager, an accounts manager, a member, an admin, a manager opening another team's lead by id, a member opening a colleague's lead, and a note write outside scope (which is rejected and writes nothing).

## 5. After the latest database migration, the notes on every lead show up empty

**Cause.** Migration 003 added the `content` column and then tried to copy the old data into it:

```sql
ALTER TABLE notes ADD COLUMN content TEXT;
UPDATE notes SET content = body WHERE content IS NOT NULL;
```

The column had just been created, so every row was NULL and the `WHERE` matched nothing. The backfill did nothing. The app had already been switched to read `notes.content`, so every note rendered empty. Migration 003 has run in production, and the README says an applied migration must not be edited.

**Fix.** `004_backfill_note_content.sql`:

```sql
UPDATE notes SET content = body WHERE content IS NULL;
```

It is idempotent and safe on any database. `server/seed.js` also writes both columns now, so a freshly seeded database shows notes like production does.

**Test.** `test/notes-backfill.test.js` builds a database stopped at migration 003, writes a note with only `body`, confirms `content` is NULL, applies 004, and confirms it is filled. It also checks that a row which already has content is left alone, that the lead detail returns the backfilled note, and that a new note is written to both columns.

## 6. Some people get our thank-you message twice, and their lead shows up twice in the list

**Cause.** The enquiry form already sends a `submission_id` with each submission, and the column existed, but nothing enforced it. Two POSTs created two leads and sent two emails. The README says mobile users on slow connections tap Send more than once, which is exactly how this happens.

**Fix.**

- `006_submission_id_unique.sql` enforces one lead per `submission_id` with a partial unique index.
- Duplicates already exist in production, so the migration deals with them before the index goes on: extra copies are copied into `leads_duplicate_archive` as JSON, their notes are moved onto the copy that is kept, then the copies are deleted. Nothing is destroyed and the archive is there to check.
- `POST /api/leads` returns the lead that already exists (200, `duplicate: true`) instead of inserting a second one, and catches the unique-constraint error for two requests that arrive at the same moment on two instances. Only the request that inserted sends the email.
- The form disables the Send button while a request is in flight.

**Test.** `test/duplicate-leads.test.js`: two simultaneous POSTs give one lead, one email and the same id; a retry after a lost response returns the original lead; two different submissions are both kept; a form with no `submission_id` still works; the database itself refuses a duplicate; and the migration turns two existing duplicate rows plus a note on the second into one lead with the note moved and one archive row.

**Known limit.** Leads created before the field existed have no `submission_id`, so they cannot be matched to a submission. Historical duplicates are left alone. Cleaning those up needs a person to decide which pairs are really the same lead.

## Found while working, deliberately not changed

- `POST /api/internal/digest` has no authentication. Anyone who can reach the API can make it send a summary email. It is called by a scheduler I cannot see, so fixing it means agreeing a shared secret with whoever owns that scheduler and rotating it. That is an infrastructure decision, not a code change to make on my own.
- The app trusts the `x-user-id` header. That is the app's stated design (no login screen, pick a user from the menu), so scoping is the only protection available. Real authentication is a separate project.
- The enquiry form is public by design and has no rate limit. A rate limit that works across several Lambda copies needs a shared store, which is another infrastructure dependency.

## How the tests are laid out

```
test/
  helpers.js              test server, users, leads
  leads.test.js           the original tests, unchanged
  digest.test.js          incident 1
  stats.test.js           incident 2
  lead-list.test.js       incident 3
  access.test.js          incident 4
  notes-backfill.test.js  incident 5
  duplicate-leads.test.js incident 6
  fixtures/               child process that runs the digest with TZ=UTC
```

Every new test was written against the old code first and failed there. Nothing in this document is estimated: the query counts and timings come from a script that counts `db.prepare` calls and adds a 10 ms wait per query to stand in for the production round trip.
