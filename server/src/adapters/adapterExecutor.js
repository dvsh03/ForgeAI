const { callGroq, GroqRateLimitError } = require('./groqAdapter');
const { callGemini } = require('./geminiAdapter');
const { callOpenAICompatible, isLocalEndpoint } = require('./openaiCompatibleAdapter');
const { callAnthropic } = require('./anthropicAdapter');
const { callWebhook } = require('./webhookAdapter');
const { AGENT_TOOLS } = require('./toolsSchema');
const {
  getDecryptedSecret,
  getDecryptedSecretsByPrefix,
} = require('../services/vault');
const { validateExternalUrl } = require('../utils/ssrfGuard');

const ALLOWED_ENV_LLM_KEYS = new Set([
  'OPENROUTER_API_KEY',
  'OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'MISTRAL_API_KEY',
  'TOGETHER_API_KEY',
  'GROQ_API_KEY',
  'GEMINI_API_KEY',
  'XAI_API_KEY',
  'GITHUB_TOKEN',
  'ANTHROPIC_API_KEY',
]);

const KNOWN_LLM_HOSTS = new Set([
  'api.openai.com',
  'openrouter.ai',
  'api.deepseek.com',
  'api.mistral.ai',
  'api.together.xyz',
  'api.groq.com',
  'api.x.ai',
  'models.inference.ai.azure.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
]);

function isKnownLlmHost(baseUrl = '') {
  if (!baseUrl) return true;
  try {
    const { hostname } = new URL(baseUrl);
    return KNOWN_LLM_HOSTS.has(hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Resolves a prioritized list of { key, value } entries for an adapter.
 * Prefers all matching keys in the company's encrypted Vault (e.g. GEMINI_API_KEY, GEMINI_API_KEY_2...),
 * and ONLY allows server env fallback for explicitly allowlisted LLM keys on known official hosts.
 */
async function resolveAdapterKeyPool({ companyId, keyName, baseUrl = '' }) {
  const normalizedKey = String(keyName || '').trim().toUpperCase();
  if (!normalizedKey) return [];

  const vaultEntries = await getDecryptedSecretsByPrefix(companyId, normalizedKey);
  if (vaultEntries.length > 0) {
    return vaultEntries;
  }

  const rootBase = normalizedKey.replace(/_\d+$/, '');
  if (ALLOWED_ENV_LLM_KEYS.has(rootBase) && isKnownLlmHost(baseUrl)) {
    const envVal = process.env[rootBase] || '';
    if (envVal) {
      return [{ key: rootBase, value: envVal }];
    }
  }

  return [];
}

function isKeyFailoverError(err) {
  if (!err) return false;
  const code = Number(err.statusCode);
  if ([401, 403, 429, 503].includes(code)) return true;
  return /\((401|403|429|503)\)/.test(String(err.message || ''));
}

async function callWithKeyPool({ keys, invokeFn, onLog, allowEmptyKey = false }) {
  const candidates = keys.length > 0 ? keys : allowEmptyKey ? [{ key: 'LOCAL', value: '' }] : [];
  if (candidates.length === 0) {
    return invokeFn('');
  }

  let lastErr;
  for (let i = 0; i < candidates.length; i += 1) {
    const entry = candidates[i];
    try {
      return await invokeFn(entry.value, entry.key);
    } catch (err) {
      lastErr = err;
      const hasMore = i < candidates.length - 1;
      if (hasMore && isKeyFailoverError(err)) {
        const nextEntry = candidates[i + 1];
        onLog(
          'WARN',
          `API key [${entry.key}] hit limit/auth error. Auto-switching to [${nextEntry.key}]...`
        );
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

/**
 * Infers which Vault/Env secret key name to use for an OpenAI-compatible provider URL.
 */
function inferSecretKeyName(baseUrl = '') {
  let host = '';
  try {
    host = new URL(String(baseUrl || '').trim()).hostname.toLowerCase();
  } catch {
    host = String(baseUrl || '').toLowerCase();
  }
  if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) return 'OPENROUTER_API_KEY';
  if (host === 'api.deepseek.com' || host.endsWith('.deepseek.com')) return 'DEEPSEEK_API_KEY';
  if (host === 'api.mistral.ai' || host.endsWith('.mistral.ai')) return 'MISTRAL_API_KEY';
  if (host === 'api.together.xyz' || host.endsWith('.together.xyz')) return 'TOGETHER_API_KEY';
  if (host === 'api.groq.com' || host.endsWith('.groq.com')) return 'GROQ_API_KEY';
  if (host === 'api.x.ai' || host.endsWith('.x.ai')) return 'XAI_API_KEY';
  if (host === 'models.inference.ai.azure.com' || host === 'models.github.ai') return 'GITHUB_TOKEN';
  return 'OPENAI_API_KEY';
}

/**
 * Calculates microcents cost based on tokens and provider rates.
 * 1 USD cent = 10,000 microcents
 */
function calculateCostMicrocents(provider, model = '', inputTokens = 0, outputTokens = 0, baseUrl = '') {
  const lowerModel = String(model).toLowerCase();

  // Local models (Ollama/LM Studio) or OpenRouter :free models incur zero API cost
  if (lowerModel.includes(':free') || (baseUrl && isLocalEndpoint(baseUrl))) {
    return 0;
  }

  let inputRatePerM = 5900; // cents per 1M tokens ($0.59 default)
  let outputRatePerM = 7900;

  if (provider === 'gemini_llm' || lowerModel.includes('gemini')) {
    inputRatePerM = 750; // $0.075
    outputRatePerM = 3000; // $0.30
  } else if (provider === 'anthropic_llm' || lowerModel.includes('claude')) {
    inputRatePerM = 30000; // $3.00 / 1M
    outputRatePerM = 150000; // $15.00 / 1M
  } else if (lowerModel.includes('gpt-4o-mini') || lowerModel.includes('deepseek')) {
    inputRatePerM = 1500; // $0.15 / 1M
    outputRatePerM = 6000; // $0.60 / 1M
  } else if (lowerModel.includes('gpt-4')) {
    inputRatePerM = 25000; // $2.50 / 1M
    outputRatePerM = 100000; // $10.00 / 1M
  }

  const inputCost = Math.round((inputTokens * inputRatePerM) / 100);
  const outputCost = Math.round((outputTokens * outputRatePerM) / 100);

  return inputCost + outputCost;
}

/**
 * Universal Adapter Executor supporting Groq, Gemini, OpenAI-Compatible (OpenRouter/OpenAI/DeepSeek/Ollama),
 * Anthropic Claude, and External HTTP Webhooks.
 */
async function executeAdapter({ agent, messages, tools = AGENT_TOOLS, onLog = () => {} }) {
  const adapterType = agent.adapter || agent.adapterType || 'groq_llm';
  const model = agent.model || agent.adapterConfig?.model;
  const baseUrl = agent.baseUrl || agent.adapterConfig?.baseUrl || '';
  const configuredSecretKey = agent.secretKeyName || agent.adapterConfig?.secretKeyName || '';
  const webhookUrl = agent.webhookUrl || agent.adapterConfig?.webhookUrl;
  const companyId = agent.companyId;

  // 1. Webhook Adapter Execution
  if (adapterType === 'http_webhook') {
    const safeWebhookUrl = await validateExternalUrl(webhookUrl);
    onLog('SYSTEM', `Dispatching context to external webhook: ${safeWebhookUrl}`);
    const secret = await getDecryptedSecret(companyId, configuredSecretKey || 'WEBHOOK_SECRET');
    const result = await callWebhook({
      webhookUrl: safeWebhookUrl,
      secretKey: secret,
      payload: {
        agentId: agent._id,
        companyId: companyId ? companyId.toString() : undefined,
        callbackPaths: { mcp: '/api/mcp' },
        messages,
      },
    });
    return {
      ...result,
      providerUsed: 'http_webhook',
      costMicrocents: 0,
    };
  }

  // 2. Universal OpenAI-Compatible Adapter (OpenRouter, OpenAI, DeepSeek, Ollama, Custom)
  if (adapterType === 'openai_compatible') {
    const rawBaseUrl = baseUrl || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
    const allowLocal =
      process.env.ALLOW_LOCAL_TOOLS === 'true' ||
      (process.env.NODE_ENV !== 'production' && isLocalEndpoint(rawBaseUrl));
    const resolvedBaseUrl = await validateExternalUrl(rawBaseUrl, {
      allowLocalhost: allowLocal,
    });
    const resolvedModel = model || 'gpt-4o-mini';
    const keyName = configuredSecretKey || inferSecretKeyName(resolvedBaseUrl);
    const keyPool = await resolveAdapterKeyPool({
      companyId,
      keyName,
      baseUrl: resolvedBaseUrl,
    });

    onLog('SYSTEM', `Invoking OpenAI-compatible model (${resolvedModel}) via ${resolvedBaseUrl}...`);
    const result = await callWithKeyPool({
      keys: keyPool,
      allowEmptyKey: isLocalEndpoint(resolvedBaseUrl),
      onLog,
      invokeFn: (apiKey) =>
        callOpenAICompatible({
          apiKey,
          baseUrl: resolvedBaseUrl,
          model: resolvedModel,
          messages,
          tools,
        }),
    });

    const costMicrocents = calculateCostMicrocents(
      'openai_compatible',
      resolvedModel,
      result.usage.inputTokens,
      result.usage.outputTokens,
      resolvedBaseUrl
    );

    return {
      ...result,
      providerUsed: 'openai_compatible',
      modelUsed: resolvedModel,
      costMicrocents,
    };
  }

  // 3. Direct Anthropic Claude Adapter
  if (adapterType === 'anthropic_llm') {
    const resolvedModel = model || 'claude-3-5-sonnet-latest';
    const keyName = configuredSecretKey || 'ANTHROPIC_API_KEY';
    const keyPool = await resolveAdapterKeyPool({
      companyId,
      keyName,
      baseUrl: 'https://api.anthropic.com',
    });

    onLog('SYSTEM', `Invoking Anthropic Claude (${resolvedModel})...`);
    const result = await callWithKeyPool({
      keys: keyPool,
      onLog,
      invokeFn: (apiKey) =>
        callAnthropic({
          apiKey,
          model: resolvedModel,
          messages,
          tools,
        }),
    });

    const costMicrocents = calculateCostMicrocents(
      'anthropic_llm',
      resolvedModel,
      result.usage.inputTokens,
      result.usage.outputTokens
    );

    return {
      ...result,
      providerUsed: 'anthropic_llm',
      modelUsed: resolvedModel,
      costMicrocents,
    };
  }

  // Check available key pools for Groq / Gemini
  const groqKeyPool = await resolveAdapterKeyPool({
    companyId,
    keyName: configuredSecretKey && adapterType === 'groq_llm' ? configuredSecretKey : 'GROQ_API_KEY',
    baseUrl: 'https://api.groq.com',
  });
  const geminiKeyPool = await resolveAdapterKeyPool({
    companyId,
    keyName: configuredSecretKey && adapterType === 'gemini_llm' ? configuredSecretKey : 'GEMINI_API_KEY',
    baseUrl: 'https://generativelanguage.googleapis.com',
  });

  // Auto-route to Gemini if Groq key is absent but Gemini key is available
  const defaultGeminiModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  if (adapterType === 'groq_llm' && groqKeyPool.length === 0 && geminiKeyPool.length > 0) {
    const selectedGeminiModel = model && model.includes('gemini') ? model : defaultGeminiModel;
    onLog('SYSTEM', `No GROQ_API_KEY found in vault/env. Auto-routing to Google Gemini (${selectedGeminiModel})...`);
    const result = await callWithKeyPool({
      keys: geminiKeyPool,
      onLog,
      invokeFn: (apiKey) =>
        callGemini({
          apiKey,
          model: selectedGeminiModel,
          messages,
          tools,
        }),
    });

    const costMicrocents = calculateCostMicrocents(
      'gemini_llm',
      selectedGeminiModel,
      result.usage.inputTokens,
      result.usage.outputTokens
    );

    return {
      ...result,
      providerUsed: 'gemini_llm',
      modelUsed: selectedGeminiModel,
      costMicrocents,
    };
  }

  // 4. Groq LLM Adapter Execution with Multi-Key Pool & Auto 429 Failover to Gemini
  if (adapterType === 'groq_llm') {
    const selectedGroqModel = model || 'llama-3.3-70b-versatile';
    try {
      onLog('SYSTEM', `Invoking Groq LLM (${selectedGroqModel})...`);
      const result = await callWithKeyPool({
        keys: groqKeyPool,
        onLog,
        invokeFn: (apiKey) =>
          callGroq({
            apiKey,
            model: selectedGroqModel,
            messages,
            tools,
          }),
      });

      const costMicrocents = calculateCostMicrocents(
        'groq_llm',
        selectedGroqModel,
        result.usage.inputTokens,
        result.usage.outputTokens
      );

      return {
        ...result,
        providerUsed: 'groq_llm',
        modelUsed: selectedGroqModel,
        costMicrocents,
      };
    } catch (err) {
      if (err instanceof GroqRateLimitError || err.statusCode === 429) {
        onLog('WARN', `Groq 429 Rate Limit encountered. Waiting 2s before failover to Gemini...`);
        await new Promise((resolve) => setTimeout(resolve, 2000));

        if (geminiKeyPool.length > 0) {
          onLog('SYSTEM', `Failing over execution to Google Gemini (${defaultGeminiModel})...`);
          const geminiResult = await callWithKeyPool({
            keys: geminiKeyPool,
            onLog,
            invokeFn: (apiKey) =>
              callGemini({
                apiKey,
                model: defaultGeminiModel,
                messages,
                tools,
              }),
          });

          const costMicrocents = calculateCostMicrocents(
            'gemini_llm',
            defaultGeminiModel,
            geminiResult.usage.inputTokens,
            geminiResult.usage.outputTokens
          );

          return {
            ...geminiResult,
            providerUsed: 'gemini_llm',
            modelUsed: defaultGeminiModel,
            costMicrocents,
          };
        } else {
          onLog('ERROR', `Groq rate-limited and no GEMINI_API_KEY found in vault for failover.`);
          throw err;
        }
      }
      throw err;
    }
  }

  // 5. Gemini LLM Direct Adapter (supports GEMINI_API_KEY pool auto-rotation)
  if (adapterType === 'gemini_llm') {
    const selectedGeminiModel = model || defaultGeminiModel;
    onLog('SYSTEM', `Invoking Gemini LLM (${selectedGeminiModel})...`);
    const result = await callWithKeyPool({
      keys: geminiKeyPool,
      onLog,
      invokeFn: (apiKey) =>
        callGemini({
          apiKey,
          model: selectedGeminiModel,
          messages,
          tools,
        }),
    });

    const costMicrocents = calculateCostMicrocents(
      'gemini_llm',
      selectedGeminiModel,
      result.usage.inputTokens,
      result.usage.outputTokens
    );

    return {
      ...result,
      providerUsed: 'gemini_llm',
      modelUsed: selectedGeminiModel,
      costMicrocents,
    };
  }

  throw new Error(`Unsupported adapter type: ${adapterType}`);
}

module.exports = {
  calculateCostMicrocents,
  inferSecretKeyName,
  executeAdapter,
};
