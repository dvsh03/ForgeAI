const express = require('express');
const mongoose = require('mongoose');
const CustomTool = require('../models/CustomTool');
const Agent = require('../models/Agent');
const { AGENT_TOOLS } = require('../adapters/toolsSchema');
const { authenticateJWT, requireCompanyMember } = require('../middleware/auth');
const { recordActivity } = require('../middleware/auditLog');
const { validateExternalUrl, redactSecretsFromText } = require('../utils/ssrfGuard');
const { discoverMcpTools, executeCustomTool } = require('../services/customToolExecutor');

const router = express.Router();
const BUILTIN_TOOL_NAMES = new Set(AGENT_TOOLS.map((t) => t.function.name));

router.use(authenticateJWT);

const loadToolAndRequireMember = async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.toolId)) {
      return res.status(400).json({ error: 'Invalid tool ID format' });
    }
    const tool = await CustomTool.findById(req.params.toolId);
    if (!tool) return res.status(404).json({ error: 'Custom tool not found' });

    req.customTool = tool;
    req.companyId = tool.companyId;
    req.params.cid = tool.companyId.toString();
    return requireCompanyMember(req, res, next);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};

// GET /api/companies/:cid/tools
router.get('/companies/:cid/tools', requireCompanyMember, async (req, res) => {
  try {
    const tools = await CustomTool.find({ companyId: req.company._id }).sort({ createdAt: -1 }).lean();
    return res.status(200).json({ tools });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load custom tools', details: err.message });
  }
});

// POST /api/companies/:cid/tools
router.post('/companies/:cid/tools', requireCompanyMember, async (req, res) => {
  try {
    const {
      name,
      displayName = '',
      description,
      kind = 'http_json',
      endpointUrl,
      httpMethod = 'POST',
      mcpToolName = '',
      parametersSchema,
      authHeaderName = 'Authorization',
      authPrefix = 'Bearer ',
      secretKeyName = '',
      isEnabled = true,
    } = req.body || {};

    if (!name || typeof name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{1,63}$/.test(name.trim())) {
      return res.status(400).json({
        error: 'Tool name must start with a letter and use 2-64 alphanumeric or underscore characters',
      });
    }
    const trimmedName = name.trim();
    if (BUILTIN_TOOL_NAMES.has(trimmedName)) {
      return res.status(400).json({ error: `Tool name "${trimmedName}" is reserved for built-in agent tools` });
    }
    if (!description || typeof description !== 'string' || !description.trim()) {
      return res.status(400).json({ error: 'Tool description is required' });
    }
    if (!['http_json', 'mcp_server'].includes(kind)) {
      return res.status(400).json({ error: 'Tool kind must be http_json or mcp_server' });
    }

    let safeUrl;
    try {
      safeUrl = await validateExternalUrl(endpointUrl);
    } catch (urlErr) {
      return res.status(400).json({ error: urlErr.message });
    }

    const tool = await CustomTool.create({
      companyId: req.company._id,
      name: trimmedName,
      displayName: typeof displayName === 'string' ? displayName.trim() : '',
      description: description.trim(),
      kind,
      endpointUrl: safeUrl,
      httpMethod: ['GET', 'POST', 'PUT', 'PATCH'].includes(httpMethod) ? httpMethod : 'POST',
      mcpToolName: typeof mcpToolName === 'string' ? mcpToolName.trim() : '',
      parametersSchema:
        parametersSchema && typeof parametersSchema === 'object' && !Array.isArray(parametersSchema)
          ? parametersSchema
          : { type: 'object', properties: {} },
      authHeaderName: typeof authHeaderName === 'string' ? authHeaderName.trim() : 'Authorization',
      authPrefix: typeof authPrefix === 'string' ? authPrefix : 'Bearer ',
      secretKeyName: typeof secretKeyName === 'string' ? secretKeyName.trim().toUpperCase() : '',
      isEnabled: Boolean(isEnabled),
      createdByUserId: req.user._id,
    });

    await recordActivity({
      companyId: req.company._id,
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'create_custom_tool',
      entityType: 'CustomTool',
      entityId: tool._id,
      details: { name: tool.name, kind: tool.kind },
      ip: req.ip || '',
    });

    return res.status(201).json({ tool });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: 'A custom tool with this function name already exists in this workspace' });
    }
    return res.status(500).json({ error: 'Failed to create custom tool', details: err.message });
  }
});

// POST /api/companies/:cid/tools/discover-mcp
router.post('/companies/:cid/tools/discover-mcp', requireCompanyMember, async (req, res) => {
  try {
    const { endpointUrl, authHeaderName = 'Authorization', authPrefix = 'Bearer ', secretKeyName = '' } = req.body || {};
    const tools = await discoverMcpTools({
      endpointUrl,
      authHeaderName,
      authPrefix,
      secretKeyName: typeof secretKeyName === 'string' ? secretKeyName.trim().toUpperCase() : '',
      companyId: req.company._id,
    });
    return res.status(200).json({ tools });
  } catch (err) {
    const safeMsg = redactSecretsFromText(err?.message || 'MCP discovery failed');
    const status = /blocked|invalid|only http|required/i.test(safeMsg) ? 400 : 502;
    return res.status(status).json({ error: safeMsg });
  }
});

// PATCH /api/tools/:toolId
router.patch('/tools/:toolId', loadToolAndRequireMember, async (req, res) => {
  try {
    const tool = req.customTool;
    const {
      displayName,
      description,
      endpointUrl,
      httpMethod,
      mcpToolName,
      parametersSchema,
      authHeaderName,
      authPrefix,
      secretKeyName,
      isEnabled,
    } = req.body || {};

    if (displayName !== undefined) tool.displayName = String(displayName || '').trim();
    if (description !== undefined) {
      if (!String(description).trim()) return res.status(400).json({ error: 'Description cannot be empty' });
      tool.description = String(description).trim();
    }
    if (endpointUrl !== undefined) {
      try {
        tool.endpointUrl = await validateExternalUrl(endpointUrl);
      } catch (urlErr) {
        return res.status(400).json({ error: urlErr.message });
      }
    }
    if (httpMethod !== undefined && ['GET', 'POST', 'PUT', 'PATCH'].includes(httpMethod)) {
      tool.httpMethod = httpMethod;
    }
    if (mcpToolName !== undefined) tool.mcpToolName = String(mcpToolName || '').trim();
    if (parametersSchema !== undefined && parametersSchema && typeof parametersSchema === 'object' && !Array.isArray(parametersSchema)) {
      tool.parametersSchema = parametersSchema;
    }
    if (authHeaderName !== undefined) tool.authHeaderName = String(authHeaderName || '').trim();
    if (authPrefix !== undefined) tool.authPrefix = String(authPrefix || '');
    if (secretKeyName !== undefined) tool.secretKeyName = String(secretKeyName || '').trim().toUpperCase();
    if (isEnabled !== undefined) tool.isEnabled = Boolean(isEnabled);

    await tool.save();
    return res.status(200).json({ tool });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update custom tool', details: err.message });
  }
});

// DELETE /api/tools/:toolId
router.delete('/tools/:toolId', loadToolAndRequireMember, async (req, res) => {
  try {
    const tool = req.customTool;
    await Agent.updateMany(
      { companyId: tool.companyId, customToolIds: tool._id },
      { $pull: { customToolIds: tool._id } }
    );
    await CustomTool.findByIdAndDelete(tool._id);

    await recordActivity({
      companyId: tool.companyId,
      actorId: req.user._id,
      actorName: req.user.name,
      action: 'delete_custom_tool',
      entityType: 'CustomTool',
      entityId: tool._id,
      details: { name: tool.name },
      ip: req.ip || '',
    });

    return res.status(200).json({ message: 'Custom tool deleted' });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete custom tool', details: err.message });
  }
});

// POST /api/tools/:toolId/test
router.post('/tools/:toolId/test', loadToolAndRequireMember, async (req, res) => {
  try {
    const logs = [];
    const result = await executeCustomTool({
      tool: req.customTool,
      args: req.body?.args || {},
      companyId: req.company._id,
      onLog: (level, message) => logs.push({ level, message }),
    });
    return res.status(200).json({ result, logs });
  } catch (err) {
    const safeMsg = redactSecretsFromText(err?.message || 'Custom tool test failed');
    const status = /blocked|invalid|vault secret/i.test(safeMsg) ? 400 : 502;
    return res.status(status).json({ error: safeMsg });
  }
});

module.exports = router;
