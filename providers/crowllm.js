// CrowLLM adapter — a hosted OpenAI-compatible gateway (https://crowllm.com/v1)
// that serves many vendors' models behind one key, including the zero-cost
// shelf. Neo's default here is GLM-5.3-Flash (`glm-5.3-flash:free`).
// GLM-5.3-Flash forces thinking, so reasoning tokens count against max_tokens;
// leave more room than the plain OpenAI adapter does.
const { fetchJson, requireKey, safeParseArgs, normalizeOpenAIMessages } = require('./shared');

const meta = {
  label: 'CrowLLM (GLM 5.3 Flash free)',
  defaultBaseUrl: 'https://crowllm.com/v1',
  defaultModel: 'glm-5.3-flash:free',
  defaultFallbackModels: ['glm-4.7-flash:free'],
  requiresApiKey: true,
  envKeys: ['CROWLLM_API_KEY', 'NEO_AI_API_KEY'],
};

function buildBody({ model, config, json, tools, messages }) {
  return {
    model,
    messages: normalizeOpenAIMessages(messages),
    temperature: config.temperature ?? 0.2,
    max_tokens: 8192,
    // GLM flash models think before answering; the default effort spent
    // 8-27s per browser step, while low effort answered in ~0.6-2s with the
    // same tool call. Non-GLM models on the gateway don't get the field.
    ...(/^glm-(?:4\.[789]|5)/i.test(model) ? { reasoning_effort: 'low' } : {}),
    ...(json ? { response_format: { type: 'json_object' } } : {}),
    ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
  };
}

// The zero-cost shelf rate-limits (HTTP 429) in bursts while it is busy. Retry
// the current model briefly, then switch to the next free fallback model for
// this request instead of making the whole task step fail.
const RATE_LIMIT_RETRIES = 2;

function backoff(ms, signal) {
  const wait = ms + Math.floor(Math.random() * 400);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const error = new Error('Aborted');
      error.name = 'AbortError';
      reject(error);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      const error = new Error('Aborted');
      error.name = 'AbortError';
      reject(error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, wait);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

module.exports = {
  meta,
  async chat(messages, { config, apiKey, signal, json, tools }) {
    requireKey(meta, apiKey);
    const baseUrl = (config.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    };
    const primary = config.model || meta.defaultModel;
    const fallbacks = Array.isArray(config.fallbackModels) ? config.fallbackModels : meta.defaultFallbackModels;
    const models = [...new Set([primary, ...fallbacks].filter(Boolean))];

    const post = async (useJson) => {
      let lastError = null;
      for (const model of models) {
        const body = buildBody({ model, config, json: useJson, tools, messages });
        for (let attempt = 0; attempt <= RATE_LIMIT_RETRIES; attempt += 1) {
          try {
            return await fetchJson(`${baseUrl}/chat/completions`, {
              method: 'POST',
              headers,
              body: JSON.stringify(body),
              signal,
            }, 'CrowLLM');
          } catch (error) {
            lastError = error;
            if (error.status !== 429) throw error;
            if (attempt === RATE_LIMIT_RETRIES) break;
            await backoff(error.retryAfterMs ?? 1000 * 2 ** attempt, signal);
          }
        }
        if (model !== models[models.length - 1]) {
          console.warn(`[crowllm] ${model} is rate-limited; falling back to ${models[models.indexOf(model) + 1]}`);
        }
      }
      throw lastError;
    };

    let data;
    try {
      data = await post(json);
    } catch (error) {
      // Some OpenAI-compatible servers reject response_format; retry in text mode.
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
    }, 'CrowLLM');
    const models = (data.data || data.models || []).map((m) => String(m.id || m.name || '')).filter(Boolean);
    return models.length ? models : [config.model || meta.defaultModel];
  },
};
