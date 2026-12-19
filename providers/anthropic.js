// Anthropic adapter — official Claude API (/v1/messages) with tool use.
const { fetchJson, splitSystem, requireKey } = require('./shared');

const meta = {
  label: 'Anthropic (Claude)',
  defaultBaseUrl: 'https://api.anthropic.com',
  defaultModel: 'claude-3-5-sonnet-latest',
  requiresApiKey: true,
  envKeys: ['ANTHROPIC_API_KEY', 'NEO_AI_API_KEY'],
};

module.exports = {
  meta,
  async chat(messages, { config, apiKey, signal, tools }) {
    requireKey(meta, apiKey);
    const { system, rest } = splitSystem(messages);
    const body = {
      model: config.model,
      max_tokens: 1200,
      temperature: config.temperature ?? 0.2,
      messages: rest.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
      ...(system ? { system } : {}),
      ...(tools?.length
        ? {
            tools: tools.map((t) => {
              const fn = t.function || t;
              return { name: fn.name, description: fn.description, input_schema: fn.parameters };
            }),
          }
        : {}),
    };
    const data = await fetchJson(`${config.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal,
    }, 'Anthropic');
    const blocks = data.content || [];
    return {
      text: blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('').trim(),
      toolCalls: blocks.filter((b) => b?.type === 'tool_use').map((b) => ({ name: b.name || '', args: b.input || {} })),
    };
  },

  async test({ config, apiKey, signal }) {
    requireKey(meta, apiKey);
    const data = await fetchJson(`${config.baseUrl}/v1/models`, {
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      signal,
    }, 'Anthropic');
    return (data.data || []).map((m) => m.id).filter(Boolean);
  },
};
