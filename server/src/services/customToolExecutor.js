const CustomTool = require('../models/CustomTool');
const { AGENT_TOOLS } = require('../adapters/toolsSchema');
const { getDecryptedSecret } = require('./vault');
const { validateExternalUrl, safeExternalFetch, readBoundedText, redactSecretsFromText } = require('../utils/ssrfGuard');

const MAX_RESPONSE_CHARS = 8000;
const EXTERNAL_TOOL_TIMEOUT_MS = 10000;

function toOpenAIToolSchema(tool) {
  const parameters =
    tool.parametersSchema && typeof tool.parametersSchema === 'object'
      ? tool.parametersSchema
      : { type: 'object', properties: {} };

  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters,
    },
  };
}

/**
 * Builds the merged tool definitions (built-in 5 ForgeAI tools + agent's enabled CustomTools)
 * and returns a lookup map by tool function name.
 */
const WEB_BUILTIN_TOOL_NAMES = new Set(['wikipedia_search', 'fetch_public_url']);

async function buildToolsForAgent(agent) {
  const baseTools =
    agent.enableBuiltinWebTools === false
      ? AGENT_TOOLS.filter((t) => !WEB_BUILTIN_TOOL_NAMES.has(t.function.name))
      : AGENT_TOOLS;

  const customToolIds = Array.isArray(agent.customToolIds) ? agent.customToolIds : [];
  if (customToolIds.length === 0) {
    return {
      tools: baseTools,
      customTools: [],
      customToolMap: new Map(),
    };
  }

  const customTools = await CustomTool.find({
    companyId: agent.companyId,
    _id: { $in: customToolIds },
    isEnabled: true,
  }).lean();

  const builtinNames = new Set(AGENT_TOOLS.map((t) => t.function.name));
  const customToolMap = new Map();
  const customSchemas = [];

  for (const ct of customTools) {
    if (builtinNames.has(ct.name)) continue;
    customToolMap.set(ct.name, ct);
    customSchemas.push(toOpenAIToolSchema(ct));
  }

  return {
    tools: [...baseTools, ...customSchemas],
    customTools,
    customToolMap,
  };
}

async function buildAuthHeaders({ companyId, authHeaderName, authPrefix, secretKeyName }) {
  const headers = { 'Content-Type': 'application/json' };
  if (!secretKeyName) return headers;

  const normalizedKey = String(secretKeyName).trim().toUpperCase();
  const secret = await getDecryptedSecret(companyId, normalizedKey);
  if (!secret) {
    throw new Error(`Vault secret "${normalizedKey}" is not configured for this workspace.`);
  }

  const headerName = (authHeaderName || 'Authorization').trim();
  const prefix = typeof authPrefix === 'string' ? authPrefix : 'Bearer ';
  if (/[\r\n]/.test(headerName) || /[\r\n]/.test(prefix) || /[\r\n]/.test(secret)) {
    throw new Error('Invalid control characters in authorization header or secret.');
  }
  headers[headerName] = `${prefix}${secret}`;
  return headers;
}

function truncateResult(payload) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (raw.length <= MAX_RESPONSE_CHARS) return payload;
  return {
    truncated: true,
    preview: `${raw.slice(0, MAX_RESPONSE_CHARS)}...[truncated]`,
  };
}

/**
 * Executes a single CustomTool (`http_json` or `mcp_server` JSON-RPC 2.0 `tools/call`)
 */
async function executeCustomTool({ tool, args = {}, companyId, onLog = () => {} }) {
  const safeUrl = await validateExternalUrl(tool.endpointUrl);
  const headers = await buildAuthHeaders({
    companyId,
    authHeaderName: tool.authHeaderName,
    authPrefix: tool.authPrefix,
    secretKeyName: tool.secretKeyName,
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), EXTERNAL_TOOL_TIMEOUT_MS);

  try {
    let targetUrl = safeUrl;
    let method = tool.httpMethod || 'POST';
    let body;

    if (tool.kind === 'mcp_server') {
      method = 'POST';
      body = JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: {
          name: tool.mcpToolName || tool.name,
          arguments: args && typeof args === 'object' ? args : {},
        },
      });
    } else if (method === 'GET') {
      const parsed = new URL(safeUrl);
      if (args && typeof args === 'object') {
        for (const [k, v] of Object.entries(args)) {
          if (v !== undefined && v !== null) {
            parsed.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
          }
        }
      }
      targetUrl = parsed.toString();
    } else {
      body = JSON.stringify(args && typeof args === 'object' ? args : {});
    }

    onLog('SYSTEM', `Calling external ${tool.kind} tool "${tool.name}" -> ${method} ${targetUrl.split('?')[0]}`);

    const response = await safeExternalFetch(
      targetUrl,
      {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: controller.signal,
      },
      { sensitiveHeaders: [tool.authHeaderName || 'Authorization'] }
    );

    const text = await readBoundedText(response, 256 * 1024);
    let parsedBody = text;
    try {
      parsedBody = text ? JSON.parse(text) : {};
    } catch {
      parsedBody = text;
    }

    if (!response.ok) {
      return {
        success: false,
        status: response.status,
        error: `External tool returned HTTP ${response.status}`,
        data: truncateResult(parsedBody),
      };
    }

    if (tool.kind === 'mcp_server' && parsedBody && parsedBody.error) {
      return {
        success: false,
        error: parsedBody.error.message || 'MCP server returned JSON-RPC error',
        data: truncateResult(parsedBody.error),
      };
    }

    const resultData =
      tool.kind === 'mcp_server' && parsedBody && parsedBody.result !== undefined
        ? parsedBody.result
        : parsedBody;

    onLog('SUCCESS', `External tool "${tool.name}" completed cleanly.`);
    return {
      success: true,
      data: truncateResult(resultData),
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Connects to an external MCP JSON-RPC endpoint and fetches `tools/list`.
 */
async function discoverMcpTools({
  endpointUrl,
  authHeaderName = 'Authorization',
  authPrefix = 'Bearer ',
  secretKeyName = '',
  companyId,
}) {
  const safeUrl = await validateExternalUrl(endpointUrl);
  const headers = await buildAuthHeaders({
    companyId,
    authHeaderName,
    authPrefix,
    secretKeyName,
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), EXTERNAL_TOOL_TIMEOUT_MS);

  try {
    const response = await safeExternalFetch(
      safeUrl,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {},
        }),
        signal: controller.signal,
      },
      { sensitiveHeaders: [authHeaderName || 'Authorization'] }
    );

    if (!response.ok) {
      const errText = redactSecretsFromText(await readBoundedText(response, 16 * 1024).catch(() => '')).slice(0, 240);
      throw new Error(`MCP discovery failed (${response.status}): ${errText}`);
    }

    const data = await response.json();
    if (data.error) {
      throw new Error(data.error.message || 'MCP tools/list error');
    }

    const toolsList = Array.isArray(data.result?.tools) ? data.result.tools : [];
    return toolsList.map((t) => ({
      name: String(t.name || '').replace(/[^a-zA-Z0-9_]/g, '_'),
      mcpToolName: String(t.name || ''),
      description: String(t.description || `External MCP tool ${t.name}`),
      parametersSchema:
        t.inputSchema && typeof t.inputSchema === 'object'
          ? t.inputSchema
          : { type: 'object', properties: {} },
    }));
  } finally {
    clearTimeout(timeoutId);
  }
}

module.exports = {
  buildToolsForAgent,
  executeCustomTool,
  discoverMcpTools,
  toOpenAIToolSchema,
};
