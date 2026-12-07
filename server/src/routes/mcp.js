const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { AgentApiKey, Agent, Issue, IssueComment } = require('../models');
const { checkoutIssue } = require('../services/issueLockService');
const { recordActivity } = require('../middleware/auditLog');

const router = express.Router();

const MCP_TOOLS = [
  {
    name: 'list_assigned_issues',
    description: 'Lists issues currently assigned to this authenticated agent within its workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['backlog', 'todo', 'in_progress', 'in_review', 'done'] },
      },
    },
  },
  {
    name: 'checkout_issue',
    description: 'Acquires an atomic 5-minute checkout lease on an issue (fails if locked or dependency-blocked).',
    inputSchema: {
      type: 'object',
      properties: { issueId: { type: 'string' } },
      required: ['issueId'],
    },
  },
  {
    name: 'post_comment',
    description: 'Posts an agent progress comment on a workspace issue.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string' },
        body: { type: 'string' },
      },
      required: ['issueId', 'body'],
    },
  },
  {
    name: 'attach_deliverable',
    description: 'Attaches a URL, file, or markdown deliverable to an issue.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string' },
        kind: { type: 'string', enum: ['url', 'markdown', 'file'] },
        title: { type: 'string' },
        contentOrUrl: { type: 'string' },
      },
      required: ['issueId', 'title', 'contentOrUrl'],
    },
  },
  {
    name: 'submit_for_review',
    description: 'Moves an issue to in_review for QA verification and clears any active lease.',
    inputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string' },
        summary: { type: 'string' },
      },
      required: ['issueId'],
    },
  },
];

async function authenticateAgentKey(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token || !token.startsWith('fgk_')) {
      return res.status(401).json({ error: 'Valid fgk_ Agent API Key Bearer token is required for MCP access' });
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const keyDoc = await AgentApiKey.findOne({ tokenHash, revokedAt: null });
    if (!keyDoc) {
      return res.status(401).json({ error: 'Invalid or revoked Agent API Key' });
    }

    const agent = await Agent.findOne({ _id: keyDoc.agentId, companyId: keyDoc.companyId });
    if (!agent || ['terminated', 'paused', 'budget_stopped'].includes(agent.status)) {
      return res.status(403).json({ error: 'Associated agent is missing, paused, budget-stopped, or terminated' });
    }

    if (Array.isArray(keyDoc.scopes) && !keyDoc.scopes.includes('mcp')) {
      return res.status(403).json({ error: 'Agent API key lacks mcp scope' });
    }

    keyDoc.lastUsedAt = new Date();
    await keyDoc.save();

    req.mcpAgent = agent;
    req.mcpCompanyId = keyDoc.companyId;
    req.mcpApiKey = keyDoc;
    return next();
  } catch (err) {
    return res.status(500).json({ error: 'MCP authentication failed', details: err.message });
  }
}

const VALID_MCP_STATUSES = new Set(['backlog', 'todo', 'in_progress', 'in_review', 'done']);
const TOOL_REQUIRED_SCOPE = {
  list_assigned_issues: 'issues:read',
  checkout_issue: 'issues:write',
  post_comment: 'comments:write',
  attach_deliverable: 'issues:write',
  submit_for_review: 'issues:write',
};

async function runMcpTool({ name, args = {}, agent, companyId, apiKey, ip }) {
  const scopes = Array.isArray(apiKey?.scopes) ? apiKey.scopes : [];
  const requiredScope = TOOL_REQUIRED_SCOPE[name];
  if (requiredScope && !scopes.includes(requiredScope)) {
    return { content: [{ type: 'text', text: `API key lacks required scope: ${requiredScope}` }], isError: true };
  }
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};

  switch (name) {
    case 'list_assigned_issues': {
      const query = { companyId, assigneeAgentId: agent._id };
      if (safeArgs.status !== undefined) {
        if (typeof safeArgs.status !== 'string' || !VALID_MCP_STATUSES.has(safeArgs.status)) {
          return { content: [{ type: 'text', text: 'Invalid status filter' }], isError: true };
        }
        query.status = safeArgs.status;
      }
      const issues = await Issue.find(query)
        .select('_id issueKey title status priority blockedBy lockedByRunId updatedAt')
        .sort({ updatedAt: -1 })
        .limit(50)
        .lean();
      return { content: [{ type: 'text', text: JSON.stringify({ issues }) }], isError: false, data: { issues } };
    }

    case 'checkout_issue': {
      if (!mongoose.Types.ObjectId.isValid(safeArgs.issueId)) {
        return { content: [{ type: 'text', text: 'Invalid issueId' }], isError: true };
      }
      const runId = new mongoose.Types.ObjectId();
      const result = await checkoutIssue({
        companyId,
        issueId: safeArgs.issueId,
        agentId: agent._id,
        runId,
      });
      if (!result.success) {
        return { content: [{ type: 'text', text: result.error }], isError: true };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ checkedOut: true, runId: runId.toString(), issueKey: result.issue.issueKey }) }],
        isError: false,
      };
    }

    case 'post_comment': {
      if (!mongoose.Types.ObjectId.isValid(safeArgs.issueId) || typeof safeArgs.body !== 'string' || !safeArgs.body.trim()) {
        return { content: [{ type: 'text', text: 'Valid issueId and non-empty body are required' }], isError: true };
      }
      const issue = await Issue.findOne({ _id: safeArgs.issueId, companyId });
      if (!issue) {
        return { content: [{ type: 'text', text: 'Issue not found in workspace' }], isError: true };
      }
      const comment = await IssueComment.create({
        companyId,
        issueId: issue._id,
        authorType: 'agent',
        authorId: agent._id.toString(),
        authorAgentId: agent._id,
        authorName: agent.name,
        content: safeArgs.body.trim(),
        body: safeArgs.body.trim(),
      });
      return { content: [{ type: 'text', text: JSON.stringify({ commentId: comment._id.toString() }) }], isError: false };
    }

    case 'attach_deliverable': {
      if (
        !mongoose.Types.ObjectId.isValid(safeArgs.issueId) ||
        typeof safeArgs.title !== 'string' ||
        !safeArgs.title.trim() ||
        typeof safeArgs.contentOrUrl !== 'string' ||
        !safeArgs.contentOrUrl.trim()
      ) {
        return { content: [{ type: 'text', text: 'issueId, title, and contentOrUrl strings are required' }], isError: true };
      }
      const kind = ['url', 'markdown', 'file'].includes(safeArgs.kind) ? safeArgs.kind : 'url';
      const contentOrUrl = safeArgs.contentOrUrl.trim();
      if (kind === 'url') {
        try {
          const parsed = new URL(contentOrUrl);
          if (!['http:', 'https:'].includes(parsed.protocol)) {
            return { content: [{ type: 'text', text: 'URL deliverables must use http:// or https://' }], isError: true };
          }
        } catch {
          return { content: [{ type: 'text', text: 'Invalid URL deliverable format' }], isError: true };
        }
      }
      const issue = await Issue.findOne({ _id: safeArgs.issueId, companyId });
      if (!issue) {
        return { content: [{ type: 'text', text: 'Issue not found in workspace' }], isError: true };
      }
      issue.deliverables.push({
        type: kind,
        title: safeArgs.title.trim(),
        contentOrUrl,
      });
      await issue.save();
      return { content: [{ type: 'text', text: JSON.stringify({ deliverablesCount: issue.deliverables.length }) }], isError: false };
    }

    case 'submit_for_review': {
      if (!mongoose.Types.ObjectId.isValid(safeArgs.issueId)) {
        return { content: [{ type: 'text', text: 'Valid issueId is required' }], isError: true };
      }
      const issue = await Issue.findOneAndUpdate(
        {
          _id: safeArgs.issueId,
          companyId,
          status: { $ne: 'done' },
          $or: [{ assigneeAgentId: agent._id }, { assigneeAgentId: null }],
        },
        { $set: { status: 'in_review', lockedByRunId: null, lockExpiresAt: null } },
        { new: true }
      );
      if (!issue) {
        return { content: [{ type: 'text', text: 'Issue not found, already done, or assigned to another agent' }], isError: true };
      }
      if (typeof safeArgs.summary === 'string' && safeArgs.summary.trim()) {
        await IssueComment.create({
          companyId,
          issueId: issue._id,
          authorType: 'agent',
          authorId: agent._id.toString(),
          authorAgentId: agent._id,
          authorName: agent.name,
          content: `[Submitted for QA Review via MCP] ${safeArgs.summary.trim()}`,
          body: `[Submitted for QA Review via MCP] ${safeArgs.summary.trim()}`,
        });
      }
      await recordActivity({
        companyId,
        actorType: 'agent',
        actorId: agent._id,
        actorName: agent.name,
        action: 'mcp_submit_for_review',
        entityType: 'Issue',
        entityId: issue._id,
        details: { issueKey: issue.issueKey },
        ip: ip || '',
      });
      return { content: [{ type: 'text', text: JSON.stringify({ status: issue.status, issueKey: issue.issueKey }) }], isError: false };
    }

    default:
      return { content: [{ type: 'text', text: `Unknown MCP tool: ${name}` }], isError: true };
  }
}

router.post('/', authenticateAgentKey, async (req, res) => {
  const { jsonrpc = '2.0', id = null, method, params = {} } = req.body || {};

  try {
    if (method === 'initialize') {
      return res.status(200).json({
        jsonrpc,
        id,
        result: {
          protocolVersion: '2024-11-05',
          serverInfo: { name: 'forgeai-control-plane-mcp', version: '1.0.0' },
          capabilities: { tools: {} },
          agent: {
            _id: req.mcpAgent._id.toString(),
            name: req.mcpAgent.name,
            role: req.mcpAgent.role,
            companyId: req.mcpCompanyId.toString(),
          },
        },
      });
    }

    if (method === 'tools/list') {
      return res.status(200).json({ jsonrpc, id, result: { tools: MCP_TOOLS } });
    }

    if (method === 'tools/call') {
      const toolResult = await runMcpTool({
        name: params?.name,
        args: params?.arguments || {},
        agent: req.mcpAgent,
        companyId: req.mcpCompanyId,
        apiKey: req.mcpApiKey,
        ip: req.ip || '',
      });
      return res.status(200).json({ jsonrpc, id, result: toolResult });
    }

    return res.status(400).json({
      jsonrpc,
      id,
      error: { code: -32601, message: `Unsupported MCP method: ${method}` },
    });
  } catch (err) {
    return res.status(500).json({
      jsonrpc,
      id,
      error: { code: -32603, message: err.message },
    });
  }
});

module.exports = router;
