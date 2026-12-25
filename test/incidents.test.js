import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { runDigest } from '../server/lib/digest.js';
import { createMailer } from '../server/lib/mailer.js';
import { addUser, startTestServer } from './helpers.js';

async function setup(t, clock) {
  const server = await startTestServer({ clock });
  t.after(server.close);
  addUser(server.db, { id: 1, team: 'sales', role: 'manager' });
  const insert = server.db.prepare(`INSERT INTO leads (name,email,message,team,owner_id,created_at)
    VALUES ('Sam','sam@test.example','Quote',?,?,?)`);
  function lead(time = '2026-01-01T12:00:00.000Z', team = 'sales', owner = null) {
    return insert.run(team, owner, time).lastInsertRowid;
  }
  return { ...server, lead };
}

test('9am digest includes both edges of Jan 1 IST and neither adjacent day', async (t) => {
  const { lead, db } = await setup(t);
  lead('2025-12-31T18:29:59.999Z');
  const first = lead('2025-12-31T18:30:00.000Z');
  const last = lead('2026-01-01T18:29:59.999Z');
  lead('2026-01-01T18:30:00.000Z');
  const body = await runDigest(db, createMailer(db), new Date('2026-01-02T03:30:00Z'));
  assert.equal(body.date, '2026-01-01');
  assert.deepEqual(body.leads.map(l => l.id), [first, last]);
});

test('a cold instance counts persisted leads and resets at IST midnight without a write', async (t) => {
  let now = new Date('2026-01-01T18:29:59Z');
  const { lead, request } = await setup(t, () => now);
  lead('2025-12-31T18:29:59.999Z');
  lead('2025-12-31T18:30:00.000Z');

  assert.equal((await request('/api/stats')).body.leadsToday, 1);
  now = new Date('2026-01-01T18:30:00Z');
  assert.equal((await request('/api/stats')).body.leadsToday, 0);
});

test('list gets owners and note counts in two queries including sign-in', async (t) => {
  const { lead, request, db } = await setup(t);
  for (let i = 0; i < 400; i++) lead();
  const id = lead('2026-01-02T00:00:00.000Z', 'sales', 1);
  db.prepare("INSERT INTO notes(lead_id,author_id,body) VALUES (?,1,'A'),(?,1,'B')").run(id, id);
  const prepare = t.mock.method(db, 'prepare');
  const { body } = await request('/api/leads', { userId: 1 });
  assert.equal(body.length, 401);
  assert.equal(body[0].owner_name, 'User 1');
  assert.equal(body[0].notes_count, 2);
  assert.equal(body[1].owner_name, null);
  assert.equal(body[1].notes_count, 0);
  assert.equal(prepare.mock.callCount(), 2);
});

test('manager only lists their team', async (t) => {
  const { lead, request } = await setup(t);
  const sales = lead();
  lead(undefined, 'accounts');
  assert.deepEqual((await request('/api/leads', { userId: 1 })).body.map(l => l.id), [sales]);
});

test('direct detail and note requests respect manager and member scope', async (t) => {
  const { lead, request, db } = await setup(t);
  addUser(db, { id: 2, team: 'sales', role: 'member' });
  const accounts = lead(undefined, 'accounts');
  const assigned = lead(undefined, 'sales', 1);
  for (const [userId, id] of [[1, accounts], [2, accounts], [2, assigned]]) {
    const url = '/api/leads/' + id;
    assert.equal((await request(url, { userId })).status, 404);
    assert.equal((await request(url + '/notes', { userId, method: 'POST', body: { text: 'Hi' } })).status, 404);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM notes').get().n, 0);
});

const enquiry = { name: 'Sam', email: 'sam@test.example', message: 'Quote', submission_id: 'form-a' };

test('overlapping sends and a retry return one lead and send one thank-you', async (t) => {
  const { request, db } = await setup(t);
  const send = () => request('/api/leads', { method: 'POST', body: enquiry });
  const [a, b] = await Promise.all([send(), send()]);
  const retry = await send();
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  assert.equal(a.body.id, b.body.id);
  assert.equal(retry.body.id, a.body.id);
  assert.equal(db.prepare('SELECT count(*) n FROM leads').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM outbox').get().n, 1);
});

test('the dashboard digest response does not disclose other teams’ contact details', async (t) => {
  const { lead, request } = await setup(t, () => new Date('2026-01-02T03:30:00Z'));
  lead(undefined, 'accounts');
  const { body } = await request('/api/internal/digest', { method: 'POST', userId: 1 });
  assert.deepEqual(body, { date: '2026-01-01', count: 1 });
});

test('different IDs and submissions without IDs remain independent', async (t) => {
  const { request, db } = await setup(t);
  for (const submission_id of ['a', 'b', undefined, undefined]) {
    const res = await request('/api/leads', { method: 'POST', body: { ...enquiry, submission_id } });
    assert.equal(res.status, 201);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM outbox').get().n, 4);
});

test('two API instances share the daily count and deduplicate a concurrent retry', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-'));
  const dbPath = join(dir, 'shared.db');
  const clock = () => new Date('2026-01-01T18:30:00.000Z');
  const instances = [];
  t.after(async () => {
    await Promise.all(instances.map(instance => instance.close()));
    rmSync(dir, { recursive: true });
  });

  // Each app has its own SQLite connection, as on separate Lambda instances.
  instances.push(await startTestServer({ dbPath, clock }));
  instances.push(await startTestServer({ dbPath, clock }));
  const responses = await Promise.all(instances.map(instance =>
    instance.request('/api/leads', { method: 'POST', body: enquiry })
  ));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 201]);
  assert.equal(responses[0].body.id, responses[1].body.id);
  for (const { request } of instances) {
    assert.deepEqual((await request('/api/stats')).body, { leadsToday: 1 });
  }
  assert.equal(instances[0].db.prepare('SELECT COUNT(*) n FROM outbox').get().n, 1);
});
