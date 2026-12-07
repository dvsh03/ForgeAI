/**
 * Zero-dependency in-memory sliding-window rate limiter for Express routes.
 */
function createRateLimiter({ windowMs = 15 * 60 * 1000, maxRequests = 20, message = 'Too many requests, please try again later.' } = {}) {
  const buckets = new Map();

  // Periodic cleanup to avoid unbounded memory growth
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of buckets.entries()) {
      const valid = timestamps.filter((ts) => now - ts < windowMs);
      if (valid.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, valid);
      }
    }
  }, Math.min(windowMs, 5 * 60 * 1000));
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  return function rateLimitMiddleware(req, res, next) {
    // Allow integration tests to run uninterrupted unless explicitly testing rate limits
    if (process.env.NODE_ENV === 'test' && req.headers['x-test-rate-limit'] !== 'true') {
      return next();
    }

    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const normalizedPath = `${req.baseUrl || ''}${req.path || ''}`.toLowerCase().replace(/\/+$/, '') || '/';
    const key = `${clientIp}:${normalizedPath}`;
    const now = Date.now();
    const recent = (buckets.get(key) || []).filter((ts) => now - ts < windowMs);

    if (recent.length >= maxRequests) {
      return res.status(429).json({ error: message });
    }

    recent.push(now);
    buckets.set(key, recent);
    return next();
  };
}

module.exports = { createRateLimiter };
