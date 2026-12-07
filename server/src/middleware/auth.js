const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const Company = require('../models/Company');
const { getJwtSecret } = require('../utils/jwtConfig');

/**
 * Verifies JWT token from Authorization header and attaches authenticated user to req.user.
 */
const authenticateJWT = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Authentication required. Bearer token missing.',
      });
    }

    const token = authHeader.split(' ')[1];
    const secret = getJwtSecret();

    let decoded;
    try {
      decoded = jwt.verify(token, secret);
    } catch (jwtErr) {
      return res.status(401).json({
        error: 'Invalid or expired authentication token',
        details: jwtErr.message,
      });
    }

    if (!decoded || !decoded.id) {
      return res.status(401).json({ error: 'Malformed token payload' });
    }

    const user = await User.findById(decoded.id);
    if (!user) {
      return res.status(401).json({
        error: 'User account no longer exists. Please sign in or register again.',
      });
    }

    if (typeof decoded.tokenVersion === 'number' && decoded.tokenVersion !== (user.tokenVersion || 0)) {
      return res.status(401).json({
        error: 'Session has been invalidated after a password change. Please sign in again.',
      });
    }

    req.user = user;
    next();
  } catch (err) {
    return res.status(500).json({
      error: 'Authentication verification failure',
      details: err.message,
    });
  }
};

const getCompanyMemberRole = (company, userId) => {
  if (!company || !userId) return null;
  const userIdStr = userId.toString();
  if (company.ownerUserId && company.ownerUserId.toString() === userIdStr) {
    return 'owner';
  }
  const member = Array.isArray(company.members)
    ? company.members.find((m) => m.userId && m.userId.toString() === userIdStr)
    : null;
  return member ? member.role || 'member' : null;
};

/**
 * Strict Multi-Tenant Isolation Middleware.
 * Ensures the authenticated user is an owner or member of the target company workspace,
 * attaches req.companyRole, and blocks mutating operations from read-only 'viewer' accounts.
 */
const requireCompanyMember = async (req, res, next) => {
  try {
    const companyId =
      req.companyId ||
      (req.company && req.company._id) ||
      (req.agent && req.agent.companyId) ||
      (req.approval && req.approval.companyId) ||
      (req.incident && req.incident.companyId) ||
      req.params.cid ||
      req.params.companyId ||
      req.headers['x-company-id'] ||
      req.query.companyId ||
      (req.body && req.body.companyId);

    if (!companyId) {
      return res.status(400).json({ error: 'Company ID is required to access this resource' });
    }

    let company;
    if (mongoose.Types.ObjectId.isValid(companyId)) {
      company = await Company.findById(companyId);
    } else if (companyId === 'demo_company_1' || companyId === 'default') {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      // Strictly resolve demo/default slugs ONLY within companies owned/joined by req.user
      const userFilter = {
        $or: [{ ownerUserId: req.user._id }, { 'members.userId': req.user._id }],
      };
      company =
        (await Company.findOne({ ...userFilter, name: 'Forge AI' })) ||
        (await Company.findOne(userFilter).sort({ createdAt: 1 }));
    } else {
      return res.status(400).json({ error: 'Invalid Company ID format' });
    }

    if (!company) {
      return res.status(404).json({ error: 'Company workspace not found' });
    }

    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const role = getCompanyMemberRole(company, req.user._id);
    if (!role) {
      return res.status(403).json({
        error: 'Access denied: You do not have permission to access this company workspace',
      });
    }

    req.company = company;
    req.companyRole = role;

    // Enforce read-only permissions for 'viewer' role across all mutating endpoints
    if (role === 'viewer' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      return res.status(403).json({
        error: 'Viewers have read-only access to this workspace',
      });
    }

    next();
  } catch (err) {
    return res.status(500).json({
      error: 'Tenant authorization failure',
      details: err.message,
    });
  }
};

const requireCompanyWrite = (req, res, next) => {
  if (req.companyRole === 'viewer') {
    return res.status(403).json({ error: 'Viewers have read-only access to this workspace' });
  }
  return next();
};

const requireCompanyAdmin = (req, res, next) => {
  if (!['owner', 'admin'].includes(req.companyRole)) {
    return res.status(403).json({
      error: 'Admin or Owner role is required for this action',
    });
  }
  return next();
};

module.exports = {
  authenticateJWT,
  requireCompanyMember,
  requireCompanyWrite,
  requireCompanyAdmin,
  getCompanyMemberRole,
};

