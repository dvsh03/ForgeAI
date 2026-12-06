/**
 * Centralized JWT secret configuration.
 * Fails fast in production if JWT_SECRET is not explicitly configured.
 */
function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('JWT_SECRET environment variable is strictly required in production');
    }
    return 'forgeai_jwt_secret_dev_key_fallback';
  }
  return secret;
}

module.exports = { getJwtSecret };
