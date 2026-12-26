// OpenRouter adapter - OpenAI-compatible gateway at https://openrouter.ai/api/v1
// that routes one key across many vendors' models, including free ones. Native
// tool calling and JSON mode are supported; some routed models reject
// response_format, so JSON requests retry once in plain text mode.
//
// Default to a concrete tool-capable free model rather than the openrouter/free
// meta-router: the router picks a random free model per request, and several of
// them ask clarifying questions or stall instead of calling browser tools, which
// made multi-step tasks sit on "Running" for minutes.
const { fetchJson, requireKey, safeParseArgs, normalizeOpenAIMessages } = require('./shared');

const meta = {
  label: 'OpenRouter (Free Models)',
  defaultBaseUrl: 'https://openrouter.ai/api/v1',
  defaultModel: 'prime-intellect/intellect-4:free',
  requiresApiKey: true,
  envKeys: ['OPENROUTER_API_KEY', 'NEO_AI_API_KEY'],
};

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

function headersFor(apiKey, withContentType = false) {
  return {
    ...(withContentType ? { 'Content-Type': 'application/json' } : {}),
    Authorization: `Bearer ${apiKey}`,
    'HTTP-Referer': 'http://localhost:5173',
    'X-Title': 'Neo',
  };
}

function buildBody({ model, config, json, tools, messages }) {
  return {
    model: model || meta.defaultModel,
    messages: normalizeOpenAIMessages(messages),
    temperature: config.temperature ?? 0.2,
    max_tokens: 4096,
    ...(json ? { response_format: { type: 'json_object' } } : {}),
    ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
  };
}

// Free models can be briefly overloaded upstream (HTTP 429). Honour
// Retry-After when present, then retry the same model before failing the step.
async function postWithRetry(url, options, signal) {
  let lastError = null;
  for (let attempt = 0; attempt <= RATE_LIMIT_RETRIES; attempt += 1) {
    try {
      return await fetchJson(url, options, 'OpenRouter');
    } catch (error) {
      lastError = error;
      if (error.status !== 429) throw error;
      if (attempt === RATE_LIMIT_RETRIES) break;
      await backoff(error.retryAfterMs ?? Math.min(8000, 1000 * 2 ** attempt), signal);
    }
  }
  throw lastError;
}

module.exports = {
  meta,
  async chat(messages, { config, apiKey, signal, json, tools }) {
    requireKey(meta, apiKey);
    const baseUrl = (config.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
    const model = config.model || meta.defaultModel;
    const headers = headersFor(apiKey, true);

    const post = (useJson) => postWithRetry(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildBody({ model, config, json: useJson, tools, messages })),
      signal,
    }, signal);

    let data;
    try {
      data = await post(json);
    } catch (error) {
      // Some models behind the router do not support response_format; retry
      // the same request in text mode instead of failing the step.
      if (!(json && [400, 404, 422].includes(error.status))) throw error;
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
    // /key validates the saved key; /models is the public catalogue used for
    // the model picker. Both are needed so a bad key is never reported as ok.
    await fetchJson(`${baseUrl}/key`, { headers: headersFor(apiKey), signal }, 'OpenRouter');
    const data = await fetchJson(`${baseUrl}/models`, { headers: headersFor(apiKey), signal }, 'OpenRouter');
    return (data.data || []).map((m) => m.id).filter(Boolean);
  },
};
