// Google Gemini adapter — official generativelanguage.googleapis.com API
// with function declarations (tool calling). The key travels in the
// x-goog-api-key header, never in the URL.
const { fetchJson, splitSystem, requireKey } = require('./shared');

const meta = {
  label: 'Google Gemini',
  defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  defaultModel: 'gemini-3.1-flash-lite',
  requiresApiKey: true,
  envKeys: ['GEMINI_API_KEY', 'NEO_AI_API_KEY'],
};

// Gemini's function-declaration schema is an OpenAPI subset: keywords like
// `additionalProperties` are rejected with HTTP 400. Strip unsupported keys
// recursively before sending (the allowlist validation still happens locally).
function cleanSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(cleanSchema);
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'additionalProperties' || key === '$schema' || key === 'default') continue;
    if (key === 'properties' && value && typeof value === 'object') {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([name, prop]) => [name, cleanSchema(prop)])
      );
    } else if (key === 'items') {
      out[key] = cleanSchema(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

// Newer/faster Gemini models spend 20-60s in hidden "thinking" by default,
// which makes multi-step browsing crawl. Disabling it (thinkingBudget: 0)
// gives ~1s responses. Some models reject that field with a generic HTTP 400,
// so remember those and omit it for them on future calls.
const NO_THINKING_BUDGET = new Set();

function buildBody({ config, json, tools, system, rest, withThinkingBudget }) {
  return {
    contents: rest.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.content || '') }],
    })),
    generationConfig: {
      temperature: config.temperature ?? 0.2,
      maxOutputTokens: 1200,
      ...(json ? { responseMimeType: 'application/json' } : {}),
      ...(withThinkingBudget ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
    },
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    ...(tools?.length
      ? {
          tools: [{
            functionDeclarations: tools.map((t) => {
              const fn = t.function || t;
              return { name: fn.name, description: fn.description, parameters: cleanSchema(fn.parameters) };
            }),
          }],
        }
      : {}),
  };
}

module.exports = {
  meta,
  async chat(messages, { config, apiKey, signal, json, tools }) {
    requireKey(meta, apiKey);
    const { system, rest } = splitSystem(messages);
    const model = config.model;
    const url = `${config.baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    const post = (withThinkingBudget) => fetchJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(buildBody({ config, json, tools, system, rest, withThinkingBudget })),
      signal,
    }, 'Gemini');

    let data;
    const wantsThinkingOff = !NO_THINKING_BUDGET.has(model);
    try {
      data = await post(wantsThinkingOff);
    } catch (error) {
      // Retry once without the thinking config if the model rejects the field.
      if (!wantsThinkingOff || error.status !== 400) throw error;
      data = await post(false);
      NO_THINKING_BUDGET.add(model);
    }
    const parts = data.candidates?.[0]?.content?.parts || [];
    return {
      text: parts.map((p) => p?.text || '').join('').trim(),
      toolCalls: parts.filter((p) => p?.functionCall).map((p) => ({
        name: p.functionCall.name || '',
        args: p.functionCall.args || {},
      })),
    };
  },

  async test({ config, apiKey, signal }) {
    requireKey(meta, apiKey);
    const data = await fetchJson(`${config.baseUrl}/models`, {
      headers: { 'x-goog-api-key': apiKey },
      signal,
    }, 'Gemini');
    return (data.models || []).map((m) => String(m.name || '').replace(/^models\//, '')).filter(Boolean);
  },
};
