import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';

// Starts the API on a random port. Pass an existing `db` to run two servers
// against the same database, which is what production does across Lambda
// instances. `clock` pins the server's idea of "now".
export async function startTestServer({ clock, db = openDb(':memory:') } = {}) {
  migrate(db);
  const app = createApp({ db, mailer: createMailer(db, { delayMs: 5 }), clock });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { method = 'GET', body, userId } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(userId ? { 'x-user-id': String(userId) } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  return { db, request, close: () => new Promise((r) => server.close(r)) };
}

export function addUser(db, { id, role, team }) {
  db.prepare('INSERT INTO users (id, name, email, role, team) VALUES (?, ?, ?, ?, ?)').run(
    id,
    `User ${id}`,
    `user${id}@test.example`,
    role,
    team,
  );
}

let nextLeadId = 1;

// Inserts a lead straight into the database, so a test can control created_at
// and skip the API. `createdAt` is any Date; it is stored the way the schema
// stores it (UTC, ISO 8601).
export function addLead(db, { name = `Lead ${nextLeadId}`, email, team = 'sales', ownerId = null, createdAt = new Date(), submissionId = null } = {}) {
  const id = nextLeadId++;
  db.prepare(
    'INSERT INTO leads (id, name, email, message, team, owner_id, submission_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    name,
    email ?? `lead${id}@mail.example`,
    'Hi',
    team,
    ownerId,
    submissionId,
    createdAt.toISOString(),
  );
  return id;
}
