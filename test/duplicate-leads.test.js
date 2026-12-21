import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';
import { startTestServer } from './helpers.js';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'migrations');

function migrationsOnly(...names) {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-migrations-'));
  for (const name of names) cpSync(join(MIGRATIONS, name), join(dir, name));
  return dir;
}

const BEFORE_UNIQUE_INDEX = [
  '001_init.sql',
  '002_notes.sql',
  '003_notes_content.sql',
  '004_backfill_note_content.sql',
  '005_lead_list_indexes.sql',
];

function submission(submissionId, name = 'Test Person') {
  return { name, email: 'test@mail.example', message: 'Hello', submission_id: submissionId };
}

test('a double-tapped Send creates one lead and sends one thank-you email', async (ctx) => {
  const t = await startTestServer();
  ctx.after(() => t.close());
  const body = submission('d7f1c1a6-1a2b-4c3d-8e9f-000000000001');

  const [first, second] = await Promise.all([
    t.request('/api/leads', { method: 'POST', body }),
    t.request('/api/leads', { method: 'POST', body }),
  ]);

  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1, 'one thank-you email, not two');
  assert.equal(first.body.id, second.body.id, 'both taps point at the same lead');
  assert.deepEqual([first.status, second.status].sort(), [200, 201]);
});

test('a retry after a lost response returns the lead that was already saved', async (ctx) => {
  const t = await startTestServer();
  ctx.after(() => t.close());
  const body = submission('d7f1c1a6-1a2b-4c3d-8e9f-000000000002');

  const first = await t.request('/api/leads', { method: 'POST', body });
  const retry = await t.request('/api/leads', { method: 'POST', body });

  assert.equal(first.status, 201);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.id, first.body.id);
  assert.equal(retry.body.duplicate, true);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
});

test('two different submissions from the same person are both kept', async (ctx) => {
  const t = await startTestServer();
  ctx.after(() => t.close());
  await t.request('/api/leads', { method: 'POST', body: submission('d7f1c1a6-1a2b-4c3d-8e9f-000000000003') });
  await t.request('/api/leads', { method: 'POST', body: submission('d7f1c1a6-1a2b-4c3d-8e9f-000000000004') });
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 2);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 2);
});

test('a form that sends no submission_id is still accepted', async (ctx) => {
  const t = await startTestServer();
  ctx.after(() => t.close());
  const body = { name: 'Old Form', email: 'old@mail.example', message: 'Hi' };
  await t.request('/api/leads', { method: 'POST', body });
  await t.request('/api/leads', { method: 'POST', body });
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 2);
});

test('the database itself refuses a second lead with the same submission_id', async (ctx) => {
  const t = await startTestServer();
  ctx.after(() => t.close());
  const insert = t.db.prepare(
    "INSERT INTO leads (name, email, message, team, submission_id) VALUES ('A', 'a@mail.example', 'Hi', 'sales', 'fixed-id')",
  );
  insert.run();
  assert.throws(() => insert.run(), /UNIQUE constraint failed/);
});

test('the migration archives the duplicates already in production and moves their notes', () => {
  const db = openDb(':memory:');
  const dir = migrationsOnly(...BEFORE_UNIQUE_INDEX);
  migrate(db, dir);
  db.prepare("INSERT INTO users (id, name, email, role, team) VALUES (1, 'Asha Rao', 'asha@x.example', 'admin', 'sales')").run();

  const insertLead = db.prepare(
    "INSERT INTO leads (id, name, email, message, team, submission_id, created_at) VALUES (?, ?, 'a@x.example', 'Hi', 'sales', 'dup-1', ?)",
  );
  insertLead.run(1, 'Test Person', '2026-12-20T10:00:00.000Z');
  insertLead.run(2, 'Test Person', '2026-12-20T10:00:04.000Z');
  db.prepare("INSERT INTO notes (lead_id, author_id, body, content) VALUES (2, 1, 'note on the copy', 'note on the copy')").run();

  cpSync(join(MIGRATIONS, '006_submission_id_unique.sql'), join(dir, '006_submission_id_unique.sql'));
  migrate(db, dir);

  const remaining = db.prepare('SELECT id, submission_id FROM leads ORDER BY id').all();
  assert.deepEqual(remaining.map((row) => row.id), [1], 'the first copy is kept');
  assert.equal(db.prepare('SELECT lead_id FROM notes').get().lead_id, 1, 'its note moved to the copy that was kept');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads_duplicate_archive').get().n, 1);
  assert.match(db.prepare('SELECT row_json FROM leads_duplicate_archive').get().row_json, /Test Person/);

  const insert = db.prepare(
    "INSERT INTO leads (name, email, message, team, submission_id) VALUES ('A', 'a@x.example', 'Hi', 'sales', 'dup-1')",
  );
  assert.throws(() => insert.run(), /UNIQUE constraint failed/);
});
