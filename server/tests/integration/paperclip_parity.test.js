const request = require('supertest');
const app = require('../../src/app');
const {
  Agent,
  Approval,
  BudgetIncident,
  HeartbeatRun,
  Issue,
  Skill,
  WakeupQueue,
} = require('../../src/models');
const { evaluateScheduledHeartbeats } = require('../../src/services/cronScheduler');
const { executeHeartbeat } = require('../../src/services/heartbeatEngine');

describe('Paperclip Full Parity Integration Suite', () => {
  let token;
  let otherToken;
  let companyId;

  beforeEach(async () => {
    const authRes = await request(app).post('/api/auth/register').send({
      name: 'Parity Owner',
      email: `parity-owner-${Date.now()}@forgeai.dev`,
      password: 'Password123!',
    });
    token = authRes.body.token;

    const compRes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Parity Robotics', issuePrefix: 'PAR', budgetMonthlyCents: 3000 });
    companyId = compRes.body.company._id;

    const otherRes = await request(app).post('/api/auth/register').send({
      name: 'Outside User',
      email: `parity-other-${Date.now()}@forgeai.dev`,
      password: 'Password123!',
    });
    otherToken = otherRes.body.token;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('enforces blockedBy DAG dependencies, blocks checkout with 409, and wakes dependents on done', async () => {
    const agent = await Agent.create({
      companyId,
      name: 'Dev Bot',
      role: 'engineer',
      budgetMonthlyCents: 500,
    });

    const blockerRes = await request(app)
      .post(`/api/companies/${companyId}/issues`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Upstream API Schema', priority: 'high' });
    expect(blockerRes.status).toBe(201);
    const blockerId = blockerRes.body._id;

    const childRes = await request(app)
      .post(`/api/companies/${companyId}/issues`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Downstream Frontend Form',
        assigneeAgentId: agent._id.toString(),
        blockedBy: [blockerId],
      });
    expect(childRes.status).toBe(201);
    const childId = childRes.body._id;

    // Assignment wakeup should NOT be queued while blocked
    const queuedBefore = await WakeupQueue.countDocuments({
      companyId,
      targetIssueId: childId,
    });
    expect(queuedBefore).toBe(0);

    // Cycle check: blocker cannot depend on child
    const cycleRes = await request(app)
      .patch(`/api/issues/${blockerId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ blockedBy: [childId] });
    expect(cycleRes.status).toBe(400);

    // Checkout must be rejected with 409 while blocker is not done
    const blockedCheckout = await request(app)
      .post(`/api/issues/${childId}/checkout`)
      .set('Authorization', `Bearer ${token}`)
      .send({ agentId: agent._id.toString() });
    expect(blockedCheckout.status).toBe(409);
    expect(blockedCheckout.body.blockers).toHaveLength(1);

    // Move blocker through QA -> done
    await request(app)
      .patch(`/api/issues/${blockerId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'in_review' });

    const qaPass = await request(app)
      .post(`/api/issues/${blockerId}/qa-review`)
      .set('Authorization', `Bearer ${token}`)
      .send({ passed: true, feedback: 'Schema verified.' });
    expect(qaPass.status).toBe(200);

    // Unblocked dependent must now receive a dependency_resolved wakeup
    const resolvedWakeup = await WakeupQueue.findOne({
      companyId,
      agentId: agent._id,
      targetIssueId: childId,
      triggerType: 'dependency_resolved',
    });
    expect(resolvedWakeup).not.toBeNull();

    // Checkout must now succeed
    const unblockedCheckout = await request(app)
      .post(`/api/issues/${childId}/checkout`)
      .set('Authorization', `Bearer ${token}`)
      .send({ agentId: agent._id.toString() });
    expect(unblockedCheckout.status).toBe(200);
  });

  test('supports Goals hierarchy (parentGoalId, PATCH, DELETE) and Projects CRUD + completion stats', async () => {
    const parentGoalRes = await request(app)
      .post(`/api/companies/${companyId}/goals`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Launch v2 Platform' });
    expect(parentGoalRes.status).toBe(201);

    const childGoalRes = await request(app)
      .post(`/api/companies/${companyId}/goals`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Ship Billing Module', parentGoalId: parentGoalRes.body._id });
    expect(childGoalRes.status).toBe(201);
    expect(childGoalRes.body.parentGoalId).toBe(parentGoalRes.body._id);

    const patchGoalRes = await request(app)
      .patch(`/api/goals/${childGoalRes.body._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'completed' });
    expect(patchGoalRes.status).toBe(200);
    expect(patchGoalRes.body.status).toBe('completed');

    const projRes = await request(app)
      .post(`/api/companies/${companyId}/projects`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Forge Billing Service',
        repoUrl: 'https://github.com/handler002/ForgeAI',
        goalId: childGoalRes.body._id,
      });
    expect(projRes.status).toBe(201);
    const projectId = projRes.body.project._id;

    const issueRes = await request(app)
      .post(`/api/companies/${companyId}/issues`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Add Stripe Webhook', projectId, status: 'in_review' });
    expect(issueRes.status).toBe(201);
    await request(app)
      .patch(`/api/issues/${issueRes.body._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'done' });

    const listProj = await request(app)
      .get(`/api/companies/${companyId}/projects`)
      .set('Authorization', `Bearer ${token}`);
    expect(listProj.status).toBe(200);
    expect(listProj.body.projects).toHaveLength(1);
    expect(listProj.body.projects[0].totalIssues).toBe(1);
    expect(listProj.body.projects[0].doneIssues).toBe(1);

    const forbidden = await request(app)
      .get(`/api/companies/${companyId}/projects`)
      .set('Authorization', `Bearer ${otherToken}`);
    expect(forbidden.status).toBe(403);

    const delGoal = await request(app)
      .delete(`/api/goals/${childGoalRes.body._id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(delGoal.status).toBe(200);
  });

  test('manages versioned Skills, injects enabled skills into heartbeat prompts, and cleans up deleted references', async () => {
    const createSkill = await request(app)
      .post(`/api/companies/${companyId}/skills`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Strict QA Checklist',
        category: 'qa',
        contentMarkdown: 'Always verify edge cases before submitting for review.',
      });
    expect(createSkill.status).toBe(201);
    expect(createSkill.body.skill.version).toBe(1);
    const skillId = createSkill.body.skill._id;

    const updateSkill = await request(app)
      .patch(`/api/skills/${skillId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        contentMarkdown: 'Verify edge cases, unit tests, and security headers before submit_for_review.',
      });
    expect(updateSkill.status).toBe(200);
    expect(updateSkill.body.skill.version).toBe(2);

    const agent = await Agent.create({
      companyId,
      name: 'QA Specialist',
      role: 'qa',
      adapter: 'http_webhook',
      webhookUrl: 'https://example.invalid/agent-hook',
      budgetMonthlyCents: 500,
    });

    const attachRes = await request(app)
      .patch(`/api/agents/${agent._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ skillIds: [skillId] });
    expect(attachRes.status).toBe(200);
    expect(attachRes.body.skillIds).toEqual([skillId]);

    let capturedPayload = null;
    jest.spyOn(global, 'fetch').mockImplementation(async (_url, options) => {
      capturedPayload = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ content: 'Verified with attached skill.', toolCalls: [], usage: { inputTokens: 10, outputTokens: 5 } }),
      };
    });

    const run = await executeHeartbeat({ agentId: agent._id, companyId, triggerType: 'manual' });
    expect(run.status).toBe('completed');
    expect(capturedPayload.messages[0].content).toContain('Strict QA Checklist (v2)');
    expect(capturedPayload.messages[0].content).toContain('security headers before submit_for_review');
    expect(run.logs.some((l) => l.message.includes('Loaded 1 skill(s): Strict QA Checklist@v2'))).toBe(true);

    const delSkill = await request(app)
      .delete(`/api/skills/${skillId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(delSkill.status).toBe(200);
    expect(await Skill.countDocuments({ _id: skillId })).toBe(0);
    const updatedAgent = await Agent.findById(agent._id);
    expect(updatedAgent.skillIds).toHaveLength(0);
  });

  test('creates Routines, executes them via cron scheduler once per minute and via manual run, and builds Exception Inbox', async () => {
    const agent = await Agent.create({
      companyId,
      name: 'Ops Agent',
      role: 'general',
      budgetMonthlyCents: 500,
      status: 'idle',
    });

    const routineRes = await request(app)
      .post(`/api/companies/${companyId}/routines`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Daily Audit Sweep',
        agentId: agent._id.toString(),
        cronExpression: '*/5 * * * *',
        promptTemplate: 'Audit open issues and summarize blockers.',
        priority: 'high',
      });
    expect(routineRes.status).toBe(201);
    const routineId = routineRes.body.routine._id;

    // Trigger via cron scheduler at a matching minute
    const t = new Date('2026-12-04T10:15:00.000Z');
    const enqueued1 = await evaluateScheduledHeartbeats(t);
    expect(enqueued1).toBe(1);
    const enqueued2 = await evaluateScheduledHeartbeats(new Date('2026-12-04T10:15:25.000Z'));
    expect(enqueued2).toBe(0);

    const routineIssue = await Issue.findOne({ companyId, title: '[Routine] Daily Audit Sweep' });
    expect(routineIssue).not.toBeNull();

    // Populate additional exception sources for Inbox verification
    await Approval.create({ companyId, agentId: agent._id, requestedByAgentId: agent._id, type: 'hire_agent', payload: { name: 'Helper', role: 'engineer' }, status: 'pending' });
    await BudgetIncident.create({ companyId, agentId: agent._id, budgetMonthlyCents: 500, spentMonthlyMicrocents: 5000000, status: 'open' });
    await HeartbeatRun.create({ companyId, agentId: agent._id, triggerType: 'manual', status: 'failed', errorMessage: 'Upstream 502' });
    await Issue.create({ companyId, issueNumber: 99, issueKey: 'PAR-99', title: 'QA Waiting Ticket', status: 'in_review' });

    const inboxRes = await request(app)
      .get(`/api/companies/${companyId}/inbox`)
      .set('Authorization', `Bearer ${token}`);
    expect(inboxRes.status).toBe(200);
    expect(inboxRes.body.summary.approvals).toBe(1);
    expect(inboxRes.body.summary.budgetIncidents).toBe(1);
    expect(inboxRes.body.summary.failedRuns).toBe(1);
    expect(inboxRes.body.summary.qaReviews).toBe(1);
    expect(inboxRes.body.items.length).toBeGreaterThanOrEqual(4);

    // Manual routine trigger
    const runNowRes = await request(app)
      .post(`/api/routines/${routineId}/run`)
      .set('Authorization', `Bearer ${token}`);
    expect(runNowRes.status).toBe(202);
    expect(runNowRes.body.issue.title).toBe('[Routine] Daily Audit Sweep');
  });

  test('issues and revokes Agent API keys and executes scoped JSON-RPC MCP tools', async () => {
    const agent = await Agent.create({
      companyId,
      name: 'MCP Worker',
      role: 'engineer',
      budgetMonthlyCents: 500,
    });

    const issueRes = await request(app)
      .post(`/api/companies/${companyId}/issues`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Implement OAuth Callback',
        assigneeAgentId: agent._id.toString(),
      });
    const issueId = issueRes.body._id;

    // Issue API key
    const keyRes = await request(app)
      .post(`/api/agents/${agent._id}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ label: 'Cursor Background Runner' });
    expect(keyRes.status).toBe(201);
    expect(keyRes.body.rawToken).toMatch(/^fgk_/);
    const rawToken = keyRes.body.rawToken;
    const keyId = keyRes.body.apiKey._id;

    // List keys must NOT expose tokenHash or rawToken
    const listKeys = await request(app)
      .get(`/api/agents/${agent._id}/api-keys`)
      .set('Authorization', `Bearer ${token}`);
    expect(listKeys.status).toBe(200);
    expect(listKeys.body.apiKeys[0].tokenHash).toBeUndefined();

    // MCP initialize + tools/list
    const initRes = await request(app)
      .post('/api/mcp')
      .set('Authorization', `Bearer ${rawToken}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(initRes.status).toBe(200);
    expect(initRes.body.result.agent.name).toBe('MCP Worker');

    const toolsRes = await request(app)
      .post('/api/mcp')
      .set('Authorization', `Bearer ${rawToken}`)
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(toolsRes.status).toBe(200);
    expect(toolsRes.body.result.tools.map((t) => t.name)).toContain('submit_for_review');

    // MCP tools/call: checkout -> post_comment -> attach_deliverable -> submit_for_review
    const coRes = await request(app)
      .post('/api/mcp')
      .set('Authorization', `Bearer ${rawToken}`)
      .send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'checkout_issue', arguments: { issueId } } });
    expect(coRes.body.result.isError).toBe(false);

    const cmRes = await request(app)
      .post('/api/mcp')
      .set('Authorization', `Bearer ${rawToken}`)
      .send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'post_comment', arguments: { issueId, body: 'Implemented callback via MCP.' } } });
    expect(cmRes.body.result.isError).toBe(false);

    const dlRes = await request(app)
      .post('/api/mcp')
      .set('Authorization', `Bearer ${rawToken}`)
      .send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'attach_deliverable', arguments: { issueId, kind: 'url', title: 'PR #99', contentOrUrl: 'https://github.com/org/repo/pull/99' } } });
    expect(dlRes.body.result.isError).toBe(false);

    const subRes = await request(app)
      .post('/api/mcp')
      .set('Authorization', `Bearer ${rawToken}`)
      .send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'submit_for_review', arguments: { issueId, summary: 'Ready for QA' } } });
    expect(subRes.body.result.isError).toBe(false);

    const updatedIssue = await Issue.findById(issueId);
    expect(updatedIssue.status).toBe('in_review');
    expect(updatedIssue.deliverables).toHaveLength(1);
    expect(updatedIssue.lockedByRunId).toBeNull();

    // Revoke key -> MCP must reject with 401
    const revRes = await request(app)
      .delete(`/api/agents/${agent._id}/api-keys/${keyId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(revRes.status).toBe(200);

    const blockedMcp = await request(app)
      .post('/api/mcp')
      .set('Authorization', `Bearer ${rawToken}`)
      .send({ jsonrpc: '2.0', id: 7, method: 'tools/list' });
    expect(blockedMcp.status).toBe(401);
  });

  test('resumes unlocked in_progress tickets and completes multi-turn deliverable submission', async () => {
    const prevGeminiKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'AIzaFakeTestKeyForMultiTurn';

    try {
      const agent = await Agent.create({
        companyId,
        name: 'MultiTurn WebBuilder',
        role: 'engineer',
        adapter: 'gemini_llm',
        model: 'gemini-3.5-flash-lite',
        budgetMonthlyCents: 500,
      });

      const inProgressIssue = await Issue.create({
        companyId,
        issueNumber: 120,
        issueKey: 'PAR-120',
        title: 'Build Portfolio Website',
        status: 'in_progress',
        assigneeAgentId: agent._id,
        lockedByRunId: null,
      });

      let callNum = 0;
      jest.spyOn(global, 'fetch').mockImplementation(async () => {
        callNum += 1;
        if (callNum === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              candidates: [
                {
                  content: {
                    parts: [
                      { text: 'Starting build' },
                      { functionCall: { name: 'post_comment', args: { body: 'Starting portfolio HTML build.' } } },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        name: 'attach_deliverable',
                        args: {
                          kind: 'markdown',
                          label: 'Portfolio HTML',
                          url: '<!doctype html><html><body><h1>Portfolio</h1></body></html>',
                        },
                      },
                    },
                    {
                      functionCall: {
                        name: 'submit_for_review',
                        args: { summary: 'Attached portfolio HTML and ready for QA.' },
                      },
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 40, totalTokenCount: 190 },
          }),
        };
      });

      const run = await executeHeartbeat({ agentId: agent._id, companyId, triggerType: 'manual' });
      expect(callNum).toBe(2);
      expect(run.status).toBe('completed');
      expect(run.inputTokens).toBe(250);
      expect(run.outputTokens).toBe(60);

      const refreshed = await Issue.findById(inProgressIssue._id);
      expect(refreshed.status).toBe('in_review');
      expect(refreshed.deliverables).toHaveLength(1);
      expect(refreshed.deliverables[0].contentOrUrl).toContain('<!doctype html>');
    } finally {
      if (prevGeminiKey === undefined) {
        delete process.env.GEMINI_API_KEY;
      } else {
        process.env.GEMINI_API_KEY = prevGeminiKey;
      }
    }
  });
});
