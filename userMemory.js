// NEO local user memory + instant replies.
//
// Two small, dependency-free jobs that remove whole model rounds:
//
//  1. Remember what the user explicitly tells Neo about themselves ("my name is
//     Sam", "I live in Pune", "remember that I prefer dark mode") in a local
//     JSON file, and give the model that profile in every prompt. Before this,
//     the model only saw the last 12 chat turns and answered "I don't have
//     memory of past conversations" to "what's my name I told you before".
//  2. Answer the trivially answerable instantly — greetings, thanks, and
//     questions about the remembered profile — with no model call at all.
//
// Everything stays on this machine (neo-user-memory.json is gitignored). The
// user can wipe it at any time by saying "forget my name" / "forget everything
// about me". Only facts the user states about themselves are stored.
const fs = require('fs');
const path = require('path');

const MEMORY_FILE = process.env.NEO_USER_MEMORY_FILE || path.join(__dirname, 'neo-user-memory.json');
const MAX_NOTES = 20;
const MAX_FAVORITES = 12;

const EMPTY = () => ({ name: '', location: '', favorites: {}, notes: [], updatedAt: 0 });

let cache = null;
let cacheStamp = -1;

function load() {
  let stamp = 0;
  try { stamp = fs.statSync(MEMORY_FILE).mtimeMs; } catch { stamp = 0; }
  if (cache && stamp === cacheStamp) return cache;
  let parsed = null;
  try { parsed = JSON.parse(fs.readFileSync(MEMORY_FILE, 'utf8')); } catch { parsed = null; }
  const base = EMPTY();
  cache = parsed && typeof parsed === 'object' ? {
    name: typeof parsed.name === 'string' ? parsed.name.slice(0, 60) : '',
    location: typeof parsed.location === 'string' ? parsed.location.slice(0, 80) : '',
    favorites: parsed.favorites && typeof parsed.favorites === 'object' && !Array.isArray(parsed.favorites) ? parsed.favorites : {},
    notes: Array.isArray(parsed.notes) ? parsed.notes.filter((n) => typeof n === 'string').slice(-MAX_NOTES) : [],
    updatedAt: Number(parsed.updatedAt) || 0,
  } : base;
  cacheStamp = stamp;
  return cache;
}

function save(profile) {
  profile.updatedAt = Date.now();
  try {
    fs.writeFileSync(MEMORY_FILE, `${JSON.stringify(profile, null, 2)}\n`);
  } catch {
    // Memory is a convenience: a read-only folder must never break a reply.
  }
  cache = profile;
  try { cacheStamp = fs.statSync(MEMORY_FILE).mtimeMs; } catch { cacheStamp = -1; }
}

function clear() {
  save(EMPTY());
}

function titleCase(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

// Words that follow "my name is" but are not a name.
const NOT_A_NAME = new Set([
  'not', 'what', 'who', 'why', 'how', 'a', 'an', 'the', 'it', 'that', 'this', 'your', 'my', 'also', 'actually',
  'in', 'on', 'at', 'is', 'are', 'was', 'and', 'or', 'but', 'so', 'just', 'here', 'there', 'there', 'unknown',
  'secret', 'private', 'none', 'nothing', 'nobody', 'neo', 'you', 'me', 'i',
  'later', 'back', 'maybe', 'when', 'if', 'now', 'tomorrow', 'tonight', 'soon', 'today', 'whenever', 'once', 'after', 'before',
]);
const NAME_STOP = new Set(['and', 'but', 'so', 'because', 'from', 'who', 'which', 'please', 'btw', 'then', 'what', 'can', 'will', 'i', 'im', 'in', 'at', 'on', 'the', 'is', 'do', 'remember', 'ok', 'okay']);

function extractName(text) {
  // Strong forms: unambiguous statements of the user's name.
  const strong = /\b(?:my\s+(?:full\s+|first\s+|real\s+)?name\s*(?:is|'s|\u2019s|:|=)|i\s+am\s+called|i'?m\s+called|people\s+call\s+me)\s+([\p{L}][\p{L}'.-]*(?:\s+[\p{L}][\p{L}'.-]*){0,2})/iu.exec(text);
  // "call me X" is common in other senses ("call me later"), so it needs a
  // clear lead-in AND a capitalised name.
  const soft = strong ? null : /(?:^|\b(?:you\s+can|please|pls|just|always|then|so)\s+)call\s+me\s+(\p{Lu}[\p{L}'.-]*(?:\s+\p{Lu}[\p{L}'.-]*){0,2})/u.exec(text);
  const m = strong || soft;
  if (!m) return '';
  const words = [];
  for (const raw of m[1].split(/\s+/)) {
    const word = raw.replace(/[.'-]+$/, '');
    if (!word || NAME_STOP.has(word.toLowerCase())) break;
    words.push(word);
  }
  if (!words.length || NOT_A_NAME.has(words[0].toLowerCase())) return '';
  if (words.some((w) => w.length > 24)) return '';
  return words.map(titleCase).join(' ');
}

function extractLocation(text) {
  const m = /\bi\s+(?:live|stay|reside)\s+in\s+([\p{L}][\p{L}\s'.-]{1,40}?)(?=$|[.,!?;\n]|\s+(?:and|but|so|because|with|now)\b)/iu.exec(text)
    || /\bi\s+(?:am|'m|’m)\s+(?:currently\s+)?(?:living|staying|based)\s+in\s+([\p{L}][\p{L}\s'.-]{1,40}?)(?=$|[.,!?;\n]|\s+(?:and|but|so|because|with|now)\b)/iu.exec(text);
  if (!m) return '';
  const place = m[1].trim().replace(/\s+/g, ' ');
  if (!place || NOT_A_NAME.has(place.toLowerCase())) return '';
  return place.split(' ').map(titleCase).join(' ');
}

function extractFavorites(text) {
  const out = {};
  const re = /\bmy\s+fav(?:ou?rite)?\s+([a-z][a-z ]{1,24}?)\s+(?:is|are|=|:)\s+([^.,!?;\n]{2,60})/gi;
  let m;
  while ((m = re.exec(text))) {
    const thing = m[1].trim().toLowerCase();
    const value = m[2].trim();
    if (thing && value && !/^(?:what|who|which)\b/i.test(value)) out[thing] = value;
  }
  return out;
}

function extractNote(text) {
  const t = String(text || '').trim();
  if (/\?\s*$/.test(t)) return '';
  const m = /^(?:please\s+|neo[,\s]+)?(?:remember|note|keep\s+in\s+mind)\s+(?:that\s+)?(.{4,200})$/i.exec(t);
  if (!m) return '';
  const note = m[1].trim().replace(/[.!\s]+$/, '');
  // "remember my name" style questions/commands carry no new fact.
  if (/^(?:my\s+name|me|this|that|it)$/i.test(note)) return '';
  if (/^my\s+name\s+is\b/i.test(note)) return '';
  return note;
}

// Learn from one user message. Returns true when something new was stored.
function learnFrom(text, { persist = true, fillOnly = false } = {}) {
  const value = String(text || '').trim();
  if (!value || value.length > 600) return false;
  const profile = JSON.parse(JSON.stringify(load()));
  let changed = false;

  const name = extractName(value);
  if (name && name !== profile.name && !(fillOnly && profile.name)) { profile.name = name; changed = true; }

  const location = extractLocation(value);
  if (location && location !== profile.location && !(fillOnly && profile.location)) { profile.location = location; changed = true; }

  const favorites = extractFavorites(value);
  for (const [thing, fav] of Object.entries(favorites)) {
    if (fillOnly && thing in profile.favorites) continue;
    if (profile.favorites[thing] !== fav && Object.keys(profile.favorites).length < MAX_FAVORITES + (thing in profile.favorites ? 1 : 0)) {
      profile.favorites[thing] = fav;
      changed = true;
    }
  }

  const note = extractNote(value);
  if (note && !profile.notes.some((n) => n.toLowerCase() === note.toLowerCase())) {
    profile.notes = [...profile.notes, note].slice(-MAX_NOTES);
    changed = true;
  }

  if (changed && persist) save(profile);
  return changed;
}

// Replay earlier user turns of the current chat (they may predate this
// feature, or the chat may have been opened on another machine).
function learnFromHistory(history) {
  let changed = false;
  for (const entry of Array.isArray(history) ? history : []) {
    if (entry && entry.role === 'user' && typeof entry.text === 'string') {
      if (learnFrom(entry.text, { fillOnly: true })) changed = true;
    }
  }
  return changed;
}

function isEmpty(profile = load()) {
  return !profile.name && !profile.location && !profile.notes.length && !Object.keys(profile.favorites).length;
}

// Prompt block shared by the chat and task system prompts.
function promptSection() {
  const profile = load();
  if (isEmpty(profile)) return '';
  const lines = [];
  if (profile.name) lines.push(`- The user's name is ${profile.name}.`);
  if (profile.location) lines.push(`- The user lives in ${profile.location}.`);
  for (const [thing, value] of Object.entries(profile.favorites)) lines.push(`- Their favourite ${thing} is ${value}.`);
  for (const note of profile.notes) lines.push(`- They asked you to remember: ${note}.`);
  return `\n\nWhat the user has told you about themselves (saved locally, valid across chats — you DO remember this; use it naturally and never claim you have no memory of it):\n${lines.join('\n')}`;
}

const GREETING = /^(?:hi+|hello+|hey+|heya|hiya|hola|yo|namaste|sup|howdy|good\s+(?:morning|afternoon|evening)|(?:hi+|hello+|hey+)\s+(?:there|neo)|what'?s\s+up|whats\s+up)[\s!.,?]*$/i;
const THANKS = /^(?:thanks?(?:\s+a\s+lot|\s+so\s+much)?|thank\s+you(?:\s+so\s+much|\s+very\s+much)?|thx|ty|many\s+thanks|cheers)(?:\s+neo)?[\s!.]*$/i;

const ASK_NAME = /\b(?:my\s+name|who\s+am\s+i|(?:what|how)\s+(?:do|should)\s+(?:you|i)\s+call\s+me|what\s+(?:am\s+i|should\s+i\s+be)\s+called)\b/i;
const ASK_LOCATION = /\bwhere\s+(?:do\s+)?i\s+(?:live|stay)\b|\bmy\s+(?:city|location|town)\b/i;
const ASK_ABOUT_ME = /\bwhat\s+(?:do\s+you\s+(?:know|remember)|did\s+i\s+(?:tell|say))\b.*\b(?:about\s+me|i\s+told|i\s+said)\b|\bwhat\s+do\s+you\s+(?:know|remember)\s+about\s+me\b/i;
const MEMORY_QUESTION = /^(?:(?:hey|hi|ok(?:ay)?|neo)[\s,]+)?(?:what(?:'s|s|\s+is|\s+was)?|do\s+you\s+(?:remember|know)|can\s+you\s+(?:tell|remember)|tell\s+me|remind\s+me|who|say|how|what\s+do\s+you)\b/i;
const FORGET = /^(?:please\s+)?forget\s+(?:about\s+)?(?:(my\s+name)|(my\s+(?:location|city|home|town))|(everything(?:\s+about\s+me)?|all\s+(?:of\s+)?(?:that|this|it)|what\s+i\s+(?:told|said)(?:\s+you)?|my\s+(?:details|info|information|memory|profile)))[\s.!]*$/i;

function facts(profile) {
  const parts = [];
  if (profile.name) parts.push(`your name is ${profile.name}`);
  if (profile.location) parts.push(`you live in ${profile.location}`);
  for (const [thing, value] of Object.entries(profile.favorites)) parts.push(`your favourite ${thing} is ${value}`);
  for (const note of profile.notes) parts.push(`you asked me to remember: ${note}`);
  return parts;
}

// Instant answer for a message, or null when the model should handle it.
// `learnFirst` makes "my name is Sam" acknowledge immediately, too.
function instantReply(message, { history = [] } = {}) {
  const text = String(message || '').trim();
  if (!text || text.length > 200) return null;

  // Anything the user said earlier in this chat counts, even if it predates
  // the memory file.
  learnFromHistory(history);

  const forget = FORGET.exec(text);
  if (forget) {
    const profile = JSON.parse(JSON.stringify(load()));
    if (forget[1]) { profile.name = ''; save(profile); return "Okay, I've forgotten your name."; }
    if (forget[2]) { profile.location = ''; save(profile); return "Okay, I've forgotten where you live."; }
    clear();
    return "Okay, I've forgotten everything you told me about yourself.";
  }

  const profile = load();

  // Statement of fact: store it and confirm, no model round needed.
  if (!/\?\s*$/.test(text) && !MEMORY_QUESTION.test(text)) {
    const before = JSON.stringify(profile);
    const learned = learnFrom(text);
    const only = /^(?:(?:hi+|hello+|hey+)[\s,!]+)?(?:(?:ok(?:ay)?|so|well)[\s,]+)?(?:my\s+(?:full\s+|first\s+)?name\s*(?:is|'s|:)|(?:you\s+can\s+|please\s+)?call\s+me|i\s+am\s+called|i'?m\s+called)\s+[^.!?\n]{1,60}[\s.!]*$/i.test(text);
    if (learned && only && JSON.stringify(load()) !== before) {
      const name = load().name;
      return name ? `Nice to meet you, ${name}! I'll remember your name.` : null;
    }
    if (learned && /^(?:please\s+|neo[,\s]+)?(?:remember|note|keep\s+in\s+mind)\b/i.test(text)) {
      return "Got it — I'll remember that.";
    }
  }

  if (GREETING.test(text)) {
    return profile.name ? `Hi ${profile.name}! What would you like me to do?` : 'Hi! What would you like me to do?';
  }
  if (THANKS.test(text)) {
    return profile.name ? `You're welcome, ${profile.name}! Anything else?` : "You're welcome! Anything else?";
  }

  if (ASK_ABOUT_ME.test(text)) {
    const parts = facts(profile);
    if (!parts.length) return "You haven't told me anything about yourself yet. Tell me your name or anything you'd like me to remember.";
    return `Here's what I remember: ${parts.join('; ')}.`;
  }
  if (MEMORY_QUESTION.test(text) && ASK_NAME.test(text)) {
    return profile.name
      ? `Your name is ${profile.name}.`
      : "You haven't told me your name yet. Tell me and I'll remember it.";
  }
  if (MEMORY_QUESTION.test(text) && ASK_LOCATION.test(text)) {
    return profile.location
      ? `You live in ${profile.location}.`
      : "You haven't told me where you live yet.";
  }
  return null;
}

module.exports = {
  load,
  clear,
  learnFrom,
  learnFromHistory,
  promptSection,
  instantReply,
  extractName,
  extractLocation,
  extractNote,
  MEMORY_FILE,
};
