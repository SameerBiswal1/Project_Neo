// Generic browser automation engine.
// Understands plain-English commands like:
//   'Open Google, search for "MERN stack", open the first result'
// and runs them in a visible Chrome window.
// Chrome stays open between commands; it only closes when a command asks for it
// (or when the server shuts down). Screenshots are only taken when requested.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const SCREENSHOTS_DIR = path.join(__dirname, 'screenshots');
const PROFILE_DIR = path.join(__dirname, '.chrome-profile');

const SITES = {
  google: 'https://www.google.com',
  googlemaps: 'https://www.google.com/maps',
  maps: 'https://www.google.com/maps',
  gmail: 'https://mail.google.com',
  youtube: 'https://www.youtube.com',
  wikipedia: 'https://www.wikipedia.org',
  github: 'https://github.com',
  bing: 'https://www.bing.com',
  duckduckgo: 'https://duckduckgo.com',
  amazon: 'https://www.amazon.com',
  flipkart: 'https://www.flipkart.com',
  reddit: 'https://www.reddit.com',
  linkedin: 'https://www.linkedin.com',
  twitter: 'https://x.com',
  x: 'https://x.com',
  instagram: 'https://www.instagram.com',
  facebook: 'https://www.facebook.com',
  stackoverflow: 'https://stackoverflow.com',
  chatgpt: 'https://chatgpt.com',
  netflix: 'https://www.netflix.com',
};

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

const SEARCH_INPUTS = [
  'textarea[name="q"]',            // Google
  'input[name="q"]',
  'input[name="search_query"]',    // YouTube
  'input[name="search"]',          // Wikipedia, Amazon
  'input[name="query"]',           // GitHub
  'input[name="field-keywords"]',  // Amazon
  'input[type="search"]',
  'input[role="searchbox"]',
  'input[placeholder*="search" i]',
  'input[aria-label*="search" i]',
];

const RESULT_SELECTORS = [
  '#search a h3',                                 // Google
  '#b_results h2 a',                              // Bing
  'article h2 a',                                 // DuckDuckGo
  'ytd-video-renderer a#video-title',             // YouTube
  '#search-results .mw-search-result-heading a',  // Wikipedia
  '[data-testid="results-list"] a',               // GitHub
  'h2 a',
  'h3 a',
];

const RESULT_WORDS = '(?:search\\s+)?(?:results?|links?|videos?|articles?|stor(?:y|ies)|items?|one|hits?|posts?|repos?(?:itories)?|options?|answers?)';
const ACTION_WORDS = 'open|go|goto|visit|navigate|browse|search|look|find|google|click|press|tap|take|capture|snap|screenshot|close|quit|exit|shut|wait|scroll|select|choose';

function cleanText(text) {
  return text
    .trim()
    .replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, '')
    .replace(/[.?!]+$/, '')
    .trim();
}

function toUrl(target) {
  let text = cleanText(target);
  text = text.replace(/\s+(?:website|site|webpage|web page|page|homepage|home page)$/i, '').trim();
  if (/^https?:\/\//i.test(text)) return text;

  const compact = text.toLowerCase().replace(/\s+/g, '');
  if (SITES[compact]) return SITES[compact];
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(text)) return `https://${text}`;
  if (/^[a-z0-9-]+$/i.test(text)) return `https://${text}.com`;
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}

function splitClauses(command) {
  const pattern = new RegExp(
    `\\n|;|,|\\.\\s+(?=[a-z])|\\s+(?:and\\s+)?then\\s+|\\s+and\\s+(?=(?:${ACTION_WORDS})\\b)`,
    'i'
  );
  return command.split(pattern).map((part) => part.trim()).filter(Boolean);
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
    const scrollMatch = lower.match(/\bscroll\s+(down|up|to\s+(?:the\s+)?bottom|to\s+(?:the\s+)?top)\b/);
    if (scrollMatch) {
      actions.push({ type: 'scroll', direction: scrollMatch[1].replace(/\s+/g, ' ') });
      continue;
    }

    // Open the Nth search result ("open the first result", "click the 2nd link", "open result 3").
    const ordinalWord = `(?:${Object.keys(ORDINALS).join('|')}|\\d+)`;
    const resultMatch = lower.match(new RegExp(`\\b(?:open|click|select|choose|go\\s+to|visit)\\s+(?:on\\s+)?(?:the\\s+)?(${ordinalWord})\\s+${RESULT_WORDS}\\b`));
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
    const searchOnSite = clause.match(new RegExp(`^(?:search|look\\s+up|look\\s+for|find|google)\\s+(?:for\\s+)?(.+?)\\s+(?:on|in|using)\\s+(${siteKeys}|[a-z0-9-]+\\.[a-z]{2,}(?:\\.[a-z]{2,})?)\\s*$`, 'i'));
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
      const text = cleanText(clickMatch[1]).replace(/^(?:the\s+)?(?:link|button|text|tab)\s+(?:(?:that|which)\s+says\s+|labeled\s+|named\s+|called\s+)?/i, '');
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
      return `Go to ${toUrl(action.target).replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}`;
    case 'search':
      return action.site
        ? `Search for "${action.query}" on ${action.site}`
        : `Search for "${action.query}"`;
    case 'openResult':
      return `Open result #${action.index}`;
    case 'click':
      return `Click "${action.text}"`;
    case 'wait':
      return `Wait ${action.ms / 1000}s`;
    case 'scroll':
      return `Scroll ${action.direction}`;
    case 'screenshot':
      return 'Take a screenshot';
    case 'close':
      return 'Close task window';
    default:
      return action.type;
  }
}

// One shared Chrome profile: the Neo app lives in the left window and task pages
// open in a second Chrome window tiled beside it (no extra tabs).
let session = null; // { context, appPage, page }

const IN_USE = /already in use|ProcessSingleton|SingletonLock|user data directory/i;

async function getScreenBox(page) {
  try {
    const box = await page.evaluate(() => ({
      left: typeof screen.availLeft === 'number' ? screen.availLeft : 0,
      top: typeof screen.availTop === 'number' ? screen.availTop : 0,
      width: screen.availWidth || 1280,
      height: screen.availHeight || 720,
    }));
    if (box.width > 0 && box.height > 0) return box;
  } catch {
    // fall through to defaults
  }
  return { left: 0, top: 0, width: 1280, height: 720 };
}

async function setWindowBounds(context, page, bounds) {
  try {
    const cdp = await context.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', {
      windowId,
      bounds: { ...bounds, windowState: 'normal' },
    });
    await cdp.detach().catch(() => {});
  } catch {
    // Window placement is cosmetic; never fail a task over it.
  }
}

// Neo gets the left half of the screen.
async function placeAppWindow(context, appPage) {
  const box = await getScreenBox(appPage);
  const half = Math.floor(box.width / 2);
  await setWindowBounds(context, appPage, { left: box.left, top: box.top, width: half, height: box.height });
}

// Creates a new Chrome window for the task (not a tab) and tiles it on the right half.
async function createTaskWindow(browser) {
  const { context, appPage } = browser;
  const base = appPage || context.pages()[0];

  let taskPage = null;
  if (base) {
    try {
      const pagePromise = context.waitForEvent('page', { timeout: 10000 }).catch(() => null);
      const cdp = await context.newCDPSession(base);
      await cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true });
      await cdp.detach().catch(() => {});
      taskPage = await pagePromise;
    } catch {
      taskPage = null;
    }
  }
  if (!taskPage) taskPage = await context.newPage();

  if (appPage) {
    const box = await getScreenBox(appPage);
    const half = Math.floor(box.width / 2);
    await setWindowBounds(context, taskPage, { left: box.left + half, top: box.top, width: box.width - half, height: box.height });
  }
  return taskPage;
}

async function launchBrowser(appUrl) {
  // A persistent profile + hidden automation flags keeps Google from showing its CAPTCHA page.
  // channel: 'chrome' uses the Chrome installed on this PC; headless: false keeps it visible.
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless: false,
    viewport: null,
    ignoreDefaultArgs: ['--enable-automation'],
    args: ['--disable-blink-features=AutomationControlled'],
  });

  let appPage = null;
  let page = null;

  if (appUrl) {
    // Left window hosts the Neo app; task pages open in a window beside it.
    appPage = context.pages()[0] ?? (await context.newPage());
    await appPage.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await placeAppWindow(context, appPage);
  } else {
    page = context.pages()[0] ?? (await context.newPage());
  }

  session = { context, appPage, page };
  context.on('close', () => {
    if (session && session.context === context) session = null;
  });
  return session;
}

// Reuses the already-open Neo browser window if there is one (the user may have closed it).
async function getBrowser(appUrl = null) {
  if (session) {
    try {
      const pages = session.context.pages();
      if (session.page && !pages.includes(session.page)) session.page = null;
      if (session.appPage && !pages.includes(session.appPage)) session.appPage = null;
      if (!session.appPage && appUrl) {
        session.appPage = pages.find((tab) => tab.url().startsWith(appUrl)) || null;
      }
      return session;
    } catch {
      session = null;
    }
  }
  return launchBrowser(appUrl);
}

// Opens (or brings forward) the Neo browser window showing the app.
async function openApp(appUrl) {
  try {
    const browser = await getBrowser(appUrl);
    if (browser.appPage) await browser.appPage.bringToFront().catch(() => {});
    return browser;
  } catch (error) {
    if (IN_USE.test(error.message)) {
      throw new Error("Chrome is already open with Neo's profile. Close that Chrome window and restart the server.");
    }
    throw error;
  }
}

async function closeBrowser() {
  const current = session;
  session = null;
  if (current) await current.context.close().catch(() => {});
}

// Runs a plain-English command in a task window beside Neo.
// onStep(label, index, total) is called as each step starts.
// Without appUrl (standalone CLI run) the command just uses Chrome's first window.
async function runCommand(command, { onStep = () => {}, appUrl = null } = {}) {
  const actions = parseCommand(command);
  if (actions.length === 0) {
    throw new Error('Nothing to do. Try a command like "Open google.com".');
  }

  const steps = actions.map(describeAction);

  let browser;
  try {
    browser = await getBrowser(appUrl);
  } catch (error) {
    if (IN_USE.test(error.message)) {
      throw new Error("Chrome is already open with Neo's profile. Close that Chrome window and try again.");
    }
    throw error;
  }

  const { context } = browser;

  // No task window yet (first command or the user closed it): open a Chrome window beside Neo.
  if (!browser.page) {
    browser.page = await createTaskWindow(browser);
  }
  let page = browser.page;
  await page.bringToFront().catch(() => {});

  const usePage = (next) => {
    page = next;
    browser.page = next;
  };

  // Closing keeps the Neo browser window alive: only the task window goes away.
  const closeTaskTab = async () => {
    if (!browser.appPage) {
      // Standalone CLI run: there is no Neo window to keep, so close the whole browser.
      await closeBrowser();
      return;
    }
    const taskPage = browser.page;
    browser.page = null;
    if (taskPage && taskPage !== browser.appPage) await taskPage.close().catch(() => {});
    await browser.appPage.bringToFront().catch(() => {});
  };

  let visited = page.url() !== 'about:blank';
  let lastInfo = { title: '', url: visited ? page.url() : '' };
  let shotFile = null;

  const rememberPage = async () => {
    try {
      lastInfo = { title: await page.title(), url: page.url() };
    } catch {
      // Page may have been closed.
    }
  };

  const dismissConsent = async () => {
    const button = page.getByRole('button', { name: /^(?:accept all|reject all|i agree|accept|agree)$/i }).first();
    try {
      await button.waitFor({ state: 'visible', timeout: 1500 });
      await button.click();
      await page.waitForLoadState('domcontentloaded').catch(() => {});
    } catch {
      // No consent dialog.
    }
  };

  const findSearchInput = async () => {
    for (const selector of SEARCH_INPUTS) {
      const input = page.locator(selector).first();
      try {
        await input.waitFor({ state: 'visible', timeout: 1200 });
        return input;
      } catch {
        // Try the next selector.
      }
    }
    return null;
  };

  const goto = async (target) => {
    const url = toUrl(target);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    visited = true;
    await dismissConsent();
  };

  const search = async (query, site) => {
    if (!visited || page.url() === 'about:blank') {
      await goto(site || 'google');
    } else if (site) {
      const wanted = new URL(toUrl(site)).hostname.replace(/^www\./, '');
      const current = new URL(page.url()).hostname.replace(/^www\./, '');
      if (current !== wanted) await goto(site);
    }
    await dismissConsent();

    let input = await findSearchInput();
    if (!input && !site) {
      // This page has no search box - fall back to Google.
      await goto('google');
      input = await findSearchInput();
    }
    if (!input) {
      throw new Error(`Could not find a search box on ${page.url()}. Try "search for ${query} on google".`);
    }

    await input.click();
    await input.fill(query);
    await input.press('Enter');
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await page.waitForTimeout(2500);

    if (page.url().includes('/sorry/')) {
      throw new Error('Google showed a CAPTCHA for this search. Wait a minute and try again.');
    }
  };

  const openResult = async (index) => {
    let target = null;
    for (const selector of RESULT_SELECTORS) {
      const candidate = page.locator(selector).nth(index - 1);
      try {
        await candidate.waitFor({ state: 'visible', timeout: 3000 });
        target = candidate;
        break;
      } catch {
        // Try the next selector.
      }
    }
    if (!target) throw new Error(`Could not find result #${index} on this page.`);

    const pagesBefore = context.pages().length;
    await target.scrollIntoViewIfNeeded().catch(() => {});
    await target.click();
    await page.waitForTimeout(2500);

    const pages = context.pages();
    if (pages.length > pagesBefore) {
      usePage(pages[pages.length - 1]);
      await page.bringToFront().catch(() => {});
    }
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await page.waitForTimeout(1500);
    visited = true;
  };

  const clickText = async (text) => {
    const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const link = page.getByRole('link', { name: new RegExp(escaped, 'i') }).first();
    const target = (await link.count()) > 0 ? link : page.getByText(text, { exact: false }).first();
    await target.waitFor({ state: 'visible', timeout: 10000 });

    const pagesBefore = context.pages().length;
    await target.click();
    await page.waitForTimeout(2000);
    const pages = context.pages();
    if (pages.length > pagesBefore) {
      usePage(pages[pages.length - 1]);
      await page.bringToFront().catch(() => {});
      await page.waitForLoadState('domcontentloaded').catch(() => {});
    }
  };

  const screenshot = async () => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    await page.bringToFront().catch(() => {});
    await page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1000);
    shotFile = `screenshot-${Date.now()}.png`;
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, shotFile) });
  };

  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    onStep(steps[i], i, steps.length);

    switch (action.type) {
      case 'goto':
        await goto(action.target);
        await rememberPage();
        break;
      case 'search':
        await search(action.query, action.site);
        await rememberPage();
        break;
      case 'openResult':
        await openResult(action.index);
        await rememberPage();
        break;
      case 'click':
        await clickText(action.text);
        await rememberPage();
        break;
      case 'wait':
        await page.waitForTimeout(action.ms);
        break;
      case 'scroll': {
        if (action.direction === 'down') await page.mouse.wheel(0, 700);
        else if (action.direction === 'up') await page.mouse.wheel(0, -700);
        else if (action.direction.includes('bottom')) await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        else await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(800);
        break;
      }
      case 'screenshot':
        await screenshot();
        await rememberPage();
        break;
      case 'close':
        await rememberPage();
        await closeTaskTab();
        break;
      default:
        break;
    }
  }

  // Focus stays on the task tab when the command finishes (do not switch back to Neo).
  return { ...lastInfo, steps, screenshotFile: shotFile };
}

module.exports = { runCommand, parseCommand, openApp, getBrowser, closeBrowser, SCREENSHOTS_DIR };
