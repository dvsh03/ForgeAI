const { AGENT_TOOLS } = require('./toolsSchema');

function convertToAnthropicTools(tools) {
  return (tools || [])
    .filter((t) => t.type === 'function' && t.function?.name)
    .map((t) => ({
      name: t.function.name,
      description: t.function.description || '',
      input_schema: t.function.parameters || { type: 'object', properties: {} },
    }));
}

function convertToAnthropicMessages(messages) {
  const systemParts = [];
  const converted = [];

  for (const m of messages || []) {
    if (m.role === 'system') {
      systemParts.push(m.content);
    } else {
      converted.push({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content || ''),
      });
    }
  }

  if (converted.length === 0) {
    converted.push({ role: 'user', content: 'Execute your assigned duties.' });
  }

  return {
    system: systemParts.join('\n\n'),
    messages: converted,
  };
}

/**
 * Direct Anthropic Messages API Adapter (Claude 3.5 / Claude 3.7 / Claude 4)
 */
async function callAnthropic({
  apiKey,
  model = 'claude-3-5-sonnet-latest',
  messages,
  tools = AGENT_TOOLS,
  temperature = 0.2,
}) {
  if (!apiKey) {
    throw new Error('Anthropic API Key is missing. Please configure ANTHROPIC_API_KEY in Vault or environment.');
  }

  const endpoint = 'https://api.anthropic.com/v1/messages';
  const { system, messages: formattedMessages } = convertToAnthropicMessages(messages);

  const body = {
    model,
    max_tokens: 2048,
    temperature,
    messages: formattedMessages,
  };

  if (system) {
    body.system = system;
  }

  const anthropicTools = convertToAnthropicTools(tools);
  if (anthropicTools.length > 0) {
    body.tools = anthropicTools;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 45000);

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    const errText = await response.text();
    const err = new Error(`Anthropic API Error (${response.status}): ${errText}`);
    err.statusCode = response.status;
    throw err;
  }

  const data = await response.json();
  const blocks = Array.isArray(data.content) ? data.content : [];

  const textParts = [];
  const parsedToolCalls = [];

  for (const block of blocks) {
    if (block.type === 'text' && block.text) {
      textParts.push(block.text);
    } else if (block.type === 'tool_use' && block.name) {
      parsedToolCalls.push({
        id: block.id || `toolu_${Date.now()}`,
        name: block.name,
        arguments: block.input && typeof block.input === 'object' ? block.input : {},
      });
    }
  }

  const inputTokens = data.usage?.input_tokens || 0;
  const outputTokens = data.usage?.output_tokens || 0;

  return {
    content: textParts.join('\n'),
    toolCalls: parsedToolCalls,
    usage: {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    },
  };
}

module.exports = {
  callAnthropic,
  convertToAnthropicTools,
  convertToAnthropicMessages,
};
