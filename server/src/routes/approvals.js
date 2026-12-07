const express = require('express');
const mongoose = require('mongoose');
const Approval = require('../models/Approval');
const Agent = require('../models/Agent');
const Company = require('../models/Company');
const Goal = require('../models/Goal');
const { authenticateJWT, requireCompanyMember, requireCompanyAdmin } = require('../middleware/auth');
const { recordActivity } = require('../middleware/auditLog');
const { enqueueWakeup } = require('../services/wakeupQueue');

const router = express.Router();

const loadApproval = async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.approvalId)) {
      return res.status(400).json({ error: 'Invalid approval ID format' });
    }
    const approval = await Approval.findById(req.params.approvalId);
    if (!approval) return res.status(404).json({ error: 'Approval not found' });
    req.approval = approval;
    req.companyId = approval.companyId;
    req.params.cid = approval.companyId.toString();
    return next();
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load approval', details: err.message });
  }
};

router.use(authenticateJWT);
router.use('/:approvalId', loadApproval, requireCompanyMember);

router.post('/:approvalId/decide', requireCompanyAdmin, async (req, res) => {
  try {
    const { decision, decisionNote = '' } = req.body || {};
    if (!['approved', 'rejected'].includes(decision)) {
      return res.status(400).json({ error: 'Decision must be approved or rejected' });
    }
    if (typeof decisionNote !== 'string' || decisionNote.length > 2000) {
      return res.status(400).json({ error: 'Decision note must be a string of at most 2000 characters' });
    }
    if (req.approval.status !== 'pending') {
      return res.status(409).json({ error: 'This approval has already been decided' });
    }

    const cleanNote = decisionNote.trim();
    const payload = req.approval.payload || {};
    let validatedManagerId = null;
    let validatedTargetDate = null;
    let budgetTargetAgent = null;
    let budgetTargetCompany = null;
    let validatedNewBudget = null;

    if (decision === 'approved' && req.approval.type === 'hire_agent') {
      if (typeof payload.name !== 'string' || !payload.name.trim() || typeof payload.role !== 'string' || !payload.role.trim()) {
        return res.status(400).json({ error: 'Hire approval must include an agent name and role' });
      }
      validatedManagerId = payload.reportsTo || req.approval.agentId || null;
      if (validatedManagerId) {
        const manager = await Agent.findOne({ _id: validatedManagerId, companyId: req.approval.companyId });
        if (!manager) return res.status(400).json({ error: 'Hire approval references an invalid manager agent' });
      }
    }

    if (decision === 'approved' && req.approval.type === 'budget_override') {
      validatedNewBudget = payload.budgetMonthlyCents ?? payload.newBudgetMonthlyCents;
      if (!Number.isFinite(validatedNewBudget) || validatedNewBudget < 0) {
        return res.status(400).json({ error: 'Budget approval must include a non-negative budgetMonthlyCents value' });
      }
      if (payload.agentId) {
        budgetTargetAgent = await Agent.findOne({ _id: payload.agentId, companyId: req.approval.companyId });
        if (!budgetTargetAgent) return res.status(400).json({ error: 'Budget approval references an invalid agent' });
        if (validatedNewBudget * 10000 <= budgetTargetAgent.spentMonthlyMicrocents) {
          return res.status(400).json({ error: "Approved budget must exceed the agent's current monthly spend" });
        }
      } else {
        budgetTargetCompany = await Company.findById(req.approval.companyId);
        if (!budgetTargetCompany) return res.status(404).json({ error: 'Company not found' });
        if (validatedNewBudget * 10000 <= budgetTargetCompany.spentMonthlyMicrocents) {
          return res.status(400).json({ error: "Approved budget must exceed the company's current monthly spend" });
        }
      }
    }

    if (decision === 'approved' && req.approval.type === 'strategy_plan') {
      const title = payload.objective || payload.title;
      if (typeof title !== 'string' || !title.trim()) {
        return res.status(400).json({ error: 'Strategy approval must include an objective or title' });
      }
      if (payload.targetDate) {
        validatedTargetDate = new Date(payload.targetDate);
        if (Number.isNaN(validatedTargetDate.getTime())) {
          return res.status(400).json({ error: 'Strategy target date is invalid' });
        }
      }
    }

    // Atomically claim the pending approval before running side effects (prevents TOCTOU races)
    const claimedApproval = await Approval.findOneAndUpdate(
      { _id: req.approval._id, status: 'pending' },
      {
        $set: {
          status: decision,
          decisionNote: cleanNote,
          decidedByUserId: req.user._id,
          decidedAt: new Date(),
        },
      },
      { new: true }
    );
    if (!claimedApproval) {
      return res.status(409).json({ error: 'This approval has already been decided' });
    }
    req.approval = claimedApproval;

    let result = null;
    if (decision === 'approved' && req.approval.type === 'hire_agent') {
      result = await Agent.create({
        companyId: req.approval.companyId,
        name: payload.name.trim(),
        title: typeof payload.title === 'string' ? payload.title.trim() : '',
        role: payload.role.trim(),
        reportsTo: validatedManagerId,
        adapter: ['groq_llm', 'gemini_llm', 'openai_compatible', 'anthropic_llm', 'http_webhook'].includes(payload.adapterType) ? payload.adapterType : 'groq_llm',
        model: typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : 'llama-3.3-70b-versatile',
        baseUrl: typeof payload.baseUrl === 'string' ? payload.baseUrl.trim() : '',
        secretKeyName: typeof payload.secretKeyName === 'string' ? payload.secretKeyName.trim().toUpperCase() : '',
        webhookUrl: typeof payload.webhookUrl === 'string' ? payload.webhookUrl.trim() : '',
        budgetMonthlyCents: Number.isFinite(payload.budgetMonthlyCents) && payload.budgetMonthlyCents >= 0
          ? payload.budgetMonthlyCents
          : 250,
        status: 'idle',
      });
    }

    if (decision === 'approved' && req.approval.type === 'budget_override') {
      if (budgetTargetAgent) {
        budgetTargetAgent.budgetMonthlyCents = validatedNewBudget;
        if (budgetTargetAgent.status === 'budget_stopped' && budgetTargetAgent.spentMonthlyMicrocents < validatedNewBudget * 10000) {
          budgetTargetAgent.status = 'idle';
        }
        await budgetTargetAgent.save();
      } else if (budgetTargetCompany) {
        budgetTargetCompany.budgetMonthlyCents = validatedNewBudget;
        await budgetTargetCompany.save();
      }
    }

    if (decision === 'approved' && req.approval.type === 'strategy_plan') {
      const title = payload.objective || payload.title;
      result = await Goal.create({
        companyId: req.approval.companyId,
        title: title.trim().slice(0, 200),
        description: typeof payload.description === 'string' ? payload.description.slice(0, 2000) : '',
        targetDate: validatedTargetDate,
        createdByUserId: req.user._id,
      });
    }

    if (req.approval.agentId) {
      try {
        await enqueueWakeup({
          companyId: req.approval.companyId,
          agentId: req.approval.agentId,
          triggerType: 'approval_resolved',
          payload: {
            approvalId: req.approval._id,
            approvalType: req.approval.type,
            decision,
            decisionNote: req.approval.decisionNote,
          },
        });
      } catch (wakeErr) {
        // non-blocking
      }
    }

    await recordActivity({
      companyId: req.approval.companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: `approval_${decision}`,
      entityType: 'Approval',
      entityId: req.approval._id,
      details: { type: req.approval.type, decisionNote: req.approval.decisionNote },
      ip: req.ip || '',
    });

    return res.status(200).json({
      approval: req.approval,
      result: result ? { _id: result._id, name: result.name, title: result.title } : null,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to decide approval', details: err.message });
  }
});

module.exports = router;
