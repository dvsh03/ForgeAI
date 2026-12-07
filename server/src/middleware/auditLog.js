const ActivityLog = require('../models/ActivityLog');
const { scrubSensitiveData } = require('../services/vault');

const RESOURCE_ENTITY_MAP = {
  companies: 'Company',
  agents: 'Agent',
  goals: 'Goal',
  projects: 'Project',
  issues: 'Issue',
  comments: 'IssueComment',
  routines: 'Routine',
  skills: 'Skill',
  approvals: 'Approval',
  secrets: 'CompanySecret',
  'budget-incidents': 'BudgetIncident',
  'api-keys': 'AgentApiKey',
};

function deriveResourceFromUrl(originalUrl = '', baseUrl = '') {
  const pathOnly = String(originalUrl || '').split('?')[0];
  const segments = pathOnly.split('/').filter(Boolean);
  const meaningful = segments.filter(
    (seg, idx) =>
      seg !== 'api' &&
      seg !== 'companies' &&
      !/^[a-f0-9]{24}$/i.test(seg) &&
      !(idx > 0 && segments[idx - 1] === 'companies' && seg === 'default')
  );
  const resource =
    meaningful.find((seg) => RESOURCE_ENTITY_MAP[seg]) ||
    meaningful[meaningful.length - 1] ||
    (baseUrl.replace(/^\/api\/?/, '').split('/')[0] || 'resource');

  const entityType =
    RESOURCE_ENTITY_MAP[resource] ||
    resource.charAt(0).toUpperCase() + resource.slice(1);

  return { resource, entityType };
}

/**
 * Middleware that automatically records successful mutating operations into ActivityLog.
 */
const auditLogMiddleware = (req, res, next) => {
  const mutatingMethods = ['POST', 'PATCH', 'PUT', 'DELETE'];
  if (!mutatingMethods.includes(req.method)) {
    return next();
  }

  // Hook into response completion
  res.on('finish', async () => {
    // Only log successful operations (2xx / 3xx)
    if (res.statusCode >= 400) return;

    try {
      const companyId =
        req.company?._id ||
        req.companyId ||
        req.params.cid ||
        req.params.companyId ||
        req.headers['x-company-id'] ||
        req.body?.companyId;

      if (!companyId) return;

      const actorType = req.user ? 'user' : 'system';
      const actorId = req.user ? req.user._id : null;
      const actorName = req.user ? req.user.name : 'System';

      const { resource, entityType } = deriveResourceFromUrl(req.originalUrl, req.baseUrl);
      const action = `${req.method.toLowerCase()}_${resource}`;

      const isSecretsRoute = /\/secrets(\/|$)/i.test(String(req.originalUrl || ''));
      const sanitizedBody = isSecretsRoute
        ? {
            ...(req.body?.key ? { key: String(req.body.key).trim().toUpperCase() } : {}),
            ...(req.body?.value !== undefined ? { value: '[REDACTED]' } : {}),
          }
        : scrubSensitiveData(req.body);

      const rawEntityId =
        req.params.id ||
        req.params.agentId ||
        req.params.projectId ||
        req.params.routineId ||
        req.params.skillId ||
        (req.company?._id ? req.company._id.toString() : null) ||
        (/^[a-f0-9]{24}$/i.test(String(req.params.cid || '')) ? req.params.cid : null);

      await ActivityLog.create({
        companyId,
        actorType,
        actorId,
        actorName,
        action,
        entityType,
        entityId: /^[a-f0-9]{24}$/i.test(String(rawEntityId || '')) ? rawEntityId : null,
        details: {
          path: req.originalUrl,
          method: req.method,
          statusCode: res.statusCode,
          bodySummary: sanitizedBody,
        },
        ip: req.ip || req.headers['x-forwarded-for'] || '',
      });
    } catch (err) {
      // Never crash the request if audit logging fails
      console.error('[AuditLog] Failed to record activity:', err.message);
    }
  });

  next();
};

/**
 * Manual programmatic helper to record explicit domain events in ActivityLog.
 */
const recordActivity = async ({
  companyId,
  actorType = 'user',
  actorId = null,
  actorName = 'System',
  action,
  entityType,
  entityId = null,
  details = {},
  ip = '',
}) => {
  try {
    const cleanDetails = scrubSensitiveData(details);
    return await ActivityLog.create({
      companyId,
      actorType,
      actorId,
      actorName,
      action,
      entityType,
      entityId,
      details: cleanDetails,
      ip,
    });
  } catch (err) {
    console.error('[AuditLog] Programmatic log error:', err.message);
    return null;
  }
};

module.exports = {
  auditLogMiddleware,
  recordActivity,
};

