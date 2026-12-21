import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { startTestServer, addUser, addLead } from './helpers.js';

// One database with a lead in each team and a user of every role.
async function setup(ctx) {
  const db = openDb(':memory:');
  migrate(db);
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  addUser(db, { id: 2, role: 'manager', team: 'sales' });
  addUser(db, { id: 3, role: 'manager', team: 'accounts' });
  addUser(db, { id: 4, role: 'member', team: 'sales' });
  addUser(db, { id: 5, role: 'member', team: 'accounts' });
  addUser(db, { id: 6, role: 'member', team: 'sales' });

  const salesUnassigned = addLead(db, { name: 'sales unassigned', team: 'sales', ownerId: null });
  const salesMine = addLead(db, { name: 'sales mine', team: 'sales', ownerId: 4 });
  const salesOther = addLead(db, { name: 'sales someone else', team: 'sales', ownerId: 6 });
  const accountsLead = addLead(db, { name: 'accounts lead', team: 'accounts', ownerId: 3 });

  const t = await startTestServer({ db });
  ctx.after(() => t.close());
  return { db, t, salesUnassigned, salesMine, salesOther, accountsLead };
}

test('a sales manager only sees sales leads', async (ctx) => {
  const { t } = await setup(ctx);
  const res = await t.request('/api/leads', { userId: 2 });
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.body.map((lead) => lead.name).sort(),
    ['sales mine', 'sales someone else', 'sales unassigned'],
  );
});

test('an accounts manager only sees accounts leads', async (ctx) => {
  const { t } = await setup(ctx);
  const res = await t.request('/api/leads', { userId: 3 });
  assert.deepEqual(res.body.map((lead) => lead.name), ['accounts lead']);
});

test('a member sees their team leads that are theirs or unassigned', async (ctx) => {
  const { t } = await setup(ctx);
  const res = await t.request('/api/leads', { userId: 4 });
  assert.deepEqual(res.body.map((lead) => lead.name).sort(), ['sales mine', 'sales unassigned']);
});

test('an admin sees every lead', async (ctx) => {
  const { t } = await setup(ctx);
  const res = await t.request('/api/leads', { userId: 1 });
  assert.equal(res.body.length, 4);
});

test('a manager cannot open a lead from another team by its id', async (ctx) => {
  const { t, accountsLead } = await setup(ctx);
  const res = await t.request(`/api/leads/${accountsLead}`, { userId: 2 });
  assert.equal(res.status, 404, 'the detail route is scoped the same way as the list');
});

test('a member cannot open a lead that belongs to a colleague', async (ctx) => {
  const { t, salesOther } = await setup(ctx);
  assert.equal((await t.request(`/api/leads/${salesOther}`, { userId: 4 })).status, 404);
});

test('nobody can write a note on a lead outside their scope', async (ctx) => {
  const { db, t, accountsLead } = await setup(ctx);
  const res = await t.request(`/api/leads/${accountsLead}/notes`, {
    method: 'POST',
    userId: 2,
    body: { text: 'should not land' },
  });
  assert.equal(res.status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes WHERE lead_id = ?').get(accountsLead).n, 0);
});

test('a lead in scope still opens with its notes', async (ctx) => {
  const { t, salesMine } = await setup(ctx);
  const res = await t.request(`/api/leads/${salesMine}`, { userId: 4 });
  assert.equal(res.status, 200);
  assert.equal(res.body.name, 'sales mine');
});
