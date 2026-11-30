const request = require('supertest');
const app = require('../../src/app');

describe('Dev 4 QA: Seed Workspace & Governance Controls Verification', () => {
  let user, token, companyId;

  beforeEach(async () => {
    // Register user & create company
    const authRes = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Governance Lead',
        email: 'governance.lead@forgeai.dev',
        password: 'ForgeOperator2026!',
      });
    user = authRes.body.user;
    token = authRes.body.token;

    const compRes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Forge AI Governance Lab',
        issuePrefix: 'FORGE',
      });
    companyId = compRes.body.company._id;
  });

  test('1. Load Demo Company seeds 4-agent Org Chart, goals, and starter issues', async () => {
    const seedRes = await request(app)
      .post(`/api/companies/${companyId}/seed-demo`)
      .set('Authorization', `Bearer ${token}`);

    expect([200, 201]).toContain(seedRes.status);
    expect(seedRes.body.agents.length).toBe(4);
    expect(seedRes.body.goals.length).toBe(2);
    expect(seedRes.body.issues.length).toBe(3);

    // Verify 4-agent roles
    const agentRoles = seedRes.body.agents.map((a) => a.role.toLowerCase());
    expect(agentRoles.some((r) => r.includes('ceo'))).toBe(true);
    expect(agentRoles.some((r) => r.includes('cto'))).toBe(true);
    expect(agentRoles.some((r) => r.includes('engineer'))).toBe(true);
    expect(agentRoles.some((r) => r.includes('market'))).toBe(true);

    // Verify Org Chart endpoint returns seeded agents
    const orgRes = await request(app)
      .get(`/api/companies/${companyId}/agents`)
      .set('Authorization', `Bearer ${token}`);

    expect(orgRes.status).toBe(200);
    expect(orgRes.body.agents.length).toBe(4);
  });

  test('2. Save live Groq/Gemini key in Settings -> Secrets Vault and verify masked preview', async () => {
    // Store Gemini Key
    const saveRes = await request(app)
      .post(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        key: 'GEMINI_API_KEY',
        value: 'AIzaSyA_sample_live_gemini_api_key_for_qa_testing_1234',
      });

    expect(saveRes.status).toBe(201);
    expect(saveRes.body.secret.key).toBe('GEMINI_API_KEY');

    // Retrieve masked preview
    const listRes = await request(app)
      .get(`/api/companies/${companyId}/secrets`)
      .set('Authorization', `Bearer ${token}`);

    expect(listRes.status).toBe(200);
    const geminiSecret = listRes.body.secrets.find((s) => s.key === 'GEMINI_API_KEY');
    expect(geminiSecret).toBeDefined();
    expect(geminiSecret.maskedPreview).toMatch(/^AIza•+.*1234$/);
  });

  test('3. Test Agent Config Edit + Revision Rollback', async () => {
    // First seed demo agents
    const seedRes = await request(app)
      .post(`/api/companies/${companyId}/seed-demo`)
      .set('Authorization', `Bearer ${token}`);
    const engineer = seedRes.body.agents.find((a) => a.role.toLowerCase().includes('engineer'));
    expect(engineer).toBeDefined();

    // Edit config
    const editRes = await request(app)
      .patch(`/api/agents/${engineer._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        instructionsMarkdown: 'Updated instruction: prioritize zero-regression refactoring.',
        budgetMonthlyCents: 500,
      });

    expect(editRes.status).toBe(200);
    expect(editRes.body.instructionsMarkdown).toBe('Updated instruction: prioritize zero-regression refactoring.');

    // Inspect revision history
    const revListRes = await request(app)
      .get(`/api/agents/${engineer._id}/revisions`)
      .set('Authorization', `Bearer ${token}`);

    expect(revListRes.status).toBe(200);
    const revisions = Array.isArray(revListRes.body) ? revListRes.body : revListRes.body.revisions;
    expect(revisions.length).toBeGreaterThanOrEqual(2);

    const initialRevision = revisions[revisions.length - 1];

    // Rollback to initial revision
    const rollbackRes = await request(app)
      .post(`/api/agents/${engineer._id}/revisions/${initialRevision._id}/rollback`)
      .set('Authorization', `Bearer ${token}`);

    expect(rollbackRes.status).toBe(200);
    const restoredAgent = rollbackRes.body.agent || rollbackRes.body;
    expect(restoredAgent.instructionsMarkdown).not.toBe('Updated instruction: prioritize zero-regression refactoring.');
  });

  test('4. Test Approvals Inbox: Approve and Reject with decision notes', async () => {
    // Seed demo to get CTO agent
    const seedRes = await request(app)
      .post(`/api/companies/${companyId}/seed-demo`)
      .set('Authorization', `Bearer ${token}`);
    const cto = seedRes.body.agents.find((a) => a.role.toLowerCase().includes('cto'));
    expect(cto).toBeDefined();

    // Create an approval request
    const { Approval } = require('../../src/models');
    const approval1 = await Approval.create({
      companyId,
      agentId: cto._id,
      type: 'hire_agent',
      payload: { name: 'Mira (Data Analyst)', role: 'researcher', title: 'Data Analyst', budgetMonthlyCents: 250 },
      status: 'pending',
    });

    const approval2 = await Approval.create({
      companyId,
      agentId: cto._id,
      type: 'strategy_plan',
      payload: { objective: 'Deploy zero-downtime microservices' },
      status: 'pending',
    });

    // Check inbox listing
    const listRes = await request(app)
      .get(`/api/companies/${companyId}/approvals`)
      .set('Authorization', `Bearer ${token}`);

    expect(listRes.status).toBe(200);
    expect(listRes.body.approvals.length).toBeGreaterThanOrEqual(2);

    // Approve approval1 with decision note
    const approveRes = await request(app)
      .post(`/api/approvals/${approval1._id}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        decision: 'approved',
        decisionNote: 'Approved by board: excellent hire justification.',
      });

    expect(approveRes.status).toBe(200);
    expect(approveRes.body.approval.status).toBe('approved');
    expect(approveRes.body.approval.decisionNote).toBe('Approved by board: excellent hire justification.');

    // Reject approval2 with decision note
    const rejectRes = await request(app)
      .post(`/api/approvals/${approval2._id}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        decision: 'rejected',
        decisionNote: 'Deferred to Q2 roadmap.',
      });

    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.approval.status).toBe('rejected');
    expect(rejectRes.body.approval.decisionNote).toBe('Deferred to Q2 roadmap.');
  });

  test('5. Test Company JSON Export and Import', async () => {
    // Seed demo data
    await request(app)
      .post(`/api/companies/${companyId}/seed-demo`)
      .set('Authorization', `Bearer ${token}`);

    // Export company data
    const exportRes = await request(app)
      .get(`/api/companies/${companyId}/export`)
      .set('Authorization', `Bearer ${token}`);

    expect(exportRes.status).toBe(200);
    expect(exportRes.body).toHaveProperty('company');
    expect(exportRes.body.agents.length).toBe(4);
    expect(exportRes.body.goals.length).toBe(2);
    expect(exportRes.body.issues.length).toBe(3);

    // Import company data back
    const importRes = await request(app)
      .post('/api/companies/import')
      .set('Authorization', `Bearer ${token}`)
      .send(exportRes.body);

    expect(importRes.status).toBe(201);
    expect(importRes.body.counts.agents).toBe(4);
    expect(importRes.body.counts.goals).toBe(2);
    expect(importRes.body.counts.issues).toBe(3);
  });

  test('6. Test Audit Log CSV Export with valid headers and RFC-4180 formatting', async () => {
    // Trigger some actions to populate audit logs
    await request(app)
      .post(`/api/companies/${companyId}/seed-demo`)
      .set('Authorization', `Bearer ${token}`);

    // Export audit CSV
    const csvRes = await request(app)
      .get(`/api/companies/${companyId}/audit/export`)
      .set('Authorization', `Bearer ${token}`);

    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toMatch(/text\/csv/);
    expect(csvRes.text).toContain('Timestamp,ActorType,ActorName,Action,EntityType,EntityId,Details,IP');
    expect(csvRes.text).toContain('seed_demo_company');
  });
});
