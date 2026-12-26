// Unit checks for the deterministic intent router, the tolerant action
// validation and the local user memory. No network, no browser, no model.
const os = require('os');
const path = require('path');
const fs = require('fs');

// Never touch the real memory file from a test.
process.env.NEO_USER_MEMORY_FILE = path.join(os.tmpdir(), `neo-user-memory-test-${process.pid}.json`);

const { parseCommandSequence } = require('./intentRouter');
const { validatePlan } = require('./aiPlan');
const userMemory = require('./userMemory');
const promptManager = require('./promptManager');

let failed = 0;
const t = (name, fn) => {
  try {
    fn();
    console.log('PASS', name);
  } catch (e) {
    failed += 1;
    console.log('FAIL', name, '-', e.message);
  }
};
const eq = (actual, expected) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`expected ${b}, got ${a}`);
};
const isDelegation = (text) => /\b(?:as you like|something|anything|whatever|a song|some music)\b/i.test(text);
const route = (message) => {
  const result = parseCommandSequence(message, { isDelegation });
  return result ? result.actions : null;
};

// ---- router: understood commands --------------------------------------------
t('router: scroll down', () => eq(route('scroll down'), [{ action: 'scroll', direction: 'down' }]));
t('router: polite lead-in/trailer is ignored', () => eq(route('Could you please scroll down for me?'), [{ action: 'scroll', direction: 'down' }]));
t('router: scroll to bottom / top', () => {
  eq(route('scroll to the bottom'), [{ action: 'scroll', direction: 'bottom' }]);
  eq(route('scroll to top'), [{ action: 'scroll', direction: 'top' }]);
});
t('router: scroll twice repeats', () => eq(route('scroll up twice').length, 2));
t('router: back then screenshot', () => eq(route('go back and take a screenshot'), [{ action: 'back' }, { action: 'screenshot' }]));
t('router: open + search on the same site collapses to one step', () => eq(
  route('open github and search for neo browser'),
  [{ action: 'search', query: 'neo browser', site: 'github' }]
));
t('router: youtube search goes straight to results then opens result', () => eq(
  route('open youtube and search lofi then open the first result'),
  [{ action: 'navigate', url: 'https://www.youtube.com/results?search_query=lofi' }, { action: 'openResult', index: 1 }]
));
t('router: plain search has no invented site', () => eq(route('search cats'), [{ action: 'search', query: 'cats' }]));
t('router: "and" inside a query is not a split', () => {
  eq(route('search for rock and roll music'), [{ action: 'search', query: 'rock and roll music' }]);
  eq(route('search how to open and close files'), [{ action: 'search', query: 'how to open and close files' }]);
});
t('router: search on a named site (both word orders)', () => {
  eq(route('search laptops on amazon'), [{ action: 'search', query: 'laptops', site: 'amazon' }]);
  eq(route('search amazon for laptops'), [{ action: 'search', query: 'laptops', site: 'amazon' }]);
});
t('router: "on the web" is not a site', () => eq(route('search weather on the web'), [{ action: 'search', query: 'weather' }]));
t('router: open domain / url / site name', () => {
  eq(route('open example.com')[0].action, 'navigate');
  eq(route('go to wikipedia'), [{ action: 'navigate', url: 'https://www.wikipedia.org' }]);
  eq(route('open google maps'), [{ action: 'navigate', url: 'https://www.google.com/maps' }]);
});
t('router: new tab variants', () => {
  eq(route('open a new tab'), [{ action: 'openNewTab' }]);
  eq(route('open youtube in a new tab'), [{ action: 'openNewTab', url: 'https://www.youtube.com' }]);
  eq(route('close this tab'), [{ action: 'closeTab' }]);
  eq(route('switch to the second tab'), [{ action: 'switchTab', index: 2 }]);
});
t('router: open Nth result', () => {
  eq(route('open the 3rd result'), [{ action: 'openResult', index: 3 }]);
  eq(route('play the first video'), [{ action: 'openResult', index: 1 }]);
  eq(route('open result 2'), [{ action: 'openResult', index: 2 }]);
});
t('router: "play it" only after a search in the same command', () => {
  eq(route('play it'), null);
  eq(route('search despacito on youtube and play it').length, 2);
});
t('router: type / press / click', () => {
  eq(route('type hello world in the search box'), [{ action: 'type', target: 'search', text: 'hello world' }]);
  eq(route('press enter'), [{ action: 'press', key: 'enter' }]);
  eq(route('click on "More"'), [{ action: 'click', target: 'More' }]);
  eq(route('press the Search button'), [{ action: 'click', target: 'Search' }]);
});
t('router: comma separated chain', () => eq(
  route('open facebook, scroll down, take a screenshot').map((a) => a.action),
  ['navigate', 'scroll', 'screenshot']
));
t('router: everything it returns passes the allowlist', () => {
  for (const message of ['scroll down', 'open github and search for neo', 'search cats then scroll down', 'wait 3 seconds', 'open the 2nd result']) {
    const actions = route(message);
    if (!actions) throw new Error(`not routed: ${message}`);
    validatePlan(actions, { maxActions: 20 });
  }
});

// ---- router: must NOT guess ---------------------------------------------------
t('router: questions and chit-chat go to the model', () => {
  for (const message of ['what is the weather', 'how do I scroll down', 'tell me a joke', 'hello', 'open youtube?', 'do it again']) {
    eq(route(message), null);
  }
});
t('router: sensitive / account actions go to the model path', () => {
  for (const message of ['buy shoes on amazon', 'send hi to mom', 'log in to github', 'delete my account', 'click the Sign in button']) {
    eq(route(message), null);
  }
});
t('router: delegated choices are left to the model', () => eq(route('play a song as you like on youtube'), null));
t('router: unknown words are never turned into URLs or apps', () => {
  eq(route('open calculator'), null);
  eq(route('open notepad'), null);
});
t('router: all-or-nothing when one part is unclear', () => eq(route('open github and frobnicate the widgets'), null));
t('router: ambiguous clicks are not guessed', () => {
  eq(route('click it'), null);
  eq(route('press ctrl+a'), null);
});

// ---- tolerant validation ------------------------------------------------------
t('validate: tab aliases keep their arguments', () => {
  eq(validatePlan([{ action: 'opentab', url: 'example.com' }], {})[0], { type: 'openNewTab', target: 'https://example.com' });
  eq(validatePlan([{ action: 'newtab' }], {})[0], { type: 'openNewTab', target: null });
});
t('validate: role prefix is stripped from targets', () => {
  eq(validatePlan([{ action: 'click', target: 'button: "Sign in"' }], {})[0].text, 'Sign in');
  eq(validatePlan([{ action: 'type', target: 'input: "Search"', text: 'hi' }], {})[0].target, 'Search');
});
t('validate: ordinal and string indexes', () => {
  eq(validatePlan([{ action: 'openResult', index: 'first' }], {})[0].index, 1);
  eq(validatePlan([{ action: 'openResult', index: '#3' }], {})[0].index, 3);
  eq(validatePlan([{ action: 'openResult', index: '2nd' }], {})[0].index, 2);
});
t('validate: direction and key synonyms', () => {
  eq(validatePlan([{ action: 'scroll', direction: 'page down' }], {})[0].direction, 'down');
  eq(validatePlan([{ action: 'scroll', direction: 'bottom of the page' }], {})[0].direction, 'bottom');
  eq(validatePlan([{ action: 'press', key: 'Arrow Down' }], {})[0].key, 'down');
  eq(validatePlan([{ action: 'press', key: 'Return' }], {})[0].key, 'enter');
});
t('validate: generic site words are not a site', () => eq(validatePlan([{ action: 'search', query: 'cats', site: 'the web' }], {})[0].site, null));
t('validate: still blocks code fields, private URLs and bad schemes', () => {
  for (const bad of [
    { action: 'navigate', url: 'http://localhost:3000' },
    { action: 'navigate', url: 'javascript:alert(1)' },
    { action: 'click', target: 'x', script: 'alert(1)' },
    { action: 'navigate', url: 'http://192.168.1.1' },
  ]) {
    let threw = false;
    try { validatePlan([bad], {}); } catch { threw = true; }
    if (!threw) throw new Error(`accepted ${JSON.stringify(bad)}`);
  }
});

// ---- user memory & instant replies --------------------------------------------
t('memory: remembers the name and answers instantly', () => {
  userMemory.clear();
  if (!/haven't told me/i.test(userMemory.instantReply("what's my name i told you before"))) throw new Error('should admit it does not know yet');
  if (!/Nice to meet you, Sameer/.test(userMemory.instantReply('my name is sameer'))) throw new Error('did not store');
  eq(userMemory.instantReply("what's my name i told you before"), 'Your name is Sameer.');
  eq(userMemory.instantReply('do you remember my name'), 'Your name is Sameer.');
});
t('memory: greeting uses the name, no model needed', () => eq(userMemory.instantReply('hello'), 'Hi Sameer! What would you like me to do?'));
t('memory: name is injected into both prompts', () => {
  if (!/Sameer/.test(promptManager.chatSystemPrompt({}))) throw new Error('chat prompt missing profile');
  if (!/Sameer/.test(promptManager.neoSystemPrompt({}))) throw new Error('task prompt missing profile');
});
t('memory: "call me later" is not a name', () => {
  userMemory.clear();
  eq(userMemory.instantReply('call me later'), null);
  eq(userMemory.load().name, '');
});
t('memory: name from earlier in this chat is used', () => {
  userMemory.clear();
  eq(userMemory.instantReply('who am i', { history: [{ role: 'user', text: 'btw my name is Ravi' }] }), 'Your name is Ravi.');
});
t('memory: forget wipes it', () => {
  userMemory.instantReply('my name is Sam');
  userMemory.instantReply('forget my name');
  eq(userMemory.load().name, '');
});
t('memory: real requests are never swallowed as instant replies', () => {
  for (const message of ['open youtube', 'what is the weather', 'summarize this page', 'scroll down']) {
    eq(userMemory.instantReply(message), null);
  }
});

try { fs.rmSync(process.env.NEO_USER_MEMORY_FILE, { force: true }); } catch { /* ignore */ }
if (failed) {
  console.log(`\n${failed} test(s) failed`);
  process.exit(1);
}
console.log('\nAll intent/memory checks passed');
