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
  wait: { seconds: 'optional', ms: 'optional' },
});

const ALLOWED_NAMES = Object.freeze(
  Object.fromEntries(Object.keys(ALLOWED_ACTIONS).map((name) => [name.toLowerCase(), name]))
);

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

function validUrl(value) {
  const url = cleanString(value, LIMITS.url, 'url');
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
  return url;
}

function validSite(value) {
  const site = cleanString(value, LIMITS.site, 'site').toLowerCase().replace(/^www\./, '');
  if (SITE_NAMES.includes(site) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(site)) return site;
  throw new Error(`The site "${site}" is not supported.`);
}

function validNumber(value, label, min, max) {
  const number = typeof value === 'string' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number < min || number > max) {
    throw new Error(`${label} must be a number between ${min} and ${max}.`);
  }
  return number;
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
    const name = ALLOWED_NAMES[requested];
    if (!name) {
      throw new Error(`${where} uses an unsupported action "${item.action || '(empty)'}".`);
    }

    const action = { type: name };
    switch (name) {
      case 'navigate':
        action.target = validUrl(item.url ?? item.target);
        break;
      case 'search':
        action.query = cleanString(item.query, LIMITS.query, 'query');
        if (item.site !== undefined && item.site !== null && item.site !== '') {
          action.site = validSite(item.site);
        } else {
          action.site = null;
        }
        break;
      case 'openResult': {
        const index = validNumber(item.index, 'index', 1, 10);
        if (!Number.isInteger(index)) throw new Error(`${where} index must be a whole number.`);
        action.index = index;
        break;
      }
      case 'click':
        action.text = cleanString(item.target ?? item.text, LIMITS.target, 'target');
        break;
      case 'type':
        action.target = cleanString(item.target, LIMITS.target, 'target');
        action.text = cleanString(item.text, LIMITS.text, 'text');
        break;
      case 'press': {
        const key = cleanString(item.key, 40, 'key').toLowerCase().replace(/^key-?/, '');
        if (!PRESS_KEYS.has(key)) throw new Error(`${where} uses an unsupported key "${key}".`);
        action.key = key;
        break;
      }
      case 'scroll': {
        const direction = cleanString(item.direction, 40, 'direction')
          .toLowerCase()
          .replace(/^to\s+(?:the\s+)?/, '');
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
          throw new Error(`${where} needs "seconds" or "ms".`);
        }
        action.ms = Math.round(ms);
        break;
      }
      case 'read':
      case 'screenshot':
      case 'back':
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
    case 'wait':
      return `Wait ${action.ms / 1000}s`;
    default:
      return action.type;
  }
}

module.exports = {
  ALLOWED_ACTIONS,
  FORBIDDEN_FIELDS,
  validatePlan,
  describeAIAction,
};
