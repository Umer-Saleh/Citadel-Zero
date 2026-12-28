const { setTimeout: sleep } = require('node:timers/promises');

// Accept the check's base URL only. A /fail suffix in the secret would
// turn every successful reset into an alarm.
const pingUrl = /^https:\/\/hc-ping\.com\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function reportDemoReset({ DEMO_RESET_PING_URL: url, RESET_OUTCOME: outcome }, send = fetch, wait = sleep) {
  if (!pingUrl.test(url)) throw new Error('Check the DEMO_RESET_PING_URL secret');
  if (!['success', 'failure', 'skipped'].includes(outcome)) {
    throw new Error('Missing or unexpected reset outcome');
  }

  // An earlier step can fail before the wipe gets to run.
  const target = outcome === 'success' ? url : url + '/fail';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await wait(2000);
    try {
      const response = await send(target, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      });
      if (response.status >= 500) continue;
      // Unknown and rate-limited checks can also return HTTP 200.
      if (response.status === 200 && (await response.text()).trim() === 'OK') return;
      break;
    } catch {
      // Network errors can include the private ping URL.
    }
  }
  throw new Error('Healthchecks.io did not confirm the ping. Check the reset step before taking action.');
}

if (require.main === module) {
  reportDemoReset(process.env).catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

module.exports = { reportDemoReset };
