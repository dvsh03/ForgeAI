jest.mock('../../src/adapters/adapterExecutor', () => {
  const actual = jest.requireActual('../../src/adapters/adapterExecutor');
  return {
    ...actual,
    executeAdapter: jest.fn(),
  };
});

const request = require('supertest');
const app = require('../../src/app');
const {
  Agent,
  Approval,
  BudgetIncident,
  CostEvent,
  HeartbeatRun,
  WakeupQueue,
} = require('../../src/models');
const { executeAdapter } = require('../../src/adapters/adapterExecutor');
const { executeHeartbeat } = require('../../src/services/heartbeatEngine');

describe('Phase 4 & Governance End-to-End: Microcent Budget Circuit Breaker & Approval Wakeups', () => {
  let token;
  let companyId;

  beforeEach(async () => {
    const authRes = await request(app).post('/api/auth/register').send({
      name: 'Budget Owner',
      email: `budget-${Date.now()}@forgeai.dev`,
      password: 'Password123!',
    });
    token = authRes.body.token;

    const compRes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Budget Guard Lab', issuePrefix: 'BGL', budgetMonthlyCents: 1000 });
    companyId = compRes.body.company._id;
  });

  test('emits 80% warning, trips 100% budget_stopped circuit breaker, blocks invoke, and resumes after resolution', async () => {
    const agent = await Agent.create({
      companyId,
      name: 'Atlas (CEO)',
      role: 'ceo',
      adapter: 'groq_llm',
      model: 'llama-3.3-70b-versatile',
      budgetMonthlyCents: 100, // 1,000,000 microcents
      spentMonthlyMicrocents: 0,
      status: 'idle',
    });

    // 1. Run crossing 80% threshold (850,000 / 1,000,000 = 85%)
    executeAdapter.mockResolvedValueOnce({
      content: 'Initial planning sprint finished.',
      toolCalls: [],
      usage: { inputTokens: 800, outputTokens: 200 },
      providerUsed: 'groq_llm',
      modelUsed: 'llama-3.3-70b-versatile',
      costMicrocents: 850000,
    });

    const warnRun = await executeHeartbeat({
      agentId: agent._id,
      companyId,
      triggerType: 'manual',
    });

    expect(warnRun.status).toBe('completed');
    expect(warnRun.logs.some((l) => l.level === 'warn' && l.message.includes('85.0%'))).toBe(true);

    const midAgent = await Agent.findById(agent._id);
    expect(midAgent.status).toBe('idle');
    expect(midAgent.spentMonthlyMicrocents).toBe(850000);

    const costEvents = await CostEvent.find({ agentId: agent._id });
    expect(costEvents).toHaveLength(1);
    expect(costEvents[0].model).toBe('llama-3.3-70b-versatile');
    expect(costEvents[0].costMicrocents).toBe(850000);

    // 2. Run crossing 100% threshold (+200,000 -> 1,050,000 / 1,000,000)
    executeAdapter.mockResolvedValueOnce({
      content: 'Second sprint burst completed.',
      toolCalls: [],
      usage: { inputTokens: 300, outputTokens: 100 },
      providerUsed: 'groq_llm',
      modelUsed: 'llama-3.3-70b-versatile',
      costMicrocents: 200000,
    });

    const stopRun = await executeHeartbeat({
      agentId: agent._id,
      companyId,
      triggerType: 'manual',
    });

    expect(stopRun.status).toBe('budget_stopped');
    expect(stopRun.logs.some((l) => l.level === 'error' && l.message.includes('100% Monthly budget cap'))).toBe(true);

    const stoppedAgent = await Agent.findById(agent._id);
    expect(stoppedAgent.status).toBe('budget_stopped');

    // Verify incident surfaced via GET /api/companies/:cid/budget-incidents
    const listIncidentsRes = await request(app)
      .get(`/api/companies/${companyId}/budget-incidents`)
      .set('Authorization', `Bearer ${token}`);
    expect(listIncidentsRes.status).toBe(200);
    expect(listIncidentsRes.body.incidents).toHaveLength(1);
    const incidentId = listIncidentsRes.body.incidents[0]._id;

    // 3. Subsequent invoke is rejected with 409 while budget_stopped
    const blockedInvoke = await request(app)
      .post(`/api/agents/${agent._id}/invoke`)
      .set('Authorization', `Bearer ${token}`);
    expect(blockedInvoke.status).toBe(409);

    // 4. Raise Budget & Resume via POST /api/budget-incidents/:id/resolve
    const resolveRes = await request(app)
      .post(`/api/budget-incidents/${incidentId}/resolve`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        newBudgetMonthlyCents: 300,
        resolutionNote: 'Increased monthly allowance for final sprint.',
      });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.agent.status).toBe('idle');
    expect(resolveRes.body.incident.status).toBe('resolved');

    const afterResolveList = await request(app)
      .get(`/api/companies/${companyId}/budget-incidents`)
      .set('Authorization', `Bearer ${token}`);
    expect(afterResolveList.status).toBe(200);
    expect(afterResolveList.body.incidents).toHaveLength(0);

    // Agent can now be invoked again
    executeAdapter.mockResolvedValueOnce({
      content: 'Resumed after budget override.',
      toolCalls: [],
      usage: { inputTokens: 100, outputTokens: 50 },
      providerUsed: 'groq_llm',
      modelUsed: 'llama-3.3-70b-versatile',
      costMicrocents: 10000,
    });
    const resumedInvoke = await request(app)
      .post(`/api/agents/${agent._id}/invoke`)
      .set('Authorization', `Bearer ${token}`);
    expect(resumedInvoke.status).toBe(202);
    expect(await HeartbeatRun.findById(resumedInvoke.body.runId)).toBeTruthy();
  });

  test('approval decisions enqueue an approval_resolved wakeup for the requesting agent', async () => {
    const manager = await Agent.create({
      companyId,
      name: 'Ada (CTO)',
      role: 'cto',
      status: 'idle',
    });

    const approval = await Approval.create({
      companyId,
      agentId: manager._id,
      type: 'strategy_plan',
      payload: { objective: 'Ship automated multi-agent QA pipeline' },
      status: 'pending',
    });

    const decideRes = await request(app)
      .post(`/api/approvals/${approval._id}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'approved', decisionNote: 'Proceed immediately.' });

    expect(decideRes.status).toBe(200);

    const wakeup = await WakeupQueue.findOne({
      companyId,
      agentId: manager._id,
      triggerType: 'approval_resolved',
    });
    expect(wakeup).toBeTruthy();
    expect(wakeup.payload.decision).toBe('approved');
    expect(wakeup.payload.decisionNote).toBe('Proceed immediately.');

    const openIncidentCount = await BudgetIncident.countDocuments({ companyId, status: 'open' });
    expect(openIncidentCount).toBe(0);
  });
});
