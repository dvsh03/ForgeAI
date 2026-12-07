const mongoose = require('mongoose');
const { Issue } = require('../models');
const { enqueueWakeup } = require('./wakeupQueue');

/**
 * Returns unresolved blocker issues (status !== 'done') for an issue's blockedBy list.
 */
async function getUnfinishedBlockers({ companyId, blockedByIds = [] }) {
  if (!Array.isArray(blockedByIds) || blockedByIds.length === 0) {
    return [];
  }

  return Issue.find({
    companyId,
    _id: { $in: blockedByIds },
    status: { $ne: 'done' },
  })
    .select('_id issueKey title status')
    .lean();
}

/**
 * Validates blocker ObjectIds belong to the same company and do not introduce dependency cycles.
 */
async function validateBlockedByDAG({ companyId, issueId = null, blockedBy = [] }) {
  if (!Array.isArray(blockedBy)) {
    return { valid: false, error: 'blockedBy must be an array of issue IDs' };
  }

  const seen = new Set();
  const normalizedIds = [];

  for (const rawId of blockedBy) {
    const strId = String(rawId || '').trim();
    if (!strId) continue;
    if (!mongoose.Types.ObjectId.isValid(strId)) {
      return { valid: false, error: 'Invalid blocker issue ID format' };
    }
    if (issueId && strId === String(issueId)) {
      return { valid: false, error: 'An issue cannot block itself' };
    }
    if (!seen.has(strId)) {
      seen.add(strId);
      normalizedIds.push(new mongoose.Types.ObjectId(strId));
    }
  }

  if (normalizedIds.length === 0) {
    return { valid: true, ids: [] };
  }

  const blockerDocs = await Issue.find({
    companyId,
    _id: { $in: normalizedIds },
  })
    .select('_id blockedBy')
    .lean();

  if (blockerDocs.length !== normalizedIds.length) {
    return { valid: false, error: 'All blocker issues must belong to this company' };
  }

  // BFS along upstream blockedBy chains to detect cycles back to issueId
  if (issueId) {
    const targetId = String(issueId);
    const visited = new Set();
    const queue = blockerDocs.map((doc) => doc._id.toString());

    while (queue.length > 0) {
      const currentId = queue.shift();
      if (currentId === targetId) {
        return { valid: false, error: 'Circular issue dependency is not allowed' };
      }
      if (visited.has(currentId)) continue;
      visited.add(currentId);

      const doc = await Issue.findOne({ _id: currentId, companyId })
        .select('blockedBy')
        .lean();
      if (!doc || !Array.isArray(doc.blockedBy)) continue;

      for (const upstreamId of doc.blockedBy) {
        const upStr = upstreamId.toString();
        if (upStr === targetId) {
          return { valid: false, error: 'Circular issue dependency is not allowed' };
        }
        if (!visited.has(upStr)) {
          queue.push(upStr);
        }
      }
    }
  }

  return { valid: true, ids: normalizedIds };
}

/**
 * When a blocker issue closes (status === 'done'), checks dependents in the same company
 * and wakes any assigned agent whose dependencies are now fully resolved.
 */
async function notifyUnblockedDependents(closedIssue) {
  if (!closedIssue || closedIssue.status !== 'done') {
    return [];
  }

  const dependents = await Issue.find({
    companyId: closedIssue.companyId,
    blockedBy: closedIssue._id,
    status: { $in: ['backlog', 'todo'] },
  });

  const notifiedIssueIds = [];
  for (const dependent of dependents) {
    const remainingBlockers = await getUnfinishedBlockers({
      companyId: dependent.companyId,
      blockedByIds: dependent.blockedBy,
    });
    if (remainingBlockers.length > 0) continue;

    if (dependent.assigneeAgentId) {
      await enqueueWakeup({
        companyId: dependent.companyId,
        agentId: dependent.assigneeAgentId,
        triggerType: 'dependency_resolved',
        targetIssueId: dependent._id,
        payload: {
          issueId: dependent._id,
          resolvedBlockerId: closedIssue._id,
          resolvedBlockerKey: closedIssue.issueKey || '',
        },
      });
    }
    notifiedIssueIds.push(dependent._id.toString());
  }

  return notifiedIssueIds;
}

module.exports = {
  getUnfinishedBlockers,
  validateBlockedByDAG,
  notifyUnblockedDependents,
};
