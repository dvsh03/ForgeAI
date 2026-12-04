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
    if (!agent || agent.status === 'terminated') {
      return res.status(403).json({ error: 'Associated agent is missing or terminated' });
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

async function runMcpTool({ name, args = {}, agent, companyId, ip }) {
  switch (name) {
    case 'list_assigned_issues': {
      const query = { companyId, assigneeAgentId: agent._id };
      if (args.status) query.status = args.status;
      const issues = await Issue.find(query)
        .select('_id issueKey title status priority blockedBy lockedByRunId updatedAt')
        .sort({ updatedAt: -1 })
        .limit(50)
        .lean();
      return { content: [{ type: 'text', text: JSON.stringify({ issues }) }], isError: false, data: { issues } };
    }

    case 'checkout_issue': {
      if (!mongoose.Types.ObjectId.isValid(args.issueId)) {
        return { content: [{ type: 'text', text: 'Invalid issueId' }], isError: true };
      }
      const runId = new mongoose.Types.ObjectId();
      const result = await checkoutIssue({
        companyId,
        issueId: args.issueId,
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
      if (!mongoose.Types.ObjectId.isValid(args.issueId) || typeof args.body !== 'string' || !args.body.trim()) {
        return { content: [{ type: 'text', text: 'Valid issueId and non-empty body are required' }], isError: true };
      }
      const issue = await Issue.findOne({ _id: args.issueId, companyId });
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
        content: args.body.trim(),
        body: args.body.trim(),
      });
      return { content: [{ type: 'text', text: JSON.stringify({ commentId: comment._id.toString() }) }], isError: false };
    }

    case 'attach_deliverable': {
      if (!mongoose.Types.ObjectId.isValid(args.issueId) || !args.title || !args.contentOrUrl) {
        return { content: [{ type: 'text', text: 'issueId, title, and contentOrUrl are required' }], isError: true };
      }
      const issue = await Issue.findOne({ _id: args.issueId, companyId });
      if (!issue) {
        return { content: [{ type: 'text', text: 'Issue not found in workspace' }], isError: true };
      }
      const kind = ['url', 'markdown', 'file'].includes(args.kind) ? args.kind : 'url';
      issue.deliverables.push({
        type: kind,
        title: String(args.title).trim(),
        contentOrUrl: String(args.contentOrUrl),
      });
      await issue.save();
      return { content: [{ type: 'text', text: JSON.stringify({ deliverablesCount: issue.deliverables.length }) }], isError: false };
    }

    case 'submit_for_review': {
      if (!mongoose.Types.ObjectId.isValid(args.issueId)) {
        return { content: [{ type: 'text', text: 'Valid issueId is required' }], isError: true };
      }
      const issue = await Issue.findOneAndUpdate(
        { _id: args.issueId, companyId },
        { $set: { status: 'in_review', lockedByRunId: null, lockExpiresAt: null } },
        { new: true }
      );
      if (!issue) {
        return { content: [{ type: 'text', text: 'Issue not found in workspace' }], isError: true };
      }
      if (typeof args.summary === 'string' && args.summary.trim()) {
        await IssueComment.create({
          companyId,
          issueId: issue._id,
          authorType: 'agent',
          authorId: agent._id.toString(),
          authorAgentId: agent._id,
          authorName: agent.name,
          content: `[Submitted for QA Review via MCP] ${args.summary.trim()}`,
          body: `[Submitted for QA Review via MCP] ${args.summary.trim()}`,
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
