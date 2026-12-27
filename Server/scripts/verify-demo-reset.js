const { Client } = require('pg');
const { checkDemoReset } = require('./check-demo-reset');

// Same session lock as the nightly script. Importing that script would
// run it, so keep this check independent.
const LOCK_ID = 0x0C17ADE1;

class VerificationError extends Error {}

async function verifyDemoReset(env, ClientType = Client) {
  checkDemoReset(env);
  const client = new ClientType({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 15000,
    statement_timeout: 5000,
    options: '-c default_transaction_read_only=on'
  });

  let stage = 'connection';
  try {
    await client.connect();

    // Neon terminates TLS at the proxy. pg_stat_ssl describes the next
    // connection, so check the socket pg opened with sslmode=verify-full.
    const socket = client.connection?.stream;
    stage = 'TLS encryption';
    if (socket?.encrypted !== true) throw new Error();
    stage = 'TLS certificate';
    if (socket.authorized !== true) throw new Error();
    stage = 'TLS hostname';
    if (socket.servername !== env.DEMO_RESET_HOST) throw new Error();

    stage = 'read-only transaction';
    await client.query('BEGIN READ ONLY');

    stage = 'session query';
    const { rows: [session] } = await client.query(`
      SELECT current_database() = 'neondb' AS database_ok,
             session_user = 'citadel_app' AS login_ok,
             current_user = 'citadel_app' AS role_ok,
             current_setting('transaction_read_only') = 'on' AS read_only
    `);
    stage = 'database name';
    if (session?.database_ok !== true) throw new Error();
    stage = 'login role';
    if (session.login_ok !== true) throw new Error();
    stage = 'effective role';
    if (session.role_ok !== true) throw new Error();
    stage = 'read-only mode';
    if (session.read_only !== true) throw new Error();

    // Check permissions in the catalog without reading any account data.
    stage = 'table privileges';
    const grants = await client.query(`
      SELECT has_table_privilege('public.users', 'DELETE')
         AND has_table_privilege('public.users', 'SELECT')
         AND has_table_privilege('public.vault_items', 'SELECT')
         AND has_table_privilege('public.refresh_tokens', 'SELECT')
         AND NOT has_table_privilege('public.users', 'TRUNCATE') AS valid
    `);
    if (grants.rows[0]?.valid !== true) throw new Error();

    stage = 'advisory lock (busy or unavailable)';
    const lock = await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [LOCK_ID]);
    if (lock.rows[0]?.acquired !== true) throw new Error();

    stage = 'advisory unlock';
    const unlock = await client.query('SELECT pg_advisory_unlock($1) AS released', [LOCK_ID]);
    if (unlock.rows[0]?.released !== true) throw new Error();

    stage = 'rollback';
    await client.query('ROLLBACK');
  } catch {
    // Connection errors can contain credentials. Report only the stage.
    throw new VerificationError(`Verification failed at ${stage}`);
  } finally {
    // Closing also releases a session lock if the unlock query failed.
    await client.end();
  }
}

if (require.main === module) {
  verifyDemoReset(process.env).then(() => {
    console.log('Verified the demo connection, TLS, read-only transaction, grants and advisory lock.');
  }).catch(err => {
    console.error(err instanceof VerificationError ? err.message : 'Check the demo target and connection settings.');
    process.exitCode = 1;
  });
}

module.exports = { verifyDemoReset };
