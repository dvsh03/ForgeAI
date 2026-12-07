const express = require('express');
const mongoose = require('mongoose');
const { Routine, Agent, Project, Goal } = require('../models');
const { isValidCronExpression, triggerRoutineExecution } = require('../services/cronScheduler');
const { authenticateJWT, requireCompanyMember } = require('../middleware/auth');
const { recordActivity } = require('../middleware/auditLog');

const router = express.Router();
router.use(authenticateJWT);

const loadRoutineAndRequireMember = async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.routineId)) {
      return res.status(400).json({ error: 'Invalid routine ID format' });
    }
    const routine = await Routine.findById(req.params.routineId);
    if (!routine) return res.status(404).json({ error: 'Routine not found' });
    req.routine = routine;
    req.companyId = routine.companyId;
    req.params.cid = routine.companyId.toString();
    return requireCompanyMember(req, res, next);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load routine', details: err.message });
  }
};

router.get('/companies/:cid/routines', requireCompanyMember, async (req, res) => {
  try {
    const companyId = req.company._id;
    const [routines, agents] = await Promise.all([
      Routine.find({ companyId })
        .sort({ createdAt: -1 })
        .populate('agentId', 'name role status')
        .lean(),
      Agent.find({ companyId })
        .select('name role heartbeatCron autoHeartbeatEnabled lastScheduledAt status')
        .lean(),
    ]);

    return res.status(200).json({
      routines: routines.map((r) => ({
        ...r,
        _id: r._id.toString(),
        companyId: r.companyId.toString(),
        agentId: r.agentId?._id?.toString() || r.agentId?.toString() || '',
        agentName: r.agentId?.name || 'Unassigned',
        agentRole: r.agentId?.role || '',
        agentStatus: r.agentId?.status || 'idle',
        projectId: r.projectId ? r.projectId.toString() : null,
        goalId: r.goalId ? r.goalId.toString() : null,
      })),
      agentSchedules: agents
        .filter((a) => Boolean(a.heartbeatCron) || Boolean(a.autoHeartbeatEnabled))
        .map((a) => ({
          agentId: a._id.toString(),
          name: a.name,
          role: a.role,
          heartbeatCron: a.heartbeatCron || '',
          autoHeartbeatEnabled: Boolean(a.autoHeartbeatEnabled),
          lastScheduledAt: a.lastScheduledAt || null,
          status: a.status,
        })),
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch routines', details: err.message });
  }
});

router.post('/companies/:cid/routines', requireCompanyMember, async (req, res) => {
  try {
    const companyId = req.company._id;
    const {
      name,
      description = '',
      agentId,
      cronExpression,
      promptTemplate,
      priority = 'medium',
      enabled = true,
      projectId = null,
      goalId = null,
    } = req.body || {};

    if (typeof name !== 'string' || !name.trim() || name.trim().length > 140) {
      return res.status(400).json({ error: 'Routine name is required (max 140 characters)' });
    }
    if (!agentId || !mongoose.Types.ObjectId.isValid(agentId)) {
      return res.status(400).json({ error: 'Valid assigned agentId is required' });
    }
    const agent = await Agent.findOne({ _id: agentId, companyId });
    if (!agent) {
      return res.status(400).json({ error: 'Assigned agent must belong to this company' });
    }
    if (typeof cronExpression !== 'string' || !isValidCronExpression(cronExpression.trim())) {
      return res.status(400).json({ error: 'cronExpression must be a valid 5-field cron expression' });
    }
    if (typeof promptTemplate !== 'string' || !promptTemplate.trim() || promptTemplate.length > 6000) {
      return res.status(400).json({ error: 'promptTemplate is required (max 6000 characters)' });
    }
    if (!['low', 'medium', 'high', 'urgent'].includes(priority)) {
      return res.status(400).json({ error: 'Invalid routine priority' });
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

    let resolvedGoalId = null;
    if (goalId) {
      if (!mongoose.Types.ObjectId.isValid(goalId)) {
        return res.status(400).json({ error: 'Invalid goal ID format' });
      }
      const goal = await Goal.findOne({ _id: goalId, companyId });
      if (!goal) return res.status(400).json({ error: 'Goal must belong to this company' });
      resolvedGoalId = goal._id;
    }

    const routine = await Routine.create({
      companyId,
      agentId: agent._id,
      projectId: resolvedProjectId,
      goalId: resolvedGoalId,
      name: name.trim(),
      description: typeof description === 'string' ? description.trim().slice(0, 1000) : '',
      cronExpression: cronExpression.trim(),
      promptTemplate: promptTemplate.trim(),
      priority,
      enabled: Boolean(enabled),
      createdByUserId: req.user._id,
    });

    await recordActivity({
      companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'create_routine',
      entityType: 'Routine',
      entityId: routine._id,
      details: { name: routine.name, cronExpression: routine.cronExpression, agentId: agent._id },
      ip: req.ip || '',
    });

    return res.status(201).json({ routine });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to create routine', details: err.message });
  }
});

router.patch('/routines/:routineId', loadRoutineAndRequireMember, async (req, res) => {
  try {
    const companyId = req.routine.companyId;
    const { name, description, agentId, cronExpression, promptTemplate, priority, enabled, projectId, goalId } = req.body;

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 140) {
        return res.status(400).json({ error: 'Routine name must be 1-140 characters' });
      }
      req.routine.name = name.trim();
    }
    if (description !== undefined && typeof description === 'string') {
      req.routine.description = description.trim().slice(0, 1000);
    }
    if (agentId !== undefined) {
      if (!mongoose.Types.ObjectId.isValid(agentId)) {
        return res.status(400).json({ error: 'Invalid agent ID format' });
      }
      const agent = await Agent.findOne({ _id: agentId, companyId });
      if (!agent) return res.status(400).json({ error: 'Agent must belong to this company' });
      req.routine.agentId = agent._id;
    }
    if (cronExpression !== undefined) {
      if (typeof cronExpression !== 'string' || !isValidCronExpression(cronExpression.trim())) {
        return res.status(400).json({ error: 'cronExpression must be a valid 5-field cron expression' });
      }
      req.routine.cronExpression = cronExpression.trim();
    }
    if (promptTemplate !== undefined) {
      if (typeof promptTemplate !== 'string' || !promptTemplate.trim() || promptTemplate.length > 6000) {
        return res.status(400).json({ error: 'promptTemplate must be 1-6000 characters' });
      }
      req.routine.promptTemplate = promptTemplate.trim();
    }
    if (priority !== undefined) {
      if (!['low', 'medium', 'high', 'urgent'].includes(priority)) {
        return res.status(400).json({ error: 'Invalid routine priority' });
      }
      req.routine.priority = priority;
    }
    if (enabled !== undefined) {
      req.routine.enabled = Boolean(enabled);
    }
    if (projectId !== undefined) {
      if (!projectId) {
        req.routine.projectId = null;
      } else {
        if (!mongoose.Types.ObjectId.isValid(projectId)) {
          return res.status(400).json({ error: 'Invalid projectId format' });
        }
        const project = await Project.findOne({ _id: projectId, companyId: req.routine.companyId }).select('_id');
        if (!project) return res.status(400).json({ error: 'Project must belong to this company' });
        req.routine.projectId = project._id;
      }
    }
    if (goalId !== undefined) {
      if (!goalId) {
        req.routine.goalId = null;
      } else {
        if (!mongoose.Types.ObjectId.isValid(goalId)) {
          return res.status(400).json({ error: 'Invalid goalId format' });
        }
        const goal = await Goal.findOne({ _id: goalId, companyId: req.routine.companyId }).select('_id');
        if (!goal) return res.status(400).json({ error: 'Goal must belong to this company' });
        req.routine.goalId = goal._id;
      }
    }

    await req.routine.save();
    return res.status(200).json({ routine: req.routine });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update routine', details: err.message });
  }
});

router.delete('/routines/:routineId', loadRoutineAndRequireMember, async (req, res) => {
  try {
    await req.routine.deleteOne();
    return res.status(200).json({ deleted: true, routineId: req.params.routineId });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete routine', details: err.message });
  }
});

router.post('/routines/:routineId/run', loadRoutineAndRequireMember, async (req, res) => {
  try {
    const result = await triggerRoutineExecution(req.routine, { triggerType: 'schedule' });
    await recordActivity({
      companyId: req.routine.companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'trigger_routine',
      entityType: 'Routine',
      entityId: req.routine._id,
      details: { issueId: result.issue._id, issueKey: result.issue.issueKey },
      ip: req.ip || '',
    });
    return res.status(202).json(result);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to trigger routine' });
  }
});

module.exports = router;
