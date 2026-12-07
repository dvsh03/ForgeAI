const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../../src/app');
const {
  Company,
  Agent,
  Goal,
  Issue,
  HeartbeatRun,
  WakeupQueue,
  ActivityLog,
} = require('../../src/models');
const { validateExternalUrl } = require('../../src/utils/ssrfGuard');
const { escapeCSV } = require('../../src/utils/csvExport');
const { validateBlockedByDAG } = require('../../src/services/issueDependencyService');
const {
  enqueueWakeup,
  canAgentExecute,
  processPendingWakeups,
} = require('../../src/services/wakeupQueue');
const { sweepZombieLocks } = require('../../src/services/watchdog');
const { executeHeartbeat } = require('../../src/services/heartbeatEngine');

describe('Backend Bugfix Regression Suite', () => {
  let tokenA;
  let companyAId;
  let tokenB;
  let companyBId;

  beforeEach(async () => {
    const regA = await request(app).post('/api/auth/register').send({
      name: 'Owner Alpha',
      email: `alpha-${Date.now()}@test.com`,
      password: 'Password123!',
    });
    tokenA = regA.body.token;

    const compA = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Forge AI', issuePrefix: 'FORGE' });
    companyAId = compA.body.company._id;

    const regB = await request(app).post('/api/auth/register').send({
      name: 'Owner Beta',
      email: `beta-${Date.now()}@test.com`,
      password: 'Password123!',
    });
    tokenB = regB.body.token;

    const compB = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ name: 'Beta Corp', issuePrefix: 'BET' });
    companyBId = compB.body.company._id;
  });

  test('scopes issues, goals, and runs strictly to resolved company even for demo slugs', async () => {
    await Issue.create({
      companyId: companyAId,
      issueNumber: 1,
      issueKey: 'FORGE-1',
      title: 'Alpha Private Issue',
    });
    await Issue.create({
      companyId: companyBId,
      issueNumber: 1,
      issueKey: 'BET-1',
      title: 'Beta Private Issue',
    });

    await Goal.create({ companyId: companyAId, title: 'Alpha Goal' });
    await Goal.create({ companyId: companyBId, title: 'Beta Goal' });

    const agentA = await Agent.create({ companyId: companyAId, name: 'A1', role: 'CEO' });
    const agentB = await Agent.create({ companyId: companyBId, name: 'B1', role: 'CEO' });
    await HeartbeatRun.create({ companyId: companyAId, agentId: agentA._id, status: 'completed' });
    await HeartbeatRun.create({ companyId: companyBId, agentId: agentB._id, status: 'completed' });

    const slugIssuesRes = await request(app)
      .get('/api/companies/demo_company_1/issues')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(slugIssuesRes.status).toBe(200);
    expect(slugIssuesRes.body.map((i) => i.issueKey)).toEqual(['FORGE-1']);

    const slugGoalsRes = await request(app)
      .get('/api/companies/default/goals')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(slugGoalsRes.status).toBe(200);
    expect(slugGoalsRes.body.map((g) => g.title)).toEqual(['Alpha Goal']);

    const runsBRes = await request(app)
      .get('/api/runs')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(runsBRes.status).toBe(200);
    expect(runsBRes.body).toHaveLength(1);
    expect(String(runsBRes.body[0].companyId)).toBe(String(companyBId));

    const slugRunsRes = await request(app)
      .get('/api/runs?companyId=demo_company_1')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(slugRunsRes.status).toBe(200);
    expect(slugRunsRes.body).toHaveLength(1);
    expect(String(slugRunsRes.body[0].companyId)).toBe(String(companyAId));
  });

  test('checkout endpoint acquires atomic lock and rejects concurrent run with 409', async () => {
    const agent = await Agent.create({ companyId: companyAId, name: 'Worker', role: 'engineer' });
    const issue = await Issue.create({
      companyId: companyAId,
      issueNumber: 2,
      issueKey: 'FORGE-2',
      title: 'Checkout Test',
      status: 'todo',
      assigneeAgentId: agent._id,
    });

    const run1 = new mongoose.Types.ObjectId();
    const first = await request(app)
      .post(`/api/issues/${issue._id}/checkout`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ runId: run1 });
    expect(first.status).toBe(200);
    expect(String(first.body.issue.lockedByRunId)).toBe(String(run1));
    expect(first.body.issue.status).toBe('in_progress');

    const run2 = new mongoose.Types.ObjectId();
    const conflict = await request(app)
      .post(`/api/issues/${issue._id}/checkout`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ runId: run2 });
    expect(conflict.status).toBe(409);
    expect(String(conflict.body.lockedByRunId)).toBe(String(run1));
  });

  test('qa-review clears checkout lock, queues targetIssueId wakeup, and @CTO mentions match case-insensitively', async () => {
    const cto = await Agent.create({ companyId: companyAId, name: 'Ada', role: 'CTO' });
    const issue = await Issue.create({
      companyId: companyAId,
      issueNumber: 3,
      issueKey: 'FORGE-3',
      title: 'QA Lock Test',
      status: 'in_review',
      assigneeAgentId: cto._id,
      lockedByRunId: new mongoose.Types.ObjectId(),
      lockExpiresAt: new Date(Date.now() + 60000),
    });

    const qaRes = await request(app)
      .post(`/api/issues/${issue._id}/qa-review`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ passed: false, feedback: 'Needs unit test coverage.' });
    expect(qaRes.status).toBe(200);
    expect(qaRes.body.issue.status).toBe('todo');
    expect(qaRes.body.issue.lockedByRunId).toBeNull();
    expect(qaRes.body.issue.lockExpiresAt).toBeNull();

    let queued = await WakeupQueue.findOne({ companyId: companyAId, agentId: cto._id, status: 'queued' });
    expect(queued).toBeTruthy();
    expect(String(queued.targetIssueId)).toBe(String(issue._id));

    await WakeupQueue.deleteMany({});

    const commentRes = await request(app)
      .post(`/api/issues/${issue._id}/comments`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ content: 'Paging @CTO for review' });
    expect(commentRes.status).toBe(201);

    queued = await WakeupQueue.findOne({ companyId: companyAId, agentId: cto._id, status: 'queued' });
    expect(queued).toBeTruthy();
    expect(queued.triggerType).toBe('mention');
  });

  test('wakeupQueue preserves targetIssueId, drains via processPendingWakeups, and enforces lastHeartbeatAt cooldown', async () => {
    const agent = await Agent.create({ companyId: companyAId, name: 'Dev', role: 'engineer' });
    const issue = await Issue.create({
      companyId: companyAId,
      issueNumber: 4,
      issueKey: 'FORGE-4',
      title: 'Queued Wakeup Work',
      status: 'todo',
      assigneeAgentId: agent._id,
    });

    const { wakeup } = await enqueueWakeup({
      companyId: companyAId,
      agentId: agent._id,
      triggerType: 'assignment',
      targetIssueId: issue._id,
    });
    expect(String(wakeup.targetIssueId)).toBe(String(issue._id));

    const calls = [];
    const dispatched = await processPendingWakeups({
      runExecutor: async (params) => {
        calls.push(params);
        await HeartbeatRun.findByIdAndUpdate(params.existingRunId, { status: 'completed', endedAt: new Date() });
        await WakeupQueue.findByIdAndUpdate(params.wakeupId, { status: 'completed', processedAt: new Date() });
      },
    });
    expect(dispatched).toBe(1);
    expect(calls).toHaveLength(1);
    expect(String(calls[0].issueId)).toBe(String(issue._id));

    await Agent.findByIdAndUpdate(agent._id, { lastHeartbeatAt: new Date(), status: 'idle' });
    const autoCheck = await canAgentExecute(companyAId, agent._id, 'assignment');
    expect(autoCheck.allowed).toBe(false);
    expect(autoCheck.reason).toBe('COOLDOWN_ACTIVE');

    const manualCheck = await canAgentExecute(companyAId, agent._id, 'manual');
    expect(manualCheck.allowed).toBe(true);
  });

  test('watchdog sweep passes enum validation and preserves paused or terminated agents', async () => {
    const pausedAgent = await Agent.create({
      companyId: companyAId,
      name: 'Paused',
      role: 'engineer',
      status: 'paused',
    });
    const orphanRun = await HeartbeatRun.create({
      companyId: companyAId,
      agentId: pausedAgent._id,
      status: 'running',
      startedAt: new Date(Date.now() - 15 * 60 * 1000),
    });

    await sweepZombieLocks();

    const updatedRun = await HeartbeatRun.findById(orphanRun._id);
    expect(updatedRun.status).toBe('stalled');
    expect(updatedRun.endedAt).toBeTruthy();
    expect(updatedRun.logs[0].level).toBe('warn');

    const updatedAgent = await Agent.findById(pausedAgent._id);
    expect(updatedAgent.status).toBe('paused');
  });

  test('executeHeartbeat marks pre-created run failed on pre-flight rejection and supports terminated status', async () => {
    const terminatedAgent = await Agent.create({
      companyId: companyAId,
      name: 'Retired',
      role: 'engineer',
      status: 'terminated',
    });
    const run = await HeartbeatRun.create({
      companyId: companyAId,
      agentId: terminatedAgent._id,
      status: 'running',
      startedAt: new Date(),
    });

    await expect(
      executeHeartbeat({
        agentId: terminatedAgent._id,
        companyId: companyAId,
        triggerType: 'manual',
        existingRunId: run._id,
      })
    ).rejects.toThrow(/AGENT_TERMINATED/);

    const failedRun = await HeartbeatRun.findById(run._id);
    expect(failedRun.status).toBe('failed');
    expect(failedRun.endedAt).toBeTruthy();
    expect(failedRun.errorMessage).toContain('AGENT_TERMINATED');
  });

  test('DELETE /api/issues/:id blocks active locks with 409, deletes unlocked issue, and cleans blockers', async () => {
    const blocker = await Issue.create({
      companyId: companyAId,
      issueNumber: 101,
      issueKey: 'FIX-101',
      title: 'Blocker Issue',
    });
    const dependent = await Issue.create({
      companyId: companyAId,
      issueNumber: 102,
      issueKey: 'FIX-102',
      title: 'Dependent Issue',
      blockedBy: [blocker._id],
      lockedByRunId: new mongoose.Types.ObjectId(),
      lockExpiresAt: new Date(Date.now() + 60_000),
    });

    const lockedRes = await request(app)
      .delete(`/api/issues/${dependent._id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(lockedRes.status).toBe(409);

    const delRes = await request(app)
      .delete(`/api/issues/${blocker._id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.deleted).toBe(true);
    expect(await Issue.findById(blocker._id)).toBeNull();

    const refreshedDep = await Issue.findById(dependent._id);
    expect(refreshedDep.blockedBy).toHaveLength(0);
  });

  test('security regressions: secret audit redaction, custom model host exfil guard, IPv6 SSRF, CSV injection, upload folder injection, and diamond DAG', async () => {
    const secretVal = 'gsk_super_secret_audit_test_99999';
    const secRes = await request(app)
      .post(`/api/companies/${companyAId}/secrets`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ key: 'GROQ_API_KEY', value: secretVal });
    expect(secRes.status).toBe(201);

    // Wait briefly for res.on('finish') audit log write
    await new Promise((r) => setTimeout(r, 150));
    const logs = await ActivityLog.find({ companyId: companyAId }).lean();
    expect(JSON.stringify(logs)).not.toContain(secretVal);

    // Custom untrusted baseUrl on /secrets/models must never receive Vault key header
    let capturedHeaders = null;
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (_url, opts) => {
      capturedHeaders = opts?.headers || {};
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    });
    const modRes = await request(app)
      .get(`/api/companies/${companyAId}/secrets/models?adapterType=openai_compatible&secretKeyName=GROQ_API_KEY&baseUrl=https://evil.example.com/v1`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(modRes.status).toBe(200);
    if (capturedHeaders) {
      expect(JSON.stringify(capturedHeaders)).not.toContain(secretVal);
    }
    fetchSpy.mockRestore();

    // IPv4-mapped IPv6 & link-local IPv6 SSRF guards
    await expect(validateExternalUrl('http://[::ffff:127.0.0.1]/')).rejects.toThrow(/Blocked/i);
    await expect(validateExternalUrl('http://[::ffff:169.254.169.254]/latest/meta-data/')).rejects.toThrow(/Blocked/i);
    await expect(validateExternalUrl('http://[fe9f::1]/')).rejects.toThrow(/Blocked/i);

    // CSV formula injection neutralization
    expect(escapeCSV('=cmd|"/C calc"!A0')).toBe('"\'=cmd|""/C calc""!A0"');
    expect(escapeCSV('@SUM(1+1)')).toBe('"\'@SUM(1+1)"');

    // Upload folder parameter injection rejection
    const badUpload = await request(app)
      .post('/api/uploads/sign')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ folder: 'bad&overwrite=true' });
    expect(badUpload.status).toBe(400);

    // Diamond DAG dependency allowed cleanly (A -> [B, C], both B & C -> D)
    const d = await Issue.create({ companyId: companyAId, issueNumber: 201, issueKey: 'FIX-201', title: 'Root D' });
    const b = await Issue.create({ companyId: companyAId, issueNumber: 202, issueKey: 'FIX-202', title: 'Branch B', blockedBy: [d._id] });
    const c = await Issue.create({ companyId: companyAId, issueNumber: 203, issueKey: 'FIX-203', title: 'Branch C', blockedBy: [d._id] });
    const a = await Issue.create({ companyId: companyAId, issueNumber: 204, issueKey: 'FIX-204', title: 'Leaf A' });

    const diamond = await validateBlockedByDAG({ companyId: companyAId, issueId: a._id, blockedBy: [b._id, c._id] });
    expect(diamond.valid).toBe(true);
    expect(diamond.ids).toHaveLength(2);
  });

  test('auth register and login send Welcome and Welcome Back notification emails non-blockingly', async () => {
    const emailService = require('../../src/services/emailService');
    const welcomeSpy = jest.spyOn(emailService, 'sendWelcomeEmail').mockResolvedValue({ delivery: 'in_app', provider: 'in_app' });
    const signInSpy = jest.spyOn(emailService, 'sendSignInNotificationEmail').mockResolvedValue({ delivery: 'in_app', provider: 'in_app' });

    const testEmail = `welcome-${Date.now()}@gmail.com`;
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Welcome Tester',
      email: testEmail,
      password: 'Password123!',
    });
    expect(regRes.status).toBe(201);
    expect(welcomeSpy).toHaveBeenCalledWith({
      email: testEmail,
      name: 'Welcome Tester',
    });

    const loginRes = await request(app).post('/api/auth/login').send({
      email: testEmail,
      password: 'Password123!',
    });
    expect(loginRes.status).toBe(200);
    expect(signInSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        email: testEmail,
        name: 'Welcome Tester',
        method: 'Password',
      })
    );

    welcomeSpy.mockRestore();
    signInSpy.mockRestore();
  });
});
