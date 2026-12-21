import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { startTestServer, addLead } from './helpers.js';

// 09:00 IST on 22 December 2026.
const CLOCK = new Date('2026-12-22T09:00:00.000+05:30');

test('every API instance reports the same "leads today"', async (ctx) => {
  // Two servers on one database is what production looks like: Lambda runs
  // several copies and freezes the idle ones.
  const db = openDb(':memory:');
  migrate(db);
  const clock = () => CLOCK;
  const instanceA = await startTestServer({ db, clock });
  const instanceB = await startTestServer({ db, clock });
  ctx.after(() => Promise.all([instanceA.close(), instanceB.close()]));

  await instanceA.request('/api/leads', {
    method: 'POST',
    body: { name: 'A', email: 'a@mail.example', message: 'Hi', submission_id: 'sub-1' },
  });

  const fromA = await instanceA.request('/api/stats');
  const fromB = await instanceB.request('/api/stats');
  assert.equal(fromA.body.leadsToday, 1);
  assert.equal(fromB.body.leadsToday, 1, 'an instance that did not take the submission still knows about it');

  // A fresh copy of the API (a cold start) starts from the database, not zero.
  const instanceC = await startTestServer({ db, clock });
  ctx.after(() => instanceC.close());
  assert.equal((await instanceC.request('/api/stats')).body.leadsToday, 1);
});

test('"leads today" is counted on the IST day, not the server day', async (ctx) => {
  const db = openDb(':memory:');
  migrate(db);
  const t = await startTestServer({ db, clock: () => CLOCK });
  ctx.after(() => t.close());

  addLead(db, { name: 'after midnight today', createdAt: new Date('2026-12-22T00:30:00.000+05:30') });
  addLead(db, { name: 'yesterday evening', createdAt: new Date('2026-12-21T23:30:00.000+05:30') });
  addLead(db, { name: 'earlier today', createdAt: new Date('2026-12-22T08:59:00.000+05:30') });

  assert.equal((await t.request('/api/stats')).body.leadsToday, 2);
});

test('the counter starts again at midnight IST', async (ctx) => {
  const db = openDb(':memory:');
  migrate(db);
  let now = CLOCK;
  const t = await startTestServer({ db, clock: () => now });
  ctx.after(() => t.close());

  addLead(db, { createdAt: new Date('2026-12-22T10:00:00.000+05:30') });
  assert.equal((await t.request('/api/stats')).body.leadsToday, 1);

  now = new Date('2026-12-23T00:05:00.000+05:30');
  assert.equal((await t.request('/api/stats')).body.leadsToday, 0);
});
