// OpenAI adapter — official OpenAI API (and the shared wire protocol used by
// the openaiCompatible adapter) with tool calling and JSON mode.
const { fetchJson, safeParseArgs, normalizeOpenAIMessages } = require('./shared');

const meta = {
  label: 'OpenAI',
  defaultBaseUrl: 'https://api.openai.com/v1',
  defaultModel: 'gpt-4o-mini',
  requiresApiKey: false,
  envKeys: ['OPENAI_API_KEY', 'NEO_AI_API_KEY'],
};

module.exports = {
  meta,
  async chat(messages, { config, apiKey, signal, json, tools }) {
    const headers = {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    };
    const body = {
      model: config.model,
      messages: normalizeOpenAIMessages(messages),
      temperature: config.temperature ?? 0.2,
      max_tokens: 1200,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      ...(tools?.length ? { tools } : {}),
    };
    let data;
    try {
      data = await fetchJson(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      }, 'OpenAI-compatible API');
    } catch (err) {
      // Retry once without response_format for servers that reject json_object.
      if (!(json && err.status === 400 && /response_format|json_object|json/i.test(err.message))) throw err;
      delete body.response_format;
      data = await fetchJson(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      }, 'OpenAI-compatible API');
    }
    const message = data.choices?.[0]?.message || {};
    const content = message.content;
    return {
      text: (Array.isArray(content) ? content.map((p) => p?.text || '').join('') : String(content ?? '')).trim(),
      toolCalls: (message.tool_calls || []).map((call) => ({
        name: call.function?.name || '',
        args: safeParseArgs(call.function?.arguments),
      })),
    };
  },

  async test({ config, apiKey, signal }) {
    const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
    const data = await fetchJson(`${config.baseUrl}/models`, { headers, signal }, 'OpenAI-compatible API');
    return (data.data || []).map((m) => m.id).filter(Boolean);
  },
};
