const request = require('supertest');
const nodemailer = require('nodemailer');
const app = require('../../src/app');
const User = require('../../src/models/User');

describe('Auth Endpoints (Integration Tests)', () => {
  const testUser = {
    name: 'Alice Founder',
    email: 'alice@example.com',
    password: 'Password123!',
  };

  test('POST /api/auth/register should create a new user and return JWT token', async () => {
    const res = await request(app).post('/api/auth/register').send(testUser);

    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty('token');
    expect(res.body).toHaveProperty('user');
    expect(res.body.user.name).toBe(testUser.name);
    expect(res.body.user.email).toBe(testUser.email);
    expect(res.body.user).not.toHaveProperty('password');

    // Verify persisted in DB
    const dbUser = await User.findOne({ email: testUser.email });
    expect(dbUser).not.toBeNull();
    expect(dbUser.password).not.toBe(testUser.password); // Bcrypt hashed
  });

  test('POST /api/auth/register should reject duplicate email with 409', async () => {
    await request(app).post('/api/auth/register').send(testUser);
    const res = await request(app).post('/api/auth/register').send(testUser);

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already exists/i);
  });

  test('POST /api/auth/register should reject passwords shorter than 8 characters with 400', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ ...testUser, email: 'short@example.com', password: '123' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at least 8 characters/i);
  });

  test('POST /api/auth/login should authenticate valid credentials and return JWT', async () => {
    await request(app).post('/api/auth/register').send(testUser);

    const res = await request(app).post('/api/auth/login').send({
      email: testUser.email,
      password: testUser.password,
    });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('token');
    expect(res.body.user.email).toBe(testUser.email);
  });

  test('POST /api/auth/login should reject incorrect password with 401', async () => {
    await request(app).post('/api/auth/register').send(testUser);

    const res = await request(app).post('/api/auth/login').send({
      email: testUser.email,
      password: 'WrongPassword!',
    });

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/invalid email or password/i);
  });

  test('GET /api/auth/me should return current user when valid JWT Bearer provided', async () => {
    const regRes = await request(app).post('/api/auth/register').send(testUser);
    const token = regRes.body.token;

    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(testUser.email);
    expect(res.body.user.name).toBe(testUser.name);
  });

  test('GET /api/auth/me should return 401 when token is missing or invalid', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);

    const badRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(badRes.status).toBe(401);
  });

  test('GET /api/auth/me should return 401 and NOT recreate a deleted user with default password', async () => {
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Ephemeral User',
      email: 'stale@example.com',
      password: 'CustomSecret99!',
    });
    const token = regRes.body.token;
    await User.deleteOne({ email: 'stale@example.com' });

    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);

    const recreated = await User.findOne({ email: 'stale@example.com' });
    expect(recreated).toBeNull();
  });

  test('POST /api/auth/register & login normalize email whitespace and casing cleanly', async () => {
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Mixed Case',
      email: '  Mixed.Case@Example.COM  ',
      password: 'StrongPassword123',
    });
    expect(regRes.status).toBe(201);
    expect(regRes.body.user.email).toBe('mixed.case@example.com');

    const dupRes = await request(app).post('/api/auth/register').send({
      name: 'Duplicate',
      email: 'MIXED.CASE@example.com',
      password: 'AnotherPassword123',
    });
    expect(dupRes.status).toBe(409);

    const loginRes = await request(app).post('/api/auth/login').send({
      email: '  MIXED.case@EXAMPLE.com ',
      password: 'StrongPassword123',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body).toHaveProperty('token');
  });

  test('POST /api/auth/forgot-password and /reset-password reset password cleanly', async () => {
    await request(app).post('/api/auth/register').send(testUser);

    const unknownRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'nobody@example.com' });
    expect(unknownRes.status).toBe(404);

    const forgotRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: testUser.email.toUpperCase() });
    expect(forgotRes.status).toBe(200);
    expect(forgotRes.body.delivery).toBe('in_app');
    expect(typeof forgotRes.body.resetToken).toBe('string');
    expect(forgotRes.body.resetToken).toMatch(/^\d{6}$/);

    const badResetRes = await request(app)
      .post('/api/auth/reset-password')
      .send({
        email: testUser.email,
        token: 'wrong_reset_token',
        newPassword: 'BrandNewPassword1!',
      });
    expect(badResetRes.status).toBe(400);

    const resetRes = await request(app)
      .post('/api/auth/reset-password')
      .send({
        email: testUser.email,
        token: forgotRes.body.resetToken,
        newPassword: 'BrandNewPassword1!',
      });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body).toHaveProperty('token');
    expect(resetRes.body.user).not.toHaveProperty('resetPasswordTokenHash');

    // Old password no longer works; new password authenticates cleanly
    const oldLoginRes = await request(app).post('/api/auth/login').send({
      email: testUser.email,
      password: testUser.password,
    });
    expect(oldLoginRes.status).toBe(401);

    const newLoginRes = await request(app).post('/api/auth/login').send({
      email: testUser.email,
      password: 'BrandNewPassword1!',
    });
    expect(newLoginRes.status).toBe(200);

    // Single-use reset token cannot be replayed
    const replayRes = await request(app)
      .post('/api/auth/reset-password')
      .send({
        email: testUser.email,
        token: forgotRes.body.resetToken,
        newPassword: 'AnotherPassword2!',
      });
    expect(replayRes.status).toBe(400);
  });

  test('POST /api/auth/otp/request and /otp/verify authenticate with 6-digit OTP and enforce brute-force limit', async () => {
    await request(app).post('/api/auth/register').send(testUser);

    const statusRes = await request(app).get('/api/auth/email-status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body).toHaveProperty('configured', false);

    const reqRes = await request(app)
      .post('/api/auth/otp/request')
      .send({ email: testUser.email.toUpperCase() });
    expect(reqRes.status).toBe(200);
    expect(reqRes.body.delivery).toBe('in_app');
    expect(reqRes.body.otp).toMatch(/^\d{6}$/);

    // Wrong OTP should fail with 401
    const badVerify = await request(app)
      .post('/api/auth/otp/verify')
      .send({ email: testUser.email, otp: '000000' });
    expect(badVerify.status).toBe(401);

    // Correct OTP should issue JWT and clear OTP hash
    const goodVerify = await request(app)
      .post('/api/auth/otp/verify')
      .send({ email: testUser.email, otp: reqRes.body.otp });
    expect(goodVerify.status).toBe(200);
    expect(goodVerify.body).toHaveProperty('token');
    expect(goodVerify.body.user.email).toBe(testUser.email);
    expect(goodVerify.body.user).not.toHaveProperty('loginOtpHash');

    // Replay of used OTP should fail
    const replayVerify = await request(app)
      .post('/api/auth/otp/verify')
      .send({ email: testUser.email, otp: reqRes.body.otp });
    expect(replayVerify.status).toBe(401);

    // Brute-force lock after 5 failed attempts
    const req2 = await request(app).post('/api/auth/otp/request').send({ email: testUser.email });
    for (let i = 0; i < 5; i += 1) {
      await request(app).post('/api/auth/otp/verify').send({ email: testUser.email, otp: '111111' });
    }
    const lockedVerify = await request(app)
      .post('/api/auth/otp/verify')
      .send({ email: testUser.email, otp: req2.body.otp });
    expect(lockedVerify.status).toBe(401);
  });

  test('Gmail SMTP transport delivers forgot-password and login OTP emails without leaking codes in HTTP responses', async () => {
    await request(app).post('/api/auth/register').send(testUser);

    const sentEmails = [];
    const createTransportSpy = jest.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: jest.fn(async (mailOptions) => {
        sentEmails.push(mailOptions);
        return { messageId: '<mock-gmail-msg@gmail.com>' };
      }),
    });

    process.env.GMAIL_USER = 'forgeai.sender@gmail.com';
    process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';

    try {
      const statusRes = await request(app).get('/api/auth/email-status');
      expect(statusRes.status).toBe(200);
      expect(statusRes.body).toEqual({ configured: true, provider: 'gmail' });

      const otpRes = await request(app)
        .post('/api/auth/otp/request')
        .send({ email: testUser.email });
      expect(otpRes.status).toBe(200);
      expect(otpRes.body.delivery).toBe('email');
      expect(otpRes.body.provider).toBe('gmail');
      expect(otpRes.body.otp).toBeUndefined();

      const forgotRes = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: testUser.email });
      expect(forgotRes.status).toBe(200);
      expect(forgotRes.body.delivery).toBe('email');
      expect(forgotRes.body.provider).toBe('gmail');
      expect(forgotRes.body.resetToken).toBeUndefined();

      expect(createTransportSpy).toHaveBeenCalledWith({
        service: 'gmail',
        auth: {
          user: 'forgeai.sender@gmail.com',
          pass: 'abcdefghijklmnop',
        },
      });
      expect(sentEmails).toHaveLength(2);
      expect(sentEmails[0].to).toBe(testUser.email);
      expect(sentEmails[0].subject).toMatch(/One-Time Login Code/i);
      expect(sentEmails[1].subject).toMatch(/Password Reset Code/i);

      // Extract 6-digit OTP from sent email text and verify login succeeds
      const otpMatch = sentEmails[0].text.match(/\b(\d{6})\b/);
      expect(otpMatch).not.toBeNull();

      const verifyRes = await request(app)
        .post('/api/auth/otp/verify')
        .send({ email: testUser.email, otp: otpMatch[1] });
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body).toHaveProperty('token');
    } finally {
      delete process.env.GMAIL_USER;
      delete process.env.GMAIL_APP_PASSWORD;
      createTransportSpy.mockRestore();
    }
  });

  test('Dynamic multi-account email delivery sends separate OTP and reset emails to each user account', async () => {
    await request(app).post('/api/auth/register').send({
      name: 'User One',
      email: 'user.one@gmail.com',
      password: 'Password123!',
    });
    await request(app).post('/api/auth/register').send({
      name: 'User Two',
      email: 'user.two@gmail.com',
      password: 'Password123!',
    });

    const sentEmails = [];
    const createTransportSpy = jest.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: jest.fn(async (mailOptions) => {
        sentEmails.push(mailOptions);
        return { messageId: `<msg-${sentEmails.length}@gmail.com>` };
      }),
    });

    process.env.GMAIL_USER = 'forgeai.sender@gmail.com';
    process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';

    try {
      await request(app).post('/api/auth/otp/request').send({ email: 'user.one@gmail.com' });
      await request(app).post('/api/auth/otp/request').send({ email: 'user.two@gmail.com' });

      expect(sentEmails).toHaveLength(2);
      expect(sentEmails[0].to).toBe('user.one@gmail.com');
      expect(sentEmails[1].to).toBe('user.two@gmail.com');

      const otpOne = sentEmails[0].text.match(/\b(\d{6})\b/)[1];
      const otpTwo = sentEmails[1].text.match(/\b(\d{6})\b/)[1];

      // Cross-account OTP must be rejected
      const crossAttempt = await request(app)
        .post('/api/auth/otp/verify')
        .send({ email: 'user.two@gmail.com', otp: otpOne });
      expect(crossAttempt.status).toBe(401);

      // Each user signs in with their own OTP
      const loginOne = await request(app)
        .post('/api/auth/otp/verify')
        .send({ email: 'user.one@gmail.com', otp: otpOne });
      expect(loginOne.status).toBe(200);
      expect(loginOne.body.user.email).toBe('user.one@gmail.com');

      const loginTwo = await request(app)
        .post('/api/auth/otp/verify')
        .send({ email: 'user.two@gmail.com', otp: otpTwo });
      expect(loginTwo.status).toBe(200);
      expect(loginTwo.body.user.email).toBe('user.two@gmail.com');
    } finally {
      delete process.env.GMAIL_USER;
      delete process.env.GMAIL_APP_PASSWORD;
      createTransportSpy.mockRestore();
    }
  });

  it('rejects disposable/temp-mail domains on POST /api/auth/register', async () => {
    for (const domain of ['tempmail.com', 'yopmail.com', 'mailinator.com']) {
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Temp User',
          email: `spammer@${domain}`,
          password: 'password123',
        });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/disposable|temporary/i);
    }
  });

  it('verifies DNS MX records when checkDnsMx is enabled', async () => {
    const dns = require('dns').promises;
    const { verifyEmailDomain } = require('../../src/utils/emailValidator');

    const resolveMxSpy = jest.spyOn(dns, 'resolveMx');
    try {
      resolveMxSpy.mockRejectedValueOnce(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }));
      const badDomain = await verifyEmailDomain('user@faltu-nonexistent-12345.com', { checkDnsMx: true });
      expect(badDomain.valid).toBe(false);
      expect(badDomain.reason).toMatch(/cannot receive emails|invalid/i);

      resolveMxSpy.mockResolvedValueOnce([{ exchange: 'gmail-smtp-in.l.google.com', priority: 5 }]);
      const goodDomain = await verifyEmailDomain('realuser@gmail.com', { checkDnsMx: true });
      expect(goodDomain.valid).toBe(true);
      expect(goodDomain.mxCount).toBe(1);
    } finally {
      resolveMxSpy.mockRestore();
    }
  });

  it('requires JWT_SECRET in production and blocks in_app OTP exposure outside test mode', async () => {
    const { getJwtSecret } = require('../../src/utils/jwtConfig');
    const prevNodeEnv = process.env.NODE_ENV;
    const prevJwt = process.env.JWT_SECRET;
    try {
      delete process.env.JWT_SECRET;
      process.env.NODE_ENV = 'production';
      expect(() => getJwtSecret()).toThrow(/JWT_SECRET environment variable is strictly required/i);

      const otpRes = await request(app)
        .post('/api/auth/otp/request')
        .send({ email: 'production.user@gmail.com' });
      expect(otpRes.status).toBe(503);
      expect(otpRes.body.otp).toBeUndefined();
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevJwt !== undefined) process.env.JWT_SECRET = prevJwt;
      else delete process.env.JWT_SECRET;
    }
  });

  it('enforces sliding-window rate limiting (429) on repeated auth requests', async () => {
    for (let i = 0; i < 10; i += 1) {
      await request(app)
        .post('/api/auth/otp/request')
        .set('x-test-rate-limit', 'true')
        .send({ email: 'missing@gmail.com' });
    }
    const blockedRes = await request(app)
      .post('/api/auth/otp/request')
      .set('x-test-rate-limit', 'true')
      .send({ email: 'missing@gmail.com' });
    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body.error).toMatch(/too many/i);
  });
});

