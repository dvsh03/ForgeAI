const request = require('supertest');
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
    expect(forgotRes.body.resetToken.length).toBeGreaterThanOrEqual(16);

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
});

