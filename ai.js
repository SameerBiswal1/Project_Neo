// AI client for Neo: config, prompts, the decision loop and final reports.
// All provider-specific code lives in providers/*.js behind aiFactory.js;
// this file is provider-agnostic. The model only proposes actions —
// aiPlan.js validates every one of them before anything runs.
const fs = require('fs');
const path = require('path');
const { validatePlan } = require('./aiPlan');
const { SITES } = require('./controller');
const { toProviderTools } = require('./toolRegistry');
const { finalReportPrompt, pageAnswerSystemPrompt } = require('./promptManager');
const {
  PROVIDERS,
  PROVIDER_IDS,
  resolveApiKey,
  chatWithProvider: factoryChat,
  testWithProvider,
} = require('./aiFactory');

const CONFIG_FILE = path.join(__dirname, 'neo-ai-config.json');

const DEFAULTS = {
  provider: 'ollama',
  baseUrl: process.env.NEO_AI_BASE_URL || PROVIDERS.ollama.defaultBaseUrl,
  model: process.env.NEO_AI_MODEL || PROVIDERS.ollama.defaultModel,
  apiKeys: {},
  planTimeoutMs: 90000,
  answerTimeoutMs: 45000,
  maxActions: 15,
  actionTimeoutMs: 25000,
  retries: 2,
  temperature: 0.2,
  contextLength: 8192,
  taskTimeoutMs: 480000,
  allowPrivateUrls: false,
};

const NUMERIC_LIMITS = {
  planTimeoutMs: [5000, 300000],
  answerTimeoutMs: [5000, 180000],
  maxActions: [1, 30],
  actionTimeoutMs: [2000, 120000],
  retries: [0, 3],
  temperature: [0, 1],
  contextLength: [2048, 32768],
  taskTimeoutMs: [30000, 1800000],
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

  if (Array.isArray(patch.fallbackModels)) {
    out.fallbackModels = patch.fallbackModels
      .filter((m) => typeof m === 'string' && m.trim().length > 0 && m.trim().length <= 120)
      .map((m) => m.trim())
      .slice(0, 4);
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
    if (Number.isFinite(value)) out[key] = Math.round(Math.min(max, Math.max(min, value)) * (key === 'temperature' ? 1000 : 1)) / (key === 'temperature' ? 1000 : 1);
  }

  if (typeof patch.allowPrivateUrls === 'boolean') out.allowPrivateUrls = patch.allowPrivateUrls;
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

  const candidateModel = clean.model || (switched ? meta.defaultModel : base.model || meta.defaultModel);

  return {
    ...base,
    ...clean,
    provider,
    baseUrl: clean.baseUrl || (switched ? meta.defaultBaseUrl : base.baseUrl || meta.defaultBaseUrl),
    model: migrateRetiredModel(provider, candidateModel),
    apiKeys,
  };
}

// Google retires Gemini models regularly (e.g. gemini-2.0-flash was shut down
// in 2026). Saved configs that still name a retired model are moved forward
// transparently instead of failing with HTTP 404 on every run.
const RETIRED_MODELS = {
  gemini: new Set([
    'gemini-2.0-flash',
    'gemini-2.0-flash-lite',
    'gemini-1.5-flash',
    'gemini-1.5-flash-8b',
    'gemini-1.5-pro',
    'gemini-1.0-pro',
    // Our own former default: works but spends 20-60s per step thinking,
    // which made multi-step browser tasks crawl. Migrated to the fast default.
    'gemini-3.8-flash',
  ]),
};

function migrateRetiredModel(provider, model) {
  const retired = RETIRED_MODELS[provider];
  if (retired && retired.has(model)) return (PROVIDERS[provider] || PROVIDERS.ollama).defaultModel;
  return model;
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

// Thin wrapper over the factory: applies the default config and normalizes
// the result to { text, toolCalls } for every provider.
// Saved API keys are NEVER part of the public config object, so always
// re-attach the full key map here — otherwise a config object that came from
// getConfig() silently loses the saved provider keys.
async function chatWithProvider(messages, opts = {}) {
  const base = opts.config || loadConfig();
  const apiKeys = base.apiKeys || loadConfig().apiKeys;
  const config = { ...base, apiKeys };
  return factoryChat(messages, { ...opts, config });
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
  const { text } = await chatWithProvider(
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
  const { text } = await chatWithProvider(
    [{ role: 'system', content: system }, { role: 'user', content: user }],
    { config, timeoutMs: config.planTimeoutMs, shouldStop, json: true }
  );
  const parsed = extractJson(text);
  return { actions: validatePlan(Array.isArray(parsed) ? parsed : parsed?.actions, config), raw: text };
}

// One step of the Observe → Think → Act → Verify loop: given the system prompt
// and the observation history, ask the model for its next decision. Uses the
// provider's native tool calling when available and falls back to the JSON
// decision protocol whenever the model answers with prose instead.
// Recover a tool call that a model printed as text: name(arg) or name(k="v").
// Returns { action, ... } in the JSON-protocol shape, or null when the text is
// prose. Deliberately strict so ordinary sentences never match.
function parseToolEcho(text) {
  const m = /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^()]{0,300})\)\s*$/.exec(String(text || ''));
  if (!m) return null;
  const [, name, rawArgs] = m;
  const known = new Set(toProviderTools().map((tool) => tool.function?.name || tool.name));
  if (!known.has(name)) return null;
  const action = { action: name };
  const inner = rawArgs.trim();
  if (!inner) return action;
  // JSON object form: name({"url":"…"})
  if (inner.startsWith('{')) {
    try {
      const args = JSON.parse(inner);
      return args && typeof args === 'object' ? { ...action, ...args } : null;
    } catch {
      return null;
    }
  }
  // Positional form: name(down) -> first schema property; name(url=…) pairs.
  // Values may contain escaped quotes (type("target: \"calc\"", "2+2")).
  const schema = toProviderTools().find((tool) => (tool.function?.name || tool.name) === name);
  const props = Object.keys(schema?.function?.parameters?.properties || schema?.parameters?.properties || {});
  const unescape = (v) => String(v ?? '').replace(/\\(.)/g, '$1');
  const pairs = [...inner.matchAll(/([a-zA-Z_][\w]*)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^,]+))/g)]
    .filter((p) => props.includes(p[1]));
  if (pairs.length) {
    for (const p of pairs) {
      const value = unescape(p[2] ?? p[3] ?? p[4] ?? '').trim();
      action[p[1]] = p[1] === 'index' ? Number(value) : value;
    }
    return action;
  }
  const quoted = [...inner.matchAll(/"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'/g)]
    .map((m) => unescape(m[1] ?? m[2] ?? ''));
  if (quoted.length && props.length) {
    quoted.slice(0, props.length).forEach((value, i) => {
      action[props[i]] = props[i] === 'index' ? Number(value) : value;
    });
    return action;
  }
  const first = inner.replace(/^["']|["']$/g, '').trim();
  // A bare value only makes sense as the tool's first declared property.
  if (!first || !props.length) return null;
  action[props[0]] = first;
  return action;
}

function toolCallToDecision(call) {
  if (call.name === 'done') {
    return { decision: 'done', message: String(call.args?.message || 'Task complete.').slice(0, 600) };
  }
  return {
    decision: 'act',
    action: { action: call.name, ...(call.args && typeof call.args === 'object' ? call.args : {}) },
    reason: String(call.args?.reason || '').slice(0, 300),
  };
}

// Some local models print a tool call as JSON text instead of using native
// tool_calls: {"name":"search","arguments":{"query":"..."}} (possibly inside
// <tool_call> tags or a code fence). Those must execute like a real call, not
// be shown to the user as the final answer. Only known tool names qualify.
function parseToolCallJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = extractJson(raw);
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) parsed = parsed[0];
  if (!parsed || typeof parsed !== 'object') return null;
  if (Array.isArray(parsed.tool_calls) && parsed.tool_calls[0]) parsed = parsed.tool_calls[0];
  const fn = parsed.function && typeof parsed.function === 'object' ? parsed.function : null;
  let name = String(parsed.name || parsed.tool || fn?.name || '').trim();
  let args = parsed.arguments ?? parsed.args ?? parsed.parameters ?? fn?.arguments ?? fn?.args;
  // Also recognize the decision-protocol shape {"action":"click","target":"…"}
  // printed as text: execute it instead of showing raw JSON as the answer.
  if (!name && typeof parsed.action === 'string') {
    name = parsed.action.trim();
    const rest = { ...parsed };
    delete rest.action;
    const nested = rest.arguments && typeof rest.arguments === 'object' ? rest.arguments : null;
    delete rest.arguments;
    delete rest.args;
    args = nested ? { ...rest, ...nested } : rest;
  }
  if (!name) return null;
  const known = new Set(toProviderTools().map((tool) => tool.function?.name || tool.name));
  if (!known.has(name)) return null;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { args = {}; }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
  return { name, args };
}

function parsedToDecision(parsed) {
  if (parsed && typeof parsed === 'object') {
    if (parsed.decision === 'done') {
      return { decision: 'done', message: String(parsed.message || 'Task complete.').slice(0, 600) };
    }
    const action = parsed.action || (Array.isArray(parsed.actions) ? parsed.actions[0] : null);
    if (action && typeof action === 'object' && !Array.isArray(action)) {
      // Models sometimes nest the tool arguments under "arguments"/"args"
      // ({action:"search", arguments:{query:…}}) — unwrap so the validator
      // sees the real fields.
      const nested = action.arguments && typeof action.arguments === 'object' && !Array.isArray(action.arguments)
        ? action.arguments
        : (action.args && typeof action.args === 'object' && !Array.isArray(action.args) ? action.args : null);
      const merged = nested ? { ...action, ...nested } : { ...action };
      delete merged.arguments;
      delete merged.args;
      return { decision: 'act', action: merged, reason: String(parsed.reason || '').slice(0, 300) };
    }
  }
  return null;
}

// Recover a decision from raw model text in ANY shape it was printed:
// native-style tool-call JSON, decision-protocol JSON, or a textual call
// like scroll(direction="down"). Used by fallbacks that would otherwise
// show raw JSON to the user as the final answer.
function textToDecision(text) {
  const call = parseToolCallJson(text);
  if (call) return toolCallToDecision(call);
  try {
    const decision = parsedToDecision(extractJson(text));
    if (decision) return decision;
  } catch {
    // Not JSON — try the textual call shape below.
  }
  const echo = parseToolEcho(text);
  if (echo) return { decision: 'act', action: echo, reason: '' };
  // Multi-line answers ("type(...)\npressKey(...)"): recover the first call.
  for (const line of String(text || '').split(/\r?\n/)) {
    const lineEcho = parseToolEcho(line);
    if (lineEcho) return { decision: 'act', action: lineEcho, reason: '' };
  }
  return null;
}

function toolCallsToDecision(calls) {
  // Some providers promise parallel tool calls; the browser protocol is strictly
  // one action at a time, so only the first call is executed. The assistant
  // message echoing these calls is supplied by the caller.
  return toolCallToDecision(calls[0]);
}

// opts.conversational (default true): when the model answers with prose, that
// prose is returned as { kind: 'reply' } instead of being forced through a
// JSON decision retry. Task automation (agentEngine) opts out so it keeps the
// strict act-or-done protocol.
async function decideNextAction(messages, { config = loadConfig(), shouldStop = () => false, useTools = true, conversational = true } = {}) {
  const tools = useTools ? toProviderTools() : null;
  let result = null;

  if (tools) {
    try {
      result = await chatWithProvider(messages, { config, timeoutMs: config.planTimeoutMs, shouldStop, json: false, tools });
    } catch (error) {
      // Some OpenAI-compatible servers reject the tools parameter — retry in JSON mode below.
      if (!/tool/i.test(error.message)) throw error;
      result = null;
    }
    const call = result?.toolCalls?.[0];
    if (call?.name) {
      const decision = toolCallsToDecision(result.toolCalls);
      decision.calls = result.toolCalls;
      return decision;
    }
    // A prose answer with no tool call is a normal conversational reply.
    if (conversational && result?.text && result.text.trim()) {
      const text = result.text.trim();
      // Models (qwen2.5 under Ollama especially) often emit the call as TEXT
      // instead of a native tool_call: {"name":"search","arguments":{...}} or
      // "scroll(direction=\"down\")". Treat either as the call meant.
      const textCall = parseToolCallJson(text);
      if (textCall) return toolCallToDecision(textCall);
      const echo = parseToolEcho(text);
      if (echo) return { decision: 'act', action: echo, reason: '' };
      const looksLikeProtocol = /^\s*\{/.test(text) && (text.includes('"action"') || text.includes('"decisions"') || text.includes('"decision"'));
      if (!looksLikeProtocol) {
        // JSON-protocol action wrapped in a fence or one line of prose.
        try {
          const decision = parsedToDecision(extractJson(text));
          if (decision) return decision;
        } catch {
          // Plain conversational reply.
        }
        return { kind: 'reply', message: text };
      }
    }
  }

  // The model answered with text (or nothing). Try to parse a JSON decision
  // directly from it first — this is the common case for JSON-only servers.
  if (result?.text) {
    const textCall = parseToolCallJson(result.text);
    if (textCall) return toolCallToDecision(textCall);
    try {
      const decision = parsedToDecision(extractJson(result.text));
      if (decision) return decision;
    } catch {
      // Not parseable — fall through to a single strict-JSON request below.
    }
  }

  // Exactly one fallback request in strict JSON mode. (Previously this path
  // could fire twice on prose answers, doubling latency on local models.)
  const retry = await chatWithProvider(messages, { config, timeoutMs: config.planTimeoutMs, shouldStop, json: true });
  const retryCall = parseToolCallJson(retry.text);
  if (retryCall) return toolCallToDecision(retryCall);
  const decision = parsedToDecision(extractJson(retry.text));
  if (decision) return decision;
  throw new Error('The AI returned an unexpected decision format.');
}

// A plain conversational reply. Used as the fallback when a model cannot
// follow the tool protocol, and after a tool round whenever the model stayed
// silent.
async function chatReply(transcript, { history = [], message, config = loadConfig(), memory = [], shouldStop = () => false } = {}) {
  const { buildChatMessages } = require('./promptManager');
  const messages = buildChatMessages({ history, message, config, memory, toolDescriptions: true });
  for (const extra of transcript || []) messages.push(extra);
  const { text } = await chatWithProvider(messages, { config, timeoutMs: config.planTimeoutMs, shouldStop, json: false });
  return String(text || '').trim();
}

// ---- Delegated choices ("play a song as you like") -----------------------
// The user delegates the choice to Neo. Searching that meta-instruction
// literally returns random noise, and the full tool loop is too slow/erratic
// for a single "pick something and play it" decision. Ask the model for one
// concrete suggestion, then let the deterministic YouTube path search/open it.
// If the provider is slow or unavailable, a well-known song keeps the request
// useful instead of failing.
const FALLBACK_SONG_CHOICES = [
  'Shape of You Ed Sheeran',
  'Blinding Lights The Weeknd',
  'Despacito Luis Fonsi',
  'Levitating Dua Lipa',
  'Uptown Funk Mark Ronson',
];
const FALLBACK_VIDEO_CHOICES = [
  'funny cat videos',
  'NASA earth from space',
  'amazing magic tricks',
];
const META_CHOICE_QUERY = /\b(?:as\s+(?:you|u)\s+(?:like|want|prefer|choose|pick|feel\s+like)|of\s+your\s+(?:choice|choosing|liking)|your\s+(?:own\s+)?(?:choice|favorite|favourite|pick)|(?:whatever|anything|something)\s+(?:you|u)\s+(?:like|want|prefer|choose|pick))\b/i;
const GENERIC_MEDIA_QUERY = /^(?:(?:a|an|some|any|random|whatever)\s+)?(?:songs?|music|tunes?|tracks?|videos?|movies?|clips?|one|something|anything|whatever)$/i;

// Turn a model answer ("I'd pick 'Shape of You' by Ed Sheeran.") into a clean
// search query, or '' when it repeated the user's meta-instruction instead of
// making a concrete choice.
function sanitizePickedQuery(value) {
  let text = String(value || '').trim();
  if (!text) return '';
  text = text.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/i, '').trim();
  text = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      text = String(parsed.query || parsed.search_query || parsed.title || parsed.answer || '');
    }
  } catch { /* plain text */ }
  text = text.replace(/^(?:query|search\s+query|youtube\s+search|search|song|suggestion|answer)\s*:\s*/i, '').trim();
  const quoted = /["\u201c\u201d]([^"\u201c\u201d]{2,80})["\u201c\u201d]/.exec(text)
    || /(?:^|\s)'([^']{2,80})'(?=\s|$|[.,!?])/.exec(text);
  if (quoted) {
    text = quoted[1];
  } else {
    text = text
      .replace(/^(?:sure[!,.]*\s*)?(?:i(?:'d| would)?\s*(?:pick|choose|play|suggest|recommend)|let'?s\s+play|how\s+about|try)\s+/i, '')
      .trim();
  }
  text = text.replace(/^\s*[-*\u2022\d.)]+\s*/, '').replace(/\s+/g, ' ').replace(/[\s.!?,;:]+$/, '').trim();
  text = text.replace(/\s+(?:on\s+)?youtube\.?$/i, '').trim();
  if (!text || text.length > 80 || text.split(/\s+/).length > 12) return '';
  if (META_CHOICE_QUERY.test(text) || GENERIC_MEDIA_QUERY.test(text)) return '';
  return text;
}

function fallbackSearchQuery(message, history = [], memory = []) {
  const wantsMusic = /\b(song|songs|music|tune|tunes|track|tracks|sing|singer|playlist|melody)\b/i.test(String(message || ''));
  const pool = wantsMusic ? FALLBACK_SONG_CHOICES : FALLBACK_VIDEO_CHOICES;
  const context = [
    ...(Array.isArray(history) ? history : []).map((entry) => String(entry?.text || '')),
    ...(Array.isArray(memory) ? memory : []).map((task) => `${task?.command || ''} ${task?.title || ''}`),
  ].join(' ').toLowerCase();
  return pool.find((item) => !context.includes(item.toLowerCase().split(' ')[0])) || pool[0];
}

async function pickSearchQuery({
  message,
  history = [],
  memory = [],
  config = loadConfig(),
  shouldStop = () => false,
  timeoutMs = null,
} = {}) {
  const system = `You choose a concrete search query for NEO, a browser assistant.

The user delegated the choice to you (for example "play a song as you like" or "play something on YouTube"). Pick something specific they are likely to enjoy.
Rules:
- Reply ONLY with valid JSON: {"query":"..."}.
- Never repeat the user's meta-instruction ("a song as you like", "something", "anything", "whatever") as the query.
- For music/song requests choose ONE specific, widely-known song title with the artist (e.g. "Shape of You Ed Sheeran").
- For other video requests choose ONE specific, well-known topic or title.
- Keep the query 1-8 words, without the word YouTube and without quotes or explanations.
- Use recent conversation or recent tasks only when they clearly show the user's taste.`;
  const recentConversation = (Array.isArray(history) ? history : [])
    .slice(-6)
    .map((entry) => ({
      role: entry?.role === 'assistant' ? 'assistant' : 'user',
      text: String(entry?.text || '').slice(0, 300),
    }))
    .filter((entry) => entry.text);
  const recentTasks = (Array.isArray(memory) ? memory : [])
    .slice(0, 5)
    .map((task) => ({
      command: String(task?.command || '').slice(0, 200),
      result: String(task?.title || '').slice(0, 120),
    }))
    .filter((task) => task.command);
  const user = JSON.stringify({
    request: String(message || '').slice(0, 500),
    recentConversation,
    recentTasks,
  });
  const limit = Math.max(5000, Math.min(Number(timeoutMs) || 25000, Number(config.answerTimeoutMs) || 45000));
  try {
    const { text } = await chatWithProvider(
      [{ role: 'system', content: system }, { role: 'user', content: user }],
      { config, timeoutMs: limit, shouldStop, json: true }
    );
    let candidate = '';
    try {
      const parsed = extractJson(text);
      if (parsed && typeof parsed === 'object') {
        candidate = parsed.query || parsed.search_query || parsed.title || parsed.answer || '';
      }
    } catch { /* fall back to raw text */ }
    if (!candidate) candidate = text;
    const query = sanitizePickedQuery(candidate);
    if (query) return { query, source: 'model' };
  } catch (error) {
    if (shouldStop()) throw error;
    console.warn(`[neo] could not ask the model to pick a search query (${error.message}); using a sensible fallback.`);
  }
  return { query: fallbackSearchQuery(message, history, memory), source: 'fallback' };
}

async function finalizeResponse(command, context, { config = loadConfig(), shouldStop = () => false } = {}) {
  if (shouldStop()) throw new Error('Stopped by user.');
  const completed = context.completed !== false;
  const system = finalReportPrompt({ completed });
  const user = JSON.stringify({
    command,
    completed,
    ...(context.finalMessage ? { agentStatus: context.finalMessage } : {}),
    steps: context.steps || [],
    executionLog: (context.log || []).slice(0, 20),
    title: context.title || '',
    url: context.url || '',
    pageText: (context.excerpt || '').slice(0, 1500),
    links: (context.links || []).slice(0, 6),
  });
  const { text } = await chatWithProvider(
    [{ role: 'system', content: system }, { role: 'user', content: user }],
    { config, timeoutMs: config.answerTimeoutMs, shouldStop, json: false }
  );
  return text;
}

<<<<<<< HEAD
async function testConnection({ config = loadConfig(), overrides = null, timeoutMs = 20000 } = {}) {
=======
// ---- Grounded answers about the current page ------------------------------
// The model may answer questions about the open page, but ONLY from the page
// text we actually extracted. When the model is unavailable, a deterministic
// extractive fallback answers directly from the title/headings/text (and says
// so honestly when the page does not mention the asked detail).
function clipPageText(text, max = 240) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space > max * 0.6 ? space : max).trim()}…`;
}

function pageSentences(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 25 && part.length <= 400);
}

function pageSummary(info) {
  const title = info.title || '';
  const host = pageHost(info.url);
  const headings = Array.isArray(info.headings) ? info.headings.filter(Boolean).slice(0, 4) : [];
  const sentences = pageSentences(info.text);
  const parts = [];
  if (title) parts.push(`${/^[.!?]/.test(title) ? '' : 'This page is '}"${clipPageText(title, 140)}"${host ? ` on ${host}` : ''}.`);
  else parts.push(host ? `This page is on ${host}.` : 'The open page has no readable title.');
  if (headings.length) parts.push(`Main headings: ${headings.map((h) => clipPageText(h, 80)).join('; ')}.`);
  if (sentences.length) parts.push(clipPageText(sentences.slice(0, 2).join(' '), 360));
  return parts.join(' ');
}

function pageHost(url) {
  try {
    return new URL(String(url || '')).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function extractivePageAnswer(question, page = {}) {
  const info = {
    url: String(page.url || ''),
    title: String(page.title || '').trim(),
    headings: Array.isArray(page.headings) ? page.headings.map((h) => String(h || '').trim()).filter(Boolean).slice(0, 12) : [],
    text: String(page.text || '').trim(),
  };
  const q = String(question || '').toLowerCase();
  const host = pageHost(info.url);
  const titleOrHost = info.title || host || info.url;
  const sentences = pageSentences(info.text);
  const inTitleOrHeadings = [info.title, ...info.headings].filter(Boolean);
  const NEGATION_BEFORE = /\b(?:no|not|without|never|neither|nor|isn't|aren't|doesn't|don't|didn't|wasn't|weren't|can't|cannot)\b[^.!?;]{0,40}$/i;
  const positiveMatch = (sentence, re) => {
    const flags = re.flags.includes('i') ? re.flags : `${re.flags}i`;
    const global = new RegExp(re.source, flags.includes('g') ? flags : `${flags}g`);
    let match;
    while ((match = global.exec(sentence)) !== null) {
      const before = sentence.slice(Math.max(0, match.index - 52), match.index);
      if (!NEGATION_BEFORE.test(before)) return true;
      if (!match[0].length) global.lastIndex += 1;
    }
    return false;
  };
  const findMatch = (re) => {
    const fromText = sentences.find((sentence) => positiveMatch(sentence, re));
    if (fromText) return { quote: fromText, source: 'text' };
    const fromHead = inTitleOrHeadings.find((part) => positiveMatch(part, re));
    if (fromHead) return { quote: fromHead, source: 'heading' };
    return null;
  };
  const opening = () => {
    const bits = [];
    const lead = sentences[0] ? clipPageText(sentences[0], 260) : '';
    if (lead) bits.push(lead);
    const headings = info.headings.slice(0, 4);
    if (headings.length) bits.push(`Headings: ${headings.map((h) => clipPageText(h, 70)).join('; ')}.`);
    if (!bits.length && info.title) bits.push(`Title: "${clipPageText(info.title, 140)}".`);
    return bits.join(' ');
  };

  // Summaries / page contents (checked before identity so "what is this page
  // about" gets a summary instead of only "You are on …").
  if (/\b(?:summar|summary|overview)\b/.test(q)
    || /\bwhat\s+does\s+this\s+(?:page|website|site|webpage)\s+(?:say|contain|talk\s+about|show)\b/.test(q)
    || /\bwhat(?:'s| is)\s+this\s+(?:page|website|site)\s+about\b/.test(q)) {
    return pageSummary(info);
  }

  // Location / identity questions.
  if (/\b(?:where\s+am\s+i|what\s+(?:website|site)\s+(?:is\s+this|am\s+i\s+on)|what\s+page\s+am\s+i\s+on)\b/.test(q)
    || /\bwhat\s+is\s+this\s+(?:website|web\s*site|site|page|webpage)\b/.test(q)) {
    const intro = `You are on "${clipPageText(titleOrHost, 140)}"${host ? ` (${host})` : ''}${info.url ? ` — ${info.url}` : ''}.`;
    const extra = opening();
    return extra && !/\b(?:about|summar)/.test(q) ? `${intro} ${extra}` : intro;
  }

  // Beginner suitability (only the page's own wording counts).
  if (/\b(?:beginner|beginners|beginner[-\s]?friendly)\b/.test(q)) {
    const match = findMatch(/\b(?:beginner|beginners|beginner[-\s]?friendly|basics|introductory|introduction|getting\s+started|start\s+here|from\s+scratch|no\s+experience|new\s+to)\b/i);
    if (match) {
      return `${match.source === 'text' ? 'The page says' : 'The page mentions'}: "${clipPageText(match.quote, 260)}".`;
    }
    return `The page does not explicitly say whether it is suitable for beginners.${opening() ? ` It shows: ${opening()}` : ''}`;
  }

  // Free / paid / pricing questions.
  if (/\b(?:free|cost|costs|price|pricing|paid|subscription|expensive)\b/.test(q)) {
    const free = findMatch(/\bfree\b|\bno\s+cost\b|\bopen[-\s]?source\b|\bfree\s+tier\b|\btrial\b/i);
    const paid = findMatch(/\$\s?\d|\bprice|pricing|\bpaid\b|\bsubscription\b|\bper\s+month\b|\/\s?mo\b|\bbilling\b|\bpremium\b/i);
    if (free && paid) return `The page mentions both: "${clipPageText(free.quote, 220)}" and "${clipPageText(paid.quote, 220)}".`;
    if (free) return `The page says: "${clipPageText(free.quote, 260)}".`;
    if (paid) return `The page mentions pricing/paid terms: "${clipPageText(paid.quote, 260)}".`;
    return 'The page does not mention whether it is free or paid.';
  }

  // Quality / trust / "is it good".
  if (/\b(?:good|better|worth|safe|legit|reliable|trustworthy|recommended)\b/.test(q)) {
    const match = findMatch(/\b(?:rating|rated|reviews?|trusted|secure|safe|recommended|award|testimonial|certified)\b/i);
    if (match) return `The page mentions: "${clipPageText(match.quote, 260)}". I can't judge beyond what the page says.`;
    return `The page does not give a clear quality or trust verdict.${opening() ? ` What it shows: ${opening()}` : ''}`;
  }

  return pageSummary(info);
}

function sanitizePageAnswer(value) {
  let text = String(value || '').trim();
  if (!text) return '';
  text = text.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/i, '').trim();
  text = text.replace(/^(?:answer|response)\s*:\s*/i, '').trim();
  if (!text || /^[\[{]/.test(text)) return '';
  return text.slice(0, 1200);
}

async function answerFromPage({
  question,
  page,
  config = loadConfig(),
  shouldStop = () => false,
  timeoutMs = null,
} = {}) {
  const observed = {
    url: String(page?.url || ''),
    title: String(page?.title || ''),
    headings: (Array.isArray(page?.headings) ? page.headings : []).slice(0, 12).map((h) => String(h || '').slice(0, 120)),
    text: String(page?.text || '').slice(0, 6000),
  };
  const fallback = extractivePageAnswer(question, observed);
  if (observed.text.trim().length < 20) return { answer: fallback, source: 'fallback' };
  const limit = Math.max(6000, Math.min(Number(timeoutMs) || Number(config.answerTimeoutMs) || 30000, 45000));
  try {
    const { text } = await chatWithProvider(
      [
        { role: 'system', content: pageAnswerSystemPrompt() },
        {
          role: 'user',
          content: JSON.stringify({
            question: String(question || ''),
            page: {
              url: observed.url,
              title: observed.title,
              headings: observed.headings,
              text: observed.text.slice(0, 5000),
            },
          }),
        },
      ],
      { config, timeoutMs: limit, shouldStop, json: false }
    );
    const answer = sanitizePageAnswer(text);
    if (answer) return { answer, source: 'model' };
  } catch (error) {
    if (shouldStop()) throw error;
    console.warn(`[neo] page answer model failed (${error.message}); using extractive fallback.`);
  }
  return { answer: fallback, source: 'fallback' };
}

async function testConnection({ config = loadConfig(), overrides = null, timeoutMs = 6000 } = {}) {
>>>>>>> c2a1c7e27eb6e58948872990d9b9aaf357ba2a19
  if (typeof fetch !== 'function') throw new Error('Node 18+ is required for the AI client.');
  const effective = overrides ? mergeConfig(config, overrides) : config;
  const providerId = PROVIDERS[effective.provider] ? effective.provider : 'ollama';
  const meta = PROVIDERS[providerId];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const models = await testWithProvider(providerId, { config: effective, apiKey: resolveApiKey(effective, providerId).key, signal: controller.signal });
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
  // Full runtime config (includes saved keys) — backend-only, never send to the UI.
  getRuntimeConfig: () => loadConfig(),
  saveConfig,
  planCommand,
  replanCommand,
  decideNextAction,
  parseToolCallJson,
  textToDecision,
  pickSearchQuery,
  sanitizePickedQuery,
  fallbackSearchQuery,
  chatReply,
  answerFromPage,
  extractivePageAnswer,
  finalizeResponse,
  testConnection,
  extractJson,
};
