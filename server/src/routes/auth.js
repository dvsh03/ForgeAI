const express = require('express');
const User = require('../models/User');
const { authenticateJWT } = require('../middleware/auth');

const router = express.Router();

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const RESET_TTL_MINUTES = 15;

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

async function deliverResetCode({ email, name, resetToken, expiresMinutes }) {
  if (process.env.RESEND_API_KEY) {
    const from = process.env.EMAIL_FROM || 'Forge AI <onboarding@resend.dev>';
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [email],
        subject: 'Forge AI — Password Reset Code',
        text: `Hi ${name || 'there'},\n\nUse this code to reset your Forge AI password (valid for ${expiresMinutes} minutes):\n\n${resetToken}\n\nIf you did not request this reset, you can safely ignore this email.`,
      }),
    });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      throw new Error(`Email delivery failed (${res.status}): ${bodyText}`);
    }
    return 'email';
  }

  if (process.env.EMAIL_WEBHOOK_URL) {
    const res = await fetch(process.env.EMAIL_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, name, resetToken, expiresMinutes }),
    });
    if (!res.ok) {
      throw new Error(`Email webhook failed (${res.status})`);
    }
    return 'webhook';
  }

  return 'in_app';
}

/**
 * @route   POST /api/auth/register
 * @desc    Register a new user account
 * @access  Public
 */
router.post('/register', async (req, res) => {
  try {
    const { name, email, password } = req.body;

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
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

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
 * @route   POST /api/auth/forgot-password
 * @desc    Issue a time-limited password reset code for an account
 * @access  Public
 */
router.post('/forgot-password', async (req, res) => {
  try {
    const normalizedEmail = normalizeEmail(req.body?.email);
    if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }

    const hasMailProvider = Boolean(process.env.RESEND_API_KEY || process.env.EMAIL_WEBHOOK_URL);
    if (!hasMailProvider && process.env.REQUIRE_EMAIL_RESET_DELIVERY === 'true') {
      return res.status(503).json({
        error: 'Password reset email service is not configured on this server',
      });
    }

    const user = await findUserByEmail(normalizedEmail);
    if (!user) {
      if (hasMailProvider) {
        return res.status(200).json({
          message: 'If an account with that email exists, reset instructions have been sent.',
          delivery: process.env.RESEND_API_KEY ? 'email' : 'webhook',
        });
      }
      return res.status(404).json({
        error: 'No account found with this email address. Please create an account.',
      });
    }

    const resetToken = user.createPasswordResetToken(RESET_TTL_MINUTES * 60 * 1000);
    await user.save({ validateBeforeSave: false });

    const delivery = await deliverResetCode({
      email: user.email,
      name: user.name,
      resetToken,
      expiresMinutes: RESET_TTL_MINUTES,
    });

    if (delivery === 'email' || delivery === 'webhook') {
      return res.status(200).json({
        message: 'If an account with that email exists, reset instructions have been sent.',
        delivery,
      });
    }

    return res.status(200).json({
      message: 'Verification code generated. Use this code to set your new password.',
      delivery: 'in_app',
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
router.post('/reset-password', async (req, res) => {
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
      '+password +resetPasswordTokenHash +resetPasswordExpiresAt'
    );

    if (!user || !user.verifyPasswordResetToken(submittedToken)) {
      return res.status(400).json({
        error: 'Invalid or expired reset code. Please request a new one.',
      });
    }

    user.password = nextPassword;
    user.resetPasswordTokenHash = undefined;
    user.resetPasswordExpiresAt = undefined;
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

