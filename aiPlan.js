// Phase 3 — Allowlisted AI action schema.
// The AI model only picks from these actions; Neo resolves targets and executes them.
// There is deliberately no way for a model to run JavaScript, shell commands or code.
const { SITES } = require('./controller');

const FORBIDDEN_FIELDS = new Set([
  'code', 'script', 'javascript', 'js', 'eval', 'exec', 'execute', 'shell',
  'command', 'cmd', 'function', 'expression', 'file', 'path', 'module',
  'require', 'import', 'process', 'env',
]);

const PRESS_KEYS = new Set([
  'enter', 'return', 'escape', 'esc', 'tab', 'space', 'backspace', 'delete',
  'up', 'down', 'left', 'right', 'pageup', 'pagedown',
]);

const DIRECTIONS = new Set(['down', 'up', 'top', 'bottom']);
const SITE_NAMES = Object.keys(SITES);

const ALLOWED_ACTIONS = Object.freeze({
  navigate: { url: 'required' },
  search: { query: 'required', site: 'optional' },
  openResult: { index: 'required' },
  click: { target: 'required' },
  type: { target: 'required', text: 'required' },
  press: { key: 'required' },
  scroll: { direction: 'required' },
  read: {},
  screenshot: {},
  back: {},
  forward: {},
  inspect: {},
  links: {},
  wait: { seconds: 'optional', ms: 'optional' },
  openNewTab: { url: 'optional' },
  switchTab: { index: 'required' },
  closeTab: { index: 'optional' },
});

// Model-facing tool names (toolRegistry.js) may differ from internal action
// names; aliases keep both sides working while validation stays strict.
const ACTION_ALIASES = Object.freeze({
  goto: 'navigate',
  fill: 'type',
  presskey: 'press',
  goback: 'back',
  goforward: 'forward',
  inspectpage: 'inspect',
  getpagetext: 'read',
  getlinks: 'links',
  takescreenshot: 'screenshot',
  waitforpage: 'wait',
  // Canonical (camel-case) names: a lowercase value matches no `case` in
  // validatePlan and silently produced an action that did nothing.
  opentab: 'openNewTab',
  newtab: 'openNewTab',
  switchtab: 'switchTab',
  closetab: 'closeTab',
  // Common model phrasings for the same tools.
  open: 'navigate',
  visit: 'navigate',
  gotourl: 'navigate',
  opensite: 'navigate',
  openurl: 'navigate',
  openwebsite: 'navigate',
  websearch: 'search',
  searchweb: 'search',
  opensearchresult: 'openResult',
  clickresult: 'openResult',
  clickelement: 'click',
  typetext: 'type',
  entertext: 'type',
  inputtext: 'type',
  scrolldown: 'scroll',
  scrollup: 'scroll',
  screenshotpage: 'screenshot',
  readpage: 'read',
  gettext: 'read',
  wait_for_page: 'wait',
  sleep: 'wait',
  back_page: 'back',
  navigateback: 'back',
  navigateforward: 'forward',
});

// Ordinal words models (and users) use for result positions.
const ORDINALS = Object.freeze({
  first: 1, '1st': 1, one: 1, top: 1, best: 1,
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

// Accept "2", "#2", "2nd", "second", "result 3", "the first one" as an index.
function coerceIndex(value) {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return value;
  const text = value.toLowerCase().trim();
  if (!text) return value;
  const digits = /^[^\d]*?(\d{1,2})(?:st|nd|rd|th)?[^\d]*$/.exec(text);
  if (digits) return Number(digits[1]);
  for (const word of text.split(/[^a-z0-9]+/)) {
    if (ORDINALS[word]) return ORDINALS[word];
  }
  return value;
}

// Elements are shown to the model as button: "Label" / input: "Label". Models
// sometimes pass the whole thing back as the target, which matches nothing.
const ROLE_PREFIX = /^(?:button|link|a|input|textbox|text\s*box|text\s*field|searchbox|search\s*box|combobox|checkbox|radio|tab|menuitem|menu\s*item|option|textarea|heading|image|img|icon|div|span)\s*[:=-]\s*/i;

function stripRolePrefix(value) {
  if (typeof value !== 'string') return value;
  let text = value.trim();
  if (ROLE_PREFIX.test(text)) text = text.replace(ROLE_PREFIX, '').trim();
  const quoted = /^(["'\u201c\u2018`])([\s\S]+)(["'\u201d\u2019`])$/.exec(text);
  if (quoted) text = quoted[2].trim();
  return text || value;
}

// First non-empty string among several field names models use for the same thing.
function pick(item, ...keys) {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === 'string' && value.trim()) return value;
    if (typeof value === 'number') return String(value);
  }
  return undefined;
}

const GENERIC_SITE_WORDS = /^(?:the\s+)?(?:web|internet|online|net|browser|search\s*engine|anywhere|default|any|none|null|google\s+search|web\s+search)$/i;

const DIRECTION_SYNONYMS = Object.freeze({
  pagedown: 'down', 'page down': 'down', pgdn: 'down', 'page-down': 'down', page_down: 'down', 'scroll down': 'down', downward: 'down', downwards: 'down', more: 'down', next: 'down',
  pageup: 'up', 'page up': 'up', pgup: 'up', 'page-up': 'up', page_up: 'up', 'scroll up': 'up', upward: 'up', upwards: 'up',
  start: 'top', home: 'top', beginning: 'top', 'the top': 'top', 'top of page': 'top', 'top of the page': 'top', 'page top': 'top',
  end: 'bottom', 'the bottom': 'bottom', 'bottom of page': 'bottom', 'bottom of the page': 'bottom', 'page bottom': 'bottom', footer: 'bottom',
});

const KEY_SYNONYMS = Object.freeze({
  'arrow down': 'down', arrowdown: 'down', 'arrow up': 'up', arrowup: 'up',
  'arrow left': 'left', arrowleft: 'left', 'arrow right': 'right', arrowright: 'right',
  'page down': 'pagedown', pgdn: 'pagedown', page_down: 'pagedown', 'page-down': 'pagedown',
  'page up': 'pageup', pgup: 'pageup', page_up: 'pageup', 'page-up': 'pageup',
  'spacebar': 'space', ' ': 'space', 'del': 'delete', 'back space': 'backspace',
  'enter key': 'enter', 'return key': 'enter', 'escape key': 'escape', 'tab key': 'tab',
  '\n': 'enter',
});

const ALLOWED_NAMES = Object.freeze(
  Object.fromEntries(Object.keys(ALLOWED_ACTIONS).map((name) => [name.toLowerCase(), name]))
);

// Block AI navigation to localhost / private network targets by default
// (the user can opt in via config.allowPrivateUrls).
function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1' || host === '0.0.0.0' || host === '[::1]') return true;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
  }
  return false;
}

const LIMITS = Object.freeze({
  url: 2048,
  query: 500,
  target: 200,
  text: 1000,
  site: 100,
});

function cleanString(value, max, label) {
  if (typeof value !== 'string') throw new Error(`${label} must be text.`);
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!cleaned) throw new Error(`${label} is empty.`);
  if (cleaned.length > max) throw new Error(`${label} is too long (max ${max} characters).`);
  return cleaned;
}

function validUrl(value, config = {}) {
  let url = cleanString(value, LIMITS.url, 'url')
    .replace(/^[<"'`\u201c\u2018(\[]+|[>"'`\u201d\u2019)\]]+$/g, '')
    .replace(/[.?!,;]+$/, '')
    .trim();
  // Site names from Neo's alias table ("google", "youtube", ...).
  const compact = url.toLowerCase().replace(/\s+/g, '');
  if (SITE_NAMES.includes(compact)) return SITES[compact];
  // Small models often omit the scheme: "example.com" -> https://example.com,
  // and a bare word like "google" -> https://google.com (same as resolveUrl).
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]\S*)?$/i.test(url)) url = `https://${url}`;
    else if (/^[a-z0-9-]+$/i.test(url)) url = `https://${url}.com`;
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('The AI returned an invalid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http(s) URLs are allowed in an AI plan.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with credentials are not allowed in an AI plan.');
  }
  if (!config.allowPrivateUrls && isPrivateHost(parsed.hostname)) {
    throw new Error('Navigation to localhost/private network addresses is blocked for AI plans.');
  }
  // Models often navigate straight to a YouTube results URL built from the
  // whole instruction. Clean its query like a search action so the word
  // "trailer" (and other intent nouns) survives into the actual search.
  try {
    if (parsed.hostname.toLowerCase().replace(/^www\./, '') === 'youtube.com' && parsed.pathname === '/results') {
      const rawQuery = parsed.searchParams.get('search_query');
      if (rawQuery) {
        const cleaned = cleanSearchQuery(rawQuery);
        if (cleaned !== rawQuery) {
          parsed.searchParams.set('search_query', cleaned);
          return parsed.toString();
        }
      }
    }
  } catch {
    // Keep the original URL if the query cannot be cleaned.
  }
  return url;
}

function validSite(value, config = {}) {
  const raw = cleanString(value, LIMITS.site, 'site').toLowerCase();
  const compact = raw.replace(/\s+/g, '');
  if (SITE_NAMES.includes(compact)) return compact;
  // Models often pass a full URL ("https://web.whatsapp.com/") or a bare host
  // ("www.google.com") as the site. Reduce it to the hostname the search runs on.
  let candidate = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    candidate = `https://${candidate.replace(/^\/+/, '')}`;
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`The site "${raw}" is not supported.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`The site "${raw}" is not supported.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Sites with credentials are not allowed in an AI plan.');
  }
  const site = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  const known = SITE_NAMES.includes(site) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(site);
  if (!known) throw new Error(`The site "${site}" is not supported.`);
  if (!config.allowPrivateUrls && !SITE_NAMES.includes(site) && isPrivateHost(site)) {
    throw new Error('Searching on localhost/private network addresses is blocked for AI plans.');
  }
  return site;
}

function validNumber(value, label, min, max) {
  const number = typeof value === 'string' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number < min || number > max) {
    throw new Error(`${label} must be a number between ${min} and ${max}.`);
  }
  return number;
}

// Models often copy the whole instruction into the search query
// ("avengers doomsday and play doomsday trailer", "Mine then send a
// massage : hi"). Cut the trailing instruction clause so the search itself
// matches pages/chats. Plain topics are untouched ("rock and roll music").
function cleanSearchQuery(value) {
  let query = cleanString(value, LIMITS.query, 'query');
  query = query.replace(/[\\\s]+$/, '').trim();
  query = query.replace(/^(?:search(?:\s+for)?|find)\s+/i, '');
  const clause = /\s+(?:and\s+then|then|and)\s+(?:play|open|watch|send|click|type|go\s+to|navigate|search|find)\b.*$/i.exec(query);
  query = query.replace(/\s+(?:and\s+then|then|and)\s+(?:play|open|watch|send|click|type|go\s+to|navigate|search|find)\b.*$/i, '');
  query = query.replace(/\s+then\b.*$/i, '').trim();
  // "and play the Avengers doomsday trailer": the cut clause repeats the
  // topic and names what to play. Keep "trailer" in the search itself,
  // otherwise results are breakdown videos instead of the official trailer.
  if (clause && /\btrailer\b/i.test(clause[0]) && !/\btrailer\b/i.test(query)) {
    query = `${query} trailer`;
  }
  if (!query) throw new Error('query is empty.');
  // Sentence-length "queries" are usually the model echoing a previous
  // answer back as a search. Reject so the loop can ask for a real topic.
  if (query.split(/\s+/).length > 16 || /\bI could not\b/i.test(query) || /\bdoes not match the search\b/i.test(query)) {
    throw new Error('query looks like a sentence, not a search topic. Use a short topic phrase.');
  }
  return query;
}

// Converts a model-produced JSON array into the strict internal action shape.
function validatePlan(raw, config = {}) {
  const maxActions = Number(config.maxActions) || 10;
  if (!Array.isArray(raw)) throw new Error('The AI plan must be a JSON array of actions.');
  if (raw.length === 0) throw new Error('The AI plan contains no actions.');
  if (raw.length > maxActions) {
    throw new Error(`The AI plan has ${raw.length} actions; the limit is ${maxActions}.`);
  }

  return raw.map((item, index) => {
    const where = `Action ${index + 1}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`${where} is not an object.`);
    }
    for (const key of Object.keys(item)) {
      if (FORBIDDEN_FIELDS.has(key.toLowerCase())) {
        throw new Error(`${where} contains a forbidden field ("${key}"). Code execution is not allowed.`);
      }
    }

    const requested = typeof item.action === 'string' ? item.action.toLowerCase().trim() : '';
    const name = ALLOWED_NAMES[requested] || ACTION_ALIASES[requested];
    if (!name) {
      throw new Error(`${where} uses an unsupported action "${item.action || '(empty)'}".`);
    }

    const action = { type: name };
    switch (name) {
      case 'navigate':
        action.target = validUrl(pick(item, 'url', 'target', 'link', 'href', 'website', 'site', 'address') ?? item.url, config);
        break;
      case 'search':
        action.query = cleanSearchQuery(pick(item, 'query', 'q', 'text', 'search', 'term', 'keywords') ?? item.query);
        if (item.site !== undefined && item.site !== null && item.site !== ''
          && !(typeof item.site === 'string' && GENERIC_SITE_WORDS.test(item.site.trim()))) {
          action.site = validSite(item.site, config);
        } else {
          action.site = null;
        }
        break;
      case 'openResult': {
        const index = validNumber(coerceIndex(item.index ?? item.number ?? item.result ?? item.position ?? item.n), 'index', 1, 10);
        if (!Number.isInteger(index)) throw new Error(`${where} index must be a whole number.`);
        action.index = index;
        break;
      }
      case 'click':
        action.text = stripRolePrefix(cleanString(pick(item, 'target', 'text', 'label', 'name', 'element', 'button', 'link') ?? item.target, LIMITS.target, 'target'));
        break;
      case 'type':
        action.target = stripRolePrefix(cleanString(pick(item, 'target', 'field', 'label', 'name', 'element', 'input', 'selector', 'placeholder') ?? item.target, LIMITS.target, 'target'));
        action.text = cleanString(pick(item, 'text', 'value', 'content', 'input_text', 'message', 'query') ?? item.text, LIMITS.text, 'text');
        break;
      case 'press': {
        let key = cleanString(pick(item, 'key', 'keys', 'name') ?? item.key, 40, 'key').toLowerCase().replace(/^key-?/, '').trim();
        key = KEY_SYNONYMS[key] || key;
        if (key === 'return') key = 'enter';
        if (key === 'esc') key = 'escape';
        if (!PRESS_KEYS.has(key)) throw new Error(`${where} uses an unsupported key "${key}".`);
        action.key = key;
        break;
      }
      case 'scroll': {
        // "scrollDown" / "scrollUp" aliases carry the direction in their name.
        const implied = requested === 'scrolldown' ? 'down' : requested === 'scrollup' ? 'up' : undefined;
        let direction = cleanString(pick(item, 'direction', 'to', 'where') ?? item.direction ?? implied, 40, 'direction')
          .toLowerCase()
          .trim()
          .replace(/^to\s+(?:the\s+)?/, '');
        direction = DIRECTION_SYNONYMS[direction] || direction;
        if (!DIRECTIONS.has(direction)) throw new Error(`${where} uses an unsupported direction "${direction}".`);
        action.direction = direction;
        break;
      }
      case 'wait': {
        let ms;
        if (item.ms !== undefined && item.ms !== null) {
          ms = validNumber(item.ms, 'ms', 100, 20000);
        } else if (item.seconds !== undefined && item.seconds !== null) {
          ms = validNumber(item.seconds, 'seconds', 0.1, 20) * 1000;
        } else {
          // "waitForPage" with no arguments means "let the page settle".
          ms = 2000;
        }
        action.ms = Math.round(ms);
        break;
      }
      case 'openNewTab':
        if (item.url !== undefined && item.url !== null && item.url !== '') {
          action.target = validUrl(item.url, config);
        } else {
          action.target = null;
        }
        break;
      case 'switchTab': {
        const tab = validNumber(coerceIndex(item.index ?? item.tab ?? item.number), 'index', 1, 12);
        if (!Number.isInteger(tab)) throw new Error(`${where} index must be a whole number.`);
        action.index = tab;
        break;
      }
      case 'closeTab':
        if (item.index !== undefined && item.index !== null && item.index !== '') {
          const tab = validNumber(coerceIndex(item.index), 'index', 1, 12);
          if (!Number.isInteger(tab)) throw new Error(`${where} index must be a whole number.`);
          action.index = tab;
        } else {
          action.index = null;
        }
        break;
      case 'read':
      case 'screenshot':
      case 'back':
      case 'forward':
      case 'inspect':
      case 'links':
        break;
      default:
        break;
    }
    return action;
  });
}

function describeAIAction(action) {
  switch (action.type) {
    case 'navigate': {
      let host = action.target.replace(/^https?:\/\//, '').replace(/^www\./, '');
      host = host.split('/')[0];
      return `Navigate to ${host}`;
    }
    case 'search':
      return action.site ? `Search for "${action.query}" on ${action.site}` : `Search for "${action.query}"`;
    case 'openResult':
      return `Open result #${action.index}`;
    case 'click':
      return `Click "${action.text}"`;
    case 'type':
      return `Type "${action.text}" into ${action.target.replace(/^(?:the\s+|a\s+|an\s+)/i, '')}`;
    case 'press':
      return `Press ${action.key === 'enter' ? 'Enter' : action.key}`;
    case 'scroll':
      return `Scroll ${action.direction}`;
    case 'read':
      return 'Read the results';
    case 'screenshot':
      return 'Take a screenshot';
    case 'back':
      return 'Go back';
    case 'forward':
      return 'Go forward';
    case 'inspect':
      return 'Inspect page elements';
    case 'links':
      return 'Get page links';
    case 'openNewTab':
      return action.target
        ? `Open a new tab to ${action.target.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]}`
        : 'Open a new tab';
    case 'switchTab':
      return `Switch to tab #${action.index}`;
    case 'closeTab':
      return action.index ? `Close tab #${action.index}` : 'Close task tab';
    case 'wait':
      return `Wait ${action.ms / 1000}s`;
    default:
      return action.type;
  }
}

module.exports = {
  ALLOWED_ACTIONS,
  ACTION_ALIASES,
  FORBIDDEN_FIELDS,
  PRESS_KEYS,
  DIRECTIONS,
  validatePlan,
  describeAIAction,
  isPrivateHost,
};
