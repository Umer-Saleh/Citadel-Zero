const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

// Load only the HTTP layer. No configuration file, database or Redis client.
function stub(path, exports) {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

stub('../../src/config', { demoMode: true, CORS_ORIGIN: 'https://demo.invalid' });
stub('../../src/services/authService', {
  getKdfParams: async email => ({ ok: email === 'visitor@example.com' })
});
stub('../../src/services/accountService', {
  getRecoveryMaterial: async email => ({ ok: email === 'visitor@example.com' })
});
stub('../../src/services/vaultService', {});
stub('../../src/services/demoService', {});
const app = require('../../src/app');

for (const path of ['/api/user/kdf-params', '/api/account/recovery-material']) {
  test(path + ' accepts only a validated email in the body', async () => {
    await request(app).post(path).send({ email: 'visitor@example.com' })
      .expect('Cache-Control', 'no-store').expect(200, { ok: true });
    await request(app).get(path).expect('Cache-Control', 'no-store').expect(404);
    await request(app).post(path).send({ email: 'invalid' }).expect(400);
    await request(app).post(path).send({ email: 'visitor@example.com', extra: true }).expect(400);
  });
}

test('cache protection includes preflight, parser failures and missing authorization', async () => {
  await request(app).options('/api/vault').expect('Cache-Control', 'no-store').expect(204);
  await request(app).post('/api/auth/login').type('json').send('{')
    .expect('Cache-Control', 'no-store').expect(400);
  await request(app).get('/api/vault').expect('Cache-Control', 'no-store').expect(401);
});

test('an unexpected service failure logs only the matching request ID and error code', async t => {
  const log = t.mock.method(console, 'error', () => {});
  t.mock.method(require('../../src/services/authService'), 'getKdfParams', async () => {
    throw new Error('private fixture');
  });
  const res = await request(app).post('/api/user/kdf-params').send({ email: 'visitor@example.com' })
    .expect('Cache-Control', 'no-store').expect(500, { error: 'INTERNAL_ERROR' });
  const id = res.headers['x-request-id'];
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [['[server] INTERNAL_ERROR', id]]);
});
