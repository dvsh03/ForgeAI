const express = require('express');
const mongoose = require('mongoose');
const { Skill, Agent } = require('../models');
const { authenticateJWT, requireCompanyMember } = require('../middleware/auth');
const { recordActivity } = require('../middleware/auditLog');

const router = express.Router();
router.use(authenticateJWT);

function toSlug(input) {
  return String(input || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

const loadSkillAndRequireMember = async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.skillId)) {
      return res.status(400).json({ error: 'Invalid skill ID format' });
    }
    const skill = await Skill.findById(req.params.skillId);
    if (!skill) return res.status(404).json({ error: 'Skill not found' });
    req.skill = skill;
    req.companyId = skill.companyId;
    req.params.cid = skill.companyId.toString();
    return requireCompanyMember(req, res, next);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load skill', details: err.message });
  }
};

router.get('/companies/:cid/skills', requireCompanyMember, async (req, res) => {
  try {
    const skills = await Skill.find({ companyId: req.company._id })
      .sort({ updatedAt: -1 })
      .lean();
    return res.status(200).json({
      skills: skills.map((s) => ({
        ...s,
        _id: s._id.toString(),
        companyId: s.companyId.toString(),
      })),
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch skills', details: err.message });
  }
});

router.post('/companies/:cid/skills', requireCompanyMember, async (req, res) => {
  try {
    const companyId = req.company._id;
    const {
      name,
      slug,
      category = 'general',
      description = '',
      contentMarkdown,
      isEnabled = true,
    } = req.body || {};

    if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
      return res.status(400).json({ error: 'Skill name is required (max 120 characters)' });
    }
    if (typeof contentMarkdown !== 'string' || !contentMarkdown.trim() || contentMarkdown.length > 20000) {
      return res.status(400).json({ error: 'Skill contentMarkdown is required (max 20000 characters)' });
    }

    const normalizedSlug = toSlug(slug || name);
    if (!normalizedSlug) {
      return res.status(400).json({ error: 'Skill slug must contain alphanumeric characters' });
    }

    const duplicate = await Skill.findOne({ companyId, slug: normalizedSlug });
    if (duplicate) {
      return res.status(409).json({ error: `Skill slug "${normalizedSlug}" already exists in this workspace` });
    }

    const skill = await Skill.create({
      companyId,
      name: name.trim(),
      slug: normalizedSlug,
      category: typeof category === 'string' && category.trim() ? category.trim().slice(0, 60) : 'general',
      description: typeof description === 'string' ? description.trim().slice(0, 500) : '',
      contentMarkdown: contentMarkdown.trim(),
      version: 1,
      isEnabled: Boolean(isEnabled),
      createdByUserId: req.user._id,
    });

    await recordActivity({
      companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'create_skill',
      entityType: 'Skill',
      entityId: skill._id,
      details: { slug: skill.slug, version: skill.version },
      ip: req.ip || '',
    });

    return res.status(201).json({ skill });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to create skill', details: err.message });
  }
});

router.patch('/skills/:skillId', loadSkillAndRequireMember, async (req, res) => {
  try {
    const { name, category, description, contentMarkdown, isEnabled } = req.body;

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
        return res.status(400).json({ error: 'Skill name must be 1-120 characters' });
      }
      req.skill.name = name.trim();
    }
    if (category !== undefined && typeof category === 'string') {
      req.skill.category = category.trim().slice(0, 60) || 'general';
    }
    if (description !== undefined && typeof description === 'string') {
      req.skill.description = description.trim().slice(0, 500);
    }
    if (contentMarkdown !== undefined) {
      if (typeof contentMarkdown !== 'string' || !contentMarkdown.trim() || contentMarkdown.length > 20000) {
        return res.status(400).json({ error: 'contentMarkdown must be 1-20000 characters' });
      }
      if (contentMarkdown.trim() !== req.skill.contentMarkdown) {
        req.skill.contentMarkdown = contentMarkdown.trim();
        req.skill.version += 1;
      }
    }
    if (isEnabled !== undefined) {
      req.skill.isEnabled = Boolean(isEnabled);
    }

    await req.skill.save();
    return res.status(200).json({ skill: req.skill });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update skill', details: err.message });
  }
});

router.delete('/skills/:skillId', loadSkillAndRequireMember, async (req, res) => {
  try {
    await Agent.updateMany(
      { companyId: req.skill.companyId },
      { $pull: { skillIds: req.skill._id } }
    );
    await req.skill.deleteOne();
    return res.status(200).json({ deleted: true, skillId: req.params.skillId });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete skill', details: err.message });
  }
});

module.exports = router;
