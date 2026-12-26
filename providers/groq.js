// Groq adapter — OpenAI-compatible chat completions at https://api.groq.com/openai/v1
// with native tool calling for Neo's agent loop. GPT-OSS models use
// max_completion_tokens and reasoning_effort.
const { fetchJson, requireKey, safeParseArgs, normalizeOpenAIMessages } = require('./shared');

const meta = {
  label: 'Groq (GPT-OSS 120B)',
  defaultBaseUrl: 'https://api.groq.com/openai/v1',
  defaultModel: 'openai/gpt-oss-120b',
  requiresApiKey: true,
  envKeys: ['GROQ_API_KEY', 'NEO_AI_API_KEY'],
};

function buildBody({ model, config, json, tools, messages }) {
  return {
    model,
    messages: normalizeOpenAIMessages(messages),
    temperature: config.temperature ?? 0.2,
    max_completion_tokens: 2048,
    ...(/gpt-oss/i.test(model) ? { reasoning_effort: 'medium' } : {}),
    ...(json ? { response_format: { type: 'json_object' } } : {}),
    ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
  };
}

module.exports = {
  meta,
  async chat(messages, { config, apiKey, signal, json, tools }) {
    requireKey(meta, apiKey);
    const baseUrl = (config.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
    const model = config.model || meta.defaultModel;
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    };
    const post = (useJson) => fetchJson(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildBody({ model, config, json: useJson, tools, messages })),
      signal,
    }, 'Groq');

    let data;
    try {
      data = await post(json);
    } catch (error) {
      // Retry in text mode if the model/server rejects response_format.
      if (!(json && error.status === 400 && /response_format|json_object|json/i.test(error.message))) throw error;
      data = await post(false);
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
    requireKey(meta, apiKey);
    const baseUrl = (config.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
    const data = await fetchJson(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
    }, 'Groq');
    return (data.data || []).map((m) => m.id).filter(Boolean);
  },
};
