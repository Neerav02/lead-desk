import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { startTestServer, addUser, addLead } from './helpers.js';

function seed(db, count) {
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  addUser(db, { id: 2, role: 'manager', team: 'sales' });
  for (let i = 0; i < count; i += 1) {
    const leadId = addLead(db, {
      name: `Lead ${i}`,
      team: 'sales',
      ownerId: i % 2 === 0 ? 2 : null,
      createdAt: new Date(Date.UTC(2026, 11, 21, 10, 0, i)),
    });
    const notes = i % 3;
    for (let n = 0; n < notes; n += 1) {
      db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, 2, ?, ?)').run(
        leadId,
        `note ${n}`,
        `note ${n}`,
      );
    }
  }
}

function countQueries(db) {
  let queries = 0;
  const original = db.prepare.bind(db);
  db.prepare = (sql) => {
    queries += 1;
    return original(sql);
  };
  return {
    get count() {
      return queries;
    },
    stop() {
      db.prepare = original;
    },
  };
}

test('the leads list takes a fixed number of queries, not one or two per lead', async (ctx) => {
  const db = openDb(':memory:');
  migrate(db);
  seed(db, 60);
  const t = await startTestServer({ db });
  ctx.after(() => t.close());

  // One sign-in lookup, then the list. Before the fix this was 1 + 2 queries
  // per lead, which at 10 ms a round trip is what made the page take seconds.
  const counter = countQueries(db);
  const res = await t.request('/api/leads', { userId: 1 });
  counter.stop();

  assert.equal(res.status, 200);
  assert.equal(res.body.length, 60);
  assert.ok(counter.count <= 3, `expected at most 3 queries for 60 leads, saw ${counter.count}`);
});

test('the single query still returns the owner name and the note count', async (ctx) => {
  const db = openDb(':memory:');
  migrate(db);
  seed(db, 6);
  const t = await startTestServer({ db });
  ctx.after(() => t.close());

  const res = await t.request('/api/leads', { userId: 2 });
  const byName = Object.fromEntries(res.body.map((lead) => [lead.name, lead]));

  assert.equal(res.body.length, 6);
  assert.equal(byName['Lead 0'].owner_name, 'User 2');
  assert.equal(byName['Lead 0'].notes_count, 0);
  assert.equal(byName['Lead 2'].notes_count, 2);
  assert.equal(byName['Lead 5'].notes_count, 2);
  assert.equal(byName['Lead 1'].owner_name, null);
  assert.equal(byName['Lead 1'].notes_count, 1);
  // Newest first.
  assert.deepEqual(
    res.body.map((lead) => lead.name),
    ['Lead 5', 'Lead 4', 'Lead 3', 'Lead 2', 'Lead 1', 'Lead 0'],
  );
});
