// Engine-level check of the deterministic fast path with a FAKE browser and a
// FAKE model: no Chrome, no network. Verifies that
//   - clear commands run with ZERO model calls and the right executor calls,
//   - an unverifiable "open result" is caught instead of reported as success,
//   - a failing deterministic step hands over to the model with context,
//   - greetings / memory questions are answered instantly.
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.NEO_USER_MEMORY_FILE = path.join(os.tmpdir(), `neo-user-memory-flow-${process.pid}.json`);
process.env.NEO_CONVERSATION_CONTEXT_FILE = path.join(os.tmpdir(), `neo-conversation-context-flow-${process.pid}.json`);

// Patch the controller BEFORE anything destructures it.
const controller = require('./controller');
const state = { url: 'about:blank', title: '', calls: [], failClick: false, stuckResult: false };
const log = (name, ...args) => state.calls.push([name, ...args].join(' '));
Object.assign(controller, {
  getBrowser: async () => {},
  startTaskTab: async () => {},
  isTaskTabClosed: () => false,
  getPageInfo: async () => ({ url: state.url, title: state.title }),
  getPageSnapshot: async () => ({ url: state.url, title: state.title, elements: [{ role: 'button', name: 'More' }] }),
  getPageLinks: async () => [],
  listTabs: async () => [],
  openWebsite: async (url) => {
    log('navigate', url);
    state.url = /^https?:/.test(url) ? url : `https://${url}`;
    state.title = state.url.includes('results') ? 'results - YouTube' : 'Home';
  },
  searchWeb: async (query, site) => { log('search', query, site || ''); state.url = `https://example.test/results?q=${query}`; state.title = 'Results'; },
  openSearchResult: async (index) => {
    log('openResult', index);
    if (state.stuckResult) return;
    state.url = 'https://www.youtube.com/watch?v=abc';
    state.title = 'Lofi Beats - YouTube';
  },
  clickElement: async (text) => {
    log('click', text);
    if (state.failClick) throw new Error(`Could not find "${text}".`);
  },
  scrollPage: async (direction) => { log('scroll', direction); },
  goBackPage: async () => { log('back'); },
  takeScreenshot: async () => { log('screenshot'); return 'shot.png'; },
});

const ai = require('./ai');
const modelCalls = [];
ai.decideNextAction = async (messages) => {
  modelCalls.push(messages);
  return { kind: 'reply', message: 'Handled by the model.' };
};
ai.chatReply = async () => 'ok';
const { runChatMessage } = require('./chatEngine');

let failed = 0;
const t = async (name, fn) => {
  state.calls = [];
  state.failClick = false;
  state.stuckResult = false;
  modelCalls.length = 0;
  try {
    await fn();
    console.log('PASS', name);
  } catch (e) {
    failed += 1;
    console.log('FAIL', name, '-', e.message);
  }
};
const expect = (cond, message) => { if (!cond) throw new Error(message); };

(async () => {
  await t('scroll runs with no model call', async () => {
    const result = await runChatMessage('scroll down');
    expect(modelCalls.length === 0, `model was called ${modelCalls.length}x`);
    expect(state.calls.join('|') === 'scroll down', state.calls.join('|'));
    expect(result.completed && result.acted, 'not completed');
  });

  await t('open + search + scroll chain, no model call', async () => {
    const result = await runChatMessage('open github and search for neo browser then scroll down');
    expect(modelCalls.length === 0, 'model was called');
    expect(state.calls.join('|') === 'search neo browser github|scroll down', state.calls.join('|'));
    expect(/Done:/.test(result.answer), result.answer);
  });

  await t('youtube play goes straight to results and verifies the video', async () => {
    const result = await runChatMessage('open youtube and search lofi then open the first result');
    expect(modelCalls.length === 0, 'model was called');
    expect(/results\?search_query=lofi/.test(state.calls[0]), state.calls[0]);
    expect(/Now playing: Lofi Beats/.test(result.answer), result.answer);
  });

  await t('screenshot is returned to the caller', async () => {
    const result = await runChatMessage('go back and take a screenshot');
    expect(result.screenshotFile === 'shot.png', String(result.screenshotFile));
  });

  await t('an unopened result is not reported as success -> model takes over', async () => {
    state.url = 'https://example.test/results?q=x';
    state.stuckResult = true;
    const result = await runChatMessage('search despacito then open the first result');
    expect(modelCalls.length >= 1, 'model was never consulted');
    const last = modelCalls[0][modelCalls[0].length - 1].content;
    expect(/did not open/.test(last) && /Do NOT repeat/.test(last), 'resume note missing');
    expect(result.answer === 'Handled by the model.', result.answer);
  });

  await t('failed click falls back to the model with context', async () => {
    state.failClick = true;
    const result = await runChatMessage('click on "More"');
    expect(modelCalls.length >= 1, 'model was never consulted');
    const last = modelCalls[0][modelCalls[0].length - 1].content;
    expect(/Could not find "More"/.test(last), 'failure reason missing from model context');
    expect(result.answer === 'Handled by the model.', result.answer);
  });

  await t('sensitive requests are never fast-pathed', async () => {
    await runChatMessage('buy shoes on amazon');
    expect(modelCalls.length >= 1, 'should have gone to the model');
    expect(!state.calls.some((c) => c.startsWith('search')), 'should not have searched deterministically');
  });

  await t('greeting and memory answered instantly', async () => {
    const hello = await runChatMessage('hello');
    expect(modelCalls.length === 0 && /Hi/.test(hello.answer), hello.answer);
    await runChatMessage('my name is Sameer');
    const asked = await runChatMessage("what's my name i told you before");
    expect(modelCalls.length === 0 && asked.answer === 'Your name is Sameer.', asked.answer);
    expect(!asked.acted && asked.completed, 'chat-only reply flags wrong');
  });

  try { fs.rmSync(process.env.NEO_USER_MEMORY_FILE, { force: true }); } catch { /* ignore */ }
  try { fs.rmSync(process.env.NEO_CONVERSATION_CONTEXT_FILE, { force: true }); } catch { /* ignore */ }
  if (failed) {
    console.log(`\n${failed} flow test(s) failed`);
    process.exit(1);
  }
  console.log('\nAll router flow checks passed');
  process.exit(0);
})();
