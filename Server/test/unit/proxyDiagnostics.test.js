const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const rateLimit = require('express-rate-limit');
const request = require('supertest');
const { proxyDiagnostics } = require('../../src/middleware/proxyDiagnostics');

function fixture() {
  const rows = [];
  const app = express();
  app.set('trust proxy', 1);
  app.use(rateLimit({ limit: 3 }));
  app.get('/api/health', proxyDiagnostics((label, row) => rows.push(row)),
    (req, res) => res.json({ ok: true }));
  return { app, rows };
}

test('health samples correlate Express and limiter decisions without exposing inputs', async () => {
  const { app, rows } = fixture();
  const other = fixture();
  const client = [192, 0, 2, 1].join('.');
  const proxy = [192, 0, 2, 2].join('.');
  const check = server => request(server).get('/api/health?marker=private')
    .set('X-Forwarded-For', ['private', client, proxy].join(', '))
    .expect(200, { ok: true });
  await check(app);
  await check(app);
  await check(other.app);
  await request(app).head('/api/health').expect(200);
  await request(app).get('/api/health').set('X-Forwarded-For', proxy).expect(200);
  await request(app).get('/api/health').set('X-Forwarded-For', proxy).expect(429);
  assert.equal(rows.length, 3);
  const [first, second] = rows;
  assert.equal(first.forwardedCount, 3);
  assert.equal(first.rightToLeft[2], null);
  for (const tag of [first.peer, first.selected, first.bucket, ...first.rightToLeft.slice(0, 2)]) {
    assert.ok(/^[a-f0-9]{24}$/.test(tag));
  }
  assert.equal(first.selected, first.rightToLeft[0]);
  assert.equal(first.selected, first.bucket);
  assert.equal(first.bucket, second.bucket);
  assert.equal(second.remaining, 1);
  assert.notEqual(first.bucket, other.rows[0].bucket);
  for (const value of ['private', client, proxy]) assert.ok(!JSON.stringify(rows).includes(value));
});

test('logging stops at the time or sample limit and failures still call next', () => {
  let time = 0;
  let calls = 0;
  let continued = 0;
  const req = { method: 'GET', get: () => undefined, socket: {} };
  const next = () => continued++;
  const create = () => proxyDiagnostics(() => { calls++; }, () => time);
  const capped = create();
  for (let i = 0; i < 201; i++) capped(req, {}, next);
  const expired = create();
  time = 600000;
  expired(req, {}, next);
  proxyDiagnostics(() => { throw new Error(); })(req, {}, next);
  assert.equal(calls, 200);
  assert.equal(continued, 203);
});
