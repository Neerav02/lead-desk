// Runs the daily digest with a pinned clock and prints what it covered.
// The test runs this in a child process with TZ=UTC, because that is the
// timezone the API process gets on Lambda whatever the region.
import { openDb, migrate } from '../../server/db.js';
import { runDigest } from '../../server/lib/digest.js';

const clock = new Date(process.env.CLOCK);
const db = openDb(':memory:');
migrate(db);

const leads = [
  ['Late night', '2026-12-21T01:15:00.000+05:30'], // 19:45 UTC on the 20th
  ['Just before midnight', '2026-12-21T23:45:00.000+05:30'], // 18:15 UTC on the 21st
  ['This morning', '2026-12-22T08:00:00.000+05:30'],
  ['The day before', '2026-12-20T22:00:00.000+05:30'],
];
for (const [name, at] of leads) {
  db.prepare(
    "INSERT INTO leads (name, email, message, team, created_at) VALUES (?, 'someone@mail.example', 'Hi', 'sales', ?)",
  ).run(name, new Date(at).toISOString());
}

const mailer = { sent: [], async send(message) { this.sent.push(message); } };
const result = await runDigest(db, mailer, clock);

console.log(
  JSON.stringify({
    processTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    date: result.date,
    names: result.leads.map((lead) => lead.name),
    emails: mailer.sent.length,
  }),
);
