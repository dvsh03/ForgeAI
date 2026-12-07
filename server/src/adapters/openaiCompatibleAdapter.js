const { AGENT_TOOLS } = require('./toolsSchema');
const { safeExternalFetch } = require('../utils/ssrfGuard');

class ProviderRateLimitError extends Error {
  constructor(message, status = 429) {
    super(message);
    this.name = 'ProviderRateLimitError';
    this.statusCode = status;
  }
}

function isLocalEndpoint(baseUrl) {
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(host);
  } catch {
    return false;
  }
}

function buildChatCompletionsEndpoint(baseUrl) {
  const cleaned = String(baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  if (cleaned.endsWith('/chat/completions')) {
    return cleaned;
  }
  return `${cleaned}/chat/completions`;
}

/**
 * Universal OpenAI-Compatible Chat Completions Adapter
 * Works with OpenAI, OpenRouter, DeepSeek, Groq, Together, Mistral, GitHub Models, Ollama, etc.
 */
async function callOpenAICompatible({
  apiKey = '',
  baseUrl = 'https://api.openai.com/v1',
  model = 'gpt-4o-mini',
  messages,
  tools = AGENT_TOOLS,
  temperature = 0.2,
}) {
  const endpoint = buildChatCompletionsEndpoint(baseUrl);
  const local = isLocalEndpoint(endpoint);

  if (!apiKey && !local) {
    throw new Error(
      `API Key is missing for OpenAI-compatible provider (${endpoint}). Add it in Settings -> Secrets Vault or environment.`
    );
  }

  const headers = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (endpoint.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = process.env.CLIENT_URL || 'https://forge-ai-five-lac.vercel.app';
    headers['X-Title'] = 'ForgeAI Control Plane';
  }

  const body = {
    model,
    messages,
    temperature,
    max_tokens: 2048,
  };

  if (Array.isArray(tools) && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 45000);

  let response;
  try {
    const allowLocal =
      process.env.ALLOW_LOCAL_TOOLS === 'true' ||
      (process.env.NODE_ENV !== 'production' && local);
    response = await safeExternalFetch(
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      },
      { allowLocalhost: allowLocal }
    );
  } finally {
    clearTimeout(timeoutId);
  }

  if (response.status === 429 || response.status === 503) {
    const errText = await response.text();
    throw new ProviderRateLimitError(`Provider Rate Limit (${response.status}): ${errText}`, response.status);
  }

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`OpenAI-Compatible API Error (${response.status}): ${errText}`);
  }

  const data = await response.json();
  const choice = data.choices && data.choices[0];
  const message = choice?.message || {};

  const parsedToolCalls = [];
  if (message.tool_calls && Array.isArray(message.tool_calls)) {
    for (const tc of message.tool_calls) {
      let args = {};
      try {
        args =
          typeof tc.function?.arguments === 'string'
            ? JSON.parse(tc.function.arguments || '{}')
            : tc.function?.arguments || {};
      } catch {
        console.warn(`[OpenAICompatibleAdapter] Failed to parse tool args for ${tc.function?.name}`);
      }
      if (tc.function?.name) {
        parsedToolCalls.push({
          id: tc.id || `call_${Date.now()}`,
          name: tc.function.name,
          arguments: args,
        });
      }
    }
  }

  const usage = {
    inputTokens: data.usage?.prompt_tokens || 0,
    outputTokens: data.usage?.completion_tokens || 0,
    totalTokens:
      data.usage?.total_tokens ||
      (data.usage?.prompt_tokens || 0) + (data.usage?.completion_tokens || 0),
  };

  return {
    content: message.content || '',
    toolCalls: parsedToolCalls,
    usage,
  };
}

module.exports = {
  callOpenAICompatible,
  buildChatCompletionsEndpoint,
  isLocalEndpoint,
  ProviderRateLimitError,
};
