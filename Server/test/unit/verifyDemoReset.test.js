const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyDemoReset } = require('../../scripts/verify-demo-reset');

const host = 'ep-fixture.eu-central-1.aws.neon.tech';
const env = {
  DEMO_RESET_HOST: host,
  DATABASE_URL: `postgresql://citadel_app:fixture@${host}/neondb?sslmode=verify-full`
};

function fixture(overrides = {}) {
  const queries = [];
  const state = { connected: false, closed: false, queries };
  class Client {
    constructor(config) {
      state.options = config.options;
      this.connection = {
        stream: { encrypted: true, authorized: true, servername: host, ...overrides.tls }
      };
      if (overrides.missingSocket) delete this.connection.stream;
    }

    async connect() {
      state.connected = true;
      if (overrides.failConnect) throw new Error(env.DATABASE_URL);
    }

    async query(sql, params) {
      queries.push({ sql: sql.trim(), params });
      if (sql.includes('current_database()')) {
        return { rows: [{
          database_ok: true, login_ok: true, role_ok: true, read_only: true, ...overrides.session
        }] };
      }
      if (sql.includes('has_table_privilege')) return { rows: [{ valid: overrides.grants ?? true }] };
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ acquired: overrides.lock ?? true }] };
      if (sql.includes('pg_advisory_unlock')) return { rows: [{ released: overrides.unlock ?? true }] };
      assert.ok(['BEGIN READ ONLY', 'ROLLBACK'].includes(sql));
    }

    async end() {
      state.closed = true;
    }
  }
  return { Client, state };
}

test('verification uses a read-only session, checks metadata and releases the reset lock', async () => {
  const { Client, state } = fixture();
  await verifyDemoReset(env, Client);
  assert.equal(state.options, '-c default_transaction_read_only=on');
  const statements = state.queries.map(q => q.sql);
  assert.equal(statements.length, 6);
  assert.equal(statements[0], 'BEGIN READ ONLY');
  assert.match(statements[1], /transaction_read_only/);
  assert.doesNotMatch(statements[1], /pg_stat_ssl/);
  assert.match(statements[2], /has_table_privilege\('public.users', 'DELETE'\)/);
  assert.match(statements[2], /NOT has_table_privilege\('public.users', 'TRUNCATE'\)/);
  for (const sql of statements.slice(1, -1)) {
    assert.match(sql, /^SELECT /);
    assert.doesNotMatch(sql, /;|\bFROM\b/i);
  }
  assert.match(statements[3], /pg_try_advisory_lock/);
  assert.match(statements[4], /pg_advisory_unlock/);
  assert.deepEqual(state.queries[3].params, [0x0C17ADE1]);
  assert.deepEqual(state.queries[4].params, state.queries[3].params);
  assert.equal(statements[5], 'ROLLBACK');
  assert.ok(state.closed);
});

test('the target check runs before connecting', async () => {
  const { Client, state } = fixture();
  await assert.rejects(verifyDemoReset({ ...env, DEMO_RESET_HOST: '' }, Client), /direct Neon host/);
  assert.equal(state.connected, false);
});

test('connection errors do not expose the database URL', async () => {
  const { Client, state } = fixture({ failConnect: true });
  await assert.rejects(verifyDemoReset(env, Client), { message: 'Verification failed at connection' });
  assert.ok(state.closed);
});

for (const [reason, overrides] of [
  ['missing socket', { missingSocket: true }],
  ['plaintext socket', { tls: { encrypted: false } }],
  ['untrusted certificate', { tls: { authorized: false } }],
  ['missing authorization', { tls: { authorized: undefined } }],
  ['unexpected hostname', { tls: { servername: 'other.invalid' } }]
]) {
  test(`rejects a connection before any query: ${reason}`, async () => {
    const { Client, state } = fixture(overrides);
    await assert.rejects(verifyDemoReset(env, Client), /Verification failed at TLS/);
    assert.equal(state.queries.length, 0);
    assert.ok(state.closed);
  });
}

for (const [field, stage] of [
  ['database_ok', 'database name'], ['login_ok', 'login role'],
  ['role_ok', 'effective role'], ['read_only', 'read-only mode']
]) {
  test(`reports a failed ${stage} check before checking grants`, async () => {
    const { Client, state } = fixture({ session: { [field]: false } });
    await assert.rejects(verifyDemoReset(env, Client), { message: `Verification failed at ${stage}` });
    assert.equal(state.queries.length, 2);
    assert.ok(state.closed);
  });
}

for (const [check, count] of [['grants', 3], ['lock', 4], ['unlock', 5]]) {
  test(`a failed ${check} check stops verification and closes the session`, async () => {
    const { Client, state } = fixture({ [check]: false });
    await assert.rejects(verifyDemoReset(env, Client), /Verification failed/);
    assert.equal(state.queries.length, count);
    assert.ok(state.closed);
  });
}
