const vaultService = require('./vault');
const { validateExternalUrl, safeExternalFetch } = require('../utils/ssrfGuard');

const KNOWN_DISCOVERY_HOSTS = new Set([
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

function isKnownDiscoveryHost(urlStr = '') {
  if (!urlStr) return true;
  try {
    return KNOWN_DISCOVERY_HOSTS.has(new URL(urlStr).hostname.toLowerCase());
  } catch {
    return false;
  }
}

const VERIFY_TIMEOUT_MS = 8000;

const CURATED_MODELS = {
  groq_llm: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768', 'gemma2-9b-it'],
  gemini_llm: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-3.5-flash-lite', 'gemini-2.0-flash'],
  anthropic_llm: ['claude-3-7-sonnet-latest', 'claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest'],
  openrouter: [
    'meta-llama/llama-3.3-70b-instruct:free',
    'google/gemini-2.0-flash-exp:free',
    'qwen/qwen-2.5-72b-instruct:free',
    'openai/gpt-4o-mini',
  ],
  openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'o3-mini'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  ollama: ['llama3.2', 'qwen2.5-coder:7b', 'mistral', 'deepseek-r1:8b'],
};

const PROVIDER_CONFIGS = {
  GROQ_API_KEY: {
    provider: 'Groq',
    url: 'https://api.groq.com/openai/v1/models',
    buildHeaders: (key) => ({ Authorization: `Bearer ${key}` }),
  },
  GEMINI_API_KEY: {
    provider: 'Google Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/models',
    buildHeaders: (key) => ({ 'x-goog-api-key': key }),
  },
  OPENROUTER_API_KEY: {
    provider: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1/auth/key',
    buildHeaders: (key) => ({ Authorization: `Bearer ${key}` }),
  },
  OPENAI_API_KEY: {
    provider: 'OpenAI',
    url: 'https://api.openai.com/v1/models',
    buildHeaders: (key) => ({ Authorization: `Bearer ${key}` }),
  },
  ANTHROPIC_API_KEY: {
    provider: 'Anthropic Claude',
    url: 'https://api.anthropic.com/v1/models',
    buildHeaders: (key) => ({
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    }),
  },
  DEEPSEEK_API_KEY: {
    provider: 'DeepSeek',
    url: 'https://api.deepseek.com/models',
    buildHeaders: (key) => ({ Authorization: `Bearer ${key}` }),
  },
  MISTRAL_API_KEY: {
    provider: 'Mistral AI',
    url: 'https://api.mistral.ai/v1/models',
    buildHeaders: (key) => ({ Authorization: `Bearer ${key}` }),
  },
  TOGETHER_API_KEY: {
    provider: 'Together AI',
    url: 'https://api.together.xyz/v1/models',
    buildHeaders: (key) => ({ Authorization: `Bearer ${key}` }),
  },
  XAI_API_KEY: {
    provider: 'xAI (Grok)',
    url: 'https://api.x.ai/v1/models',
    buildHeaders: (key) => ({ Authorization: `Bearer ${key}` }),
  },
};

function sanitizeErrorSnippet(rawText, secretValue) {
  let clean = String(rawText || '');
  if (secretValue) {
    clean = clean.split(secretValue).join('[REDACTED]');
  }
  return clean.replace(/(gsk_|AIzaSy|sk-|bearer\s+)[A-Za-z0-9._-]+/gi, '[REDACTED]').slice(0, 180);
}

function resolveProviderConfig(normalizedKey) {
  if (PROVIDER_CONFIGS[normalizedKey]) {
    return PROVIDER_CONFIGS[normalizedKey];
  }
  const prefixMap = [
    ['GROQ_', 'GROQ_API_KEY'],
    ['GEMINI_', 'GEMINI_API_KEY'],
    ['OPENROUTER_', 'OPENROUTER_API_KEY'],
    ['OPENAI_', 'OPENAI_API_KEY'],
    ['ANTHROPIC_', 'ANTHROPIC_API_KEY'],
    ['CLAUDE_', 'ANTHROPIC_API_KEY'],
    ['DEEPSEEK_', 'DEEPSEEK_API_KEY'],
    ['MISTRAL_', 'MISTRAL_API_KEY'],
    ['TOGETHER_', 'TOGETHER_API_KEY'],
    ['XAI_', 'XAI_API_KEY'],
  ];
  for (const [prefix, canonicalKey] of prefixMap) {
    if (normalizedKey.startsWith(prefix)) {
      return PROVIDER_CONFIGS[canonicalKey];
    }
  }
  return null;
}

/**
 * Verifies an API key against its provider's lightweight /models or auth endpoint
 * with zero token cost. Never returns or logs the raw plaintext secret.
 */
async function verifyProviderSecret(keyName, plainValue) {
  const normalizedKey = String(keyName || '').trim().toUpperCase();
  const config = resolveProviderConfig(normalizedKey);

  if (!config) {
    return {
      supported: false,
      valid: null,
      provider: normalizedKey,
      status: null,
      message:
        'Saved in Vault. Live verification is supported for standard LLM keys (GROQ_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, DEEPSEEK_API_KEY, MISTRAL_API_KEY, TOGETHER_API_KEY, XAI_API_KEY).',
    };
  }

  const trimmedValue = String(plainValue || '').trim();
  if (!trimmedValue) {
    return {
      supported: true,
      valid: false,
      provider: config.provider,
      status: 400,
      message: `${config.provider} API key cannot be empty.`,
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), VERIFY_TIMEOUT_MS);

  try {
    const res = await safeExternalFetch(config.url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...config.buildHeaders(trimmedValue),
      },
      signal: controller.signal,
    });

    if (res.ok) {
      return {
        supported: true,
        valid: true,
        provider: config.provider,
        status: res.status,
        message: `${config.provider} API key is valid and active.`,
      };
    }

    const errBody = await res.text().catch(() => '');
    const snippet = sanitizeErrorSnippet(errBody, trimmedValue);
    return {
      supported: true,
      valid: false,
      provider: config.provider,
      status: res.status,
      message:
        res.status === 401 || res.status === 403
          ? `${config.provider} rejected this API key (HTTP ${res.status}).`
          : `${config.provider} verification failed (HTTP ${res.status})${snippet ? `: ${snippet}` : ''}.`,
    };
  } catch (err) {
    return {
      supported: true,
      valid: false,
      provider: config.provider,
      status: 502,
      message:
        err?.name === 'AbortError'
          ? `${config.provider} verification timed out after 8s.`
          : `Unable to reach ${config.provider} (${err?.message || 'network error'}).`,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

function getCuratedFallback(adapterType, baseUrl = '') {
  if (adapterType === 'gemini_llm') return { provider: 'Google Gemini', models: CURATED_MODELS.gemini_llm };
  if (adapterType === 'anthropic_llm') return { provider: 'Anthropic Claude', models: CURATED_MODELS.anthropic_llm };
  if (adapterType === 'openai_compatible') {
    const lower = String(baseUrl || '').toLowerCase();
    if (lower.includes('openrouter.ai')) return { provider: 'OpenRouter', models: CURATED_MODELS.openrouter };
    if (lower.includes('deepseek.com')) return { provider: 'DeepSeek', models: CURATED_MODELS.deepseek };
    if (lower.includes('localhost') || lower.includes('127.0.0.1')) return { provider: 'Ollama Local', models: CURATED_MODELS.ollama };
    return { provider: 'OpenAI-Compatible', models: CURATED_MODELS.openai };
  }
  return { provider: 'Groq', models: CURATED_MODELS.groq_llm };
}

function inferCanonicalKey(adapterType, baseUrl = '', secretKeyName = '') {
  if (secretKeyName && String(secretKeyName).trim()) return String(secretKeyName).trim().toUpperCase();
  if (adapterType === 'gemini_llm') return 'GEMINI_API_KEY';
  if (adapterType === 'anthropic_llm') return 'ANTHROPIC_API_KEY';
  if (adapterType === 'openai_compatible') {
    const lower = String(baseUrl || '').toLowerCase();
    if (lower.includes('openrouter.ai')) return 'OPENROUTER_API_KEY';
    if (lower.includes('deepseek.com')) return 'DEEPSEEK_API_KEY';
    if (lower.includes('mistral.ai')) return 'MISTRAL_API_KEY';
    if (lower.includes('together.xyz')) return 'TOGETHER_API_KEY';
    if (lower.includes('groq.com')) return 'GROQ_API_KEY';
    if (lower.includes('api.x.ai')) return 'XAI_API_KEY';
    return 'OPENAI_API_KEY';
  }
  return 'GROQ_API_KEY';
}

/**
 * Queries the provider's live /models endpoint using the workspace's encrypted Vault key
 * (zero token cost) and falls back cleanly to curated recommended defaults if unavailable.
 */
async function listAvailableModels({ companyId, adapterType = 'groq_llm', baseUrl = '', secretKeyName = '' }) {
  const fallback = getCuratedFallback(adapterType, baseUrl);
  if (adapterType === 'http_webhook') {
    return {
      source: 'curated',
      provider: 'HTTP Webhook',
      models: ['webhook-custom'],
      recommendedModel: 'webhook-custom',
    };
  }

  const canonicalKey = inferCanonicalKey(adapterType, baseUrl, secretKeyName);
  const allowKeyLookup =
    adapterType !== 'openai_compatible' ||
    Boolean(String(secretKeyName || '').trim()) ||
    isKnownDiscoveryHost(baseUrl);
  const pool = allowKeyLookup ? await vaultService.getDecryptedSecretsByPrefix(companyId, canonicalKey) : [];
  const apiKey = pool.length > 0 ? pool[0].value : '';
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(String(baseUrl || '').trim());
  let allowLocal = false;

  if (!apiKey && !isLocal) {
    return {
      source: 'curated',
      provider: fallback.provider,
      models: fallback.models,
      recommendedModel: fallback.models[0],
    };
  }

  let modelsUrl = '';
  let headers = { Accept: 'application/json' };

  if (adapterType === 'gemini_llm') {
    modelsUrl = 'https://generativelanguage.googleapis.com/v1beta/models';
    headers['x-goog-api-key'] = apiKey;
  } else if (adapterType === 'anthropic_llm') {
    modelsUrl = 'https://api.anthropic.com/v1/models';
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (adapterType === 'openai_compatible') {
    const cleanBase = String(baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
    allowLocal =
      process.env.ALLOW_LOCAL_TOOLS === 'true' ||
      (process.env.NODE_ENV !== 'production' && isLocal);
    try {
      const safeBase = await validateExternalUrl(cleanBase, { allowLocalhost: allowLocal });
      modelsUrl = `${safeBase.replace(/\/+$/, '')}/models`;
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    } catch {
      return {
        source: 'curated',
        provider: fallback.provider,
        models: fallback.models,
        recommendedModel: fallback.models[0],
      };
    }
  } else {
    modelsUrl = 'https://api.groq.com/openai/v1/models';
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), VERIFY_TIMEOUT_MS);

  try {
    const res = await safeExternalFetch(
      modelsUrl,
      { method: 'GET', headers, signal: controller.signal },
      { allowLocalhost: allowLocal }
    );
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const payload = await res.json();
    let models = [];

    if (adapterType === 'gemini_llm' && Array.isArray(payload.models)) {
      models = payload.models
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter(Boolean);
      models.sort((a, b) => {
        const score = (id) => (id.includes('2.5-flash') ? 0 : id.includes('flash') ? 1 : id.includes('pro') ? 2 : 3);
        return score(a) - score(b);
      });
    } else if (Array.isArray(payload.data)) {
      models = payload.data
        .map((m) => String(m.id || '').trim())
        .filter((id) => Boolean(id) && !/whisper|playai-tts|prompt-guard|moderation|embedding/i.test(id));
      if (String(baseUrl).toLowerCase().includes('openrouter.ai')) {
        models.sort((a, b) => Number(b.endsWith(':free')) - Number(a.endsWith(':free')));
      } else if (adapterType === 'groq_llm') {
        models.sort((a, b) => {
          const score = (id) => (id === 'llama-3.3-70b-versatile' ? 0 : id.includes('llama-3.3') ? 1 : id.includes('llama-3.1') ? 2 : 3);
          return score(a) - score(b);
        });
      }
    }

    const uniqueModels = [...new Set(models)].slice(0, 50);
    if (uniqueModels.length === 0) {
      return {
        source: 'curated',
        provider: fallback.provider,
        models: fallback.models,
        recommendedModel: fallback.models[0],
      };
    }

    return {
      source: 'live',
      provider: fallback.provider,
      models: uniqueModels,
      recommendedModel: uniqueModels[0],
    };
  } catch {
    return {
      source: 'curated',
      provider: fallback.provider,
      models: fallback.models,
      recommendedModel: fallback.models[0],
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

module.exports = {
  verifyProviderSecret,
  listAvailableModels,
  SUPPORTED_VERIFY_KEYS: Object.keys(PROVIDER_CONFIGS),
};
