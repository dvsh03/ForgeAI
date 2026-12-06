const dns = require('dns').promises;

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com',
  'tempmail.com',
  'temp-mail.org',
  'temp-mail.io',
  'guerrillamail.com',
  'guerrillamailblock.com',
  'sharklasers.com',
  'grr.la',
  'yopmail.com',
  'yopmail.fr',
  '10minutemail.com',
  '10minutemail.net',
  'throwawaymail.com',
  'fakeinbox.com',
  'trashmail.com',
  'trashmail.net',
  'getnada.com',
  'nada.email',
  'dispostable.com',
  'maildrop.cc',
  'mohmal.com',
  'mintemail.com',
  'tempmailo.com',
  'emailondeck.com',
  'mailnesia.com',
  'burnermail.io',
  'mailcatch.com',
  'moakt.com',
  'mytemp.email',
  'faltu.com',
  'fake.com',
  'invalid',
  'test.invalid',
  'example.invalid',
]);

function isDisposableDomain(domain) {
  const normalized = String(domain || '').trim().toLowerCase();
  if (!normalized) return true;
  if (DISPOSABLE_DOMAINS.has(normalized)) return true;
  for (const blocked of DISPOSABLE_DOMAINS) {
    if (normalized.endsWith(`.${blocked}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Validates email format, blocks disposable/temp-mail domains, and verifies via DNS MX
 * that the domain can actually receive mail.
 */
async function verifyEmailDomain(
  email,
  { checkDnsMx = process.env.NODE_ENV !== 'test' && process.env.SKIP_EMAIL_MX_CHECK !== 'true' } = {}
) {
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalized || !EMAIL_REGEX.test(normalized)) {
    return { valid: false, reason: 'Please provide a valid email address' };
  }

  const domain = normalized.split('@')[1];
  if (!domain || isDisposableDomain(domain)) {
    return {
      valid: false,
      reason: 'Temporary or disposable email addresses are not allowed. Please use a real email address.',
    };
  }

  if (!checkDnsMx) {
    return { valid: true, domain };
  }

  try {
    const mxRecords = await Promise.race([
      dns.resolveMx(domain),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DNS_MX_TIMEOUT')), 4000)),
    ]);

    if (!Array.isArray(mxRecords) || mxRecords.length === 0) {
      return {
        valid: false,
        reason: `The email domain "${domain}" cannot receive emails. Please use a real email account (e.g. Gmail or Outlook).`,
      };
    }

    return { valid: true, domain, mxCount: mxRecords.length };
  } catch (err) {
    const code = err && err.code;
    if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'NXDOMAIN' || code === 'EBADNAME') {
      return {
        valid: false,
        reason: `The email domain "${domain}" does not exist or cannot receive emails. Please use a verified email provider.`,
      };
    }

    // Do not break legitimate registrations if DNS itself experiences a transient network outage
    console.warn(`[EmailValidator] Transient DNS MX check skipped for "${domain}":`, err.message);
    return { valid: true, domain, skippedTransientDns: true };
  }
}

module.exports = {
  verifyEmailDomain,
  isDisposableDomain,
  DISPOSABLE_DOMAINS,
};
