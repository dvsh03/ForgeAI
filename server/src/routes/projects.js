const express = require('express');
const mongoose = require('mongoose');
const { Project, Goal, Agent, Issue } = require('../models');
const { authenticateJWT, requireCompanyMember } = require('../middleware/auth');
const { recordActivity } = require('../middleware/auditLog');

const router = express.Router();
router.use(authenticateJWT);

const ALLOWED_PROJECT_STATUSES = ['planned', 'in_progress', 'completed', 'paused'];

const loadProjectAndRequireMember = async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.projectId)) {
      return res.status(400).json({ error: 'Invalid project ID format' });
    }
    const project = await Project.findById(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    req.project = project;
    req.companyId = project.companyId;
    req.params.cid = project.companyId.toString();
    return requireCompanyMember(req, res, next);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load project', details: err.message });
  }
};

router.get('/companies/:cid/projects', requireCompanyMember, async (req, res) => {
  try {
    const companyId = req.company._id;
    const [projects, issues] = await Promise.all([
      Project.find({ companyId }).sort({ createdAt: -1 }).lean(),
      Issue.find({ companyId, projectId: { $ne: null } }).select('projectId status').lean(),
    ]);

    const statsByProject = new Map();
    for (const issue of issues) {
      const pid = issue.projectId.toString();
      const entry = statsByProject.get(pid) || { totalIssues: 0, doneIssues: 0 };
      entry.totalIssues += 1;
      if (issue.status === 'done') entry.doneIssues += 1;
      statsByProject.set(pid, entry);
    }

    return res.status(200).json({
      projects: projects.map((project) => {
        const stats = statsByProject.get(project._id.toString()) || { totalIssues: 0, doneIssues: 0 };
        return {
          ...project,
          _id: project._id.toString(),
          companyId: project.companyId.toString(),
          goalId: project.goalId ? project.goalId.toString() : null,
          leadAgentId: project.leadAgentId ? project.leadAgentId.toString() : null,
          ...stats,
        };
      }),
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch projects', details: err.message });
  }
});

router.post('/companies/:cid/projects', requireCompanyMember, async (req, res) => {
  try {
    const companyId = req.company._id;
    const {
      name,
      description = '',
      repoUrl = '',
      defaultBranch = 'main',
      status = 'planned',
      goalId = null,
      leadAgentId = null,
    } = req.body || {};

    if (typeof name !== 'string' || !name.trim() || name.trim().length > 140) {
      return res.status(400).json({ error: 'Project name is required (max 140 characters)' });
    }
    if (typeof description !== 'string' || description.length > 2000) {
      return res.status(400).json({ error: 'Project description cannot exceed 2000 characters' });
    }
    if (typeof repoUrl !== 'string' || repoUrl.length > 1000) {
      return res.status(400).json({ error: 'Repository URL cannot exceed 1000 characters' });
    }
    if (!ALLOWED_PROJECT_STATUSES.includes(status)) {
      return res.status(400).json({ error: 'Invalid project status' });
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

    let resolvedLeadId = null;
    if (leadAgentId) {
      if (!mongoose.Types.ObjectId.isValid(leadAgentId)) {
        return res.status(400).json({ error: 'Invalid lead agent ID format' });
      }
      const agent = await Agent.findOne({ _id: leadAgentId, companyId });
      if (!agent) return res.status(400).json({ error: 'Lead agent must belong to this company' });
      resolvedLeadId = agent._id;
    }

    const project = await Project.create({
      companyId,
      goalId: resolvedGoalId,
      leadAgentId: resolvedLeadId,
      name: name.trim(),
      description: description.trim(),
      repoUrl: repoUrl.trim(),
      defaultBranch: typeof defaultBranch === 'string' && defaultBranch.trim() ? defaultBranch.trim() : 'main',
      status,
      createdByUserId: req.user._id,
    });

    await recordActivity({
      companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'create_project',
      entityType: 'Project',
      entityId: project._id,
      details: { name: project.name, repoUrl: project.repoUrl },
      ip: req.ip || '',
    });

    return res.status(201).json({ project });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to create project', details: err.message });
  }
});

router.patch('/projects/:projectId', loadProjectAndRequireMember, async (req, res) => {
  try {
    const companyId = req.project.companyId;
    const { name, description, repoUrl, defaultBranch, status, goalId, leadAgentId } = req.body;

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 140) {
        return res.status(400).json({ error: 'Project name must be 1-140 characters' });
      }
      req.project.name = name.trim();
    }
    if (description !== undefined) {
      if (typeof description !== 'string' || description.length > 2000) {
        return res.status(400).json({ error: 'Description cannot exceed 2000 characters' });
      }
      req.project.description = description.trim();
    }
    if (repoUrl !== undefined) {
      if (typeof repoUrl !== 'string' || repoUrl.length > 1000) {
        return res.status(400).json({ error: 'Repository URL cannot exceed 1000 characters' });
      }
      req.project.repoUrl = repoUrl.trim();
    }
    if (defaultBranch !== undefined && typeof defaultBranch === 'string') {
      req.project.defaultBranch = defaultBranch.trim() || 'main';
    }
    if (status !== undefined) {
      if (!ALLOWED_PROJECT_STATUSES.includes(status)) {
        return res.status(400).json({ error: 'Invalid project status' });
      }
      req.project.status = status;
    }
    if (goalId !== undefined) {
      if (!goalId) {
        req.project.goalId = null;
      } else {
        if (!mongoose.Types.ObjectId.isValid(goalId)) {
          return res.status(400).json({ error: 'Invalid goal ID format' });
        }
        const goal = await Goal.findOne({ _id: goalId, companyId });
        if (!goal) return res.status(400).json({ error: 'Goal must belong to this company' });
        req.project.goalId = goal._id;
      }
    }
    if (leadAgentId !== undefined) {
      if (!leadAgentId) {
        req.project.leadAgentId = null;
      } else {
        if (!mongoose.Types.ObjectId.isValid(leadAgentId)) {
          return res.status(400).json({ error: 'Invalid lead agent ID format' });
        }
        const agent = await Agent.findOne({ _id: leadAgentId, companyId });
        if (!agent) return res.status(400).json({ error: 'Lead agent must belong to this company' });
        req.project.leadAgentId = agent._id;
      }
    }

    await req.project.save();
    return res.status(200).json({ project: req.project });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update project', details: err.message });
  }
});

router.delete('/projects/:projectId', loadProjectAndRequireMember, async (req, res) => {
  try {
    const Routine = require('../models/Routine');
    await Promise.all([
      Issue.updateMany(
        { companyId: req.project.companyId, projectId: req.project._id },
        { $set: { projectId: null } }
      ),
      Routine.updateMany(
        { companyId: req.project.companyId, projectId: req.project._id },
        { $set: { projectId: null } }
      ),
    ]);
    await req.project.deleteOne();
    return res.status(200).json({ deleted: true, projectId: req.params.projectId });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete project', details: err.message });
  }
});

module.exports = router;
