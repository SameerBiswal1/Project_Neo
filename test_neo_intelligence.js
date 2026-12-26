// Focused tests for the ported "intelligence" layer:
//   - per-conversation context (JSON persistence, isolation, hygiene)
//   - grounded page Q&A (live-page only, extractive fallback)
//   - deterministic follow-ups / clarifications / task modifications
//   - strict verification metadata on action outcomes and goals
//   - engine integration without a real browser or real model
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.NEO_USER_MEMORY_FILE = path.join(os.tmpdir(), `neo-user-memory-intel-${process.pid}.json`);
process.env.NEO_CONVERSATION_CONTEXT_FILE = path.join(os.tmpdir(), `neo-conversation-context-intel-${process.pid}.json`);

// Patch the controller BEFORE anything destructures it (automation.js, chatEngine.js).
const controller = require('./controller');
const state = {
  url: 'about:blank',
  previousUrl: '',
  title: '',
  calls: [],
  results: [],
  pageText: '',
  headings: [],
  live: false,
  failOpenResult: false,
  readCalls: 0,
  extractCalls: 0,
};
const log = (name, ...args) => state.calls.push([name, ...args].join(' '));

function titleForUrl(url) {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, '')} page`;
  } catch {
    return '';
  }
}

Object.assign(controller, {
  getBrowser: async () => {},
  startTaskTab: async () => {},
  isTaskTabClosed: () => false,
  getPageInfo: async () => ({ url: state.url, title: state.title }),
  getPageSnapshot: async () => ({ url: state.url, title: state.title, elements: [{ role: 'button', name: 'More' }] }),
  getPageLinks: async () => [],
  listTabs: async () => [],
  getSession: () => (state.live ? { page: { isClosed: () => false } } : null),
  openWebsite: async (url) => {
    log('navigate', url);
    const nextUrl = /^https?:/i.test(String(url)) ? String(url) : `https://${url}`;
    if (state.url && state.url !== 'about:blank' && state.url !== nextUrl) state.previousUrl = state.url;
    state.url = nextUrl;
    state.title = titleForUrl(nextUrl);
    state.results = [];
  },
  searchWeb: async (query, site) => {
    log('search', query, site || '');
    const s = String(site || '').toLowerCase();
    const host = s === 'github' ? 'github.com'
      : s === 'youtube' ? 'www.youtube.com'
        : s === 'wikipedia' ? 'en.wikipedia.org'
          : 'www.google.com';
    const basePath = s === 'github' ? '/search'
      : s === 'youtube' ? '/results'
        : s === 'wikipedia' ? '/w/index.php'
          : '/search';
    const param = s === 'youtube' ? 'search_query' : s === 'wikipedia' ? 'search' : 'q';
    const nextUrl = `https://${host}${basePath}?${param}=${encodeURIComponent(query)}`;
    if (state.url && state.url !== 'about:blank' && state.url !== nextUrl) state.previousUrl = state.url;
    state.url = nextUrl;
    state.title = `${query} results`;
    state.results = Array.from({ length: 6 }, (_, i) => ({
      index: i + 1,
      title: `${query} result ${i + 1}`,
      url: `https://example.test/${s || 'web'}/${i + 1}`,
      snippet: `Snippet about ${query} number ${i + 1}`,
    }));
  },
  openSearchResult: async (index) => {
    log('openResult', index);
    if (state.failOpenResult) throw new Error(`Could not find result #${index}.`);
    const row = state.results[Number(index) - 1];
    if (!row) throw new Error(`Result #${index} not found.`);
    state.previousUrl = state.url;
    state.url = row.url;
    state.title = row.title;
  },
  clickElement: async (text) => { log('click', text); },
  enterText: async () => {},
  pressKey: async () => {},
  scrollPage: async (direction) => { log('scroll', direction); },
  goBackPage: async () => {
    log('back');
    if (state.previousUrl) {
      const prev = state.previousUrl;
      state.previousUrl = state.url;
      state.url = prev;
      state.title = titleForUrl(prev);
    }
  },
  goForwardPage: async () => { log('forward'); },
  takeScreenshot: async () => { log('screenshot'); return 'shot.png'; },
  readPageContent: async () => {
    state.readCalls += 1;
    return {
      url: state.url,
      title: state.title,
      text: state.pageText,
      headings: state.headings,
    };
  },
  extractSearchResults: async (limit = 10) => {
    state.extractCalls += 1;
    const max = Math.max(1, Math.min(Number(limit) || 10, 20));
    return state.results.slice(0, max).map((r, i) => ({
      index: i + 1,
      title: r.title,
      url: r.url,
      ...(r.snippet ? { snippet: r.snippet } : {}),
    }));
  },
  waitForVerification: async () => false,
  isVerificationPage: () => false,
});

const ai = require('./ai');
const conversationContext = require('./conversationContext');
const followUpResolver = require('./followUpResolver');
const verification = require('./verification');

const modelCalls = [];
const pageCalls = [];
let pageAnswerImpl = null;
ai.decideNextAction = async (messages) => {
  modelCalls.push(messages);
  return { kind: 'reply', message: 'Handled by the model.' };
};
ai.chatReply = async () => 'ok';
ai.answerFromPage = async (args) => {
  pageCalls.push(args);
  return pageAnswerImpl(args.question, args.page);
};

const { runChatMessage } = require('./chatEngine');

let failureCount = 0;
let convCounter = 0;
const newConv = () => `intel-${process.pid}-${++convCounter}`;
const expect = (cond, message) => { if (!cond) throw new Error(message); };

function resetState() {
  state.url = 'about:blank';
  state.previousUrl = '';
  state.title = '';
  state.calls.length = 0;
  state.results = [];
  state.pageText = '';
  state.headings = [];
  state.live = false;
  state.failOpenResult = false;
  state.readCalls = 0;
  state.extractCalls = 0;
  modelCalls.length = 0;
  pageCalls.length = 0;
  pageAnswerImpl = (question, page) => ({ answer: ai.extractivePageAnswer(question, page), source: 'fallback' });
}
resetState();

const t = async (name, fn) => {
  resetState();
  try {
    await fn();
    console.log('PASS', name);
  } catch (error) {
    failureCount += 1;
    console.log('FAIL', name, '-', error.message);
  }
};

const sampleResults = [
  { index: 1, title: 'React Docs', url: 'https://react.dev/learn', snippet: 'Learn React basics' },
  { index: 2, title: 'Vue Guide', url: 'https://vuejs.org/guide', snippet: 'Vue tutorial guide' },
  { index: 3, title: 'Angular Handbook', url: 'https://angular.dev/guide', snippet: 'Angular official docs' },
];

function sampleContext(id = 'unit-ctx') {
  const ctx = conversationContext.emptyContext(id);
  ctx.previousSearchResults = sampleResults;
  ctx.lastSearch = { query: 'frontend frameworks', site: 'google', url: 'https://www.google.com/search?q=frontend', count: 3, at: Date.now() };
  ctx.lastBrowserUrl = 'https://www.google.com/search?q=frontend';
  ctx.lastBrowserTitle = 'frontend - Google Search';
  ctx.currentTaskObjective = 'search for frontend frameworks on google';
  ctx.taskCompletionStatus = 'completed';
  ctx.importantEntities = { topic: 'frontend frameworks', activeSite: 'google' };
  return ctx;
}

(async () => {
  // ------------------------------------------------------------------ context
  await t('context: stores page, search, site and pending clarification (JSON)', async () => {
    const id = newConv();
    const ctx = conversationContext.loadContext(id, []);
    conversationContext.updateContextAfterAction(ctx, { action: { type: 'navigate', target: 'https://github.com' }, url: 'https://github.com', title: 'GitHub', site: 'github' });
    expect(ctx.lastBrowserUrl === 'https://github.com', 'url not stored');
    expect(ctx.lastBrowserTitle === 'GitHub', 'title not stored');
    expect(ctx.importantEntities.activeSite === 'github', 'navigation site not remembered');
    conversationContext.updateContextAfterAction(ctx, {
      action: { type: 'search', query: 'neo browser', site: 'github' },
      url: 'https://github.com/search?q=neo',
      title: 'Search results',
      searchResults: sampleResults,
      query: 'neo browser',
      site: 'github',
      topic: 'neo browser',
      objective: 'search github for neo browser',
      status: 'running',
    });
    expect(ctx.previousBrowserUrl === 'https://github.com', 'previous URL not kept');
    expect(ctx.lastSearch && ctx.lastSearch.query === 'neo browser' && ctx.lastSearch.site === 'github', 'last search missing');
    expect(ctx.previousSearchResults.length === 3, 'results not stored');
    expect(ctx.importantEntities.topic === 'neo browser', 'topic entity missing');
    conversationContext.setPendingClarification(ctx, { question: 'Which one?', kind: 'open_result', instructions: 'open it', ordinal: 2 });
    conversationContext.finishTurn(ctx, { message: 'search neo browser', answer: 'Search results are on github.' });
    conversationContext.saveContext(ctx);
    const reloaded = conversationContext.loadContext(id, []);
    expect(reloaded.previousSearchResults.length === 3, 'results not persisted');
    expect(reloaded.lastSearch.query === 'neo browser', 'search not persisted');
    expect(reloaded.pending && reloaded.pending.kind === 'open_result', 'pending not persisted');
    expect(reloaded.previousUserMessages.includes('search neo browser'), 'user history not persisted');
    expect(reloaded.contextSummary.includes('Browser page:'), 'missing summary page line');
    expect(reloaded.contextSummary.includes('Last search:'), 'missing summary search line');
    expect(reloaded.contextSummary.includes('Pending clarification question'), 'missing summary pending line');
    // Isolation: another chat id starts empty.
    const other = conversationContext.loadContext(newConv(), []);
    expect(other.previousSearchResults.length === 0 && !other.pending && !other.lastBrowserUrl, 'context leaked across chats');
    // Clearing pending.
    conversationContext.clearPendingClarification(reloaded);
    expect(reloaded.pending === null && reloaded.clarificationQuestion === '', 'pending not cleared');
  });

  // ----------------------------------------------------------------- resolver
  await t('resolver: open nth, count change, site switch, replay, compare, better/similar', async () => {
    const ctx = sampleContext();
    const open = followUpResolver.resolveFollowUp('open the second one', ctx);
    expect(open && open.type === 'open_result' && open.index === 2, 'open second failed');
    expect(open.url === 'https://vuejs.org/guide', 'second result URL not resolved');
    expect(open.resolvedReference && open.resolvedReference.includes('Vue Guide'), 'resolved reference missing');

    const best = followUpResolver.resolveFollowUp('open the best one', ctx);
    expect(best && best.type === 'open_result' && best.index === 1 && best.strategy === 'open_best_result', `open best wrong: ${JSON.stringify(best)}`);

    const count = followUpResolver.resolveFollowUp('make it five instead', ctx);
    expect(count && count.type === 'count' && count.count === 5 && count.query === 'frontend frameworks' && count.site === 'google', `count wrong: ${JSON.stringify(count)}`);

    const siteSwitch = followUpResolver.resolveFollowUp('search on github instead', ctx);
    expect(siteSwitch && siteSwitch.type === 'search' && siteSwitch.site === 'github' && siteSwitch.query === 'frontend frameworks', `site switch wrong: ${JSON.stringify(siteSwitch)}`);

    const replay = followUpResolver.resolveFollowUp('do the same on wikipedia', ctx);
    expect(replay && replay.type === 'search' && replay.site === 'wikipedia' && replay.query === 'frontend frameworks', `do same wrong: ${JSON.stringify(replay)}`);

    const compare = followUpResolver.resolveFollowUp('compare the first two', ctx);
    expect(compare && compare.type === 'compare' && compare.items.length === 2 && compare.items[1].title === 'Vue Guide', `compare wrong: ${JSON.stringify(compare)}`);

    const better = followUpResolver.resolveFollowUp('find something better', ctx);
    expect(better && better.type === 'search' && /^best frontend frameworks recommended/.test(better.query) && better.site === 'google', `better wrong: ${JSON.stringify(better)}`);

    const similar = followUpResolver.resolveFollowUp('find something similar', ctx);
    expect(similar && similar.type === 'search' && /alternatives$/.test(similar.query), `similar wrong: ${JSON.stringify(similar)}`);

    const next = followUpResolver.resolveFollowUp('open another one', ctx);
    expect(next && next.type === 'open_result' && next.index === 1, `next wrong: ${JSON.stringify(next)}`);
  });

  await t('resolver: fresh commands stay on the normal fast path / router / model', async () => {
    const ctx = sampleContext();
    expect(followUpResolver.resolveFollowUp('scroll down', ctx) === null, 'scroll down was hijacked');
    expect(followUpResolver.resolveFollowUp('open github', ctx) === null, 'open github was hijacked');
    expect(followUpResolver.resolveFollowUp('search for cats on google', ctx) === null, 'explicit site search was hijacked');
    expect(followUpResolver.resolveFollowUp('buy shoes on amazon', ctx) === null, 'sensitive request was hijacked');
    expect(followUpResolver.resolveFollowUp('go back', ctx)?.type === 'back', 'bare go back with context should resolve to back');
    // A search scoped to the remembered site is intentional.
    const scoped = followUpResolver.resolveFollowUp('search for cats', ctx);
    expect(scoped && scoped.type === 'search' && scoped.site === 'google' && scoped.query === 'cats', 'site-scoped search wrong');
  });

  await t('resolver: missing context asks honest clarification questions', async () => {
    const empty = conversationContext.emptyContext('empty');
    const open = followUpResolver.resolveFollowUp('open the second one', empty);
    expect(open && open.type === 'clarify' && open.pending.kind === 'open_result', `open clarify wrong: ${JSON.stringify(open)}`);
    expect(/Which search results/.test(open.question), open.question);
    const pronoun = followUpResolver.resolveFollowUp('open it', empty);
    expect(pronoun && pronoun.type === 'clarify' && pronoun.pending.kind === 'open_target', `pronoun clarify wrong: ${JSON.stringify(pronoun)}`);
    const compare = followUpResolver.resolveFollowUp('compare the results', empty);
    expect(compare && compare.type === 'clarify' && compare.pending.kind === 'compare' && compare.pending.requestedCount === 3, `compare clarify wrong: ${JSON.stringify(compare)}`);
    const better = followUpResolver.resolveFollowUp('find something better', empty);
    expect(better && better.type === 'clarify' && better.pending.kind === 'better', `better clarify wrong: ${JSON.stringify(better)}`);
  });

  await t('resolver: clarification replies resolve pending questions', async () => {
    const base = conversationContext.emptyContext('clar');
    const make = (pending, patch = {}) => ({
      ...base,
      ...patch,
      pending,
      clarificationQuestion: 'Pending?',
      clarificationAnswered: false,
    });
    const nav = followUpResolver.resolveClarificationReply('github', make({ kind: 'open_target', mode: '' }));
    expect(nav && nav.type === 'navigate' && nav.url === 'https://github.com', `open_target reply wrong: ${JSON.stringify(nav)}`);

    const withResults = make({ kind: 'open_result', mode: '' }, { previousSearchResults: sampleResults, lastSearch: { query: 'frontend', site: 'google' } });
    const numbered = followUpResolver.resolveClarificationReply('2', withResults);
    expect(numbered && numbered.type === 'open_result' && numbered.index === 2, `numbered reply wrong: ${JSON.stringify(numbered)}`);
    const titleReply = followUpResolver.resolveClarificationReply('vue', withResults);
    expect(titleReply && titleReply.type === 'open_result' && titleReply.index === 2 && titleReply.strategy === 'clarification_title_resolved', `title reply wrong: ${JSON.stringify(titleReply)}`);

    const siteQuestion = make({ kind: 'task_modification', mode: 'site', site: '', topic: 'cats' }, { importantEntities: { activeSite: 'google' } });
    const siteAnswer = followUpResolver.resolveClarificationReply('github', siteQuestion);
    expect(siteAnswer && siteAnswer.type === 'search' && siteAnswer.site === 'github' && siteAnswer.query === 'cats', `site answer wrong: ${JSON.stringify(siteAnswer)}`);
    const siteAndQuery = followUpResolver.resolveClarificationReply('search dogs on wikipedia', siteQuestion);
    expect(siteAndQuery && siteAndQuery.site === 'wikipedia' && siteAndQuery.query === 'dogs', `site+query wrong: ${JSON.stringify(siteAndQuery)}`);

    const topicQuestion = make({ kind: 'task_modification', mode: 'site', site: 'github', topic: '' }, { importantEntities: { activeSite: 'google' } });
    const topicAnswer = followUpResolver.resolveClarificationReply('cats', topicQuestion);
    expect(topicAnswer && topicAnswer.type === 'search' && topicAnswer.site === 'github' && topicAnswer.query === 'cats', `topic answer wrong: ${JSON.stringify(topicAnswer)}`);

    const countQuestion = make({ kind: 'task_modification', mode: '', requestedCount: 4, site: 'google' }, { importantEntities: { activeSite: 'google' } });
    const countAnswer = followUpResolver.resolveClarificationReply('cats', countQuestion);
    expect(countAnswer && countAnswer.type === 'count' && countAnswer.count === 4 && countAnswer.query === 'cats', `count answer wrong: ${JSON.stringify(countAnswer)}`);

    const compareQuestion = make({ kind: 'compare', requestedCount: 3, site: '' });
    const compareAnswer = followUpResolver.resolveClarificationReply('lofi', compareQuestion);
    expect(compareAnswer && compareAnswer.type === 'search' && compareAnswer.thenCompare === 3 && compareAnswer.query === 'lofi', `compare answer wrong: ${JSON.stringify(compareAnswer)}`);

    const doSameQuestion = make({ kind: 'do_same', topic: 'cats', mode: '' });
    const doSameAnswer = followUpResolver.resolveClarificationReply('wikipedia', doSameQuestion);
    expect(doSameAnswer && doSameAnswer.type === 'search' && doSameAnswer.site === 'wikipedia' && doSameAnswer.query === 'cats', `do_same answer wrong: ${JSON.stringify(doSameAnswer)}`);

    // Questions and cancellations are handled sensibly.
    expect(followUpResolver.resolveClarificationReply("what's the weather?", topicQuestion) === null, 'question mark reply should not become a search');
    const cancel = followUpResolver.resolveClarificationReply('never mind', topicQuestion);
    expect(cancel && cancel.type === 'reply' && cancel.strategy === 'cancel', 'cancel reply wrong');
    // A pending site question with no topic asks for the topic next.
    const noTopic = make({ kind: 'task_modification', mode: 'site', site: '', topic: '' });
    const askTopic = followUpResolver.resolveClarificationReply('github', noTopic);
    expect(askTopic && askTopic.type === 'clarify' && askTopic.pending.kind === 'search_topic' && askTopic.pending.site === 'github', `ask topic wrong: ${JSON.stringify(askTopic)}`);
  });

  // ------------------------------------------------------------- verification
  await t('verification: strict per-action outcome checks', async () => {
    const navOk = verification.verifyActionOutcome({
      action: { type: 'navigate', target: 'https://github.com' },
      before: { url: 'about:blank', title: '' },
      after: { url: 'https://github.com/', title: 'GitHub' },
    });
    expect(navOk.passed, 'valid navigation marked failed');
    const navWrongHost = verification.verifyActionOutcome({
      action: { type: 'navigate', target: 'https://github.com' },
      before: { url: 'https://google.com', title: 'Google' },
      after: { url: 'https://example.com/', title: 'Example' },
    });
    expect(!navWrongHost.passed && /github/i.test(navWrongHost.summary), 'wrong-host navigation passed');
    const navBlank = verification.verifyActionOutcome({
      action: { type: 'navigate', target: 'https://github.com' },
      before: { url: 'about:blank' },
      after: { url: 'about:blank' },
    });
    expect(!navBlank.passed, 'blank navigation passed');
    const captcha = verification.verifyActionOutcome({
      action: { type: 'navigate', target: 'https://github.com' },
      before: { url: 'about:blank' },
      after: { url: 'https://github.com/sorry/index?continue=1', title: 'Sorry' },
    });
    expect(!captcha.passed && /verification/i.test(captcha.summary), 'CAPTCHA page passed');

    const searchOk = verification.verifyActionOutcome({
      action: { type: 'search', query: 'neo', site: 'google' },
      before: { url: 'https://google.com', title: 'Google' },
      after: { url: 'https://www.google.com/search?q=neo', title: 'neo - Google Search' },
      extra: { searchResults: sampleResults },
    });
    expect(searchOk.passed, 'valid search marked failed');
    const searchUnrelated = verification.verifyActionOutcome({
      action: { type: 'search', query: 'neo', site: 'google' },
      before: { url: 'https://google.com', title: 'Google' },
      after: { url: 'https://example.com/about', title: 'About' },
      extra: { searchResults: [] },
    });
    expect(!searchUnrelated.passed && /not a search results page|did not reach/i.test(searchUnrelated.summary), `unrelated search passed: ${searchUnrelated.summary}`);
    const searchStructuredOnly = verification.verifyActionOutcome({
      action: { type: 'search', query: 'neo' },
      before: { url: 'about:blank' },
      after: { url: 'https://example.com/app', title: 'App' },
      extra: { searchResults: sampleResults },
    });
    expect(searchStructuredOnly.passed, 'structured result cards should verify a search');

    const openOk = verification.verifyActionOutcome({
      action: { type: 'openResult', index: 2 },
      before: { url: 'https://www.google.com/search?q=neo' },
      after: { url: 'https://example.test/2', title: 'Result 2' },
    });
    expect(openOk.passed, 'valid openResult marked failed');
    const openStuck = verification.verifyActionOutcome({
      action: { type: 'openResult', index: 2 },
      before: { url: 'https://www.google.com/search?q=neo' },
      after: { url: 'https://www.google.com/search?q=neo' },
    });
    expect(!openStuck.passed && openStuck.suggestedRetryStrategy, 'stuck openResult passed');

    const clickStuck = verification.verifyActionOutcome({
      action: { type: 'click', target: 'More' },
      before: { url: 'https://example.com/', title: 'Example' },
      after: { url: 'https://example.com/', title: 'Example' },
      extra: { beforeElements: ['More'], afterElements: ['More'] },
    });
    expect(!clickStuck.passed, 'no-op click passed');
    const clickChanged = verification.verifyActionOutcome({
      action: { type: 'click', target: 'More' },
      before: { url: 'https://example.com/', title: 'Example' },
      after: { url: 'https://example.com/', title: 'Example' },
      extra: { beforeElements: ['More'], afterElements: ['More', 'Next'] },
    });
    expect(clickChanged.passed, 'DOM-changing click failed');
    const clickConfirmed = verification.verifyActionOutcome({
      action: { type: 'click', target: 'Send' },
      before: { url: 'https://example.com/', title: 'Example' },
      after: { url: 'https://example.com/', title: 'Example' },
      extra: { confirmed: true },
    });
    expect(clickConfirmed.passed, 'confirmed click failed');

    const backOk = verification.verifyActionOutcome({
      action: { type: 'back' },
      before: { url: 'https://example.com/b' },
      after: { url: 'https://example.com/a' },
    });
    expect(backOk.passed, 'real back failed');
    const backStuck = verification.verifyActionOutcome({
      action: { type: 'back' },
      before: { url: 'https://example.com/b' },
      after: { url: 'https://example.com/b' },
    });
    expect(!backStuck.passed, 'stuck back passed');

    const readOk = verification.verifyActionOutcome({
      action: { type: 'read' },
      before: { url: 'https://example.com/a' },
      after: { url: 'https://example.com/a' },
      extra: { text: 'This page has plenty of readable content for the user to see right now.' },
    });
    expect(readOk.passed, 'read with text failed');
    const readShort = verification.verifyActionOutcome({
      action: { type: 'read' },
      before: { url: 'https://example.com/a' },
      after: { url: 'https://example.com/a' },
      extra: { text: 'tiny' },
    });
    expect(!readShort.passed, 'short read passed');

    const errored = verification.verifyActionOutcome({
      action: { type: 'click', target: 'More' },
      before: { url: 'https://example.com/' },
      after: { url: 'https://example.com/' },
      error: 'Could not find "More".',
    });
    expect(!errored.passed && errored.suggestedRetryStrategy && /Inspect the page/.test(errored.suggestedRetryStrategy), 'error outcome wrong');
  });

  await t('verification: goal checks, recovery, and conservative no-action handling', async () => {
    const records = [
      {
        action: { type: 'search', query: 'lofi', site: 'youtube' },
        passed: true,
        summary: 'Verified search results',
      },
      {
        action: { type: 'openResult', index: 1 },
        passed: false,
        summary: 'The result did not open a different page.',
        cause: 'Clicking the result did not change the page URL.',
        suggestedRetryStrategy: 'Navigate to the saved URL.',
      },
      {
        action: { type: 'navigate', target: 'https://example.test/1' },
        passed: true,
        summary: 'Verified navigation to Video 1',
      },
    ];
    const recovered = verification.verifyGoalAchievement({
      objective: 'search lofi then open the first result',
      plan: records.map((r) => r.action),
      executed: records.map((r) => r.action),
      page: { url: 'https://example.test/1', title: 'Video 1' },
      verifications: records,
      completed: true,
    });
    expect(recovered.passed, `recovered goal failed: ${JSON.stringify(recovered)}`);

    const unrecovered = verification.verifyGoalAchievement({
      objective: 'search lofi then open the first result',
      plan: records.slice(0, 2).map((r) => r.action),
      executed: records.slice(0, 2).map((r) => r.action),
      page: { url: 'https://www.youtube.com/results?search_query=lofi', title: 'YouTube' },
      verifications: records.slice(0, 2),
      completed: true,
    });
    expect(!unrecovered.passed, 'unrecovered openResult passed');
    expect(/result did not open|not open a different page/i.test(`${unrecovered.summary} ${unrecovered.cause}`), `unrecovered summary weak: ${JSON.stringify(unrecovered)}`);

    const stillOnResults = verification.verifyGoalAchievement({
      objective: 'search lofi then open the first result',
      plan: [{ type: 'search', query: 'lofi' }],
      executed: [{ type: 'search', query: 'lofi' }],
      page: { url: 'https://www.youtube.com/results?search_query=lofi', title: 'YouTube' },
      verifications: [records[0]],
      completed: true,
    });
    expect(!stillOnResults.passed, 'goal stayed on search results yet passed');

    const failedBackThenShot = verification.verifyGoalAchievement({
      objective: 'go back and take a screenshot',
      plan: [{ type: 'back' }, { type: 'screenshot' }],
      executed: [{ type: 'back' }, { type: 'screenshot' }],
      page: { url: 'https://example.com/b', title: 'B' },
      verifications: [
        { action: { type: 'back' }, passed: false, summary: 'Back navigation did not change the page.' },
        { action: { type: 'screenshot' }, passed: true, summary: 'Verified screenshot' },
      ],
      completed: true,
    });
    expect(!failedBackThenShot.passed, 'failed back followed by screenshot was treated as recovered');

    const failedClickThenRetry = verification.verifyGoalAchievement({
      objective: 'click More',
      plan: [{ type: 'click', target: 'More' }],
      executed: [{ type: 'click', target: 'More' }],
      page: { url: 'https://example.com/next', title: 'Next' },
      verifications: [
        { action: { type: 'click', target: 'More' }, passed: false, summary: 'Click produced no observable page change.' },
        { action: { type: 'click', target: 'More' }, passed: true, summary: 'Verified click -> Next' },
      ],
      completed: true,
    });
    expect(failedClickThenRetry.passed, 'recovered click retry failed');

    const incomplete = verification.verifyGoalAchievement({
      objective: 'open github',
      plan: [{ type: 'navigate', target: 'https://github.com' }],
      page: { url: 'https://github.com', title: 'GitHub' },
      verifications: [],
      completed: false,
    });
    expect(!incomplete.passed && /incomplete/i.test(incomplete.cause), 'incomplete task passed');

    const noActionActionable = verification.verifyGoalAchievement({
      objective: 'open github',
      plan: [],
      page: { url: '', title: '' },
      verifications: [],
      completed: true,
    });
    expect(!noActionActionable.passed, 'actionable goal with no actions passed');

    const noActionChat = verification.verifyGoalAchievement({
      objective: 'explain what a browser is',
      plan: [],
      page: { url: '', title: '' },
      verifications: [],
      completed: true,
    });
    expect(noActionChat.passed, 'conversational goal failed');
  });

  // ------------------------------------------------------- extractive answers
  await t('extractive page answers: identity, summary, suitability, cost, quality', async () => {
    const page = {
      url: 'https://example.test/course',
      title: 'Free Python Course',
      headings: ['Free Python Course', 'Getting Started'],
      text: 'This free Python course is suitable for beginners. It covers variables, loops and functions step by step. The full track is pricing at $20 per month after the trial, though the free tier covers the basics. Rated 4.8 stars with 2000 reviews. It is trusted by many learners.',
    };
    const identity = ai.extractivePageAnswer('what is this page?', page);
    expect(/You are on "Free Python Course" \(example\.test\)/.test(identity), identity);
    const summary = ai.extractivePageAnswer('what is this page about?', page);
    expect(/This page is "Free Python Course"/.test(summary), summary);
    expect(/Main headings: Free Python Course; Getting Started/.test(summary), summary);
    expect(/variables, loops and functions/.test(summary), summary);
    const beginner = ai.extractivePageAnswer('is this course suitable for beginners?', page);
    expect(/The page says: "This free Python course is suitable for beginners\."/.test(beginner), beginner);
    const free = ai.extractivePageAnswer('is it free?', page);
    expect(/mentions both/.test(free) && /free tier|\$20/.test(free), free);
    const quality = ai.extractivePageAnswer('is this course good?', page);
    expect(/The page mentions:/.test(quality) && /stars|reviews/.test(quality), quality);
    const plain = {
      url: 'https://example.test/plain',
      title: 'Plain Page',
      headings: ['Hello'],
      text: 'There is no information about pricing or level here at all, just a short note about the weather today.',
    };
    const beginnerMissing = ai.extractivePageAnswer('is this suitable for beginners?', plain);
    expect(/does not explicitly say/i.test(beginnerMissing), beginnerMissing);
    expect(ai.extractivePageAnswer('does this cost money?', plain).includes('does not mention'), 'missing cost claim wrong');
  });

  // ------------------------------------------------------------ engine: flow
  await t('engine: search context + "open the second one" + "open previous website" (no model)', async () => {
    const conv = newConv();
    const first = await runChatMessage('search for lofi on google', { conversationId: conv });
    expect(modelCalls.length === 0, `model called on fast search (${modelCalls.length})`);
    expect(state.calls.join('|') === 'search lofi google', state.calls.join('|'));
    expect(first.verification && first.verification.passed === true, `fast search verification failed: ${JSON.stringify(first.verification)}`);
    expect(first.verification.actions.length === 1 && first.verification.actions[0].action.type === 'search', 'search action record missing');
    expect(first.intent && first.intent.kind === 'fast_path', 'fast path intent missing');

    const stored = conversationContext.loadContext(conv, []);
    expect(stored.previousSearchResults.length === 6, `context did not store results (${stored.previousSearchResults.length})`);
    expect(stored.lastSearch && stored.lastSearch.query === 'lofi' && stored.lastSearch.site === 'google', 'context did not store search');
    const searchUrl = stored.lastBrowserUrl;

    const timeline = [];
    const second = await runChatMessage('open the second one', { conversationId: conv, onEvent: (event) => timeline.push(event) });
    expect(modelCalls.length === 0, `model called on follow-up (${modelCalls.length})`);
    expect(state.calls.slice(-1)[0] === 'openResult 2', `openResult not called: ${state.calls.join('|')}`);
    expect(/Opened "lofi result 2" \(#2\)\./.test(second.answer), second.answer);
    expect(second.followUp && second.followUp.type === 'open_result', 'follow-up metadata missing');
    expect(second.intent && second.intent.kind === 'follow_up', 'follow-up intent missing');
    expect(second.verification && second.verification.passed === true, `follow-up verification failed: ${JSON.stringify(second.verification)}`);
    expect(second.verification.goal && second.verification.goal.passed === true, 'goal verification missing');
    expect(timeline.some((e) => e.type === 'result' && e.verification && e.verification.passed === true), 'timeline result missing verification metadata');
    const afterOpen = conversationContext.loadContext(conv, []);
    expect(afterOpen.lastBrowserUrl === 'https://example.test/google/2', `context URL not updated: ${afterOpen.lastBrowserUrl}`);
    expect(afterOpen.previousBrowserUrl === searchUrl, `previous URL not tracked: ${afterOpen.previousBrowserUrl}`);
    expect(afterOpen.lastExecutedAction && String(afterOpen.lastExecutedAction.type).toLowerCase() === 'openresult' && afterOpen.lastExecutedAction.index === 2, 'last action not stored');

    const third = await runChatMessage('open previous website', { conversationId: conv });
    expect(modelCalls.length === 0, 'model called on open previous website');
    expect(state.calls.slice(-1)[0] === `navigate ${searchUrl}`, `previous website not reopened: ${state.calls.join('|')}`);
    expect(third.followUp && third.followUp.strategy === 'open_previous_website', 'previous website strategy missing');
    expect(/Opened google\.com\./.test(third.answer), third.answer);
    expect(third.verification && third.verification.passed === true, `previous website verification failed: ${JSON.stringify(third.verification)}`);
  });

  await t('engine: clarifications round-trip ("open it?" → "github") with zero model calls', async () => {
    const conv = newConv();
    const ask = await runChatMessage('open it', { conversationId: conv });
    expect(modelCalls.length === 0, 'model called for open-it clarification');
    expect(ask.answer.includes('What would you like me to open?'), ask.answer);
    expect(ask.clarification && ask.clarification.pending.kind === 'open_target', 'clarification metadata missing');
    expect(ask.acted === false && ask.completed === true, 'clarification flags wrong');
    expect(!('keepPending' in ask), 'internal keepPending leaked');
    expect(state.calls.length === 0, 'clarification should not touch the browser');
    expect(conversationContext.loadContext(conv, []).pending?.kind === 'open_target', 'pending clarification not persisted');

    const resolved = await runChatMessage('github', { conversationId: conv });
    expect(modelCalls.length === 0, 'model called for clarification answer');
    expect(state.calls.join('|') === 'navigate https://github.com', state.calls.join('|'));
    expect(/Opened github\.com\./.test(resolved.answer), resolved.answer);
    expect(resolved.acted === true && resolved.completed === true, 'resolved clarification flags wrong');
    expect(resolved.followUp && resolved.followUp.strategy === 'clarification_target_resolved', 'clarification follow-up metadata missing');
    expect(resolved.verification && resolved.verification.passed === true, `navigation verification failed: ${JSON.stringify(resolved.verification)}`);
    const after = conversationContext.loadContext(conv, []);
    expect(after.pending === null && after.clarificationQuestion === '', 'pending not cleared after resolution');
    expect(after.lastBrowserUrl === 'https://github.com', 'clarification navigation not stored');
  });

  await t('engine: "make it five instead" / "show me ten results" modify the count', async () => {
    const conv = newConv();
    await runChatMessage('search for lofi on google', { conversationId: conv });
    const callsAfterSearch = state.calls.length;
    expect(callsAfterSearch === 1, `unexpected calls: ${state.calls.join('|')}`);

    const five = await runChatMessage('make it five instead', { conversationId: conv });
    expect(modelCalls.length === 0, 'model called for count modification');
    expect(state.calls.length === callsAfterSearch, 'count modification should reuse saved results without searching again');
    expect(/Top 5 results for "lofi" on google:/.test(five.answer), five.answer);
    expect(/1\. lofi result 1/.test(five.answer) && /5\. lofi result 5/.test(five.answer), five.answer);
    expect(!/6\. lofi result 6/.test(five.answer), 'should only list 5 results');
    expect(five.followUp && five.followUp.type === 'count', 'count follow-up metadata missing');
    expect(five.acted === false && five.completed === true, 'reusing results should not count as a new browser action');
    expect(five.verification && five.verification.passed === true, 'count reply verification failed');
    const ctxFive = conversationContext.loadContext(conv, []);
    expect(ctxFive.importantEntities.requestedCount === 5, 'requestedCount not stored');

    const ten = await runChatMessage('show me ten results', { conversationId: conv });
    expect(modelCalls.length === 0, 'model called for larger count');
    expect(state.calls.slice(-1)[0] === 'search lofi google', `expected a fresh search: ${state.calls.join('|')}`);
    expect(/fewer than 10/.test(ten.answer), ten.answer);
    expect(ten.acted === true && ten.completed === true, 'fresh search flags wrong');
    expect(ten.verification && ten.verification.passed === true, `count search verification failed: ${JSON.stringify(ten.verification)}`);
  });

  await t('engine: "search on github instead" and "do the same on wikipedia" replay the topic', async () => {
    const conv = newConv();
    await runChatMessage('search for lofi on google', { conversationId: conv });
    const github = await runChatMessage('search on github instead', { conversationId: conv });
    expect(modelCalls.length === 0, 'model called for site switch');
    expect(state.calls.slice(-1)[0] === 'search lofi github', state.calls.join('|'));
    expect(github.answer === 'Search results for "lofi" are on github.', github.answer);
    expect(github.followUp && github.followUp.strategy === 'task_modification_site', 'site modification metadata missing');
    expect(github.verification && github.verification.passed === true, `site switch verification failed: ${JSON.stringify(github.verification)}`);
    const ctxGithub = conversationContext.loadContext(conv, []);
    expect(ctxGithub.lastSearch.site === 'github' && ctxGithub.importantEntities.activeSite === 'github', 'active site not switched');
    expect(ctxGithub.previousSearchResults.length === 6 && /github/.test(ctxGithub.previousSearchResults[0].url), 'github results not stored');

    const wiki = await runChatMessage('do the same on wikipedia', { conversationId: conv });
    expect(modelCalls.length === 0, 'model called for do-same');
    expect(state.calls.slice(-1)[0] === 'search lofi wikipedia', state.calls.join('|'));
    expect(wiki.answer === 'Search results for "lofi" are on wikipedia.', wiki.answer);
    expect(wiki.followUp && wiki.followUp.strategy === 'cross_site_replay', 'do-same metadata missing');
    expect(wiki.verification && wiki.verification.passed === true, `do-same verification failed: ${JSON.stringify(wiki.verification)}`);
  });

  await t('engine: compare, find better, and compare-clarification (thenCompare)', async () => {
    const conv = newConv();
    await runChatMessage('search for lofi on google', { conversationId: conv });
    const beforeCompare = state.calls.length;
    const compare = await runChatMessage('compare the first two', { conversationId: conv });
    expect(modelCalls.length === 0, 'model called for compare');
    expect(state.calls.length === beforeCompare, 'compare should not touch the browser');
    expect(/Based on the titles and snippets of 2 results for "lofi"/.test(compare.answer), compare.answer);
    expect(/1\. lofi result 1/.test(compare.answer) && /2\. lofi result 2/.test(compare.answer), compare.answer);
    expect(compare.compare && compare.compare.count === 2, 'compare metadata missing');
    expect(compare.verification && compare.verification.passed === true, 'compare verification failed');

    const better = await runChatMessage('find something better', { conversationId: conv });
    expect(modelCalls.length === 0, 'model called for find better');
    expect(state.calls.slice(-1)[0] === 'search best lofi recommended google', state.calls.join('|'));
    expect(better.answer.includes('best lofi recommended'), better.answer);
    expect(better.followUp && better.followUp.strategy === 'find_better_result', 'better metadata missing');

    // Fresh chat: compare question → topic answer triggers search + comparison.
    const conv2 = newConv();
    const ask = await runChatMessage('compare the results', { conversationId: conv2 });
    expect(modelCalls.length === 0, 'model called for compare clarification');
    expect(/Which results would you like me to compare/.test(ask.answer), ask.answer);
    expect(ask.clarification && ask.clarification.pending.kind === 'compare', 'compare clarification metadata missing');
    const callsBefore = state.calls.length;
    const compared = await runChatMessage('lofi', { conversationId: conv2 });
    expect(modelCalls.length === 0, 'model called for compare topic answer');
    expect(state.calls.length === callsBefore + 1 && state.calls.slice(-1)[0] === 'search lofi ', `expected one search: ${state.calls.join('|')}`);
    expect(/Searched for "lofi"\./.test(compared.answer), compared.answer);
    expect(/Based on the titles and snippets of 3 results for "lofi"/.test(compared.answer), compared.answer);
    expect(compared.verification && compared.verification.passed === true, `thenCompare verification failed: ${JSON.stringify(compared.verification)}`);
    expect(conversationContext.loadContext(conv2, []).pending === null, 'compare pending not cleared');
  });

  await t('engine: failed open result recovers via saved result URL (strict metadata)', async () => {
    const conv = newConv();
    await runChatMessage('search for lofi on google', { conversationId: conv });
    state.failOpenResult = true;
    const result = await runChatMessage('open the second one', { conversationId: conv });
    expect(modelCalls.length === 0, 'model called during deterministic recovery');
    const calls = state.calls.join('|');
    expect(/openResult 2/.test(calls), `openResult never attempted: ${calls}`);
    expect(state.calls.slice(-1)[0] === 'navigate https://example.test/google/2', `saved URL not used for recovery: ${calls}`);
    expect(result.recovered === true, 'recovered flag missing');
    expect(/\(saved link\)/.test(result.answer) && /#2/.test(result.answer), result.answer);
    expect(result.recoveryAttempts === 1, `recoveryAttempts wrong: ${result.recoveryAttempts}`);
    expect(result.acted === true && result.completed === true, 'recovery flags wrong');
    expect(result.verification && result.verification.passed === true, `recovered goal should verify: ${JSON.stringify(result.verification)}`);
    const after = conversationContext.loadContext(conv, []);
    expect(after.lastBrowserUrl === 'https://example.test/google/2', 'recovered URL not in context');
  });

  await t('engine: unrecoverable follow-up reports failure with failed verification metadata', async () => {
    const conv = newConv();
    // Seed a search context whose results URLs were never captured.
    const seeded = conversationContext.loadContext(conv, []);
    conversationContext.updateContextAfterAction(seeded, {
      action: { type: 'search', query: 'lofi', site: 'google' },
      url: 'https://www.google.com/search?q=lofi',
      title: 'lofi - Google Search',
      query: 'lofi',
      site: 'google',
      topic: 'lofi',
      objective: 'search for lofi on google',
      status: 'completed',
    });
    conversationContext.saveContext(seeded);
    const result = await runChatMessage('open the second one', { conversationId: conv });
    expect(modelCalls.length === 0, 'model called on failed follow-up');
    expect(/I couldn't open result #2/.test(result.answer), result.answer);
    expect(result.acted === true && result.completed === false, `failure flags wrong: acted=${result.acted} completed=${result.completed}`);
    expect(result.verification && result.verification.passed === false, `failure verification should fail: ${JSON.stringify(result.verification)}`);
    expect(result.verification.cause && result.verification.suggestedRetryStrategy, 'failure metadata missing cause/retry');
    expect(result.followUp && result.followUp.failed === true, 'failed follow-up metadata missing');
    expect(result.recoveryAttempts === 0, 'no saved URL means no recovery attempt');
  });

  await t('engine: conversations keep isolated context and pending state', async () => {
    const convA = newConv();
    const convB = newConv();
    await runChatMessage('search for lofi on google', { conversationId: convA });
    const callsBefore = state.calls.length;
    const b = await runChatMessage('open the second one', { conversationId: convB });
    expect(modelCalls.length === 0, 'model called in isolated follow-up');
    expect(state.calls.length === callsBefore, 'conversation B must not use conversation A results');
    expect(/Which search results are you referring to/.test(b.answer), b.answer);
    expect(b.clarification && b.clarification.pending.kind === 'open_result', 'missing clarification in B');
    const ctxA = conversationContext.loadContext(convA, []);
    const ctxB = conversationContext.loadContext(convB, []);
    expect(ctxA.previousSearchResults.length === 6 && ctxA.pending === null, 'conversation A polluted');
    expect(ctxB.previousSearchResults.length === 0 && ctxB.pending?.kind === 'open_result', 'conversation B state wrong');
    expect(ctxA.lastBrowserUrl !== ctxB.lastBrowserUrl, 'URLs should be isolated');
  });

  // -------------------------------------------------------- engine: page Q&A
  await t('engine: live page questions are grounded in real page text (model + fallback)', async () => {
    state.live = true;
    state.url = 'https://example.test/course';
    state.title = 'Free Python Course';
    state.headings = ['Free Python Course', 'Getting Started'];
    state.pageText = 'This free Python course is suitable for beginners. It covers variables, loops and functions step by step.';
    const conv = newConv();

    // Model-grounded path (stubbed provider response) still sees the real page JSON.
    pageAnswerImpl = () => ({ answer: 'It is a free Python course aimed at beginners.', source: 'model' });
    const identity = await runChatMessage('what is this page about?', { conversationId: conv });
    expect(modelCalls.length === 0, 'page Q&A should not use the browser action model loop');
    expect(pageCalls.length === 1, 'answerFromPage not called once');
    expect(pageCalls[0].question === 'what is this page about?', 'question not passed');
    expect(pageCalls[0].page.text.includes('suitable for beginners'), 'real page text not passed');
    expect(pageCalls[0].page.url === 'https://example.test/course', 'page URL not passed');
    expect(pageCalls[0].page.headings.length === 2, 'headings not passed');
    expect(identity.answer === 'It is a free Python course aimed at beginners.', identity.answer);
    expect(identity.intent && identity.intent.kind === 'page_question' && identity.intent.source === 'model', 'page intent wrong');
    expect(identity.pageAnswer && identity.pageAnswer.grounded === true && identity.pageAnswer.questionKind === 'summary', `pageAnswer metadata wrong: ${JSON.stringify(identity.pageAnswer)}`);
    expect(identity.acted === false && identity.completed === true, 'page answer flags wrong');
    expect(state.calls.length === 0, 'page Q&A should not perform browser actions');
    expect(identity.verification && identity.verification.passed === true, 'page Q&A verification metadata missing');
    const ctx = conversationContext.loadContext(conv, []);
    expect(ctx.previousUserMessages.includes('what is this page about?'), 'page Q&A turn not stored');
    expect(ctx.previousBrowserUrl === '' || ctx.lastBrowserUrl === 'https://example.test/course', 'page URL context wrong');

    // Extractive fallback for suitability.
    resetState();
    state.live = true;
    state.url = 'https://example.test/course';
    state.title = 'Free Python Course';
    state.headings = ['Free Python Course'];
    state.pageText = 'This free Python course is suitable for beginners. It covers variables, loops and functions step by step.';
    const beginner = await runChatMessage('is this course suitable for beginners?', { conversationId: newConv() });
    expect(modelCalls.length === 0, 'fallback Q&A should not use the action model');
    expect(beginner.answer.includes('The page says: "This free Python course is suitable for beginners."'), beginner.answer);
    expect(beginner.pageAnswer && beginner.pageAnswer.source === 'fallback' && beginner.pageAnswer.grounded === true, `fallback metadata wrong: ${JSON.stringify(beginner.pageAnswer)}`);
    expect(beginner.pageAnswer.questionKind === 'suitability', beginner.pageAnswer.questionKind);
    expect(state.calls.length === 0, 'fallback Q&A touched the browser');
  });

  await t('engine: page question with no page asks which page, then "github" opens it', async () => {
    const conv = newConv();
    const ask = await runChatMessage('what is this page?', { conversationId: conv });
    expect(modelCalls.length === 0, 'no-page question called model');
    expect(/Which page do you mean\?/.test(ask.answer), ask.answer);
    expect(ask.pageAnswer && ask.pageAnswer.grounded === false, 'no-page metadata wrong');
    expect(ask.clarification && ask.clarification.pending.kind === 'open_target', 'no-page clarification missing');
    expect(state.calls.length === 0, 'no-page question must not spawn Chrome');
    expect(conversationContext.loadContext(conv, []).pending?.kind === 'open_target', 'no-page pending not stored');

    const opened = await runChatMessage('github', { conversationId: conv });
    expect(modelCalls.length === 0, 'clarification answer called model');
    expect(state.calls.join('|') === 'navigate https://github.com', state.calls.join('|'));
    expect(/Opened github\.com\./.test(opened.answer), opened.answer);
  });

  await t('engine: page question never reads text without a live session (no Chrome spawn)', async () => {
    state.live = false;
    state.url = 'https://example.test/lesson';
    state.title = 'Lesson Page';
    state.pageText = 'TOP SECRET PAGE TEXT that must not be read without a live session.';
    const conv = newConv();
    const result = await runChatMessage('what is this page about?', { conversationId: conv });
    expect(modelCalls.length === 0, 'model loop called');
    expect(state.readCalls === 0, `readPageContent was called ${state.readCalls}x without a live session`);
    expect(state.calls.length === 0, 'browser action occurred');
    expect(!/TOP SECRET/.test(result.answer), 'answer leaked unread page text');
    expect(result.answer.includes('Lesson Page'), result.answer);
    expect(result.pageAnswer && result.pageAnswer.textLength === 0, `textLength should be 0: ${JSON.stringify(result.pageAnswer)}`);
  });

  // ------------------------------------------------------------------- done
  try { fs.rmSync(process.env.NEO_USER_MEMORY_FILE, { force: true }); } catch { /* ignore */ }
  try { fs.rmSync(process.env.NEO_CONVERSATION_CONTEXT_FILE, { force: true }); } catch { /* ignore */ }
  if (failureCount) {
    console.log(`\n${failureCount} intelligence test(s) failed`);
    process.exit(1);
  }
  console.log('\nAll intelligence checks passed');
  process.exit(0);
})();
