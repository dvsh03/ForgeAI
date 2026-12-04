const express = require('express');
const { Approval, BudgetIncident, HeartbeatRun, Issue } = require('../models');
const { authenticateJWT, requireCompanyMember } = require('../middleware/auth');

const router = express.Router();
router.use(authenticateJWT);

/**
 * GET /api/companies/:cid/inbox
 * Aggregates human-actionable exceptions (budget stops, approvals, failed/stalled runs,
 * in-review QA gates, and dependency-blocked issues) into a single triage feed.
 */
router.get('/companies/:cid/inbox', requireCompanyMember, async (req, res) => {
  try {
    const companyId = req.company._id;
    const [approvals, budgetIncidents, failedRuns, reviewIssues, candidateBlockedIssues] =
      await Promise.all([
        Approval.find({ companyId, status: 'pending' })
          .sort({ createdAt: -1 })
          .populate('requestedByAgentId', 'name role')
          .lean(),
        BudgetIncident.find({ companyId, status: 'open' })
          .sort({ createdAt: -1 })
          .populate('agentId', 'name role')
          .lean(),
        HeartbeatRun.find({ companyId, status: { $in: ['failed', 'stalled', 'budget_stopped'] } })
          .sort({ startedAt: -1 })
          .limit(20)
          .populate('agentId', 'name role')
          .lean(),
        Issue.find({ companyId, status: 'in_review' })
          .sort({ updatedAt: -1 })
          .populate('assigneeAgentId', 'name role')
          .lean(),
        Issue.find({ companyId, blockedBy: { $exists: true, $ne: [] }, status: { $ne: 'done' } })
          .populate('blockedBy', 'issueKey title status')
          .populate('assigneeAgentId', 'name role')
          .lean(),
      ]);

    const blockedIssues = candidateBlockedIssues
      .map((issue) => ({
        ...issue,
        unfinishedBlockers: (issue.blockedBy || []).filter((b) => b && b.status !== 'done'),
      }))
      .filter((issue) => issue.unfinishedBlockers.length > 0);

    const items = [
      ...budgetIncidents.map((incident) => ({
        id: `budget:${incident._id}`,
        kind: 'budget_incident',
        severity: 'critical',
        title: `Budget Hard Stop: ${incident.agentId?.name || 'Agent'}`,
        subtitle: `Spent $${(incident.spentMonthlyMicrocents / 1_000_000).toFixed(2)} / $${(incident.budgetMonthlyCents / 100).toFixed(2)} cap`,
        entityId: incident._id.toString(),
        createdAt: incident.createdAt,
        meta: {
          agentId: incident.agentId?._id?.toString() || '',
          budgetMonthlyCents: incident.budgetMonthlyCents,
          spentMonthlyMicrocents: incident.spentMonthlyMicrocents,
        },
      })),
      ...approvals.map((approval) => ({
        id: `approval:${approval._id}`,
        kind: 'approval',
        severity: 'warning',
        title: `Approval Required (${approval.type})`,
        subtitle: approval.payload?.name
          ? `${approval.payload.name} (${approval.payload.role || 'agent'})`
          : `Requested by ${approval.requestedByAgentId?.name || 'Board/System'}`,
        entityId: approval._id.toString(),
        createdAt: approval.createdAt,
        meta: { approvalType: approval.type, payload: approval.payload },
      })),
      ...reviewIssues.map((issue) => ({
        id: `qa:${issue._id}`,
        kind: 'qa_review',
        severity: 'info',
        title: `QA Review Needed: ${issue.issueKey} — ${issue.title}`,
        subtitle: issue.assigneeAgentId?.name
          ? `Submitted by ${issue.assigneeAgentId.name}`
          : 'Awaiting human QA approval',
        entityId: issue._id.toString(),
        createdAt: issue.updatedAt,
        meta: { issueKey: issue.issueKey, deliverablesCount: (issue.deliverables || []).length },
      })),
      ...failedRuns.map((run) => ({
        id: `run:${run._id}`,
        kind: 'failed_run',
        severity: run.status === 'stalled' ? 'warning' : 'critical',
        title: `Run ${run.status}: ${run.agentId?.name || 'Agent'}`,
        subtitle: run.errorMessage || `Trigger: ${run.triggerType}`,
        entityId: run._id.toString(),
        createdAt: run.endedAt || run.startedAt || run.createdAt,
        meta: { status: run.status, triggerType: run.triggerType },
      })),
      ...blockedIssues.map((issue) => ({
        id: `blocked:${issue._id}`,
        kind: 'blocked_issue',
        severity: 'warning',
        title: `Dependency Blocked: ${issue.issueKey} — ${issue.title}`,
        subtitle: `Waiting on ${issue.unfinishedBlockers.map((b) => b.issueKey || b.title).join(', ')}`,
        entityId: issue._id.toString(),
        createdAt: issue.updatedAt,
        meta: { issueKey: issue.issueKey, blockers: issue.unfinishedBlockers },
      })),
    ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return res.status(200).json({
      items,
      summary: {
        total: items.length,
        approvals: approvals.length,
        budgetIncidents: budgetIncidents.length,
        qaReviews: reviewIssues.length,
        failedRuns: failedRuns.length,
        blockedIssues: blockedIssues.length,
      },
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load company inbox', details: err.message });
  }
});

module.exports = router;
