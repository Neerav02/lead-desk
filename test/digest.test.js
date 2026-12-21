import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';
import { digestWindow, runDigest } from '../server/lib/digest.js';
import { istDayWindow } from '../server/lib/time.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
// 09:00 IST on Tuesday 22 December 2026, the scheduler's slot.
const CLOCK = new Date('2026-12-22T09:00:00.000+05:30');

test('the digest window is the IST day before the run, built from an explicit offset', () => {
  const { ymd, start, end } = digestWindow(CLOCK);
  assert.equal(ymd, '2026-12-21');
  assert.equal(start.toISOString(), '2026-12-20T18:30:00.000Z'); // 21 Dec 00:00 IST
  assert.equal(end.toISOString(), '2026-12-21T18:30:00.000Z'); // 22 Dec 00:00 IST
});

test('the digest covers the whole IST day when the server clock runs in UTC', () => {
  // Before the fix, `new Date('2026-12-21T00:00:00')` was read in the process
  // timezone. On Lambda that is UTC, so the window started at 05:30 IST and
  // every lead that arrived between midnight and 05:30 IST was left out.
  const output = execFileSync(process.execPath, ['test/fixtures/digest-window.js'], {
    cwd: root,
    env: { ...process.env, TZ: 'UTC', CLOCK: CLOCK.toISOString() },
    encoding: 'utf8',
  });
  const result = JSON.parse(output);

  assert.equal(result.processTimezone, 'UTC');
  assert.equal(result.date, '2026-12-21');
  assert.deepEqual(result.names, ['Late night', 'Just before midnight']);
  assert.equal(result.emails, 1);
});

test('the digest window has no gap and no overlap at midnight IST', () => {
  const db = openDb(':memory:');
  migrate(db);
  const insert = db.prepare(
    "INSERT INTO leads (name, email, message, team, created_at) VALUES (?, 'x@mail.example', 'Hi', 'sales', ?)",
  );
  insert.run('first second of the day', new Date('2026-12-21T00:00:00.000+05:30').toISOString());
  insert.run('last second of the day', new Date('2026-12-21T23:59:59.999+05:30').toISOString());
  insert.run('first second of the next day', new Date('2026-12-22T00:00:00.000+05:30').toISOString());
  insert.run('last second of the day before', new Date('2026-12-20T23:59:59.999+05:30').toISOString());

  const { start, end } = digestWindow(CLOCK);
  const names = db
    .prepare('SELECT name FROM leads WHERE created_at >= ? AND created_at < ? ORDER BY created_at')
    .all(start.toISOString(), end.toISOString())
    .map((row) => row.name);

  assert.deepEqual(names, ['first second of the day', 'last second of the day']);
});

test('the digest sends one email even when the day has no leads', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const mailer = { sent: [], async send(message) { this.sent.push(message); } };
  const result = await runDigest(db, mailer, CLOCK);
  assert.equal(result.count, 0);
  assert.equal(mailer.sent.length, 1);
  assert.match(mailer.sent[0].subject, /2026-12-21/);
});

test('today in IST is a half-open window', () => {
  const { start, end } = istDayWindow(CLOCK);
  assert.equal(start.toISOString(), '2026-12-21T18:30:00.000Z');
  assert.equal(end.toISOString(), '2026-12-22T18:30:00.000Z');
});
