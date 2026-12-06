const dns = require('dns').promises;
const net = require('net');

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  return false;
}

function isPrivateIp(ip) {
  const normalized = String(ip || '').trim().toLowerCase();
  if (!normalized) return true;

  if (net.isIPv4(normalized)) {
    return isPrivateIPv4(normalized);
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) {
      return true;
    }
    if (normalized.startsWith('::ffff:')) {
      const mappedV4 = normalized.slice('::ffff:'.length);
      if (net.isIPv4(mappedV4)) {
        return isPrivateIPv4(mappedV4);
      }
    }
    return false;
  }

  return true;
}

/**
 * Validates that an external tool or MCP endpoint URL uses http(s) and does not
 * target loopback, link-local metadata, or private internal network addresses.
 */
async function validateExternalUrl(rawUrl, options = {}) {
  const allowLocalhost = options.allowLocalhost ?? process.env.ALLOW_LOCAL_TOOLS === 'true';

  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error('Endpoint URL is required');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid endpoint URL format');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http and https URLs are permitted for external tools');
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) {
    throw new Error('Endpoint URL must include a valid hostname');
  }

  if (!allowLocalhost) {
    if (
      BLOCKED_HOSTNAMES.has(hostname) ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.localhost')
    ) {
      throw new Error(`Blocked internal/private hostname: ${hostname}`);
    }

    if (net.isIP(hostname) && isPrivateIp(hostname)) {
      throw new Error(`Blocked private or loopback IP address: ${hostname}`);
    }

    try {
      const records = await dns.lookup(hostname, { all: true });
      for (const rec of records) {
        if (rec && rec.address && isPrivateIp(rec.address)) {
          throw new Error(`Endpoint hostname resolves to blocked private IP: ${rec.address}`);
        }
      }
    } catch (dnsErr) {
      if (dnsErr && /blocked private/i.test(dnsErr.message)) {
        throw dnsErr;
      }
      // Allow offline/mocked DNS environments when hostname itself already passed static checks
    }
  }

  return parsed.toString();
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Performs an HTTP(S) fetch with SSRF validation on the initial URL and every redirect hop,
 * stripping authorization headers if redirected to a different origin.
 */
async function safeExternalFetch(rawUrl, fetchOptions = {}, ssrfOptions = {}) {
  const { maxRedirects = 3, ...validateOpts } = ssrfOptions;
  let currentUrl = await validateExternalUrl(rawUrl, validateOpts);
  const initialOrigin = new URL(currentUrl).origin;

  let currentMethod = (fetchOptions.method || 'GET').toUpperCase();
  let currentBody = fetchOptions.body;
  let currentHeaders = fetchOptions.headers ? { ...fetchOptions.headers } : undefined;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await fetch(currentUrl, {
      ...fetchOptions,
      method: currentMethod,
      ...(currentBody !== undefined ? { body: currentBody } : {}),
      ...(currentHeaders ? { headers: currentHeaders } : {}),
      redirect: 'manual',
    });

    if (!REDIRECT_STATUSES.has(response.status)) {
      return response;
    }

    const location = response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('location')
      : null;
    if (!location) {
      return response;
    }
    if (hop === maxRedirects) {
      throw new Error(`Exceeded maximum external redirect hops (${maxRedirects})`);
    }

    const nextRawUrl = new URL(location, currentUrl).toString();
    currentUrl = await validateExternalUrl(nextRawUrl, validateOpts);

    // Prevent credential leakage across cross-origin redirects
    if (currentHeaders && new URL(currentUrl).origin !== initialOrigin) {
      const sanitizedHeaders = {};
      for (const [k, v] of Object.entries(currentHeaders)) {
        const lower = k.toLowerCase();
        if (lower === 'authorization' || lower === 'x-api-key' || lower === 'cookie') continue;
        sanitizedHeaders[k] = v;
      }
      currentHeaders = sanitizedHeaders;
    }

    if ([301, 302, 303].includes(response.status) && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
      currentMethod = 'GET';
      currentBody = undefined;
    }
  }

  throw new Error('Redirect resolution failed');
}

module.exports = {
  validateExternalUrl,
  safeExternalFetch,
  isPrivateIp,
};
