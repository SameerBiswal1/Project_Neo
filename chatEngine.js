// NEO chat engine — a normal AI assistant that *can* use the browser.
//
// This replaces the "every message is a task" behaviour of the original
// agent loop. A message is answered conversationally by default; browser
// tools are only invoked when the model actually decides to use one, and even
// then the engine returns to conversation mode instead of looping forever.
//
// Flow per turn:
//   1. Send the chat history + the user's message (plus one system prompt that
//      describes the tools) to the provider.
//   2. If the model replies with text → that text IS the answer. Loop ends.
//   3. If the model calls a tool → validate it through aiPlan.js, execute it
//      with the shared guarded executor, feed the real result back, and ask
//      again (bounded by maxBrowserActions, so a chat can never turn into an
//      unbounded automation run).
const ai = require('./ai');
const promptManager = require('./promptManager');
const { validatePlan, describeAIAction } = require('./aiPlan');
const { isSensitiveAction } = require('./toolRegistry');
const { runActions, StopError } = require('./automation');
const {
  getBrowser,
  startTaskTab,
  isTaskTabClosed,
  getPageInfo,
  getPageSnapshot,
  listTabs,
  clickChatByName,
  calculateOnPage,
  clickWhatsAppCallButton,
  verifyWhatsAppCallStarted,
  openResultByTitleKeywords,
  verifyWhatsAppMessageSent,
  IN_USE,
} = require('./controller');

const MAX_HISTORY_MESSAGES = 12;
const MAX_TOOL_ROUNDS = 6; // cap on browser actions per single message
const MAX_FAILURES = 3;
const OBSERVATION_ELEMENTS = 40;

// Local models often "answer" an explicit browser request with prose instead
// of calling a tool ("Sure, opening YouTube now.") — a lie, since nothing
// happened. Detect that an action was asked for, so the engine can retry with
// a strict instruction to actually use the tool.
// Every in-page verb matters, not just navigation: "scroll down", "click the
// button" and "type this in the box" were all invisible to this check, so a
// prose "done" was accepted as the answer and nothing ran.
const ACTION_INTENT = /\b(open|go to|goto|visit|load|launch|browse to|navigate to|show me|take me to|pull up|scroll|click|press|tap|type|fill|enter|submit|select|choose|check|uncheck|search|find|download|play|watch|close(?!\s+the\s+chat)|reload|refresh|zoom|drag|scroll)\b/i;
const CONVERSATIONAL = /\b(how|why|what|who|when|where|explain|summar|describe|tell me about|difference|meaning|opinion|think|remember)\b/i;
// A follow-up that means "repeat the previous action". It has no action verb of
// its own, so it needs an explicit entry or the guard never engages.
const REPEAT_INTENT = /^\s*(do it again|again|once more|one more time|repeat( that)?|same again|try again|do that again)\s*[.!]?\s*$/i;
// Local models often prefix prose with the step they *wanted* to take
// ("Loading https://www.youtube.com/?themeRefresh=1") — loading/navigating/
// opening all claim progress, so they count as claims.
const ACTION_CLAIM = /\b(opening|opened|loading|loaded|navigat(?:ed|ing)|going to|heading to|taking you|i'?ll open|i will open|let me open|here (?:you are|we are)|i'?m on|you'?re on|you are on|now open(?:ed)?|https?:\/\/|scroll(?:ed|ing|s)?|click(?:ed|ing|s)?|typ(?:ed|ing)|fill(?:ed|ing)?|press(?:ed|ing)?|select(?:ed|ing)?|submitt(?:ed|ing))\b|\b(done|already (?:scrolled|clicked|typed|opened|did))\b/i;

function looksLikeActionRequest(text) {
  const value = String(text || '');
  if (REPEAT_INTENT.test(value)) return true;
  const sentences = value.split(/[.!?\n]/).map((s) => s.trim()).filter(Boolean);
  const actionable = sentences.filter((s) => ACTION_INTENT.test(s) && !CONVERSATIONAL.test(s));
  return actionable.length > 0;
}

const SEND_INTENT = /\b(send|sent|message|massage|msg|reply)\b/i;

function wantsToSend(text) {
  return SEND_INTENT.test(String(text || ''));
}

// Stable identity of a validated action, used to refuse repeating a call
// that just failed instead of burning rounds on the identical mistake.
function actionSignature(action) {
  return JSON.stringify(action || {});
}

function usableObservation(obs) {
  return Boolean(obs && obs.url && obs.url !== 'about:blank' && Array.isArray(obs.elements) && obs.elements.length > 0);
}

// A usable search query is a short topic phrase. Long sentences, quoted
// fragments, and echoes of previous assistant answers ("results for ... are
// on YouTube. 5. I could not complete ...") are not queries — deterministic
// parsers must reject them and let the model interpret the request instead
// of searching YouTube for a paragraph.
function isCleanQuery(query) {
  const q = String(query || '').trim();
  if (!q || q.length > 120 || q.split(/\s+/).length > 16) return false;
  if (/["\u201c\u201d]/.test(q)) return false;
  if (/\bI could not\b/i.test(q) || /\bdoes not match the search\b/i.test(q)) return false;
  if (/^\d+[.)]\s/.test(q)) return false;
  return true;
}

// True when a played video's title actually matches the requested topic:
// at least half of the query's content words (singular-stemmed) appear in
// it. Stops nonsense queries ("quantum basket weaving underwater") from
// counting a loosely-related first result ("Underwater | Official Trailer")
// as success, while real matches ("guitar lessons" -> "Guitar Lesson 1")
// pass. Queries with no content words always pass.
function titleMatchesTopic(query, title) {
  const stop = new Set(['play', 'watch', 'search', 'video', 'videos', 'trailer', 'open', 'find', 'with', 'from', 'that', 'this', 'about', 'youtube']);
  const stem = (w) => w.replace(/s$/, '');
  const words = [...new Set(String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !stop.has(w)))];
  if (!words.length) return true;
  const titleStems = new Set(String(title || '').toLowerCase().split(/[^a-z0-9]+/).map(stem));
  const hits = words.filter((w) => titleStems.has(stem(w))).length;
  return hits >= Math.max(1, Math.ceil(words.length / 2));
}

function cleanWhatsAppContact(value) {
  return String(value || '')
    .replace(/^\s*(?:for|the)\s+/i, '')
    .replace(/^(?:the\s+)?contact\s+/i, '')
    .replace(/[\s.!?,;]+$/ , '')
    .trim();
}

// Text after the colon wins ("send a massage : time re khaa"); otherwise drop
// filler words ("him one massage ", "a message ") from the front.
function cleanWhatsAppMessageText(value) {
  let text = String(value || '').trim();
  const colon = text.indexOf(':');
  if (colon >= 0 && text.slice(colon + 1).trim()) text = text.slice(colon + 1).trim();
  let previous = '';
  while (previous !== text) {
    previous = text;
    text = text
      .replace(/^(?:then|and|send|sent)\s+/i, '')
      .replace(/^(?:him|her|them)\s+/i, '')
      .replace(/^(?:one\s+)?(?:a\s+|an\s+|the\s+)?(?:message|massage|msg|text)\s+/i, '')
      .replace(/^(?:saying|that\s+says)\s+/i, '')
      .trim();
  }
  return text.replace(/^["'`]|["'`]$/g, '').trim();
}

// "open whatsapp and search Mine then send a massage : time re khaa"
//   -> { contact: "Mine", text: "time re khaa" }
// Returns null for anything that is not a clear WhatsApp send request, so the
// normal model loop handles every other message.
function parseWhatsAppSend(message) {
  const text = String(message || '').trim();
  if (!text || !/\bwhatsapp\b/i.test(text) || !SEND_INTENT.test(text)) return null;

  const search = /\bsearch(?:\s+for)?\s+(.+)$/i.exec(text);
  if (search) {
    const rest = search[1];
    const split = /\b(?:then\s+and|then|and|send|message|massage|msg)\b[^\S\r\n]*(?:send|message|massage|msg)\b|\b(?:then|send|message|massage|msg)\b/i.exec(rest);
    if (split && split.index > 0) {
      const contact = cleanWhatsAppContact(rest.slice(0, split.index));
      const body = cleanWhatsAppMessageText(rest.slice(split.index));
      if (contact && body && !/^(him|her|them|one|a message|a massage)$/i.test(contact)) {
        return { contact, text: body };
      }
    }
    return null;
  }

  const toForm = /\bsend\b.*?\bto\s+(.+?)(?:\s*:\s*|\s+saying\s+)(.+)$/i.exec(text);
  if (toForm) {
    const contact = cleanWhatsAppContact(toForm[1]);
    const body = cleanWhatsAppMessageText(toForm[2]);
    if (contact && body) return { contact, text: body };
  }
  const bodyTo = /\bsend\s+(.+?)\s+to\s+(.+)$/i.exec(text);
  if (bodyTo) {
    const contact = cleanWhatsAppContact(bodyTo[2]);
    const body = cleanWhatsAppMessageText(bodyTo[1]);
    if (contact && body) return { contact, text: body };
  }
  return null;
}

// "open youtube search Avengers doomsday and play the Avengers doomsday trailer"
//   -> { query: "Avengers doomsday trailer" }
// Only for explicit YouTube trailer requests; everything else stays on the
// model loop. Position-based result picking opened breakdown videos, so the
// trailer path searches with "trailer" and opens a title containing it.
function parseYouTubeTrailerPlay(message) {
  const text = String(message || '').trim().replace(/\s+/g, ' ');
  if (!text || !/\byoutube\b/i.test(text) || !/\btrailer\b/i.test(text)) return null;
  if (!/\b(play|watch|open|search|find)\b/i.test(text)) return null;

  const cleanBase = (value) => String(value || '')
    .replace(/^\s*(?:for|the)\s+/i, '')
    .replace(/\s+on\s+youtube\.?$/i, '')
    .replace(/\s+trailer\.?$/i, '')
    .replace(/[\s.!?,;\\]+$/, '')
    .trim();

  let base = '';
  const search = /\bsearch(?:\s+for)?\s+(.+)$/i.exec(text);
  if (search) {
    const rest = search[1].trim();
    const cut = /\s+(?:and\s+then|then|and)\s+(?:play|watch|open)\b.*$/i.exec(rest)
      || /\s+play\s+.*$/i.exec(rest);
    base = cleanBase(cut ? rest.slice(0, cut.index) : rest);
  } else {
    const play = /\b(?:play|watch)\s+(.+)$/i.exec(text);
    if (play) base = cleanBase(play[1]);
  }
  if (!base || (/\btrailer\b/i.test(base) && base.toLowerCase() === 'trailer')) return null;
  if (isChoiceDelegationQuery(base)) return null;
  const query = /\btrailer\b/i.test(base) ? base : `${base} trailer`;
  if (!isCleanQuery(query)) return null;
  return { query };
}

const FAST_CLAUSE_CUT = /\s+(?:and\s+then|then|and)\s+(?:play|open|watch|send|click|type|go\s+to|navigate|search|find)\b.*$/i;
const FAST_BLOCKED_VERBS = /\b(book|buy|purchase|delete|remove|download|submit|upload|login|log\s+in|sign\s+in|create|edit)\b/i;
const FAST_SEARCH_SITES = ['google', 'bing', 'duckduckgo', 'wikipedia', 'github', 'amazon', 'youtube', 'flipkart', 'reddit', 'linkedin', 'facebook', 'netflix', 'stackoverflow', 'chatgpt'];

function cutFastClause(value) {
  const text = String(value || '').trim();
  const clause = FAST_CLAUSE_CUT.exec(text);
  let query = text.replace(FAST_CLAUSE_CUT, '').replace(/\s+then\b.*$/i, '').trim();
  if (clause && /\btrailer\b/i.test(clause[0]) && !/\btrailer\b/i.test(query)) query = `${query} trailer`;
  return query;
}

// Simple one-intent commands that need no model reasoning. Each skips one or
// more ~10-20s model rounds (measured: simple open took 14.6s via the model
// loop vs ~10s total for a whole deterministic trailer task). Returns a
// descriptor or null; anything complex falls through to the model loop.
// Orders: YouTube trailer and WhatsApp send are handled by earlier parsers.
//
// Requests where the user delegates the choice ("play a song as you like",
// "play any video", "play some music") are NOT literal search queries. Leave
// them to the model so it can pick something concrete instead of searching the
// meta-instruction word-for-word (which surfaced a random "a song as you like"
// result).
const CHOICE_DELEGATION = /\b(?:as|whatever|anything|something|any(?:thing)?)\s+(?:you|u)\s+(?:like|want|prefer|choose|pick|feel\s+like)\b|\bof\s+your\s+(?:choice|choosing|liking)\b|\b(?:your|own)\s+(?:choice|favorite|favourite|pick)\b|\b(?:something|anything|whatever)\b(?!\s+(?:called|named|titled|by|from|about|that|which))|\b(?:any|some|a|random|whatever)\s+(?:song|songs|video|videos|music|movie|movies|tune|tunes|track|tracks|one)\b(?!\s+(?:called|named|titled|by|from|about|that|which))/i;

function isChoiceDelegationQuery(value) {
  return CHOICE_DELEGATION.test(String(value || ''));
}

// "open youtube and play a song as you like", "play something on youtube",
// "search a song as you like and play it": a YouTube play request where the
// user delegated what to play instead of naming a title. Handled by a direct
// path that asks the model for a concrete choice and then uses the fast
// YouTube search/open logic. Explicit titles ("play despacito") stay fast too.
const PLAY_ANY_MEDIA = /\b(?:play|watch)\s+(?:me\s+)?(?:(?:a|an|some|any|the|random|whatever)\s+)?(?:song|songs|music|tune|tunes|track|tracks|video|videos|movie|movies|clip|clips|something|anything|whatever|one)\b(?!\s+(?:called|named|titled|by|from|about|that|which))/i;
const SEARCH_ANY_MEDIA = /\bsearch(?:\s+for)?\s+(?:(?:a|an|some|any|the|random|whatever)\s+)?(?:song|songs|music|tune|tunes|track|tracks|video|videos|movie|movies|clip|clips|something|anything|whatever)\b/i;

function parseYouTubeChoicePlay(message) {
  const text = String(message || '').trim().replace(/\s+/g, ' ');
  if (!text || FAST_BLOCKED_VERBS.test(text)) return null;
  if (!/\byoutube\b/i.test(text) || !/\b(?:play|watch)\b/i.test(text)) return null;
  if (!isChoiceDelegationQuery(text)) return null;
  if (!PLAY_ANY_MEDIA.test(text) && !(SEARCH_ANY_MEDIA.test(text) && /\bplay\b/i.test(text))) return null;
  return { request: text };
}

function parseFastCommand(message) {
  const text = String(message || '').trim().replace(/\s+/g, ' ');
  if (!text || FAST_BLOCKED_VERBS.test(text)) return null;

  // YouTube search, optionally play the first result.
  if (/\byoutube\b/i.test(text)) {
    const search = /\bsearch(?:\s+for)?\s+(.+)$/i.exec(text);
    if (search) {
      const rest = search[1].trim();
      const query = cutFastClause(rest).replace(/\s+on\s+youtube\.?$/i, '').trim();
      if (!query || isChoiceDelegationQuery(query) || !isCleanQuery(query)) return null;
      return { kind: 'youtubeSearch', query, play: /\b(?:^|\s)(?:and\s+then|then|and)?\s*(?:play|watch|open)\b/i.test(rest) };
    }
    const play = /\b(?:play|watch)\s+(.+)$/i.exec(text);
    if (play) {
      const query = cutFastClause(play[1]).replace(/^(?:the\s+)/i, '').replace(/\s+on\s+youtube\.?$/i, '').trim();
      if (query && !isChoiceDelegationQuery(query) && isCleanQuery(query)) return { kind: 'youtubeSearch', query, play: true };
    }
    // "open youtube" with nothing else falls through to simple open below.
  }

  // WhatsApp search only (send requests handled earlier; no message typed).
  if (/\bwhatsapp\b/i.test(text) && !SEND_INTENT.test(text)) {
    const search = /\bsearch(?:\s+for)?\s+(.+)$/i.exec(text);
    if (search) {
      const contact = search[1].replace(/^\s*(?:for|the)\s+/i, '').trim();
      if (contact) return { kind: 'whatsappSearch', query: contact };
    }
  }

  // Web search on a named site: "search for X on google", "google search X".
  const searchAny = /\bsearch(?:\s+for)?\s+(.+)$/i.exec(text);
  if (searchAny) {
    const site = FAST_SEARCH_SITES.find((s) => new RegExp(`\\b${s}\\b`, 'i').test(text) && s !== 'youtube');
    if (site) {
      const query = cutFastClause(searchAny[1]).replace(new RegExp(`\\s+on\\s+${site}\\.?$`, 'i'), '').trim();
      if (query && !isChoiceDelegationQuery(query) && isCleanQuery(query)) return { kind: 'siteSearch', site, query };
    }
    return null;
  }

  // Simple open: "open example.com", "open youtube", "go to wikipedia".
  const open = /^\s*(?:open|go\s+to|visit|navigate\s+to|launch)\s+(.+?)\s*$/i.exec(text);
  if (open) {
    const target = open[1].trim();
    const isDomain = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]\S*)?$/i.test(target);
    const isSingleWord = /^[a-z0-9-]+$/i.test(target);
    if (isDomain || isSingleWord) return { kind: 'navigate', target };
  }
  return null;
}

// Users paste several test commands at once (one per line). Split those into
// individual tasks so each line runs in order instead of the whole block
// being parsed as a single command. Only splits when EVERY part looks like
// an actionable command; questions/prose stay one message for the model loop.
function splitCommandLines(message) {
  const raw = String(message || '');
  let parts = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) {
    const semi = raw.split(/\s*;\s*/).map((s) => s.trim()).filter(Boolean);
    if (semi.length > 1) parts = semi;
  }
  if (parts.length < 2 || parts.length > 10) return null;
  const actionable = parts.every((line) => (
    looksLikeActionRequest(line)
    || parseFastCommand(line)
    || parseWhatsAppSend(line)
    || parseWhatsAppCall(line)
    || parseYouTubeTrailerPlay(line)
  ));
  return actionable ? parts : null;
}

// "open WhatsApp call Sameer" / "video call Mine on WhatsApp"
//   -> { contact: "Sameer", kind: "voice" | "video" }
// The model only navigated and then leaked a raw JSON click as its answer,
// so calling needs its own direct path (search, open chat, click call).
function parseWhatsAppCall(message) {
  const text = String(message || '').trim().replace(/\s+/g, ' ');
  if (!text || !/\bwhatsapp\b/i.test(text)) return null;
  if (!/\b(video\s+call|voice\s+call|call)\b/i.test(text)) return null;
  const kind = /\bvideo\s+call\b/i.test(text) ? 'video' : 'voice';
  const cleanContact = (value) => String(value || '')
    .replace(/^\s*(?:to|for)\s+/i, '')
    .replace(/\s+on\s+whatsapp\.?$/i, '')
    .replace(/[\s.!?,;]+$/, '')
    .trim();
  let contact = '';
  const afterCall = /\b(?:video\s+call|voice\s+call|call)\s+(.+)$/i.exec(text);
  if (afterCall) contact = cleanContact(afterCall[1]);
  if (!contact) {
    const beforeCall = /^(.+?)\s+(?:video\s+call|voice\s+call|call)\b/i.exec(text);
    if (beforeCall) {
      contact = cleanContact(beforeCall[1].replace(/^(?:open|please\s+open)\s+/i, ''));
      contact = cleanContact(contact.replace(/\bwhatsapp$/i, ''));
    }
  }
  if (!contact || contact.length > 60 || /^(whatsapp|sameer\s+on\s+whatsapp)$/i.test(contact)) return null;
  return { contact, kind };
}

function claimsActionWithoutDoing(text) {
  return ACTION_CLAIM.test(String(text || ''));
}

// Safe arithmetic evaluator (no eval): + - * / % with parentheses.
function evalCalcExpression(expr) {
  const tokens = String(expr || '').match(/\d+\.?\d*|\.\d+|[+\-*/%()]/g) || [];
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  function parseExpr() {
    let value = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = next();
      const rhs = parseTerm();
      value = op === '+' ? value + rhs : value - rhs;
    }
    return value;
  }
  function parseTerm() {
    let value = parseFactor();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = next();
      const rhs = parseFactor();
      if (op !== '*' && rhs === 0) throw new Error('division by zero');
      value = op === '*' ? value * rhs : op === '/' ? value / rhs : value % rhs;
    }
    return value;
  }
  function parseFactor() {
    const tok = next();
    if (tok === '-') return -parseFactor();
    if (tok === '+') return parseFactor();
    if (tok === '(') {
      const value = parseExpr();
      if (next() !== ')') throw new Error('unbalanced parentheses');
      return value;
    }
    const num = Number(tok);
    if (tok === undefined || Number.isNaN(num)) throw new Error('expected a number');
    return num;
  }
  const value = parseExpr();
  if (pos !== tokens.length) throw new Error('unexpected trailing input');
  return Math.round(value * 1e10) / 1e10;
}

function formatCalcValue(value) {
  return String(parseFloat(Number(value).toFixed(10)));
}

// "open calculator.net and calculate 2+2", "calculate 45 minus 9":
// extract the arithmetic expression and its expected value locally, so the
// browser path only has to press the calculator buttons and verify.
function parseCalculatorRequest(message) {
  const text = String(message || '').trim().replace(/\s+/g, ' ');
  if (!text || !/\bcalculat/i.test(text)) return null;
  const t = text
    .replace(/\bmultiplied\s+by\b/gi, '*')
    .replace(/\bdivided\s+by\b/gi, '/')
    .replace(/\bminus\b/gi, '-')
    .replace(/\bplus\b/gi, '+')
    .replace(/\btimes\b/gi, '*')
    .replace(/×/g, '*')
    .replace(/÷/g, '/');
  const start = t.search(/\d/);
  if (start < 0) return null;
  const match = /^[\d\s.+\-*/%()x]+/.exec(t.slice(start));
  if (!match) return null;
  let expr = match[0].trim().replace(/(\d)\s*x\s*(?=\d)/g, '$1*').replace(/\s+/g, '');
  expr = expr.replace(/[+\-*/%]+$/, '');
  if (!expr || !/\d/.test(expr) || !/[+\-*/%]/.test(expr)) return null;
  let value;
  try {
    value = evalCalcExpression(expr);
  } catch {
    return null;
  }
  const displayExpr = expr.replace(/([+\-*/%()])/g, ' $1 ').replace(/\s+/g, ' ').trim();
  return { expression: expr, display: displayExpr, value };
}

// Assistant message echoing a decision. Ollama validates tool responses
// against the assistant turn that issued them, so when the model actually
// called tools, the echo must carry native tool_calls (not a JSON string) or
// the follow-up request is rejected.
function toolEcho(calls) {
  if (!Array.isArray(calls) || !calls.length || !calls[0]?.name) {
    return { role: 'assistant', content: JSON.stringify(calls?.[0] || calls) };
  }
  return {
    role: 'assistant',
    content: '',
    tool_calls: calls.map((call) => ({ function: { name: call.name, arguments: call.args || {} } })),
  };
}

// A concrete example of the call this message is asking for. Small local
// models follow a shown call far more reliably than "use the right tool".
// Falls back to a generic hint when the request has no obvious shape.
// What end state did this message actually ask for? Used to check a claimed
// "done" against the real page instead of trusting the model's prose.
function describeGoal(message) {
  const text = String(message || '').toLowerCase();
  const wantsOpen = /\bopen\b/.test(text) || /\bplay\b/.test(text) || /\bwatch\b/.test(text);
  const wantsSearch = /\bsearch\b|\bfind\b|\blook up\b/.test(text);
  const wantsTabs = /\btab/.test(text);
  const count = /\b(one|two|three|four|five|\d+)\b/.exec(text)?.[1];
  const parts = [];
  if (wantsSearch) parts.push('search results');
  if (wantsOpen) parts.push('an opened page for the item the user asked for');
  if (wantsTabs) parts.push(`${count || ''} separate tabs`.trim());
  return parts.join(' and ') || 'the requested browser action';
}

// Does the focused page already satisfy the request? Conservative: when it is
// unclear the answer is false, so the model gets one more chance to act rather
// than the user getting a claim that does not match the screen.
function goalLooksReached(message, plan, page) {
  const text = String(message || '').toLowerCase();
  const url = String(page?.url || '');
  const wantsOpen = /\bopen\b|\bplay\b|\bwatch\b/.test(text);
  const wantsSearch = /\bsearch\b|\bfind\b/.test(text);
  const actions = Array.isArray(plan) ? plan : [];
  const names = actions.map((a) => String(a?.type || a?.action || '').toLowerCase());
  const aVideo = /youtube\.com\/(watch|shorts)|youtu\.be\//.test(url);
  const resultsPage = /[?&](q|search_query)=/.test(url);
  // A send request is only finished once the text was typed AND submitted;
  // searching alone (or typing without Enter) must not count as sent.
  if (wantsToSend(text)) {
    const typed = names.includes('type') || names.includes('fill');
    const submitted = actions.some((a) => (
      (names[actions.indexOf(a)] === 'press' && String(a.key || '').toLowerCase() === 'enter')
      || (String(a?.type || a?.action || '').toLowerCase() === 'click' && /\bsend\b/i.test(String(a.text || a.target || '')))
    ));
    return typed && submitted;
  }
  // A video page only satisfies a trailer request when the opened video is
  // actually a trailer; breakdown/reaction titles must not count as done.
  if (wantsOpen && aVideo) {
    const titleText = String(page?.title || '').toLowerCase();
    if (/\btrailer\b/.test(text) && page?.title && !/trailer/i.test(titleText)) return false;
    // Topic relevance: when the request names a topic, the opened video's
    // title must mention part of it (stops "lofi trailer" videos counting
    // as an Avengers trailer, etc.). Generic requests have no topic words.
    const stopwords = new Set(['open', 'youtube', 'search', 'play', 'watch', 'video', 'videos', 'trailer', 'find', 'show', 'please', 'with', 'from', 'that', 'this', 'about']);
    const topicWords = text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !stopwords.has(w));
    if (page?.title && topicWords.length && !topicWords.some((w) => titleText.includes(w))) return false;
    return true;
  }
  if (wantsOpen && wantsSearch) {
    // "search for X and open the best one": results alone are not the goal.
    return !resultsPage && !/\/results\b/.test(url) && url !== 'about:blank' && (names.includes('openresult') || names.includes('click'));
  }
  if (wantsSearch) return resultsPage || names.includes('search');
  return actions.length > 0;
}

function expectedCallHint(message, lastAction = null, plan = []) {
  const text = String(message || '').toLowerCase();
  if (/\bdo it again|\bagain\b|\brepeat\b|\bonce more\b|\bone more time\b|\bsame again\b/.test(text)) {
    // "do it again" means the action that actually ran, so echo it back exactly
    // instead of guessing: repeating a click as a scroll is worse than useless.
    if (lastAction) {
      const toolByType = { press: 'pressKey', read: 'getPageText', links: 'getLinks', inspect: 'inspectPage', back: 'goBack', forward: 'goForward', wait: 'waitForPage', openresult: 'openResult', opennewtab: 'openNewTab', switchtab: 'switchTab', closettab: 'closeTab', screenshot: 'takeScreenshot' };
      const type = String(lastAction.type || lastAction.action || '').toLowerCase();
      const args = {};
      if (type === 'click') args.target = lastAction.text;
      else if (type === 'navigate') args.url = lastAction.target;
      else if (type === 'search') { args.query = lastAction.query; if (lastAction.site) args.site = lastAction.site; }
      else if (type === 'type' || type === 'fill') { args.target = lastAction.target; args.text = lastAction.text; }
      else if (type === 'press') args.key = lastAction.key;
      else if (type === 'scroll') args.direction = lastAction.direction;
      else if (type === 'openresult') args.index = lastAction.index;
      const pairs = Object.entries(args).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
      return `${toolByType[type] || type || 'scroll'}(${pairs})`;
    }
    return 'scroll(direction="down")';
  }
  const planActions = Array.isArray(plan) ? plan : [];
  const planNames = planActions.map((a) => String(a?.type || a?.action || '').toLowerCase());
  if (wantsToSend(message) && (planNames.includes('type') || planNames.includes('fill'))) {
    const submitted = planActions.some((a) => (
      (String(a?.type || a?.action || '').toLowerCase() === 'press' && String(a.key || '').toLowerCase() === 'enter')
      || (String(a?.type || a?.action || '').toLowerCase() === 'click' && /\bsend\b/i.test(String(a.text || a.target || '')))
    ));
    if (!submitted) return 'pressKey(key="enter")';
  }
  // Search already ran and the user also asked to open/play the result: the
  // next call is openResult, not another search. Repeating the search here
  // is what left runs stuck on the results page with a prose "opening..." reply.
  if (planNames.includes('search') && /\b(open|play|watch)\b/.test(text) && !planNames.includes('openresult')) {
    return 'openResult(index=1)';
  }
  const dir = /\b(up|down|top|bottom|left|right)\b/.exec(text)?.[1];
  if (/\bscroll/.test(text)) return `scroll(direction="${dir || 'down'}")`;
  const site = /\b(?:open|go to|visit)\s+([a-z0-9.-]+\.[a-z]{2,})/i.exec(message)?.[1];
  if (site) return `navigate(url="https://${site}")`;
  const query = /\b(?:search(?: for)?|find)\s+(.+)$/i.exec(message)?.[1];
  if (query) {
    const cleanQuery = query
      .replace(/[\\\s]+$/, '')
      .replace(/\s+(?:and\s+then|then|and)\s+(?:play|open|watch|send|click|type|go\s+to|navigate|search|find)\b.*$/i, '')
      .trim();
    if (cleanQuery) return `search(query="${cleanQuery.replace(/"/g, "'")}")`;
  }
  const key = /\bpress\s+(\w+)/i.exec(message)?.[1];
  if (key) return `pressKey(key="${key.toLowerCase()}")`;
  return 'the single tool that matches the request, with its arguments filled in';
}

function isRequestFailed(error) {
  return /decision request failed|did not return JSON|unexpected decision format|could not reach/i.test(error.message || '');
}

// Compact observation (only built when a tool was actually used).
async function observe() {
  const snap = await getPageSnapshot(OBSERVATION_ELEMENTS);
  const info = await getPageInfo().catch(() => ({ url: snap.url || '', title: snap.title || '' }));
  const observation = {
    url: info.url || snap.url || '',
    title: (info.title || snap.title || '').slice(0, 120),
    elements: snap.elements || [],
  };
  try {
    const tabs = await listTabs();
    if (tabs.length > 1) {
      observation.tabs = tabs.map((t) => ({ index: t.index, current: t.current, title: t.title }));
    }
  } catch {
    // tabs are optional
  }
  return observation;
}

function normalizeHistory(history, excludeText) {
  const list = (Array.isArray(history) ? history : [])
    .map((entry) => ({
      role: entry?.role === 'user' ? 'user' : 'assistant',
      text: typeof entry?.text === 'string' ? entry.text.trim() : '',
    }))
    .filter((entry) => entry.text);
  // The current message is sometimes already appended by the UI — drop the
  // final user copy so it is not sent twice.
  if (excludeText && list.length && list[list.length - 1].role === 'user' && list[list.length - 1].text === String(excludeText).trim()) {
    list.pop();
  }
  return list.slice(-MAX_HISTORY_MESSAGES);
}

/**
 * Answer one user message conversationally, optionally using browser tools.
 *
 * Hooks mirror runAgentCommand: onStep/onPlan (checklist), onEvent (timeline),
 * shouldStop, isPaused, approveAction.
 *
 * Returns:
 *   { answer, steps, plan, links, title, url, content, screenshotFile,
 *     acted: boolean, completed: boolean, mode: 'chat', timeline? }
 */
async function runChatMessage(message, {
  history = [],
  onStep = () => {},
  onPlan = () => {},
  onEvent = () => {},
  appUrl = null,
  shouldStop = () => false,
  isPaused = async () => {},
  approveAction = null,
  memory = [],
} = {}) {
  // A user closing the task tab MID-RUN is a clean stop, but a stale closed-tab
  // flag from an earlier run must not block THIS run: stopNow() only watches
  // for a closure once this run has actually opened the browser. Starting the
  // task tab clears the flag, and chat-only replies never start it at all.
  const stopNow = () => shouldStop() || (browserStarted && isTaskTabClosed());
  const config = ai.getRuntimeConfig();
  const emit = (event) => {
    try {
      onEvent({ at: Date.now(), ...event });
    } catch {
      // status reporting must never break a reply
    }
  };
  const maxToolRounds = Math.max(1, Math.min(MAX_TOOL_ROUNDS, Number(config.maxActions) || MAX_TOOL_ROUNDS));
  const deadline = Date.now() + (Number(config.taskTimeoutMs) || 480000);

  const chatHistory = normalizeHistory(history, message);
  const decisions = []; // raw assistant decisions (for the provider history)
  const steps = [];
  const plan = [];
  let actedThisMessage = 0; // actions run since this message arrived
  const links = [];
  let screenshotFile = null;
  let readInfo = null;
  let lastInfo = { title: '', url: '' };
  // Live view of the tracked page, so a claimed 'done' can be checked
  // against the real URL rather than the model's description of it.
  const lastPage = () => {
    try {
      const s = require('./controller').getSession?.();
      const p = s && s.page && !s.page.isClosed() ? s.page.url() : '';
      return { url: p || lastInfo.url, title: lastInfo.title };
    } catch {
      return lastInfo;
    }
  };
  let failures = 0;
  let browserStarted = false;
  let lastFailedSignature = null;
  let lastFailureError = '';
  let initialObservation = null;

  const startBrowserOnce = async () => {
    if (browserStarted) return;
    try {
      await getBrowser(appUrl);
    } catch (error) {
      if (IN_USE.test(error.message)) {
        throw new Error("Chrome is already open with Neo's profile. Close that Chrome window and try again.");
      }
      throw error;
    }
    // startNew:true clears a stale taskTabClosedByUser flag for this new run.
    await startTaskTab();
    browserStarted = true;
  };

  // Host of the already-open task tab ('' when blank/none). Direct paths use
  // this to continue on the current page instead of navigating from scratch
  // when a follow-up command targets the site that is already open.
  const peekHost = async () => {
    try {
      const info = await getPageInfo();
      return new URL(info.url || '').hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return '';
    }
  };

  async function ask(extra) {
    const messages = promptManager.buildChatMessages({
      history: chatHistory,
      message,
      config,
      memory,
      toolDescriptions: true,
    });
    // First decision of this message: attach the already-open page so the
    // model does not act blind (it previously navigated/re-searched even
    // when the goal page was already on screen).
    if (initialObservation) {
      const note = initialObservation;
      initialObservation = null;
      const last = messages[messages.length - 1];
      if (last && last.role === 'user') {
        last.content = `${last.content}\n\nCurrent page (already open in the task tab): ${JSON.stringify(note)}\nUse ONLY the quoted labels from elements as targets. If this page already satisfies the request, reply saying so or take the next needed step instead of navigating again.`;
      }
    }
    // Append the tool round-trip (assistant decision + real tool result).
    for (const item of extra) messages.push(item);
    return ai.decideNextAction(messages, { config, shouldStop });
  }

  // Direct path for clear WhatsApp send requests. The local model repeatedly
  // searched WhatsApp for the whole instruction ("Mine then send a massage :
  // time re khaa"), which matches no chat, then stopped. Parse the contact
  // and the message body here and run the fixed sequence instead.
  const waSend = parseWhatsAppSend(message);
  if (waSend && !shouldStop()) {
    const runStep = async (rawAction, fn) => {
      if (stopNow()) throw new StopError();
      await isPaused();
      if (stopNow()) throw new StopError();
      const action = validatePlan([rawAction], config)[0];
      const label = describeAIAction(action);
      const index = steps.length;
      steps.push(label);
      plan.push(action);
      actedThisMessage += 1;
      onStep(label, index, index + 1);
      onPlan([...steps]);
      emit({ type: 'action', label, detail: JSON.stringify(action), index });
      try {
        await fn(action);
        lastInfo = await getPageInfo().catch(() => lastInfo);
        emit({ type: 'result', label, status: 'ok', url: lastInfo.url });
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        steps[index] = `${label} — failed`;
        onStep(steps[index], index, index + 1);
        emit({ type: 'result', label, status: 'error', error: error.message });
        throw error;
      }
      return action;
    };
    const viaExecutor = (action) => runActions([action], {
      onStep: () => {},
      appUrl,
      shouldStop,
      actionTimeoutMs: config.actionTimeoutMs,
      retries: config.retries,
      describe: describeAIAction,
    });

    try {
      await startBrowserOnce();
      if ((await peekHost()) !== 'web.whatsapp.com') {
        await runStep({ action: 'navigate', url: 'https://web.whatsapp.com' }, viaExecutor);
      }
      await runStep({ action: 'search', query: waSend.contact, site: 'whatsapp' }, viaExecutor);
      await runStep({ action: 'click', target: waSend.contact }, () => clickChatByName(waSend.contact));
      await runStep({ action: 'type', target: 'Type a message', text: waSend.text }, viaExecutor);
      await runStep({ action: 'press', key: 'enter' }, viaExecutor);
      if (!(await verifyWhatsAppMessageSent(waSend.text))) {
        throw new Error(`The message to ${waSend.contact} could not be verified as sent.`);
      }
      const sentAnswer = `Message sent to ${waSend.contact}.`;
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return {
        ...lastInfo,
        answer: sentAnswer,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: true,
        completed: true,
        mode: 'chat',
      };
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      emit({ type: 'done', label: 'Reply ready.', status: 'error' });
      return {
        ...lastInfo,
        answer: `I could not send the WhatsApp message to ${waSend.contact}: ${error.message}`,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: steps.length > 0,
        completed: false,
        mode: 'chat',
      };
    }
  }

  // Direct path for WhatsApp calls: search the contact, open the chat, click
  // the voice/video call button, and verify the call UI actually started
  // before claiming success (the model loop only navigated and stopped).
  const waCall = parseWhatsAppCall(message);
  if (waCall && !shouldStop()) {
    const callLabel = waCall.kind === 'video' ? 'Video call' : 'Voice call';
    const runCallStep = async (rawAction, fn) => {
      if (stopNow()) throw new StopError();
      await isPaused();
      if (stopNow()) throw new StopError();
      const action = validatePlan([rawAction], config)[0];
      const label = describeAIAction(action);
      const index = steps.length;
      steps.push(label);
      plan.push(action);
      actedThisMessage += 1;
      onStep(label, index, index + 1);
      onPlan([...steps]);
      emit({ type: 'action', label, detail: JSON.stringify(action), index });
      try {
        await fn(action);
        lastInfo = await getPageInfo().catch(() => lastInfo);
        emit({ type: 'result', label, status: 'ok', url: lastInfo.url });
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        steps[index] = `${label} — failed`;
        onStep(steps[index], index, index + 1);
        emit({ type: 'result', label, status: 'error', error: error.message });
        throw error;
      }
      return action;
    };
    const viaCallExecutor = (action) => runActions([action], {
      onStep: () => {},
      appUrl,
      shouldStop,
      actionTimeoutMs: config.actionTimeoutMs,
      retries: config.retries,
      describe: describeAIAction,
    });

    try {
      await startBrowserOnce();
      if ((await peekHost()) !== 'web.whatsapp.com') {
        await runCallStep({ action: 'navigate', url: 'https://web.whatsapp.com' }, viaCallExecutor);
      }
      await runCallStep({ action: 'search', query: waCall.contact, site: 'whatsapp' }, viaCallExecutor);
      await runCallStep({ action: 'click', target: waCall.contact }, () => clickChatByName(waCall.contact));
      await runCallStep({ action: 'click', target: callLabel }, () => clickWhatsAppCallButton(waCall.kind));
      if (!(await verifyWhatsAppCallStarted())) {
        throw new Error('the call button was clicked but no call started. Check Chrome microphone/camera permission for WhatsApp and try again.');
      }
      const callAnswer = `${waCall.kind === 'video' ? 'Video calling' : 'Calling'} ${waCall.contact} on WhatsApp.`;
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return {
        ...lastInfo,
        answer: callAnswer,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: true,
        completed: true,
        mode: 'chat',
      };
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      emit({ type: 'done', label: 'Reply ready.', status: 'error' });
      return {
        ...lastInfo,
        answer: `I could not call ${waCall.contact} on WhatsApp: ${error.message}`,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: steps.length > 0,
        completed: false,
        mode: 'chat',
      };
    }
  }

  // Direct path for calculator requests: the site's display is not a
  // typeable field, so click the actual calculator buttons for the
  // expression, read the display back, and verify it against the locally
  // computed expected value before claiming the answer.
  const calcReq = parseCalculatorRequest(message);
  if (calcReq && !shouldStop()) {
    const runCalcStep = async (rawAction, fn) => {
      if (stopNow()) throw new StopError();
      await isPaused();
      if (stopNow()) throw new StopError();
      const action = validatePlan([rawAction], config)[0];
      const label = describeAIAction(action);
      const index = steps.length;
      steps.push(label);
      plan.push(action);
      actedThisMessage += 1;
      onStep(label, index, index + 1);
      onPlan([...steps]);
      emit({ type: 'action', label, detail: JSON.stringify(action), index });
      try {
        await fn(action);
        lastInfo = await getPageInfo().catch(() => lastInfo);
        emit({ type: 'result', label, status: 'ok', url: lastInfo.url });
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        steps[index] = `${label} — failed`;
        onStep(steps[index], index, index + 1);
        emit({ type: 'result', label, status: 'error', error: error.message });
        throw error;
      }
      return action;
    };
    const viaCalcExecutor = (action) => runActions([action], {
      onStep: () => {},
      appUrl,
      shouldStop,
      actionTimeoutMs: config.actionTimeoutMs,
      retries: config.retries,
      describe: describeAIAction,
    });

    try {
      await startBrowserOnce();
      if ((await peekHost()) !== 'calculator.net') {
        await runCalcStep({ action: 'navigate', url: 'https://www.calculator.net/' }, viaCalcExecutor);
      }
      await runCalcStep({ action: 'click', target: calcReq.display }, async () => {
        const shown = await calculateOnPage(calcReq.expression);
        const shownNum = parseFloat(String(shown || '').replace(/[^0-9.\-]/g, ''));
        if (Number.isNaN(shownNum) || Math.abs(shownNum - calcReq.value) > 1e-6 * Math.max(1, Math.abs(calcReq.value))) {
          throw new Error(`Calculator shows "${shown || '(blank)'}" but the expected result is ${formatCalcValue(calcReq.value)}.`);
        }
      });
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return {
        ...lastInfo,
        answer: `${calcReq.display} = ${formatCalcValue(calcReq.value)}`,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: true,
        completed: true,
        mode: 'chat',
      };
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      emit({ type: 'done', label: 'Reply ready.', status: 'error' });
      return {
        ...lastInfo,
        answer: `I could not complete the calculation "${calcReq.display}": ${error.message}`,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: steps.length > 0,
        completed: false,
        mode: 'chat',
      };
    }
  }

  // Direct path for explicit YouTube trailer requests. The model searched
  // without the word "trailer" and opened result #1/#2 by position, landing
  // on breakdown videos while claiming the trailer was playing. Search with
  // "trailer" included, open the first result whose title says trailer, and
  // verify the opened page really is a trailer before reporting success.
  const ytTrailer = parseYouTubeTrailerPlay(message);
  if (ytTrailer && !shouldStop()) {
    const runYtStep = async (rawAction, fn) => {
      if (stopNow()) throw new StopError();
      await isPaused();
      if (stopNow()) throw new StopError();
      const action = validatePlan([rawAction], config)[0];
      const label = describeAIAction(action);
      const index = steps.length;
      steps.push(label);
      plan.push(action);
      actedThisMessage += 1;
      onStep(label, index, index + 1);
      onPlan([...steps]);
      emit({ type: 'action', label, detail: JSON.stringify(action), index });
      try {
        await fn(action);
        lastInfo = await getPageInfo().catch(() => lastInfo);
        emit({ type: 'result', label, status: 'ok', url: lastInfo.url });
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        steps[index] = `${label} — failed`;
        onStep(steps[index], index, index + 1);
        emit({ type: 'result', label, status: 'error', error: error.message });
        throw error;
      }
      return action;
    };
    const viaYtExecutor = (action) => runActions([action], {
      onStep: () => {},
      appUrl,
      shouldStop,
      actionTimeoutMs: config.actionTimeoutMs,
      retries: config.retries,
      describe: describeAIAction,
    });

    try {
      await startBrowserOnce();
      const resultsUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(ytTrailer.query)}`;
      if ((await peekHost()) === 'youtube.com') {
        await runYtStep({ action: 'search', query: ytTrailer.query, site: 'youtube' }, viaYtExecutor);
      } else {
        await runYtStep({ action: 'navigate', url: resultsUrl }, viaYtExecutor);
      }
      const matched = await openResultByTitleKeywords(['trailer']);
      const clickAction = validatePlan([{ action: 'click', target: matched.matchedText }], config)[0];
      const clickLabel = describeAIAction(clickAction);
      const clickIndex = steps.length;
      steps.push(clickLabel);
      plan.push(clickAction);
      actedThisMessage += 1;
      onStep(clickLabel, clickIndex, clickIndex + 1);
      onPlan([...steps]);
      emit({ type: 'action', label: clickLabel, detail: JSON.stringify(clickAction), index: clickIndex });
      lastInfo = await getPageInfo().catch(() => ({ title: matched.title, url: matched.url }));
      const openedTitle = String(lastInfo.title || matched.title || '');
      const openedUrl = String(lastInfo.url || matched.url || '');
      if (!/youtube\.com\/(watch|shorts)|\.be\//.test(openedUrl) || !/trailer/i.test(openedTitle) || !titleMatchesTopic(ytTrailer.query, openedTitle)) {
        const errText = `Opened "${openedTitle || matched.matchedText}" which is not a matching trailer.`;
        steps[clickIndex] = `${clickLabel} — failed`;
        onStep(steps[clickIndex], clickIndex, clickIndex + 1);
        emit({ type: 'result', label: clickLabel, status: 'error', error: errText });
        throw new Error(errText);
      }
      emit({ type: 'result', label: clickLabel, status: 'ok', url: openedUrl });
      const cleanTitle = openedTitle.replace(/\s*-\s*YouTube$/i, '').trim();
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return {
        ...lastInfo,
        answer: `Now playing: ${cleanTitle}`,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: true,
        completed: true,
        mode: 'chat',
      };
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      emit({ type: 'done', label: 'Reply ready.', status: 'error' });
      return {
        ...lastInfo,
        answer: `I could not play a YouTube trailer for "${String(ytTrailer.query || '').slice(0, 80)}": ${error.message}`,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: steps.length > 0,
        completed: false,
        mode: 'chat',
      };
    }
  }

  // Fast path for simple one-intent commands (open a site, search, play the
  // first YouTube result). Skipping the model rounds is the biggest speed
  // win available: each round costs roughly 10-20s with the local model.
  let fast = parseFastCommand(message);
  if (!fast && !shouldStop()) {
    const ytChoice = parseYouTubeChoicePlay(message);
    if (ytChoice) {
      emit({ type: 'status', label: 'Choosing something you might like\u2026' });
      try {
        const picked = await ai.pickSearchQuery({
          message,
          history: chatHistory,
          memory,
          config,
          shouldStop,
          timeoutMs: 15000,
        });
        if (stopNow() || shouldStop()) throw new StopError();
        if (picked?.query) {
          fast = { kind: 'youtubeSearch', query: picked.query, play: true };
          emit({
            type: 'status',
            label: picked.source === 'model' ? `Picked "${picked.query}" for you.` : `Using "${picked.query}" for you.`,
          });
        }
      } catch (error) {
        if (error instanceof StopError || stopNow() || shouldStop()) throw new StopError();
      }
    }
  }
  if (fast && !shouldStop()) {
    const runFastStep = async (rawAction, fn) => {
      if (stopNow()) throw new StopError();
      await isPaused();
      if (stopNow()) throw new StopError();
      const action = validatePlan([rawAction], config)[0];
      const label = describeAIAction(action);
      if (approveAction && isSensitiveAction(action)) {
        emit({ type: 'approval', label: `Confirmation needed: ${label}` });
        const verdict = await approveAction(action, true);
        if (stopNow()) throw new StopError();
        if (verdict !== 'approved') throw new Error(`Skipped "${label}" because it was declined.`);
      }
      const index = steps.length;
      steps.push(label);
      plan.push(action);
      actedThisMessage += 1;
      onStep(label, index, index + 1);
      onPlan([...steps]);
      emit({ type: 'action', label, detail: JSON.stringify(action), index });
      try {
        await fn(action);
        lastInfo = await getPageInfo().catch(() => lastInfo);
        emit({ type: 'result', label, status: 'ok', url: lastInfo.url });
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        steps[index] = `${label} — failed`;
        onStep(steps[index], index, index + 1);
        emit({ type: 'result', label, status: 'error', error: error.message });
        throw error;
      }
      return action;
    };
    const viaFastExecutor = (action) => runActions([action], {
      onStep: () => {},
      appUrl,
      shouldStop,
      actionTimeoutMs: config.actionTimeoutMs,
      retries: config.retries,
      describe: describeAIAction,
    });

    try {
      await startBrowserOnce();
      let fastAnswer = '';
      if (fast.kind === 'navigate') {
        const navAction = validatePlan([{ action: 'navigate', url: fast.target }], config)[0];
        let targetHost = '';
        let targetPath = '/';
        try {
          const u = new URL(navAction.target);
          targetHost = u.hostname.toLowerCase().replace(/^www\./, '');
          targetPath = u.pathname || '/';
        } catch { /* validatePlan already checked the URL */ }
        if (targetHost && (await peekHost()) === targetHost && targetPath === '/') {
          // Already on this site in the open tab: continue there, no reload.
          lastInfo = await getPageInfo().catch(() => lastInfo);
          fastAnswer = `Already on ${targetHost}.`;
        } else {
          await runFastStep({ action: 'navigate', url: fast.target }, viaFastExecutor);
          let host = fast.target;
          try { host = new URL(lastInfo.url).hostname.replace(/^www\./, ''); } catch { /* keep target */ }
          fastAnswer = `Opened ${host}.`;
        }
      } else if (fast.kind === 'youtubeSearch') {
        if ((await peekHost()) === 'youtube.com') {
          await runFastStep({ action: 'search', query: fast.query, site: 'youtube' }, viaFastExecutor);
        } else {
          const resultsUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(fast.query)}`;
          await runFastStep({ action: 'navigate', url: resultsUrl }, viaFastExecutor);
        }
        if (fast.play) {
          await runFastStep({ action: 'openResult', index: 1 }, viaFastExecutor);
          lastInfo = await getPageInfo().catch(() => lastInfo);
          if (!/youtube\.com\/(watch|shorts)|\.be\//.test(lastInfo.url || '')) {
            throw new Error('The first result did not open as a video.');
          }
          // YouTube sets document.title asynchronously after a watch page
          // opens. Wait briefly so the reply names the real video instead of
          // showing the bare site title "YouTube".
          let cleanTitle = String(lastInfo.title || '').replace(/\s*-\s*YouTube$/i, '').trim();
          for (let attempt = 0; attempt < 8 && (!cleanTitle || /^youtube$/i.test(cleanTitle)); attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            if (stopNow()) throw new StopError();
            lastInfo = await getPageInfo().catch(() => lastInfo);
            cleanTitle = String(lastInfo.title || '').replace(/\s*-\s*YouTube$/i, '').trim();
          }
          if (cleanTitle && !/^youtube$/i.test(cleanTitle) && !titleMatchesTopic(fast.query, cleanTitle)) {
            throw new Error(`The first result ("${cleanTitle}") does not match the search "${fast.query}".`);
          }
          fastAnswer = cleanTitle && !/^youtube$/i.test(cleanTitle)
            ? `Now playing: ${cleanTitle}`
            : 'The video is now playing.';
        } else {
          fastAnswer = `Search results for "${fast.query}" are on YouTube.`;
        }
      } else if (fast.kind === 'whatsappSearch') {
        if ((await peekHost()) !== 'web.whatsapp.com') {
          await runFastStep({ action: 'navigate', url: 'https://web.whatsapp.com' }, viaFastExecutor);
        }
        await runFastStep({ action: 'search', query: fast.query, site: 'whatsapp' }, viaFastExecutor);
        fastAnswer = `Search results for "${fast.query}" are visible on WhatsApp.`;
      } else {
        await runFastStep({ action: 'search', query: fast.query, site: fast.site }, viaFastExecutor);
        fastAnswer = `Search results for "${fast.query}" are on ${fast.site}.`;
      }
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return {
        ...lastInfo,
        answer: fastAnswer,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: true,
        completed: true,
        mode: 'chat',
      };
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      emit({ type: 'done', label: 'Reply ready.', status: 'error' });
      return {
        ...lastInfo,
        answer: `I could not complete "${String(message || '').slice(0, 200)}": ${error.message}`,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: steps.length > 0,
        completed: false,
        mode: 'chat',
      };
    }
  }

  const transcript = [];
  let answer = '';
  // Do NOT open the browser just because a previous task tab was closed:
  // a greeting like "hello" is plain conversation and must not spawn a blank
  // task tab. The tab is started lazily by the first real browser action (or
  // the wantsAction observation below); startTaskTab() clears the stale flag.
  const wantsAction = looksLikeActionRequest(message);
  let forcedPushes = 0;

  // Observe the already-open tab before the first model decision so actions
  // target real labels and already-satisfied goals are not re-navigated.
  // Best-effort: failures here fall back to acting blind as before.
  if (wantsAction && !shouldStop()) {
    try {
      await startBrowserOnce();
      const obs = await observe().catch(() => null);
      if (usableObservation(obs)) initialObservation = obs;
    } catch {
      // Browser will be started (and errors surfaced) at execution time.
    }
  }

  for (let round = 0; round <= maxToolRounds; round += 1) {
    if (stopNow()) throw new StopError();
    await isPaused();
    if (stopNow()) throw new StopError();
    if (Date.now() > deadline) break;

    let decision;
    try {
      decision = await ask(transcript);
    } catch (error) {
      if (stopNow()) throw new StopError();
      // Falling back to a plain chat request keeps conversation working when a
      // model cannot follow the structured protocol.
      try {
        const plain = await ai.chatReply(transcript.length ? [...transcript] : null, {
          history: chatHistory, message, config, memory, shouldStop,
        });
        // The plain fallback can itself return a printed tool call
        // ({"action":"click",...}). Execute it instead of showing raw JSON.
        const recovered = ai.textToDecision ? ai.textToDecision(plain) : null;
        if (recovered && recovered.action) {
          decision = recovered;
        } else if (recovered && recovered.decision === 'done') {
          answer = recovered.message || '';
          break;
        } else {
          answer = plain;
          break;
        }
      } catch (plainError) {
        throw isRequestFailed(plainError) ? plainError : error;
      }
    }

    // A plain text reply is a conversation turn — never force an action.
    if (decision.kind === 'reply') {
      const reply = decision.message || '';
      // Exception: the user explicitly asked for a browser action and the
      // model only TALKED about it. Push exactly once, with the forced
      // instruction, before accepting the prose as the answer.
      // `plan` is the whole conversation, so counting it here meant the guard
      // only ever fired on the first action of a session: after one scroll,
      // "scroll again" was accepted as prose. Ask whether THIS message has
      // produced any action yet instead.
      // Fire whenever this message has not yet reached the goal it asked for,
      // not only when nothing has run. "Search YouTube ... and open the most
      // relevant one" ran the search, then the model answered "the video is
      // starting" without ever opening a video; `actedThisMessage > 0` let
      // that through because *something* had happened.
      if (forcedPushes < 2 && wantsAction && !goalLooksReached(message, plan, lastPage()) && claimsActionWithoutDoing(reply)) {
        forcedPushes += 1;
        answer = reply;
        transcript.push({ role: 'assistant', content: reply });
        transcript.push({
          role: 'user',
          content: JSON.stringify({
            error: 'You described the action in words, but no tool was called, so nothing happened in the browser.',
            // Naming the exact call is what makes small local models comply;
            // a general "use the tool" just gets paraphrased again.
            instruction: `Call the tool for this request now. Reply with ONLY the call, no prose: ${expectedCallHint(message, plan[plan.length - 1], plan)}.`,
          }),
        });
        emit({ type: 'status', label: 'Taking action in the browser…' });
        continue;
      }
      // Still not done and the model keeps narrating: do one last explicit push
      // before handing over an answer that does not match the page.
      if (forcedPushes < 2 && wantsAction && !goalLooksReached(message, plan, lastPage())) {
        forcedPushes += 1;
        transcript.push({ role: 'assistant', content: reply });
        transcript.push({
          role: 'user',
          content: `The request is not finished yet: the page is ${lastPage()?.url || 'unknown'} and the goal asked for ${describeGoal(message)}. Reply with ONLY the next call, no prose: ${expectedCallHint(message, plan[plan.length - 1], plan)}.`,
        });
        emit({ type: 'status', label: 'Completing the request…' });
        continue;
      }
      answer = reply;
      if (answer) break;
      failures += 1;
      if (failures >= MAX_FAILURES) throw new Error('The AI kept returning empty replies.');
      continue;
    }

    // The model chose to stop with a short status message after acting.
    if (decision.decision === 'done' && !decision.action) {
      answer = decision.message || '';
      if (answer && round > 0) break;
      if (round === 0 && !answer) {
        answer = '';
        break;
      }
      // "done" with a message but no text reply: treat it as the answer.
      if (answer) break;
    }

    const proposed = decision.action;
    if (!proposed) {
      failures += 1;
      if (failures >= MAX_FAILURES) throw new Error('The AI returned an unexpected decision format.');
      continue;
    }

    let action;
    try {
      action = validatePlan([proposed], config)[0];
    } catch (error) {
      failures += 1;
      const msg = `Rejected action: ${error.message}`;
      transcript.push(toolEcho([proposed]));
      transcript.push({ role: 'user', content: JSON.stringify({ error: msg, instruction: 'That tool call was invalid. Fix it or just reply in plain text.' }) });
      emit({ type: 'error', label: msg });
      if (failures >= MAX_FAILURES) throw new Error(msg);
      continue;
    }

    const label = describeAIAction(action);
    // Refuse to re-execute the identical action that just failed: send the
    // error back instead so the model picks a different approach/target.
    if (actionSignature(action) === lastFailedSignature && lastFailedSignature) {
      failures += 1;
      const msg = `Rejected action: ${label} already failed (${lastFailureError}). Choose a different action or target from the latest observation.`;
      transcript.push(toolEcho([proposed]));
      transcript.push({ role: 'user', content: JSON.stringify({ error: msg, instruction: 'Do not repeat the failed call. Pick a different approach using the latest observation.' }) });
      emit({ type: 'error', label: msg });
      if (failures >= MAX_FAILURES) throw new Error(msg);
      continue;
    }
    if (approveAction && isSensitiveAction(action)) {
      emit({ type: 'approval', label: `Confirmation needed: ${label}` });
      const verdict = await approveAction(action, true);
      if (stopNow()) throw new StopError();
      if (verdict !== 'approved') {
        transcript.push(toolEcho([proposed]));
        transcript.push({ role: 'user', content: JSON.stringify({ error: 'The user declined this action.', instruction: 'Do not retry it. Explain or ask how to proceed.' }) });
        continue;
      }
    }

    await startBrowserOnce();

    const index = steps.length;
    steps.push(label);
    plan.push(action);
    actedThisMessage += 1;
    onStep(label, index, index + 1);
    onPlan([...steps]);
    emit({ type: 'action', label, detail: JSON.stringify(action), index });

    try {
      const part = await runActions([action], {
        onStep: (stepLabel) => onStep(stepLabel, index, index + 1),
        appUrl,
        shouldStop,
        actionTimeoutMs: config.actionTimeoutMs,
        retries: config.retries,
        describe: describeAIAction,
      });
      failures = 0;
      lastFailedSignature = null;
      lastFailureError = '';
      if (part.screenshotFile) screenshotFile = part.screenshotFile;
      if (part.read) readInfo = part.read;
      lastInfo = { title: part.title || '', url: part.url || '' };
      const observation = await observe().catch(() => null);
      if (observation) lastInfo = { title: observation.title || lastInfo.title, url: observation.url || lastInfo.url };
      transcript.push(toolEcho(decision.calls || [proposed]));
      transcript.push(promptManager.browserResultMessage({ action: label, status: 'ok', observation }));
      emit({ type: 'result', label, status: 'ok', url: lastInfo.url });
      if (action.type === 'read') {
        // Read results usually deserve a summary — let the user keep chatting.
        const text = String(part.actionResult?.text || '').slice(0, 600);
        if (text) readInfo = part.read;
      }
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      failures += 1;
      lastFailedSignature = actionSignature(action);
      lastFailureError = error.message;
      const observation = await observe().catch(() => null);
      transcript.push(toolEcho(decision.calls || [proposed]));
      transcript.push(promptManager.browserResultMessage({ action: label, status: 'error', error: error.message, observation }));
      steps[index] = `${label} — failed`;
      onStep(steps[index], index, index + 1);
      emit({ type: 'result', label, status: 'error', error: error.message });
      if (failures >= MAX_FAILURES) {
        answer = `I tried "${label}" but it failed: ${error.message}`;
        break;
      }
    }
  }

  // If the model only ever acted, ask it to describe what it did.
  if (!answer && steps.length) {
    try {
      answer = await ai.chatReply(transcript, {
        history: chatHistory, message, config, memory, shouldStop,
      });
    } catch (error) {
      if (stopNow()) throw new StopError();
    }
    // Never present a printed tool call as the final answer text.
    if (answer && ai.textToDecision && ai.textToDecision(answer)?.action) {
      answer = '';
    }
    if (!answer) {
      answer = `Done — ${steps.length} step${steps.length === 1 ? '' : 's'} completed${lastInfo.title ? ` (now on: ${lastInfo.title})` : ''}.`;
    }
  }
  if (!answer && !steps.length) {
    answer = '';
  }

  // Collect result links once at the end instead of after every action;
  // per-step collection cost seconds on multi-step tasks for the same chips.
  if (steps.length && !links.length) {
    links.push(...(await require('./controller').getPageLinks(6).catch(() => [])));
  }

  // De-duplicate links.
  const seen = new Set();
  const uniqueLinks = links.filter((link) => {
    const key = link.href || link.url || link.text;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 6);

  emit({
    type: 'done',
    label: steps.length ? 'Reply ready.' : 'Replied.',
    status: 'ok',
  });

  return {
    ...lastInfo,
    answer,
    steps: [...steps],
    plan,
    links: uniqueLinks,
    content: readInfo ? readInfo.text : '',
    read: readInfo,
    screenshotFile,
    acted: steps.length > 0,
    completed: true,
    mode: 'chat',
  };
}

module.exports = {
  runChatMessage,
  MAX_TOOL_ROUNDS,
  looksLikeActionRequest,
  parseWhatsAppSend,
  parseWhatsAppCall,
  parseCalculatorRequest,
  evalCalcExpression,
  parseYouTubeTrailerPlay,
  parseYouTubeChoicePlay,
  parseFastCommand,
  splitCommandLines,
  actionSignature,
  usableObservation,
  isCleanQuery,
  titleMatchesTopic,
  goalLooksReached,
  expectedCallHint,
};
