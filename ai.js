// Phase 3 — AI client with pluggable provider adapters for Neo.
// Supported: ollama (default), openai (OpenAI-compatible), anthropic, gemini.
// The model only produces an action plan; aiPlan.js validates it before anything runs.
const fs = require('fs');
const path = require('path');
const { validatePlan } = require('./aiPlan');
const { SITES } = require('./controller');

const CONFIG_FILE = path.join(__dirname, 'neo-ai-config.json');

const PROVIDERS = {
  ollama: { id: 'ollama', label: 'Ollama (Local)', defaultBaseUrl: 'http://localhost:11434', defaultModel: 'qwen2.5:7b', requiresApiKey: false, envKeys: ['NEO_AI_API_KEY'] },
  openai: { id: 'openai', label: 'OpenAI-compatible', defaultBaseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', requiresApiKey: false, envKeys: ['OPENAI_API_KEY', 'NEO_AI_API_KEY'] },
  anthropic: { id: 'anthropic', label: 'Anthropic (Claude)', defaultBaseUrl: 'https://api.anthropic.com', defaultModel: 'claude-3-5-sonnet-latest', requiresApiKey: true, envKeys: ['ANTHROPIC_API_KEY', 'NEO_AI_API_KEY'] },
  gemini: { id: 'gemini', label: 'Google Gemini', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-2.0-flash', requiresApiKey: true, envKeys: ['GEMINI_API_KEY', 'NEO_AI_API_KEY'] },
};

const PROVIDER_IDS = Object.keys(PROVIDERS);

const DEFAULTS = {
  provider: 'ollama',
  baseUrl: process.env.NEO_AI_BASE_URL || PROVIDERS.ollama.defaultBaseUrl,
  model: process.env.NEO_AI_MODEL || PROVIDERS.ollama.defaultModel,
  apiKeys: {},
  planTimeoutMs: 90000,
  answerTimeoutMs: 45000,
  maxActions: 10,
  actionTimeoutMs: 25000,
  retries: 1,
};

const NUMERIC_LIMITS = {
  planTimeoutMs: [5000, 300000],
  answerTimeoutMs: [5000, 180000],
  maxActions: [1, 20],
  actionTimeoutMs: [2000, 120000],
  retries: [0, 3],
};

function sanitizePatch(patch) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;
  const id = typeof patch.provider === 'string' ? patch.provider.trim().toLowerCase() : '';
  if (PROVIDERS[id]) out.provider = id;

  if (typeof patch.baseUrl === 'string') {
    const url = patch.baseUrl.trim().replace(/\/+$/, '');
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') out.baseUrl = url;
    } catch { /* ignore invalid URL */ }
  }

  if (typeof patch.model === 'string') {
    const model = patch.model.trim();
    if (model && model.length <= 120) out.model = model;
  }

  if (patch.apiKeys && typeof patch.apiKeys === 'object' && !Array.isArray(patch.apiKeys)) {
    out.apiKeys = {};
    for (const k of PROVIDER_IDS) {
      const v = typeof patch.apiKeys[k] === 'string' ? patch.apiKeys[k].trim() : '';
      if (v && v.length <= 512) out.apiKeys[k] = v;
    }
  }

  for (const [key, [min, max]] of Object.entries(NUMERIC_LIMITS)) {
    const value = patch[key] == null ? NaN : Number(patch[key]);
    if (Number.isFinite(value)) out[key] = Math.round(Math.min(max, Math.max(min, value)));
  }
  return out;
}

function mergeConfig(base, patch) {
  const clean = sanitizePatch(patch);
  const provider = clean.provider || base.provider || 'ollama';
  const switched = Boolean(clean.provider && clean.provider !== base.provider);
  const meta = PROVIDERS[provider] || PROVIDERS.ollama;
  const apiKeys = { ...base.apiKeys, ...clean.apiKeys };

  if (typeof patch?.apiKey === 'string' && patch.apiKey.trim() && patch.apiKey.trim().length <= 512) {
    apiKeys[provider] = patch.apiKey.trim();
  } else if (patch?.clearApiKey === true) {
    delete apiKeys[provider];
  }

  return {
    ...base,
    ...clean,
    provider,
    baseUrl: clean.baseUrl || (switched ? meta.defaultBaseUrl : base.baseUrl || meta.defaultBaseUrl),
    model: clean.model || (switched ? meta.defaultModel : base.model || meta.defaultModel),
    apiKeys,
  };
}

function loadConfig() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}; } catch { /* defaults */ }
  const env = {
    provider: process.env.NEO_AI_PROVIDER,
    baseUrl: process.env.NEO_AI_BASE_URL,
    model: process.env.NEO_AI_MODEL,
  };
  return mergeConfig(mergeConfig(DEFAULTS, env), saved);
}

function resolveApiKey(config, providerId = config.provider) {
  const saved = config.apiKeys?.[providerId];
  if (saved) return { key: saved, source: 'config' };
  const meta = PROVIDERS[providerId] || PROVIDERS.ollama;
  for (const name of meta.envKeys) {
    const value = (process.env[name] || '').trim();
    if (value) return { key: value, source: 'env' };
  }
  return { key: '', source: 'none' };
}

function publicConfig(config = loadConfig()) {
  const { apiKeys, ...rest } = config;
  const info = resolveApiKey(config);
  return {
    ...rest,
    hasApiKey: Boolean(info.key),
    apiKeySource: info.source,
    providers: PROVIDER_IDS.map((id) => {
      const { envKeys, ...meta } = PROVIDERS[id];
      const keyInfo = resolveApiKey(config, id);
      return { ...meta, hasApiKey: Boolean(keyInfo.key), apiKeySource: keyInfo.source };
    }),
  };
}

function saveConfig(patch) {
  const next = mergeConfig(loadConfig(), patch);
  fs.writeFileSync(CONFIG_FILE, `${JSON.stringify(next, null, 2)}\n`);
  return publicConfig(next);
}

function extractJson(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try { return JSON.parse(candidate); } catch { /* pull object/array below */ }

  const starts = ['{', '['].map((ch) => candidate.indexOf(ch)).filter((i) => i >= 0);
  if (!starts.length) throw new Error('The AI did not return JSON.');
  const start = Math.min(...starts);
  const end = candidate.lastIndexOf(candidate[start] === '{' ? '}' : ']');
  if (end <= start) throw new Error('The AI returned incomplete JSON.');
  try { return JSON.parse(candidate.slice(start, end + 1)); } catch {
    throw new Error(`The AI returned malformed JSON: ${candidate.slice(start, start + 160)}…`);
  }
}

function requestContext(timeoutMs, shouldStop) {
  const controller = new AbortController();
  let reason = 'AI request was cancelled.';
  const timer = setTimeout(() => {
    reason = `AI request timed out after ${Math.round(timeoutMs / 1000)}s.`;
    controller.abort();
  }, timeoutMs);
  const watcher = setInterval(() => {
    if (shouldStop?.()) { reason = 'Stopped by user.'; controller.abort(); }
  }, 200);
  return {
    signal: controller.signal,
    stop() { clearTimeout(timer); clearInterval(watcher); },
    get reason() { return reason; },
  };
}

async function fetchJson(url, options, label) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    const error = new Error(`${label} returned ${response.status}${detail ? `: ${detail}` : '.'}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function requireKey(id, apiKey) {
  const meta = PROVIDERS[id];
  if (meta.requiresApiKey && !apiKey) {
    throw new Error(`API key required for ${meta.label}. Add it in model settings or set ${meta.envKeys[0]}.`);
  }
}

function splitSystem(messages) {
  return {
    system: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n').trim(),
    rest: messages.filter((m) => m.role !== 'system'),
  };
}

const ADAPTERS = {
  ollama: {
    async chat(messages, { config, signal, json }) {
      const body = { model: config.model, stream: false, messages, options: { temperature: 0.1, num_predict: 1200 } };
      if (json) body.format = 'json';
      const data = await fetchJson(`${config.baseUrl}/api/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
      }, 'Ollama');
      return String(data.message?.content ?? data.response ?? '').trim();
    },
    async test({ config, signal }) {
      const data = await fetchJson(`${config.baseUrl}/api/tags`, { signal }, 'Ollama');
      return (data.models || []).map((m) => m.name || m.model).filter(Boolean);
    },
  },

  openai: {
    async chat(messages, { config, apiKey, signal, json }) {
      const headers = { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
      const body = { model: config.model, messages, temperature: 0.1, max_tokens: 1200, ...(json ? { response_format: { type: 'json_object' } } : {}) };
      let data;
      try {
        data = await fetchJson(`${config.baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal }, 'OpenAI-compatible API');
      } catch (err) {
        // Retry once without response_format for servers that reject json_object.
        if (!(json && err.status === 400 && /response_format|json_object|json/i.test(err.message))) throw err;
        delete body.response_format;
        data = await fetchJson(`${config.baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal }, 'OpenAI-compatible API');
      }
      const content = data.choices?.[0]?.message?.content;
      return (Array.isArray(content) ? content.map((p) => p?.text || '').join('') : String(content ?? '')).trim();
    },
    async test({ config, apiKey, signal }) {
      const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
      const data = await fetchJson(`${config.baseUrl}/models`, { headers, signal }, 'OpenAI-compatible API');
      return (data.data || []).map((m) => m.id).filter(Boolean);
    },
  },

  anthropic: {
    async chat(messages, { config, apiKey, signal }) {
      requireKey('anthropic', apiKey);
      const { system, rest } = splitSystem(messages);
      const body = {
        model: config.model, max_tokens: 1200, temperature: 0.1,
        messages: rest.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
        ...(system ? { system } : {}),
      };
      const data = await fetchJson(`${config.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify(body), signal,
      }, 'Anthropic');
      return (data.content || []).filter((b) => b?.type === 'text').map((b) => b.text).join('').trim();
    },
    async test({ config, apiKey, signal }) {
      requireKey('anthropic', apiKey);
      const data = await fetchJson(`${config.baseUrl}/v1/models`, {
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, signal,
      }, 'Anthropic');
      return (data.data || []).map((m) => m.id).filter(Boolean);
    },
  },

  gemini: {
    async chat(messages, { config, apiKey, signal, json }) {
      requireKey('gemini', apiKey);
      const { system, rest } = splitSystem(messages);
      const body = {
        contents: rest.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content || '') }] })),
        generationConfig: { temperature: 0.1, maxOutputTokens: 1200, ...(json ? { responseMimeType: 'application/json' } : {}) },
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      };
      const data = await fetchJson(`${config.baseUrl}/models/${encodeURIComponent(config.model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body), signal,
      }, 'Gemini');
      return (data.candidates?.[0]?.content?.parts || []).map((p) => p?.text || '').join('').trim();
    },
    async test({ config, apiKey, signal }) {
      requireKey('gemini', apiKey);
      const data = await fetchJson(`${config.baseUrl}/models`, {
        headers: { 'x-goog-api-key': apiKey }, signal,
      }, 'Gemini');
      return (data.models || []).map((m) => String(m.name || '').replace(/^models\//, '')).filter(Boolean);
    },
  },
};

async function chatWithProvider(messages, { config = loadConfig(), timeoutMs = 60000, shouldStop = () => false, json = false } = {}) {
  if (typeof fetch !== 'function') throw new Error('Node 18+ is required for the AI client.');
  if (shouldStop()) throw new Error('Stopped by user.');
  const providerId = PROVIDERS[config.provider] ? config.provider : 'ollama';
  const context = requestContext(timeoutMs, shouldStop);
  try {
    const text = await ADAPTERS[providerId].chat(messages, { config, apiKey: resolveApiKey(config, providerId).key, signal: context.signal, json });
    if (shouldStop()) throw new Error('Stopped by user.');
    return text;
  } catch (error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') throw new Error(context.reason);
    throw error;
  } finally {
    context.stop();
  }
}

function plannerPrompt(config) {
  return `You are the action planner for Neo, a browser automation app. Convert the user's request into a small JSON action plan.

Allowed actions (use ONLY these, with these exact field names):
{"action":"navigate","url":"https://example.com"}
{"action":"search","query":"text to search","site":"google"}
{"action":"openResult","index":1}
{"action":"click","target":"exact visible button or link text"}
{"action":"type","target":"search box or field label","text":"text to enter"}
{"action":"press","key":"enter"}
{"action":"scroll","direction":"down"}
{"action":"read"}
{"action":"screenshot"}
{"action":"back"}
{"action":"wait","seconds":2}

Site names for "search": ${[...new Set(['google', 'bing', 'duckduckgo', 'youtube', 'wikipedia', 'github', 'amazon', ...Object.keys(SITES)])].join(', ')}.
Keys for "press": enter, escape, tab, space, backspace, delete, up, down, left, right, pageup, pagedown.
Directions for "scroll": down, up, top, bottom.

Hard rules:
- Return ONLY JSON: {"actions":[...]}. No prose, no markdown.
- At most ${config.maxActions} actions. Prefer the shortest plan that gets the job done.
- URLs must start with http:// or https://. Never use javascript:, data:, file: or localhost paths.
- Never output code, scripts, shell commands, file paths or anything not in the schema above.
- "target" must be the EXACT visible label of a button or link (e.g. "Search", "Subscribe", "Sign in"), not a description. Never write things like "video title or thumbnail", "the first result" or "search button".
- Use "search" for finding information. Do NOT add a press/enter action after "search" — it already submits the search.
- To open or play a search result, use {"action":"openResult","index":1} (1 = first, 2 = second). Do not use a vague click target.
- Example for "search techno gamerz on youtube and play a video":
  {"actions":[{"action":"search","query":"techno gamerz","site":"youtube"},{"action":"openResult","index":1}]}
- Use "read" when the user wants the page contents or a summary of results.`;
}

async function planCommand(command, { config = loadConfig(), shouldStop = () => false, snapshot = null } = {}) {
  const user = snapshot?.elements?.length
    ? JSON.stringify({ request: String(command), currentPage: snapshot })
    : String(command);
  const text = await chatWithProvider(
    [{ role: 'system', content: plannerPrompt(config) }, { role: 'user', content: user }],
    { config, timeoutMs: config.planTimeoutMs, shouldStop, json: true }
  );
  const parsed = extractJson(text);
  return { actions: validatePlan(Array.isArray(parsed) ? parsed : parsed?.actions, config), raw: text };
}

async function replanCommand(command, failure, { config = loadConfig(), shouldStop = () => false } = {}) {
  const system = `${plannerPrompt(config)}

A previous step failed. Look at the failed step, error message, and the current page's visible elements, then return ONLY the remaining replacement actions ({"actions":[...]}) to complete the user's request. Use exact labels from currentPage.elements when clicking or typing. Do not repeat completed steps.`;
  const user = JSON.stringify({
    request: String(command),
    completedSteps: failure.completedSteps || [],
    failedStep: failure.failedStep || '',
    error: failure.error || '',
    currentPage: failure.snapshot || { url: '', title: '', elements: [] },
  });
  const text = await chatWithProvider(
    [{ role: 'system', content: system }, { role: 'user', content: user }],
    { config, timeoutMs: config.planTimeoutMs, shouldStop, json: true }
  );
  const parsed = extractJson(text);
  return { actions: validatePlan(Array.isArray(parsed) ? parsed : parsed?.actions, config), raw: text };
}

async function finalizeResponse(command, context, { config = loadConfig(), shouldStop = () => false } = {}) {
  if (shouldStop()) throw new Error('Stopped by user.');
  const system = 'You are Neo, a browser assistant. Write a short final report (2-4 sentences, plain text only, no markdown headings) of what was actually done. If useful links are provided, mention the most relevant ones by their page title. Do not claim anything that is not in the context.';
  const user = JSON.stringify({
    command,
    steps: context.steps || [],
    title: context.title || '',
    url: context.url || '',
    pageText: (context.excerpt || '').slice(0, 1500),
    links: (context.links || []).slice(0, 6),
  });
  return chatWithProvider(
    [{ role: 'system', content: system }, { role: 'user', content: user }],
    { config, timeoutMs: config.answerTimeoutMs, shouldStop, json: false }
  );
}

async function testConnection({ config = loadConfig(), overrides = null, timeoutMs = 6000 } = {}) {
  if (typeof fetch !== 'function') throw new Error('Node 18+ is required for the AI client.');
  const effective = overrides ? mergeConfig(config, overrides) : config;
  const providerId = PROVIDERS[effective.provider] ? effective.provider : 'ollama';
  const meta = PROVIDERS[providerId];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const models = await ADAPTERS[providerId].test({ config: effective, apiKey: resolveApiKey(effective, providerId).key, signal: controller.signal });
    return { ok: true, models, config: publicConfig(effective) };
  } catch (error) {
    throw new Error(error.name === 'AbortError'
      ? `Could not reach ${meta.label} at ${effective.baseUrl} in time.`
      : `Could not reach ${meta.label} at ${effective.baseUrl}: ${error.message}`);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  PROVIDERS,
  getConfig: () => publicConfig(loadConfig()),
  saveConfig,
  planCommand,
  replanCommand,
  finalizeResponse,
  testConnection,
  extractJson,
};
