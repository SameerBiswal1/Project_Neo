// Phase 3 — AI client for Neo.
// First provider: a local Ollama server running qwen2.5:7b.
// The model only produces an action plan; aiPlan.js validates it before anything runs.
const fs = require('fs');
const path = require('path');
const { validatePlan } = require('./aiPlan');
const { SITES } = require('./controller');

const CONFIG_FILE = path.join(__dirname, 'neo-ai-config.json');

const DEFAULTS = Object.freeze({
  provider: 'ollama',
  baseUrl: process.env.NEO_AI_BASE_URL || 'http://localhost:11434',
  model: process.env.NEO_AI_MODEL || 'qwen2.5:7b',
  planTimeoutMs: 90000,
  answerTimeoutMs: 45000,
  maxActions: 10,
  actionTimeoutMs: 25000,
  retries: 1,
});

const NUMERIC_LIMITS = Object.freeze({
  planTimeoutMs: [5000, 300000],
  answerTimeoutMs: [5000, 180000],
  maxActions: [1, 20],
  actionTimeoutMs: [2000, 120000],
  retries: [0, 3],
});

function sanitizePatch(patch) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;

  if (typeof patch.provider === 'string' && patch.provider.trim() === 'ollama') out.provider = 'ollama';

  if (typeof patch.baseUrl === 'string') {
    let url = patch.baseUrl.trim().replace(/\/+$/, '');
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') out.baseUrl = url;
    } catch {
      // Ignore an invalid URL rather than breaking the saved config.
    }
  }

  if (typeof patch.model === 'string') {
    const model = patch.model.trim();
    if (model && model.length <= 120) out.model = model;
  }

  for (const [key, [min, max]] of Object.entries(NUMERIC_LIMITS)) {
    if (patch[key] !== undefined && patch[key] !== null) {
      const value = Number(patch[key]);
      if (Number.isFinite(value)) out[key] = Math.round(Math.min(max, Math.max(min, value)));
    }
  }
  return out;
}

function loadConfig() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {};
  } catch {
    // No config file yet: use defaults.
  }
  const env = {};
  if (process.env.NEO_AI_BASE_URL) env.baseUrl = process.env.NEO_AI_BASE_URL;
  if (process.env.NEO_AI_MODEL) env.model = process.env.NEO_AI_MODEL;
  return { ...DEFAULTS, ...env, ...sanitizePatch(saved) };
}

function publicConfig(config = loadConfig()) {
  return { ...config };
}

function saveConfig(patch) {
  const next = { ...loadConfig(), ...sanitizePatch(patch) };
  fs.writeFileSync(CONFIG_FILE, `${JSON.stringify(next, null, 2)}\n`);
  return publicConfig(next);
}

function extractJson(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;

  try {
    return JSON.parse(candidate);
  } catch {
    // Some local models add a sentence around the JSON; pull out the object/array.
  }

  const starts = ['{', '['].map((ch) => candidate.indexOf(ch)).filter((i) => i >= 0);
  if (starts.length === 0) throw new Error('The AI did not return JSON.');
  const start = Math.min(...starts);
  const open = candidate[start];
  const close = open === '{' ? '}' : ']';
  const end = candidate.lastIndexOf(close);
  if (end <= start) throw new Error('The AI returned incomplete JSON.');
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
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
    if (shouldStop && shouldStop()) {
      reason = 'Stopped by user.';
      controller.abort();
    }
  }, 200);
  return {
    signal: controller.signal,
    stop() { clearTimeout(timer); clearInterval(watcher); },
    get reason() { return reason; },
  };
}

async function ollamaChat(messages, { config = loadConfig(), timeoutMs = 60000, shouldStop = () => false, json = false } = {}) {
  if (typeof fetch !== 'function') throw new Error('Node 18+ is required for the local AI client.');
  if (shouldStop()) throw new Error('Stopped by user.');

  const context = requestContext(timeoutMs, shouldStop);
  try {
    const body = {
      model: config.model,
      stream: false,
      messages,
      options: { temperature: 0.1, num_predict: 1200 },
    };
    if (json) body.format = 'json';

    const response = await fetch(`${config.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: context.signal,
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      throw new Error(`Ollama returned ${response.status}: ${detail}`);
    }
    const data = await response.json();
    if (shouldStop()) throw new Error('Stopped by user.');
    return String(data.message?.content ?? data.response ?? '').trim();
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

async function planCommand(command, { config = loadConfig(), shouldStop = () => false } = {}) {
  const text = await ollamaChat(
    [
      { role: 'system', content: plannerPrompt(config) },
      { role: 'user', content: String(command) },
    ],
    { config, timeoutMs: config.planTimeoutMs, shouldStop, json: true }
  );
  const parsed = extractJson(text);
  const raw = Array.isArray(parsed) ? parsed : parsed?.actions;
  const actions = validatePlan(raw, config);
  return { actions, raw: text };
}

async function finalizeResponse(command, context, { config = loadConfig(), shouldStop = () => false } = {}) {
  if (shouldStop()) throw new Error('Stopped by user.');
  const system = `You are Neo, a browser assistant. Write a short final report (2-4 sentences, plain text only, no markdown headings) of what was actually done. If useful links are provided, mention the most relevant ones by their page title. Do not claim anything that is not in the context.`;
  const user = JSON.stringify({
    command,
    steps: context.steps || [],
    title: context.title || '',
    url: context.url || '',
    pageText: (context.excerpt || '').slice(0, 1500),
    links: (context.links || []).slice(0, 6),
  });
  const answer = await ollamaChat(
    [{ role: 'system', content: system }, { role: 'user', content: user }],
    { config, timeoutMs: config.answerTimeoutMs, shouldStop, json: false }
  );
  return answer;
}

async function testConnection({ config = loadConfig(), timeoutMs = 6000 } = {}) {
  if (typeof fetch !== 'function') throw new Error('Node 18+ is required for the local AI client.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${config.baseUrl}/api/tags`, { signal: controller.signal });
    if (!response.ok) throw new Error(`Ollama returned ${response.status}.`);
    const data = await response.json();
    const models = (data.models || []).map((model) => model.name || model.model).filter(Boolean);
    return { ok: true, models, config: publicConfig(config) };
  } catch (error) {
    if (error.name === 'AbortError') throw new Error(`Could not reach Ollama at ${config.baseUrl} in time.`);
    throw new Error(`Could not reach Ollama at ${config.baseUrl}: ${error.message}`);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  getConfig: () => publicConfig(loadConfig()),
  saveConfig,
  planCommand,
  finalizeResponse,
  testConnection,
  extractJson,
};
