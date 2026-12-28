const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { reportDemoReset } = require('../../scripts/report-demo-reset');

const url = 'https://hc-ping.com/00000000-0000-4000-8000-000000000000';
const env = { DEMO_RESET_PING_URL: url, RESET_OUTCOME: 'success' };

for (const [outcome, suffix] of [['success', ''], ['failure', '/fail'], ['skipped', '/fail']]) {
  test(`reset outcome "${outcome}" sends the expected empty POST`, async t => {
    const send = t.mock.fn(async () => new Response('OK'));
    await reportDemoReset({ ...env, RESET_OUTCOME: outcome }, send);
    assert.equal(send.mock.callCount(), 1);
    const [target, options] = send.mock.calls[0].arguments;
    assert.equal(target, url + suffix);
    assert.deepEqual(options, { method: 'POST', redirect: 'error', signal: options.signal });
    assert.ok(options.signal instanceof AbortSignal);
  });
}

test('a missing ping secret fails the reporting step', () => {
  const result = spawnSync(process.execPath, [require.resolve('../../scripts/report-demo-reset')], {
    env: { RESET_OUTCOME: 'success' }, encoding: 'utf8'
  });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), 'Check the DEMO_RESET_PING_URL secret');
});

test('invalid targets and unknown outcomes never send a ping', async t => {
  const send = t.mock.fn();
  for (const invalid of [
    undefined, '', url.replace('https:', 'http:'), url.replace('.com', '.com.invalid'),
    url + '/fail', url + '?create=1', url + '#test', url + '\n'
  ]) {
    await assert.rejects(reportDemoReset({ ...env, DEMO_RESET_PING_URL: invalid }, send),
      { message: 'Check the DEMO_RESET_PING_URL secret' });
  }
  for (const outcome of [undefined, 'cancelled', 'unknown']) {
    await assert.rejects(reportDemoReset({ ...env, RESET_OUTCOME: outcome }, send),
      /unexpected reset outcome/);
  }
  assert.equal(send.mock.callCount(), 0);
});

test('a rejected or ignored ping is not a successful delivery', async t => {
  for (const [status, body] of [
    [200, 'OK (not found)'], [200, 'OK (rate limited)'], [200, ''], [400, 'invalid url format']
  ]) {
    const send = t.mock.fn(async () => new Response(body, { status }));
    await assert.rejects(reportDemoReset(env, send, async () => {}), /did not confirm/);
    assert.equal(send.mock.callCount(), 1);
  }
});

test('transient errors retry the same failure signal', async t => {
  const wait = t.mock.fn();
  const targets = [];
  await reportDemoReset({ ...env, RESET_OUTCOME: 'failure' }, async target => {
    targets.push(target);
    if (targets.length === 1) throw new Error('timeout');
    if (targets.length === 2) return new Response('', { status: 503 });
    return new Response('OK');
  }, wait);
  assert.deepEqual(targets, Array(3).fill(url + '/fail'));
  assert.equal(wait.mock.callCount(), 2);
});

test('a monitoring outage stops after three attempts without exposing the URL', async t => {
  const send = t.mock.fn(async () => { throw new Error('Could not reach ' + url); });
  await assert.rejects(reportDemoReset(env, send, async () => {}), err => {
    assert.match(err.message, /did not confirm/);
    assert.ok(!err.message.includes(url));
    return true;
  });
  assert.equal(send.mock.callCount(), 3);
});
