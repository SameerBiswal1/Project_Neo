// Stage 1 unit checks: allowlist extensions, registry, prompt building.
const { validatePlan, describeAIAction } = require('./aiPlan');
const { toProviderTools, isSensitiveAction } = require('./toolRegistry');
const pm = require('./promptManager');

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

t('openNewTab valid', () => {
  const a = validatePlan([{ action: 'openNewTab' }], {})[0];
  if (a.type !== 'openNewTab' || a.target !== null) throw new Error(JSON.stringify(a));
});
t('openNewTab with url', () => {
  const a = validatePlan([{ action: 'openNewTab', url: 'https://example.com' }], {})[0];
  if (a.target !== 'https://example.com') throw new Error('bad');
});
t('switchTab valid', () => {
  const a = validatePlan([{ action: 'switchTab', index: 2 }], {})[0];
  if (a.index !== 2) throw new Error('bad');
});
t('switchTab out of range rejected', () => {
  try {
    validatePlan([{ action: 'switchTab', index: 99 }], {});
  } catch (e) {
    return; // expected
  }
  throw new Error('should have thrown');
});
t('closeTab no index', () => {
  const a = validatePlan([{ action: 'closeTab' }], {})[0];
  if (a.index !== null) throw new Error('bad');
});
t('waitForPage defaults to 2s', () => {
  const a = validatePlan([{ action: 'waitForPage' }], {})[0];
  if (a.ms !== 2000) throw new Error('ms=' + a.ms);
});
t('pressKey alias -> press', () => {
  const a = validatePlan([{ action: 'pressKey', key: 'enter' }], {})[0];
  if (a.type !== 'press' || a.key !== 'enter') throw new Error(JSON.stringify(a));
});
t('goForward alias -> forward', () => {
  const a = validatePlan([{ action: 'goForward' }], {})[0];
  if (a.type !== 'forward') throw new Error('bad');
});
t('fill alias -> type', () => {
  const a = validatePlan([{ action: 'fill', target: 'q', text: 'hi' }], {})[0];
  if (a.type !== 'type') throw new Error('bad');
});
t('getPageText/getLinks/takeScreenshot aliases', () => {
  const a = validatePlan([{ action: 'getPageText' }, { action: 'getLinks' }, { action: 'takeScreenshot' }], {});
  if (a.map((x) => x.type).join(',') !== 'read,links,screenshot') throw new Error('bad');
});
t('localhost blocked for AI plans', () => {
  try {
    validatePlan([{ action: 'navigate', url: 'http://localhost:3001' }], {});
  } catch (e) {
    return; // expected
  }
  throw new Error('not blocked');
});
t('private IP blocked for AI plans', () => {
  try {
    validatePlan([{ action: 'navigate', url: 'http://192.168.1.5/x' }], {});
  } catch (e) {
    return; // expected
  }
  throw new Error('not blocked');
});
t('localhost allowed with allowPrivateUrls', () => {
  validatePlan([{ action: 'navigate', url: 'http://localhost:5173' }], { allowPrivateUrls: true });
});
t('public URL still allowed', () => {
  validatePlan([{ action: 'navigate', url: 'https://example.com' }], {});
});
t('bare domain gets https://', () => {
  const a = validatePlan([{ action: 'navigate', url: 'example.com' }], {})[0];
  if (a.target !== 'https://example.com') throw new Error(a.target);
});
t('trailing dot stripped', () => {
  const a = validatePlan([{ action: 'navigate', url: 'google.com.' }], {})[0];
  if (a.target !== 'https://google.com') throw new Error(a.target);
});
t('site alias resolved', () => {
  const a = validatePlan([{ action: 'navigate', url: 'youtube' }], {})[0];
  if (a.target !== 'https://www.youtube.com') throw new Error(a.target);
});
t('bare word becomes .com (or site alias)', () => {
  const a = validatePlan([{ action: 'navigate', url: 'google' }], {})[0];
  if (a.target !== 'https://www.google.com') throw new Error(a.target);
  const b = validatePlan([{ action: 'navigate', url: 'dribbble' }], {})[0];
  if (b.target !== 'https://dribbble.com') throw new Error(b.target);
});
t('code field still rejected', () => {
  try {
    validatePlan([{ action: 'click', target: 'x', code: 'alert(1)' }], {});
  } catch (e) {
    return; // expected
  }
  throw new Error('not rejected');
});
t('javascript: URL still rejected', () => {
  try {
    validatePlan([{ action: 'navigate', url: 'javascript:alert(1)' }], {});
  } catch (e) {
    return; // expected
  }
  throw new Error('not rejected');
});
t('sensitive click detected', () => {
  if (!isSensitiveAction({ type: 'click', text: 'Buy now' })) throw new Error('miss');
});
t('normal click not sensitive', () => {
  if (isSensitiveAction({ type: 'click', text: 'Search' })) throw new Error('false positive');
});
t('payment URL sensitive', () => {
  if (!isSensitiveAction({ type: 'navigate', target: 'https://paypal.com/checkout' })) throw new Error('miss');
});
t('describe new actions', () => {
  const labels = [
    describeAIAction(validatePlan([{ action: 'switchTab', index: 2 }], {})[0]),
    describeAIAction(validatePlan([{ action: 'closeTab' }], {})[0]),
    describeAIAction(validatePlan([{ action: 'goForward' }], {})[0]),
    describeAIAction(validatePlan([{ action: 'getLinks' }], {})[0]),
  ];
  if (labels[0] !== 'Switch to tab #2') throw new Error(labels[0]);
  if (labels[1] !== 'Close task tab') throw new Error(labels[1]);
});
const tools = toProviderTools();
t('19 provider tools (18 actions + done control tool)', () => {
  if (tools.length !== 19) throw new Error('count=' + tools.length);
  if (tools[18].function.name !== 'done') throw new Error('done tool missing');
});
t('tool schemas well-formed', () => {
  for (const tool of tools) {
    if (!tool.function.name || !tool.function.parameters || tool.function.parameters.type !== 'object') {
      throw new Error(JSON.stringify(tool));
    }
  }
});
const turns = [
  { page: { url: '', title: '', elements: [] } },
  {
    decision: { decision: 'act', action: { action: 'navigate', url: 'https://x.com' }, reason: 'open site' },
    step: 'Navigate to x.com',
    status: 'ok',
    page: { url: 'https://x.com', title: 'X', elements: ['link: "Home"'] },
  },
];
const msgs = pm.buildDecisionMessages({ command: 'test command', turns });
t('decision messages built', () => {
  // system + user start + assistant decision + user observation = 4
  if (msgs[0].role !== 'system' || msgs.length !== 4) throw new Error('len=' + msgs.length);
  if (!msgs[0].content.includes('You are NEO')) throw new Error('missing NEO identity');
  if (!msgs[0].content.includes('Observe')) throw new Error('missing loop rules');
});

console.log('--- tools:', tools.map((x) => x.function.name).join(', '));
process.exit(failed ? 1 : 0);
