const { createHmac, randomBytes } = require('node:crypto');
const { isIP } = require('node:net');

// Temporary. Compare addresses only within this run. Never log the key,
// request headers, raw addresses or Redis keys, or change proxy trust.
function proxyDiagnostics(log = console.info, now = Date.now) {
  const key = randomBytes(32);
  const expires = now() + 10 * 60 * 1000;
  let samples = 0;
  const tag = value => createHmac('sha256', key).update(value).digest('hex').slice(0, 24);
  const address = value => value && isIP(value) ? tag(value) : null;

  return (req, res, next) => {
    if (req.method === 'GET' && samples < 200 && now() < expires) {
      samples++;
      try {
        // Header entries are untrusted observations, even when they look valid.
        const forwarded = (req.get('x-forwarded-for') || '').split(',')
          .map(value => value.trim()).filter(Boolean);
        log('[proxy-diagnostic]', {
          sample: samples,
          peer: address(req.socket.remoteAddress),
          forwardedCount: forwarded.length,
          rightToLeft: forwarded.slice(-5).reverse().map(address),
          selected: address(req.ip),
          bucket: req.rateLimit?.key ? tag(req.rateLimit.key) : null,
          remaining: req.rateLimit?.remaining ?? null
        });
      } catch {
        // A diagnostic failure must never fail a health check.
      }
    }
    next();
  };
}

module.exports = { proxyDiagnostics };
