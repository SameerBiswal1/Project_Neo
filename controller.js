// Phase 2 — Browser controller.
// A persistent, visible Chrome session plus reusable Playwright actions:
//   openWebsite(target)        navigate to a URL
//   clickElement(text)         click a link/button/element by text
//   enterText(text, target)    fill an input / textarea / contenteditable field
//   scrollPage(direction)      scroll down / up / top / bottom
//   searchWeb(query, site)     fill a site's search field and submit it
//   takeScreenshot()           capture the current page into screenshots/
//   readPageContent()          extract the relevant visible text from the page
//   goBackPage()               return to the previous page
// plus openSearchResult(index), pressKey(key), waitFor(ms), closeTaskTab(),
// and session management (getBrowser, openApp, closeBrowser).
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

const FIELD_LOCATOR = [
  'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]):not([type="file"]):not([type="image"]):not([type="range"]):not([type="color"]):not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
].join(', ');

const KEY_MAP = {
  enter: 'Enter',
  return: 'Enter',
  esc: 'Escape',
  escape: 'Escape',
  tab: 'Tab',
  space: 'Space',
  backspace: 'Backspace',
  delete: 'Delete',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  pageup: 'PageUp',
  pagedown: 'PageDown',
};

// One shared persistent Chrome session: the Neo app tab and the task tab.
let session = null; // { context, appPage, page }

const IN_USE = /already in use|ProcessSingleton|SingletonLock|user data directory/i;

function resolveUrl(target) {
  let text = String(target || '').trim();
  text = text
    .replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, '')
    .replace(/[.?!]+$/, '')
    .trim();
  text = text.replace(/\s+(?:website|site|webpage|web page|page|homepage|home page)$/i, '').trim();
  if (/^https?:\/\//i.test(text)) return text;

  const compact = text.toLowerCase().replace(/\s+/g, '');
  if (SITES[compact]) return SITES[compact];
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(text)) return `https://${text}`;
  if (/^[a-z0-9-]+$/i.test(text)) return `https://${text}.com`;
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripQuotes(text) {
  const value = String(text || '').trim();
  for (const [open, close] of [['"', '"'], ["'", "'"], ['\u201c', '\u201d']]) {
    if (value.length >= 2 && value.startsWith(open) && value.endsWith(close)) {
      return value.slice(1, -1).trim();
    }
  }
  return value;
}

async function maximizeWindow(context, page) {
  try {
    const cdp = await context.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
    await cdp.detach().catch(() => {});
  } catch {
    // Window size is cosmetic; never fail startup over it.
  }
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
    // First tab hosts the Neo app; task pages open in new tabs beside it.
    appPage = context.pages()[0] ?? (await context.newPage());
    await appPage.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await maximizeWindow(context, appPage);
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

function getSession() {
  return session;
}

// Returns the task page, opening a new tab beside the Neo tab when needed.
async function ensureTaskPage() {
  if (!session) throw new Error('Browser session is not started.');
  const { context } = session;
  const pages = context.pages();
  if (session.page && !pages.includes(session.page)) session.page = null;
  if (session.appPage && !pages.includes(session.appPage)) session.appPage = null;
  if (!session.page) {
    session.page = await context.newPage();
  }
  await session.page.bringToFront().catch(() => {});
  return session.page;
}

// Closing keeps the Neo browser window alive; only the task tab goes away.
async function closeTaskTab() {
  if (!session) return;
  if (!session.appPage) {
    // Standalone run: there is no Neo tab to keep, so close the whole browser.
    await closeBrowser();
    return;
  }
  const taskPage = session.page;
  session.page = null;
  if (taskPage && taskPage !== session.appPage) await taskPage.close().catch(() => {});
  await session.appPage.bringToFront().catch(() => {});
}

async function getPageInfo() {
  if (!session || !session.page) return { title: '', url: '' };
  try {
    return { title: await session.page.title(), url: session.page.url() };
  } catch {
    return { title: '', url: '' };
  }
}

async function dismissConsent(page) {
  const button = page.getByRole('button', { name: /^(?:accept all|reject all|i agree|accept|agree)$/i }).first();
  try {
    await button.waitFor({ state: 'visible', timeout: 1500 });
    await button.click();
    await page.waitForLoadState('domcontentloaded').catch(() => {});
  } catch {
    // No consent dialog.
  }
}

async function findSearchInput(page) {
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
}

// ---------- Reusable controller actions ----------

// Open website: navigate the task page to a URL or site name.
async function openWebsite(target) {
  const page = await ensureTaskPage();
  const url = resolveUrl(target);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await dismissConsent(page);
}

// Click target resolution: prefer visible interactive elements with the right
// accessible name, and never settle for a hidden tooltip that merely contains
// the same text (YouTube has a hidden "Search" tooltip next to its real button).
const GENERIC_TARGET_WORDS = new Set([
  'video', 'videos', 'title', 'thumbnail', 'or', 'and', 'the', 'a', 'an',
  'first', 'result', 'results', 'link', 'button', 'text', 'item', 'one', 'hit',
  'page', 'click', 'play', 'open', 'select',
]);

function cleanClickTarget(text) {
  let label = stripQuotes(text || '').trim();
  label = label.replace(/^(?:click|press|tap)\s+(?:on\s+)?/i, '');
  label = label.replace(/^(?:the\s+|a\s+|an\s+)?(?:button|link|tab)\s+(?:that\s+says\s+|which\s+says\s+|labeled\s+|named\s+|called\s+)?/i, '');
  label = label.replace(/\s+(?:button|link|tab|text)$/i, '');
  return label.trim();
}

async function firstVisible(locator, max = 8) {
  const count = await locator.count().catch(() => 0);
  for (let i = 0; i < Math.min(count, max); i++) {
    const candidate = locator.nth(i);
    const visible = await candidate.isVisible().catch(() => false);
    if (!visible) continue;
    const usable = await candidate
      .evaluate((el) => !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true')
      .catch(() => true);
    if (usable) return candidate;
  }
  return null;
}

async function resolveClickTarget(page, text) {
  const label = cleanClickTarget(text);
  if (!label) throw new Error('No click target was provided.');
  const re = new RegExp(escapeRegExp(label), 'i');
  const attrValue = label.replace(/["\\]/g, '\\$&');
  const candidates = [
    page.getByRole('button', { name: re }),
    page.getByRole('link', { name: re }),
    page.getByRole('tab', { name: re }),
    page.locator(`[aria-label*="${attrValue}" i], [title*="${attrValue}" i]`),
  ];

  // A real CSS selector is allowed too (never JavaScript or XPath).
  if (/^(?:#|\.|\[|[a-z][a-z0-9-]*\s*[\[.#:])/i.test(label)) {
    candidates.push(page.locator(label));
  }
  candidates.push(page.getByText(re, { exact: false }));

  for (const locator of candidates) {
    const found = await firstVisible(locator, 10);
    if (found) return found;
  }

  // A vague target like "video title or thumbnail" has no meaningful words:
  // fall back to the first visible result link instead of failing the task.
  const words = label.toLowerCase().split(/\W+/).filter(Boolean);
  const meaningful = words.filter((word) => word.length > 2 && !GENERIC_TARGET_WORDS.has(word));
  if (meaningful.length === 0 && words.some((word) => ['video', 'result', 'title', 'thumbnail'].includes(word))) {
    for (const selector of [
      'ytd-video-renderer a#video-title',
      'a#video-title',
      '#search a h3',
      '#rso a',
      'article a',
      'main a',
    ]) {
      const found = await firstVisible(page.locator(selector), 6);
      if (found) return found;
    }
  }

  throw new Error(
    `Could not find a visible element matching "${label}" on ${page.url()}. Use the exact button or link text you can see.`
  );
}

// Click: click a link or element by its visible text or accessible name.
async function clickElement(text) {
  const page = await ensureTaskPage();
  const { context } = session;
  const target = await resolveClickTarget(page, text);

  const pagesBefore = context.pages().length;
  // Don't block on navigation when the clicked link opens a new tab.
  await target.click({ noWaitAfter: true, timeout: 8000 });
  await page.waitForTimeout(2000);
  const pages = context.pages();
  if (pages.length > pagesBefore) {
    session.page = pages[pages.length - 1];
    await session.page.bringToFront().catch(() => {});
    await session.page.waitForLoadState('domcontentloaded').catch(() => {});
  }
}

// ---------- Typing helpers ----------

async function isUsableField(locator) {
  try {
    if (!(await locator.isVisible())) return false;
    return await locator.evaluate((el) => {
      const tag = el.tagName.toLowerCase();
      if (tag === 'textarea') return !el.disabled && !el.readOnly;
      if (tag === 'input') {
        const type = (el.getAttribute('type') || 'text').toLowerCase();
        const blocked = ['hidden', 'checkbox', 'radio', 'submit', 'button', 'file', 'image', 'range', 'color'];
        return !el.disabled && !el.readOnly && !blocked.includes(type);
      }
      return el.isContentEditable;
    });
  } catch {
    return false;
  }
}

async function firstUsableField(locator) {
  const count = await locator.count().catch(() => 0);
  for (let i = 0; i < Math.min(count, 6); i++) {
    const candidate = locator.nth(i);
    if (await isUsableField(candidate)) return candidate;
  }
  return null;
}

function fieldSelectorsFor(token) {
  const c = String(token).toLowerCase();
  const sels = [];
  if (c === 'search' || c === 'searchbox' || c === 'query') sels.push(...SEARCH_INPUTS);
  if (c === 'email' || c === 'e-mail' || c === 'mail') sels.push('input[type="email"]');
  if (c === 'password' || c === 'passcode' || c === 'pass') sels.push('input[type="password"]');
  if (c === 'phone' || c === 'mobile' || c === 'tel') sels.push('input[type="tel"]');
  if (['message', 'comment', 'feedback', 'description', 'bio'].includes(c)) sels.push('textarea');

  const attrValue = c.replace(/["\\]/g, '\\$&');
  const attrs = ['name', 'id', 'placeholder', 'aria-label', 'autocomplete', 'title'];
  for (const attr of attrs) sels.push(`input[${attr}*="${attrValue}" i]`);
  for (const attr of attrs) sels.push(`textarea[${attr}*="${attrValue}" i]`);
  sels.push(`input[type="${attrValue}" i]`);
  return sels;
}

async function findField(page, target) {
  const raw = stripQuotes(target || '');
  const cleaned = raw
    .replace(/^(?:the|a|an)\s+/i, '')
    .replace(/\s+(?:field|box|input|area|bar|textbox|entry|form\s*field)$/i, '')
    .trim();

  // 1) Direct CSS selector, e.g. input[name="q"], #email, .search-box
  if (raw && /^(?:#|\.|\[|[a-z][a-z0-9-]*\s*[\[.#:])/i.test(raw)) {
    const found = await firstUsableField(page.locator(raw));
    if (found) return found;
  }

  // 2) Label / placeholder / accessible name.
  if (cleaned) {
    const re = new RegExp(escapeRegExp(cleaned), 'i');
    const candidates = [
      page.getByLabel(re),
      page.getByPlaceholder(re),
      page.getByRole('textbox', { name: re }),
      page.getByRole('searchbox', { name: re }),
    ];
    for (const locator of candidates) {
      const found = await firstUsableField(locator);
      if (found) return found;
    }

    // 3) Common field names / attributes (email, password, search, ...).
    const tokens = [cleaned, ...cleaned.split(/\s+/)].filter(Boolean);
    const selectors = new Set(tokens.flatMap(fieldSelectorsFor));
    for (const selector of selectors) {
      const found = await firstUsableField(page.locator(selector));
      if (found) return found;
    }
  }

  // 4) Anything mentioning search falls back to the site's search box.
  if (/search/i.test(raw)) {
    const found = await findSearchInput(page);
    if (found) return found;
  }

  // 5) Only one editable field on the page? Usually unambiguous.
  const fields = page.locator(FIELD_LOCATOR).filter({ visible: true });
  if ((await fields.count().catch(() => 0)) === 1) {
    const only = fields.first();
    if (await isUsableField(only)) return only;
  }

  throw new Error(`Could not find a text field matching "${raw}".`);
}

// Type: enter text into an input, textarea or contenteditable field.
async function enterText(text, target, { submit = false } = {}) {
  const page = await ensureTaskPage();
  const field = await findField(page, target);
  const value = stripQuotes(text);

  await field.scrollIntoViewIfNeeded().catch(() => {});
  await field.click({ timeout: 5000 }).catch(async () => {
    await field.focus().catch(() => {});
  });
  try {
    await field.fill(value, { timeout: 5000 });
  } catch {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await page.keyboard.type(value);
  }

  if (submit) {
    await page.keyboard.press('Enter');
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await page.waitForTimeout(1500);
  }
  await page.waitForTimeout(300);
}

// Press a single keyboard key (Enter submits forms / searches).
async function pressKey(key) {
  const page = await ensureTaskPage();
  const resolved = KEY_MAP[String(key || '').toLowerCase()] || key;
  await page.keyboard.press(resolved);
  if (resolved === 'Enter') {
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await page.waitForTimeout(1500);
  } else {
    await page.waitForTimeout(200);
  }
}

// Scroll: down / up / top / bottom.
async function scrollPage(direction = 'down') {
  const page = await ensureTaskPage();
  const dir = String(direction || 'down').toLowerCase();
  if (dir === 'down') await page.mouse.wheel(0, 700);
  else if (dir === 'up') await page.mouse.wheel(0, -700);
  else if (dir.includes('bottom')) await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  else await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(800);
}

// Wait for the user to finish a verification/CAPTCHA page in Chrome (never bypass it).
function isVerificationPage(url = '') {
  return /\/sorry(?:\/|$|\?)/i.test(String(url));
}

async function waitForVerification({ shouldStop = () => false, onWait = () => {}, timeoutMs = 180000 } = {}) {
  const page = session?.page;
  if (!page || page.isClosed() || !isVerificationPage(page.url())) return false;

  onWait();
  await page.bringToFront().catch(() => {});
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shouldStop()) return false;
    if (page.isClosed()) throw new Error('The browser tab was closed during verification.');
    if (!isVerificationPage(page.url())) {
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      await page.waitForTimeout(800);
      return true;
    }
    await page.waitForTimeout(500);
  }
  throw new Error('Timed out waiting for verification in Chrome. Complete it and try again.');
}

// Search: fill the site's search field and submit it.
async function searchWeb(query, site) {
  let page = await ensureTaskPage();
  const visited = page.url() !== 'about:blank';

  if (!visited) {
    await openWebsite(site || 'google');
    page = await ensureTaskPage();
  } else if (site) {
    const wanted = new URL(resolveUrl(site)).hostname.replace(/^www\./, '');
    const current = new URL(page.url()).hostname.replace(/^www\./, '');
    if (current !== wanted) {
      await openWebsite(site);
      page = await ensureTaskPage();
    }
  }
  await dismissConsent(page);

  let input = await findSearchInput(page);
  if (!input && !site) {
    // This page has no search box - fall back to Google.
    await openWebsite('google');
    page = await ensureTaskPage();
    input = await findSearchInput(page);
  }
  if (!input) {
    if (isVerificationPage(page.url())) {
      throw new Error('Google is asking for verification in Chrome. Complete it in the tab and try again.');
    }
    throw new Error(`Could not find a search box on ${page.url()}. Try "search for ${query} on google".`);
  }

  await input.click();
  await input.fill(query);
  await input.press('Enter');
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(2500);
}

// Open the Nth search result link.
async function openSearchResult(index) {
  let page = await ensureTaskPage();
  const { context } = session;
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
  // Some Google results open a new tab; don't wait for navigation on this page.
  await target.click({ noWaitAfter: true });
  await page.waitForTimeout(2500);

  const pages = context.pages();
  if (pages.length > pagesBefore) {
    session.page = pages[pages.length - 1];
    page = session.page;
    await page.bringToFront().catch(() => {});
  }
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(1500);
}

// Screenshot: capture the current page into screenshots/.
async function takeScreenshot() {
  const page = await ensureTaskPage();
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  await page.bringToFront().catch(() => {});
  await page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(1000);
  const file = `screenshot-${Date.now()}.png`;
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, file) });
  return file;
}

// Read page: extract the relevant visible text from the page.
async function readPageContent() {
  const page = await ensureTaskPage();
  await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
  return page.evaluate(() => {
    const normalize = (value) =>
      String(value || '')
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n\s*\n+/g, '\n\n')
        .trim();

    const roots = ['article', 'main', '[role="main"]', '#mw-content-text', '#content', 'body'];
    let root = document.body;
    for (const selector of roots) {
      const el = document.querySelector(selector);
      if (el && (el.innerText || '').trim().length > 200) {
        root = el;
        break;
      }
    }

    const rawText = normalize(root.innerText || root.textContent || '');
    const clone = root.cloneNode(true);
    clone
      .querySelectorAll(
        'script, style, noscript, svg, canvas, iframe, nav, header, footer, aside, form, button, template, [role="navigation"], [role="banner"], [role="contentinfo"], [role="dialog"], [aria-hidden="true"]'
      )
      .forEach((node) => node.remove());

    // Render offscreen briefly so innerText keeps paragraph/line breaks.
    const holder = document.createElement('div');
    holder.setAttribute('aria-hidden', 'true');
    holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;opacity:0;pointer-events:none;';
    holder.appendChild(clone);
    document.body.appendChild(holder);
    let text = normalize(holder.innerText || clone.textContent || '');
    holder.remove();

    // If stripping navigation/forms left almost nothing (e.g. a portal page),
    // keep the full visible text instead.
    if (text.length < 120 && rawText.length > text.length) text = rawText;

    const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
      .map((h) => (h.innerText || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 12);

    const limit = 6000;
    return {
      title: document.title || '',
      url: location.href,
      headings,
      text: text.slice(0, limit),
      truncated: text.length > limit,
    };
  });
}

// Navigate back: return to the previous page in history.
async function goBackPage() {
  const page = await ensureTaskPage();
  const response = await page.goBack({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null);
  if (!response) throw new Error('There is no previous page to go back to.');
  await page.waitForTimeout(800);
}

// Navigate forward: redo the last "back" navigation.
async function goForwardPage() {
  const page = await ensureTaskPage();
  const response = await page.goForward({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null);
  if (!response) throw new Error('There is no forward page to go to.');
  await page.waitForTimeout(800);
}

// List the open tabs (1-based index for the agent; flags for the Neo/app tab).
async function listTabs() {
  if (!session) return [];
  const pages = session.context.pages();
  return Promise.all(
    pages.map(async (p, i) => ({
      index: i + 1,
      current: p === session.page,
      app: p === session.appPage,
      title: (await p.title().catch(() => '')).slice(0, 80),
      url: p.url(),
    }))
  );
}

// Open a new tab beside the current one (reuses an empty task tab when possible).
async function openNewTab(url = null) {
  if (!session) throw new Error('Browser session is not started.');
  const { context } = session;
  let page = session.page;
  const blank = page && !page.isClosed() && page.url() === 'about:blank';
  if (!page || page.isClosed() || (url && !blank)) {
    page = await context.newPage();
  }
  session.page = page;
  await page.bringToFront().catch(() => {});
  if (url) {
    await page.goto(resolveUrl(url), { waitUntil: 'domcontentloaded', timeout: 60000 });
    await dismissConsent(page);
  }
  return page;
}

// Switch the active task tab by 1-based index.
async function switchTaskTab(index) {
  if (!session) throw new Error('Browser session is not started.');
  const pages = session.context.pages();
  const target = pages[Number(index) - 1];
  if (!target) throw new Error(`There is no tab #${index} (${pages.length} tab${pages.length === 1 ? '' : 's'} open).`);
  session.page = target;
  await target.bringToFront().catch(() => {});
  await target.waitForLoadState('domcontentloaded').catch(() => {});
}

// Close a tab by 1-based index; without an index closes only the task tab.
// The Neo tab is never closed from a task.
async function closeTabByIndex(index = null) {
  if (!session) throw new Error('Browser session is not started.');
  if (!index) return closeTaskTab();
  const pages = session.context.pages();
  const target = pages[Number(index) - 1];
  if (!target) throw new Error(`There is no tab #${index} (${pages.length} tab${pages.length === 1 ? '' : 's'} open).`);
  if (target === session.appPage) throw new Error('The Neo tab cannot be closed from a task. Use "close tab" for the task tab.');
  if (target === session.page) session.page = null;
  await target.close().catch(() => {});
}

async function waitFor(ms) {
  const page = await ensureTaskPage();
  await page.waitForTimeout(ms);
}

// Collect a few useful links from the current page for the AI's final answer.
async function getPageLinks(limit = 8) {
  if (!session || !session.page) return [];
  try {
    return await session.page.evaluate((max) => {
      const seen = new Set();
      const links = [];
      const noise = /support\.google\.com|accounts\.google\.com|policies\.google\.com|\/webhp|google\.com\/preferences|google\.com\/intl/i;
      const roots = ['#search', '#rso', 'main', 'article', '[role="main"]'];

      const collect = (anchors) => {
        for (const a of anchors) {
          let href;
          try {
            href = a.href;
          } catch {
            continue;
          }
          if (!/^https?:\/\//i.test(href) || seen.has(href) || noise.test(href)) continue;
          const text = (a.innerText || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 120);
          if (!text || text.length < 3) continue;
          seen.add(href);
          links.push({ text, href });
          if (links.length >= max) return;
        }
      };

      // Result links first, then any remaining page links.
      for (const selector of roots) {
        const root = document.querySelector(selector);
        if (root) collect(root.querySelectorAll('a[href]'));
        if (links.length >= max) break;
      }
      if (links.length < max) collect(document.querySelectorAll('a[href]'));
      return links;
    }, limit);
  } catch {
    return [];
  }
}

// Compact snapshot of visible interactive elements for the AI planner/replanner.
async function getPageSnapshot(maxElements = 40) {
  const page = session?.page;
  if (!page || page.isClosed() || page.url() === 'about:blank') {
    return { url: '', title: '', elements: [] };
  }
  try {
    const title = await page.title().catch(() => '');
    const elements = await page.evaluate((limit) => {
      const seen = new Set();
      const out = [];
      const nodes = document.querySelectorAll('a, button, input, textarea, select, [role="button"], [role="link"]');
      for (const el of nodes) {
        if (out.length >= limit) break;
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;

        const tag = el.tagName.toLowerCase();
        const role = tag === 'a' ? 'link' : (tag === 'input' || tag === 'textarea' || tag === 'select' ? 'input' : 'button');
        const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.getAttribute('title') || el.value || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60);
        if (!label) continue;
        const entry = `${role}: "${label}"`;
        if (seen.has(entry)) continue;
        seen.add(entry);
        out.push(entry);
      }
      return out;
    }, maxElements);
    return { url: page.url(), title, elements };
  } catch {
    return { url: page.url(), title: '', elements: [] };
  }
}

module.exports = {
  // session
  getBrowser,
  openApp,
  closeBrowser,
  getSession,
  ensureTaskPage,
  closeTaskTab,
  getPageInfo,
  // actions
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
  listTabs,
  openNewTab,
  switchTaskTab,
  closeTabByIndex,
  waitFor,
  getPageLinks,
  getPageSnapshot,
  isVerificationPage,
  waitForVerification,
  // shared
  resolveUrl,
  SCREENSHOTS_DIR,
  PROFILE_DIR,
  SITES,
  IN_USE,
};
