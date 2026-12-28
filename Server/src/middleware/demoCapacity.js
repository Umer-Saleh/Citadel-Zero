// One small demo instance shares a Redis allowance across all visitors.
// Charge two units on routes that use both the API and auth counters.
// Keep this before body parsing and Redis, with no per-address allocation.
function demoBudget(now = () => performance.now()) {
  const burst = 120;
  // Eight units per minute allows about 357k units in a 31-day month
  // of continuous uptime, leaving room for reconnects and script loads.
  const interval = 7500;
  let available = burst;
  let last = now();

  return (req, res, next) => {
    if ((req.method === 'GET' || req.method === 'HEAD') && /^\/health\/?$/i.test(req.path)) {
      return next();
    }
    const current = now();
    available = Math.min(burst, available + (current - last) / interval);
    last = current;
    const cost = /^\/(auth|account|user)\//i.test(req.path) ? 2 : 1;
    if (available < cost) {
      const seconds = Math.ceil((cost - available) * interval / 1000);
      return res.set('Retry-After', String(seconds)).status(429).json({ error: 'DEMO_BUSY' });
    }
    available -= cost;
    next();
  };
}

// Hold a slot until the work itself settles, even if the browser disconnects.
// All expensive routes share the same slots. Never queue a second batch.
function limitAuthWork(max) {
  let active = 0;
  return handler => async (req, res, next) => {
    if (active >= max) {
      return res.set('Retry-After', '5').status(503).json({ error: 'DEMO_BUSY' });
    }
    active++;
    try {
      await handler(req, res);
    } catch (err) {
      next(err);
    } finally {
      active--;
    }
  };
}

module.exports = { demoBudget, limitAuthWork };
