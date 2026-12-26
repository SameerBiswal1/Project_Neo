// Lightweight local conversation context for follow-up understanding.
//
// A chat can continue across messages ("search X on google" → "open the second
// one" → "make it five instead"). The model prompt only carries plain text
// history, which is not enough for deterministic follow-up handling: we need
// the last search results, the current site/topic, the previous URL and any
// pending clarification. Everything here is a small local JSON file keyed by
// the UI's chat id (never a database), and it is safe to delete at any time.
const fs = require('fs');
const path = require('path');

const DEFAULT_CONVERSATION = 'default';
const MAX_CONVERSATIONS = 30;
const MAX_MESSAGES = 6;
const MAX_RESULTS = 10;

function contextFile() {
  return process.env.NEO_CONVERSATION_CONTEXT_FILE || path.join(__dirname, 'neo-conversation-context.json');
}

function normalizeConversationId(value) {
  const raw = String(value || '').trim();
  if (!raw) return DEFAULT_CONVERSATION;
  const clean = raw.replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 80);
  return clean || DEFAULT_CONVERSATION;
}

function clip(value, max = 400) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanUrl(value) {
  const url = String(value || '').trim();
  if (!/^https?:\/\//i.test(url)) return '';
  return url.slice(0, 600);
}

function normalizeResults(list) {
  return (Array.isArray(list) ? list : [])
    .map((item, index) => ({
      index: Number(item?.index) || index + 1,
      title: clip(item?.title, 180),
      url: cleanUrl(item?.url),
      ...(item?.snippet ? { snippet: clip(item.snippet, 220) } : {}),
    }))
    .filter((item) => item.title && item.url)
    .slice(0, MAX_RESULTS)
    .map((item, index) => ({ ...item, index: index + 1 }));
}

function normalizePending(value) {
  if (!value || typeof value !== 'object') return null;
  const kind = clip(value.kind, 40);
  if (!kind) return null;
  return {
    kind,
    instructions: clip(value.instructions, 400),
    topic: clip(value.topic, 220),
    site: clip(value.site, 80),
    mode: clip(value.mode, 40),
    ordinal: Number.isFinite(Number(value.ordinal)) ? Number(value.ordinal) : null,
    requestedCount: Number.isFinite(Number(value.requestedCount)) ? Number(value.requestedCount) : null,
  };
}

function emptyContext(conversationId = DEFAULT_CONVERSATION) {
  return {
    conversationId: normalizeConversationId(conversationId),
    previousUserMessages: [],
    previousAssistantResponses: [],
    currentTaskObjective: '',
    lastExecutedAction: null,
    lastBrowserUrl: '',
    lastBrowserTitle: '',
    previousBrowserUrl: '',
    lastSearch: null,
    previousSearchResults: [],
    importantEntities: {},
    pendingInstructions: '',
    clarificationQuestion: '',
    clarificationAnswered: false,
    pending: null,
    taskCompletionStatus: 'idle',
    contextSummary: '',
    updatedAt: 0,
  };
}

function normalizeEntities(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!/^[a-z][a-zA-Z0-9_]{0,30}$/.test(key)) continue;
    if (raw === null || raw === undefined || raw === '') continue;
    if (typeof raw === 'number') out[key] = Number.isFinite(raw) ? raw : 0;
    else if (typeof raw === 'boolean') out[key] = raw;
    else out[key] = clip(raw, 220);
  }
  return out;
}

function normalizeContext(raw, conversationId) {
  const base = emptyContext(conversationId || raw?.conversationId);
  if (!raw || typeof raw !== 'object') return base;
  const search = raw.lastSearch && typeof raw.lastSearch === 'object' ? {
    query: clip(raw.lastSearch.query, 220),
    site: clip(raw.lastSearch.site, 80),
    url: cleanUrl(raw.lastSearch.url),
    count: Number(raw.lastSearch.count) || 0,
    at: Number(raw.lastSearch.at) || 0,
  } : null;
  return {
    ...base,
    previousUserMessages: (Array.isArray(raw.previousUserMessages) ? raw.previousUserMessages : [])
      .filter((v) => typeof v === 'string' && v.trim()).map((v) => clip(v, 400)).slice(-MAX_MESSAGES),
    previousAssistantResponses: (Array.isArray(raw.previousAssistantResponses) ? raw.previousAssistantResponses : [])
      .filter((v) => typeof v === 'string' && v.trim()).map((v) => clip(v, 400)).slice(-MAX_MESSAGES),
    currentTaskObjective: clip(raw.currentTaskObjective, 400),
    lastExecutedAction: raw.lastExecutedAction && typeof raw.lastExecutedAction === 'object' ? raw.lastExecutedAction : null,
    lastBrowserUrl: cleanUrl(raw.lastBrowserUrl),
    lastBrowserTitle: clip(raw.lastBrowserTitle, 200),
    previousBrowserUrl: cleanUrl(raw.previousBrowserUrl),
    lastSearch: search && (search.query || search.site) ? search : null,
    previousSearchResults: normalizeResults(raw.previousSearchResults),
    importantEntities: normalizeEntities(raw.importantEntities),
    pendingInstructions: clip(raw.pendingInstructions, 400),
    clarificationQuestion: clip(raw.clarificationQuestion, 300),
    clarificationAnswered: Boolean(raw.clarificationAnswered),
    pending: normalizePending(raw.pending),
    taskCompletionStatus: clip(raw.taskCompletionStatus, 30) || 'idle',
    contextSummary: clip(raw.contextSummary, 1800),
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

function loadStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(contextFile(), 'utf8'));
    const map = parsed && typeof parsed === 'object' ? parsed.conversations : null;
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  } catch {
    return {};
  }
}

function saveStore(store) {
  const entries = Object.entries(store)
    .filter(([, value]) => value && typeof value === 'object')
    .sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0))
    .slice(0, MAX_CONVERSATIONS);
  const payload = { version: 1, conversations: Object.fromEntries(entries) };
  try {
    const file = contextFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
  } catch {
    // Context is an enhancement; a read-only folder must never break a reply.
  }
}

function loadContext(conversationId = DEFAULT_CONVERSATION, history = []) {
  const id = normalizeConversationId(conversationId);
  const store = loadStore();
  if (store[id]) return normalizeContext(store[id], id);
  const ctx = emptyContext(id);
  const entries = (Array.isArray(history) ? history : [])
    .filter((entry) => entry && (entry.role === 'user' || entry.role === 'assistant') && typeof entry.text === 'string')
    .map((entry) => ({ role: entry.role, text: clip(entry.text, 400) }))
    .filter((entry) => entry.text);
  if (entries.length) {
    ctx.previousUserMessages = entries.filter((e) => e.role === 'user').map((e) => e.text).slice(-MAX_MESSAGES);
    ctx.previousAssistantResponses = entries.filter((e) => e.role === 'assistant').map((e) => e.text).slice(-MAX_MESSAGES);
  }
  return ctx;
}

function saveContext(ctx) {
  const id = normalizeConversationId(ctx?.conversationId);
  const next = normalizeContext(ctx, id);
  next.contextSummary = buildContextSummary(next);
  next.updatedAt = Date.now();
  if (ctx && typeof ctx === 'object') {
    Object.assign(ctx, next);
  }
  const store = loadStore();
  store[id] = next;
  saveStore(store);
  return next;
}

function buildContextSummary(ctx) {
  const parts = [];
  if (ctx.currentTaskObjective) {
    parts.push(`Current objective: ${ctx.currentTaskObjective} (${ctx.taskCompletionStatus || 'idle'})`);
  }
  if (ctx.lastBrowserUrl && ctx.lastBrowserUrl !== 'about:blank') {
    parts.push(`Browser page: ${ctx.lastBrowserTitle ? `${ctx.lastBrowserTitle} ` : ''}(${ctx.lastBrowserUrl})`);
  }
  if (ctx.previousBrowserUrl && ctx.previousBrowserUrl !== ctx.lastBrowserUrl) {
    parts.push(`Previous website: ${ctx.previousBrowserUrl}`);
  }
  if (ctx.lastExecutedAction) {
    parts.push(`Last action: ${JSON.stringify(ctx.lastExecutedAction)}`);
  }
  const entities = Object.entries(ctx.importantEntities || {}).filter(([, v]) => v !== null && v !== '' && v !== undefined);
  if (entities.length) parts.push(`Entities: ${entities.map(([k, v]) => `${k}=${String(v)}`).join(', ')}`);
  if (ctx.lastSearch && (ctx.lastSearch.query || ctx.lastSearch.site)) {
    parts.push(`Last search: "${ctx.lastSearch.query || ''}"${ctx.lastSearch.site ? ` on ${ctx.lastSearch.site}` : ''} (${ctx.lastSearch.count || 0} results captured)`);
  }
  if (ctx.previousSearchResults.length) {
    const preview = ctx.previousSearchResults.slice(0, 5).map((r) => `[${r.index}] ${r.title}`).join(' | ');
    parts.push(`Recent search results (${ctx.previousSearchResults.length}): ${preview}`);
  }
  if (ctx.clarificationQuestion && !ctx.clarificationAnswered) {
    parts.push(`Pending clarification question: "${ctx.clarificationQuestion}"`);
  }
  return parts.join('\n').slice(0, 1600);
}

function summarizeAction(action) {
  if (!action || typeof action !== 'object') return null;
  const type = clip(action.type || action.action, 30);
  if (!type) return null;
  const out = { type };
  if (action.query) out.query = clip(action.query, 220);
  if (action.site) out.site = clip(action.site, 80);
  if (action.url || action.target && /^https?:\/\//i.test(action.target)) out.url = cleanUrl(action.url || action.target);
  if (action.target && !out.url) out.target = clip(action.target, 120);
  if (action.text) out.text = clip(action.text, 200);
  if (action.key) out.key = clip(action.key, 20);
  if (action.direction) out.direction = clip(action.direction, 20);
  if (action.index !== undefined && action.index !== null) out.index = Number(action.index) || 0;
  return out;
}

function updateContextAfterAction(ctx, patch = {}) {
  if (!ctx) return ctx;
  const {
    action = null,
    url = '',
    title = '',
    searchResults = null,
    objective = '',
    status = '',
    topic = '',
    activeSite = '',
    query = '',
    site = '',
    requestedCount = null,
    clearResults = false,
  } = patch;
  if (action) ctx.lastExecutedAction = summarizeAction(action);
  const nextUrl = cleanUrl(url);
  if (nextUrl) {
    if (ctx.lastBrowserUrl && ctx.lastBrowserUrl !== nextUrl) ctx.previousBrowserUrl = ctx.lastBrowserUrl;
    ctx.lastBrowserUrl = nextUrl;
    if (title) ctx.lastBrowserTitle = clip(title, 200);
  }
  if (clearResults) {
    ctx.previousSearchResults = [];
    ctx.lastSearch = null;
  }
  if (Array.isArray(searchResults)) {
    ctx.previousSearchResults = normalizeResults(searchResults);
  }
  const actionType = String(action?.type || action?.action || '').toLowerCase();
  const searchQuery = clip(query || (actionType === 'search' ? action.query : ''), 220);
  const searchSite = clip(site || (actionType === 'search' ? action.site : ''), 80);
  // Remember the site the user is working on (search or navigation), so a
  // later bare "search for X" stays on that site instead of the stale one.
  if (searchSite) setEntity(ctx, 'activeSite', searchSite);
  if (searchQuery || actionType === 'search') {
    ctx.lastSearch = {
      query: searchQuery || ctx.lastSearch?.query || '',
      site: searchSite || ctx.lastSearch?.site || '',
      url: nextUrl || ctx.lastBrowserUrl,
      count: ctx.previousSearchResults.length,
      at: Date.now(),
    };
    if (searchQuery) setEntity(ctx, 'topic', searchQuery);
  } else if (ctx.lastSearch && Array.isArray(searchResults)) {
    ctx.lastSearch.count = ctx.previousSearchResults.length;
  }
  if (topic) setEntity(ctx, 'topic', topic);
  if (activeSite) setEntity(ctx, 'activeSite', activeSite);
  if (requestedCount !== null && requestedCount !== undefined && Number.isFinite(Number(requestedCount))) {
    setEntity(ctx, 'requestedCount', Number(requestedCount));
  }
  if (objective) ctx.currentTaskObjective = clip(objective, 400);
  if (status) ctx.taskCompletionStatus = clip(status, 30);
  ctx.updatedAt = Date.now();
  return ctx;
}

function setEntity(ctx, key, value) {
  if (!ctx || !key) return;
  if (!ctx.importantEntities || typeof ctx.importantEntities !== 'object') ctx.importantEntities = {};
  if (value === null || value === undefined || value === '') delete ctx.importantEntities[key];
  else ctx.importantEntities[key] = typeof value === 'number' || typeof value === 'boolean' ? value : clip(value, 220);
}

function mergeEntities(ctx, patch = {}) {
  if (!ctx) return ctx;
  if (!ctx.importantEntities || typeof ctx.importantEntities !== 'object') ctx.importantEntities = {};
  for (const [key, value] of Object.entries(patch)) setEntity(ctx, key, value);
  return ctx;
}

function setPendingClarification(ctx, { question, kind, instructions = '', topic = '', site = '', mode = '', ordinal = null, requestedCount = null }) {
  ctx.clarificationQuestion = clip(question, 300);
  ctx.clarificationAnswered = false;
  ctx.pendingInstructions = clip(instructions, 400);
  ctx.pending = normalizePending({ kind, instructions, topic, site, mode, ordinal, requestedCount });
  return ctx;
}

function clearPendingClarification(ctx) {
  if (!ctx) return ctx;
  ctx.clarificationQuestion = '';
  ctx.clarificationAnswered = false;
  ctx.pendingInstructions = '';
  ctx.pending = null;
  return ctx;
}

function finishTurn(ctx, { message = '', answer = '' } = {}) {
  if (!ctx) return ctx;
  const user = clip(message, 400);
  const assistant = clip(answer, 400);
  if (user) ctx.previousUserMessages = [...(ctx.previousUserMessages || []), user].slice(-MAX_MESSAGES);
  if (assistant) ctx.previousAssistantResponses = [...(ctx.previousAssistantResponses || []), assistant].slice(-MAX_MESSAGES);
  ctx.updatedAt = Date.now();
  return ctx;
}

module.exports = {
  DEFAULT_CONVERSATION,
  MAX_CONVERSATIONS,
  MAX_MESSAGES,
  MAX_RESULTS,
  contextFile,
  normalizeConversationId,
  normalizeResults,
  emptyContext,
  loadContext,
  saveContext,
  buildContextSummary,
  updateContextAfterAction,
  setEntity,
  mergeEntities,
  setPendingClarification,
  clearPendingClarification,
  finishTurn,
};
