const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const express = require('express');
const request = require('supertest');

const configPath = require.resolve('../../src/config');
const limiterPath = require.resolve('../../src/middleware/rateLimit');
const env = {
  NODE_ENV: 'development',
  DATABASE_URL: 'unused',
  JWT_SECRET: 'x'.repeat(32),
  REDIS_URL: '',
  RATE_LIMIT_ENABLED: 'true',
  API_RATE_LIMIT_MAX: '2',
  AUTH_RATE_LIMIT_MAX: '1',
  SIGNUP_RATE_LIMIT_MAX: '1',
  RENDER: 'true',
  RENDER_SERVICE_TYPE: 'web',
  RENDER_CF_RATE_LIMIT: 'true'
};

function loadWithConfig(overrides, load) {
  const saved = process.env;
  process.env = { ...env, ...overrides };
  try {
    return load();
  } finally {
    process.env = saved;
    delete require.cache[limiterPath];
    delete require.cache[configPath];
  }
}

// Load the real middleware with fresh in-memory counters for each case.
function fixture(overrides = {}) {
  const { apiLimiter, authLimiter, signupLimiter } = loadWithConfig(
    overrides, () => require(limiterPath)
  );
  const app = express();
  app.set('trust proxy', 1);
  app.use('/api/', apiLimiter);
  app.use('/api/auth/login', authLimiter);
  app.use('/api/auth/signup', signupLimiter);
  app.use((req, res) => res.sendStatus(204));
  return app;
}

const client = n => [192, 0, 2, n].join('.');
const get = (app, ip) => request(app).get('/api/vault').set('CF-Connecting-IP', ip);

test('changing proxies keeps one API counter per Cloudflare client', async () => {
  const app = fixture();
  for (const n of [1, 2, 3]) {
    await get(app, client(4)).set('X-Forwarded-For', client(n)).expect(n === 3 ? 429 : 204);
  }
  await get(app, client(5)).set('X-Forwarded-For', client(3)).expect(204);
});

test('login and signup enforce separate budgets for the same client', async () => {
  const app = fixture({ API_RATE_LIMIT_MAX: '10' });
  for (const route of ['login', 'signup']) {
    const post = n => request(app).post('/api/auth/' + route).set('CF-Connecting-IP', client(n));
    await post(1).set('X-Forwarded-For', client(3)).expect(204);
    await post(1).set('X-Forwarded-For', client(4)).expect('Retry-After', /^\d+$/)
      .expect(429, { error: 'TOO_MANY_ATTEMPTS' });
    await post(2).expect(204);
  }
});

test('the default IPv6 subnet limit still applies', async () => {
  const app = fixture();
  const subnet = '2001:db8:1:';
  await get(app, subnet + '100::1').expect(204);
  await get(app, subnet + '180::2').expect(204);
  await get(app, subnet + '1ff::3').expect(429);
  await get(app, subnet + '200::1').expect(204);
});

test('missing, malformed and duplicate addresses share a bounded fallback', async () => {
  const app = fixture();
  await request(app).get('/api/vault').set('X-Forwarded-For', client(1)).expect(204);
  await get(app, 'invalid').set('X-Forwarded-For', client(2)).expect(204);
  for (const value of [[client(3), client(4)], client(4) + ':80', 'fe80::1%eth0', '']) {
    await get(app, value).expect(429);
  }
  await get(app, client(1)).expect(204);
});

test('health checks stay local while the rest of the API uses Redis', async t => {
  // Keep the real router and RedisStore. Only the Redis transport is fake.
  const commands = [];
  t.mock.method(require('redis'), 'createClient', () => ({
    on() {},
    async connect() {},
    async sendCommand(args) {
      commands.push(args);
      if (args[0] === 'SCRIPT') return 'loaded';
      return [1, 900000];
    }
  }));
  const app = loadWithConfig({ REDIS_URL: 'unused' }, () => require('../../src/app'));
  // The shared stores load their scripts at startup.
  commands.length = 0;
  const probe = await request(app).get('/api/health').expect(200)
    .expect('RateLimit-Remaining', '1').expect('X-Content-Type-Options', 'nosniff');
  assert.equal(probe.body.ok, true);
  assert.ok(Number.isFinite(Date.parse(probe.body.time)));
  await request(app).head('/api/health').expect(200).expect('RateLimit-Remaining', '0');
  await request(app).get('/api/health').expect(429, { error: 'TOO_MANY_REQUESTS' });
  await request(app).get('/api/health').set('CF-Connecting-IP', client(1)).expect(200);
  assert.equal(commands.length, 0);

  await get(app, client(1)).expect(401);
  await request(app).post('/api/health').expect(404);
  await request(app).get('/api/health/extra').expect(404);
  assert.equal(commands.length, 3);
  assert.ok(commands.every(args => args[0] === 'EVALSHA' && args[3].startsWith('rl:api:')));

  for (const [route, prefix] of [['login', 'rl:auth:'], ['signup', 'rl:signup:']]) {
    commands.length = 0;
    await request(app).post('/api/auth/' + route).send({}).expect(400);
    assert.equal(commands.length, 2);
    assert.ok(commands[0][3].startsWith('rl:api:'));
    assert.ok(commands[1][3].startsWith(prefix));
  }
});

test('with the flag unset, Render still uses the default Express key', async () => {
  const app = fixture({ RENDER_CF_RATE_LIMIT: undefined, API_RATE_LIMIT_MAX: '1' });
  await get(app, client(1)).expect(204);
  await get(app, client(2)).expect(429);
});

test('with opt-in disabled the existing Express key ignores Cloudflare headers', async () => {
  const app = fixture({ RENDER_CF_RATE_LIMIT: 'false' });
  for (const n of [1, 2, 3]) {
    await get(app, client(n)).set('X-Forwarded-For', client(4)).expect(n === 3 ? 429 : 204);
  }
  await get(app, client(3)).set('X-Forwarded-For', client(5)).expect(204);
});

test('configuration rejects opt-in outside a Render web service', () => {
  for (const overrides of [{ RENDER: 'false' }, { RENDER_SERVICE_TYPE: 'worker' }]) {
    const result = spawnSync(process.execPath, [configPath], {
      env: { ...process.env, ...env, ...overrides }, encoding: 'utf8'
    });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('RENDER_CF_RATE_LIMIT'));
  }
});
