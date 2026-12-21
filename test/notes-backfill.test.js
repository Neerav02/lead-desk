import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';
import { startTestServer } from './helpers.js';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'migrations');

// A migrations directory holding only the named files, so a test can stop the
// schema at an older release and then move it forward.
function migrationsOnly(...names) {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-migrations-'));
  for (const name of names) cpSync(join(MIGRATIONS, name), join(dir, name));
  return dir;
}

// The production database on the day the notes went blank: 003 has been applied.
function databaseAfter003() {
  const db = openDb(':memory:');
  migrate(db, migrationsOnly('001_init.sql', '002_notes.sql', '003_notes_content.sql'));
  db.prepare("INSERT INTO users (id, name, email, role, team) VALUES (1, 'Asha Rao', 'asha@x.example', 'admin', 'sales')").run();
  db.prepare("INSERT INTO leads (id, name, email, message, team) VALUES (1, 'A', 'a@x.example', 'Hi', 'sales')").run();
  db.prepare("INSERT INTO notes (id, lead_id, author_id, body) VALUES (1, 1, 1, 'Called, waiting on a reply.')").run();
  return db;
}

test('the backfill migration fills content for notes written before it', () => {
  const db = databaseAfter003();
  assert.equal(db.prepare('SELECT content FROM notes WHERE id = 1').get().content, null);

  migrate(db, migrationsOnly('001_init.sql', '002_notes.sql', '003_notes_content.sql', '004_backfill_note_content.sql'));

  assert.equal(db.prepare('SELECT content FROM notes WHERE id = 1').get().content, 'Called, waiting on a reply.');
});

test('the backfill does not touch notes that already have content', () => {
  const db = databaseAfter003();
  db.prepare("INSERT INTO notes (id, lead_id, author_id, body, content) VALUES (2, 1, 1, 'old body', 'new content')").run();

  migrate(db, migrationsOnly('001_init.sql', '002_notes.sql', '003_notes_content.sql', '004_backfill_note_content.sql'));

  const note = db.prepare('SELECT body, content FROM notes WHERE id = 2').get();
  assert.deepEqual({ ...note }, { body: 'old body', content: 'new content' });
});

test('notes written before the migration show up in the lead detail', async (ctx) => {
  const db = databaseAfter003();
  migrate(db, migrationsOnly('001_init.sql', '002_notes.sql', '003_notes_content.sql', '004_backfill_note_content.sql'));
  migrate(db); // the rest of the schema

  const t = await startTestServer({ db });
  ctx.after(() => t.close());
  const res = await t.request('/api/leads/1', { userId: 1 });
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.body.notes.map((note) => note.text),
    ['Called, waiting on a reply.'],
  );
});

test('a note written after the fix is stored in both columns', async (ctx) => {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id, name, email, role, team) VALUES (1, 'Asha Rao', 'asha@x.example', 'admin', 'sales')").run();
  db.prepare("INSERT INTO leads (id, name, email, message, team) VALUES (1, 'A', 'a@x.example', 'Hi', 'sales')").run();
  const t = await startTestServer({ db });
  ctx.after(() => t.close());

  const created = await t.request('/api/leads/1/notes', { method: 'POST', userId: 1, body: { text: 'Fresh note' } });
  assert.equal(created.status, 201);

  const row = db.prepare('SELECT body, content FROM notes WHERE id = ?').get(created.body.id);
  assert.deepEqual({ ...row }, { body: 'Fresh note', content: 'Fresh note' });
  const detail = await t.request('/api/leads/1', { userId: 1 });
  assert.deepEqual(detail.body.notes.map((n) => n.text), ['Fresh note']);
});
