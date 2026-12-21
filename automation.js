// Phase 2 — Plain-English command runner on top of the browser controller.
// Understands commands like:
//   'Open Google, search for "MERN stack", open the first result'
//   'Type "Playwright" into the search box and press Enter'
//   'Read the page, take a screenshot, go back'
// and runs them with the reusable controller functions in controller.js.
// Chrome stays open between commands; it only closes when a command asks for it
// (or when the server shuts down). Screenshots are only taken when requested.
const {
  resolveUrl,
  SITES,
  getBrowser,
  openApp,
  closeBrowser,
  startTaskTab,
  isTaskTabClosed,
  closeTaskTab,
  getPageInfo,
  openWebsite,
  clickElement,
  enterText,
  pressKey,
  scrollPage,
  searchWeb,
  openSearchResult,
  takeScreenshot,
  readPageContent,
  goBackPage,
  goForwardPage,
  openNewTab,
  switchTaskTab,
  closeTabByIndex,
  waitFor,
  getPageLinks,
  getPageSnapshot,
  waitForVerification,
  SCREENSHOTS_DIR,
  IN_USE,
} = require('./controller');
const ai = require('./ai');
const { validatePlan, describeAIAction } = require('./aiPlan');

const ORDINALS = {
  first: 1, '1st': 1, top: 1,
  second: 2, '2nd': 2,
  third: 3, '3rd': 3,
  fourth: 4, '4th': 4,
  fifth: 5, '5th': 5,
  sixth: 6, '6th': 6,
  seventh: 7, '7th': 7,
  eighth: 8, '8th': 8,
  ninth: 9, '9th': 9,
  tenth: 10, '10th': 10,
};

const RESULT_WORDS = '(?:search\\s+)?(?:results?|links?|videos?|articles?|stor(?:y|ies)|items?|one|hits?|posts?|repos?(?:itories)?|options?|answers?)';
const ACTION_WORDS =
  'open|go|goto|visit|navigate|browse|search|look|find|google|click|press|hit|tap|take|capture|snap|screenshot|close|quit|exit|shut|wait|scroll|select|choose|type|enter|fill|write|input|read|extract|back|return|summari[sz]e';

const KEY_LABELS = {
  enter: 'Enter',
  return: 'Enter',
  escape: 'Escape',
  esc: 'Escape',
  tab: 'Tab',
  space: 'Space',
  backspace: 'Backspace',
  delete: 'Delete',
  up: 'Up arrow',
  down: 'Down arrow',
  left: 'Left arrow',
  right: 'Right arrow',
  pageup: 'Page up',
  pagedown: 'Page down',
};

function cleanText(text) {
  return text
    .trim()
    .replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, '')
    .replace(/[.?!]+$/, '')
    .trim();
}

// Keeps trailing punctuation (e.g. "Hello!") while removing wrapping quotes.
function stripQuotesRaw(value) {
  const text = String(value || '').trim();
  for (const [open, close] of [['"', '"'], ["'", "'"], ['\u201c', '\u201d']]) {
    if (text.length >= 2 && text.startsWith(open) && text.endsWith(close)) {
      return text.slice(1, -1).trim();
    }
  }
  return text;
}

// Splits a command into clauses without splitting inside quoted text.
function splitClauses(command) {
  const quoted = [];
  const mask = (match) => {
    quoted.push(match);
    return `\u0000${quoted.length - 1}\u0000`;
  };
  const masked = command
    .replace(/"(?:\\.|[^"\\])*"/g, mask)
    .replace(/\u201c[^\u201d]*\u201d/g, mask)
    .replace(/(^|[\s,;])'([^']*)'(?=[\s,;.]|$)/g, (match, lead) => lead + mask(match.slice(lead.length)));

  const pattern = new RegExp(
    `\\n|;|,|\\.\\s+(?=[a-z])|\\s+(?:and\\s+)?then\\s+|\\s+and\\s+(?=(?:${ACTION_WORDS})\\b)`,
    'i'
  );
  return masked
    .split(pattern)
    .map((part) => part.replace(/\u0000(\d+)\u0000/g, (_, index) => quoted[Number(index)]).trim())
    .filter(Boolean);
}

// Turns a plain-English command into a list of browser actions.
function parseCommand(command) {
  const actions = [];
  let ignoredOnly = true;

  for (const clause of splitClauses(command)) {
    const lower = clause.toLowerCase();

    // Opening Chrome is implied - a visible Chrome window is always used.
    if (/^(?:open(?:\s+up)?|launch|start|use)\s+(?:the\s+|a\s+)?(?:google\s+)?(?:chrome|browser)(?:\s+window)?$/i.test(clause)) {
      continue;
    }
    ignoredOnly = false;

    // Close the task tab (or the browser, in a standalone CLI run).
    if (/^(?:close|quit|exit|shut(?:\s+down)?)\b/i.test(lower) && !/\b(?:result|link|button|popup|ad|video|article|menu|image|photo)\b/i.test(lower)) {
      actions.push({ type: 'close' });
      continue;
    }

    // Screenshot.
    if (/\b(?:screenshot|screen\s?shot|capture|snap)\b/i.test(lower)) {
      actions.push({ type: 'screenshot' });
      continue;
    }

    // Wait N seconds.
    const waitMatch = lower.match(/^wait\s+(?:for\s+)?(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)?\b/);
    if (waitMatch) {
      const value = Number(waitMatch[1]);
      const unit = waitMatch[2] || 's';
      actions.push({ type: 'wait', ms: unit.startsWith('m') ? value : value * 1000 });
      continue;
    }

    // Scroll.
    if (/^(?:scroll|scroll\s+down)$/i.test(lower)) {
      actions.push({ type: 'scroll', direction: 'down' });
      continue;
    }
    const scrollMatch = lower.match(/\bscroll\s+(down|up|to\s+(?:the\s+)?bottom|to\s+(?:the\s+)?top)\b/);
    if (scrollMatch) {
      actions.push({ type: 'scroll', direction: scrollMatch[1].replace(/\s+/g, ' ') });
      continue;
    }

    // Navigate back to the previous page.
    if (
      /^(?:(?:go|navigate|move|come)\s+)?back(?:\s+to\s+(?:the\s+)?(?:previous|last|prior)\s+(?:page|tab))?$/i.test(lower) ||
      /^(?:go|navigate|move|return)\s+to\s+(?:the\s+)?(?:previous|last|prior)\s+(?:page|tab|url)$/i.test(lower) ||
      /^(?:previous|last)\s+(?:page|tab)$/i.test(lower)
    ) {
      actions.push({ type: 'back' });
      continue;
    }
    const backToMatch = clause.match(/^(?:go|navigate|return|come)\s+back\s+to\s+(.+)$/i);
    if (backToMatch) {
      actions.push({ type: 'goto', target: cleanText(backToMatch[1]) });
      continue;
    }

    // Read page: extract the relevant content.
    if (
      (/^(?:read|extract|get|grab|show|fetch|summari[sz]e)\b/i.test(lower) &&
        /\b(?:page|pages|content|text|article|info(?:rmation)?|details|website|site)\b/i.test(lower)) ||
      /^read(?:\s+(?:this|the|current))?$/i.test(lower)
    ) {
      actions.push({ type: 'read' });
      continue;
    }

    // Press a keyboard key ("press Enter").
    const pressMatch = clause.match(
      /^(?:press|hit)\s+(?:the\s+)?(enter|return|escape|esc|tab|space|backspace|delete|up|down|left|right|page\s?up|page\s?down)(?:\s+key)?$/i
    );
    if (pressMatch) {
      actions.push({ type: 'press', key: pressMatch[1].replace(/\s+/g, '').toLowerCase() });
      continue;
    }

    // Type / enter / fill text into a field.
    const typeVerb = clause.match(/^(?:type|enter|fill|input|write|put)\s+(.+)$/i);
    if (typeVerb) {
      const rest = typeVerb[1].trim();
      let text = '';
      let target = '';

      // Quoted text first: type "hello world" into the search box.
      const quotedFirst = rest.match(
        /^("(?:\\.|[^"\\])*"|\u201c[^\u201d]*\u201d|'(?:\\.|[^'\\])*')\s+(?:into|inside|in|to|on)\s+(.+)$/i
      );
      if (quotedFirst) {
        text = stripQuotesRaw(quotedFirst[1]);
        target = quotedFirst[2].trim();
      } else {
        // "type hello into the search box" / "enter john in the name field"
        const textFirst = rest.match(/^(.+?)\s+(?:into|inside|in|to|on)\s+(.+)$/i);
        // "fill the email field with test@example.com"
        const targetFirst = textFirst ? null : rest.match(/^(?:the\s+|a\s+|an\s+)?(.+?)\s+(?:with|as)\s+(.+)$/i);
        if (textFirst) {
          text = stripQuotesRaw(textFirst[1]);
          target = textFirst[2].trim();
        } else if (targetFirst) {
          target = targetFirst[1].trim();
          text = stripQuotesRaw(targetFirst[2]);
        }
      }

      if (text && target) {
        actions.push({ type: 'type', text, target });
        continue;
      }
    }

    // Open the Nth search result ("open the first result", "click the 2nd link", "open result 3").
    const ordinalWord = `(?:${Object.keys(ORDINALS).join('|')}|\\d+)`;
    const resultMatch = lower.match(
      new RegExp(`\\b(?:open|click|select|choose|go\\s+to|visit)\\s+(?:on\\s+)?(?:the\\s+)?(${ordinalWord})\\s+${RESULT_WORDS}\\b`)
    );
    const resultNumberMatch = lower.match(/\b(?:open|click|select)\s+(?:the\s+)?result\s*#?\s*(\d+)\b/);
    if (resultMatch || resultNumberMatch) {
      const key = resultMatch ? resultMatch[1] : resultNumberMatch[1];
      const index = ORDINALS[key] ?? Number(key);
      if (index > 0) {
        actions.push({ type: 'openResult', index });
        continue;
      }
    }

    // Search: "search google for X", "search for X on youtube", "search for X", "google X".
    const siteKeys = Object.keys(SITES).join('|');
    const searchSiteFirst = clause.match(new RegExp(`^(?:search|look\\s+up|find)\\s+(?:on\\s+)?(${siteKeys})\\s+for\\s+(.+)$`, 'i'));
    const searchOnSite = clause.match(
      new RegExp(
        `^(?:search|look\\s+up|look\\s+for|find|google)\\s+(?:for\\s+)?(.+?)\\s+(?:on|in|using)\\s+(${siteKeys}|[a-z0-9-]+\\.[a-z]{2,}(?:\\.[a-z]{2,})?)\\s*$`,
        'i'
      )
    );
    const searchPlain = clause.match(/^(?:search(?:\s+for)?|look\s+up|look\s+for|find|google(?:\s+for)?)\s+(.+)$/i);
    if (searchSiteFirst || searchOnSite || searchPlain) {
      const query = cleanText(searchSiteFirst ? searchSiteFirst[2] : searchOnSite ? searchOnSite[1] : searchPlain[1]);
      const site = searchSiteFirst ? searchSiteFirst[1].toLowerCase() : searchOnSite ? searchOnSite[2].toLowerCase() : null;
      actions.push({ type: 'search', query, site });
      continue;
    }

    // Click something by its text: "click Sign in", "click the Next button".
    const clickMatch = clause.match(/^(?:click|press|tap)\s+(?:on\s+)?(.+)$/i);
    if (clickMatch) {
      const text = cleanText(clickMatch[1]).replace(
        /^(?:the\s+)?(?:link|button|text|tab)\s+(?:(?:that|which)\s+says\s+|labeled\s+|named\s+|called\s+)?/i,
        ''
      );
      if (text) {
        actions.push({ type: 'click', text });
        continue;
      }
    }

    // Open / go to a site or URL.
    const openMatch = clause.match(/^(?:open(?:\s+up)?|go\s+to|goto|visit|navigate\s+to|browse\s+to|launch)\s+(?:the\s+)?(.+)$/i);
    if (openMatch) {
      const target = cleanText(openMatch[1]);
      if (/^(?:a\s+|new\s+)?tab$/i.test(target)) continue;
      actions.push({ type: 'goto', target });
      continue;
    }
  }

  // Nothing recognised: treat the whole text as a Google search.
  if (actions.length === 0 && !ignoredOnly) {
    actions.push({ type: 'search', query: cleanText(command), site: null });
  }
  return actions;
}

function describeAction(action) {
  switch (action.type) {
    case 'goto':
      return `Go to ${resolveUrl(action.target).replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}`;
    case 'search':
      return action.site
        ? `Search for "${action.query}" on ${action.site}`
        : `Search for "${action.query}"`;
    case 'openResult':
      return `Open result #${action.index}`;
    case 'click':
      return `Click "${action.text}"`;
    case 'type':
      return `Type "${action.text}" into ${action.target.replace(/^(?:the\s+|a\s+|an\s+)/i, '')}`;
    case 'press':
      return `Press ${KEY_LABELS[action.key] || action.key}`;
    case 'back':
      return 'Go back to previous page';
    case 'read':
      return 'Read page content';
    case 'wait':
      return `Wait ${action.ms / 1000}s`;
    case 'scroll':
      return `Scroll ${action.direction}`;
    case 'screenshot':
      return 'Take a screenshot';
    case 'close':
      return 'Close task tab';
    default:
      return action.type;
  }
}

class StopError extends Error {
  constructor(message = 'Stopped by user.') {
    super(message);
    this.name = 'StopError';
  }
}

// Actions that are safe to retry after a timeout. Clicking twice or taking a
// second screenshot would duplicate a visible effect, so those are not retried.
const RETRYABLE = new Set(['navigate', 'search', 'type', 'fill', 'read', 'back', 'forward', 'scroll', 'wait', 'inspect', 'links']);

async function withTimeout(fn, ms) {
  if (!ms || ms <= 0) return fn();
  let timer;
  let timedOut = false;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error(`Action timed out after ${Math.round(ms / 1000)}s.`));
        }, ms);
      }),
    ]);
  } catch (error) {
    if (timedOut) error.code = 'ACTION_TIMEOUT';
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function runGuarded(fn, { timeoutMs = 0, retries = 0, shouldStop = () => false }) {
  let lastError;
  const attempts = retries + 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (shouldStop()) throw new StopError();
    try {
      return await withTimeout(fn, timeoutMs);
    } catch (error) {
      if (shouldStop()) throw new StopError();
      lastError = error;
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    }
  }
  throw lastError;
}

async function dispatchAction(action, state) {
  state.actionResult = null;
  switch (action.type) {
    case 'goto':
    case 'navigate':
      await openWebsite(action.target);
      break;
    case 'search':
      await searchWeb(action.query, action.site);
      break;
    case 'openResult':
      await openSearchResult(action.index);
      break;
    case 'click':
      await clickElement(action.text || action.target);
      break;
    case 'type':
    case 'fill':
      await enterText(action.text, action.target);
      break;
    case 'press':
      await pressKey(action.key);
      break;
    case 'back':
      await goBackPage();
      break;
    case 'forward':
      await goForwardPage();
      break;
    case 'read':
      state.readResult = await readPageContent();
      state.actionResult = {
        title: state.readResult.title,
        headings: (state.readResult.headings || []).slice(0, 6),
        excerpt: state.readResult.text.slice(0, 1200),
        truncated: state.readResult.truncated,
      };
      break;
    case 'inspect':
      state.actionResult = await getPageSnapshot(30);
      break;
    case 'links':
      state.actionResult = { links: await getPageLinks(10) };
      break;
    case 'openNewTab':
      await openNewTab(action.target || null);
      break;
    case 'switchTab':
      await switchTaskTab(action.index);
      break;
    case 'closeTab':
      await closeTabByIndex(action.index || null);
      break;
    case 'wait': {
      // Check the stop flag during long waits instead of only between actions.
      const total = Math.max(0, Number(action.ms) || 0);
      for (let waited = 0; waited < total; waited += 250) {
        if (state.shouldStop && state.shouldStop()) throw new StopError();
        await waitFor(Math.min(250, total - waited));
      }
      break;
    }
    case 'scroll':
      await scrollPage(action.direction);
      break;
    case 'screenshot':
      state.shotFile = await takeScreenshot();
      state.actionResult = { file: state.shotFile };
      break;
    case 'close':
      state.lastInfo = await getPageInfo();
      await closeTaskTab();
      return true;
    default:
      break;
  }
  state.lastInfo = await getPageInfo();
  return false;
}

// Shared executor for the rule-based parser and the validated AI plan.
// onStep(label, index, total) is called as each action starts.
// Without appUrl (standalone CLI run) commands use Chrome's first tab.
async function runActions(actions, {
  onStep = () => {},
  appUrl = null,
  shouldStop = () => false,
  actionTimeoutMs = 0,
  retries = 0,
  describe = describeAction,
} = {}) {
  const steps = actions.map(describe);

  try {
    await getBrowser(appUrl);
  } catch (error) {
    if (IN_USE.test(error.message)) {
      throw new Error("Chrome is already open with Neo's profile. Close that Chrome window and try again.");
    }
    throw error;
  }

  await startTaskTab(); // focus/create the task tab deliberately at run start

  // A user closing the task tab mid-run is a clean stop, not a failed action.
  // Combine it with the caller's stop flag so every check point honours both.
  const stopNow = () => shouldStop() || isTaskTabClosed();
  const state = {
    shotFile: null,
    readResult: null,
    actionResult: null,
    lastInfo: await getPageInfo(),
    shouldStop: stopNow,
  };

  for (let i = 0; i < actions.length; i++) {
    if (stopNow()) throw new StopError();
    const action = actions[i];
    onStep(steps[i], i, steps.length);

    // Pause outside actionTimeoutMs so the user can complete a verification gate in Chrome.
    const cleared = await waitForVerification({
      shouldStop: stopNow,
      onWait: () => onStep('Waiting for you to verify in Chrome…', i, steps.length),
    });
    if (stopNow()) throw new StopError();
    if (cleared) onStep(steps[i], i, steps.length);

    const attemptRetries = RETRYABLE.has(action.type) ? retries : 0;
    try {
      await runGuarded(() => dispatchAction(action, state), {
        timeoutMs: actionTimeoutMs,
        retries: attemptRetries,
        shouldStop: stopNow,
      });
    } catch (error) {
      if (!(error instanceof StopError)) {
        error.completedSteps = steps.slice(0, i);
        error.failedStep = steps[i];
        error.partial = {
          shotFile: state.shotFile,
          readResult: state.readResult,
          lastInfo: state.lastInfo,
        };
      }
      throw error;
    }

    if (stopNow()) throw new StopError();
    const clearedAfter = await waitForVerification({
      shouldStop: stopNow,
      onWait: () => onStep('Waiting for you to verify in Chrome…', i, steps.length),
    });
    if (stopNow()) throw new StopError();
    if (clearedAfter) {
      state.lastInfo = await getPageInfo();
      onStep(steps[i], i, steps.length);
    }
  }

  // Focus stays on the task tab when the command finishes (do not switch back to Neo).
  return {
    ...state.lastInfo,
    steps,
    screenshotFile: state.shotFile,
    content: state.readResult ? state.readResult.text : '',
    read: state.readResult,
    actionResult: state.actionResult,
  };
}

// Phase 1/2 path: deterministic rule-based parser.
async function runCommand(command, options = {}) {
  const actions = parseCommand(command);
  if (actions.length === 0) {
    throw new Error('Nothing to do. Try a command like "Open google.com".');
  }
  // Rules mode runs a fixed deterministic plan to completion, so a non-throwing
  // run counts as completed (otherwise server.js marks it FAILED silently).
  const result = await runActions(actions, { ...options, describe: describeAction });
  return { ...result, completed: true };
}

const MAX_REPLANS = 2;

// Phase 3 path: the AI proposes actions, the allowlist validates them, then the
// same controller executes them with per-action timeouts, retries, stop checks,
// and bounded DOM-aware replanning when a step fails.
async function runAICommand(command, {
  onStep = () => {},
  onPlan = () => {},
  appUrl = null,
  shouldStop = () => false,
} = {}) {
  if (shouldStop()) throw new StopError();
  const config = ai.getConfig();
  const initialSnapshot = await getPageSnapshot();

  let plan;
  try {
    plan = await ai.planCommand(command, { config, shouldStop, snapshot: initialSnapshot });
  } catch (error) {
    if (shouldStop()) throw new StopError();
    throw new Error(`AI planner failed: ${error.message}`);
  }

  let pending = plan.actions;
  let completedSteps = [];
  let lastInfo = { title: '', url: '' };
  let shotFile = null;
  let readResult = null;
  onPlan(pending.map(describeAIAction));
  if (shouldStop()) throw new StopError();

  for (let attempt = 0; attempt <= MAX_REPLANS; attempt++) {
    const offset = completedSteps.length;
    try {
      const part = await runActions(pending, {
        onStep: (label, index, total) => onStep(label, offset + index, offset + total),
        appUrl,
        shouldStop,
        actionTimeoutMs: config.actionTimeoutMs,
        retries: config.retries,
        describe: describeAIAction,
      });
      completedSteps = [...completedSteps, ...part.steps];
      lastInfo = { title: part.title, url: part.url };
      if (part.screenshotFile) shotFile = part.screenshotFile;
      if (part.read) readResult = part.read;
      break;
    } catch (error) {
      if (error instanceof StopError || shouldStop()) throw new StopError();
      completedSteps = [...completedSteps, ...(error.completedSteps || [])];
      if (error.partial?.shotFile) shotFile = error.partial.shotFile;
      if (error.partial?.readResult) readResult = error.partial.readResult;
      if (error.partial?.lastInfo) lastInfo = error.partial.lastInfo;
      if (attempt >= MAX_REPLANS) throw error;

      onStep('Adapting plan from current page…', completedSteps.length, completedSteps.length + 1);
      const snapshot = await getPageSnapshot();
      try {
        const next = await ai.replanCommand(command, {
          completedSteps,
          failedStep: error.failedStep || '',
          error: error.message,
          snapshot,
        }, { config, shouldStop });
        pending = next.actions;
      } catch (replanError) {
        if (shouldStop()) throw new StopError();
        throw error;
      }
      onPlan([...completedSteps, ...pending.map(describeAIAction)]);
      if (shouldStop()) throw new StopError();
    }
  }

  const result = {
    ...lastInfo,
    steps: completedSteps,
    screenshotFile: shotFile,
    content: readResult ? readResult.text : '',
    read: readResult,
  };

  const links = await getPageLinks(8);
  let answer = '';
  try {
    answer = await ai.finalizeResponse(command, {
      steps: result.steps,
      title: result.title,
      url: result.url,
      excerpt: result.content,
      links,
    }, { config, shouldStop });
  } catch (error) {
    if (shouldStop()) throw new StopError();
    answer = `I completed ${result.steps.length} action${result.steps.length === 1 ? '' : 's'}. Last page: ${result.title || result.url || 'the task tab'}.`;
  }

  return { ...result, answer, links, plan: plan.actions, mode: 'ai', completed: true };
}

module.exports = {
  runCommand,
  runAICommand,
  runActions,
  parseCommand,
  describeAction,
  openApp,
  getBrowser,
  closeBrowser,
  StopError,
  SCREENSHOTS_DIR,
};
