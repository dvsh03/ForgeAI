const request = require('supertest');
const app = require('../../src/app');

describe('Dev 1 QA: Auth, Vault, Tenant Isolation & Upload Signing Verification', () => {
  let userA, tokenA, companyAId, issueAId;
  let userB, tokenB, companyBId;
  let prevCloudName, prevCloudKey, prevCloudSecret;

  beforeAll(() => {
    prevCloudName = process.env.CLOUDINARY_CLOUD_NAME;
    prevCloudKey = process.env.CLOUDINARY_API_KEY;
    prevCloudSecret = process.env.CLOUDINARY_API_SECRET;
  });

  afterAll(() => {
    if (prevCloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
    else process.env.CLOUDINARY_CLOUD_NAME = prevCloudName;

    if (prevCloudKey === undefined) delete process.env.CLOUDINARY_API_KEY;
    else process.env.CLOUDINARY_API_KEY = prevCloudKey;

    if (prevCloudSecret === undefined) delete process.env.CLOUDINARY_API_SECRET;
    else process.env.CLOUDINARY_API_SECRET = prevCloudSecret;
  });

  beforeEach(async () => {
    // Set Cloudinary live credentials in process.env for QA testing
    process.env.CLOUDINARY_CLOUD_NAME = 'forgeai-cloud';
    process.env.CLOUDINARY_API_KEY = '948172635418293';
    process.env.CLOUDINARY_API_SECRET = 'sec_837492019485720194857201948';

    // 1. Register User A
    const resA = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Alpha Operator',
        email: 'alpha.operator@company-a.com',
        password: 'Password123!',
      });
    userA = resA.body.user;
    tokenA = resA.body.token;

    // Create Company A
    const compARes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Company Alpha QA',
        issuePrefix: 'ALPQ',
      });
    companyAId = compARes.body.company._id;

    // Store a sensitive API secret in Company A vault
    await request(app)
      .post(`/api/companies/${companyAId}/secrets`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        key: 'GROQ_API_KEY',
        value: 'gsk_live_super_secret_key_abcdef1234567890',
      });

    // Create an issue in Company A
    const issueRes = await request(app)
      .post(`/api/companies/${companyAId}/issues`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Alpha Private Pipeline Task',
        priority: 'high',
      });
    issueAId = issueRes.body._id;

    // 2. Register User B
    const resB = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Beta Operator',
        email: 'beta.operator@company-b.com',
        password: 'Password123!',
      });
    userB = resB.body.user;
    tokenB = resB.body.token;

    // Create Company B
    const compBRes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        name: 'Company Beta QA',
        issuePrefix: 'BETQ',
      });
    companyBId = compBRes.body.company._id;
  });

  describe('1. Tenant Isolation Verification (Company A vs. Company B)', () => {
    test('User B is denied access (403) when reading Company A details', async () => {
      const res = await request(app)
        .get(`/api/companies/${companyAId}`)
        .set('Authorization', `Bearer ${tokenB}`);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Access denied/i);
    });

    test('User B is denied access (403) when reading Company A secrets vault', async () => {
      const res = await request(app)
        .get(`/api/companies/${companyAId}/secrets`)
        .set('Authorization', `Bearer ${tokenB}`);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Access denied/i);
    });

    test('User B is denied access (403) when writing a secret to Company A vault', async () => {
      const res = await request(app)
        .post(`/api/companies/${companyAId}/secrets`)
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ key: 'INTRUDER_KEY', value: 'intruder_secret_12345' });

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Access denied/i);
    });

    test('User B is denied access (403) when exporting Company A data', async () => {
      const res = await request(app)
        .get(`/api/companies/${companyAId}/export`)
        .set('Authorization', `Bearer ${tokenB}`);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Access denied/i);
    });

    test('User B is denied access (403) when reading Company A issues list', async () => {
      const res = await request(app)
        .get(`/api/companies/${companyAId}/issues`)
        .set('Authorization', `Bearer ${tokenB}`);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Access denied/i);
    });

    test('User B is denied access (403) when reading single issue of Company A', async () => {
      const res = await request(app)
        .get(`/api/issues/${issueAId}`)
        .set('Authorization', `Bearer ${tokenB}`);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Access denied/i);
    });

    test('User B is denied access (403) when attempting checkout lock on Company A issue', async () => {
      const res = await request(app)
        .post(`/api/issues/${issueAId}/checkout`)
        .set('Authorization', `Bearer ${tokenB}`)
        .send({});

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Access denied/i);
    });

    test('User B is denied access (403) when querying runs filtered by Company A', async () => {
      const res = await request(app)
        .get(`/api/runs?companyId=${companyAId}`)
        .set('Authorization', `Bearer ${tokenB}`);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Access denied/i);
    });
  });

  describe('2. Vault Security & Secret Leakage Prevention', () => {
    test('API response lists masked previews ONLY and never leaks encryptedValue, iv, or raw secret', async () => {
      const res = await request(app)
        .get(`/api/companies/${companyAId}/secrets`)
        .set('Authorization', `Bearer ${tokenA}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('secrets');
      expect(res.body.secrets.length).toBeGreaterThanOrEqual(1);

      const secret = res.body.secrets.find((s) => s.key === 'GROQ_API_KEY');
      expect(secret).toBeDefined();

      // Check masked format (e.g., gsk_••••7890)
      expect(secret.maskedPreview).toMatch(/^gsk_•+.*7890$/);

      // Verify NO cryptographic internals leak to the client
      expect(secret).not.toHaveProperty('encryptedValue');
      expect(secret).not.toHaveProperty('iv');
      expect(secret).not.toHaveProperty('authTag');
      expect(JSON.stringify(res.body)).not.toContain('gsk_live_super_secret_key');
    });

    test('Company JSON export completely scrubs/omits encrypted vault secrets', async () => {
      const res = await request(app)
        .get(`/api/companies/${companyAId}/export`)
        .set('Authorization', `Bearer ${tokenA}`);

      expect(res.status).toBe(200);
      const exportJson = JSON.stringify(res.body);

      // Zero leakage of sensitive values
      expect(exportJson).not.toContain('gsk_live_super_secret_key');
      expect(exportJson).not.toContain('encryptedValue');
      expect(exportJson).not.toContain('authTag');
    });
  });

  describe('3. Cloudinary Upload Signing QA (Live Mode Verification)', () => {
    test('POST /api/uploads/sign returns live credentials with mock === undefined and valid signature', async () => {
      const res = await request(app)
        .post('/api/uploads/sign')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ folder: 'qa_evidence_folder' });

      expect(res.status).toBe(200);

      // Verify live mode: mock is falsy / undefined
      expect(res.body.mock).toBeUndefined();
      expect(res.body.cloudName).toBe('forgeai-cloud');
      expect(res.body.apiKey).toBe('948172635418293');
      expect(res.body.folder).toBe('qa_evidence_folder');
      expect(typeof res.body.timestamp).toBe('number');
      expect(typeof res.body.signature).toBe('string');
      expect(res.body.signature.length).toBe(40); // 40-char SHA1 hex
    });
  });
});
