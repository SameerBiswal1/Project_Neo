// Ollama adapter — local models (default qwen2.5:7b) over the native
// /api/chat API with JSON mode and tool calling.
const { fetchJson, safeParseArgs } = require('./shared');

const meta = {
  label: 'Ollama (Local)',
  defaultBaseUrl: 'http://localhost:11434',
  defaultModel: 'qwen2.5:7b',
  requiresApiKey: false,
  envKeys: ['NEO_AI_API_KEY'],
};

module.exports = {
  meta,
  async chat(messages, { config, signal, json, tools }) {
    const body = {
      model: config.model,
      stream: false,
      // Keep the model resident between tasks: Ollama's short default idle
      // unload made the first task after a pause pay a full 7B reload
      // (measured 25s cold vs 3.6s for the same greeting when warm).
      keep_alive: '30m',
      messages,
      options: {
        temperature: config.temperature ?? 0.2,
        num_ctx: config.contextLength ?? 8192,
        num_predict: 1200,
      },
    };
    if (json) body.format = 'json';
    if (tools?.length) body.tools = tools;
    const data = await fetchJson(`${config.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    }, 'Ollama');
    const message = data.message || {};
    return {
      text: String(message.content ?? data.response ?? '').trim(),
      toolCalls: (message.tool_calls || []).map((call) => ({
        name: call.function?.name || call.name || '',
        args: safeParseArgs(call.function?.arguments ?? call.args),
      })),
    };
  },

  async test({ config, signal }) {
    const data = await fetchJson(`${config.baseUrl}/api/tags`, { signal }, 'Ollama');
    return (data.models || []).map((m) => m.name || m.model).filter(Boolean);
  },
};
