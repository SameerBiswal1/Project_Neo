// Strict, metadata-only verification for browser actions and goals.
//
// The ported reference verification engine passed `read` actions even when no
// text was extracted, treated `openResult`/`click` as verified whenever the
// page was merely loaded, and accepted `back` without any URL change. These
// checks require real evidence instead:
//   - navigate: loaded, non-blank page on the requested host, no CAPTCHA page
//   - search: landed on a results URL (or observed result cards); a URL change
//     to an unrelated page is not a successful search
//   - openResult: the URL actually changed away from the results page
//   - click: a real page change (URL/title/DOM) or explicit confirmation
//   - back/forward: the URL actually moved
//   - read: real extracted text
// Results are attached as `verification` metadata and timeline events; they do
// not by themselves abort a run that the existing engine safety checks allow.
const controller = require('./controller');

const RESULTS_URL = /[?&](?:q|search_query|search|k|query)=|\/search(?:\b|\/|\?)|special:search|\/results(?:\b|\/|\?)/i;
const CAPTCHA_URL = /\/sorry(?:\/|$|\?)|captcha|challenge/i;

function urlKey(value) {
  try {
    const u = new URL(String(value || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    return `${host}${pathname}${u.search}`;
  } catch {
    return '';
  }
}

function samePageUrl(a, b) {
  const ka = urlKey(a);
  const kb = urlKey(b);
  return Boolean(ka && kb && ka === kb);
}

function hostOf(value) {
  try {
    const raw = String(value || '').trim();
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    return new URL(withScheme).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function isLoadedUrl(value) {
  const raw = String(value || '').trim();
  return /^https?:\/\//i.test(raw) && raw !== 'about:blank';
}

function isVerificationUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  try {
    if (typeof controller.isVerificationPage === 'function' && controller.isVerificationPage(raw)) return true;
  } catch {
    // Fall through to the URL pattern.
  }
  return CAPTCHA_URL.test(raw);
}

function isResultsUrl(value) {
  const raw = String(value || '').trim();
  if (!isLoadedUrl(raw)) return false;
  return RESULTS_URL.test(raw);
}

function retryStrategy(error) {
  const lower = String(error || '').toLowerCase();
  if (/could not find|no element|not found|matching/.test(lower)) {
    return 'Inspect the page (inspectPage) or use search/openResult instead of guessing the label.';
  }
  if (/timed out|timeout/.test(lower)) {
    return 'Wait briefly, or retry a different navigation/search action.';
  }
  if (/result #/.test(lower)) {
    return 'Extract the result links (getLinks) or navigate straight to the result URL.';
  }
  if (/search box/.test(lower)) {
    return 'Use the search tool directly or try DuckDuckGo/Google instead.';
  }
  if (/verification|captcha/.test(lower)) {
    return 'Complete verification in the Chrome tab, or retry the search later.';
  }
  return 'Try an alternative selector, site search, or inspect the page for the current state.';
}

function check(name, passed, detail = '') {
  return { name, passed: Boolean(passed), ...(detail ? { detail: String(detail).slice(0, 300) } : {}) };
}

function verifyActionOutcome({ action, before = null, after = null, error = '', extra = {} } = {}) {
  const type = String(action?.type || action?.action || '').toLowerCase();
  const checks = [];
  const beforeUrl = String(before?.url || extra.before?.url || '');
  const afterUrl = String(after?.url || extra.after?.url || '');
  const beforeTitle = String(before?.title || '');
  const afterTitle = String(after?.title || '');

  if (error) {
    checks.push(check('Action execution', false, error));
    return {
      passed: false,
      summary: `Action failed: ${error}`,
      cause: String(error),
      suggestedRetryStrategy: retryStrategy(error),
      checks,
    };
  }

  if (isVerificationUrl(afterUrl)) {
    checks.push(check('No CAPTCHA/verification blocker', false, `Blocked by a verification page at ${afterUrl}`));
    return {
      passed: false,
      summary: 'Blocked by a verification/CAPTCHA page.',
      cause: 'Verification page encountered.',
      suggestedRetryStrategy: 'Wait for verification in Chrome or retry using a different site/search engine.',
      checks,
    };
  }

  const loaded = isLoadedUrl(afterUrl);
  const isWhatsApp = /(^|\.)whatsapp\.com$/i.test(hostOf(afterUrl)) && String(action?.site || '').toLowerCase() === 'whatsapp';

  switch (type) {
    case 'navigate':
    case 'goto': {
      const target = String(action?.url || action?.target || '');
      const targetHost = hostOf(target);
      const finalHost = hostOf(afterUrl);
      const hostMatches = !targetHost || !finalHost
        || targetHost === finalHost
        || finalHost.endsWith(`.${targetHost}`)
        || targetHost.endsWith(`.${finalHost}`);
      checks.push(check('Page loaded', loaded, loaded ? (afterTitle || afterUrl) : 'Page remained blank or unsupported.'));
      checks.push(check('Target site reached', hostMatches, targetHost ? `${finalHost || 'unknown'} vs ${targetHost}` : 'No target host parsed.'));
      const passed = loaded && hostMatches;
      return {
        passed,
        summary: passed
          ? `Verified navigation to ${afterTitle || afterUrl}`
          : loaded
            ? `Navigated to ${finalHost || afterUrl}, not the requested ${targetHost}.`
            : 'Navigation did not load a page.',
        ...(passed ? {} : {
          cause: loaded ? `Ended on ${finalHost} instead of ${targetHost}.` : 'Page URL stayed blank.',
          suggestedRetryStrategy: 'Check the URL/site name and retry navigation.',
        }),
        checks,
      };
    }

    case 'search': {
      const results = Array.isArray(extra.searchResults) ? extra.searchResults : [];
      const resultsUrl = isResultsUrl(afterUrl);
      const urlChanged = Boolean(beforeUrl && afterUrl && !samePageUrl(beforeUrl, afterUrl));
      checks.push(check('Search results page reached', resultsUrl || isWhatsApp, resultsUrl || isWhatsApp ? afterUrl : `Unexpected page: ${afterUrl || 'blank'}`));
      checks.push(check('Result cards observed', results.length > 0 || isWhatsApp, results.length > 0 ? `${results.length} result(s)` : (isWhatsApp ? 'WhatsApp chat results' : 'No structured results extracted')));
      const passed = resultsUrl || results.length > 0 || isWhatsApp;
      return {
        passed,
        summary: passed
          ? `Verified search results on ${afterTitle || hostOf(afterUrl) || afterUrl}`
          : (urlChanged ? `URL changed to ${afterUrl}, which is not a search results page.` : 'Search did not reach a results page.'),
        ...(passed ? {} : {
          cause: urlChanged ? 'Unexpected destination after search.' : 'Page URL did not become a results page.',
          suggestedRetryStrategy: 'Retry the search, or open the site and use its visible search box.',
        }),
        checks,
      };
    }

    case 'openresult': {
      const urlChanged = Boolean(beforeUrl && afterUrl && !samePageUrl(beforeUrl, afterUrl));
      checks.push(check('Result opened a new page', urlChanged, urlChanged ? afterTitle || afterUrl : `URL unchanged (${afterUrl || 'unknown'})`));
      checks.push(check('Opened page is loaded', loaded, afterUrl || 'blank'));
      const passed = urlChanged && loaded;
      return {
        passed,
        summary: passed
          ? `Verified opening ${afterTitle || afterUrl}`
          : 'The result did not open a different page.',
        ...(passed ? {} : {
          cause: 'Clicking the result did not change the page URL.',
          suggestedRetryStrategy: 'Use getLinks and navigate directly to the result URL.',
        }),
        checks,
      };
    }

    case 'click': {
      const urlChanged = Boolean(beforeUrl && afterUrl && !samePageUrl(beforeUrl, afterUrl));
      const titleChanged = Boolean(beforeTitle && afterTitle && beforeTitle !== afterTitle);
      const beforeEls = Array.isArray(extra.beforeElements) ? extra.beforeElements.join('|') : String(extra.beforeElements || '');
      const afterEls = Array.isArray(extra.afterElements) ? extra.afterElements.join('|') : String(extra.afterElements || '');
      const domChanged = Boolean(beforeEls && afterEls && beforeEls !== afterEls);
      const confirmed = extra.confirmed === true;
      const changed = urlChanged || titleChanged || domChanged || confirmed;
      checks.push(check('Page changes after click', changed, changed ? 'Observed change/confirmation' : 'URL, title and visible controls look unchanged.'));
      checks.push(check('Page is loaded', loaded, afterUrl || 'blank'));
      const passed = loaded && changed;
      return {
        passed,
        summary: passed
          ? (urlChanged ? `Verified click -> ${afterTitle || afterUrl}` : 'Verified click changed the page state.')
          : 'Click produced no observable page change.',
        ...(passed ? {} : {
          cause: 'No page change observed after click.',
          suggestedRetryStrategy: 'Use inspectPage to confirm the right control, or open the target directly.',
        }),
        checks,
      };
    }

    case 'back':
    case 'forward': {
      const moved = Boolean(beforeUrl && afterUrl && !samePageUrl(beforeUrl, afterUrl));
      checks.push(check(type === 'back' ? 'Returned to a different page' : 'Moved forward to a different page', moved, moved ? afterTitle || afterUrl : `URL unchanged (${afterUrl || 'unknown'})`));
      checks.push(check('Landing page loaded', loaded, afterUrl || 'blank'));
      const passed = moved && loaded;
      return {
        passed,
        summary: passed ? `Verified ${type} to ${afterTitle || afterUrl}` : `${type === 'back' ? 'Back' : 'Forward'} navigation did not change the page.`,
        ...(passed ? {} : {
          cause: `No ${type} navigation detected.`,
          suggestedRetryStrategy: 'Confirm there is history to navigate, or open the previous URL directly.',
        }),
        checks,
      };
    }

    case 'read': {
      const text = String(extra.text || extra.actionResult?.text || after?.mainText || '').trim();
      const enough = text.length >= 40;
      checks.push(check('Readable page text extracted', enough, enough ? `${text.length} chars` : `Only ${text.length} chars extracted`));
      return {
        passed: enough,
        summary: enough ? `Verified reading ${afterTitle || afterUrl || 'the page'}` : 'No meaningful page text was extracted.',
        ...(enough ? {} : {
          cause: 'Page text was empty or too short.',
          suggestedRetryStrategy: 'Wait for the page to finish loading, then read it again.',
        }),
        checks,
      };
    }

    default: {
      const passed = loaded || !afterUrl || type === 'wait' || type === 'scroll';
      checks.push(check('Action completed', true, `${type || 'action'} completed`));
      if (type !== 'wait') checks.push(check('Page still loaded', passed, afterUrl || 'No URL reported'));
      return {
        passed,
        summary: `Verified ${type || 'action'} on ${afterTitle || afterUrl || 'browser'}`,
        ...(passed ? {} : { cause: 'Page was not loaded after the action.', suggestedRetryStrategy: 'Inspect the page and retry.' }),
        checks,
      };
    }
  }
}

const WANTS_OPEN = /\b(?:open|click|play|watch|select|choose)\s+(?:the\s+|a\s+|an\s+)?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|1st|2nd|3rd|4th|5th|6th|7th|8th|9th|10th|last|best|top|next|another|result|results?|link|video|one|it|that|this|\d{1,2})\b|\b(?:and|then)\s+(?:open|play|watch|click)\b/i;
const LOOKS_ACTION = /\b(?:open|go\s+to|visit|search|find|play|watch|scroll|click|press|type|read|summar|screenshot|back|forward|buy|send|call|compare|make\s+it|instead|better|similar)\b/i;

// Stricter end-of-task check using the real final URL, executed plan and the
// per-action verification records. Conservative: unclear evidence fails.
function verifyGoalAchievement({
  objective = '',
  plan = [],
  executed = [],
  page = null,
  verifications = [],
  completed = true,
} = {}) {
  const checks = [];
  const text = String(objective || '');
  const url = String(page?.url || '');
  const actions = Array.isArray(executed) && executed.length ? executed : (Array.isArray(plan) ? plan : []);
  const records = Array.isArray(verifications) ? verifications : [];

  if (!completed) {
    checks.push(check('Task completed', false, 'The engine reported incomplete execution.'));
    return {
      passed: false,
      summary: 'Task did not complete.',
      cause: 'Execution was incomplete.',
      suggestedRetryStrategy: 'Retry the unfinished step or ask the user to confirm.',
      checks,
    };
  }

  if (!actions.length) {
    checks.push(check('Browser action executed', false, 'No browser actions were executed.'));
    const looksAction = LOOKS_ACTION.test(text);
    return {
      passed: !looksAction,
      summary: looksAction ? 'No browser action was executed for an actionable request.' : 'Conversational reply; no browser action needed.',
      ...(looksAction ? { cause: 'Goal requires a browser action but none ran.', suggestedRetryStrategy: 'Call the matching browser tool instead of replying in prose.' } : {}),
      checks,
    };
  }

  checks.push(check('Browser actions executed', true, `${actions.length} action(s)`));

  if (isVerificationUrl(url)) {
    checks.push(check('No verification/CAPTCHA page', false, url));
    return {
      passed: false,
      summary: 'Blocked by a verification/CAPTCHA page.',
      cause: 'Verification page encountered.',
      suggestedRetryStrategy: 'Complete verification in Chrome, or use another search engine.',
      checks,
    };
  }

  const failed = records.filter((r) => r && r.passed === false);
  const last = records[records.length - 1] || null;
  if (last && last.passed === false) {
    checks.push(check('Last action verified', false, last.summary || last.label || 'Last action check failed.'));
  } else if (last) {
    checks.push(check('Last action verified', true, last.summary || last.label || 'ok'));
  }

  const wantsOpen = WANTS_OPEN.test(text);
  const stillOnResults = isResultsUrl(url);
  const openedRecord = records.some((r) => r && r.passed && ['openresult', 'navigate', 'click'].includes(String(r.action?.type || '').toLowerCase()));
  if (wantsOpen && stillOnResults && !openedRecord) {
    checks.push(check('Target opened beyond search results', false, `Still on a search results page (${url})`));
  }
  // A failed action is acceptable only when a later successful action actually
  // recovered it (model retry, direct navigate to the saved result URL, …).
  const RECOVERY_TYPES = {
    openresult: ['openresult', 'navigate', 'click'],
    click: ['click', 'navigate', 'openresult'],
    search: ['search', 'navigate'],
    navigate: ['navigate', 'openresult', 'click'],
    read: ['read'],
    back: ['back', 'navigate'],
    forward: ['forward', 'navigate'],
  };
  const isRecovered = (index) => {
    const failedType = String(records[index]?.action?.type || records[index]?.action?.action || '').toLowerCase();
    const allowed = RECOVERY_TYPES[failedType] || ['navigate', 'openresult', 'click', 'search'];
    return records.slice(index + 1).some((later) => {
      if (!later || later.passed !== true) return false;
      const laterType = String(later.action?.type || later.action?.action || '').toLowerCase();
      return allowed.includes(laterType);
    });
  };
  const unrecoveredIndex = records.findIndex((record, index) => record && record.passed === false && !isRecovered(index));
  if (unrecoveredIndex >= 0) {
    const failedRecord = records[unrecoveredIndex];
    checks.push(check('Failed action recovered', false, failedRecord.summary || 'An action failed and was not recovered.'));
  }
  const readRecord = records.find((r) => String(r?.action?.type || '').toLowerCase() === 'read');
  if (readRecord && readRecord.passed === false) {
    checks.push(check('Page text read', false, readRecord.summary || 'No text extracted.'));
  }
  const searchRecord = records.find((r) => String(r?.action?.type || '').toLowerCase() === 'search');
  if (searchRecord && searchRecord.passed === false && actions.every((a) => String(a?.type || a?.action || '').toLowerCase() === 'search')) {
    checks.push(check('Search verified', false, searchRecord.summary || 'Search did not reach results.'));
  }

  const failedChecks = checks.filter((c) => !c.passed);
  const firstFailure = failedChecks[0];
  if (firstFailure) {
    const source = failed.find((r) => !r.passed);
    return {
      passed: false,
      summary: firstFailure.detail || firstFailure.name,
      cause: (source && source.cause) || firstFailure.detail || firstFailure.name,
      suggestedRetryStrategy: (source && source.suggestedRetryStrategy) || 'Recover with inspectPage/getLinks or choose another approach.',
      checks,
    };
  }
  return {
    passed: true,
    summary: `Goal verified (${actions.length} action${actions.length === 1 ? '' : 's'}${last ? `; ${last.summary}` : ''}).`,
    checks,
  };
}

module.exports = {
  verifyActionOutcome,
  verifyGoalAchievement,
  isResultsUrl,
  isVerificationUrl,
  samePageUrl,
  hostOf,
  isLoadedUrl,
};
