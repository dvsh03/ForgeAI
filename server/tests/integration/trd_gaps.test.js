const request = require('supertest');
const app = require('../../src/app');
const { Agent, Approval, CostEvent, Goal, Issue, WakeupQueue } = require('../../src/models');
const {
  isValidCronExpression,
  matchesCronExpression,
  evaluateScheduledHeartbeats,
} = require('../../src/services/cronScheduler');

describe('TRD & PRD Gap Closure Integration Suite', () => {
  let token;
  let companyId;
  let otherToken;

  beforeEach(async () => {
    const authRes = await request(app).post('/api/auth/register').send({
      name: 'Gap Test Owner',
      email: `gap-owner-${Date.now()}@forgeai.dev`,
      password: 'Password123!',
    });
    token = authRes.body.token;

    const compRes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Gap Closure Labs', issuePrefix: 'GAP', budgetMonthlyCents: 1500 });
    companyId = compRes.body.company._id;

    const otherRes = await request(app).post('/api/auth/register').send({
      name: 'Intruder User',
      email: `gap-other-${Date.now()}@forgeai.dev`,
      password: 'Password123!',
    });
    otherToken = otherRes.body.token;
  });

  test('POST /api/companies/:cid/goals creates goals with validation and tenant isolation', async () => {
    const invalidRes = await request(app)
      .post(`/api/companies/${companyId}/goals`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: '   ' });
    expect(invalidRes.status).toBe(400);

    const createRes = await request(app)
      .post(`/api/companies/${companyId}/goals`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Automate Nightly QA Runs',
        description: 'Run autonomous QA sweeps every night',
        status: 'active',
        targetDate: '2026-12-31T00:00:00.000Z',
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.title).toBe('Automate Nightly QA Runs');
    expect(await Goal.countDocuments({ companyId })).toBe(1);

    const forbiddenRes = await request(app)
      .post(`/api/companies/${companyId}/goals`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ title: 'Unauthorized Goal' });
    expect(forbiddenRes.status).toBe(403);
  });

  test('GET /api/companies/:cid/costs returns itemized CostEvents, per-agent totals, and enforces tenant isolation', async () => {
    const agent = await Agent.create({
      companyId,
      name: 'Ada (CTO)',
      role: 'cto',
      budgetMonthlyCents: 500,
      spentMonthlyMicrocents: 42000,
    });

    await CostEvent.create({
      companyId,
      agentId: agent._id,
      adapter: 'groq_llm',
      model: 'llama-3.3-70b-versatile',
      inputTokens: 500,
      outputTokens: 200,
      costMicrocents: 42000,
    });

    const res = await request(app)
      .get(`/api/companies/${companyId}/costs`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.budgetMonthlyCents).toBe(1500);
    expect(res.body.events).toHaveLength(1);
    expect(res.body.events[0].agentName).toBe('Ada (CTO)');
    expect(res.body.events[0].costMicrocents).toBe(42000);
    expect(res.body.byAgent).toHaveLength(1);
    expect(res.body.byAgent[0].spentMonthlyMicrocents).toBe(42000);

    const forbiddenRes = await request(app)
      .get(`/api/companies/${companyId}/costs`)
      .set('Authorization', `Bearer ${otherToken}`);
    expect(forbiddenRes.status).toBe(403);
  });

  test('requireHireApproval queues subsequent hires into Approvals and creates agent on approval', async () => {
    const compWithGate = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Governed Org',
        issuePrefix: 'GOVH',
        requireHireApproval: true,
      });
    const gatedCompanyId = compWithGate.body.company._id;

    // First agent bootstraps directly so the org has a root manager
    const firstHire = await request(app)
      .post(`/api/companies/${gatedCompanyId}/agents`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Atlas (CEO)',
        title: 'CEO',
        role: 'ceo',
        budgetMonthlyCents: 500,
      });
    expect(firstHire.status).toBe(201);
    const ceoId = firstHire.body.agent._id;

    // Second hire queues a pending hire_agent Approval instead of creating agent directly
    const secondHire = await request(app)
      .post(`/api/companies/${gatedCompanyId}/agents`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Nova (Engineer)',
        title: 'Full-Stack Engineer',
        role: 'engineer',
        reportsTo: ceoId,
        budgetMonthlyCents: 300,
      });
    expect(secondHire.status).toBe(202);
    expect(secondHire.body.pendingApproval).toBe(true);
    expect(secondHire.body.approval.type).toBe('hire_agent');
    expect(await Agent.countDocuments({ companyId: gatedCompanyId })).toBe(1);

    // Approving the hire request creates the subordinate agent
    const decideRes = await request(app)
      .post(`/api/approvals/${secondHire.body.approval._id}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'approved', decisionNote: 'Approved for Q4.' });
    expect(decideRes.status).toBe(200);
    expect(await Agent.countDocuments({ companyId: gatedCompanyId })).toBe(2);
    expect(await Approval.countDocuments({ _id: secondHire.body.approval._id, status: 'approved' })).toBe(1);
  });

  test('PATCH /api/issues/:id blocks direct transition to done unless issue is in_review', async () => {
    const issue = await Issue.create({
      companyId,
      issueNumber: 1,
      issueKey: 'GAP-1',
      title: 'Enforce QA sign-off gate',
      status: 'todo',
    });

    const bypassRes = await request(app)
      .patch(`/api/issues/${issue._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'done' });
    expect(bypassRes.status).toBe(409);
    expect(bypassRes.body.error).toMatch(/in_review/i);

    const reviewRes = await request(app)
      .patch(`/api/issues/${issue._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'in_review' });
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.status).toBe('in_review');

    const qaRes = await request(app)
      .post(`/api/issues/${issue._id}/qa-review`)
      .set('Authorization', `Bearer ${token}`)
      .send({ passed: true, feedback: 'Looks good.' });
    expect(qaRes.status).toBe(200);
    expect(qaRes.body.issue.status).toBe('done');
  });

  test('validates cron expressions, prevents circular reporting loops, and fires cron wakeups once per minute', async () => {
    expect(isValidCronExpression('*/15 * * * *')).toBe(true);
    expect(isValidCronExpression('0 9-17 * * 1-5')).toBe(true);
    expect(isValidCronExpression('not a cron')).toBe(false);
    expect(isValidCronExpression('65 * * * *')).toBe(false);

    const sampleTime = new Date(2026, 11, 4, 14, 30, 10); // Fri Dec 4 2026, 14:30
    expect(matchesCronExpression('30 14 * * 5', sampleTime)).toBe(true);
    expect(matchesCronExpression('*/15 * * * *', sampleTime)).toBe(true);
    expect(matchesCronExpression('15 14 * * *', sampleTime)).toBe(false);

    const ceo = await Agent.create({
      companyId,
      name: 'CEO',
      role: 'ceo',
      status: 'idle',
      heartbeatCron: '*/15 * * * *',
      autoHeartbeatEnabled: true,
    });
    const cto = await Agent.create({
      companyId,
      name: 'CTO',
      role: 'cto',
      reportsTo: ceo._id,
      status: 'idle',
      heartbeatCron: '0 * * * *',
      autoHeartbeatEnabled: false,
    });

    // Reject invalid cron string in PATCH /api/agents/:id
    const badCronRes = await request(app)
      .patch(`/api/agents/${ceo._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ heartbeatCron: 'invalid-cron' });
    expect(badCronRes.status).toBe(400);

    // Reject circular reporting loop (CEO -> CTO while CTO -> CEO)
    const cycleRes = await request(app)
      .patch(`/api/agents/${ceo._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reportsTo: cto._id });
    expect(cycleRes.status).toBe(400);
    expect(cycleRes.body.error).toMatch(/circular/i);

    // evaluateScheduledHeartbeats enqueues matching enabled idle agent once per minute
    const firstTick = await evaluateScheduledHeartbeats(sampleTime);
    expect(firstTick).toBe(1);

    const secondTickSameMinute = await evaluateScheduledHeartbeats(new Date(2026, 11, 4, 14, 30, 45));
    expect(secondTickSameMinute).toBe(0);

    const cronWakeups = await WakeupQueue.find({ companyId, agentId: ceo._id, triggerType: 'cron' });
    expect(cronWakeups).toHaveLength(1);
    expect(cronWakeups[0].payload.scheduledCron).toBe('*/15 * * * *');
  });
});
