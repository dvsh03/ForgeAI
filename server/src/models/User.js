const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

function hashResetToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      maxlength: [100, 'Name cannot exceed 100 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [
        /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/,
        'Please provide a valid email address',
      ],
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [8, 'Password must be at least 8 characters'],
      select: false, // Don't return password by default in queries
    },
    resetPasswordTokenHash: {
      type: String,
      select: false,
    },
    resetPasswordExpiresAt: {
      type: Date,
      select: false,
    },
    resetPasswordAttempts: {
      type: Number,
      default: 0,
      select: false,
    },
    tokenVersion: {
      type: Number,
      default: 0,
    },
    loginOtpHash: {
      type: String,
      select: false,
    },
    loginOtpExpiresAt: {
      type: Date,
      select: false,
    },
    loginOtpAttempts: {
      type: Number,
      default: 0,
      select: false,
    },
  },
  {
    timestamps: true,
  }
);

// Hash password before saving
userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  try {
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (err) {
    next(err);
  }
});

// Compare password
userSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

// Issue a single-use 6-digit password reset code (stores SHA-256 hash + expiry)
userSchema.methods.createPasswordResetToken = function (ttlMs = 15 * 60 * 1000) {
  const rawToken = String(crypto.randomInt(100000, 1000000));
  this.resetPasswordTokenHash = hashResetToken(rawToken);
  this.resetPasswordExpiresAt = new Date(Date.now() + ttlMs);
  this.resetPasswordAttempts = 0;
  return rawToken;
};

// Verify a candidate reset token in constant time and ensure it has not expired
userSchema.methods.verifyPasswordResetToken = function (candidateToken) {
  if (!candidateToken || !this.resetPasswordTokenHash || !this.resetPasswordExpiresAt) {
    return false;
  }
  if ((this.resetPasswordAttempts || 0) >= 5) {
    return false;
  }
  if (new Date(this.resetPasswordExpiresAt).getTime() <= Date.now()) {
    return false;
  }
  const candidateDigest = Buffer.from(hashResetToken(String(candidateToken).trim()), 'utf8');
  const storedDigest = Buffer.from(this.resetPasswordTokenHash, 'utf8');
  if (candidateDigest.length !== storedDigest.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidateDigest, storedDigest);
};

// Issue a single-use 6-digit login OTP (stores SHA-256 hash + expiry)
userSchema.methods.createLoginOtp = function (ttlMs = 10 * 60 * 1000) {
  const otp = String(crypto.randomInt(100000, 1000000));
  this.loginOtpHash = hashResetToken(otp);
  this.loginOtpExpiresAt = new Date(Date.now() + ttlMs);
  this.loginOtpAttempts = 0;
  return otp;
};

// Verify a candidate 6-digit login OTP in constant time with brute-force attempt guard
userSchema.methods.verifyLoginOtp = function (candidateOtp) {
  if (!candidateOtp || !this.loginOtpHash || !this.loginOtpExpiresAt) {
    return false;
  }
  if ((this.loginOtpAttempts || 0) >= 5) {
    return false;
  }
  if (new Date(this.loginOtpExpiresAt).getTime() <= Date.now()) {
    return false;
  }
  const candidateDigest = Buffer.from(hashResetToken(String(candidateOtp).trim()), 'utf8');
  const storedDigest = Buffer.from(this.loginOtpHash, 'utf8');
  if (candidateDigest.length !== storedDigest.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidateDigest, storedDigest);
};

const { getJwtSecret } = require('../utils/jwtConfig');

// Generate JWT token
userSchema.methods.generateAuthToken = function () {
  const secret = getJwtSecret();
  const expiresIn = process.env.JWT_EXPIRES_IN || '7d';

  return jwt.sign(
    {
      id: this._id.toString(),
      email: this.email,
      name: this.name,
      tokenVersion: this.tokenVersion || 0,
    },
    secret,
    { expiresIn }
  );
};

// Clean object representation
userSchema.methods.toJSON = function () {
  const obj = this.toObject();
  delete obj.password;
  delete obj.resetPasswordTokenHash;
  delete obj.resetPasswordExpiresAt;
  delete obj.resetPasswordAttempts;
  delete obj.loginOtpHash;
  delete obj.loginOtpExpiresAt;
  delete obj.loginOtpAttempts;
  return obj;
};

const User = mongoose.model('User', userSchema);
module.exports = User;

