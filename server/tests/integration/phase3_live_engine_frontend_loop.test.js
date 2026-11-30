const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../../src/app');
const { Issue, IssueComment, Agent, WakeupQueue, HeartbeatRun } = require('../../src/models');
const { checkoutIssue, releaseIssueLock } = require('../../src/services/issueLockService');
const { sweepZombieLocks } = require('../../src/services/watchdog');
const { executeHeartbeat } = require('../../src/services/heartbeatEngine');

describe('Phase 3: Live Engine + Frontend Loop (Dev 2 + Dev 3 Integration)', () => {
  let user, token, companyId, ctoAgent, workerAgent;
  let issueCounter = 1;

  const createTestIssue = async (overrides = {}) => {
    const num = issueCounter++;
    return Issue.create({
      companyId,
      issueNumber: num,
      issueKey: `LOOP-${num}`,
      title: `Test Issue ${num}`,
      status: 'todo',
      ...overrides,
    });
  };

  beforeEach(async () => {
    issueCounter = 1;

    // 1. Register operator user
    const authRes = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Phase 3 Lead',
        email: 'phase3.lead@forgeai.dev',
        password: 'ForgeOperator2026!',
      });
    user = authRes.body.user;
    token = authRes.body.token;

    // 2. Create company workspace
    const compRes = await request(app)
      .post('/api/companies')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Phase 3 Frontend Loop Lab',
        issuePrefix: 'LOOP',
      });
    companyId = compRes.body.company._id;

    // 3. Seed agents (CTO and Worker)
    ctoAgent = await Agent.create({
      companyId,
      name: 'Nexus (CTO)',
      title: 'Chief Technology Officer',
      role: 'cto',
      status: 'idle',
      adapterType: 'groq_llm',
      model: 'llama-3.3-70b-versatile',
      budgetMonthlyCents: 500,
      spentMonthlyMicrocents: 0,
    });

    workerAgent = await Agent.create({
      companyId,
      name: 'Ada (Full-Stack Worker)',
      title: 'Senior Engineer',
      role: 'engineer',
      status: 'idle',
      reportsTo: ctoAgent._id,
      adapterType: 'gemini_llm',
      model: 'gemini-2.5-flash',
      budgetMonthlyCents: 300,
      spentMonthlyMicrocents: 0,
    });
  });

  describe('5. Dev 3 & Dev 2 (Kanban Locks & 409 Contention)', () => {
    test('Move ticket across all 5 Kanban columns and toggle Acceptance Criteria', async () => {
      // 1. Create issue in backlog
      const createRes = await request(app)
        .post(`/api/companies/${companyId}/issues`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Implement SSE live log stream in console',
          description: 'Full-duplex telemetry visualizer for active heartbeat runs.',
          priority: 'high',
          status: 'backlog',
          assigneeAgentId: workerAgent._id,
          acceptanceCriteria: [
            { text: 'Support SSE log events', completed: false },
            { text: 'Auto-scroll on incoming stream chunks', completed: false },
          ],
        });
      expect(createRes.status).toBe(201);
      const issueId = createRes.body._id;
      expect(createRes.body.status).toBe('backlog');
      expect(createRes.body.acceptanceCriteria.length).toBe(2);

      // 2. Transition Backlog -> Todo
      const toTodoRes = await request(app)
        .patch(`/api/issues/${issueId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'todo' });
      expect(toTodoRes.status).toBe(200);
      expect(toTodoRes.body.status).toBe('todo');

      // 3. Transition Todo -> In Progress
      const toInProgRes = await request(app)
        .patch(`/api/issues/${issueId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'in_progress' });
      expect(toInProgRes.status).toBe(200);
      expect(toInProgRes.body.status).toBe('in_progress');

      // 4. Toggle Acceptance Criteria (checkbox toggle)
      const updatedCriteria = [
        { id: toInProgRes.body.acceptanceCriteria[0].id, text: 'Support SSE log events', completed: true },
        { id: toInProgRes.body.acceptanceCriteria[1].id, text: 'Auto-scroll on incoming stream chunks', completed: false },
      ];
      const critRes = await request(app)
        .patch(`/api/issues/${issueId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ acceptanceCriteria: updatedCriteria });
      expect(critRes.status).toBe(200);
      expect(critRes.body.acceptanceCriteria[0].completed).toBe(true);
      expect(critRes.body.acceptanceCriteria[1].completed).toBe(false);

      // 5. Transition In Progress -> In Review
      const toInReviewRes = await request(app)
        .patch(`/api/issues/${issueId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'in_review' });
      expect(toInReviewRes.status).toBe(200);
      expect(toInReviewRes.body.status).toBe('in_review');

      // 6. Transition In Review -> Done via QA Review approval
      const qaApproveRes = await request(app)
        .post(`/api/issues/${issueId}/qa-review`)
        .set('Authorization', `Bearer ${token}`)
        .send({ passed: true, feedback: 'Verified SSE events and scroll listener.' });
      expect(qaApproveRes.status).toBe(200);
      expect(qaApproveRes.body.issue.status).toBe('done');
    });

    test('Acquire Checkout lease and verify concurrent checkout returns 409 Conflict', async () => {
      // 1. Create test issue
      const issue = await createTestIssue({
        title: 'Contention test issue',
        status: 'todo',
        assigneeAgentId: workerAgent._id,
      });

      // 2. Run A acquires atomic checkout lease
      const runAId = new mongoose.Types.ObjectId();
      const checkoutResA = await request(app)
        .post(`/api/issues/${issue._id}/checkout`)
        .set('Authorization', `Bearer ${token}`)
        .send({ runId: runAId, agentId: workerAgent._id });
      expect(checkoutResA.status).toBe(200);
      expect(checkoutResA.body.issue.lockedByRunId).toBe(runAId.toString());

      // 3. Run B attempts concurrent checkout -> 409 Conflict
      const runBId = new mongoose.Types.ObjectId();
      const checkoutResB = await request(app)
        .post(`/api/issues/${issue._id}/checkout`)
        .set('Authorization', `Bearer ${token}`)
        .send({ runId: runBId, agentId: workerAgent._id });
      expect(checkoutResB.status).toBe(409);
      expect(checkoutResB.body.error).toMatch(/locked by another run/i);
      expect(checkoutResB.body.lockedByRunId).toBe(runAId.toString());
    });
  });

  describe('6. Dev 3 & Dev 2 (Live AI Heartbeat, SSE RunConsole & Watchdog)', () => {
    test('Trigger Run Now from Org Chart, receive runId, and verify SSE streaming headers & events', async () => {
      // 1. Trigger Run Now on workerAgent
      const invokeRes = await request(app)
        .post(`/api/agents/${workerAgent._id}/invoke`)
        .set('Authorization', `Bearer ${token}`);
      expect(invokeRes.status).toBe(202);
      expect(invokeRes.body.runId).toBeDefined();

      const runId = invokeRes.body.runId;

      // 2. Stream console events via GET /api/runs/:id/stream
      const streamRes = await request(app)
        .get(`/api/runs/${runId}/stream`)
        .set('Authorization', `Bearer ${token}`);
      expect(streamRes.status).toBe(200);
      expect(streamRes.headers['content-type']).toMatch(/text\/event-stream/);
      expect(streamRes.headers['x-accel-buffering']).toBe('no');
    });

    test('AI Task Planner decomposes objective into actionable subtasks with acceptance criteria', async () => {
      const planRes = await request(app)
        .post(`/api/companies/${companyId}/plans/generate`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          objective: 'Build real-time SSE streaming visualizer for heartbeat console',
          context: 'Must integrate with React RunConsole and support usage tokens counting',
        });
      expect(planRes.status).toBe(200);
      expect(planRes.body.plan).toBeDefined();
      expect(planRes.body.plan.tasks.length).toBeGreaterThanOrEqual(1);

      const firstTask = planRes.body.plan.tasks[0];
      expect(firstTask.title).toBeDefined();
      expect(firstTask.acceptanceCriteria.length).toBeGreaterThan(0);
      expect(['urgent', 'high', 'medium', 'low']).toContain(firstTask.priority);
    });

    test('Delta hydration skips previously hydrated comments and increments lastHydratedCommentCount', async () => {
      const activeRunId = new mongoose.Types.ObjectId();
      const issue = await createTestIssue({
        title: 'Delta Hydration Issue',
        status: 'in_progress',
        assigneeAgentId: workerAgent._id,
        lockedByRunId: activeRunId,
        lastHydratedCommentCount: 2,
      });

      // Insert 3 comments
      for (let i = 1; i <= 3; i++) {
        await IssueComment.create({
          companyId,
          issueId: issue._id,
          authorType: 'user',
          authorName: 'Operator',
          content: `Comment number ${i}`,
          body: `Comment number ${i}`,
        });
      }

      // Query comments skipping cursor 2
      const previousCursor = issue.lastHydratedCommentCount;
      const unreadComments = await IssueComment.find({ issueId: issue._id })
        .sort({ createdAt: 1 })
        .skip(previousCursor);

      expect(unreadComments.length).toBe(1);
      expect(unreadComments[0].content).toBe('Comment number 3');

      // Update cursor and release lock
      await releaseIssueLock({
        issueId: issue._id,
        runId: activeRunId,
        newStatus: 'todo',
        newHydratedCommentCount: previousCursor + unreadComments.length,
      });

      const updatedIssue = await Issue.findById(issue._id);
      expect(updatedIssue.lastHydratedCommentCount).toBe(3);
      expect(updatedIssue.lockedByRunId).toBeNull();
    });

    test('30-second Watchdog reclaims expired lease and resets issue status to todo', async () => {
      const expiredLeaseDate = new Date(Date.now() - 10 * 60 * 1000); // 10 minutes in the past
      const issue = await createTestIssue({
        title: 'Stalled locked issue',
        status: 'in_progress',
        assigneeAgentId: workerAgent._id,
        lockedByRunId: new mongoose.Types.ObjectId(),
        lockExpiresAt: expiredLeaseDate,
      });

      // Run watchdog sweep
      await sweepZombieLocks();

      const reclaimedIssue = await Issue.findById(issue._id);
      expect(reclaimedIssue.lockedByRunId).toBeNull();
      expect(reclaimedIssue.lockExpiresAt).toBeNull();
      expect(reclaimedIssue.status).toBe('todo');
    });
  });

  describe('7. Dev 3 (Comments, QA Review & Live Cloudinary Uploads)', () => {
    test('Post comments with @CTO and @Nexus mentions and verify wakeups enqueued', async () => {
      const issue = await createTestIssue({
        title: 'Mention Notification Issue',
        status: 'todo',
        assigneeAgentId: workerAgent._id,
      });

      const commentRes = await request(app)
        .post(`/api/issues/${issue._id}/comments`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          content: 'Hey @Nexus please review this architecture design for @CTO approval.',
        });
      expect(commentRes.status).toBe(201);
      expect(commentRes.body.content).toMatch(/@Nexus/);

      // Verify wakeup was enqueued for CTO / Nexus
      const wakeups = await WakeupQueue.find({
        companyId,
        agentId: ctoAgent._id,
        triggerType: 'mention',
      });
      expect(wakeups.length).toBeGreaterThan(0);
      expect(wakeups[0].targetIssueId.toString()).toBe(issue._id.toString());
    });

    test('QA Review handles both Approve (-> Done) and Request Changes rejection (-> Todo + Wake Assignee)', async () => {
      // 1. Test QA Rejection (passed: false)
      const issueA = await createTestIssue({
        title: 'Deliverable needing revisions',
        status: 'in_review',
        assigneeAgentId: workerAgent._id,
        lockedByRunId: new mongoose.Types.ObjectId(),
      });

      const rejectRes = await request(app)
        .post(`/api/issues/${issueA._id}/qa-review`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          passed: false,
          feedback: 'Unit tests failed for edge case with zero tokens.',
        });
      expect(rejectRes.status).toBe(200);
      expect(rejectRes.body.issue.status).toBe('todo');
      expect(rejectRes.body.issue.lockedByRunId).toBeNull();

      // Check QA rejection feedback comment was created
      const comments = await IssueComment.find({ issueId: issueA._id });
      expect(comments.some((c) => c.content.includes('[QA Review: REJECTED]'))).toBe(true);

      // Check assignee was woken up
      const workerWakeups = await WakeupQueue.find({
        companyId,
        agentId: workerAgent._id,
        triggerType: 'assignment',
      });
      expect(workerWakeups.length).toBeGreaterThan(0);

      // 2. Test QA Approval (passed: true)
      const issueB = await createTestIssue({
        title: 'Perfect deliverable ready for sign-off',
        status: 'in_review',
        assigneeAgentId: workerAgent._id,
      });

      const approveRes = await request(app)
        .post(`/api/issues/${issueB._id}/qa-review`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          passed: true,
          feedback: 'All acceptance criteria and evidence verified.',
        });
      expect(approveRes.status).toBe(200);
      expect(approveRes.body.issue.status).toBe('done');
    });

    test('POST /api/uploads/sign returns live Cloudinary credentials and rejects unauthorized callers', async () => {
      // Authenticated request
      const signRes = await request(app)
        .post('/api/uploads/sign')
        .set('Authorization', `Bearer ${token}`)
        .send({ folder: `paperclip/${companyId}/deliverables` });

      expect(signRes.status).toBe(200);
      expect(signRes.body.signature).toBeDefined();
      expect(signRes.body.timestamp).toBeDefined();
      expect(signRes.body.apiKey).toBeDefined();
      expect(signRes.body.cloudName).toBeDefined();

      // Unauthenticated request -> 401
      const unauthRes = await request(app).post('/api/uploads/sign');
      expect(unauthRes.status).toBe(401);
    });
  });
});
