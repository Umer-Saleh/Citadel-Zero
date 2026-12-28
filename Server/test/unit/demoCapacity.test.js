const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { demoBudget, limitAuthWork } = require('../../src/middleware/demoCapacity');

test('a shared demo budget bounds bursts and refills without counting health checks', async () => {
  let time = 0;
  const app = express();
  app.use('/api', demoBudget(() => time));
  app.use((req, res) => res.sendStatus(204));
  for (let n = 0; n < 60; n++) {
    await request(app).post('/api/auth/signup').expect(204);
  }
  await request(app).get('/api/health').expect(204);
  await request(app).head('/api/health/').expect(204);
  await request(app).post('/api/health').expect(429);
  await request(app).get('/api/vault').expect('Retry-After', '8').expect(429, { error: 'DEMO_BUSY' });
  time += 7500;
  await request(app).post('/api/ACCOUNT/recover').expect(429);
  await request(app).get('/api/vault').expect(204);
  time += 15000;
  await request(app).post('/api/user/kdf-params').expect(204);
});

test('auth slots are shared across handlers until completion, including failures', async () => {
  const limit = limitAuthWork(2);
  const pending = Promise.withResolvers();
  const first = limit(() => pending.promise)({}, {}, assert.fail);
  const second = limit(() => pending.promise)({}, {}, assert.fail);
  const app = express();
  app.post('/', limit(async (req, res) => res.sendStatus(204)));
  await request(app).post('/').expect('Retry-After', '5').expect(503, { error: 'DEMO_BUSY' });
  pending.resolve();
  await Promise.all([first, second]);
  const failure = new Error('fixture');
  let caught;
  await limit(async () => { throw failure; })({}, {}, err => { caught = err; });
  assert.equal(caught, failure);
  const held = Promise.withResolvers();
  const active = limit(() => held.promise)({}, {}, assert.fail);
  await request(app).post('/').expect(204);
  held.resolve();
  await active;
});
