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
  ensureTaskPage,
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
  waitFor,
  SCREENSHOTS_DIR,
  IN_USE,
} = require('./controller');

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

// Runs a plain-English command in a task tab beside the Neo app tab.
// onStep(label, index, total) is called as each step starts.
// Without appUrl (standalone CLI run) the command just uses Chrome's first tab.
async function runCommand(command, { onStep = () => {}, appUrl = null } = {}) {
  const actions = parseCommand(command);
  if (actions.length === 0) {
    throw new Error('Nothing to do. Try a command like "Open google.com".');
  }

  const steps = actions.map(describeAction);

  try {
    await getBrowser(appUrl);
  } catch (error) {
    if (IN_USE.test(error.message)) {
      throw new Error("Chrome is already open with Neo's profile. Close that Chrome window and try again.");
    }
    throw error;
  }

  await ensureTaskPage();

  let shotFile = null;
  let readResult = null;
  let lastInfo = await getPageInfo();

  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    onStep(steps[i], i, steps.length);

    switch (action.type) {
      case 'goto':
        await openWebsite(action.target);
        break;
      case 'search':
        await searchWeb(action.query, action.site);
        break;
      case 'openResult':
        await openSearchResult(action.index);
        break;
      case 'click':
        await clickElement(action.text);
        break;
      case 'type':
        await enterText(action.text, action.target);
        break;
      case 'press':
        await pressKey(action.key);
        break;
      case 'back':
        await goBackPage();
        break;
      case 'read':
        readResult = await readPageContent();
        break;
      case 'wait':
        await waitFor(action.ms);
        break;
      case 'scroll':
        await scrollPage(action.direction);
        break;
      case 'screenshot':
        shotFile = await takeScreenshot();
        break;
      case 'close':
        lastInfo = await getPageInfo();
        await closeTaskTab();
        continue;
      default:
        break;
    }

    lastInfo = await getPageInfo();
  }

  // Focus stays on the task tab when the command finishes (do not switch back to Neo).
  return {
    ...lastInfo,
    steps,
    screenshotFile: shotFile,
    content: readResult ? readResult.text : '',
    read: readResult,
  };
}

module.exports = {
  runCommand,
  parseCommand,
  openApp,
  getBrowser,
  closeBrowser,
  SCREENSHOTS_DIR,
};
