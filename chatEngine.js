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
const userMemory = require('./userMemory');
const conversationContext = require('./conversationContext');
const {
  resolveFollowUp,
  resolveClarificationReply,
  siteFromUrl,
  topicForContext,
  activeSiteForContext,
  formatComparison,
  formatResultsList,
  cleanMessage,
} = require('./followUpResolver');
const { verifyActionOutcome, verifyGoalAchievement } = require('./verification');
const { parseCommandSequence } = require('./intentRouter');
const { validatePlan, describeAIAction } = require('./aiPlan');
const { isSensitiveAction } = require('./toolRegistry');
const { runActions, StopError } = require('./automation');
const controller = require('./controller');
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
  samePageUrl,
  IN_USE,
} = controller;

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

// Questions about the currently open page. They are answered from the real
// page text (never from model guesses) and ask which page when none is open.
const PAGE_QUESTION_PATTERNS = [
  // Specific "about/summary" wording first, so "what is this page about" is
  // classified as a summary rather than the shorter identity pattern.
  ['summary', /\bwhat(?:'s| is)\s+this\s+(?:page|website|web\s*site|site)\s+about\b/i],
  ['summary', /\b(?:summarize|summarise|give\s+me\s+a\s+summary\s+of|summary\s+of|overview\s+of)\s+(?:this|the\s+(?:current|open))\s+(?:page|website|web\s*site|site|webpage|web\s*page|article|content)\b/i],
  ['summary', /\bwhat\s+does\s+this\s+(?:page|website|web\s*site|site|webpage)\s+(?:say|contain|talk\s+about|show)\b/i],
  ['identity', /\bwhat(?:'s| is| are)\s+(?:on\s+)?(?:this|the)\s+(?:website|web\s*site|site|page|webpage|web\s*page)\b/i],
  ['identity', /\bwhat\s+(?:website|web\s*site|site|page|webpage)\s+(?:is\s+this|am\s+i\s+(?:on|looking\s+at)|are\s+we\s+on)\b/i],
  ['identity', /\bwhat\s+am\s+i\s+(?:looking\s+at|seeing)\b/i],
  ['location', /\b(?:what\s+page\s+am\s+i\s+on|where\s+am\s+i(?:\s+right\s+now)?)\b/i],
  ['suitability', /\b(?:is|are)\s+(?:this|it|the\s+(?:page|site|website|webpage|course|program|tool|service|platform))\b[^.?!]{0,60}\b(?:suitable|good|free|paid|worth|safe|legit|reliable|beginner|beginners|for\s+beginners|expensive|cost|costs|pricing|price)\b/i],
  ['suitability', /\bis\s+this\s+(?:suitable\s+for\s+beginners|good\s+for\s+beginners|beginner[-\s]?friendly|free|good|worth\s+it|safe|legit)\b/i],
  ['cost', /\bdoes\s+(?:this|it)\s+cost\s+(?:anything|money)?\b/i],
];

function detectPageQuestion(message) {
  const text = String(message || '').trim();
  if (!text || text.includes('\n')) return null;
  for (const [kind, re] of PAGE_QUESTION_PATTERNS) {
    if (re.test(text)) return kind;
  }
  return null;
}

function pageQuestionNoticeForNoPage() {
  return 'Which page do you mean? No website is open in the task tab yet — ask me to open one first, then I can answer from that page.';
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
// Clauses the single-intent fast paths know how to honour. Anything else after
// "and/then" used to be cut off and silently ignored ("search X on github then
// scroll down" only searched), so those requests now go to the router/model.
const FAST_HANDLED_CLAUSE = /^\s+(?:and\s+then|then|and)\s+(?:play|watch|open)\b/i;

function hasUnhandledClause(value, { allowPlay = false } = {}) {
  const text = String(value || '');
  const clause = FAST_CLAUSE_CUT.exec(text);
  if (clause) return !(allowPlay && FAST_HANDLED_CLAUSE.test(clause[0]));
  return /\s+then\b/i.test(text) && !(allowPlay && /\s+then\s+(?:play|watch|open)\b/i.test(text));
}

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
      if (hasUnhandledClause(rest, { allowPlay: true })) return null;
      const query = cutFastClause(rest).replace(/\s+on\s+youtube\.?$/i, '').trim();
      if (!query || isChoiceDelegationQuery(query) || !isCleanQuery(query)) return null;
      return { kind: 'youtubeSearch', query, play: /\b(?:^|\s)(?:and\s+then|then|and)?\s*(?:play|watch|open)\b/i.test(rest) };
    }
    const play = /\b(?:play|watch)\s+(.+)$/i.exec(text);
    if (play) {
      if (hasUnhandledClause(play[1], { allowPlay: true })) return null;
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
      if (hasUnhandledClause(searchAny[1])) return null;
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
  conversationId = 'default',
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
  const rawMessage = String(message || '').trim();
  const singleLineMessage = rawMessage.length > 0 && !rawMessage.includes('\n');
  const shortMessage = rawMessage.length > 0 && rawMessage.length <= 280;
  const ctx = conversationContext.loadContext(conversationId, chatHistory);
  const verificationRecords = [];
  let recoveryAttempts = 0;

  // ---- Per-turn helpers: page snapshots, strict verification, results -----
  const snapshotPage = async () => {
    const info = await getPageInfo().catch(() => ({ title: '', url: '' }));
    return { url: String(info?.url || ''), title: String(info?.title || '') };
  };

  const recordVerification = (rawAction, action, before, after, extra = {}, error = null, strategy = '') => {
    let outcome;
    try {
      outcome = verifyActionOutcome({
        action: action || rawAction,
        before,
        after,
        error: error ? (error.message || String(error)) : '',
        extra,
      });
    } catch {
      outcome = { passed: true, summary: 'Verification metadata unavailable.', checks: [] };
    }
    const record = {
      action: action || rawAction || { type: 'unknown' },
      strategy: strategy || '',
      passed: Boolean(outcome.passed),
      summary: String(outcome.summary || ''),
      ...(outcome.cause ? { cause: String(outcome.cause) } : {}),
      ...(outcome.suggestedRetryStrategy ? { suggestedRetryStrategy: String(outcome.suggestedRetryStrategy) } : {}),
      checks: Array.isArray(outcome.checks) ? outcome.checks : [],
      at: Date.now(),
    };
    verificationRecords.push(record);
    return record;
  };

  const captureSearchResults = async (limit = 10) => {
    try {
      const rows = await controller.extractSearchResults(limit);
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  };

  const isResultsLikeUrl = (value) => /[?&](?:q|search_query|search|k|query)=|\/results(?:\b|\/|\?)|\/search(?:\b|\/|\?)/i.test(String(value || ''));

  // Persist how an executed action changed the conversation context.
  const syncRunContext = ({
    actions = [],
    action = null,
    url = '',
    title = '',
    searchResults = undefined,
    query = '',
    site = '',
    objective = '',
    topic = '',
    requestedCount = null,
    clearResults = false,
  } = {}) => {
    try {
      const lastAction = action || actions[actions.length - 1] || null;
      const hasActions = Boolean(lastAction) || actions.length > 0;
      conversationContext.updateContextAfterAction(ctx, {
        action: lastAction,
        url: url || '',
        title: title || '',
        ...(Array.isArray(searchResults) ? { searchResults } : {}),
        ...(objective ? { objective } : {}),
        ...(hasActions ? { status: 'running' } : {}),
        ...(query ? { query } : {}),
        ...(site ? { site, activeSite: site } : {}),
        ...(topic ? { topic } : {}),
        ...(requestedCount !== null && requestedCount !== undefined ? { requestedCount } : {}),
        ...(clearResults ? { clearResults: true } : {}),
      });
    } catch {
      // Context sync is an enhancement; never fail a reply over it.
    }
  };

  // Attach strict verification metadata + recovery count, persist the
  // conversation context (history, current page, pending clarification) and
  // return the result. Every return path in this function goes through here.
  const finalizeResult = (result) => {
    const keepPending = Boolean(result?.keepPending);
    const publicResult = { ...(result || {}) };
    delete publicResult.keepPending;
    const actions = [...verificationRecords];
    const failedAction = actions.find((record) => !record.passed);
    let goal = null;
    try {
      if (publicResult.plan?.length && (publicResult.acted || publicResult.steps?.length)) {
        goal = verifyGoalAchievement({
          objective: message,
          plan: publicResult.plan,
          executed: publicResult.plan,
          page: { url: publicResult.url || '', title: publicResult.title || '' },
          verifications: actions,
          completed: publicResult.completed !== false,
        });
      }
    } catch {
      goal = null;
    }
    const passed = goal ? Boolean(goal.passed) : !failedAction;
    const cause = !passed
      ? ((failedAction && (failedAction.cause || failedAction.summary))
        || (goal && (goal.cause || goal.summary))
        || 'The action could not be verified.')
      : '';
    const retry = !passed
      ? ((failedAction && failedAction.suggestedRetryStrategy)
        || (goal && goal.suggestedRetryStrategy)
        || '')
      : '';
    const verification = {
      passed,
      summary: goal
        ? goal.summary
        : actions.length
          ? (failedAction ? failedAction.summary : `Verified ${actions.length} action${actions.length === 1 ? '' : 's'}.`)
          : 'No browser action verification required.',
      ...(cause ? { cause } : {}),
      ...(retry ? { suggestedRetryStrategy: retry } : {}),
      ...(goal ? { goal } : {}),
      actions,
    };
    const out = {
      ...publicResult,
      mode: publicResult.mode || 'chat',
      verification,
      recoveryAttempts,
    };
    try {
      if (out.url || out.title) {
        conversationContext.updateContextAfterAction(ctx, { url: out.url || '', title: out.title || '' });
      }
      if (!keepPending && out.acted && ctx.pending) conversationContext.clearPendingClarification(ctx);
      if (ctx.currentTaskObjective && !ctx.pending && ctx.taskCompletionStatus === 'running') {
        ctx.taskCompletionStatus = out.completed === false ? 'failed' : 'completed';
      }
      conversationContext.finishTurn(ctx, { message, answer: String(out.answer || '') });
      conversationContext.saveContext(ctx);
    } catch {
      // Persistence is an enhancement; never fail a reply over it.
    }
    return out;
  };

  // ---- Browser page observation for grounded answers ----------------------
  const readObservedPage = async () => {
    const info = await getPageInfo().catch(() => ({ title: '', url: '' }));
    const infoUrl = String(info?.url || '');
    const infoTitle = String(info?.title || '');
    if (!/^https?:\/\//i.test(infoUrl) || infoUrl === 'about:blank') {
      return { url: '', title: infoTitle, headings: [], text: '', hasPage: false };
    }
    let pageData = null;
    try {
      const session = controller.getSession?.();
      const livePage = session && session.page && !session.page.isClosed() ? session.page : null;
      if (livePage && typeof controller.readPageContent === 'function') {
        pageData = await controller.readPageContent();
      }
    } catch {
      pageData = null;
    }
    return {
      url: String(pageData?.url || infoUrl),
      title: String(pageData?.title || infoTitle || ''),
      headings: Array.isArray(pageData?.headings) ? pageData.headings.filter(Boolean).slice(0, 12) : [],
      text: String(pageData?.text || ''),
      hasPage: true,
    };
  };

  // ---- Deterministic follow-up / clarification plan executor --------------
  const runFollowUpPlan = async (followUp) => {
    const strategy = followUp.strategy || '';
    const followUpMeta = {
      type: followUp.type,
      strategy,
      resolvedReference: followUp.resolvedReference || null,
      objective: followUp.objective || '',
    };
    const baseResult = (extra = {}) => ({
      ...lastInfo,
      steps: [...steps],
      plan: [...plan],
      links: [],
      content: '',
      read: null,
      screenshotFile: fastShot || null,
      acted: false,
      completed: true,
      mode: 'chat',
      followUp: followUpMeta,
      intent: { kind: 'follow_up', strategy },
      ...extra,
    });

    if (followUp.type === 'reply') {
      conversationContext.clearPendingClarification(ctx);
      emit({ type: 'done', label: 'Replied.', status: 'ok' });
      return finalizeResult(baseResult({
        answer: followUp.answer || '',
        followUp: { ...followUpMeta, reply: true },
      }));
    }

    if (followUp.type === 'clarify') {
      conversationContext.setPendingClarification(ctx, {
        question: followUp.question,
        kind: followUp.pending?.kind || 'clarification',
        instructions: followUp.pending?.instructions || rawMessage,
        topic: followUp.pending?.topic || '',
        site: followUp.pending?.site || '',
        mode: followUp.pending?.mode || '',
        ordinal: followUp.pending?.ordinal ?? null,
        requestedCount: followUp.pending?.requestedCount ?? null,
      });
      emit({ type: 'done', label: 'Clarification needed.', status: 'ok' });
      return finalizeResult(baseResult({
        answer: followUp.question,
        keepPending: true,
        followUp: {
          ...followUpMeta,
          clarification: true,
          question: followUp.question,
          pending: followUp.pending || null,
        },
        clarification: {
          question: followUp.question,
          pending: followUp.pending || null,
        },
      }));
    }

    if (followUp.type === 'compare') {
      conversationContext.clearPendingClarification(ctx);
      const answer = formatComparison(followUp.items, followUp.topic || topicForContext(ctx));
      emit({ type: 'done', label: 'Compared captured results.', status: 'ok' });
      return finalizeResult(baseResult({
        answer,
        compare: { count: followUp.items?.length || 0, topic: followUp.topic || topicForContext(ctx) },
      }));
    }

    // Everything below executes real browser actions; any pending
    // clarification is being acted on now.
    conversationContext.clearPendingClarification(ctx);
    await startBrowserOnce();
    let followUpSearchResults = null;
    let followUpSearchCaptured = false;

    const viaFollowUpExecutor = (action) => runActions([action], {
      onStep: () => {},
      appUrl,
      shouldStop,
      actionTimeoutMs: config.actionTimeoutMs,
      retries: config.retries,
      describe: describeAIAction,
    });

    const captureLimitFor = (min = 10) => Math.max(10, Math.min(Number(min) || 10, 20));

    const runFollowUpStep = async (rawAction, fn, { captureLimit = 10 } = {}) => {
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
      const before = await snapshotPage();
      let resultRows = null;
      try {
        await fn(action);
        lastInfo = await getPageInfo().catch(() => lastInfo);
        if (action.type === 'search' || (action.type === 'navigate' && isResultsLikeUrl(lastInfo.url))) {
          resultRows = await captureSearchResults(captureLimit);
          if (action.type === 'search') {
            followUpSearchResults = resultRows;
            followUpSearchCaptured = true;
          }
        }
        const after = await snapshotPage();
        const record = recordVerification(rawAction, action, before, after, {
          ...(resultRows ? { searchResults: resultRows } : {}),
        }, null, strategy || 'follow_up');
        emit({
          type: 'result',
          label,
          status: 'ok',
          url: lastInfo.url,
          verification: { passed: record.passed, summary: record.summary },
        });
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        const after = await snapshotPage();
        const record = recordVerification(rawAction, action, before, after, {}, error, strategy || 'follow_up');
        steps[index] = `${label} — failed`;
        onStep(steps[index], index, index + 1);
        emit({
          type: 'result',
          label,
          status: 'error',
          error: error.message,
          verification: { passed: false, summary: record.summary },
        });
        throw error;
      }
      return action;
    };

    if (followUp.type === 'search') {
      const query = String(followUp.query || '').trim();
      const site = String(followUp.site || activeSiteForContext(ctx) || '').trim();
      if (!query) throw new Error('No search query was resolved.');
      await runFollowUpStep({ action: 'search', query, ...(site ? { site } : {}) }, viaFollowUpExecutor);
      const rows = followUpSearchCaptured ? followUpSearchResults : ctx.previousSearchResults;
      let answer;
      if (followUp.thenCompare) {
        const top = (rows || []).slice(0, Math.max(2, Math.min(Number(followUp.thenCompare) || 3, 5)));
        answer = `Searched${site ? ` on ${site}` : ''} for "${query}".\n${formatComparison(top, query)}`;
      } else {
        answer = `Search results for "${query}" are on ${site || 'the web'}.`;
      }
      syncRunContext({
        actions: [...plan],
        url: lastInfo.url || '',
        title: lastInfo.title || '',
        ...(followUpSearchCaptured ? { searchResults: followUpSearchResults } : {}),
        query,
        site,
        topic: query,
        objective: followUp.objective || message,
      });
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return finalizeResult(baseResult({
        ...lastInfo,
        answer,
        acted: true,
        completed: true,
      }));
    }

    if (followUp.type === 'count') {
      const count = Math.max(1, Math.min(Number(followUp.count) || 5, 20));
      const query = String(followUp.query || ctx.lastSearch?.query || topicForContext(ctx) || '').trim();
      const site = String(followUp.site || ctx.lastSearch?.site || activeSiteForContext(ctx) || '').trim();
      if (!query) throw new Error('No topic was resolved for the requested result count.');
      const existing = Array.isArray(ctx.previousSearchResults) ? ctx.previousSearchResults : [];
      const sameQuery = ctx.lastSearch?.query && ctx.lastSearch.query.toLowerCase() === query.toLowerCase();
      const sameSite = !site || !ctx.lastSearch?.site || String(ctx.lastSearch.site).toLowerCase() === site.toLowerCase();
      const needSearch = Boolean(followUp.forceSearch) || !existing.length || !sameQuery || !sameSite || existing.length < count;
      if (needSearch) {
        await runFollowUpStep(
          { action: 'search', query, ...(site ? { site } : {}) },
          viaFollowUpExecutor,
          { captureLimit: captureLimitFor(count) }
        );
      }
      const rows = (followUpSearchCaptured ? followUpSearchResults : existing) || [];
      const top = rows.slice(0, count);
      const answer = top.length
        ? formatResultsList(top, { count, query, site })
        : `No results were captured for "${query}"${site ? ` on ${site}` : ''}.`;
      syncRunContext({
        actions: [...plan],
        ...(needSearch ? { url: lastInfo.url || '', title: lastInfo.title || '' } : {}),
        ...(followUpSearchCaptured ? { searchResults: followUpSearchResults } : {}),
        query,
        site,
        topic: query,
        requestedCount: count,
        objective: followUp.objective || message,
      });
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return finalizeResult(baseResult({
        ...lastInfo,
        answer,
        acted: needSearch,
        completed: true,
      }));
    }

    if (followUp.type === 'navigate') {
      const url = String(followUp.url || '').trim();
      if (!/^https?:\/\//i.test(url)) throw new Error('No valid URL was resolved.');
      let host = String(followUp.site || siteFromUrl(url) || '').trim();
      await runFollowUpStep({ action: 'navigate', url }, viaFollowUpExecutor);
      try {
        host = new URL(lastInfo.url || url).hostname.replace(/^www\./, '');
      } catch {
        // Keep the site/URL fallback.
      }
      syncRunContext({
        actions: [...plan],
        url: lastInfo.url || url,
        title: lastInfo.title || '',
        site: followUp.site || siteFromUrl(lastInfo.url || url) || host,
        objective: followUp.objective || message,
      });
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return finalizeResult(baseResult({
        ...lastInfo,
        answer: `Opened ${host}.`,
        acted: true,
        completed: true,
      }));
    }

    if (followUp.type === 'back') {
      await runFollowUpStep({ action: 'back' }, viaFollowUpExecutor);
      const where = lastInfo.title || lastInfo.url || 'the previous page';
      syncRunContext({
        actions: [...plan],
        url: lastInfo.url || '',
        title: lastInfo.title || '',
        site: siteFromUrl(lastInfo.url || '') || '',
        objective: followUp.objective || message,
      });
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return finalizeResult(baseResult({
        ...lastInfo,
        answer: `Went back. Now on: ${where}.`,
        acted: true,
        completed: true,
      }));
    }

    if (followUp.type === 'open_result') {
      const index = Number(followUp.index) || 1;
      const label = followUp.title ? `"${followUp.title}" (#${index})` : `result #${index}`;
      const openAction = validatePlan([{ action: 'openResult', index }], config)[0];
      const before = await snapshotPage();
      let openError = null;
      try {
        await runFollowUpStep({ action: 'openResult', index }, viaFollowUpExecutor);
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        openError = error;
      }
      if (!openError) {
        const after = await snapshotPage();
        if (!after.url || samePageUrl(before.url, after.url)) {
          openError = new Error(`Result #${index} did not open a different page.`);
        }
      }
      let recovered = false;
      if (openError && followUp.url) {
        // Deterministic recovery: the result URL was captured with the search,
        // so go straight to it instead of failing on a stale DOM position.
        recoveryAttempts += 1;
        emit({ type: 'status', label: 'Opening the saved result link directly\u2026' });
        try {
          await runFollowUpStep({ action: 'navigate', url: followUp.url }, viaFollowUpExecutor);
          recovered = true;
        } catch (recoverError) {
          if (recoverError instanceof StopError || stopNow()) throw new StopError();
          openError = recoverError;
        }
      }
      if (openError && !recovered) {
        emit({ type: 'done', label: 'Reply ready.', status: 'error' });
        return finalizeResult(baseResult({
          ...lastInfo,
          answer: `I couldn't open ${label}: ${openError.message}`,
          acted: steps.length > 0,
          completed: false,
          followUp: { ...followUpMeta, failed: true },
        }));
      }
      syncRunContext({
        action: openAction,
        actions: [openAction],
        url: lastInfo.url || followUp.url || '',
        title: lastInfo.title || '',
        objective: followUp.objective || message,
      });
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return finalizeResult(baseResult({
        ...lastInfo,
        answer: `Opened ${label}${recovered ? ' (saved link)' : ''}.`,
        acted: true,
        completed: true,
        ...(recovered ? { recovered: true } : {}),
      }));
    }

    return null;
  };

  // Instant answers: greetings, thanks and questions about what the user told
  // Neo ("what's my name") need no model round, so they cost ~0s and can never
  // be answered wrongly by a model that does not see the older chat.
  const instant = shouldStop() ? null : userMemory.instantReply(message, { history: chatHistory });
  if (instant) {
    if (ctx.pending) conversationContext.clearPendingClarification(ctx);
    emit({ type: 'done', label: 'Replied.', status: 'ok' });
    return finalizeResult({
      title: '',
      url: '',
      answer: instant,
      steps: [],
      plan: [],
      links: [],
      content: '',
      read: null,
      screenshotFile: null,
      acted: false,
      completed: true,
      mode: 'chat',
      intent: { kind: 'instant' },
    });
  }
  // Facts told inside a bigger request ("I live in Pune, open maps") still count.
  userMemory.learnFrom(message);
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
  // Set when a deterministic step sequence fails part-way: the model continues
  // from the real page instead of the user getting a dead-end error.
  let resumeNote = '';
  let fastShot = null;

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
    if (resumeNote) {
      const note = resumeNote;
      resumeNote = '';
      const last = messages[messages.length - 1];
      if (last && last.role === 'user') last.content = `${last.content}\n\n${note}`;
    }
    // Append the tool round-trip (assistant decision + real tool result).
    for (const item of extra) messages.push(item);
    return ai.decideNextAction(messages, { config, shouldStop });
  }

  // ---- Grounded page Q&A: "what is this page", "is it free", "is this
  // suitable for beginners". Answers come only from the real loaded page text
  // (extractive fallback when the model is unavailable), and a question with
  // no page open asks which page instead of inventing one.
  const pageQuestionKind = singleLineMessage && shortMessage && !shouldStop()
    ? detectPageQuestion(rawMessage)
    : null;
  if (pageQuestionKind) {
    conversationContext.clearPendingClarification(ctx);
    const observed = await readObservedPage();
    if (!observed.hasPage) {
      const notice = pageQuestionNoticeForNoPage();
      conversationContext.setPendingClarification(ctx, {
        question: notice,
        kind: 'open_target',
        instructions: rawMessage,
      });
      emit({ type: 'done', label: 'Replied.', status: 'ok' });
      return finalizeResult({
        title: '',
        url: '',
        answer: notice,
        steps: [],
        plan: [],
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: false,
        completed: true,
        mode: 'chat',
        keepPending: true,
        intent: { kind: 'page_question', questionKind: pageQuestionKind, grounded: false },
        pageAnswer: { questionKind: pageQuestionKind, grounded: false, source: 'clarification' },
        clarification: { question: notice, pending: { kind: 'open_target' } },
      });
    }
    emit({ type: 'status', label: 'Reading the current page\u2026' });
    let answerInfo;
    try {
      answerInfo = await ai.answerFromPage({ question: rawMessage, page: observed, config, shouldStop });
    } catch (error) {
      if (error instanceof StopError || stopNow() || shouldStop()) throw new StopError();
      answerInfo = {
        answer: typeof ai.extractivePageAnswer === 'function' ? ai.extractivePageAnswer(rawMessage, observed) : '',
        source: 'fallback',
      };
    }
    const pageAnswer = String(answerInfo?.answer || '').trim()
      || 'The page does not contain enough readable text to answer that.';
    emit({ type: 'done', label: 'Replied.', status: 'ok' });
    return finalizeResult({
      ...lastInfo,
      title: observed.title || lastInfo.title || '',
      url: observed.url || lastInfo.url || '',
      answer: pageAnswer,
      steps: [],
      plan: [],
      links: [],
      content: '',
      read: null,
      screenshotFile: null,
      acted: false,
      completed: true,
      mode: 'chat',
      intent: {
        kind: 'page_question',
        questionKind: pageQuestionKind,
        grounded: true,
        source: answerInfo?.source || 'model',
      },
      pageAnswer: {
        questionKind: pageQuestionKind,
        grounded: true,
        source: answerInfo?.source || 'model',
        url: observed.url || '',
        title: observed.title || '',
        headingsCount: observed.headings.length,
        textLength: observed.text.length,
      },
    });
  }

  // Hydrate search results from an open results page when context has none
  // (e.g. the page was opened manually or context was cleared): "open the
  // second one" then still refers to what is really on screen.
  const hydrateContextResults = async () => {
    if (ctx.previousSearchResults?.length) return;
    const lastUrl = ctx.lastBrowserUrl || '';
    if (!/^https?:\/\//i.test(lastUrl) || !isResultsLikeUrl(lastUrl)) return;
    const rows = await captureSearchResults(10);
    if (!rows.length) return;
    conversationContext.updateContextAfterAction(ctx, {
      url: lastUrl,
      title: ctx.lastBrowserTitle || '',
      searchResults: rows,
      ...(ctx.lastSearch?.query ? { query: ctx.lastSearch.query } : {}),
      ...(ctx.lastSearch?.site ? { site: ctx.lastSearch.site } : {}),
    });
  };

  if (singleLineMessage && shortMessage && !shouldStop()) {
    if (!ctx.previousSearchResults?.length) await hydrateContextResults().catch(() => {});
  }

  // Deterministic follow-up resolver: runs before the fast path/router/model
  // so "open the second one", "compare the first two", "make it five instead",
  // "search on github instead", "do the same on github", "find something
  // better" and similar work from the stored context without a model round.
  const followUpPlan = singleLineMessage && shortMessage && !shouldStop()
    ? resolveFollowUp(rawMessage, ctx)
    : null;

  // Explicit follow-ups ("make it five instead", "search on github instead",
  // "do the same on wikipedia", "open the second one" …) are brand-new
  // instructions and must win over an older pending clarification. Bare
  // answers ("github", "cats", "2") do not match this list and are resolved
  // against the pending question below.
  const followUpOverridesPending = Boolean(followUpPlan && /^(?:cancel|go_back|open_previous_website|task_modification_(?:count|site)|cross_site_replay|compare_results|open_nth_result|open_best_result|open_last_result|open_next_result|pronoun_result|find_better_result|search_similar)$/.test(String(followUpPlan.strategy || '')));
  const directSpecializedRequest = Boolean(
    parseWhatsAppSend(rawMessage)
    || parseWhatsAppCall(rawMessage)
    || parseYouTubeTrailerPlay(rawMessage)
  );

  // Pending clarification answer: "github", "the second one", "five instead",
  // "cats" etc. resolve against the stored pending question.
  if (singleLineMessage && shortMessage && !shouldStop() && ctx.pending
    && !followUpOverridesPending && !directSpecializedRequest) {
    const clarified = resolveClarificationReply(rawMessage, ctx);
    if (clarified) {
      try {
        const resolved = await runFollowUpPlan(clarified);
        if (resolved) return resolved;
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        emit({ type: 'done', label: 'Reply ready.', status: 'error' });
        return finalizeResult({
          ...lastInfo,
          answer: `I could not complete that clarification: ${error.message}`,
          steps: [...steps],
          plan,
          links: [],
          content: '',
          read: null,
          screenshotFile: null,
          acted: steps.length > 0,
          completed: false,
          mode: 'chat',
          intent: { kind: 'follow_up', strategy: clarified.strategy || clarified.type },
          followUp: { type: clarified.type, strategy: clarified.strategy || '', failed: true },
        });
      }
    }
  }

  if (followUpPlan) {
    try {
      const followed = await runFollowUpPlan(followUpPlan);
      if (followed) return followed;
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      emit({ type: 'done', label: 'Reply ready.', status: 'error' });
      return finalizeResult({
        ...lastInfo,
        answer: `I could not complete that follow-up: ${error.message}`,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: null,
        acted: steps.length > 0,
        completed: false,
        mode: 'chat',
        intent: { kind: 'follow_up', strategy: followUpPlan.strategy || followUpPlan.type },
        followUp: {
          type: followUpPlan.type,
          strategy: followUpPlan.strategy || '',
          objective: followUpPlan.objective || '',
          failed: true,
        },
      });
    }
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
      const before = await snapshotPage();
      try {
        await fn(action);
        lastInfo = await getPageInfo().catch(() => lastInfo);
        const after = await snapshotPage();
        const record = recordVerification(rawAction, action, before, after, {}, null, 'whatsapp_send');
        emit({ type: 'result', label, status: 'ok', url: lastInfo.url, verification: { passed: record.passed, summary: record.summary } });
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        const after = await snapshotPage();
        const record = recordVerification(rawAction, action, before, after, {}, error, 'whatsapp_send');
        steps[index] = `${label} — failed`;
        onStep(steps[index], index, index + 1);
        emit({ type: 'result', label, status: 'error', error: error.message, verification: { passed: false, summary: record.summary } });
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
      syncRunContext({
        actions: [...plan],
        url: lastInfo.url || '',
        title: lastInfo.title || '',
        query: waSend.contact,
        site: 'whatsapp',
        objective: `Send WhatsApp message to ${waSend.contact}`,
      });
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return finalizeResult({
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
        intent: { kind: 'whatsapp_send', contact: waSend.contact },
      });
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      emit({ type: 'done', label: 'Reply ready.', status: 'error' });
      return finalizeResult({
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
        intent: { kind: 'whatsapp_send', contact: waSend.contact },
      });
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
      const before = await snapshotPage();
      try {
        await fn(action);
        lastInfo = await getPageInfo().catch(() => lastInfo);
        const after = await snapshotPage();
        const record = recordVerification(rawAction, action, before, after, {}, null, 'whatsapp_call');
        emit({ type: 'result', label, status: 'ok', url: lastInfo.url, verification: { passed: record.passed, summary: record.summary } });
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        const after = await snapshotPage();
        const record = recordVerification(rawAction, action, before, after, {}, error, 'whatsapp_call');
        steps[index] = `${label} — failed`;
        onStep(steps[index], index, index + 1);
        emit({ type: 'result', label, status: 'error', error: error.message, verification: { passed: false, summary: record.summary } });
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
      syncRunContext({
        actions: [...plan],
        url: lastInfo.url || '',
        title: lastInfo.title || '',
        query: waCall.contact,
        site: 'whatsapp',
        objective: `${waCall.kind === 'video' ? 'Video call' : 'Call'} ${waCall.contact} on WhatsApp`,
      });
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return finalizeResult({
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
        intent: { kind: 'whatsapp_call', contact: waCall.contact, callKind: waCall.kind },
      });
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      emit({ type: 'done', label: 'Reply ready.', status: 'error' });
      return finalizeResult({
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
        intent: { kind: 'whatsapp_call', contact: waCall.contact, callKind: waCall.kind },
      });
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
      const before = await snapshotPage();
      let searchRows = null;
      try {
        await fn(action);
        lastInfo = await getPageInfo().catch(() => lastInfo);
        if (action.type === 'search' || (action.type === 'navigate' && isResultsLikeUrl(lastInfo.url))) {
          searchRows = await captureSearchResults(10);
        }
        const after = await snapshotPage();
        const record = recordVerification(rawAction, action, before, after, {
          ...(searchRows ? { searchResults: searchRows } : {}),
        }, null, 'youtube_trailer');
        emit({ type: 'result', label, status: 'ok', url: lastInfo.url, verification: { passed: record.passed, summary: record.summary } });
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        const after = await snapshotPage();
        const record = recordVerification(rawAction, action, before, after, {}, error, 'youtube_trailer');
        steps[index] = `${label} — failed`;
        onStep(steps[index], index, index + 1);
        emit({ type: 'result', label, status: 'error', error: error.message, verification: { passed: false, summary: record.summary } });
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
      const beforeClick = await snapshotPage();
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
<<<<<<< HEAD
      if (!/youtube\.com\/(watch|shorts)|\.be\//.test(openedUrl) || !/trailer/i.test(openedTitle) || !titleMatchesTopic(ytTrailer.query, openedTitle)) {
        const errText = `Opened "${openedTitle || matched.matchedText}" which is not a matching trailer.`;
=======
      const afterClick = await snapshotPage();
      if (!/youtube\.com\/(watch|shorts)|\.be\//.test(openedUrl) || !/trailer/i.test(openedTitle)) {
        const errText = `Opened "${openedTitle || matched.matchedText}" which is not a trailer.`;
        const record = recordVerification({ action: 'click', target: matched.matchedText }, clickAction, beforeClick, afterClick, {}, new Error(errText), 'youtube_trailer');
>>>>>>> c2a1c7e27eb6e58948872990d9b9aaf357ba2a19
        steps[clickIndex] = `${clickLabel} — failed`;
        onStep(steps[clickIndex], clickIndex, clickIndex + 1);
        emit({ type: 'result', label: clickLabel, status: 'error', error: errText, verification: { passed: false, summary: record.summary } });
        throw new Error(errText);
      }
      const okRecord = recordVerification({ action: 'click', target: matched.matchedText }, clickAction, beforeClick, afterClick, {}, null, 'youtube_trailer');
      emit({ type: 'result', label: clickLabel, status: 'ok', url: openedUrl, verification: { passed: okRecord.passed, summary: okRecord.summary } });
      const cleanTitle = openedTitle.replace(/\s*-\s*YouTube$/i, '').trim();
      syncRunContext({
        actions: [...plan],
        url: openedUrl,
        title: openedTitle,
        query: ytTrailer.query,
        site: 'youtube',
        topic: ytTrailer.query,
        objective: `Play YouTube trailer for "${ytTrailer.query}"`,
      });
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return finalizeResult({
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
        intent: { kind: 'youtube_trailer', query: ytTrailer.query },
      });
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      emit({ type: 'done', label: 'Reply ready.', status: 'error' });
      return finalizeResult({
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
        intent: { kind: 'youtube_trailer', query: ytTrailer.query },
      });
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
  // Deterministic router: clear multi-step commands ("open github and search
  // for neo", "scroll down", "go back then take a screenshot") run without any
  // model round. It is all-or-nothing, so anything unclear still reaches the model.
  if (!fast && !shouldStop()) {
    const seq = parseCommandSequence(message, { isDelegation: isChoiceDelegationQuery, config });
    if (seq) fast = { kind: 'sequence', actions: seq.actions };
  }
  if (fast && !shouldStop()) {
    let capturedSearchResults = null;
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
      const before = await snapshotPage();
      let resultRows = null;
      try {
        await fn(action);
        lastInfo = await getPageInfo().catch(() => lastInfo);
        if (action.type === 'search' || (action.type === 'navigate' && isResultsLikeUrl(lastInfo.url))) {
          resultRows = await captureSearchResults(10);
          if (action.type === 'search' || resultRows.length) capturedSearchResults = resultRows;
        }
        const after = await snapshotPage();
        const record = recordVerification(rawAction, action, before, after, {
          ...(resultRows ? { searchResults: resultRows } : {}),
        }, null, 'fast_path');
        emit({
          type: 'result',
          label,
          status: 'ok',
          url: lastInfo.url,
          verification: { passed: record.passed, summary: record.summary },
        });
      } catch (error) {
        if (error instanceof StopError || stopNow()) throw new StopError();
        const after = await snapshotPage();
        const record = recordVerification(rawAction, action, before, after, {}, error, 'fast_path');
        steps[index] = `${label} — failed`;
        onStep(steps[index], index, index + 1);
        emit({
          type: 'result',
          label,
          status: 'error',
          error: error.message,
          verification: { passed: false, summary: record.summary },
        });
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
      } else if (fast.kind === 'sequence') {
        const seqExec = async (action) => {
          const part = await viaFastExecutor(action);
          if (part && part.screenshotFile) fastShot = part.screenshotFile;
        };
        for (const raw of fast.actions) {
          const beforeUrl = raw.action === 'openResult' ? (await getPageInfo().catch(() => lastInfo)).url : '';
          await runFastStep(raw, seqExec);
          if (raw.action === 'openResult') {
            lastInfo = await getPageInfo().catch(() => lastInfo);
            if (beforeUrl && lastInfo.url === beforeUrl) {
              throw new Error(`Result #${raw.index} did not open.`);
            }
          }
        }
        lastInfo = await getPageInfo().catch(() => lastInfo);
        const onVideo = /youtube\.com\/(watch|shorts)|youtu\.be\//.test(lastInfo.url || '');
        if (onVideo && fast.actions.some((a) => a.action === 'openResult')) {
          let cleanTitle = String(lastInfo.title || '').replace(/\s*-\s*YouTube$/i, '').trim();
          for (let attempt = 0; attempt < 8 && (!cleanTitle || /^youtube$/i.test(cleanTitle)); attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            if (stopNow()) throw new StopError();
            lastInfo = await getPageInfo().catch(() => lastInfo);
            cleanTitle = String(lastInfo.title || '').replace(/\s*-\s*YouTube$/i, '').trim();
          }
          fastAnswer = cleanTitle && !/^youtube$/i.test(cleanTitle) ? `Now playing: ${cleanTitle}` : 'The video is now playing.';
        } else {
          const doneSteps = steps.filter((label) => !/ — failed$/.test(label));
          fastAnswer = `Done: ${doneSteps.join(', then ').replace(/^(.)/, (c) => c.toLowerCase())}.`;
          if (lastInfo.title && !fast.actions.every((a) => a.action === 'screenshot')) {
            fastAnswer += ` Now on: ${lastInfo.title}.`;
          }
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
      // Remember what was searched / captured so follow-ups work next turn.
      const fastActions = [...plan];
      const lastSearchAction = [...fastActions].reverse().find((a) => a.type === 'search') || null;
      let fastQuery = lastSearchAction?.query || '';
      let fastSite = lastSearchAction?.site || '';
      if (!fastQuery && fast.kind === 'youtubeSearch') { fastQuery = fast.query || ''; fastSite = 'youtube'; }
      if (!fastQuery && fast.kind === 'whatsappSearch') { fastQuery = fast.query || ''; fastSite = 'whatsapp'; }
      if (!fastQuery && fast.kind === 'siteSearch') { fastQuery = fast.query || ''; fastSite = fast.site || ''; }
      if (!fastQuery && Array.isArray(fast.actions)) {
        const lastRawSearch = [...fast.actions].reverse().find((a) => a.action === 'search');
        if (lastRawSearch) { fastQuery = lastRawSearch.query || ''; fastSite = lastRawSearch.site || ''; }
      }
      if (!fastSite) fastSite = siteFromUrl(lastInfo.url || '') || '';
      if (capturedSearchResults === null && fastQuery && isResultsLikeUrl(lastInfo.url)) {
        capturedSearchResults = await captureSearchResults(10);
      }
      syncRunContext({
        actions: fastActions,
        url: lastInfo.url || '',
        title: lastInfo.title || '',
        ...(capturedSearchResults !== null ? { searchResults: capturedSearchResults } : {}),
        ...(fastQuery ? { query: fastQuery, topic: fastQuery } : {}),
        ...(fastSite ? { site: fastSite } : {}),
        objective: message,
      });
      emit({ type: 'done', label: 'Reply ready.', status: 'ok' });
      return finalizeResult({
        ...lastInfo,
        answer: fastAnswer,
        steps: [...steps],
        plan,
        links: [],
        content: '',
        read: null,
        screenshotFile: fastShot,
        acted: true,
        completed: true,
        mode: 'chat',
        intent: { kind: 'fast_path', fastKind: fast.kind },
      });
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
<<<<<<< HEAD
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
=======
      if (fast.kind === 'sequence') {
        // Do not dead-end: hand the request to the model together with what
        // already ran and what failed, so it continues from the real page.
        const doneSteps = steps.filter((label) => !/ — failed$/.test(label));
        resumeNote = `A fast path already ran these steps in the browser: ${doneSteps.length ? doneSteps.join('; ') : '(none)'}. It then failed: ${error.message}. Do NOT repeat the completed steps. Continue the user's request from the current page using the page observation, choosing a different approach for the part that failed.`;
        recoveryAttempts += 1;
        emit({ type: 'status', label: 'Adjusting the approach…' });
        fast = null;
      } else {
        emit({ type: 'done', label: 'Reply ready.', status: 'error' });
        return finalizeResult({
          ...lastInfo,
          answer: `I could not complete "${message}": ${error.message}`,
          steps: [...steps],
          plan,
          links: [],
          content: '',
          read: null,
          screenshotFile: null,
          acted: steps.length > 0,
          completed: false,
          mode: 'chat',
          intent: { kind: 'fast_path', fastKind: fast.kind, failed: true },
        });
      }
>>>>>>> c2a1c7e27eb6e58948872990d9b9aaf357ba2a19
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
    const before = await snapshotPage();
    let beforeElements;
    if (action.type === 'click') {
      const snap = await getPageSnapshot(40).catch(() => null);
      beforeElements = Array.isArray(snap?.elements) ? snap.elements : [];
    }

    try {
      const part = await runActions([action], {
        onStep: (stepLabel) => onStep(stepLabel, index, index + 1),
        appUrl,
        shouldStop,
        actionTimeoutMs: config.actionTimeoutMs,
        retries: config.retries,
        describe: describeAIAction,
      });
      if (failures > 0) recoveryAttempts += 1;
      failures = 0;
      lastFailedSignature = null;
      lastFailureError = '';
      if (part.screenshotFile) screenshotFile = part.screenshotFile;
      if (part.read) readInfo = part.read;
      lastInfo = { title: part.title || '', url: part.url || '' };
      const observation = await observe().catch(() => null);
      if (observation) lastInfo = { title: observation.title || lastInfo.title, url: observation.url || lastInfo.url };
      // Capture observable page evidence for strict verification metadata.
      let searchRows = null;
      if (action.type === 'search' || (action.type === 'navigate' && isResultsLikeUrl(lastInfo.url))) {
        searchRows = await captureSearchResults(10);
      }
      const extra = {};
      if (searchRows) extra.searchResults = searchRows;
      if (action.type === 'read') {
        extra.text = String(part.content || part.read?.text || part.actionResult?.excerpt || '');
      }
      if (action.type === 'click') {
        const snap = await getPageSnapshot(40).catch(() => null);
        extra.beforeElements = beforeElements || [];
        extra.afterElements = Array.isArray(snap?.elements) ? snap.elements : [];
      }
      const after = await snapshotPage();
      const record = recordVerification(proposed, action, before, after, extra, null, 'model');
      transcript.push(toolEcho(decision.calls || [proposed]));
      transcript.push(promptManager.browserResultMessage({ action: label, status: 'ok', observation }));
      emit({
        type: 'result',
        label,
        status: 'ok',
        url: lastInfo.url,
        verification: { passed: record.passed, summary: record.summary },
      });
      if (action.type === 'read') {
        // Read results usually deserve a summary — let the user keep chatting.
        const text = String(part.actionResult?.text || '').slice(0, 600);
        if (text) readInfo = part.read;
      }
      let ctxResults;
      let ctxQuery = '';
      let ctxSite = '';
      if (action.type === 'search') {
        ctxQuery = action.query || '';
        ctxSite = action.site || siteFromUrl(lastInfo.url || '') || '';
        ctxResults = searchRows || [];
      } else if (action.type === 'navigate') {
        ctxSite = siteFromUrl(lastInfo.url || action.target || '') || '';
        if (searchRows) ctxResults = searchRows;
      }
      syncRunContext({
        actions: [action],
        url: lastInfo.url || '',
        title: lastInfo.title || '',
        ...(ctxResults !== undefined ? { searchResults: ctxResults } : {}),
        ...(ctxQuery ? { query: ctxQuery, topic: ctxQuery } : {}),
        ...(ctxSite ? { site: ctxSite } : {}),
        objective: message,
      });
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      failures += 1;
      lastFailedSignature = actionSignature(action);
      lastFailureError = error.message;
      const after = await snapshotPage();
      const record = recordVerification(proposed, action, before, after, {}, error, 'model');
      const observation = await observe().catch(() => null);
      transcript.push(toolEcho(decision.calls || [proposed]));
      transcript.push(promptManager.browserResultMessage({ action: label, status: 'error', error: error.message, observation }));
      steps[index] = `${label} — failed`;
      onStep(steps[index], index, index + 1);
      emit({
        type: 'result',
        label,
        status: 'error',
        error: error.message,
        verification: { passed: false, summary: record.summary },
      });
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

  return finalizeResult({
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
    intent: { kind: 'model' },
  });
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
