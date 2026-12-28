const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { checkDemoReset } = require('../../scripts/check-demo-reset');

const host = 'ep-demo-test.c-2.eu-central-1.aws.neon.tech';
const target = {
  DEMO_RESET_HOST: host,
  DATABASE_URL: `postgresql://citadel_app:fixture@${host}/neondb?sslmode=verify-full`
};

test('the scheduled reset accepts a direct connection to the pinned demo branch', () => {
  assert.doesNotThrow(() => checkDemoReset(target));
  assert.doesNotThrow(() => checkDemoReset({
    ...target, DATABASE_URL: target.DATABASE_URL.replace('/neondb', ':5432/neondb')
  }));
});

test('the host must be pinned independently and must not be pooled', () => {
  assert.throws(() => checkDemoReset({ DATABASE_URL: target.DATABASE_URL }));
  assert.throws(() => checkDemoReset({ ...target, DEMO_RESET_HOST: 'ep-other.eu.neon.tech' }));
  for (const other of [host.replace('test.', 'test-pooler.'), host + '.invalid']) {
    assert.throws(() => checkDemoReset({
      DEMO_RESET_HOST: other, DATABASE_URL: target.DATABASE_URL.replace(host, other)
    }));
  }
});

test('the reset refuses a different role, database, port or TLS policy', () => {
  for (const [from, to] of [
    ['citadel_app', 'owner'], ['fixture', ''], ['neondb', 'other'],
    ['/neondb', ':6432/neondb'], ['verify-full', 'require'],
    ['?sslmode=verify-full', ''], ['verify-full', 'verify-full&host=other'],
    ['verify-full', 'verify-full&sslmode=disable']
  ]) {
    assert.throws(() => checkDemoReset({
      ...target, DATABASE_URL: target.DATABASE_URL.replace(from, to)
    }));
  }
});

test('the preflight exits unsuccessfully without printing malformed input', () => {
  const result = spawnSync(process.execPath, [require.resolve('../../scripts/check-demo-reset')], {
    env: { ...process.env, DATABASE_URL: 'malformed-fixture' }, encoding: 'utf8'
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid demo reset/);
  assert.doesNotMatch(result.stdout + result.stderr, /malformed-fixture/);
});
