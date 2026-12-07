const express = require('express');
const mongoose = require('mongoose');
const Company = require('../models/Company');
const Agent = require('../models/Agent');
const AgentConfigRevision = require('../models/AgentConfigRevision');
const Goal = require('../models/Goal');
const Issue = require('../models/Issue');
const IssueComment = require('../models/IssueComment');
const ActivityLog = require('../models/ActivityLog');
const Approval = require('../models/Approval');
const BudgetIncident = require('../models/BudgetIncident');
const CostEvent = require('../models/CostEvent');
const CompanySecret = require('../models/CompanySecret');
const AgentApiKey = require('../models/AgentApiKey');
const Project = require('../models/Project');
const Skill = require('../models/Skill');
const Routine = require('../models/Routine');
const CustomTool = require('../models/CustomTool');
const HeartbeatRun = require('../models/HeartbeatRun');
const WakeupQueue = require('../models/WakeupQueue');
const User = require('../models/User');
const {
  authenticateJWT,
  requireCompanyMember,
  requireCompanyAdmin,
  getCompanyMemberRole,
} = require('../middleware/auth');
const { runEventBus } = require('../services/heartbeatEngine');
const { recordActivity } = require('../middleware/auditLog');
const { scrubSensitiveData } = require('../services/vault');
const { generateAuditCSV } = require('../utils/csvExport');

const router = express.Router();

router.use(authenticateJWT);

/**
 * @route   GET /api/companies
 * @desc    Get all company workspaces accessible to the authenticated user
 * @access  Private
 */
router.get('/', async (req, res) => {
  try {
    const userId = req.user._id;
    const companies = await Company.find({
      $or: [{ ownerUserId: userId }, { 'members.userId': userId }],
    })
      .sort({ createdAt: -1 })
      .lean();

    return res.status(200).json({
      companies: companies.map((c) => ({
        ...c,
        currentUserRole: getCompanyMemberRole(c, userId),
      })),
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch companies', details: err.message });
  }
});

/**
 * @route   POST /api/companies
 * @desc    Create a new company workspace
 * @access  Private
 */
router.post('/', async (req, res) => {
  try {
    const { name, description, issuePrefix, budgetMonthlyCents, requireHireApproval } = req.body || {};

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Company name is required' });
    }

    if (issuePrefix !== undefined && typeof issuePrefix !== 'string') {
      return res.status(400).json({ error: 'Issue prefix must be a string' });
    }
    const prefix = (issuePrefix || 'PAP').trim().toUpperCase();
    if (!/^[A-Z0-9]{2,6}$/.test(prefix)) {
      return res.status(400).json({
        error: 'Issue prefix must be 2-6 alphanumeric uppercase characters (e.g. PAP)',
      });
    }

    if (budgetMonthlyCents !== undefined && (!Number.isFinite(budgetMonthlyCents) || budgetMonthlyCents < 0)) {
      return res.status(400).json({ error: 'Monthly budget must be a non-negative number of cents' });
    }

    const company = new Company({
      name: name.trim(),
      description: typeof description === 'string' ? description.trim() : '',
      issuePrefix: prefix,
      budgetMonthlyCents: typeof budgetMonthlyCents === 'number' ? budgetMonthlyCents : 10000,
      requireHireApproval: Boolean(requireHireApproval),
      ownerUserId: req.user._id,
      members: [
        {
          userId: req.user._id,
          role: 'owner',
        },
      ],
    });

    await company.save();

    await recordActivity({
      companyId: company._id,
      actorType: 'user',
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'create_company',
      entityType: 'Company',
      entityId: company._id,
      details: { name: company.name, issuePrefix: company.issuePrefix },
      ip: req.ip || '',
    });

    return res.status(201).json({
      message: 'Company workspace created successfully',
      company,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to create company', details: err.message });
  }
});

/**
 * @route   GET /api/companies/:cid/agents
 * @desc    List agents in a company workspace
 * @access  Private (Company Member)
 */
router.get('/:cid/agents', requireCompanyMember, async (req, res) => {
  try {
    const agents = await Agent.find({ companyId: req.company._id }).sort({ createdAt: 1 }).lean();
    return res.status(200).json({
      agents: agents.map((agent) => ({
        ...agent,
        _id: agent._id.toString(),
        companyId: agent.companyId.toString(),
        reportsTo: agent.reportsTo ? agent.reportsTo.toString() : null,
        skillIds: Array.isArray(agent.skillIds) ? agent.skillIds.map((s) => s.toString()) : [],
        customToolIds: Array.isArray(agent.customToolIds) ? agent.customToolIds.map((t) => t.toString()) : [],
        enableBuiltinWebTools: agent.enableBuiltinWebTools !== false,
        title: agent.title || '',
        adapterType: agent.adapter,
        adapterConfig: {
          model: agent.model,
          baseUrl: agent.baseUrl || '',
          secretKeyName: agent.secretKeyName || '',
          webhookUrl: agent.webhookUrl || '',
          heartbeatCron: agent.heartbeatCron || '',
          autoHeartbeatEnabled: Boolean(agent.autoHeartbeatEnabled),
        },
      })),
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch company agents', details: err.message });
  }
});

/**
 * @route   GET /api/companies/:cid/events/stream
 * @desc    Workspace-wide Server-Sent Events (SSE) stream for live Kanban & agent telemetry updates
 * @access  Private (Company Member)
 */
router.get('/:cid/events/stream', requireCompanyMember, (req, res) => {
  const companyIdStr = req.company._id.toString();

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  res.write(`event: connected\ndata: ${JSON.stringify({ companyId: companyIdStr })}\n\n`);

  const keepAlive = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': keep-alive\n\n');
    }
  }, 15000);

  const eventHandler = ({ event, data }) => {
    if (!res.writableEnded) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };

  runEventBus.on(`company:${companyIdStr}`, eventHandler);

  const cleanup = () => {
    clearInterval(keepAlive);
    runEventBus.removeListener(`company:${companyIdStr}`, eventHandler);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
});

/**
 * @route   GET /api/companies/:cid
 * @desc    Get details of a specific company workspace
 * @access  Private (Company Member)
 */
router.get('/:cid', requireCompanyMember, async (req, res) => {
  const companyObj = typeof req.company.toObject === 'function' ? req.company.toObject() : req.company;
  return res.status(200).json({
    company: {
      ...companyObj,
      currentUserRole: req.companyRole || getCompanyMemberRole(req.company, req.user._id),
    },
  });
});

/**
 * @route   GET /api/companies/:cid/members
 * @desc    List workspace team members with RBAC roles
 * @access  Private (Company Member)
 */
router.get('/:cid/members', requireCompanyMember, async (req, res) => {
  try {
    const company = req.company;
    const memberIds = new Set();
    if (company.ownerUserId) memberIds.add(company.ownerUserId.toString());
    for (const m of company.members || []) {
      if (m.userId) memberIds.add(m.userId.toString());
    }

    const users = await User.find({ _id: { $in: Array.from(memberIds) } })
      .select('name email')
      .lean();
    const userMap = new Map(users.map((u) => [u._id.toString(), u]));

    const members = [];
    const seen = new Set();

    if (company.ownerUserId) {
      const ownerId = company.ownerUserId.toString();
      const ownerUser = userMap.get(ownerId);
      seen.add(ownerId);
      members.push({
        userId: ownerId,
        name: ownerUser?.name || 'Workspace Owner',
        email: ownerUser?.email || '',
        role: 'owner',
        isOwner: true,
      });
    }

    for (const m of company.members || []) {
      const uid = m.userId ? m.userId.toString() : '';
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      const u = userMap.get(uid);
      members.push({
        userId: uid,
        name: u?.name || 'Member',
        email: u?.email || '',
        role: m.role || 'member',
        isOwner: false,
      });
    }

    return res.status(200).json({
      members,
      currentUserRole: req.companyRole,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load team members', details: err.message });
  }
});

/**
 * @route   POST /api/companies/:cid/members/invite
 * @desc    Invite an existing registered ForgeAI user to the workspace with a role
 * @access  Private (Admin / Owner)
 */
router.post('/:cid/members/invite', requireCompanyMember, requireCompanyAdmin, async (req, res) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const requestedRole = typeof req.body?.role === 'string' ? req.body.role.trim().toLowerCase() : 'viewer';

    if (!email) {
      return res.status(400).json({ error: 'Teammate email address is required' });
    }
    if (!['admin', 'member', 'viewer'].includes(requestedRole)) {
      return res.status(400).json({ error: 'Role must be admin, member, or viewer' });
    }

    const escaped = email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const invitedUser =
      (await User.findOne({ email })) ||
      (await User.findOne({ email: new RegExp(`^${escaped}$`, 'i') }));

    if (!invitedUser) {
      return res.status(404).json({
        error: 'No ForgeAI account exists with this email yet. Ask them to register first.',
      });
    }

    const company = req.company;
    const invitedIdStr = invitedUser._id.toString();
    const alreadyMember =
      company.ownerUserId?.toString() === invitedIdStr ||
      (company.members || []).some((m) => m.userId && m.userId.toString() === invitedIdStr);

    if (alreadyMember) {
      return res.status(409).json({ error: 'This user is already a member of this workspace' });
    }

    company.members.push({ userId: invitedUser._id, role: requestedRole });
    await company.save();

    await recordActivity({
      companyId: company._id,
      actorType: 'user',
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'invite_member',
      entityType: 'Company',
      entityId: company._id,
      details: { invitedEmail: invitedUser.email, role: requestedRole },
      ip: req.ip || '',
    });

    return res.status(201).json({
      message: `${invitedUser.name} added as ${requestedRole}`,
      member: {
        userId: invitedIdStr,
        name: invitedUser.name,
        email: invitedUser.email,
        role: requestedRole,
        isOwner: false,
      },
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to invite teammate', details: err.message });
  }
});

/**
 * @route   PATCH /api/companies/:cid/members/:memberUserId
 * @desc    Update a teammate's RBAC role (admin, member, viewer)
 * @access  Private (Admin / Owner)
 */
router.patch('/:cid/members/:memberUserId', requireCompanyMember, requireCompanyAdmin, async (req, res) => {
  try {
    const { memberUserId } = req.params;
    const nextRole = typeof req.body?.role === 'string' ? req.body.role.trim().toLowerCase() : '';
    if (!['admin', 'member', 'viewer'].includes(nextRole)) {
      return res.status(400).json({ error: 'Role must be admin, member, or viewer' });
    }

    const company = req.company;
    if (company.ownerUserId?.toString() === memberUserId) {
      return res.status(400).json({ error: 'Cannot change the role of the workspace owner' });
    }

    const member = (company.members || []).find((m) => m.userId && m.userId.toString() === memberUserId);
    if (!member) {
      return res.status(404).json({ error: 'Workspace member not found' });
    }

    member.role = nextRole;
    await company.save();

    await recordActivity({
      companyId: company._id,
      actorType: 'user',
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'update_member_role',
      entityType: 'Company',
      entityId: company._id,
      details: { memberUserId, role: nextRole },
      ip: req.ip || '',
    });

    return res.status(200).json({ message: 'Member role updated', userId: memberUserId, role: nextRole });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update member role', details: err.message });
  }
});

/**
 * @route   DELETE /api/companies/:cid/members/:memberUserId
 * @desc    Remove a teammate from the workspace
 * @access  Private (Admin / Owner)
 */
router.delete('/:cid/members/:memberUserId', requireCompanyMember, requireCompanyAdmin, async (req, res) => {
  try {
    const { memberUserId } = req.params;
    const company = req.company;
    if (company.ownerUserId?.toString() === memberUserId) {
      return res.status(400).json({ error: 'Cannot remove the workspace owner' });
    }

    const beforeCount = (company.members || []).length;
    company.members = (company.members || []).filter((m) => m.userId && m.userId.toString() !== memberUserId);
    if (company.members.length === beforeCount) {
      return res.status(404).json({ error: 'Workspace member not found' });
    }

    await company.save();

    await recordActivity({
      companyId: company._id,
      actorType: 'user',
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'remove_member',
      entityType: 'Company',
      entityId: company._id,
      details: { memberUserId },
      ip: req.ip || '',
    });

    return res.status(200).json({ message: 'Member removed from workspace' });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to remove member', details: err.message });
  }
});

/**
 * @route   POST /api/companies/:cid/agents
 * @desc    Hire an agent into a company workspace
 * @access  Private (Company Member)
 */
router.post('/:cid/agents', requireCompanyMember, async (req, res) => {
  try {
    const {
      name,
      title,
      role,
      adapterType = 'groq_llm',
      model = 'llama-3.3-70b-versatile',
      baseUrl = '',
      secretKeyName = '',
      webhookUrl = '',
      budgetMonthlyCents = 250,
      reportsTo = null,
    } = req.body || {};

    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Agent name is required' });
    }
    if (typeof role !== 'string' || !role.trim()) {
      return res.status(400).json({ error: 'Agent role is required' });
    }
    if (!['groq_llm', 'gemini_llm', 'openai_compatible', 'anthropic_llm', 'http_webhook'].includes(adapterType)) {
      return res.status(400).json({ error: 'Unsupported agent adapter' });
    }
    if (!Number.isFinite(budgetMonthlyCents) || budgetMonthlyCents < 0) {
      return res.status(400).json({ error: 'Monthly budget must be a non-negative number of cents' });
    }

    if (reportsTo) {
      if (!mongoose.Types.ObjectId.isValid(reportsTo)) {
        return res.status(400).json({ error: 'Invalid manager agent ID format' });
      }
      const manager = await Agent.findOne({ _id: reportsTo, companyId: req.company._id });
      if (!manager) {
        return res.status(400).json({ error: 'Manager must belong to this company' });
      }
    }

    const cleanBaseUrl = typeof baseUrl === 'string' ? baseUrl.trim() : '';
    const cleanSecretKey = typeof secretKeyName === 'string' ? secretKeyName.trim().toUpperCase() : '';
    const cleanWebhookUrl = typeof webhookUrl === 'string' ? webhookUrl.trim() : '';
    if (cleanBaseUrl && !/^https?:\/\//i.test(cleanBaseUrl)) {
      return res.status(400).json({ error: 'Base URL must start with http:// or https://' });
    }
    if (cleanWebhookUrl && !/^https?:\/\//i.test(cleanWebhookUrl)) {
      return res.status(400).json({ error: 'Webhook URL must start with http:// or https://' });
    }

    const existingAgentsCount = await Agent.countDocuments({ companyId: req.company._id });
    if (req.company.requireHireApproval && existingAgentsCount > 0) {
      const requester = reportsTo
        ? { _id: reportsTo }
        : await Agent.findOne({ companyId: req.company._id }).sort({ createdAt: 1 }).select('_id');

      const approval = await Approval.create({
        companyId: req.company._id,
        agentId: requester._id,
        requestedByAgentId: requester._id,
        type: 'hire_agent',
        payload: {
          name: name.trim(),
          title: typeof title === 'string' ? title.trim() : '',
          role: role.trim(),
          reportsTo: reportsTo || null,
          adapterType,
          model: typeof model === 'string' && model.trim() ? model.trim() : 'llama-3.3-70b-versatile',
          baseUrl: cleanBaseUrl,
          secretKeyName: cleanSecretKey,
          webhookUrl: cleanWebhookUrl,
          budgetMonthlyCents,
        },
        status: 'pending',
      });

      await recordActivity({
        companyId: req.company._id,
        actorType: 'user',
        actorId: req.user._id,
        actorName: req.user.name,
        action: 'request_hire_agent',
        entityType: 'Approval',
        entityId: approval._id,
        details: { name: name.trim(), role: role.trim(), adapter: adapterType },
        ip: req.ip || '',
      });

      return res.status(202).json({
        message: 'Hire request queued for human board approval',
        pendingApproval: true,
        approval,
      });
    }

    const created = await Agent.create({
      companyId: req.company._id,
      name: name.trim(),
      title: typeof title === 'string' ? title.trim() : '',
      role: role.trim(),
      reportsTo,
      adapter: adapterType,
      model: typeof model === 'string' && model.trim() ? model.trim() : 'llama-3.3-70b-versatile',
      baseUrl: cleanBaseUrl,
      secretKeyName: cleanSecretKey,
      webhookUrl: cleanWebhookUrl,
      instructionsMarkdown: '',
      budgetMonthlyCents,
      status: 'idle',
    });

    const agent = {
      _id: created._id,
      companyId: created.companyId,
      name: created.name,
      title: created.title,
      role: created.role,
      reportsTo: created.reportsTo,
      skillIds: [],
      customToolIds: [],
      adapterType: created.adapter,
      adapterConfig: {
        model: created.model,
        baseUrl: created.baseUrl || '',
        secretKeyName: created.secretKeyName || '',
        webhookUrl: created.webhookUrl || '',
      },
      status: created.status,
      budgetMonthlyCents: created.budgetMonthlyCents,
      spentMonthlyMicrocents: created.spentMonthlyMicrocents,
      instructionsMarkdown: created.instructionsMarkdown,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
    };

    await AgentConfigRevision.create({
      agentId: created._id,
      companyId: req.company._id,
      revisionNumber: 1,
      changedByUserId: req.user._id,
      instructionsMarkdown: created.instructionsMarkdown,
      adapter: created.adapter,
      model: created.model,
      budgetMonthlyCents: created.budgetMonthlyCents,
      changedKeys: ['created'],
      snapshot: created.toObject(),
      reason: 'Agent hired',
    });

    await recordActivity({
      companyId: req.company._id,
      actorType: 'user',
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'hire_agent',
      entityType: 'Agent',
      entityId: created._id,
      details: { name: created.name, role: created.role, adapter: created.adapter },
      ip: req.ip || '',
    });

    return res.status(201).json({ agent });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to hire agent', details: err.message });
  }
});

/**
 * @route   PATCH /api/companies/:cid
 * @desc    Update company workspace settings
 * @access  Private (Company Member)
 */
router.patch('/:cid', requireCompanyMember, requireCompanyAdmin, async (req, res) => {
  try {
    const updates = {};
    const { name, description, budgetMonthlyCents, requireHireApproval } = req.body || {};

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'Company name must be a non-empty string' });
      }
      updates.name = name.trim();
    }
    if (description !== undefined) {
      if (typeof description !== 'string') {
        return res.status(400).json({ error: 'Description must be a string' });
      }
      updates.description = description.trim();
    }
    if (budgetMonthlyCents !== undefined) {
      if (!Number.isFinite(budgetMonthlyCents) || budgetMonthlyCents < 0) {
        return res.status(400).json({ error: 'Budget monthly cents must be a non-negative number' });
      }
      updates.budgetMonthlyCents = budgetMonthlyCents;
    }
    if (requireHireApproval !== undefined) {
      updates.requireHireApproval = Boolean(requireHireApproval);
    }

    const updated = await Company.findByIdAndUpdate(
      req.company._id,
      { $set: updates },
      { new: true, runValidators: true }
    );

    await recordActivity({
      companyId: req.company._id,
      actorType: 'user',
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'update_company',
      entityType: 'Company',
      entityId: req.company._id,
      details: updates,
      ip: req.ip || '',
    });

    return res.status(200).json({
      message: 'Company settings updated successfully',
      company: updated,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update company', details: err.message });
  }
});

/**
 * @route   GET /api/companies/:cid/approvals
 * @desc    List governance approvals for a company
 * @access  Private (Company Member)
 */
router.get('/:cid/approvals', requireCompanyMember, async (req, res) => {
  try {
    const approvals = await Approval.find({ companyId: req.company._id })
      .sort({ createdAt: -1 })
      .limit(200)
      .populate('agentId', 'name')
      .lean();

    return res.status(200).json({
      approvals: approvals.map((approval) => ({
        ...approval,
        _id: approval._id.toString(),
        companyId: approval.companyId.toString(),
        requestedByAgentId: approval.agentId?.name ? approval.agentId.name : (approval.agentId?._id?.toString() || approval.agentId?.toString() || ''),
        agentId: approval.agentId?._id?.toString() || approval.agentId?.toString() || '',
      })),
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch approvals', details: err.message });
  }
});

/**
 * @route   GET /api/companies/:cid/budget-incidents
 * @desc    List open agent budget incidents for a company
 * @access  Private (Company Member)
 */
router.get('/:cid/budget-incidents', requireCompanyMember, async (req, res) => {
  try {
    const incidents = await BudgetIncident.find({ companyId: req.company._id, status: 'open' })
      .sort({ createdAt: -1 })
      .populate('agentId', 'name')
      .lean();
    return res.status(200).json({
      incidents: incidents.map((incident) => ({
        ...incident,
        _id: incident._id.toString(),
        companyId: incident.companyId.toString(),
        agentId: incident.agentId?._id?.toString() || incident.agentId?.toString() || '',
        agentName: incident.agentId?.name || 'Agent',
      })),
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch budget incidents', details: err.message });
  }
});

/**
 * @route   GET /api/companies/:cid/costs
 * @desc    List monthly cost summary and itemized microcent CostEvents
 * @access  Private (Company Member)
 */
router.get('/:cid/costs', requireCompanyMember, async (req, res) => {
  try {
    const companyId = req.company._id;
    const [events, agents] = await Promise.all([
      CostEvent.find({ companyId })
        .sort({ createdAt: -1 })
        .limit(200)
        .populate('agentId', 'name role')
        .lean(),
      Agent.find({ companyId })
        .select('name role budgetMonthlyCents spentMonthlyMicrocents status')
        .sort({ spentMonthlyMicrocents: -1 })
        .lean(),
    ]);

    return res.status(200).json({
      companyId: companyId.toString(),
      budgetMonthlyCents: req.company.budgetMonthlyCents,
      spentMonthlyMicrocents: req.company.spentMonthlyMicrocents,
      events: events.map((event) => ({
        ...event,
        _id: event._id.toString(),
        companyId: event.companyId.toString(),
        agentName: event.agentId?.name || 'Agent',
        agentRole: event.agentId?.role || '',
        agentId: event.agentId?._id?.toString() || event.agentId?.toString() || '',
      })),
      byAgent: agents.map((agent) => ({
        agentId: agent._id.toString(),
        name: agent.name,
        role: agent.role,
        budgetMonthlyCents: agent.budgetMonthlyCents,
        spentMonthlyMicrocents: agent.spentMonthlyMicrocents,
        status: agent.status,
      })),
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch company costs', details: err.message });
  }
});

/**
 * @route   DELETE /api/companies/:cid
 * @desc    Delete a company workspace (Only Owner)
 * @access  Private (Owner Only)
 */
router.delete('/:cid', requireCompanyMember, async (req, res) => {
  try {
    if (req.company.ownerUserId.toString() !== req.user._id.toString()) {
      return res.status(403).json({ error: 'Only the company owner can delete this workspace' });
    }

    const companyId = req.company._id;

    // Clean up all associated workspace records
    await Promise.all([
      Company.findByIdAndDelete(companyId),
      Agent.deleteMany({ companyId }),
      AgentConfigRevision.deleteMany({ companyId }),
      AgentApiKey.deleteMany({ companyId }),
      CompanySecret.deleteMany({ companyId }),
      Project.deleteMany({ companyId }),
      Skill.deleteMany({ companyId }),
      Routine.deleteMany({ companyId }),
      CustomTool.deleteMany({ companyId }),
      Approval.deleteMany({ companyId }),
      BudgetIncident.deleteMany({ companyId }),
      CostEvent.deleteMany({ companyId }),
      HeartbeatRun.deleteMany({ companyId }),
      WakeupQueue.deleteMany({ companyId }),
      ActivityLog.deleteMany({ companyId }),
      Goal.deleteMany({ companyId }),
      Issue.deleteMany({ companyId }),
      IssueComment.deleteMany({ companyId }),
    ]);

    return res.status(200).json({ message: 'Company workspace deleted successfully' });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete company', details: err.message });
  }
});

/**
 * @route   POST /api/companies/:cid/seed-demo
 * @desc    Seeds a 4-agent startup org (CEO, CTO, Senior Engineer, Growth Marketer), 2 Goals, and 3 starter Issues
 * @access  Private (Admin / Owner)
 */
router.post('/:cid/seed-demo', requireCompanyMember, requireCompanyAdmin, async (req, res) => {
  try {
    const company = req.company;
    const companyId = company._id;

    // 1. Create CEO Agent
    const ceoAgent = await Agent.create({
      companyId,
      name: 'Elena Vance (CEO)',
      role: 'CEO',
      reportsTo: null,
      adapter: 'groq_llm',
      model: 'llama-3.3-70b-versatile',
      status: 'idle',
      instructionsMarkdown:
        '# CEO Directive\nYou are the autonomous CEO of the company. Break down strategic goals into tactical tickets, assign work to CTO and Growth Marketer, and ensure high operational rigor.',
      budgetMonthlyCents: 5000,
    });

    // 2. Create CTO Agent
    const ctoAgent = await Agent.create({
      companyId,
      name: 'Marcus Brody (CTO)',
      role: 'CTO',
      reportsTo: ceoAgent._id,
      adapter: 'groq_llm',
      model: 'llama-3.3-70b-versatile',
      status: 'idle',
      instructionsMarkdown:
        '# CTO Directive\nYou lead engineering. Architect clean REST APIs, oversee database schemas, verify acceptance checklists, and supervise the Senior Engineer.',
      budgetMonthlyCents: 3500,
    });

    // 3. Create Senior Engineer Agent
    const engAgent = await Agent.create({
      companyId,
      name: 'Kaelen Voss (Senior Engineer)',
      role: 'Senior Engineer',
      reportsTo: ctoAgent._id,
      adapter: 'groq_llm',
      model: 'llama-3.3-70b-versatile',
      status: 'idle',
      instructionsMarkdown:
        '# Senior Engineer Directive\nImplement robust backend services, lock tickets with atomic checkout, write clean tests, and attach deliverables before submitting to In Review.',
      budgetMonthlyCents: 2500,
    });

    // 4. Create Growth Marketer Agent
    const mktAgent = await Agent.create({
      companyId,
      name: 'Sarah Connor (Growth Marketer)',
      role: 'Growth Marketer',
      reportsTo: ceoAgent._id,
      adapter: 'gemini_llm',
      model: 'gemini-3.5-flash-lite',
      status: 'idle',
      instructionsMarkdown:
        '# Growth Marketer Directive\nCraft launch campaigns, write developer docs, analyze competitive positioning, and execute audience acquisition sprints.',
      budgetMonthlyCents: 2000,
    });

    const agents = [ceoAgent, ctoAgent, engAgent, mktAgent];

    // Create Initial Agent Config Revisions
    await Promise.all(
      agents.map((agent) =>
        AgentConfigRevision.create({
          agentId: agent._id,
          companyId,
          revisionNumber: 1,
          changedByUserId: req.user._id,
          instructionsMarkdown: agent.instructionsMarkdown,
          adapter: agent.adapter,
          model: agent.model,
          budgetMonthlyCents: agent.budgetMonthlyCents,
          snapshot: agent.toObject(),
          reason: 'Initial demo startup seed snapshot',
        })
      )
    );

    // 5. Create 2 Goals
    const goal1 = await Goal.create({
      companyId,
      title: 'Launch ForgeAI Autonomous AI Workforce MVP',
      description: 'Ship a production-grade multi-agent control plane on free-tier cloud with $0 budget.',
      status: 'active',
      createdByUserId: req.user._id,
      targetDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
    });

    const goal2 = await Goal.create({
      companyId,
      title: 'Acquire First 50 Active Control Plane Workspaces',
      description: 'Execute launch campaign across developer communities and showcase 1-click demo automation.',
      status: 'active',
      createdByUserId: req.user._id,
      targetDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });

    // 6. Create 3 Starter Issues with Atomic Issue Counter
    // Increment counter by 3
    const updatedCompany = await Company.findByIdAndUpdate(
      companyId,
      { $inc: { issueCounter: 3 } },
      { new: true }
    );
    const startCounter = updatedCompany.issueCounter - 3;
    const prefix = updatedCompany.issuePrefix;

    const issue1 = await Issue.create({
      companyId,
      goalId: goal1._id,
      issueNumber: startCounter + 1,
      issueKey: `${prefix}-${startCounter + 1}`,
      title: 'Architect zero-setup cloud AI adapters & atomic checkout lock',
      description: 'Implement Groq and Gemini adapters with 5-minute checkout lease and 409 conflict handling.',
      status: 'todo',
      priority: 'high',
      assigneeAgentId: ctoAgent._id,
      creatorUserId: req.user._id,
      acceptanceCriteria: [
        { id: 'ac1', text: 'Groq LLM adapter supports llama-3.3-70b JSON tool calls', completed: false },
        { id: 'ac2', text: 'Atomic findOneAndUpdate locks ticket with 5-minute TTL', completed: false },
        { id: 'ac3', text: 'Returns 409 Conflict if locked by concurrent run', completed: false },
      ],
      deliverables: [],
    });

    const issue2 = await Issue.create({
      companyId,
      goalId: goal1._id,
      issueNumber: startCounter + 2,
      issueKey: `${prefix}-${startCounter + 2}`,
      title: 'Implement Delta-Only Comment Hydration & 30s Watchdog',
      description: 'Only send unread comments to LLM prompt to save 70% tokens, and sweep stalled zombie runs.',
      status: 'backlog',
      priority: 'urgent',
      assigneeAgentId: engAgent._id,
      creatorUserId: req.user._id,
      acceptanceCriteria: [
        { id: 'ac1', text: 'Track lastHydratedCommentCount per ticket', completed: false },
        { id: 'ac2', text: 'Skip hydrated comments during prompt assembly', completed: false },
        { id: 'ac3', text: 'Watchdog resets expired running locks every 30 seconds', completed: false },
      ],
      deliverables: [],
    });

    const issue3 = await Issue.create({
      companyId,
      goalId: goal2._id,
      issueNumber: startCounter + 3,
      issueKey: `${prefix}-${startCounter + 3}`,
      title: 'Draft Product Launch Campaign & Demo Documentation',
      description: 'Prepare launch notes, screenshots of visual org chart, and 1-click setup instructions.',
      status: 'todo',
      priority: 'medium',
      assigneeAgentId: mktAgent._id,
      creatorUserId: req.user._id,
      acceptanceCriteria: [
        { id: 'ac1', text: 'Write launch summary highlighting $0 free-tier operation', completed: false },
        { id: 'ac2', text: 'Document AES-256 vault security & human governance gates', completed: false },
      ],
      deliverables: [],
    });

    await recordActivity({
      companyId,
      actorType: 'user',
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'seed_demo_company',
      entityType: 'Company',
      entityId: companyId,
      details: {
        agentsCount: agents.length,
        goalsCount: 2,
        issuesCount: 3,
      },
      ip: req.ip || '',
    });

    return res.status(201).json({
      message: 'Demo company successfully seeded with 4 agents, 2 goals, and 3 starter issues',
      company: updatedCompany,
      agents,
      goals: [goal1, goal2],
      issues: [issue1, issue2, issue3],
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to seed demo company', details: err.message });
  }
});

/**
 * @route   GET /api/companies/:cid/export
 * @desc    Export company workspace as JSON with secrets strictly scrubbed
 * @access  Private (Company Member)
 */
router.get('/:cid/export', requireCompanyMember, async (req, res) => {
  try {
    const companyId = req.company._id;

    const [agents, revisions, goals, issues, comments] = await Promise.all([
      Agent.find({ companyId }).lean(),
      AgentConfigRevision.find({ companyId }).lean(),
      Goal.find({ companyId }).lean(),
      Issue.find({ companyId }).lean(),
      IssueComment.find({ companyId }).lean(),
    ]);

    // Format export package with metadata
    const rawExport = {
      exportVersion: '1.0.0',
      exportedAt: new Date().toISOString(),
      company: req.company.toObject(),
      agents,
      revisions,
      goals,
      issues,
      comments,
    };

    // Strict security rule: scrub all potential secret keys
    const scrubbed = scrubSensitiveData(rawExport);

    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="forgeai-export-${req.company.issuePrefix}-${Date.now()}.json"`
    );

    return res.status(200).send(JSON.stringify(scrubbed, null, 2));
  } catch (err) {
    return res.status(500).json({ error: 'Failed to export company data', details: err.message });
  }
});

/**
 * @route   POST /api/companies/import
 * @desc    Import company workspace from exported JSON
 * @access  Private
 */
router.post('/import', async (req, res) => {
  let createdCompanyId = null;
  try {
    const importData = req.body || {};

    if (!importData || !importData.company || typeof importData.company.name !== 'string' || !importData.company.name.trim()) {
      return res.status(400).json({ error: 'Invalid import file format: missing company name' });
    }

    const { company: sourceCompany, agents = [], goals = [], issues = [] } = importData;
    if (!Array.isArray(agents) || !Array.isArray(goals) || !Array.isArray(issues)) {
      return res.status(400).json({ error: 'Invalid import file format: agents, goals, and issues must be arrays' });
    }

    const cleanPrefix = typeof sourceCompany.issuePrefix === 'string' && /^[A-Za-z0-9]{2,6}$/.test(sourceCompany.issuePrefix.trim())
      ? sourceCompany.issuePrefix.trim().toUpperCase()
      : 'IMP';

    const safeCompanyBaseName = sourceCompany.name.trim().slice(0, 89);

    // Create new Company for the importing user
    const newCompany = await Company.create({
      name: `${safeCompanyBaseName} (Imported)`,
      description: typeof sourceCompany.description === 'string' ? sourceCompany.description.slice(0, 500) : '',
      issuePrefix: cleanPrefix,
      budgetMonthlyCents: Number.isFinite(sourceCompany.budgetMonthlyCents) && sourceCompany.budgetMonthlyCents >= 0
        ? sourceCompany.budgetMonthlyCents
        : 10000,
      requireHireApproval: Boolean(sourceCompany.requireHireApproval),
      ownerUserId: req.user._id,
      members: [{ userId: req.user._id, role: 'owner' }],
    });

    const companyId = newCompany._id;
    createdCompanyId = companyId;
    const idMap = new Map();

    // 1. Import Agents & map old _id -> new _id
    for (const a of agents) {
      if (!a || typeof a !== 'object' || typeof a.name !== 'string' || !a.name.trim()) continue;
      const created = await Agent.create({
        companyId,
        name: a.name.trim().slice(0, 100),
        role: typeof a.role === 'string' && a.role.trim() ? a.role.trim().slice(0, 80) : 'general',
        avatar: typeof a.avatar === 'string' ? a.avatar.slice(0, 500) : '',
        reportsTo: null, // will link in second pass
        adapter: ['groq_llm', 'gemini_llm', 'openai_compatible', 'anthropic_llm', 'http_webhook'].includes(a.adapter)
          ? a.adapter
          : 'groq_llm',
        model: typeof a.model === 'string' && a.model.trim() ? a.model.trim().slice(0, 200) : 'llama-3.3-70b-versatile',
        instructionsMarkdown: typeof a.instructionsMarkdown === 'string' ? a.instructionsMarkdown : '',
        budgetMonthlyCents: Number.isFinite(a.budgetMonthlyCents) && a.budgetMonthlyCents >= 0 ? a.budgetMonthlyCents : 2500,
        status: 'idle',
      });
      if (a._id) idMap.set(String(a._id), created._id);
    }

    // Link reportsTo for Org Chart hierarchy
    for (const a of agents) {
      if (a && a._id && a.reportsTo && idMap.has(String(a._id)) && idMap.has(String(a.reportsTo))) {
        const newAgentId = idMap.get(String(a._id));
        const newReportsTo = idMap.get(String(a.reportsTo));
        await Agent.findByIdAndUpdate(newAgentId, { reportsTo: newReportsTo });
      }
    }

    // 2. Import Goals
    for (const g of goals) {
      if (!g || typeof g !== 'object' || typeof g.title !== 'string' || !g.title.trim()) continue;
      let targetDateVal = null;
      if (g.targetDate && (typeof g.targetDate === 'string' || g.targetDate instanceof Date)) {
        const parsed = new Date(g.targetDate);
        if (!isNaN(parsed.getTime())) targetDateVal = parsed;
      }

      const created = await Goal.create({
        companyId,
        title: g.title.trim().slice(0, 200),
        description: typeof g.description === 'string' ? g.description.slice(0, 2000) : '',
        status: ['active', 'completed', 'archived'].includes(g.status) ? g.status : 'active',
        targetDate: targetDateVal,
        createdByUserId: req.user._id,
      });
      if (g._id) idMap.set(String(g._id), created._id);
    }

    // 3. Import Issues (deduplicating issueNumber so unique { companyId, issueKey } never collides)
    const usedIssueNumbers = new Set();
    let maxIssueNumber = 0;
    for (const iss of issues) {
      if (!iss || typeof iss !== 'object' || typeof iss.title !== 'string' || !iss.title.trim()) continue;
      let issueNum = Number.isInteger(iss.issueNumber) && iss.issueNumber > 0 ? iss.issueNumber : maxIssueNumber + 1;
      while (usedIssueNumbers.has(issueNum)) {
        issueNum += 1;
      }
      usedIssueNumbers.add(issueNum);
      if (issueNum > maxIssueNumber) maxIssueNumber = issueNum;

      const created = await Issue.create({
        companyId,
        goalId: iss.goalId && idMap.has(String(iss.goalId)) ? idMap.get(String(iss.goalId)) : null,
        issueNumber: issueNum,
        issueKey: `${newCompany.issuePrefix}-${issueNum}`,
        title: iss.title.trim().slice(0, 250),
        description: typeof iss.description === 'string' ? iss.description : '',
        status: ['backlog', 'todo', 'in_progress', 'in_review', 'done'].includes(iss.status) ? iss.status : 'backlog',
        priority: ['low', 'medium', 'high', 'urgent'].includes(iss.priority) ? iss.priority : 'medium',
        assigneeAgentId:
          iss.assigneeAgentId && idMap.has(String(iss.assigneeAgentId))
            ? idMap.get(String(iss.assigneeAgentId))
            : null,
        creatorUserId: req.user._id,
        acceptanceCriteria: Array.isArray(iss.acceptanceCriteria) ? iss.acceptanceCriteria : [],
        deliverables: Array.isArray(iss.deliverables) ? iss.deliverables : [],
      });
      if (iss._id) idMap.set(String(iss._id), created._id);
    }

    // Update issueCounter to maxIssueNumber
    if (maxIssueNumber > 0) {
      await Company.findByIdAndUpdate(companyId, { issueCounter: maxIssueNumber });
    }

    await recordActivity({
      companyId,
      actorType: 'user',
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'import_company',
      entityType: 'Company',
      entityId: companyId,
      details: {
        importedAgents: agents.length,
        importedGoals: goals.length,
        importedIssues: issues.length,
      },
      ip: req.ip || '',
    });

    return res.status(201).json({
      message: 'Company workspace successfully imported. Note: API keys scrubbed; configure in Secrets Vault.',
      company: newCompany,
      counts: {
        agents: agents.length,
        goals: goals.length,
        issues: issues.length,
      },
    });
  } catch (err) {
    if (createdCompanyId) {
      await Promise.allSettled([
        Company.findByIdAndDelete(createdCompanyId),
        Agent.deleteMany({ companyId: createdCompanyId }),
        Goal.deleteMany({ companyId: createdCompanyId }),
        Issue.deleteMany({ companyId: createdCompanyId }),
      ]);
    }
    console.error('[Import Error]:', err);
    const status = err.name === 'ValidationError' ? 400 : 500;
    return res.status(status).json({ error: 'Failed to import company data', details: err.message });
  }
});

/**
 * @route   GET /api/companies/:cid/audit
 * @desc    List the company's recent immutable activity audit entries
 * @access  Private (Company Member)
 */
router.get('/:cid/audit', requireCompanyMember, async (req, res) => {
  try {
    const logs = await ActivityLog.find({ companyId: req.company._id })
      .sort({ createdAt: -1 })
      .limit(500)
      .lean();
    return res.status(200).json({ logs });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch audit log', details: err.message });
  }
});

/**
 * @route   GET /api/companies/:cid/audit/export
 * @desc    Export company audit trail as RFC 4180 CSV
 * @access  Private (Company Member)
 */
router.get('/:cid/audit/export', requireCompanyMember, async (req, res) => {
  try {
    const logs = await ActivityLog.find({ companyId: req.company._id })
      .sort({ createdAt: -1 })
      .limit(10000)
      .lean();

    const csvData = generateAuditCSV(logs);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="audit-log-${req.company.issuePrefix}-${Date.now()}.csv"`
    );

    return res.status(200).send(csvData);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to export audit log CSV', details: err.message });
  }
});

module.exports = router;
