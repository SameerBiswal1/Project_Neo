// Deterministic follow-up, task-modification and clarification resolver.
//
// Works on the lightweight conversation context (conversationContext.js) so
// everyday follow-ups do not need a slow model round:
//   - "open the second one" / "open result #2" / "open the best one"
//   - "find something better" / "search for something similar" / "open another one"
//   - "compare the first two" / "compare these results"
//   - "do the same on GitHub"
//   - "make it five instead" / "search on github instead"
//   - "search for X" right after navigating to a site (site-scoped search)
//   - short clarifications when a reference has no usable context
// Everything here only proposes allowlisted raw actions (validated later by
// aiPlan.js) or a direct honest reply. Unclear messages return null so the
// normal router/model path handles them unchanged.
const { SITES } = require('./controller');
const { resolveSite, searchSite } = require('./intentRouter');

const ORDINAL_WORDS = Object.freeze({
  first: 1, '1st': 1, one: 1, top: 1,
  second: 2, '2nd': 2, two: 2,
  third: 3, '3rd': 3, three: 3,
  fourth: 4, '4th': 4, four: 4,
  fifth: 5, '5th': 5, five: 5,
  sixth: 6, '6th': 6, six: 6,
  seventh: 7, '7th': 7, seven: 7,
  eighth: 8, '8th': 8, eight: 8,
  ninth: 9, '9th': 9, nine: 9,
  tenth: 10, '10th': 10, ten: 10,
});
const COUNT_WORDS = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
});

const HOST_TO_SITE = (() => {
  const map = {};
  for (const [name, url] of Object.entries(SITES)) {
    try {
      const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
      if (host && !map[host]) map[host] = name;
    } catch {
      // Ignore malformed SITES entries.
    }
  }
  return map;
})();

const SITE_HOST_PATTERNS = [
  [/^google\.[a-z.]+$/, 'google'],
  [/^youtu\.be$/, 'youtube'],
  [/^wikipedia\.org$/, 'wikipedia'],
  [/^amazon\.[a-z.]+$/, 'amazon'],
  [/^github\.com$/, 'github'],
  [/^bing\.com$/, 'bing'],
  [/^duckduckgo\.com$/, 'duckduckgo'],
  [/^reddit\.com$/, 'reddit'],
  [/^linkedin\.com$/, 'linkedin'],
  [/^stackoverflow\.com$/, 'stackoverflow'],
  [/^chatgpt\.com$/, 'chatgpt'],
  [/^netflix\.com$/, 'netflix'],
];

function cleanMessage(value) {
  let text = String(value || '').trim().replace(/\s+/g, ' ');
  for (let i = 0; i < 4; i += 1) {
    const before = text;
    text = text
      .replace(/^(?:hey|hi|hello|ok(?:ay)?|so|neo|well|alright|please|pls|kindly|just|now|actually)[\s,!:]+/i, '')
      .replace(/^(?:can|could|would|will)\s+(?:you|u)\s+(?:please\s+|pls\s+|kindly\s+)?/i, '')
      .trim();
    if (text === before) break;
  }
  for (let i = 0; i < 3; i += 1) {
    const before = text;
    text = text.replace(/[\s,.!?;:]+$/, '').replace(/\s+(?:please|pls|for\s+me|now|thanks|thank\s+you)$/i, '').trim();
    if (text === before) break;
  }
  return text;
}

function stripQuotes(value) {
  let text = String(value || '').trim();
  const m = /^(["'\u201c\u2018`])([\s\S]*)(["'\u201d\u2019`])$/.exec(text);
  if (m) text = m[2].trim();
  return text;
}

function normalizeUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]\S*)?$/i.test(raw)) return `https://${raw}`;
  return '';
}

function siteFromUrl(url) {
  try {
    const host = new URL(String(url || '')).hostname.toLowerCase().replace(/^www\./, '');
    if (!host) return '';
    if (HOST_TO_SITE[host]) return HOST_TO_SITE[host];
    for (const [re, name] of SITE_HOST_PATTERNS) {
      if (re.test(host)) return name;
    }
    if (host.endsWith('.youtube.com')) return 'youtube';
    if (host.endsWith('.google.com')) return 'google';
  } catch {
    // Invalid URL: no site.
  }
  return '';
}

// Turn a spoken site token ("github", "yt", "google.com", "wikipedia.org")
// into the search-tool `site` argument, or null.
function canonicalSiteToken(raw) {
  const token = stripQuotes(raw).replace(/[.!?,;:]+$/, '').trim();
  if (!token || token.length > 80) return null;
  if (/^https?:\/\/\S+$/i.test(token)) {
    return siteFromUrl(token) || null;
  }
  const site = searchSite(token);
  if (!site) return null;
  if (SITES[site]) return site;
  const host = String(site).replace(/^www\./, '').toLowerCase();
  if (HOST_TO_SITE[host]) return HOST_TO_SITE[host];
  for (const [re, name] of SITE_HOST_PATTERNS) {
    if (re.test(host)) return name;
  }
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host)) return host;
  return null;
}

function numberFromToken(token) {
  const raw = String(token || '').toLowerCase().trim();
  if (/^\d{1,2}$/.test(raw)) {
    const n = Number(raw);
    return n >= 1 && n <= 20 ? n : null;
  }
  return COUNT_WORDS[raw] || null;
}

function extractCount(text) {
  const value = String(text || '').toLowerCase();
  const digit = /\b(\d{1,2})\b/.exec(value);
  if (digit) {
    const n = Number(digit[1]);
    if (n >= 1 && n <= 20) return n;
  }
  for (const [word, n] of Object.entries(COUNT_WORDS)) {
    if (new RegExp(`\\b${word}\\b`, 'i').test(value)) return n;
  }
  return null;
}

// Find "<preposition> <known site/domain>" in a message.
function findExplicitSite(text) {
  const re = /\b(?:on|in|at|using|via|from|for)\s+(?:the\s+)?([a-z0-9][a-z0-9.-]*)/gi;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const candidate = canonicalSiteToken(m[1]);
    if (candidate) return candidate;
  }
  return null;
}

function trailingSite(text) {
  const re = /\s+(?:on|in|at|using|via|from)\s+(?:the\s+)?([a-z0-9][a-z0-9.-]*)\s*$/i;
  const m = re.exec(String(text || '').trim());
  if (!m) return null;
  const site = canonicalSiteToken(m[1]);
  return site ? { site, index: m.index } : null;
}

function extractTopic(message) {
  const text = cleanMessage(message);
  const m = /(?:search(?:\s+for)?|find(?:\s+(?:me\s+)?(?:the\s+)?(?:(?:top\s+)?(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)))?|look\s*up|look\s+for|google)\s+(.+)$/i.exec(text);
  if (!m) return '';
  let topic = m[1].trim();
  topic = topic
    .replace(/\s+instead(?:\s+of\b.*)?$/i, '')
    .replace(/\s+(?:and\s+then|then|and)\s+(?:open|play|watch|click|type|press|scroll|go\s+to|navigate|search|find|take|compare)\b.*$/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
  const site = trailingSite(topic);
  if (site) topic = topic.slice(0, site.index).trim();
  if (/^(?:something|anything|it|that|this|one)$/i.test(topic)) return '';
  return topic && topic.length <= 220 ? topic : '';
}

function deriveTopicFromObjective(objective) {
  const rawObjective = cleanMessage(objective);
  if (!rawObjective) return '';
  // "open youtube" is not a search topic; only search/find-style objectives
  // carry a reusable topic.
  if (/^(?:open|go\s+to|goto|visit|navigate|launch|scroll|click|tap|press|type|fill|play|watch|take\s+(?:a\s+)?screenshot|new\s+tab|close|switch|go\s+back|back|forward|call|send)\b/i.test(rawObjective)) return '';
  let text = rawObjective;
  text = text
    .replace(/\s+instead(?:\s+of\b.*)?$/i, '')
    .replace(/^(?:(?:search(?:\s+on\s+[a-z0-9.-]+)?(?:\s+for)?|find|look\s*up|look\s+for|get|show(?:\s+me)?|give(?:\s+me)?|list|google)\s+)/i, '')
    .replace(/^(?:me\s+)?(?:the\s+)?(?:top\s+)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+/i, '')
    .replace(/^(?:(?:some|a|an)\s+)?(?:results?|links?|options?|items?)\s+(?:for|about|on)\s+/i, '')
    .trim();
  const site = trailingSite(text);
  if (site) text = text.slice(0, site.index).trim();
  text = text.replace(/\s+(?:and\s+then|then|and)\s+(?:open|play|watch|click|type|press|scroll|go\s+to|navigate|search|find|take|compare)\b.*$/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
  if (!text || /^(?:it|that|this|something|anything)$/i.test(text)) return '';
  if (canonicalSiteToken(text)) return '';
  return text.slice(0, 220);
}

function normalizeResults(list) {
  return (Array.isArray(list) ? list : [])
    .filter((item) => item && item.title && item.url)
    .map((item, i) => ({
      index: Number(item.index) || i + 1,
      title: String(item.title || '').trim().slice(0, 180),
      url: String(item.url || '').trim(),
      ...(item.snippet ? { snippet: String(item.snippet).trim().slice(0, 220) } : {}),
    }));
}

function topicWords(topic) {
  const stop = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'best', 'top', 'tutorial', 'tutorials', 'video', 'videos']);
  return String(topic || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !stop.has(w));
}

// Pick the result that best fits the topic + general quality signals instead of
// blindly taking the first advertised/shorts result.
function pickBestResultIndex(results, topic = '') {
  const list = normalizeResults(results);
  if (!list.length) return 1;
  const words = topicWords(topic);
  let best = list[0];
  let bestScore = -Infinity;
  for (const r of list) {
    const title = r.title.toLowerCase();
    const snippet = String(r.snippet || '').toLowerCase();
    let score = 0;
    for (const w of words) {
      if (title.includes(w)) score += 3;
      if (snippet.includes(w)) score += 1;
    }
    if (/\b(official|docs|documentation|complete|full|guide|tutorial|course|learn|beginner)\b/.test(title)) score += 2;
    if (/\b(react\.dev|freecodecamp|mdn|github|youtube|wikipedia|stackoverflow|udemy|coursera|codecademy)\b/i.test(r.url)) score += 2;
    if (/\b(ads?|sponsored|shorts|reaction|breakdown)\b/.test(title)) score -= 3;
    score += Math.max(0, 1 - (r.index - 1) * 0.15);
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best.index || 1;
}

function topicForContext(ctx) {
  return String(ctx?.importantEntities?.topic || ctx?.lastSearch?.query || '').trim()
    || deriveTopicFromObjective(ctx?.currentTaskObjective || '');
}

function activeSiteForContext(ctx) {
  const candidates = [
    ctx?.importantEntities?.activeSite,
    ctx?.lastSearch?.site,
    siteFromUrl(ctx?.lastBrowserUrl || ''),
    siteFromUrl(ctx?.lastSearch?.url || ''),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const canonical = canonicalSiteToken(candidate);
    if (canonical) return canonical;
  }
  return '';
}

function formatComparison(items, topic = '') {
  const list = normalizeResults(items).slice(0, 5);
  if (!list.length) return 'I don\'t have any captured results to compare yet.';
  const words = topicWords(topic);
  const scores = list.map((r) => {
    const hay = `${r.title} ${r.snippet || ''}`.toLowerCase();
    return words.reduce((n, w) => n + (hay.includes(w) ? 1 : 0), 0);
  });
  const maxScore = Math.max(...scores);
  const bestPos = maxScore > 0 ? scores.indexOf(maxScore) : -1;
  const lines = list.map((r, i) => {
    let host = '';
    try { host = new URL(r.url).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
    const snippet = r.snippet ? ` — ${r.snippet}` : '';
    return `${r.index || i + 1}. ${r.title}${host ? ` (${host})` : ''}${snippet}`;
  });
  const intro = `Based on the titles and snippets of ${list.length} results${topic ? ` for "${topic}"` : ''}:`;
  const summary = bestPos >= 0
    ? `Best match for "${topic}": #${list[bestPos].index || bestPos + 1} "${list[bestPos].title}". Open the others to compare their full content.`
    : 'The titles/snippets do not clearly rank one above the others; open them to compare their full content.';
  return `${intro}\n${lines.join('\n')}\n${summary}`;
}

function formatResultsList(items, { count = 0, query = '', site = '' } = {}) {
  const list = normalizeResults(items);
  const shown = list.slice(0, Math.max(1, Math.min(count || list.length, 10)));
  if (!shown.length) return '';
  const header = count && shown.length < count
    ? `I found ${shown.length} result${shown.length === 1 ? '' : 's'} for "${query}"${site ? ` on ${site}` : ''} (fewer than ${count}):`
    : `${count ? `Top ${shown.length}` : 'Here are the'} result${shown.length === 1 ? '' : 's'} for "${query}"${site ? ` on ${site}` : ''}:`;
  const lines = shown.map((r, i) => `${i + 1}. ${r.title} — ${r.url}`);
  return `${header}\n${lines.join('\n')}`;
}

function parseResultReference(message) {
  const text = cleanMessage(message);
  const lower = text.toLowerCase();
  if (!/\b(?:open|click|play|watch|select|choose|show|visit|go\s+to|load|view|bring\s+up|pull\s+up)\b/.test(lower)) return null;
  const m = /^(?:open(?:\s+up)?|click(?:\s+on)?|play|watch|select|choose|show(?:\s+me)?|visit|go\s+to|load|view|bring\s+up|pull\s+up)\s+(?:on\s+)?(.*)$/i.exec(lower);
  if (!m) return null;
  let rest = m[1].replace(/\b(?:from|in|of)\s+(?:the\s+)?(?:(?:latest|last|previous|search)\s+)?(?:results?|search|list|page)\s*$/i, '').trim();
  rest = rest.replace(/^(?:the|that|this)\s+/i, '').trim();
  const noun = '(?:search\\s+results?|results?|links?|videos?|items?|options?|ones?|sites?|pages?|songs?|tracks?|answers?|entries)';
  if (/^(?:the\s+)?(?:best|top|most\s+relevant|recommended)(?:\s+(?:one|result|link|video|item|option|page|site|song|track|answer))?$/.test(rest)) {
    return { type: 'best' };
  }
  if (/^(?:the\s+)?last(?:\s+(?:one|result|link|video|item|option|page|site|song|track|answer))?$/.test(rest)) {
    return { type: 'last' };
  }
  let digit = new RegExp(`^(?:the\\s+)?(?:result|link|video|item|option|one|entry|${'search\\s+result'})\\s*(?:#|number|no\\.?)?\\s*(\\d{1,2})$`).exec(rest);
  if (!digit) digit = new RegExp(`^(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+${noun})?$`).exec(rest);
  if (!digit) digit = new RegExp(`^(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+${noun}$`).exec(rest);
  if (!digit) digit = new RegExp(`^(?:number|no\\.?|#)\\s*(\\d{1,2})(?:\\s+${noun})?$`).exec(rest);
  if(!digit) digit = /^(?:result|link|video|item|option|one|entry|search\s+result)\s*#?\s*(\d{1,2})$/.exec(rest);
  if (digit) {
    const index = Number(digit[1]);
    return index >= 1 && index <= 10 ? { type: 'index', index } : null;
  }
  const word = new RegExp(`^(?:the\\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|1st|2nd|3rd|4th|5th|6th|7th|8th|9th|10th|one|two|three|four|five|six|seven|eight|nine|ten)(?:\\s+${noun})?$`).exec(rest);
  if (word && ORDINAL_WORDS[word[1]]) return { type: 'index', index: ORDINAL_WORDS[word[1]] };
  return null;
}

function parseSimpleIndex(message) {
  const text = cleanMessage(message).toLowerCase();
  const direct = /^(?:#|number\s+|no\.?\s*)?(\d{1,2})(?:st|nd|rd|th)?\s*$/.exec(text);
  if (direct) {
    const n = Number(direct[1]);
    return n >= 1 && n <= 10 ? n : null;
  }
  const resultDigit = /^(?:the\s+)?(?:result|link|video|item|option|one|entry|search\s+result)\s*(?:#|number|no\.?)?\s*(\d{1,2})$/.exec(text);
  if (resultDigit) {
    const n = Number(resultDigit[1]);
    return n >= 1 && n <= 10 ? n : null;
  }
  const word = /^(?:the\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s+(?:one|result|link|video|item|option|search\s+result))?$/.exec(text);
  if (word) return ORDINAL_WORDS[word[1]] || null;
  const wordBefore = /^(?:the\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+(?:result|link|video|item|option)$/.exec(text);
  if (wordBefore) return ORDINAL_WORDS[wordBefore[1]] || null;
  if (/^(?:best|top|most\s+relevant)$/.test(text)) return 'best';
  if (/^(?:last|last\s+one|last\s+result)$/.test(text)) return 'last';
  return null;
}

function findResultByTitle(results, reply) {
  const words = String(reply || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  if (!words.length) return null;
  const matches = normalizeResults(results).filter((r) => {
    const title = r.title.toLowerCase();
    return words.every((w) => title.includes(w));
  });
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    const best = matches.sort((a, b) => topicWords(reply).reduce((score, w) => score + (b.title.toLowerCase().includes(w) ? 1 : 0), 0)
      - topicWords(reply).reduce((score, w) => score + (a.title.toLowerCase().includes(w) ? 1 : 0), 0))[0];
    return best || null;
  }
  // Single-word partial match.
  if (words.length === 1) {
    const partial = normalizeResults(results).filter((r) => r.title.toLowerCase().includes(words[0]));
    if (partial.length === 1) return partial[0];
  }
  return null;
}

const FRESH_TOPIC_CMD = /^(?:please\s+|now\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:open|go\s+to|goto|visit|navigate|scroll|click|tap|press|type|fill|play|watch|take\s+(?:a\s+)?screenshot|new\s+tab|close\s+tab|switch|go\s+back|refresh|reload|hello|hi|hey|thanks|thank\s+you)\b/i;

function looksLikeFreshTopicCommand(text) {
  return FRESH_TOPIC_CMD.test(String(text || '').trim());
}

function extractReplySite(message) {
  const raw = cleanMessage(message).replace(/[.!?]+$/g, '').trim();
  if (!raw || /\b(?:and|then)\b/i.test(raw)) return null;
  const stripped = raw
    .replace(/^(?:please\s+)?(?:use|try|switch\s+to|go\s+to|open|visit|search\s+on|search\s+in|search|on|in|at|for|with|to)\s+/i, '')
    .replace(/\s+(?:website|site|page|instead)$/i, '')
    .replace(/\s+instead.*$/i, '')
    .trim();
  const candidates = [stripped, raw, ...stripped.split(/\s+/).slice(0, 5)];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const canonical = canonicalSiteToken(candidate);
    if (canonical) return canonical;
  }
  return null;
}

function resolveUrlFromText(message) {
  const raw = cleanMessage(message).replace(/[.!?]+$/g, '').trim();
  if (!raw || /\s/.test(raw) && !/^https?:\/\//i.test(raw) && !canonicalSiteToken(raw)) {
    // Multi-word phrase: only treat it as a URL/site when it resolves cleanly
    // (e.g. "go to github" -> strip leading verb first).
    const stripped = raw.replace(/^(?:please\s+)?(?:open|go\s+to|goto|visit|navigate\s+to|use|take\s+me\s+to)\s+/i, '').trim();
    if (!stripped || /\s/.test(stripped) && !/^https?:\/\//i.test(stripped) && !canonicalSiteToken(stripped)) return null;
    return resolveUrlFromText(stripped);
  }
  const direct = normalizeUrl(raw);
  if (direct) return { url: direct, site: siteFromUrl(direct) || null };
  const site = canonicalSiteToken(raw);
  if (site) {
    const resolved = resolveSite(raw);
    if (resolved?.url) {
      const url = normalizeUrl(resolved.url) || resolved.url;
      return { url, site: site || siteFromUrl(url) || null };
    }
    if (SITES[site]) return { url: SITES[site], site };
    return { url: `https://${site}`, site };
  }
  const resolved = resolveSite(raw);
  if (resolved?.url) {
    const url = normalizeUrl(resolved.url) || resolved.url;
    return { url, site: siteFromUrl(url) || null };
  }
  return null;
}

function clarification(kind, question, extra = {}) {
  return {
    type: 'clarify',
    strategy: extra.strategy || 'clarify',
    question,
    pending: {
      kind,
      instructions: extra.instructions || '',
      topic: extra.topic || '',
      site: extra.site || '',
      mode: extra.mode || '',
      ordinal: extra.ordinal ?? null,
      requestedCount: extra.requestedCount ?? null,
    },
  };
}

function openResultPlan(ctx, { index = null, refType = '', results = null } = {}) {
  const list = normalizeResults(results || ctx.previousSearchResults);
  const lastSearch = ctx.lastSearch || null;
  const matched = index ? (list.find((r) => r.index === index) || list[index - 1] || null) : null;
  const label = matched ? `"${matched.title}" (#${index})` : `result #${index}`;
  const strategy = refType === 'best' ? 'open_best_result' : refType === 'last' ? 'open_last_result' : 'open_nth_result';
  return {
    type: 'open_result',
    index,
    url: matched?.url || '',
    title: matched?.title || '',
    strategy,
    objective: `Open ${label} from the previous search`,
    resolvedReference: label,
  };
}

function countPlan(ctx, { count, query = '', site = '', strategy = 'task_modification', forceSearch = false } = {}) {
  const cleanQuery = String(query || '').trim();
  const cleanSite = canonicalSiteToken(site) || String(site || '').trim();
  return {
    type: 'count',
    count,
    query: cleanQuery,
    site: cleanSite,
    strategy,
    forceSearch: Boolean(forceSearch),
    objective: cleanQuery
      ? `Find ${count} result${count === 1 ? '' : 's'} for "${cleanQuery}"${cleanSite ? ` on ${cleanSite}` : ''}`
      : `Find ${count} result${count === 1 ? '' : 's'}`,
    resolvedReference: cleanQuery || null,
  };
}

function searchPlan({ query, site = '', strategy, objective = '', resolvedReference = '', topic = '', thenCompare = 0 } = {}) {
  return {
    type: 'search',
    query,
    site: site || '',
    strategy,
    objective: objective || `Search${site ? ` ${site}` : ''} for "${query}"`,
    resolvedReference: resolvedReference || query,
    topic: topic || query,
    ...(thenCompare ? { thenCompare } : {}),
  };
}

function inRangeReply(index, count) {
  return {
    type: 'reply',
    strategy: 'result_out_of_range',
    answer: `The last search only has ${count} result${count === 1 ? '' : 's'} captured, so I can't open #${index}.`,
  };
}

function resolveOpenReference(ctx, ref, { instructions = '', strategyPrefix = '' } = {}) {
  const results = normalizeResults(ctx.previousSearchResults);
  const lastSearch = ctx.lastSearch || null;
  const hasSearch = results.length > 0 || Boolean(lastSearch && (lastSearch.query || lastSearch.site));
  let refType = ref.type;
  let index = ref.type === 'index' ? ref.index : null;

  if (refType === 'best') {
    index = results.length ? pickBestResultIndex(results, topicForContext(ctx)) : 1;
  } else if (refType === 'last') {
    if (!results.length) {
      return clarification('open_result', 'I don\'t have the result list from the last search. Which result number should I open?', {
        strategy: `${strategyPrefix}clarify_result_number`,
        instructions,
        ordinal: 'last',
      });
    }
    index = results[results.length - 1].index || results.length;
  }

  if (!hasSearch) {
    return clarification('open_result', 'Which search results are you referring to? Run a search first, then ask me to open one.', {
      strategy: `${strategyPrefix}clarify_missing_results`,
      instructions,
      ordinal: refType === 'index' ? index : refType,
    });
  }
  if (!index || index < 1 || index > 10) {
    return { type: 'reply', strategy: 'result_out_of_range', answer: 'I can open results numbered 1 to 10.' };
  }
  if (results.length && index > results.length) return inRangeReply(index, results.length);
  const plan = openResultPlan(ctx, { index, refType, results });
  return {
    ...plan,
    strategy: `${strategyPrefix}${plan.strategy}`,
    objective: instructions ? `${plan.objective} (requested: ${instructions})` : plan.objective,
  };
}

function resolveClarificationReply(message, ctx) {
  const pending = ctx?.pending;
  if (!pending || !ctx.clarificationQuestion || ctx.clarificationAnswered) return null;
  const rawText = String(message || '').trim();
  const text = cleanMessage(message);
  if (!text) return null;
  const lower = text.toLowerCase();

  if (/^(?:cancel|never\s*mind|nevermind|forget\s+it|abort|quit|stop(?:\s+(?:this|that|now))?)[.!?]*$/i.test(lower)) {
    return { type: 'reply', strategy: 'cancel', answer: 'Okay, cancelled.', resolvedReference: null };
  }
  // A question ("what's the weather?") is a new request, not an answer to a
  // clarification prompt; let the normal path handle it.
  if (/\?\s*$/.test(rawText)) return null;

  if (pending.kind === 'task_modification') {
    if (looksLikeFreshTopicCommand(text)) return null;
    let query = text
      .replace(/^(?:please\s+)?(?:search(?:\s+for)?|find|look\s*for|look\s*up|show(?:\s+me)?|get|give(?:\s+me)?|for|about)\s+/i, '')
      .replace(/\s+instead(?:\s+of\b.*)?$/i, '')
      .replace(/[.!?]+$/, '')
      .trim();
    let site = pending.site || activeSiteForContext(ctx);
    // Pending question asked WHICH SITE to use ("Which website should I use
    // instead?"): a reply naming a site is the answer, possibly with a topic
    // ("github", "on github", "search cats on github").
    const replySite = extractReplySite(text);
    if (pending.mode === 'site' && !pending.site && replySite) {
      const leftoverQuery = query
        .split(/\s+/)
        .filter((word) => {
          if (!word) return false;
          if (/^(?:search|find|look|up|for|on|in|at|using|via|please|instead|of|to|switch|use|go|try|the|website|site|page)$/i.test(word)) return false;
          return canonicalSiteToken(word) !== replySite;
        })
        .join(' ')
        .trim();
      const topic = leftoverQuery || pending.topic || topicForContext(ctx);
      if (topic) {
        return searchPlan({
          query: topic,
          site: replySite,
          strategy: 'task_modification_site_resolved',
          objective: `Search ${replySite} for "${topic}"`,
          topic,
        });
      }
      return clarification('search_topic', `What should I search for on ${replySite}?`, {
        strategy: 'clarify_topic_after_site',
        instructions: pending.instructions || message,
        site: replySite,
        mode: 'do_same',
      });
    }
    const trailing = trailingSite(query);
    if (trailing) {
      query = query.slice(0, trailing.index).trim();
      site = trailing.site || site;
    }
    const count = Number(pending.requestedCount) || extractCount(pending.instructions) || null;
    if (!query) return null;
    if (pending.mode === 'site') {
      return searchPlan({
        query,
        site,
        strategy: 'task_modification_site_resolved',
        objective: `Search ${site || 'the web'} for "${query}"`,
      });
    }
    if (count) {
      return countPlan(ctx, {
        count,
        query,
        site,
        strategy: 'task_modification_count_resolved',
        forceSearch: !ctx.previousSearchResults.length || String(ctx.lastSearch?.query || '').toLowerCase() !== query.toLowerCase(),
      });
    }
    return searchPlan({ query, site, strategy: 'clarification_topic_resolved' });
  }

  if (pending.kind === 'do_same') {
    const site = extractReplySite(text);
    if (!site) return null;
    const topic = pending.topic || topicForContext(ctx);
    if (!topic) {
      return clarification('search_topic', `What should I search for on ${site}?`, {
        strategy: 'clarify_topic_after_site',
        instructions: pending.instructions || message,
        site,
        mode: 'do_same',
      });
    }
    return searchPlan({
      query: topic,
      site,
      strategy: 'cross_site_replay_resolved',
      objective: `Search ${site} for "${topic}"`,
    });
  }

  if (pending.kind === 'search_topic') {
    if (looksLikeFreshTopicCommand(text)) return null;
    let query = text.replace(/^(?:please\s+)?(?:search(?:\s+for)?|find|for|about)\s+/i, '').replace(/[.!?]+$/, '').trim();
    let site = pending.site || '';
    const trailing = trailingSite(query);
    if (trailing) {
      query = query.slice(0, trailing.index).trim();
      site = trailing.site || site;
    }
    if (!query) return null;
    return searchPlan({
      query,
      site,
      strategy: pending.mode === 'do_same' ? 'cross_site_replay_resolved' : 'task_modification_site_resolved',
      objective: `Search ${site || 'the web'} for "${query}"`,
    });
  }

  if (pending.kind === 'better') {
    if (looksLikeFreshTopicCommand(text)) return null;
    const base = text.replace(/^(?:please\s+)?(?:something|anything|for|about|like|find|search(?:\s+for)?)\s+/i, '').replace(/[.!?]+$/, '').trim();
    if (!base) return null;
    const similar = pending.mode === 'similar';
    const query = similar ? `${base} alternatives` : `best ${base} recommended`;
    const site = pending.site || activeSiteForContext(ctx);
    return searchPlan({
      query,
      site,
      strategy: similar ? 'search_similar' : 'find_better_result',
      objective: `Search for "${query}"${site ? ` on ${site}` : ''}`,
    });
  }

  if (pending.kind === 'open_target' || pending.kind === 'navigate') {
    const target = resolveUrlFromText(text);
    if (!target) return null;
    return {
      type: 'navigate',
      url: target.url,
      site: target.site || '',
      strategy: 'clarification_target_resolved',
      objective: `Open ${target.site || target.url}`,
      resolvedReference: target.url,
    };
  }

  if (pending.kind === 'open_result') {
    if (/^(?:search|find|google|open|click|go\s+to|visit|navigate|play|watch|scroll|type|press|take)\b/i.test(text)
      && !/^(?:open\s+)?(?:result|link|#)/i.test(text)) {
      // "search cats on google" is a new command, not an answer to which result.
      if (!/^open\s+(?:the\s+)?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d)/i.test(text)) return null;
    }
    const simple = parseSimpleIndex(text);
    if (simple !== null) {
      const ref = simple === 'best' ? { type: 'best' } : simple === 'last' ? { type: 'last' } : { type: 'index', index: simple };
      return resolveOpenReference(ctx, ref, { instructions: pending.instructions, strategyPrefix: '' });
    }
    const byTitle = findResultByTitle(ctx.previousSearchResults, text);
    if (byTitle) {
      const plan = openResultPlan(ctx, { index: byTitle.index || 1, refType: '', results: ctx.previousSearchResults });
      return { ...plan, strategy: 'clarification_title_resolved' };
    }
    const target = resolveUrlFromText(text);
    if (target && (canonicalSiteToken(text) || /^https?:\/\//i.test(text) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.test(text))) {
      return {
        type: 'navigate',
        url: target.url,
        site: target.site || '',
        strategy: 'clarification_target_resolved',
        objective: `Open ${target.site || target.url}`,
        resolvedReference: target.url,
      };
    }
    return null;
  }

  if (pending.kind === 'compare') {
    if (looksLikeFreshTopicCommand(text)) return null;
    let query = text.replace(/^(?:please\s+)?(?:search(?:\s+for)?|find|for|about)\s+/i, '').replace(/[.!?]+$/, '').trim();
    let site = pending.site || activeSiteForContext(ctx);
    const trailing = trailingSite(query);
    if (trailing) {
      query = query.slice(0, trailing.index).trim();
      site = trailing.site || site;
    }
    if (!query) return null;
    const count = Number(pending.requestedCount) || 3;
    return searchPlan({
      query,
      site,
      strategy: 'compare_search_resolved',
      objective: `Search for "${query}"${site ? ` on ${site}` : ''} and compare the top ${count}`,
      thenCompare: count,
    });
  }

  return null;
}

function resolveFollowUp(message, ctx = {}) {
  const raw = String(message || '').trim();
  const text = cleanMessage(raw);
  if (!text) return null;
  const lower = text.toLowerCase();
  const results = normalizeResults(ctx.previousSearchResults);
  const hasSearch = results.length > 0 || Boolean(ctx.lastSearch && (ctx.lastSearch.query || ctx.lastSearch.site));
  const topic = topicForContext(ctx);
  const activeSite = activeSiteForContext(ctx);

  // Explicit cancellation of a pending task only (without pending context the
  // model/conversation path should handle "cancel" naturally).
  if (/^(?:cancel|never\s*mind|nevermind|forget\s+it|abort|quit)[.!?]*$/i.test(lower) && (ctx.clarificationQuestion || ctx.currentTaskObjective)) {
    return { type: 'reply', strategy: 'cancel', answer: 'Okay, cancelled.', resolvedReference: null };
  }

  // 0. Previous page/site replay: "open the previous website", "go back to
  // the previous page", and bare "go back" when we have page context.
  if (/^(?:open|reopen|show(?:\s+me)?|go\s+back\s+to|go\s+to|visit|take\s+me\s+to)\s+(?:the\s+)?(?:previous|last)\s+(?:website|web\s*site|site|web\s*page|webpage|page|url)(?:\s+again)?[.!?]*$/i.test(text)) {
    const url = String(ctx.previousBrowserUrl || '').trim();
    if (/^https?:\/\//i.test(url) && url !== ctx.lastBrowserUrl) {
      return {
        type: 'navigate',
        url,
        site: siteFromUrl(url),
        strategy: 'open_previous_website',
        objective: 'Open the previous website',
        resolvedReference: url,
      };
    }
    return clarification('navigate', "I don't have a previous website in this chat yet. Which site should I open?", {
      strategy: 'clarify_previous_website',
      instructions: raw,
    });
  }
  if (/^(?:go\s+back|back|previous\s+page|go\s+to\s+the\s+previous\s+page)[.!?]*$/i.test(text)) {
    if (ctx.lastBrowserUrl || ctx.previousBrowserUrl) {
      return { type: 'back', strategy: 'go_back', objective: 'Go back to the previous page' };
    }
  }

  // 1. Count modification: "make it five instead", "actually, find ten",
  // "show me 5 results".
  const countMod = /^(?:make\s+it|change\s+(?:it|that)\s+to|(?:show|give|find|get|list)(?:\s+me)?)\s+(?:the\s+)?(?:top\s+)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s+(?:results?|ones?|items?|links?|options?|videos?|songs?|tutorials?|courses?|projects?|pages?))?(?:\s+instead)?$/i.exec(lower)
    || /^(one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\s+(?:results?|items?|links?|options?)?\s*instead$/i.exec(lower);
  if (countMod) {
    const count = numberFromToken(countMod[1]);
    if (count) {
      const baseQuery = topic;
      const baseSite = activeSite;
      if (baseQuery || hasSearch) {
        return countPlan(ctx, {
          count,
          query: baseQuery,
          site: baseSite,
          strategy: 'task_modification_count',
        });
      }
      return clarification('task_modification', `What should I find ${count} of? Tell me the topic or run a search first.`, {
        strategy: 'clarify_count_topic',
        instructions: raw,
        mode: 'count',
        requestedCount: count,
        site: baseSite,
      });
    }
  }

  // 2. Site modification: "search on github instead", "on github instead",
  // "search for cats on wikipedia instead", "use github instead".
  let siteModQuery = '';
  let siteToken = '';
  let m = /^(?:(?:search|find|look\s*up|look\s*for)(?:\s+for)?\s+(.+?)\s+)?(?:on|in|at|using|via)\s+([a-z0-9][a-z0-9.-]*)\s+instead(?:\s+of\s+[a-z0-9.-]+)?$/i.exec(lower);
  if (!m) m = /^(?:instead[,\s]+)?(?:search\s+)?(?:on|in|at|using)\s+([a-z0-9][a-z0-9.-]*)\s+instead(?:\s+of\s+[a-z0-9.-]+)?$/i.exec(lower);
  if (m) {
    if (m.length === 3) {
      siteModQuery = m[1] || '';
      siteToken = m[2];
    } else {
      siteToken = m[1];
    }
  } else {
    const useInstead = /^(?:use|switch\s+to|try)\s+([a-z0-9][a-z0-9.-]*)\s+instead(?:\s+of\s+.*)?$/i.exec(lower);
    if (useInstead) siteToken = useInstead[1];
    else {
      const switchTo = /^(?:switch|change(?:\s+it)?)\s+to\s+([a-z0-9][a-z0-9.-]*)$/i.exec(lower);
      if (switchTo && (topic || hasSearch)) siteToken = switchTo[1];
      else {
        const shortInstead = /^(?:search\s+)?([a-z0-9][a-z0-9.-]*)\s+instead$/i.exec(lower);
        if (shortInstead) siteToken = shortInstead[1];
      }
    }
  }
  if (siteToken) {
    const site = canonicalSiteToken(siteToken);
    if (site) {
      const query = siteModQuery || topic;
      if (query) {
        return searchPlan({
          query,
          site,
          strategy: 'task_modification_site',
          objective: `Search ${site} for "${query}"`,
          topic: query,
        });
      }
      return clarification('task_modification', `What should I search for on ${site}?`, {
        strategy: 'clarify_site_topic',
        instructions: raw,
        site,
        mode: 'site',
      });
    }
    if (/\binstead$/i.test(lower) && /\b(?:on|in|at|using)\s+/.test(lower) && (topic || hasSearch)) {
      return clarification('task_modification', 'Which website should I use instead?', {
        strategy: 'clarify_site',
        instructions: raw,
        topic,
        mode: 'site',
      });
    }
  }

  // 3. "Do the same on GitHub" / "Do the same for another website".
  const doSame = /^do\s+(?:the\s+)?same(?:\s+(?:thing|search|task|for\s+me))?(?:\s+(?:on|in|at|for|with|using))?\s*(.*)$/i.exec(text);
  if (doSame) {
    const rest = doSame[1].replace(/[.!?]+$/, '').trim();
    const directSite = rest ? (canonicalSiteToken(rest) || canonicalSiteToken(rest.split(/\s+/)[0]) || null) : null;
    const site = directSite || (rest ? extractReplySite(rest) : null);
    if (!site) {
      return clarification('do_same', 'Which website would you like me to do the same on?', {
        strategy: 'clarify_target_site',
        instructions: raw,
        topic,
      });
    }
    if (topic) {
      return searchPlan({
        query: topic,
        site,
        strategy: 'cross_site_replay',
        objective: `Search ${site} for "${topic}"`,
        topic,
      });
    }
    return clarification('search_topic', `What should I search for on ${site}?`, {
      strategy: 'clarify_topic_for_same',
      instructions: raw,
      site,
      mode: 'do_same',
    });
  }

  // 4. Open a previous search result by ordinal / best / last.
  const ref = parseResultReference(text);
  if (ref) return resolveOpenReference(ctx, ref, { instructions: raw });

  // 5. Ambiguous "open it / click that".
  if (/^(?:open|click(?:\s+on)?|play|watch|select|choose|show)(?:\s+(?:me|it|that|this|that\s+one|this\s+one|the\s+one))+$/i.test(text) && /\b(?:it|that|this)\b/i.test(lower)) {
    if (hasSearch) {
      const list = results;
      if (list.length) {
        const plan = openResultPlan(ctx, { index: (list[0].index || 1), refType: '', results: list });
        return { ...plan, strategy: 'pronoun_result' };
      }
      return openResultPlan(ctx, { index: 1, refType: '', results: list });
    }
    if (!ctx.lastExecutedAction && !ctx.lastBrowserUrl && !ctx.clarificationAnswered) {
      return clarification('open_target', 'What would you like me to open?', {
        strategy: 'ambiguous_referent',
        instructions: raw,
      });
    }
    return null;
  }

  // 6. Compare captured results.
  const compare = /^compare\s+(.+)$/i.exec(text);
  const compareRequest = compare && /\b(?:these|them|those|results?|links?|videos?|songs?|items?|options?|ones?|first|top|best|last|above|previous|both)\b/i.test(compare[1]);
  const compareWhich = /^which\s+(?:one|of\s+(?:these|them|the\s+results?))\s+(?:is|looks?)\s+(?:better|best|good)/i.test(text);
  if (compareRequest || compareWhich) {
    const portion = compareRequest ? compare[1] : text;
    let count = extractCount(portion);
    if (!count) count = /\b(?:both|these\s+two|those\s+two|the\s+two)\b/i.test(portion) ? 2 : 3;
    count = Math.max(2, Math.min(5, count));
    const items = results.slice(0, count);
    if (!items.length) {
      return clarification('compare', 'Which results would you like me to compare? Run a search first so I can see the results.', {
        strategy: 'clarify_compare_results',
        instructions: raw,
        requestedCount: count,
        site: activeSite,
      });
    }
    if (items.length < 2) {
      return {
        type: 'reply',
        strategy: 'compare_insufficient_results',
        answer: `I only have one result captured${items[0]?.title ? ` ("${items[0].title}")` : ''}. Search for more options and then ask me to compare the first two.`,
      };
    }
    return {
      type: 'compare',
      items,
      count: items.length,
      topic,
      strategy: 'compare_results',
      objective: `Compare the first ${items.length} results`,
      resolvedReference: `first ${items.length} results`,
    };
  }

  // 7. "Open another one" / "next result" -> next captured result.
  const another = /^(?:open|show|play|watch|give|find)(?:\s+me)?\s+(?:another|the\s+next|next)\s+(?:one|result|option|video|link|item)?$/i.exec(text)
    || /^next(?:\s+(?:result|one|option))?$/i.exec(text);
  if (another && results.length) {
    const currentUrl = ctx.lastBrowserUrl || '';
    let currentIndex = results.findIndex((r) => r.url === currentUrl) + 1;
    if (!currentIndex) {
      const last = ctx.lastExecutedAction || {};
      const lastType = String(last.type || '').toLowerCase();
      if (lastType === 'openresult' && Number(last.index)) currentIndex = Number(last.index);
      else if (lastType === 'search') currentIndex = 0;
    }
    const nextIndex = currentIndex + 1;
    const next = results.find((r) => r.index === nextIndex) || results[nextIndex - 1];
    if (!next || nextIndex < 1 || nextIndex > 10) {
      return {
        type: 'reply',
        strategy: 'no_more_results',
        answer: `There are no more captured results (I have ${results.length}). Try "find something better" to search again.`,
      };
    }
    const plan = openResultPlan(ctx, { index: next.index || nextIndex, refType: '', results });
    return { ...plan, strategy: 'open_next_result' };
  }

  // 8. "Find something better" / "search for something similar" / "alternatives".
  const betterPhrase = /\b(?:something|anything)\s+(?:better|similar)\b/i.test(text)
    || /\b(?:a\s+)?better\s+(?:result|option|one|choice|alternative)\b/i.test(text)
    || /\b(?:results?|options?|ones?|items?)\s+(?:that\s+are\s+)?similar\b/i.test(text)
    || /\bsimilar\s+(?:to\s+(?:this|that|it|the\s+last\s+one)|results?|options?|ones?|items?)\b/i.test(text)
    || /\banother\s+(?:result|option|choice)\b/i.test(text)
    || /^(?:find|show|give|get|suggest|search(?:\s+for)?|look\s+for|pick|any|more)\b.*\balternatives?[.!?\s]*$/i.test(text);
  if (betterPhrase) {
    const isSimilar = /\bsimilar\b|\balternatives?\b/i.test(text);
    if (!topic) {
      return clarification('better', `What should I find ${isSimilar ? 'something similar to' : 'something better for'}? Tell me the topic or run a search first.`, {
        strategy: isSimilar ? 'clarify_similar_topic' : 'clarify_better_topic',
        instructions: raw,
        mode: isSimilar ? 'similar' : 'better',
        site: activeSite,
      });
    }
    const cleanBase = topic.replace(/^(?:find|search(?:\s+for)?|look\s+for)\s+/i, '').trim();
    const query = isSimilar ? `${cleanBase} alternatives` : `best ${cleanBase} recommended`;
    return searchPlan({
      query,
      site: activeSite,
      strategy: isSimilar ? 'search_similar' : 'find_better_result',
      objective: `Search for "${query}"${activeSite ? ` on ${activeSite}` : ''}`,
      topic: query,
    });
  }

  // 9. Bare "search for X" after being on a known site -> site-scoped search.
  const bareSearch = /^(?:search(?:\s+for)?|find|look\s*up|lookup|google)\s+(.+)$/i.exec(text);
  if (bareSearch) {
    const after = bareSearch[1].trim();
    const explicit = findExplicitSite(after);
    const multiClause = /\b(?:and\s+then|then|and)\s+(?:open|click|play|watch|scroll|type|press|search|go\s+to|navigate|take|find|compare)\b/i.test(after);
    if (!explicit && !multiClause && activeSite) {
      let query = bareSearch[1]
        .replace(/\s+instead(?:\s+of\b.*)?$/i, '')
        .replace(/[.!?]+$/, '')
        .trim();
      if (query && query.length <= 160 && !canonicalSiteToken(query) && !/^(?:something|anything)\s+(?:similar|better)$/i.test(query)) {
        return searchPlan({
          query,
          site: activeSite,
          strategy: 'site_scoped_search',
          objective: `Search ${activeSite} for "${query}"`,
          topic: query,
        });
      }
    }
  }

  return null;
}

// Context patch from a plain command (used when an action did not already
// capture a concrete search query/site).
function extractEntities(message, { url = '' } = {}) {
  const entities = {};
  const text = cleanMessage(message);
  const explicitSite = findExplicitSite(text) || siteFromUrl(url);
  if (explicitSite) entities.activeSite = explicitSite;
  const topic = extractTopic(text);
  if (topic) entities.topic = topic;
  const countMod = /\b(?:find|show|give|get|list)\s+(?:me\s+)?(?:the\s+)?(?:top\s+)?(one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\b/i.exec(text)
    || /\b(?:make\s+it|change\s+(?:it|that)\s+to)\s+(one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\b/i.exec(text);
  if (countMod) {
    const n = numberFromToken(countMod[1]);
    if (n) entities.requestedCount = n;
  }
  return entities;
}

module.exports = {
  resolveFollowUp,
  resolveClarificationReply,
  extractEntities,
  extractTopic,
  deriveTopicFromObjective,
  extractCount,
  parseResultReference,
  parseSimpleIndex,
  pickBestResultIndex,
  formatComparison,
  formatResultsList,
  canonicalSiteToken,
  siteFromUrl,
  activeSiteForContext,
  topicForContext,
  extractReplySite,
  resolveUrlFromText,
  cleanMessage,
  ORDINAL_WORDS,
};
