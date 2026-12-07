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

function hexGroupsToIPv4(highHex, lowHex) {
  const hi = parseInt(highHex, 16);
  const lo = parseInt(lowHex, 16);
  if (!Number.isInteger(hi) || !Number.isInteger(lo) || hi < 0 || hi > 0xffff || lo < 0 || lo > 0xffff) {
    return null;
  }
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function expandIPv6Groups(addr) {
  const withoutZone = addr.split('%')[0];
  const halves = withoutZone.split('::');
  if (halves.length > 2) return null;

  const parseSide = (side) => {
    if (!side) return [];
    const parts = side.split(':');
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) return null;
      if (part.includes('.')) {
        if (i !== parts.length - 1 || !net.isIPv4(part)) return null;
        const octets = part.split('.').map(Number);
        out.push(((octets[0] << 8) | octets[1]).toString(16).padStart(4, '0'));
        out.push(((octets[2] << 8) | octets[3]).toString(16).padStart(4, '0'));
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
        out.push(part.toLowerCase().padStart(4, '0'));
      }
    }
    return out;
  };

  const left = parseSide(halves[0]);
  const right = halves.length === 2 ? parseSide(halves[1]) : [];
  if (!left || !right) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array(missing).fill('0000'), ...right];
}

function isPrivateIp(ip) {
  const raw = String(ip || '').trim().toLowerCase().split('%')[0];
  if (!raw) return true;

  if (net.isIPv4(raw)) {
    return isPrivateIPv4(raw);
  }

  if (net.isIPv6(raw)) {
    const groups = expandIPv6Groups(raw);
    if (!groups) return true;

    const joined = groups.join(':');
    // Unspecified (::) or Loopback (::1)
    if (joined === '0000:0000:0000:0000:0000:0000:0000:0000') return true;
    if (joined === '0000:0000:0000:0000:0000:0000:0000:0001') return true;

    const firstWord = parseInt(groups[0], 16);
    // Unique local fc00::/7, Link-local fe80::/10, Multicast ff00::/8
    if ((firstWord & 0xfe00) === 0xfc00) return true;
    if ((firstWord & 0xffc0) === 0xfe80) return true;
    if ((firstWord & 0xff00) === 0xff00) return true;

    const isZeroPrefix6 = groups.slice(0, 6).every((g) => g === '0000');
    const isV4Mapped = groups.slice(0, 5).every((g) => g === '0000') && groups[5] === 'ffff';
    const isNat64 =
      groups[0] === '0064' &&
      groups[1] === 'ff9b' &&
      groups.slice(2, 6).every((g) => g === '0000');

    if (isV4Mapped || isZeroPrefix6 || isNat64) {
      const embeddedV4 = hexGroupsToIPv4(groups[6], groups[7]);
      if (!embeddedV4 || isPrivateIPv4(embeddedV4)) {
        return true;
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

    if (!net.isIP(hostname)) {
      try {
        const records = await dns.lookup(hostname, { all: true });
        if (!Array.isArray(records) || records.length === 0) {
          throw new Error(`DNS resolution failed for external endpoint: ${hostname}`);
        }
        for (const rec of records) {
          if (rec && rec.address && isPrivateIp(rec.address)) {
            throw new Error(`Endpoint hostname resolves to blocked private IP: ${rec.address}`);
          }
        }
      } catch (dnsErr) {
        if (dnsErr && /blocked private/i.test(dnsErr.message)) {
          throw dnsErr;
        }
        if (process.env.NODE_ENV !== 'test') {
          throw new Error(`DNS resolution failed for external endpoint: ${hostname}`);
        }
      }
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
  const { maxRedirects = 3, sensitiveHeaders = [], ...validateOpts } = ssrfOptions;
  let currentUrl = await validateExternalUrl(rawUrl, validateOpts);
  const initialOrigin = new URL(currentUrl).origin;
  const blockedCrossOriginHeaders = new Set([
    'authorization',
    'proxy-authorization',
    'x-api-key',
    'x-goog-api-key',
    'x-auth-token',
    'cookie',
    ...sensitiveHeaders.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean),
  ]);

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
    // Never propagate allowLocalhost across redirect hops
    currentUrl = await validateExternalUrl(nextRawUrl, { ...validateOpts, allowLocalhost: false });

    // Prevent credential leakage across cross-origin redirects
    if (currentHeaders && new URL(currentUrl).origin !== initialOrigin) {
      const sanitizedHeaders = {};
      for (const [k, v] of Object.entries(currentHeaders)) {
        const lower = k.toLowerCase();
        if (blockedCrossOriginHeaders.has(lower)) continue;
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

/**
 * Reads a fetch Response body up to `maxBytes` so large external payloads cannot exhaust memory.
 * Falls back to `response.text()` in mocked environments without a ReadableStream body.
 */
async function readBoundedText(response, maxBytes = 512 * 1024) {
  if (!response) return '';
  const contentLenHeader =
    response.headers && typeof response.headers.get === 'function'
      ? Number(response.headers.get('content-length'))
      : NaN;
  if (Number.isFinite(contentLenHeader) && contentLenHeader > maxBytes * 4) {
    // Still safely read up to maxBytes if streaming is available, otherwise cap after text()
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const remaining = maxBytes - totalBytes;
          if (remaining <= 0) break;
          if (value.byteLength > remaining) {
            chunks.push(value.subarray(0, remaining));
            totalBytes += remaining;
            break;
          }
          chunks.push(value);
          totalBytes += value.byteLength;
        }
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(merged);
  }

  const fullText = await response.text();
  return typeof fullText === 'string' && fullText.length > maxBytes
    ? fullText.slice(0, maxBytes)
    : fullText;
}

function redactSecretsFromText(rawText, extraSecrets = []) {
  let clean = String(rawText || '');
  for (const s of extraSecrets) {
    if (s && typeof s === 'string' && s.length >= 4) {
      clean = clean.split(s).join('[REDACTED]');
    }
  }
  return clean
    .replace(/(gsk_|AIzaSy|sk-ant-|sk-proj-|sk-or-|sk-|ghp_|xoxb-|fgk_)[A-Za-z0-9._-]+/gi, '[REDACTED]')
    .replace(/(bearer\s+|token\s+|authorization:\s*)[A-Za-z0-9._+/=-]+/gi, '$1[REDACTED]')
    .replace(/mongodb(\+srv)?:\/\/[^\s"'<>]+/gi, 'mongodb://[REDACTED]');
}

module.exports = {
  validateExternalUrl,
  safeExternalFetch,
  readBoundedText,
  redactSecretsFromText,
  isPrivateIp,
};
