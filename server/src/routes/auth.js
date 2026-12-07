const express = require('express');
const User = require('../models/User');
const { authenticateJWT } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { verifyEmailDomain } = require('../utils/emailValidator');
const emailService = require('../services/emailService');
const {
  getEmailProvider,
  sendPasswordResetEmail,
  sendLoginOtpEmail,
} = emailService;

const router = express.Router();

const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 25,
  message: 'Too many authentication attempts. Please try again in a few minutes.',
});
const otpRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  message: 'Too many verification code requests. Please wait before trying again.',
});

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const RESET_TTL_MINUTES = 15;
const OTP_TTL_MINUTES = 10;

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function formatUserResponse(user) {
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    createdAt: user.createdAt,
  };
}

async function findUserByEmail(normalizedEmail, extraSelect = '') {
  if (!normalizedEmail) return null;

  let query = User.findOne({ email: normalizedEmail });
  if (extraSelect) query = query.select(extraSelect);
  let user = await query;

  if (!user) {
    const escaped = normalizedEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let fallbackQuery = User.findOne({ email: new RegExp(`^${escaped}$`, 'i') });
    if (extraSelect) fallbackQuery = fallbackQuery.select(extraSelect);
    user = await fallbackQuery;
  }

  return user;
}

/**
 * @route   GET /api/auth/email-status
 * @desc    Reports whether an email delivery provider (e.g. Gmail SMTP) is configured
 * @access  Public
 */
router.get('/email-status', (req, res) => {
  const provider = getEmailProvider();
  return res.status(200).json({
    configured: provider !== 'in_app',
    provider,
  });
});

/**
 * @route   POST /api/auth/register
 * @desc    Register a new user account
 * @access  Public
 */
router.post('/register', authRateLimiter, async (req, res) => {
  try {
    const { name, email, password } = req.body || {};

    // Input validation
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Name is required' });
    }
    if (!email || typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ error: 'Email is required' });
    }
    if (!password || typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long' });
    }

    const normalizedEmail = normalizeEmail(email);

    const domainCheck = await verifyEmailDomain(normalizedEmail);
    if (!domainCheck.valid) {
      return res.status(400).json({ error: domainCheck.reason });
    }

    // Check if user already exists (case-insensitive)
    const existingUser = await findUserByEmail(normalizedEmail);
    if (existingUser) {
      return res.status(409).json({ error: 'An account with this email address already exists' });
    }

    const user = new User({
      name: name.trim(),
      email: normalizedEmail,
      password,
    });

    await user.save();

    const token = user.generateAuthToken();

    // Non-blocking Welcome email on account signup
    emailService
      .sendWelcomeEmail({ email: user.email, name: user.name })
      .catch((emailErr) => {
        console.warn('[Auth] Failed to send signup welcome email:', emailErr.message);
      });

    return res.status(201).json({
      message: 'Account registered successfully',
      token,
      user: formatUserResponse(user),
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: 'An account with this email address already exists' });
    }
    if (err.name === 'ValidationError') {
      const messages = Object.values(err.errors).map((e) => e.message);
      return res.status(400).json({ error: messages.join(', ') });
    }
    return res.status(500).json({ error: 'Server error during registration', details: err.message });
  }
});

/**
 * @route   POST /api/auth/login
 * @desc    Authenticate user & return JWT token
 * @access  Public
 */
router.post('/login', authRateLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!email || typeof email !== 'string' || !password || typeof password !== 'string') {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const normalizedEmail = normalizeEmail(email);

    // Find user including select: '+password'
    const user = await findUserByEmail(normalizedEmail, '+password');
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const token = user.generateAuthToken();

    // Non-blocking Sign-in notification email
    emailService
      .sendSignInNotificationEmail({
        email: user.email,
        name: user.name,
        method: 'Password',
        ip: req.ip || '',
      })
      .catch((emailErr) => {
        console.warn('[Auth] Failed to send sign-in notification email:', emailErr.message);
      });

    return res.status(200).json({
      message: 'Authentication successful',
      token,
      user: formatUserResponse(user),
    });
  } catch (err) {
    return res.status(500).json({ error: 'Server error during login', details: err.message });
  }
});

/**
 * @route   POST /api/auth/otp/request
 * @desc    Issue a 6-digit one-time login code and send via Google/Gmail SMTP (or active provider)
 * @access  Public
 */
router.post('/otp/request', otpRateLimiter, async (req, res) => {
  try {
    const normalizedEmail = normalizeEmail(req.body?.email);
    if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }

    const provider = getEmailProvider();
    const hasMailProvider = provider !== 'in_app';
    const allowInAppFallback =
      process.env.NODE_ENV === 'test' && process.env.REQUIRE_EMAIL_RESET_DELIVERY !== 'true';
    if (!hasMailProvider && !allowInAppFallback) {
      return res.status(503).json({
        error: 'Email OTP service is not configured on this server',
      });
    }

    const user = await findUserByEmail(normalizedEmail);
    if (!user) {
      if (hasMailProvider) {
        return res.status(200).json({
          message: 'If an account with that email exists, a 6-digit login code has been sent.',
          delivery: provider === 'webhook' ? 'webhook' : 'email',
          provider,
        });
      }
      return res.status(404).json({
        error: 'No account found with this email address. Please create an account.',
      });
    }

    const otp = user.createLoginOtp(OTP_TTL_MINUTES * 60 * 1000);
    await user.save({ validateBeforeSave: false });

    const result = await sendLoginOtpEmail({
      email: user.email,
      name: user.name,
      otp,
      expiresMinutes: OTP_TTL_MINUTES,
    });

    if (result.delivery === 'email' || result.delivery === 'webhook') {
      return res.status(200).json({
        message: 'If an account with that email exists, a 6-digit login code has been sent.',
        delivery: result.delivery,
        provider: result.provider,
        expiresInMinutes: OTP_TTL_MINUTES,
      });
    }

    return res.status(200).json({
      message: 'One-time login code generated. Use this code to sign in.',
      delivery: 'in_app',
      provider: 'in_app',
      otp,
      expiresInMinutes: OTP_TTL_MINUTES,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Server error while sending login OTP', details: err.message });
  }
});

/**
 * @route   POST /api/auth/otp/verify
 * @desc    Verify 6-digit email OTP and issue JWT token
 * @access  Public
 */
router.post('/otp/verify', authRateLimiter, async (req, res) => {
  try {
    const normalizedEmail = normalizeEmail(req.body?.email);
    const submittedOtp = typeof req.body?.otp === 'string'
      ? req.body.otp.trim()
      : typeof req.body?.code === 'string'
        ? req.body.code.trim()
        : '';

    if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }
    if (!submittedOtp) {
      return res.status(400).json({ error: '6-digit verification code is required' });
    }

    const user = await findUserByEmail(
      normalizedEmail,
      '+loginOtpHash +loginOtpExpiresAt +loginOtpAttempts'
    );

    if (!user || !user.verifyLoginOtp(submittedOtp)) {
      if (user && user.loginOtpHash) {
        const incremented = await User.findOneAndUpdate(
          { _id: user._id, loginOtpHash: { $exists: true, $ne: null } },
          { $inc: { loginOtpAttempts: 1 } },
          { new: true }
        ).select('+loginOtpAttempts');
        if (incremented && (incremented.loginOtpAttempts || 0) >= 5) {
          await User.updateOne(
            { _id: user._id },
            { $unset: { loginOtpHash: 1, loginOtpExpiresAt: 1 } }
          );
        }
      }
      return res.status(401).json({
        error: 'Invalid or expired one-time code. Please request a new code.',
      });
    }

    user.loginOtpHash = undefined;
    user.loginOtpExpiresAt = undefined;
    user.loginOtpAttempts = 0;
    await user.save({ validateBeforeSave: false });

    const token = user.generateAuthToken();

    // Non-blocking Sign-in notification email
    emailService
      .sendSignInNotificationEmail({
        email: user.email,
        name: user.name,
        method: 'One-Time Email Code',
        ip: req.ip || '',
      })
      .catch((emailErr) => {
        console.warn('[Auth] Failed to send OTP sign-in notification email:', emailErr.message);
      });

    return res.status(200).json({
      message: 'OTP login successful',
      token,
      user: formatUserResponse(user),
    });
  } catch (err) {
    return res.status(500).json({ error: 'Server error while verifying login OTP', details: err.message });
  }
});

/**
 * @route   POST /api/auth/forgot-password
 * @desc    Issue a time-limited password reset code for an account
 * @access  Public
 */
router.post('/forgot-password', otpRateLimiter, async (req, res) => {
  try {
    const normalizedEmail = normalizeEmail(req.body?.email);
    if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }

    const provider = getEmailProvider();
    const hasMailProvider = provider !== 'in_app';
    const allowInAppFallback =
      process.env.NODE_ENV === 'test' && process.env.REQUIRE_EMAIL_RESET_DELIVERY !== 'true';
    if (!hasMailProvider && !allowInAppFallback) {
      return res.status(503).json({
        error:
          'Email service is not configured. Add GMAIL_USER and GMAIL_APP_PASSWORD in server/.env to send verification codes to email.',
      });
    }

    const user = await findUserByEmail(normalizedEmail);
    if (!user) {
      if (hasMailProvider) {
        return res.status(200).json({
          message: 'If an account with that email exists, reset instructions have been sent.',
          delivery: provider === 'webhook' ? 'webhook' : 'email',
          provider,
        });
      }
      return res.status(404).json({
        error: 'No account found with this email address. Please create an account.',
      });
    }

    const resetToken = user.createPasswordResetToken(RESET_TTL_MINUTES * 60 * 1000);
    await user.save({ validateBeforeSave: false });

    const result = await sendPasswordResetEmail({
      email: user.email,
      name: user.name,
      resetToken,
      expiresMinutes: RESET_TTL_MINUTES,
    });

    if (result.delivery === 'email' || result.delivery === 'webhook') {
      return res.status(200).json({
        message: 'If an account with that email exists, reset instructions have been sent.',
        delivery: result.delivery,
        provider: result.provider,
      });
    }

    return res.status(200).json({
      message: 'Verification code generated. Use this code to set your new password.',
      delivery: 'in_app',
      provider: 'in_app',
      resetToken,
      expiresInMinutes: RESET_TTL_MINUTES,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Server error while starting password reset', details: err.message });
  }
});

/**
 * @route   POST /api/auth/reset-password
 * @desc    Verify reset code, update password, and issue a fresh JWT
 * @access  Public
 */
router.post('/reset-password', authRateLimiter, async (req, res) => {
  try {
    const normalizedEmail = normalizeEmail(req.body?.email);
    const submittedToken = typeof req.body?.token === 'string'
      ? req.body.token.trim()
      : typeof req.body?.resetToken === 'string'
        ? req.body.resetToken.trim()
        : '';
    const nextPassword = typeof req.body?.newPassword === 'string'
      ? req.body.newPassword
      : typeof req.body?.password === 'string'
        ? req.body.password
        : '';

    if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }
    if (!submittedToken) {
      return res.status(400).json({ error: 'Reset verification code is required' });
    }
    if (!nextPassword || nextPassword.length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters long' });
    }

    const user = await findUserByEmail(
      normalizedEmail,
      '+password +resetPasswordTokenHash +resetPasswordExpiresAt +resetPasswordAttempts'
    );

    if (!user || !user.verifyPasswordResetToken(submittedToken)) {
      if (user && user.resetPasswordTokenHash) {
        const incremented = await User.findOneAndUpdate(
          { _id: user._id, resetPasswordTokenHash: { $exists: true, $ne: null } },
          { $inc: { resetPasswordAttempts: 1 } },
          { new: true }
        ).select('+resetPasswordAttempts');
        if (incremented && (incremented.resetPasswordAttempts || 0) >= 5) {
          await User.updateOne(
            { _id: user._id },
            { $unset: { resetPasswordTokenHash: 1, resetPasswordExpiresAt: 1 } }
          );
        }
      }
      return res.status(400).json({
        error: 'Invalid or expired reset code. Please request a new one.',
      });
    }

    user.password = nextPassword;
    user.resetPasswordTokenHash = undefined;
    user.resetPasswordExpiresAt = undefined;
    user.resetPasswordAttempts = 0;
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    const token = user.generateAuthToken();

    return res.status(200).json({
      message: 'Password reset successful',
      token,
      user: formatUserResponse(user),
    });
  } catch (err) {
    if (err.name === 'ValidationError') {
      const messages = Object.values(err.errors).map((e) => e.message);
      return res.status(400).json({ error: messages.join(', ') });
    }
    return res.status(500).json({ error: 'Server error while resetting password', details: err.message });
  }
});

/**
 * @route   GET /api/auth/me
 * @desc    Get currently authenticated user profile
 * @access  Private (JWT)
 */
router.get('/me', authenticateJWT, async (req, res) => {
  return res.status(200).json({
    user: formatUserResponse(req.user),
  });
});

module.exports = router;
