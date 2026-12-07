const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const Agent = require('../models/Agent');
const AgentConfigRevision = require('../models/AgentConfigRevision');
const AgentApiKey = require('../models/AgentApiKey');
const BudgetIncident = require('../models/BudgetIncident');
const Issue = require('../models/Issue');
const Skill = require('../models/Skill');
const CustomTool = require('../models/CustomTool');
const WakeupQueue = require('../models/WakeupQueue');
const HeartbeatRun = require('../models/HeartbeatRun');
const { executeHeartbeat } = require('../services/heartbeatEngine');
const { isValidCronExpression } = require('../services/cronScheduler');
const { authenticateJWT, requireCompanyMember, requireCompanyAdmin } = require('../middleware/auth');
const { recordActivity } = require('../middleware/auditLog');

const router = express.Router();

const serializeAgent = (agent) => ({
  _id: agent._id.toString(),
  companyId: agent.companyId.toString(),
  name: agent.name,
  title: agent.title || '',
  role: agent.role,
  reportsTo: agent.reportsTo ? agent.reportsTo.toString() : null,
  skillIds: Array.isArray(agent.skillIds) ? agent.skillIds.map((s) => s.toString()) : [],
  customToolIds: Array.isArray(agent.customToolIds) ? agent.customToolIds.map((t) => t.toString()) : [],
  enableBuiltinWebTools: agent.enableBuiltinWebTools !== false,
  adapterType: agent.adapter,
  adapterConfig: {
    model: agent.model,
    baseUrl: agent.baseUrl || '',
    secretKeyName: agent.secretKeyName || '',
    webhookUrl: agent.webhookUrl || '',
    heartbeatCron: agent.heartbeatCron || '',
    autoHeartbeatEnabled: Boolean(agent.autoHeartbeatEnabled),
  },
  status: agent.status,
  budgetMonthlyCents: agent.budgetMonthlyCents,
  spentMonthlyMicrocents: agent.spentMonthlyMicrocents,
  instructionsMarkdown: agent.instructionsMarkdown,
  createdAt: agent.createdAt,
  updatedAt: agent.updatedAt,
});

const loadAgent = async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.agentId)) {
      return res.status(400).json({ error: 'Invalid agent ID format' });
    }

    const agent = await Agent.findById(req.params.agentId);
    if (!agent) {
      return res.status(404).json({ error: 'Agent not found' });
    }

    req.agent = agent;
    req.companyId = agent.companyId;
    req.params.cid = agent.companyId.toString();
    return next();
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load agent', details: err.message });
  }
};

router.use(authenticateJWT);
router.use('/:agentId', loadAgent, requireCompanyMember);

router.patch('/:agentId', async (req, res) => {
  try {
    const updates = {};
    const {
      instructionsMarkdown,
      budgetMonthlyCents,
      adapterType,
      model,
      baseUrl,
      secretKeyName,
      webhookUrl,
      heartbeatCron,
      autoHeartbeatEnabled,
      reportsTo,
      skillIds,
      customToolIds,
      enableBuiltinWebTools,
    } = req.body || {};

    if (instructionsMarkdown !== undefined) {
      if (typeof instructionsMarkdown !== 'string' || instructionsMarkdown.length > 15000) {
        return res.status(400).json({ error: 'Instructions must be a string no longer than 15000 characters' });
      }
      updates.instructionsMarkdown = instructionsMarkdown;
    }
    if (budgetMonthlyCents !== undefined) {
      if (!Number.isFinite(budgetMonthlyCents) || budgetMonthlyCents < 0) {
        return res.status(400).json({ error: 'Monthly budget must be a non-negative number of cents' });
      }
      updates.budgetMonthlyCents = budgetMonthlyCents;
    }
    if (adapterType !== undefined) {
      if (!['groq_llm', 'gemini_llm', 'openai_compatible', 'anthropic_llm', 'http_webhook'].includes(adapterType)) {
        return res.status(400).json({ error: 'Unsupported agent adapter' });
      }
      updates.adapter = adapterType;
    }
    if (model !== undefined) {
      if (typeof model !== 'string' || !model.trim() || model.length > 200) {
        return res.status(400).json({ error: 'Model must be a non-empty string of at most 200 characters' });
      }
      updates.model = model.trim();
    }
    if (baseUrl !== undefined) {
      if (typeof baseUrl !== 'string' || baseUrl.length > 2000) {
        return res.status(400).json({ error: 'Base URL must be a string of at most 2000 characters' });
      }
      const trimmedBaseUrl = baseUrl.trim();
      if (trimmedBaseUrl && !/^https?:\/\//i.test(trimmedBaseUrl)) {
        return res.status(400).json({ error: 'Base URL must start with http:// or https://' });
      }
      updates.baseUrl = trimmedBaseUrl;
    }
    if (secretKeyName !== undefined) {
      if (typeof secretKeyName !== 'string' || secretKeyName.length > 64) {
        return res.status(400).json({ error: 'Secret key name must be at most 64 characters' });
      }
      const cleanedKey = secretKeyName.trim().toUpperCase();
      if (cleanedKey && !/^[A-Z0-9_]{2,64}$/.test(cleanedKey)) {
        return res.status(400).json({ error: 'Secret key name must use uppercase letters, numbers, and underscores' });
      }
      updates.secretKeyName = cleanedKey;
    }
    if (webhookUrl !== undefined) {
      if (typeof webhookUrl !== 'string' || webhookUrl.length > 2000) {
        return res.status(400).json({ error: 'Webhook URL must be a string of at most 2000 characters' });
      }
      const trimmedWebhookUrl = webhookUrl.trim();
      if (trimmedWebhookUrl && !/^https?:\/\//i.test(trimmedWebhookUrl)) {
        return res.status(400).json({ error: 'Webhook URL must start with http:// or https://' });
      }
      updates.webhookUrl = trimmedWebhookUrl;
    }
    if (heartbeatCron !== undefined) {
      if (typeof heartbeatCron !== 'string' || heartbeatCron.length > 100) {
        return res.status(400).json({ error: 'Heartbeat schedule must be a string of at most 100 characters' });
      }
      const trimmedCron = heartbeatCron.trim();
      if (trimmedCron && !isValidCronExpression(trimmedCron)) {
        return res.status(400).json({ error: 'Heartbeat schedule must be a valid 5-field cron expression (e.g. "0 * * * *")' });
      }
      updates.heartbeatCron = trimmedCron;
    }
    if (autoHeartbeatEnabled !== undefined) {
      if (typeof autoHeartbeatEnabled !== 'boolean') {
        return res.status(400).json({ error: 'autoHeartbeatEnabled must be a boolean' });
      }
      updates.autoHeartbeatEnabled = autoHeartbeatEnabled;
    }
    if (enableBuiltinWebTools !== undefined) {
      if (typeof enableBuiltinWebTools !== 'boolean') {
        return res.status(400).json({ error: 'enableBuiltinWebTools must be a boolean' });
      }
      updates.enableBuiltinWebTools = enableBuiltinWebTools;
    }
    if (reportsTo !== undefined) {
      if (reportsTo === null || reportsTo === '') {
        updates.reportsTo = null;
      } else {
        if (!mongoose.Types.ObjectId.isValid(reportsTo)) {
          return res.status(400).json({ error: 'Invalid manager agent ID format' });
        }
        if (String(reportsTo) === req.agent._id.toString()) {
          return res.status(400).json({ error: 'Agent cannot report to itself' });
        }
        const manager = await Agent.findOne({ _id: reportsTo, companyId: req.agent.companyId });
        if (!manager) {
          return res.status(400).json({ error: 'Manager must belong to this company' });
        }
        // Walk ancestor chain to prevent circular reporting loops
        const visited = new Set([req.agent._id.toString()]);
        let cursor = manager;
        while (cursor) {
          const cursorId = cursor._id.toString();
          if (visited.has(cursorId)) {
            return res.status(400).json({ error: 'Circular reporting hierarchy is not allowed' });
          }
          visited.add(cursorId);
          if (!cursor.reportsTo) break;
          cursor = await Agent.findOne({ _id: cursor.reportsTo, companyId: req.agent.companyId }).select('_id reportsTo');
        }
        updates.reportsTo = manager._id;
      }
    }
    if (skillIds !== undefined) {
      if (!Array.isArray(skillIds)) {
        return res.status(400).json({ error: 'skillIds must be an array of skill IDs' });
      }
      const uniqueIds = [...new Set(skillIds.map((id) => String(id || '').trim()).filter(Boolean))];
      for (const sid of uniqueIds) {
        if (!mongoose.Types.ObjectId.isValid(sid)) {
          return res.status(400).json({ error: 'Invalid skill ID format in skillIds' });
        }
      }
      if (uniqueIds.length > 0) {
        const count = await Skill.countDocuments({ _id: { $in: uniqueIds }, companyId: req.agent.companyId });
        if (count !== uniqueIds.length) {
          return res.status(400).json({ error: 'All attached skills must belong to this company' });
        }
      }
      updates.skillIds = uniqueIds;
    }
    if (customToolIds !== undefined) {
      if (!Array.isArray(customToolIds)) {
        return res.status(400).json({ error: 'customToolIds must be an array of tool IDs' });
      }
      const uniqueToolIds = [...new Set(customToolIds.map((id) => String(id || '').trim()).filter(Boolean))];
      for (const tid of uniqueToolIds) {
        if (!mongoose.Types.ObjectId.isValid(tid)) {
          return res.status(400).json({ error: 'Invalid tool ID format in customToolIds' });
        }
      }
      if (uniqueToolIds.length > 0) {
        const count = await CustomTool.countDocuments({ _id: { $in: uniqueToolIds }, companyId: req.agent.companyId });
        if (count !== uniqueToolIds.length) {
          return res.status(400).json({ error: 'All attached custom tools must belong to this company' });
        }
      }
      updates.customToolIds = uniqueToolIds;
    }

    const before = req.agent.toObject();
    Object.assign(req.agent, updates);
    await req.agent.save();

    if (Object.keys(updates).length) {
      const previousRevision = await AgentConfigRevision.findOne({
        agentId: req.agent._id,
        companyId: req.agent.companyId,
      }).sort({ revisionNumber: -1 });
      await AgentConfigRevision.create({
        agentId: req.agent._id,
        companyId: req.agent.companyId,
        revisionNumber: (previousRevision?.revisionNumber || 0) + 1,
        changedByUserId: req.user._id,
        instructionsMarkdown: req.agent.instructionsMarkdown,
        adapter: req.agent.adapter,
        model: req.agent.model,
        budgetMonthlyCents: req.agent.budgetMonthlyCents,
        changedKeys: Object.keys(updates),
        snapshot: req.agent.toObject(),
        reason: `Updated ${Object.keys(updates).join(', ')}`,
      });

      await recordActivity({
        companyId: req.agent.companyId,
        actorId: req.user._id,
        actorName: req.user.name,
        action: 'update_agent',
        entityType: 'Agent',
        entityId: req.agent._id,
        details: { changedKeys: Object.keys(updates), previousStatus: before.status },
        ip: req.ip || '',
      });
    }

    return res.status(200).json(serializeAgent(req.agent));
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update agent', details: err.message });
  }
});

router.get('/:agentId/revisions', async (req, res) => {
  try {
    const revisions = await AgentConfigRevision.find({
      agentId: req.agent._id,
      companyId: req.agent.companyId,
    }).sort({ revisionNumber: -1 }).lean();

    const result = revisions.map((revision, index) => {
      return {
        _id: revision._id.toString(),
        revisionNumber: revision.revisionNumber,
        changedKeys: revision.changedKeys || [],
        createdAt: revision.createdAt,
        reason: revision.reason,
      };
    });

    return res.status(200).json(result);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch agent revisions', details: err.message });
  }
});

router.post('/:agentId/revisions/:revisionId/rollback', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.revisionId)) {
      return res.status(400).json({ error: 'Invalid revision ID format' });
    }
    const revision = await AgentConfigRevision.findOne({
      _id: req.params.revisionId,
      agentId: req.agent._id,
      companyId: req.agent.companyId,
    });
    if (!revision) {
      return res.status(404).json({ error: 'Agent revision not found' });
    }

    const snapshot = revision.snapshot || {};
    const restoredFields = ['instructionsMarkdown', 'adapter', 'model', 'baseUrl', 'secretKeyName', 'budgetMonthlyCents', 'webhookUrl', 'heartbeatCron', 'autoHeartbeatEnabled', 'skillIds', 'customToolIds'];
    for (const field of restoredFields) {
      if (snapshot[field] !== undefined) req.agent[field] = snapshot[field];
    }
    await req.agent.save();

    const latestRevision = await AgentConfigRevision.findOne({
      agentId: req.agent._id,
      companyId: req.agent.companyId,
    }).sort({ revisionNumber: -1 });
    await AgentConfigRevision.create({
      agentId: req.agent._id,
      companyId: req.agent.companyId,
      revisionNumber: (latestRevision?.revisionNumber || 0) + 1,
      changedByUserId: req.user._id,
      instructionsMarkdown: req.agent.instructionsMarkdown,
      adapter: req.agent.adapter,
      model: req.agent.model,
      budgetMonthlyCents: req.agent.budgetMonthlyCents,
      changedKeys: restoredFields,
      snapshot: req.agent.toObject(),
      reason: `Rolled back to revision ${revision.revisionNumber}`,
    });

    await recordActivity({
      companyId: req.agent.companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'rollback_agent_config',
      entityType: 'Agent',
      entityId: req.agent._id,
      details: { revisionNumber: revision.revisionNumber },
      ip: req.ip || '',
    });

    return res.status(200).json(serializeAgent(req.agent));
  } catch (err) {
    return res.status(500).json({ error: 'Failed to roll back agent configuration', details: err.message });
  }
});

router.post('/:agentId/pause', async (req, res) => updateAgentStatus(req, res, 'paused'));
router.post('/:agentId/resume', async (req, res) => {
  if (req.agent.status === 'budget_stopped') {
    return res.status(409).json({ error: 'Resolve the open budget incident before resuming this agent' });
  }
  return updateAgentStatus(req, res, 'idle');
});

async function updateAgentStatus(req, res, status) {
  try {
    req.agent.status = status;
    await req.agent.save();
    await recordActivity({
      companyId: req.agent.companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: status === 'paused' ? 'pause_agent' : 'resume_agent',
      entityType: 'Agent',
      entityId: req.agent._id,
      details: { status },
      ip: req.ip || '',
    });
    return res.status(200).json({ agent: serializeAgent(req.agent) });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update agent status', details: err.message });
  }
}

router.post('/:agentId/invoke', async (req, res) => {
  try {
    if (req.agent.status === 'paused' || req.agent.status === 'terminated') {
      return res.status(409).json({ error: 'This agent cannot be invoked in its current status' });
    }

    const budgetLimitMicrocents = req.agent.budgetMonthlyCents * 10000;
    if (req.agent.spentMonthlyMicrocents >= budgetLimitMicrocents) {
      req.agent.status = 'budget_stopped';
      await req.agent.save();
      await BudgetIncident.updateOne(
        { agentId: req.agent._id, companyId: req.agent.companyId, status: 'open' },
        {
          $setOnInsert: {
            agentId: req.agent._id,
            companyId: req.agent.companyId,
            threshold: 100,
            spentMonthlyMicrocents: req.agent.spentMonthlyMicrocents,
            budgetMonthlyCents: req.agent.budgetMonthlyCents,
          },
        },
        { upsert: true }
      );
      return res.status(409).json({ error: 'Agent monthly budget is exhausted' });
    }

    const invokeBody = req.body || {};
    let targetIssueId = null;
    if (invokeBody.issueId !== undefined && invokeBody.issueId !== null) {
      if (!mongoose.Types.ObjectId.isValid(invokeBody.issueId)) {
        return res.status(400).json({ error: 'Invalid issue ID format' });
      }
      const issue = await Issue.findOne({ _id: invokeBody.issueId, companyId: req.agent.companyId });
      if (!issue) return res.status(404).json({ error: 'Issue not found in this company' });
      targetIssueId = issue._id;
    }

    const wakeup = await WakeupQueue.create({
      companyId: req.agent.companyId,
      agentId: req.agent._id,
      triggerType: 'manual',
      targetIssueId,
      status: 'queued',
      payload: invokeBody.payload || {},
    });

    const run = await HeartbeatRun.create({
      companyId: req.agent.companyId,
      agentId: req.agent._id,
      targetIssueId,
      wakeupQueueId: wakeup._id,
      triggerType: 'manual',
      status: 'running',
      startedAt: new Date(),
      logs: [
        {
          ts: new Date(),
          level: 'system',
          message: `Manual heartbeat invocation queued for ${req.agent.name}`,
        },
      ],
    });

    // Asynchronously trigger execution loop without blocking the HTTP response
    setImmediate(() => {
      executeHeartbeat({
        agentId: req.agent._id,
        companyId: req.agent.companyId,
        triggerType: 'manual',
        issueId: targetIssueId,
        wakeupId: wakeup._id,
        existingRunId: run._id,
      }).catch((err) => {
        console.error(`[Invoke] Background heartbeat execution failed: ${err.message}`);
      });
    });

    await recordActivity({
      companyId: req.agent.companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'invoke_agent',
      entityType: 'WakeupQueue',
      entityId: wakeup._id,
      details: { agentId: req.agent._id, triggerType: 'manual', runId: run._id },
      ip: req.ip || '',
    });

    return res.status(202).json({
      message: 'Agent heartbeat invocation started',
      wakeupId: wakeup._id,
      runId: run._id,
      status: wakeup.status,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to queue agent heartbeat', details: err.message });
  }
});

router.get('/:agentId/api-keys', async (req, res) => {
  try {
    const keys = await AgentApiKey.find({
      agentId: req.agent._id,
      companyId: req.agent.companyId,
    })
      .select('-tokenHash')
      .sort({ createdAt: -1 })
      .lean();
    return res.status(200).json({ apiKeys: keys });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load agent API keys', details: err.message });
  }
});

const ALLOWED_API_KEY_SCOPES = new Set(['issues:read', 'issues:write', 'comments:write', 'mcp']);

router.post('/:agentId/api-keys', requireCompanyAdmin, async (req, res) => {
  try {
    const { label = 'External Agent Key', scopes } = req.body || {};
    if (typeof label !== 'string' || !label.trim() || label.trim().length > 100) {
      return res.status(400).json({ error: 'API key label must be 1-100 characters' });
    }

    let validatedScopes = ['issues:read', 'issues:write', 'comments:write', 'mcp'];
    if (Array.isArray(scopes) && scopes.length > 0) {
      const filtered = scopes.map((s) => String(s).trim()).filter((s) => ALLOWED_API_KEY_SCOPES.has(s));
      if (filtered.length !== scopes.length) {
        return res.status(400).json({
          error: 'Invalid API key scope. Allowed scopes: issues:read, issues:write, comments:write, mcp',
        });
      }
      validatedScopes = [...new Set(filtered)];
    }

    const rawToken = `fgk_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const maskedPreview = `fgk_••••${rawToken.slice(-4)}`;

    const apiKey = await AgentApiKey.create({
      companyId: req.agent.companyId,
      agentId: req.agent._id,
      label: label.trim(),
      tokenHash,
      maskedPreview,
      scopes: validatedScopes,
      createdByUserId: req.user._id,
    });

    await recordActivity({
      companyId: req.agent.companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'create_agent_api_key',
      entityType: 'AgentApiKey',
      entityId: apiKey._id,
      details: { agentId: req.agent._id, label: apiKey.label, maskedPreview },
      ip: req.ip || '',
    });

    return res.status(201).json({
      apiKey: {
        _id: apiKey._id.toString(),
        companyId: apiKey.companyId.toString(),
        agentId: apiKey.agentId.toString(),
        label: apiKey.label,
        maskedPreview: apiKey.maskedPreview,
        scopes: apiKey.scopes,
        createdAt: apiKey.createdAt,
      },
      rawToken,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to generate agent API key', details: err.message });
  }
});

router.delete('/:agentId/api-keys/:keyId', requireCompanyAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.keyId)) {
      return res.status(400).json({ error: 'Invalid API key ID format' });
    }
    const keyDoc = await AgentApiKey.findOneAndUpdate(
      {
        _id: req.params.keyId,
        agentId: req.agent._id,
        companyId: req.agent.companyId,
        revokedAt: null,
      },
      { $set: { revokedAt: new Date() } },
      { new: true }
    ).select('-tokenHash');

    if (!keyDoc) {
      return res.status(404).json({ error: 'Active API key not found' });
    }

    await recordActivity({
      companyId: req.agent.companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'revoke_agent_api_key',
      entityType: 'AgentApiKey',
      entityId: keyDoc._id,
      details: { agentId: req.agent._id, label: keyDoc.label },
      ip: req.ip || '',
    });

    return res.status(200).json({ apiKey: keyDoc });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to revoke agent API key', details: err.message });
  }
});

/**
 * @route   DELETE /api/agents/:agentId
 * @desc    Remove an agent from the active workforce while preserving historical cost/run/audit records
 * @access  Private (Company Member)
 */
router.delete('/:agentId', requireCompanyAdmin, async (req, res) => {
  try {
    const agent = req.agent;
    if (agent.status === 'running') {
      return res.status(409).json({
        error: 'Cannot delete an agent while a heartbeat run is active. Pause or wait for the run to finish first.',
      });
    }

    const companyId = agent.companyId;
    const agentId = agent._id;

    await Promise.all([
      Issue.updateMany({ companyId, assigneeAgentId: agentId }, { $set: { assigneeAgentId: null } }),
      Agent.updateMany({ companyId, reportsTo: agentId }, { $set: { reportsTo: null } }),
      AgentConfigRevision.deleteMany({ companyId, agentId }),
      AgentApiKey.deleteMany({ companyId, agentId }),
      WakeupQueue.deleteMany({ companyId, agentId, status: 'queued' }),
      BudgetIncident.updateMany(
        { companyId, agentId, status: 'open' },
        { $set: { status: 'resolved', resolvedAt: new Date(), resolutionNote: 'Agent removed from workforce.' } }
      ),
    ]);

    await agent.deleteOne();

    await recordActivity({
      companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'delete_agent',
      entityType: 'Agent',
      entityId: agentId,
      details: { name: agent.name, role: agent.role },
      ip: req.ip || '',
    });

    return res.status(200).json({ deleted: true, agentId: agentId.toString() });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete agent', details: err.message });
  }
});

module.exports = router;
