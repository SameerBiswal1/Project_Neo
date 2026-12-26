// NEO intent router — instant, deterministic handling of clear browser commands.
//
// Every model round costs 10-20s and small models still mis-pick tools. Most
// everyday commands ("scroll down", "open github and search for neo", "go back
// then take a screenshot", "open the 3rd result") need no reasoning at all, so
// they are parsed here into the SAME allowlisted raw actions the model would
// have produced. The caller validates every action through aiPlan.js and runs
// it with the shared guarded executor, so this module adds speed and accuracy
// without adding any new execution power.
//
// Contract: parseCommandSequence() is ALL-OR-NOTHING. If any part of the
// message is not understood with confidence it returns null and the normal
// model loop takes over, so ambiguous requests never get a wrong guess.
const { validatePlan } = require('./aiPlan');
const { SITES } = require('./controller');

const MAX_SEQUENCE_ACTIONS = 8;

// Words that make a command sensitive or account-related: those always go to
// the model path, which has the approval gate and richer context.
const SENSITIVE_WORDS = /\b(book|buy|purchase|order|pay|checkout|check\s*out|delete|remove|download|upload|submit|log\s*in|login|sign\s*in|sign\s*up|signup|register|create|edit|password|passcode|otp|cvv|card|send|reply|message|msg|post|tweet|transfer|install|uninstall|confirm|subscribe|unsubscribe|accept|agree|donate|apply)\b/i;

// Extra spoken names for sites. Values are full URLs (validated downstream).
const SITE_ALIASES = Object.freeze({
  yt: 'youtube',
  insta: 'instagram',
  fb: 'facebook',
  wiki: 'wikipedia',
  stackoverflow: 'stackoverflow',
  stack_overflow: 'stackoverflow',
  chat_gpt: 'chatgpt',
  google_maps: 'googlemaps',
  google_map: 'googlemaps',
  google_mail: 'gmail',
  whats_app: 'whatsapp',
  you_tube: 'youtube',
  duck_duck_go: 'duckduckgo',
  twitter: 'twitter',
});

const EXTRA_SITE_URLS = Object.freeze({
  drive: 'https://drive.google.com',
  googledrive: 'https://drive.google.com',
  docs: 'https://docs.google.com',
  googledocs: 'https://docs.google.com',
  sheets: 'https://sheets.google.com',
  googlesheets: 'https://sheets.google.com',
  slides: 'https://slides.google.com',
  calendar: 'https://calendar.google.com',
  googlecalendar: 'https://calendar.google.com',
  translate: 'https://translate.google.com',
  googletranslate: 'https://translate.google.com',
  news: 'https://news.google.com',
  googlenews: 'https://news.google.com',
  photos: 'https://photos.google.com',
  spotify: 'https://open.spotify.com',
  outlook: 'https://outlook.live.com',
  pinterest: 'https://www.pinterest.com',
  twitch: 'https://www.twitch.tv',
  discord: 'https://discord.com/app',
  telegram: 'https://web.telegram.org',
  notion: 'https://www.notion.so',
  quora: 'https://www.quora.com',
  imdb: 'https://www.imdb.com',
  ebay: 'https://www.ebay.com',
  medium: 'https://medium.com',
  hotstar: 'https://www.hotstar.com',
  primevideo: 'https://www.primevideo.com',
  paypal: 'https://www.paypal.com',
  zomato: 'https://www.zomato.com',
  swiggy: 'https://www.swiggy.com',
});

// Sites whose search result pages "search" can reach. Anything else with a
// plain search box also works through the executor, but only these are named
// as a search target by plain English ("search X on <site>").
const SEARCHABLE_EXTRA = new Set(['spotify', 'imdb', 'ebay', 'medium', 'quora', 'pinterest', 'twitch', 'zomato', 'swiggy']);

const ORDINAL_WORDS = Object.freeze({
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  top: 1, best: 1,
});

const COUNT_WORDS = Object.freeze({ once: 1, twice: 2, one: 1, two: 2, three: 3, four: 4, five: 5, few: 3, couple: 2 });

const VERB_ALL = 'open|go|goto|visit|navigate|launch|load|scroll|click|tap|press|hit|type|enter|write|fill|search|google|look|lookup|find|take|screenshot|capture|back|forward|new|close|switch|wait|play|watch|show|select|choose';
// "and" is the weakest separator ("how to open and close files"), so it only
// splits before verbs that clearly start a new instruction.
const VERB_AFTER_AND = 'open|go\\s+to|visit|navigate|play|watch|scroll|click|tap|press|type|take\\s+a|screenshot|search|google|go\\s+back|go\\s+forward|select|choose';

const SPLITTER = new RegExp(
  `\\s*[,;]\\s*(?:and\\s+)?(?:then\\s+)?(?=(?:${VERB_ALL})\\b)`
  + `|\\s+(?:and\\s+then|and\\s+after\\s+that|after\\s+that|afterwards?|then|next)[,\\s]+(?=(?:${VERB_ALL})\\b)`
  + `|\\s+and\\s+(?=(?:${VERB_AFTER_AND})\\b)`,
  'i'
);

function compact(value) {
  return String(value || '').toLowerCase().replace(/[\s_-]+/g, '');
}

// Strip politeness/lead-ins and trailing filler so "could you please scroll
// down for me" parses as "scroll down".
function cleanCommand(text) {
  let value = String(text || '').trim().replace(/\s+/g, ' ');
  for (let i = 0; i < 4; i += 1) {
    const before = value;
    value = value
      .replace(/^(?:hey|hi|hello|ok(?:ay)?|so|neo|yo|well|alright|please|pls|kindly|just|now|also)[\s,!:]+/i, '')
      .replace(/^(?:can|could|would|will)\s+(?:you|u)\s+(?:please\s+|pls\s+|kindly\s+)?/i, '')
      .replace(/^(?:i\s+(?:want|need|wanna)\s+(?:you\s+)?to|i(?:'d|\s+would)\s+like\s+(?:you\s+)?to|i\s+want\s+to|i\s+wanna|you\s+(?:should|can|could)|let'?s|go\s+ahead\s+and)\s+/i, '')
      .trim();
    if (value === before) break;
  }
  for (let i = 0; i < 4; i += 1) {
    const before = value;
    value = value
      .replace(/[\s,.!?;:]+$/, '')
      .replace(/\s+(?:please|pls|for\s+me|now|quickly|right\s+now|thanks|thank\s+you|asap|ok(?:ay)?)$/i, '')
      .trim();
    if (value === before) break;
  }
  return value;
}

function unquote(value) {
  let text = String(value || '').trim();
  const m = /^(["'\u201c\u2018`])([\s\S]*)(["'\u201d\u2019`])$/.exec(text);
  if (m) text = m[2].trim();
  return text;
}

// Resolve a spoken site/URL to { url, name } or null. Only well-formed domains,
// full URLs and known site names qualify; arbitrary words never become a URL.
function resolveSite(raw) {
  const text = unquote(raw)
    .replace(/^(?:the\s+)?(?:website|site|web\s*page|page|homepage)\s+/i, '')
    .replace(/\s+(?:website|site|web\s*page|webpage|homepage|home\s+page|page|app|dot\s*com)$/i, '')
    .replace(/[\s.!?,;]+$/, '')
    .trim();
  if (!text) return null;
  if (/^https?:\/\/\S+$/i.test(text)) return { url: text, name: null };
  if (/^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]\S*)?$/i.test(text)) return { url: text, name: null };
  const key = compact(text);
  const alias = SITE_ALIASES[text.toLowerCase().replace(/\s+/g, '_')] || SITE_ALIASES[key];
  const name = alias || key;
  if (SITES[name]) return { url: SITES[name], name };
  if (EXTRA_SITE_URLS[name]) return { url: EXTRA_SITE_URLS[name], name: SEARCHABLE_EXTRA.has(name) ? name : null };
  return null;
}

// Site name usable as the "site" argument of the search tool, or null.
function searchSite(raw) {
  const site = resolveSite(raw);
  if (!site) return null;
  if (site.name && SITES[site.name]) return site.name;
  if (site.name) return site.name;
  // A plain domain ("search cats on example.com") is accepted by validSite.
  const host = site.url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split(/[/?#]/)[0].toLowerCase();
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

function normalizeKey(raw) {
  const key = unquote(raw).toLowerCase().replace(/\s+key$/, '').replace(/^the\s+/, '').trim();
  const table = {
    enter: 'enter', return: 'enter', esc: 'escape', escape: 'escape', tab: 'tab', space: 'space', spacebar: 'space',
    backspace: 'backspace', delete: 'delete', del: 'delete',
    up: 'up', down: 'down', left: 'left', right: 'right',
    'up arrow': 'up', 'down arrow': 'down', 'left arrow': 'left', 'right arrow': 'right',
    'arrow up': 'up', 'arrow down': 'down', 'arrow left': 'left', 'arrow right': 'right',
    'page up': 'pageup', pageup: 'pageup', 'page down': 'pagedown', pagedown: 'pagedown',
  };
  return table[key] || null;
}

function cleanTargetLabel(raw) {
  let text = unquote(raw)
    .replace(/^(?:on\s+)?(?:the\s+|a\s+|an\s+)?/i, '')
    .trim();
  text = unquote(text);
  text = text.replace(/\s+(?:button|link|icon|tab|option|menu|item|checkbox|toggle)$/i, '').trim();
  return unquote(text);
}

function cleanFieldLabel(raw) {
  let text = unquote(raw).replace(/^(?:the\s+|a\s+|an\s+|my\s+)/i, '').trim();
  const stripped = text.replace(/\s+(?:box|field|bar|input|textbox|text\s*box|area)$/i, '').trim();
  if (stripped) text = stripped;
  return unquote(text);
}

function repeatCount(rest) {
  const words = String(rest || '').toLowerCase();
  const num = /\b(\d{1,2})\s*(?:times|x)?\b/.exec(words);
  if (num) return Math.max(1, Math.min(5, Number(num[1])));
  for (const [word, count] of Object.entries(COUNT_WORDS)) {
    if (new RegExp(`\\b${word}\\b`).test(words)) return count;
  }
  return 1;
}

const SCROLL_FILLER = /^(?:(?:the|page|a|bit|little|lot|slightly|more|again|down|up|downwards?|upwards?|to|of|top|bottom|end|beginning|start|fully|all|way|times?|time|x|once|twice|one|two|three|four|five|few|couple|some|just|and|\d+)\s*)*$/i;

// Each parser returns an array of raw actions or null. ctx carries what earlier
// clauses of the same command established ("open youtube and search lofi").
const CLAUSE_PARSERS = [
  // back / forward
  (c) => (/^(?:go\s+)?back(?:\s+(?:to\s+)?(?:the\s+)?(?:previous|last)\s+(?:page|one))?$|^(?:go\s+to\s+)?(?:the\s+)?previous\s+page$|^navigate\s+back$/i.test(c) ? [{ action: 'back' }] : null),
  (c) => (/^(?:go\s+)?forward$|^navigate\s+forward$/i.test(c) ? [{ action: 'forward' }] : null),

  // screenshot
  (c) => (/^(?:take\s+(?:a\s+)?|capture\s+(?:a\s+)?|grab\s+(?:a\s+)?|get\s+(?:a\s+)?)?(?:screenshot|screen\s*shot|screen\s*capture|snapshot)(?:\s+of\s+(?:this|the|current)\s+(?:page|screen|tab|site|website))?$|^capture\s+(?:this|the)\s+(?:page|screen)$/i.test(c)
    ? [{ action: 'screenshot' }] : null),

  // scroll
  (c) => {
    const m = /^(?:scroll|page)(?:\s+(.*))?$/i.exec(c);
    if (!m) return null;
    const rest = (m[1] || '').trim();
    if (rest && !SCROLL_FILLER.test(rest)) return null;
    let direction = 'down';
    if (/\b(?:top|beginning|start)\b/i.test(rest)) direction = 'top';
    else if (/\b(?:bottom|end)\b/i.test(rest)) direction = 'bottom';
    else if (/\bup(?:wards?)?\b/i.test(rest)) direction = 'up';
    const times = direction === 'top' || direction === 'bottom' ? 1 : repeatCount(rest);
    return Array.from({ length: times }, () => ({ action: 'scroll', direction }));
  },

  // wait
  (c) => {
    const m = /^wait(?:\s+for)?\s+(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)?$/i.exec(c);
    if (!m) return null;
    const seconds = Math.min(20, Math.max(0.5, Number(m[1])));
    return [{ action: 'wait', seconds }];
  },

  // tabs
  (c) => {
    if (/^(?:open|create|start|make)\s+(?:a\s+)?new\s+tab$|^new\s+tab$/i.test(c)) return [{ action: 'openNewTab' }];
    const withSite = /^(?:open|create|start)\s+(?:a\s+)?new\s+tab\s+(?:with|to|for|and\s+(?:open|go\s+to))\s+(.+)$/i.exec(c);
    if (withSite) {
      const site = resolveSite(withSite[1]);
      return site ? [{ action: 'openNewTab', url: site.url }] : null;
    }
    const close = /^close\s+(?:this|the|current|that|my)?\s*(?:tab|page)(?:\s+(?:number\s+|#)?(\d{1,2}))?$/i.exec(c);
    if (close) return close[1] ? [{ action: 'closeTab', index: Number(close[1]) }] : [{ action: 'closeTab' }];
    const sw = /^(?:switch|go|move|change)\s+to\s+(?:the\s+)?(?:tab\s+(?:number\s+|#)?(\d{1,2})|(first|second|third|fourth|fifth|sixth)\s+tab)$/i.exec(c);
    if (sw) {
      const index = sw[1] ? Number(sw[1]) : ORDINAL_WORDS[sw[2].toLowerCase()];
      return index ? [{ action: 'switchTab', index }] : null;
    }
    return null;
  },

  // open the Nth result
  (c, ctx) => {
    const m = /^(?:open|click|play|watch|select|choose|go\s+to|click\s+on|open\s+up)\s+(?:on\s+)?(?:the\s+)?(?:(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|top|best|\d{1,2}(?:st|nd|rd|th)?)\s+)?(?:search\s+)?(?:result|video|link|song|track|one|item)(?:\s+(?:number\s+|no\.?\s*|#)?(\d{1,2}))?(?:\s+(?:from|in|of)\s+(?:the\s+)?(?:results?|list|search(?:\s+results)?))?$/i.exec(c);
    if (m) {
      const word = (m[1] || '').toLowerCase();
      const index = m[2] ? Number(m[2]) : ORDINAL_WORDS[word] || (word ? Number(word.replace(/\D/g, '')) : (ctx.searched ? 1 : 0));
      if (!index || index > 10) return null;
      if (!word && !m[2] && !/^(?:open|play|watch)\s+(?:the\s+)?(?:result|video|link|song|track)$/i.test(c)) return null;
      return [{ action: 'openResult', index }];
    }
    // "play it" / "open that" right after a search in the same command.
    if (ctx.searched && /^(?:open|play|watch|select|click)\s+(?:it|that|this|one|the\s+(?:first\s+)?(?:one|video|result))$/i.test(c)) {
      return [{ action: 'openResult', index: 1 }];
    }
    return null;
  },

  // play / watch X (YouTube)
  (c, ctx) => {
    const m = /^(?:play|watch)\s+(?:me\s+)?(.+?)(?:\s+(?:on|in|at|from)\s+(?:the\s+)?(you\s*tube|yt))?$/i.exec(c);
    if (!m) return null;
    const mentionsYoutube = Boolean(m[2]) || ctx.site === 'youtube' || ctx.mentionsYoutube;
    if (!mentionsYoutube) return null;
    const query = unquote(m[1]).replace(/^(?:the\s+)?(?:song|video|music|track)\s+(?!called|named)/i, '').trim();
    if (!query || query.length > 160 || ctx.isDelegation(query) || ctx.isDelegation(c)) return null;
    if (/^(?:it|that|this|something|anything|one)$/i.test(query)) return null;
    ctx.searched = true;
    ctx.site = 'youtube';
    return [
      { action: 'search', query, site: 'youtube' },
      { action: 'openResult', index: 1 },
    ];
  },

  // search
  (c, ctx) => {
    // "search for X on SITE" / "find X on SITE" / "look up X in SITE"
    let m = /^(?:search(?:\s+for)?|look\s*up|lookup|find|google)\s+(.+?)\s+(?:on|in|at|using|via|from|with)\s+(?:the\s+)?([a-z0-9][a-z0-9 .-]*?)$/i.exec(c);
    if (m && /^(?:the\s+)?(?:web|internet|net|online)$/i.test(m[2].trim())) {
      const query = unquote(m[1]).replace(/^(?:for|the)\s+/i, '').trim();
      if (!query || query.length > 200 || ctx.isDelegation(query)) return null;
      ctx.searched = true;
      return [{ action: 'search', query, ...(ctx.site ? { site: ctx.site } : {}) }];
    }
    if (m) {
      const site = searchSite(m[2]);
      if (site) {
        const query = unquote(m[1]).replace(/^(?:for|the)\s+/i, '').trim();
        if (!query || query.length > 200 || ctx.isDelegation(query)) return null;
        ctx.searched = true;
        ctx.site = site;
        return [{ action: 'search', query, site }];
      }
    }
    // "search SITE for X" / "search on SITE for X"
    m = /^(?:search|look\s*up|find)\s+(?:on\s+|in\s+)?([a-z0-9][a-z0-9.-]*)\s+for\s+(.+)$/i.exec(c);
    if (m) {
      const site = searchSite(m[1]);
      if (site) {
        const query = unquote(m[2]).trim();
        if (!query || query.length > 200 || ctx.isDelegation(query)) return null;
        ctx.searched = true;
        ctx.site = site;
        return [{ action: 'search', query, site }];
      }
    }
    // Plain "search X" / "google X" / "look up X" (find stays with the model:
    // "find the login button" is a page action, not a web search).
    m = /^(?:search(?:\s+for)?|look\s*up|lookup|google)\s+(.+)$/i.exec(c);
    if (m) {
      const query = unquote(m[1]).replace(/^(?:for|the)\s+/i, '').trim();
      if (!query || query.length > 200 || ctx.isDelegation(query)) return null;
      // A bare site name is not something to search for ("search youtube").
      if (/^(?:google|youtube|bing|the\s+web|web|internet)$/i.test(query)) return null;
      const site = /^google\s/i.test(c) ? 'google' : ctx.site || null;
      ctx.searched = true;
      if (site) ctx.site = site;
      return [{ action: 'search', query, ...(site ? { site } : {}) }];
    }
    return null;
  },

  // type into a field
  (c) => {
    let m = /^(?:type|enter|write|input|put)\s+(["\u201c'`])(.+?)["\u201d'`]\s+(?:in|into|in\s+to|on|inside)\s+(?:the\s+)?(.+)$/i.exec(c);
    if (m) return [{ action: 'type', target: cleanFieldLabel(m[3]), text: m[2].trim() }];
    m = /^(?:type|enter|write|input|put)\s+(.+)\s+(?:in|into|inside)\s+(?:the\s+)?(.+)$/i.exec(c);
    if (m && m[2].trim().split(/\s+/).length <= 5) {
      return [{ action: 'type', target: cleanFieldLabel(m[2]), text: unquote(m[1]) }];
    }
    m = /^fill(?:\s+(?:in|out))?\s+(?:the\s+)?(.+?)\s+(?:with|as)\s+(.+)$/i.exec(c);
    if (m && m[1].trim().split(/\s+/).length <= 5) return [{ action: 'type', target: cleanFieldLabel(m[1]), text: unquote(m[2]) }];
    return null;
  },

  // press a key (or click when it is clearly a button: "press the Search button")
  (c) => {
    const m = /^(?:press|hit|push)\s+(?:the\s+)?(.+)$/i.exec(c);
    if (!m) return null;
    const key = normalizeKey(m[1]);
    if (key) return [{ action: 'press', key }];
    if (/\b(?:button|link|icon)$/i.test(m[1].trim())) {
      const target = cleanTargetLabel(m[1]);
      return target ? [{ action: 'click', target }] : null;
    }
    return null;
  },

  // click
  (c) => {
    const m = /^(?:click|tap|select|choose)\s+(?:on\s+)?(?:the\s+)?(.+)$/i.exec(c);
    if (!m) return null;
    const raw = m[1].trim();
    if (/^(?:it|this|that|them|here|there|something|anything|one|the\s+one)$/i.test(raw)) return null;
    const target = cleanTargetLabel(raw);
    if (!target || target.length > 80 || target.split(/\s+/).length > 7) return null;
    if (/^(?:first|second|third|fourth|fifth|top|best|\d+(?:st|nd|rd|th)?)\b/i.test(target)) return null;
    return [{ action: 'click', target }];
  },

  // open / navigate
  (c, ctx) => {
    const m = /^(?:open(?:\s+up)?|go\s+to|goto|visit|navigate\s+to|launch|load|take\s+me\s+to|show\s+me|bring\s+up|pull\s+up|browse\s+to|browse)\s+(.+)$/i.exec(c);
    if (!m) return null;
    let rest = m[1].trim();
    const inNewTab = /\s+in\s+(?:a\s+)?(?:new|another|separate)\s+tab$/i.test(rest);
    rest = rest.replace(/\s+in\s+(?:a\s+)?(?:new|another|separate)\s+tab$/i, '').trim();
    const site = resolveSite(rest);
    if (!site) return null;
    if (site.name) ctx.site = SITES[site.name] ? site.name : ctx.site;
    else ctx.site = null;
    ctx.searched = false;
    return [{ action: inNewTab ? 'openNewTab' : 'navigate', url: site.url }];
  },
];

function splitClauses(text) {
  return text.split(SPLITTER).map((part) => cleanCommand(part)).filter(Boolean);
}

// Remove work that cannot change the outcome:
//  - "open youtube" immediately followed by a search ON youtube: the search
//    navigates by itself, so the extra homepage load is pure delay.
//  - YouTube searches go straight to the results URL (one page load, no search
//    box to find or consent dialog to fight) — the same path the single-intent
//    YouTube fast path already uses.
function optimizeActions(actions) {
  const out = [];
  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i];
    const next = actions[i + 1];
    if (action.action === 'navigate' && next && next.action === 'search' && next.site) {
      const site = resolveSite(next.site);
      const here = resolveSite(action.url);
      if (site && here && site.url === here.url) continue;
    }
    if (action.action === 'search' && action.site === 'youtube') {
      out.push({
        action: 'navigate',
        url: `https://www.youtube.com/results?search_query=${encodeURIComponent(action.query)}`,
      });
      continue;
    }
    out.push(action);
  }
  return out;
}

// Parse a whole message into a validated sequence, or null when anything is
// unclear. Options:
//   isDelegation(text) – true for "as you like"-style queries (left to the model)
//   config             – runtime config forwarded to validatePlan
function parseCommandSequence(message, { isDelegation = () => false, config = {} } = {}) {
  const original = String(message || '').trim();
  if (!original || original.length > 400 || original.includes('\n')) return null;
  if (SENSITIVE_WORDS.test(original)) return null;

  const text = cleanCommand(original);
  if (!text) return null;
  // Questions and chit-chat belong to the conversational model.
  if (/^(?:how|why|what|who|when|where|which|is|are|do|does|did|can|could|would|should|tell|explain|describe|summari[sz]e|remember|define|translate|write\s+(?:a|an|me|some)\b)\b/i.test(text)
    && !/^(?:can|could|would)\s+you\b/i.test(original)) {
    return null;
  }
  if (/\?$/.test(original) && !/^(?:can|could|would|will)\s+you\b/i.test(original)) return null;

  const clauses = splitClauses(text);
  if (!clauses.length || clauses.length > MAX_SEQUENCE_ACTIONS) return null;

  const ctx = {
    site: null,
    searched: false,
    mentionsYoutube: /\byou\s*tube\b/i.test(text),
    isDelegation: (value) => Boolean(isDelegation(String(value || ''))),
  };

  const raw = [];
  for (const clause of clauses) {
    let produced = null;
    for (const parser of CLAUSE_PARSERS) {
      produced = parser(clause, ctx);
      if (produced) break;
    }
    if (!produced || !produced.length) return null;
    raw.push(...produced);
    if (raw.length > MAX_SEQUENCE_ACTIONS) return null;
  }

  const actions = optimizeActions(raw);

  // Every action must pass the same allowlist the model path uses.
  try {
    const validated = validatePlan(actions, { ...config, maxActions: Math.max(MAX_SEQUENCE_ACTIONS, actions.length) });
    if (validated.length !== actions.length) return null;
  } catch {
    return null;
  }
  return { actions, clauses };
}

module.exports = {
  parseCommandSequence,
  cleanCommand,
  splitClauses,
  resolveSite,
  searchSite,
  optimizeActions,
  MAX_SEQUENCE_ACTIONS,
};
