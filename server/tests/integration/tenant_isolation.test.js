const request = require('supertest');
const app = require('../../src/app');
const Company = require('../../src/models/Company');
const { cleanupLegacySharedMemberships } = require('../../src/services/tenantCleanup');

describe('Multi-Tenant Isolation Security Verification (Day 7)', () => {
  let userA, tokenA, companyAId;
  let userB, tokenB, companyBId;

  beforeEach(async () => {
    // 1. Create Tenant A
    const resA = await request(app).post('/api/auth/register').send({
      name: 'Tenant Admin A',
      email: 'adminA@tenant-a.com',
      password: 'Password123!',
    });
    userA = resA.body.user;
    tokenA = resA.body.token;

    const compARes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Company Alpha', issuePrefix: 'ALP' });
    companyAId = compARes.body.company._id;

    // Store a secret in Company A vault
    await request(app)
      .post(`/api/companies/${companyAId}/secrets`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ key: 'ALPHA_SECRET', value: 'alpha_secret_value_1234' });

    // 2. Create Tenant B
    const resB = await request(app).post('/api/auth/register').send({
      name: 'Tenant Admin B',
      email: 'adminB@tenant-b.com',
      password: 'Password123!',
    });
    userB = resB.body.user;
    tokenB = resB.body.token;

    const compBRes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ name: 'Company Beta', issuePrefix: 'BET' });
    companyBId = compBRes.body.company._id;
  });

  test('Tenant B should be denied access (403 Forbidden) when reading Tenant A company details', async () => {
    const res = await request(app)
      .get(`/api/companies/${companyAId}`)
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Access denied/i);
  });

  test('Tenant B should be denied access (403 Forbidden) when reading Tenant A secrets vault', async () => {
    const res = await request(app)
      .get(`/api/companies/${companyAId}/secrets`)
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Access denied/i);
  });

  test('Tenant B should be denied access (403 Forbidden) when writing to Tenant A secrets vault', async () => {
    const res = await request(app)
      .post(`/api/companies/${companyAId}/secrets`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ key: 'INTRUDER_KEY', value: 'intruder_value_1234' });

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Access denied/i);
  });

  test('Tenant B should be denied access (403 Forbidden) when exporting Tenant A data', async () => {
    const res = await request(app)
      .get(`/api/companies/${companyAId}/export`)
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Access denied/i);
  });

  test('Tenant B should be denied access (403 Forbidden) when exporting Tenant A audit logs', async () => {
    const res = await request(app)
      .get(`/api/companies/${companyAId}/audit/export`)
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Access denied/i);
  });

  test('Tenant B should be denied access (403 Forbidden) when triggering demo seed on Tenant A', async () => {
    const res = await request(app)
      .post(`/api/companies/${companyAId}/seed-demo`)
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Access denied/i);
  });

  test('GET /api/companies should only return companies where user is owner/member', async () => {
    const resA = await request(app)
      .get('/api/companies')
      .set('Authorization', `Bearer ${tokenA}`);

    expect(resA.status).toBe(200);
    expect(resA.body.companies.length).toBe(1);
    expect(resA.body.companies[0]._id.toString()).toBe(companyAId.toString());

    const resB = await request(app)
      .get('/api/companies')
      .set('Authorization', `Bearer ${tokenB}`);

    expect(resB.status).toBe(200);
    expect(resB.body.companies.length).toBe(1);
    expect(resB.body.companies[0]._id.toString()).toBe(companyBId.toString());
  });

  test('New user with 0 companies starts completely blank and never auto-joins shared Forge AI or demo_company_1', async () => {
    // Tenant A creates a company literally named "Forge AI" (FORGE) and seeds demo data
    const forgeCompRes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Forge AI', issuePrefix: 'FORGE' });
    const forgeCompanyId = forgeCompRes.body.company._id;

    await request(app)
      .post(`/api/companies/${forgeCompanyId}/seed-demo`)
      .set('Authorization', `Bearer ${tokenA}`);

    // Register a brand-new User C
    const resC = await request(app).post('/api/auth/register').send({
      name: 'Fresh User C',
      email: 'fresh-c@example.com',
      password: 'Password123!',
    });
    const tokenC = resC.body.token;

    // User C has 0 companies
    const listC = await request(app)
      .get('/api/companies')
      .set('Authorization', `Bearer ${tokenC}`);
    expect(listC.status).toBe(200);
    expect(listC.body.companies).toEqual([]);

    // demo_company_1 / default must NOT resolve to User A's Forge AI company
    const demoIssues = await request(app)
      .get('/api/companies/demo_company_1/issues')
      .set('Authorization', `Bearer ${tokenC}`);
    expect(demoIssues.status).toBe(404);

    // Direct access to User A's "Forge AI" company must be blocked with 403 (no auto-enroll!)
    const directForge = await request(app)
      .get(`/api/companies/${forgeCompanyId}/issues`)
      .set('Authorization', `Bearer ${tokenC}`);
    expect(directForge.status).toBe(403);

    // When User C creates their own blank company, agents / issues / approvals start completely empty
    const compC = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${tokenC}`)
      .send({ name: 'User C Private Labs', issuePrefix: 'USC' });
    const compCId = compC.body.company._id;

    const [agentsC, issuesC, approvalsC] = await Promise.all([
      request(app).get(`/api/companies/${compCId}/agents`).set('Authorization', `Bearer ${tokenC}`),
      request(app).get(`/api/companies/${compCId}/issues`).set('Authorization', `Bearer ${tokenC}`),
      request(app).get(`/api/companies/${compCId}/approvals`).set('Authorization', `Bearer ${tokenC}`),
    ]);

    expect(agentsC.status).toBe(200);
    expect(agentsC.body.agents).toEqual([]);
    expect(issuesC.status).toBe(200);
    expect(issuesC.body).toEqual([]);
    expect(approvalsC.status).toBe(200);
    expect(approvalsC.body.approvals).toEqual([]);
  });

  test('cleanupLegacySharedMemberships strips old auto-enrolled member rows so existing users only see their own data', async () => {
    // Simulate legacy database state where User A owns "Forge AI" and User B was auto-enrolled as 'member'
    const sharedForge = await Company.create({
      name: 'Forge AI',
      issuePrefix: 'FORGE',
      ownerUserId: userA.id,
      members: [
        { userId: userA.id, role: 'owner' },
        { userId: userB.id, role: 'member' },
      ],
    });

    await cleanupLegacySharedMemberships();

    // User B should NO LONGER see User A's Forge AI company in GET /api/companies
    const listB = await request(app)
      .get('/api/companies')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(listB.status).toBe(200);
    expect(listB.body.companies.some((c) => c._id.toString() === sharedForge._id.toString())).toBe(false);

    // User B accessing User A's Forge AI directly should now receive 403 Forbidden
    const accessB = await request(app)
      .get(`/api/companies/${sharedForge._id}/issues`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(accessB.status).toBe(403);

    // User A (true owner) still sees and accesses their own company cleanly
    const listA = await request(app)
      .get('/api/companies')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listA.body.companies.some((c) => c._id.toString() === sharedForge._id.toString())).toBe(true);
  });
});

