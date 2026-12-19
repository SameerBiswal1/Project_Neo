// Google Gemini adapter — official generativelanguage.googleapis.com API
// with function declarations (tool calling). The key travels in the
// x-goog-api-key header, never in the URL.
const { fetchJson, splitSystem, requireKey } = require('./shared');

const meta = {
  label: 'Google Gemini',
  defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  defaultModel: 'gemini-2.0-flash',
  requiresApiKey: true,
  envKeys: ['GEMINI_API_KEY', 'NEO_AI_API_KEY'],
};

module.exports = {
  meta,
  async chat(messages, { config, apiKey, signal, json, tools }) {
    requireKey(meta, apiKey);
    const { system, rest } = splitSystem(messages);
    const body = {
      contents: rest.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: String(m.content || '') }],
      })),
      generationConfig: {
        temperature: config.temperature ?? 0.2,
        maxOutputTokens: 1200,
        ...(json ? { responseMimeType: 'application/json' } : {}),
      },
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(tools?.length
        ? {
            tools: [{
              functionDeclarations: tools.map((t) => {
                const fn = t.function || t;
                return { name: fn.name, description: fn.description, parameters: fn.parameters };
              }),
            }],
          }
        : {}),
    };
    const data = await fetchJson(`${config.baseUrl}/models/${encodeURIComponent(config.model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal,
    }, 'Gemini');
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
