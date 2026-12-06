const request = require('supertest');
const app = require('../../src/app');
const CompanySecret = require('../../src/models/CompanySecret');

describe('Secrets Vault Endpoints (Integration Tests)', () => {
  let userToken;
  let companyId;
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  beforeEach(async () => {
    // Register user
    const userRes = await request(app).post('/api/auth/register').send({
      name: 'Vault Tester',
      email: 'vault@example.com',
      password: 'Password123!',
    });
    userToken = userRes.body.token;

    // Create company
    const compRes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        name: 'Vault Corp',
        issuePrefix: 'VLT',
      });
    companyId = compRes.body.company._id;
  });

  test('POST /api/companies/:cid/secrets should store encrypted secret and return ONLY masked preview', async () => {
    const rawApiKey = 'gsk_super_secret_groq_production_key_99999999';

    const res = await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        key: 'GROQ_API_KEY',
        value: rawApiKey,
      });

    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty('secret');
    expect(res.body.secret.key).toBe('GROQ_API_KEY');
    expect(res.body.secret.maskedPreview).toMatch(/^gsk_••••9999$/);

    // CRITICAL SECURITY ASSERTION: Raw plaintext API key MUST NEVER appear in response body!
    expect(JSON.stringify(res.body)).not.toContain(rawApiKey);
    expect(res.body.secret).not.toHaveProperty('encryptedValue');
    expect(res.body.secret).not.toHaveProperty('iv');
    expect(res.body.secret).not.toHaveProperty('authTag');

    // Verify stored in DB with encryption
    const secretInDb = await CompanySecret.findOne({ companyId, key: 'GROQ_API_KEY' }).select(
      '+encryptedValue +iv +authTag'
    );
    expect(secretInDb).not.toBeNull();
    expect(secretInDb.encryptedValue).not.toBe(rawApiKey);
    expect(secretInDb.iv).toBeDefined();
    expect(secretInDb.authTag).toBeDefined();
  });

  test('GET /api/companies/:cid/secrets should list masked secrets with zero encrypted leaks', async () => {
    await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        key: 'GEMINI_API_KEY',
        value: 'test_fake_gemini_token_abcdef12345678',
      });

    const res = await request(app)
      .get(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`);

    expect(res.status).toBe(200);
    expect(res.body.secrets.length).toBe(1);
    expect(res.body.secrets[0].key).toBe('GEMINI_API_KEY');
    expect(res.body.secrets[0].maskedPreview).toBe('test••••5678');
    expect(res.body.secrets[0]).not.toHaveProperty('encryptedValue');
    expect(res.body.secrets[0]).not.toHaveProperty('iv');
    expect(res.body.secrets[0]).not.toHaveProperty('authTag');
  });

  test('DELETE /api/companies/:cid/secrets/:key should remove secret from vault', async () => {
    await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        key: 'OBSOLETE_KEY',
        value: 'some_val_123456',
      });

    const delRes = await request(app)
      .delete(`/api/companies/${companyId}/secrets/OBSOLETE_KEY`)
      .set('Authorization', `Bearer ${userToken}`);

    expect(delRes.status).toBe(200);

    const listRes = await request(app)
      .get(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`);

    expect(listRes.body.secrets.length).toBe(0);
  });

  test('POST /api/companies/:cid/secrets/:key/verify and verifyBeforeSave validate keys without leaking secrets', async () => {
    const validGroqKey = 'gsk_valid_secret_abc123456789';
    const invalidGeminiKey = 'FDGA_fake_invalid_key_BF5#';

    global.fetch = jest.fn(async (url, opts) => {
      if (url === 'https://api.groq.com/openai/v1/models') {
        expect(opts.headers.Authorization).toBe(`Bearer ${validGroqKey}`);
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      if (url === 'https://generativelanguage.googleapis.com/v1beta/models') {
        expect(opts.headers['x-goog-api-key']).toBe(invalidGeminiKey);
        return {
          ok: false,
          status: 400,
          text: async () => `API key not valid (${invalidGeminiKey})`,
        };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    // Save with verifyBeforeSave=true succeeds when provider returns 200
    const saveGroqRes = await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ key: 'GROQ_API_KEY', value: validGroqKey, verifyBeforeSave: true });
    expect(saveGroqRes.status).toBe(201);
    expect(saveGroqRes.body.verification.valid).toBe(true);
    expect(JSON.stringify(saveGroqRes.body)).not.toContain(validGroqKey);

    // Save with verifyBeforeSave=true blocks invalid key (400) before storing
    const badSaveRes = await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ key: 'GEMINI_API_KEY', value: invalidGeminiKey, verifyBeforeSave: true });
    expect(badSaveRes.status).toBe(400);
    expect(badSaveRes.body.verification.valid).toBe(false);
    expect(JSON.stringify(badSaveRes.body)).not.toContain(invalidGeminiKey);

    // Save without verifyBeforeSave, then click Verify button endpoint -> returns valid: false without leaking key
    await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ key: 'GEMINI_API_KEY', value: invalidGeminiKey, verifyBeforeSave: false });

    const verifyStoredBad = await request(app)
      .post(`/api/companies/${companyId}/secrets/GEMINI_API_KEY/verify`)
      .set('Authorization', `Bearer ${userToken}`);
    expect(verifyStoredBad.status).toBe(200);
    expect(verifyStoredBad.body.valid).toBe(false);
    expect(verifyStoredBad.body.status).toBe(400);
    expect(JSON.stringify(verifyStoredBad.body)).not.toContain(invalidGeminiKey);

    const verifyStoredGood = await request(app)
      .post(`/api/companies/${companyId}/secrets/GROQ_API_KEY/verify`)
      .set('Authorization', `Bearer ${userToken}`);
    expect(verifyStoredGood.status).toBe(200);
    expect(verifyStoredGood.body.valid).toBe(true);
    expect(JSON.stringify(verifyStoredGood.body)).not.toContain(validGroqKey);
  });

  test('autoNumber creates sequential provider key slots (_2, _3) and supports prefix verification', async () => {
    const k1 = 'AIza_first_valid_1111';
    const k2 = 'AIza_second_valid_2222';
    const k3 = 'AIza_third_valid_3333';

    global.fetch = jest.fn(async (url) => {
      expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models');
      return { ok: true, status: 200, json: async () => ({ models: [] }) };
    });

    const r1 = await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ key: 'GEMINI_API_KEY', value: k1, autoNumber: true, verifyBeforeSave: true });
    expect(r1.status).toBe(201);
    expect(r1.body.secret.key).toBe('GEMINI_API_KEY');

    const r2 = await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ key: 'GEMINI_API_KEY', value: k2, autoNumber: true, verifyBeforeSave: true });
    expect(r2.status).toBe(201);
    expect(r2.body.secret.key).toBe('GEMINI_API_KEY_2');

    const r3 = await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ key: 'GEMINI_API_KEY', value: k3, autoNumber: true });
    expect(r3.status).toBe(201);
    expect(r3.body.secret.key).toBe('GEMINI_API_KEY_3');

    // Verify numbered slot uses prefix matcher cleanly
    const verifySlot2 = await request(app)
      .post(`/api/companies/${companyId}/secrets/GEMINI_API_KEY_2/verify`)
      .set('Authorization', `Bearer ${userToken}`);
    expect(verifySlot2.status).toBe(200);
    expect(verifySlot2.body.valid).toBe(true);
    expect(verifySlot2.body.provider).toBe('Google Gemini');
  });

  test('GET /api/companies/:cid/secrets/models discovers live models from Vault key and falls back to curated defaults', async () => {
    // 1. Without Vault key -> returns curated recommendations cleanly
    const curatedRes = await request(app)
      .get(`/api/companies/${companyId}/secrets/models?adapterType=groq_llm`)
      .set('Authorization', `Bearer ${userToken}`);
    expect(curatedRes.status).toBe(200);
    expect(curatedRes.body.source).toBe('curated');
    expect(curatedRes.body.recommendedModel).toBe('llama-3.3-70b-versatile');
    expect(curatedRes.body.models.length).toBeGreaterThan(0);

    // 2. With Vault key -> fetches live models via provider /models endpoint
    const gemKey = 'AIza_live_model_list_key_999';
    await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ key: 'GEMINI_API_KEY', value: gemKey });

    global.fetch = jest.fn(async (url, opts) => {
      expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models');
      expect(opts.headers['x-goog-api-key']).toBe(gemKey);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          models: [
            { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
            { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
          ],
        }),
      };
    });

    const liveRes = await request(app)
      .get(`/api/companies/${companyId}/secrets/models?adapterType=gemini_llm`)
      .set('Authorization', `Bearer ${userToken}`);
    expect(liveRes.status).toBe(200);
    expect(liveRes.body.source).toBe('live');
    expect(liveRes.body.models).toEqual(['gemini-2.5-flash', 'gemini-2.5-pro']);
    expect(liveRes.body.recommendedModel).toBe('gemini-2.5-flash');
    expect(JSON.stringify(liveRes.body)).not.toContain(gemKey);
  });
});

