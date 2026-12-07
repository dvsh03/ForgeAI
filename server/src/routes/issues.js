const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { Issue, IssueComment, Agent, Goal, Project, Routine, WakeupQueue } = require('../models');
const { checkoutIssue } = require('../services/issueLockService');
const {
  getUnfinishedBlockers,
  validateBlockedByDAG,
  notifyUnblockedDependents,
} = require('../services/issueDependencyService');
const { allocateIssueKey } = require('../utils/issueKey');
const { callGemini } = require('../adapters/geminiAdapter');
const { enqueueWakeup } = require('../services/wakeupQueue');
const { authenticateJWT, requireCompanyMember } = require('../middleware/auth');

router.use(authenticateJWT);

const loadIssueAndRequireMember = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ error: 'Issue not found' });
    }
    const issue = await Issue.findById(id);
    if (!issue) {
      return res.status(404).json({ error: 'Issue not found' });
    }
    req.issue = issue;
    req.companyId = issue.companyId;
    return requireCompanyMember(req, res, next);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};

// ── GET /api/companies/:cid/issues ──────────────────────────
router.get('/companies/:cid/issues', requireCompanyMember, async (req, res) => {
  try {
    const companyId = req.company ? req.company._id : req.params.cid;
    const issues = await Issue.find({ companyId }).sort({ createdAt: -1 });
    res.json(issues);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/companies/:cid/issues ─────────────────────────
router.post('/companies/:cid/issues', requireCompanyMember, async (req, res) => {
  try {
    const { title, description, priority, status, assigneeAgentId, goalId, projectId, blockedBy, acceptanceCriteria } = req.body || {};

    const companyId = req.company._id;

    let resolvedAssigneeId = null;
    if (assigneeAgentId) {
      if (!mongoose.Types.ObjectId.isValid(assigneeAgentId)) {
        return res.status(400).json({ error: 'Invalid assignee agent ID format' });
      }
      const agent = await Agent.findOne({ _id: assigneeAgentId, companyId }).select('_id');
      if (!agent) return res.status(400).json({ error: 'Assignee agent must belong to this company' });
      resolvedAssigneeId = agent._id;
    }

    let resolvedGoalId = null;
    if (goalId) {
      if (!mongoose.Types.ObjectId.isValid(goalId)) {
        return res.status(400).json({ error: 'Invalid goal ID format' });
      }
      const goalDoc = await Goal.findOne({ _id: goalId, companyId }).select('_id');
      if (!goalDoc) return res.status(400).json({ error: 'Goal must belong to this company' });
      resolvedGoalId = goalDoc._id;
    }

    let resolvedProjectId = null;
    if (projectId) {
      if (!mongoose.Types.ObjectId.isValid(projectId)) {
        return res.status(400).json({ error: 'Invalid project ID format' });
      }
      const project = await Project.findOne({ _id: projectId, companyId });
      if (!project) return res.status(400).json({ error: 'Project must belong to this company' });
      resolvedProjectId = project._id;
    }

    let resolvedBlockedBy = [];
    if (blockedBy !== undefined) {
      const dag = await validateBlockedByDAG({ companyId, blockedBy });
      if (!dag.valid) {
        return res.status(400).json({ error: dag.error });
      }
      resolvedBlockedBy = dag.ids;
    }

    let keyInfo = { issueNumber: 1, issueKey: `PAP-${Date.now().toString().slice(-4)}` };

    try {
      keyInfo = await allocateIssueKey(companyId);
    } catch (e) {
      const prefix = req.company?.issuePrefix || 'FORGE';
      keyInfo = { issueNumber: Math.floor(Math.random() * 1000) + 1, issueKey: `${prefix}-${Math.floor(Math.random() * 1000) + 1}` };
    }

    const issue = await Issue.create({
      companyId,
      issueNumber: keyInfo.issueNumber,
      issueKey: keyInfo.issueKey,
      title: typeof title === 'string' && title.trim() ? title.trim() : 'Untitled Issue',
      description: typeof description === 'string' ? description : '',
      priority: ['low', 'medium', 'high', 'urgent'].includes(priority) ? priority : 'medium',
      status: ['backlog', 'todo', 'in_progress', 'in_review', 'done'].includes(status) ? status : 'todo',
      assigneeAgentId: resolvedAssigneeId,
      goalId: resolvedGoalId,
      projectId: resolvedProjectId,
      blockedBy: resolvedBlockedBy,
      acceptanceCriteria: Array.isArray(acceptanceCriteria)
        ? acceptanceCriteria
            .filter((c) => c !== null && c !== undefined)
            .map((c, i) => ({
              id: typeof c === 'object' && c.id ? String(c.id) : `crit_${i + 1}`,
              text: String(typeof c === 'object' ? (c.text ?? '') : c),
              completed: Boolean(typeof c === 'object' && c.completed),
            }))
        : [],
    });

    // If an agent is assigned and no unfinished blockers exist, enqueue wakeup trigger
    if (issue.assigneeAgentId) {
      try {
        const blockers = await getUnfinishedBlockers({
          companyId,
          blockedByIds: issue.blockedBy,
        });
        if (blockers.length === 0) {
          await enqueueWakeup({
            companyId,
            agentId: issue.assigneeAgentId,
            triggerType: 'assignment',
            targetIssueId: issue._id,
            payload: { issueId: issue._id },
          });
        }
      } catch (qErr) {
        // non-blocking
      }
    }

    res.status(201).json(issue);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/companies/:cid/goals ───────────────────────────
router.get('/companies/:cid/goals', requireCompanyMember, async (req, res) => {
  try {
    const companyId = req.company ? req.company._id : req.params.cid;
    const goals = await Goal.find({ companyId }).sort({ createdAt: -1 });
    res.json(goals);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/companies/:cid/goals ──────────────────────────
router.post('/companies/:cid/goals', requireCompanyMember, async (req, res) => {
  try {
    const companyId = req.company ? req.company._id : req.params.cid;
    const { title, description = '', status = 'active', targetDate = null, parentGoalId = null } = req.body;

    if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) {
      return res.status(400).json({ error: 'Goal title is required (max 200 characters)' });
    }
    if (typeof description !== 'string' || description.length > 2000) {
      return res.status(400).json({ error: 'Goal description cannot exceed 2000 characters' });
    }
    if (!['active', 'completed', 'paused', 'archived'].includes(status)) {
      return res.status(400).json({ error: 'Invalid goal status' });
    }

    let resolvedParentGoalId = null;
    if (parentGoalId) {
      if (!mongoose.Types.ObjectId.isValid(parentGoalId)) {
        return res.status(400).json({ error: 'Invalid parentGoalId format' });
      }
      const parentGoal = await Goal.findOne({ _id: parentGoalId, companyId });
      if (!parentGoal) {
        return res.status(400).json({ error: 'Parent goal must belong to this company' });
      }
      resolvedParentGoalId = parentGoal._id;
    }

    let parsedTargetDate = null;
    if (targetDate) {
      parsedTargetDate = new Date(targetDate);
      if (Number.isNaN(parsedTargetDate.getTime())) {
        return res.status(400).json({ error: 'Invalid targetDate value' });
      }
    }

    const goal = await Goal.create({
      companyId,
      parentGoalId: resolvedParentGoalId,
      title: title.trim(),
      description: description.trim(),
      status,
      targetDate: parsedTargetDate,
      createdByUserId: req.user ? req.user._id : null,
    });

    res.status(201).json(goal);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PATCH /api/goals/:id ─────────────────────────────────────
router.patch('/goals/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ error: 'Goal not found' });
    }
    const goal = await Goal.findById(req.params.id);
    if (!goal) return res.status(404).json({ error: 'Goal not found' });
    req.companyId = goal.companyId;
    req.params.cid = goal.companyId.toString();

    return requireCompanyMember(req, res, async () => {
      const { title, description, status, targetDate, parentGoalId } = req.body;
      if (title !== undefined) {
        if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) {
          return res.status(400).json({ error: 'Goal title is required (max 200 characters)' });
        }
        goal.title = title.trim();
      }
      if (description !== undefined) {
        if (typeof description !== 'string' || description.length > 2000) {
          return res.status(400).json({ error: 'Goal description cannot exceed 2000 characters' });
        }
        goal.description = description.trim();
      }
      if (status !== undefined) {
        if (!['active', 'completed', 'paused', 'archived'].includes(status)) {
          return res.status(400).json({ error: 'Invalid goal status' });
        }
        goal.status = status;
      }
      if (targetDate !== undefined) {
        if (!targetDate) {
          goal.targetDate = null;
        } else {
          const parsedTargetDate = new Date(targetDate);
          if (Number.isNaN(parsedTargetDate.getTime())) {
            return res.status(400).json({ error: 'Invalid targetDate value' });
          }
          goal.targetDate = parsedTargetDate;
        }
      }
      if (parentGoalId !== undefined) {
        if (!parentGoalId) {
          goal.parentGoalId = null;
        } else {
          if (!mongoose.Types.ObjectId.isValid(parentGoalId) || String(parentGoalId) === goal._id.toString()) {
            return res.status(400).json({ error: 'Invalid parentGoalId' });
          }
          const parentGoal = await Goal.findOne({ _id: parentGoalId, companyId: goal.companyId });
          if (!parentGoal) return res.status(400).json({ error: 'Parent goal must belong to this company' });
          goal.parentGoalId = parentGoal._id;
        }
      }
      await goal.save();
      return res.status(200).json(goal);
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── DELETE /api/goals/:id ────────────────────────────────────
router.delete('/goals/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ error: 'Goal not found' });
    }
    const goal = await Goal.findById(req.params.id);
    if (!goal) return res.status(404).json({ error: 'Goal not found' });
    req.companyId = goal.companyId;
    req.params.cid = goal.companyId.toString();

    return requireCompanyMember(req, res, async () => {
      await Promise.all([
        Issue.updateMany({ companyId: goal.companyId, goalId: goal._id }, { $set: { goalId: null } }),
        Project.updateMany({ companyId: goal.companyId, goalId: goal._id }, { $set: { goalId: null } }),
        Routine.updateMany({ companyId: goal.companyId, goalId: goal._id }, { $set: { goalId: null } }),
        Goal.updateMany({ companyId: goal.companyId, parentGoalId: goal._id }, { $set: { parentGoalId: null } }),
      ]);
      await goal.deleteOne();
      return res.status(200).json({ deleted: true, goalId: req.params.id });
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── GET /api/issues/:id ─────────────────────────────────────
router.get('/issues/:id', loadIssueAndRequireMember, async (req, res) => {
  res.json(req.issue);
});

// ── PATCH /api/issues/:id ───────────────────────────────────
router.patch('/issues/:id', loadIssueAndRequireMember, async (req, res) => {
  try {
    const { id } = req.params;
    const previousAssigneeId = req.issue.assigneeAgentId ? req.issue.assigneeAgentId.toString() : null;
    const previousStatus = req.issue.status;
    const body = req.body || {};
    const allowedFields = [
      'title',
      'description',
      'status',
      'priority',
      'assigneeAgentId',
      'goalId',
      'projectId',
      'blockedBy',
      'acceptanceCriteria',
      'deliverables',
      'parentIssueId',
    ];
    const safeUpdates = {};
    for (const field of allowedFields) {
      if (body[field] !== undefined) safeUpdates[field] = body[field];
    }

    if (safeUpdates.assigneeAgentId !== undefined) {
      if (!safeUpdates.assigneeAgentId) {
        safeUpdates.assigneeAgentId = null;
      } else {
        if (!mongoose.Types.ObjectId.isValid(safeUpdates.assigneeAgentId)) {
          return res.status(400).json({ error: 'Invalid assignee agent ID format' });
        }
        const agent = await Agent.findOne({ _id: safeUpdates.assigneeAgentId, companyId: req.issue.companyId }).select('_id');
        if (!agent) return res.status(400).json({ error: 'Assignee agent must belong to this company' });
      }
    }

    if (safeUpdates.goalId !== undefined) {
      if (!safeUpdates.goalId) {
        safeUpdates.goalId = null;
      } else {
        if (!mongoose.Types.ObjectId.isValid(safeUpdates.goalId)) {
          return res.status(400).json({ error: 'Invalid goal ID format' });
        }
        const goalDoc = await Goal.findOne({ _id: safeUpdates.goalId, companyId: req.issue.companyId }).select('_id');
        if (!goalDoc) return res.status(400).json({ error: 'Goal must belong to this company' });
      }
    }

    if (safeUpdates.parentIssueId !== undefined) {
      if (!safeUpdates.parentIssueId) {
        safeUpdates.parentIssueId = null;
      } else {
        if (!mongoose.Types.ObjectId.isValid(safeUpdates.parentIssueId)) {
          return res.status(400).json({ error: 'Invalid parentIssueId format' });
        }
        const parentDoc = await Issue.findOne({ _id: safeUpdates.parentIssueId, companyId: req.issue.companyId }).select('_id');
        if (!parentDoc) return res.status(400).json({ error: 'Parent issue must belong to this company' });
      }
    }

    if (safeUpdates.projectId !== undefined) {
      if (!safeUpdates.projectId) {
        safeUpdates.projectId = null;
      } else {
        if (!mongoose.Types.ObjectId.isValid(safeUpdates.projectId)) {
          return res.status(400).json({ error: 'Invalid project ID format' });
        }
        const project = await Project.findOne({ _id: safeUpdates.projectId, companyId: req.issue.companyId });
        if (!project) return res.status(400).json({ error: 'Project must belong to this company' });
      }
    }

    if (safeUpdates.blockedBy !== undefined) {
      const dag = await validateBlockedByDAG({
        companyId: req.issue.companyId,
        issueId: id,
        blockedBy: safeUpdates.blockedBy,
      });
      if (!dag.valid) {
        return res.status(400).json({ error: dag.error });
      }
      safeUpdates.blockedBy = dag.ids;
    }

    const effectiveBlockedBy = safeUpdates.blockedBy !== undefined ? safeUpdates.blockedBy : req.issue.blockedBy;
    if (
      safeUpdates.status === 'in_progress' &&
      previousStatus !== 'in_progress' &&
      Array.isArray(effectiveBlockedBy) &&
      effectiveBlockedBy.length > 0
    ) {
      const blockers = await getUnfinishedBlockers({
        companyId: req.issue.companyId,
        blockedByIds: effectiveBlockedBy,
      });
      if (blockers.length > 0) {
        return res.status(409).json({
          error: `Issue is blocked by unfinished dependency: ${blockers.map((b) => b.issueKey || b._id).join(', ')}`,
          blockers,
        });
      }
    }

    if (
      safeUpdates.status === 'done' &&
      req.issue.status !== 'in_review' &&
      req.issue.status !== 'done'
    ) {
      return res.status(409).json({
        error: 'Evidence-based QA gate: tickets must pass through in_review before moving to done.',
      });
    }

    const updated = await Issue.findByIdAndUpdate(
      id,
      { $set: safeUpdates },
      { new: true, runValidators: true }
    );
    if (!updated) return res.status(404).json({ error: 'Issue not found' });

    if (updated.status === 'done' && previousStatus !== 'done') {
      await notifyUnblockedDependents(updated).catch(() => {});
    }

    if (
      updated.assigneeAgentId &&
      updated.assigneeAgentId.toString() !== previousAssigneeId
    ) {
      try {
        const blockers = await getUnfinishedBlockers({
          companyId: updated.companyId,
          blockedByIds: updated.blockedBy,
        });
        if (blockers.length === 0) {
          await enqueueWakeup({
            companyId: updated.companyId,
            agentId: updated.assigneeAgentId,
            triggerType: 'assignment',
            targetIssueId: updated._id,
            payload: { issueId: updated._id },
          });
        }
      } catch (qErr) {
        // non-blocking
      }
    }

    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/issues/:id/checkout ───────────────────────────
router.post('/issues/:id/checkout', loadIssueAndRequireMember, async (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body || {};
    if (body.runId !== undefined && !mongoose.Types.ObjectId.isValid(body.runId)) {
      return res.status(400).json({ error: 'Invalid runId format' });
    }
    const runId = body.runId || new mongoose.Types.ObjectId();

    let agentId = req.issue.assigneeAgentId || null;
    if (body.agentId !== undefined && body.agentId !== null) {
      if (!mongoose.Types.ObjectId.isValid(body.agentId)) {
        return res.status(400).json({ error: 'Invalid agentId format' });
      }
      const agentDoc = await Agent.findOne({ _id: body.agentId, companyId: req.issue.companyId }).select('_id');
      if (!agentDoc) return res.status(400).json({ error: 'Agent must belong to this company' });
      agentId = agentDoc._id;
    }
    const result = await checkoutIssue({
      companyId: req.issue.companyId,
      issueId: id,
      agentId,
      runId,
    });
    if (result.conflict) {
      if (result.blocked) {
        return res.status(409).json({
          error: result.error,
          blockers: result.blockers || [],
        });
      }
      const current = await Issue.findById(id).select('lockedByRunId');
      return res.status(409).json({
        error: 'Issue locked by another run',
        lockedByRunId: current ? current.lockedByRunId : null,
      });
    }
    res.json({ message: 'Lock acquired', issue: result.issue });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/issues/:id/qa-review ──────────────────────────
router.post('/issues/:id/qa-review', loadIssueAndRequireMember, async (req, res) => {
  try {
    const { id } = req.params;
    const { passed, feedback } = req.body || {};
    const targetStatus = passed ? 'done' : 'todo';
    const updated = await Issue.findByIdAndUpdate(
      id,
      { $set: { status: targetStatus, lockedByRunId: null, lockExpiresAt: null } },
      { new: true }
    );
    if (!updated) {
      return res.status(404).json({ error: 'Issue not found' });
    }
    if (typeof feedback === 'string' && feedback.trim()) {
      const commentText = `[QA Review: ${passed ? 'PASSED' : 'REJECTED'}] ${feedback}`;
      await IssueComment.create({
        companyId: updated.companyId,
        issueId: id,
        authorType: 'agent',
        authorName: 'Vigil (QA Gatekeeper)',
        content: commentText,
        body: commentText,
      });
    }

    if (passed && updated) {
      await notifyUnblockedDependents(updated).catch(() => {});
    }

    // If QA review failed, wake up the assigned worker to address issues
    if (!passed && updated.assigneeAgentId) {
      try {
        await enqueueWakeup({
          companyId: updated.companyId,
          agentId: updated.assigneeAgentId,
          triggerType: 'assignment',
          targetIssueId: updated._id,
          payload: {
            issueId: updated._id,
            reason: 'qa_rejected',
            feedback: feedback || 'QA review rejected. Please address feedback.',
          },
        });
      } catch (wakeErr) {
        console.warn('[QA-Review] Failed to enqueue wakeup for rejected ticket:', wakeErr.message);
      }
    }

    res.json({ issue: updated, message: `QA Review completed: ${targetStatus}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/issues/:id/comments ────────────────────────────
router.get('/issues/:id/comments', loadIssueAndRequireMember, async (req, res) => {
  try {
    const { id } = req.params;
    const comments = await IssueComment.find({ issueId: id }).sort({ createdAt: 1 });
    res.json(comments);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/issues/:id/comments ───────────────────────────
router.post('/issues/:id/comments', loadIssueAndRequireMember, async (req, res) => {
  try {
    const { id } = req.params;
    const { body, content } = req.body || {};
    const issue = req.issue;

    const rawText = typeof content === 'string' ? content : typeof body === 'string' ? body : '';
    const commentText = rawText.trim();
    if (!commentText) {
      return res.status(400).json({ error: 'Comment content is required' });
    }

    const comment = await IssueComment.create({
      companyId: issue.companyId,
      issueId: id,
      authorType: 'user',
      authorUserId: req.user ? req.user._id : null,
      authorName: req.user ? req.user.name : 'Board Operator',
      content: commentText,
      body: commentText,
    });

    // Parse @Mentions (e.g., @Ada, @Nexus, @Vigil, @CTO, @Engineer)
    const mentionMatches = commentText.match(/@(\w+)/g);
    if (mentionMatches) {
      for (const mention of mentionMatches) {
        const targetNameOrRole = mention.replace('@', '').toLowerCase();
        const escapedToken = targetNameOrRole.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        try {
          const targetAgent = await Agent.findOne({
            companyId: issue.companyId,
            $or: [
              { role: new RegExp(`^${escapedToken}$`, 'i') },
              { name: new RegExp(`^${escapedToken}`, 'i') },
            ],
          });
          if (targetAgent) {
            await enqueueWakeup({
              companyId: issue.companyId,
              agentId: targetAgent._id,
              triggerType: 'mention',
              targetIssueId: issue._id,
              payload: {
                issueId: issue._id,
                mentionedBy: req.user ? req.user.name : 'Board Operator',
                commentText,
              },
            });
          }
        } catch (mErr) {
          console.warn('[Comments] Mention parse error:', mErr.message);
        }
      }
    }

    res.status(201).json(comment);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/companies/:cid/plans/generate (AI Plan Decomposition) ──
router.post('/companies/:cid/plans/generate', requireCompanyMember, async (req, res) => {
  try {
    const { objective, context } = req.body || {};
    if (typeof objective !== 'string' || !objective.trim()) {
      return res.status(400).json({ error: 'Objective string is required' });
    }
    const cleanObjective = objective.trim().slice(0, 1000);
    const cleanContext = typeof context === 'string' ? context.trim().slice(0, 2000) : '';
    const prompt = `You are the Lead Strategic AI Planner for an autonomous software organization.
Decompose the following high-level objective into 3 atomic, actionable engineering tasks with acceptance criteria.

Objective: ${cleanObjective}
${cleanContext ? `Context: ${cleanContext}` : ''}

Respond ONLY in valid JSON matching this exact structure:
{
  "tasks": [
    {
      "title": "Clear concise task title",
      "description": "Specific technical implementation details",
      "priority": "high",
      "assigneeRole": "engineer",
      "acceptanceCriteria": ["Criterion 1", "Criterion 2"]
    }
  ]
}`;

    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey) {
      try {
        const aiResult = await callGemini({
          apiKey,
          messages: [
            { role: 'system', content: 'You are an AI task decomposition engine. Always return valid JSON only.' },
            { role: 'user', content: prompt },
          ],
          tools: [],
          model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
        });

        const rawText = aiResult.content.replace(/```json/g, '').replace(/```/g, '').trim();
        const parsed = JSON.parse(rawText);
        return res.json({
          plan: {
            objective: cleanObjective,
            estimatedTotalMicrocents: aiResult.costMicrocents || 15000,
            tasks: parsed.tasks || [],
          },
          runId: new mongoose.Types.ObjectId(),
        });
      } catch (geminiErr) {
        console.warn('[PlanGenerator] Gemini call fallback to template:', geminiErr.message);
      }
    }

    // High quality template fallback
    res.json({
      plan: {
        objective: cleanObjective,
        estimatedTotalMicrocents: 18000,
        tasks: [
          {
            title: `Architect technical specification for: ${cleanObjective.slice(0, 45)}`,
            description: 'Evaluate schema impacts, API contracts, and tenant boundary constraints.',
            priority: 'high',
            assigneeRole: 'cto',
            acceptanceCriteria: ['Define API payload contracts', 'Verify multi-tenant isolation'],
          },
          {
            title: `Implement core logic and unit tests`,
            description: 'Develop implementation with atomic lease locking and microcent accounting.',
            priority: 'urgent',
            assigneeRole: 'engineer',
            acceptanceCriteria: ['Pass unit verification suite', 'Attach code deliverable link'],
          },
          {
            title: `Perform QA audit & review acceptance checklist`,
            description: 'Inspect attached deliverables and verify acceptance checklist items before sign-off.',
            priority: 'medium',
            assigneeRole: 'qa',
            acceptanceCriteria: ['Deliverables verified', 'Transition ticket to Done'],
          },
        ],
      },
      runId: new mongoose.Types.ObjectId(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /api/issues/:id ───────────────────────────────────
router.delete('/issues/:id', loadIssueAndRequireMember, async (req, res) => {
  try {
    const issue = req.issue;
    if (
      issue.lockedByRunId &&
      issue.lockExpiresAt &&
      new Date(issue.lockExpiresAt).getTime() > Date.now()
    ) {
      return res.status(409).json({
        error: 'Cannot delete an issue while an active agent run holds a lock on it.',
      });
    }

    const companyId = issue.companyId;
    const issueId = issue._id;

    await Promise.all([
      IssueComment.deleteMany({ companyId, issueId }),
      Issue.updateMany({ companyId, blockedBy: issueId }, { $pull: { blockedBy: issueId } }),
      WakeupQueue.deleteMany({ companyId, targetIssueId: issueId, status: 'queued' }),
    ]);

    await issue.deleteOne();
    return res.status(200).json({ deleted: true, issueId: issueId.toString() });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
