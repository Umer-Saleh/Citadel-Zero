// Offline check for the scheduled job. The Docker scheduler uses its
// own Postgres service and never needs a Neon connection.
function checkDemoReset({ DATABASE_URL, DEMO_RESET_HOST }) {
  let url;
  try {
    url = new URL(DATABASE_URL);
  } catch {
    throw new Error('Missing or invalid demo reset connection string');
  }

  // Pin the endpoint separately. Other Neon branches can have the same
  // database name and role. A session advisory lock needs a direct host.
  const endpoint = url.hostname.split('.')[0];
  if (url.hostname !== DEMO_RESET_HOST ||
      !/^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.neon\.tech$/.test(url.hostname) ||
      endpoint.endsWith('-pooler')) {
    throw new Error('Expected the direct Neon host for the demo branch');
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      (url.port && url.port !== '5432') || url.pathname !== '/neondb' ||
      url.username !== 'citadel_app' || !url.password) {
    throw new Error('Expected the restricted demo role and database');
  }

  // pg accepts connection parameters in the query, including overrides
  // for the host, user and database. Allow only the TLS setting.
  if (url.search !== '?sslmode=verify-full' || url.hash || url.href !== DATABASE_URL) {
    throw new Error('Use sslmode=verify-full with no other connection options');
  }
}

if (require.main === module) {
  try {
    checkDemoReset(process.env);
  } catch (err) {
    console.error('[wipe]', err.message);
    process.exitCode = 1;
  }
}

module.exports = { checkDemoReset };
