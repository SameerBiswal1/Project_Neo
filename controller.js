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
const CONFIG_FILE = path.join(__dirname, 'neo-ai-config.json'); // read-only here: chromeSandbox setting
const MAX_SCREENSHOTS = 30; // keep the newest N; older captures are pruned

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
  whatsapp: 'https://web.whatsapp.com',
  whatsappweb: 'https://web.whatsapp.com',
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
  '[role="searchbox"]',
  '[role="textbox"][aria-label*="search" i]',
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

// True when two URLs are the same page (ignoring trailing slash and hash).
// Following commands must continue on the already-open tab instead of
// reloading/restarting the page when it is already at the target URL.
function samePageUrl(a, b) {
  try {
    const norm = (value) => {
      const u = new URL(String(value || ''));
      const pathname = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
      return `${u.protocol}//${u.host.toLowerCase()}${pathname}${u.search}`;
    };
    return norm(a) === norm(b);
  } catch {
    return false;
  }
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

// Page snapshots label elements as `input: "Type a message"` / `button: "Send"`.
// Models copy that whole string back as a target, so strip the role prefix and
// quotes before matching the real field or button.
function normalizeTargetLabel(text) {
  let label = stripQuotes(text || '');
  label = label.replace(/^(?:input|textbox|text\s*box|searchbox|search\s*box|field|textarea|text\s*area|contenteditable|editable|button|link|tab|menu\s*item|list\s*item|listitem|row|option|checkbox|radio|switch)\s*:\s*/i, '');
  return stripQuotes(label).trim();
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

// Chrome's sandbox. Playwright adds `--no-sandbox` whenever its
// `chromiumSandbox` option is not `true`, which is what makes Chrome print
// "You are using an unsupported command-line flag: --no-sandbox" on every
// launch. Neo never set it, so it was always Playwright's default.
//
// Default: sandbox ON (the warning disappears). Set NEO_CHROME_SANDBOX=0 (or
// chromeSandbox:false in neo-ai-config.json) to go back to --no-sandbox —
// only needed for the occasional locked-down/CI machine where the sandbox
// prevents Chrome from starting.
function sandboxEnabled() {
  if (typeof process.env.NEO_CHROME_SANDBOX === 'string') {
    return !['0', 'false', 'no', 'off'].includes(process.env.NEO_CHROME_SANDBOX.trim().toLowerCase());
  }
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}; } catch { /* defaults */ }
  return saved.chromeSandbox !== false;
}

function rememberSandboxDisabled() {
  try {
    const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {};
    if (saved.chromeSandbox === false) return;
    saved.chromeSandbox = false;
    fs.writeFileSync(CONFIG_FILE, `${JSON.stringify(saved, null, 2)}\n`);
  } catch {
    // Remembering is a convenience; never fail a launch over it.
  }
}

// "Stealth" flag that makes Chrome's automation-Controlled blink flag look
// untouched by CDP. It is ALSO an unsupported command-line flag, so Chrome
// prints its own banner for it — the warning simply moved from --no-sandbox to
// this one once the sandbox came back on.
//
// Default: OFF (no banner, no picker when the user is signed into Chrome).
// Set NEO_CHROME_STEALTH=1 (or chromeStealth:true in neo-ai-config.json) to
// turn it back on if a site starts serving CAPTCHAs / bot checks.
function stealthEnabled() {
  if (typeof process.env.NEO_CHROME_STEALTH === 'string') {
    return !['0', 'false', 'no', 'off'].includes(process.env.NEO_CHROME_STEALTH.trim().toLowerCase());
  }
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}; } catch { /* defaults */ }
  return saved.chromeStealth === true;
}

// Chrome launch options shared by the normal path and the sandbox fallback.
function launchOptions({ sandbox, stealth }) {
  return {
    channel: 'chrome',
    headless: false,
    viewport: null,
    // true keeps Chrome's sandbox (no --no-sandbox banner).
    chromiumSandbox: sandbox,
    // Drops Playwright's "Chrome is being controlled by automated test
    // software" infobar. Hidden by default args, not by an extra flag, so it
    // does not trigger the unsupported-flag banner.
    ignoreDefaultArgs: ['--enable-automation'],
    // WhatsApp calls need mic/camera without a permission bubble blocking
    // the task tab; grant them to Neo's own persistent profile only.
    permissions: ['microphone', 'camera'],
    args: stealth ? ['--disable-blink-features=AutomationControlled'] : undefined,
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Windows can report "browser has been closed" while antivirus/Defender scans
// the freshly written profile, so a few retries with backoff. A genuinely
// incompatible sandbox surfaces as an immediate exit on every attempt.
async function launchWithRetries(options, attempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await chromium.launchPersistentContext(PROFILE_DIR, options);
    } catch (error) {
      lastError = error;
      if (!/has been closed|Target page, context or browser has been closed/i.test(error.message)) throw error;
      if (attempt < attempts) await sleep(1500 * attempt);
    }
  }
  throw lastError;
}

async function launchBrowser(appUrl) {
  // A persistent profile keeps site logins; the behaviour below is what keeps
  // Google from showing its CAPTCHA page:
  //   - ignoreDefaultArgs drops --enable-automation (playwright's infobar) but
  //     Playwright still sets the WebDriver-like markers through CDP;
  //   - the stealth flag is optional now (on: fewer bot checks, extra banner).
  // channel: 'chrome' uses the Chrome installed on this PC; headless: false keeps it visible.
  const useSandbox = sandboxEnabled();
  const useStealth = stealthEnabled();
  const context = await launchWithRetries(launchOptions({ sandbox: useSandbox, stealth: useStealth })).catch(async (error) => {
    if (!useSandbox) throw error;
    // Don't leave the user with a dead app: if Chrome truly cannot run with
    // the sandbox here, fall back once and say why.
    console.log(`Chrome could not start with the sandbox enabled (${error.message}). Retrying with --no-sandbox and remembering that choice.`);
    rememberSandboxDisabled();
    return launchWithRetries(launchOptions({ sandbox: false, stealth: useStealth }));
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

  session = { context, appPage, page, taskTabClosedByUser: false };
  if (page && page !== appPage) watchTaskPage(page);
  context.on('close', () => {
    if (session && session.context === context) session = null;
  });
  return session;
}

// Origin (scheme://host:port) of a URL, or '' if unparseable. Used to recognise
// the Neo app tab robustly even after redirects / HMR reloads change its path.
function originOf(url) {
  try {
    const u = new URL(String(url || ''));
    return `${u.protocol}//${u.host}`;
  } catch {
    return '';
  }
}

// True when `page` is the Neo app tab, either by identity or by origin match.
// This is the guard that stops automation from ever running on the chat UI.
function isAppPage(page) {
  if (!page || !session) return false;
  if (page === session.appPage) return true;
  const appOrigin = originOf(session.appPage ? safeUrl(session.appPage) : process.env.NEO_APP_URL);
  if (!appOrigin) return false;
  return originOf(safeUrl(page)) === appOrigin;
}

function safeUrl(page) {
  try {
    return page.url();
  } catch {
    return '';
  }
}

// Re-identify the app tab among live pages (identity lost after a reload/close).
function resolveAppPage(appUrl = null) {
  if (!session) return null;
  const pages = session.context.pages().filter((p) => !p.isClosed());
  if (session.appPage && pages.includes(session.appPage)) return session.appPage;
  const target = originOf(appUrl || process.env.NEO_APP_URL);
  session.appPage =
    pages.find((p) => originOf(safeUrl(p)) === target) ||
    (!target ? pages[0] : null) ||
    null;
  return session.appPage;
}

// Watch a task page so that when the USER closes it by hand we drop focus back
// to the Neo app tab instead of silently spawning a new task tab later.
// (Our own closeTaskTab()/closeTabByIndex() detach first, so they don't trip it.)
function watchTaskPage(page) {
  if (!session || !page) return;
  page.on('close', () => {
    if (!session || session.page !== page) return;
    // The user closed the tab we were tracking. Forget it and bring Neo forward
    // so the next action/status check does not yank them onto a fresh task tab.
    session.page = null;
    session.taskTabClosedByUser = true;
    if (session.appPage && !session.appPage.isClosed()) {
      session.appPage.bringToFront().catch(() => {});
    }
  });
}

// Reuses the already-open Neo browser window if there is one (the user may have closed it).
async function getBrowser(appUrl = null) {
  if (session) {
    try {
      const pages = session.context.pages();
      if (session.page && !pages.includes(session.page)) session.page = null;
      // A task page that has become the app tab is invalid — never track it.
      if (session.page && session.page === session.appPage) session.page = null;
      resolveAppPage(appUrl);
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

// Open a task tab without activating it. A plain newPage() selects the new tab
// in headed Chrome, which would pull the screen off the Neo tab as soon as a
// command is sent. Playwright's background option opens it beside Neo while
// keeping Neo in front; hand focus back manually if that option is unavailable.
async function openBackgroundPage(context, appPage) {
  try {
    return await context.newPage({ background: true })
  } catch {
    const page = await context.newPage()
    if (appPage && !appPage.isClosed() && appPage !== page) {
      await appPage.bringToFront().catch(() => {})
    }
    return page
  }
}

// Returns the task page, opening a new tab beside the Neo tab when needed.
// `startNew: true` is used at the START of a run: it reuses an existing task tab
// if one is open, otherwise opens one in the background while Neo stays in
// front. Without startNew, we refuse to hijack the view — if the user closed
// the task tab we stay on the Neo app tab and only reopen a tab once they start
// a new task.
async function ensureTaskPage({ startNew = false } = {}) {
  if (!session) throw new Error('Browser session is not started.');
  const { context } = session;
  const pages = context.pages();
  if (session.page && !pages.includes(session.page)) session.page = null;
  resolveAppPage(); // keep a reliable handle on the Neo tab

  // If there is no task tab and the user closed the last one, do NOT silently
  // open a new one or operate on the Neo app tab. Actions throw here (so they
  // can never run against the chat UI); a fresh run calls startTaskTab() instead.
  if (!session.page && session.taskTabClosedByUser && !startNew) {
    throw new Error('The task tab was closed. Start a new task to continue.');
  }

  if (!session.page) {
    // Re-adopt a live tab that is NOT the app tab, otherwise open a fresh one.
    // Never let the task page alias the Neo app tab (that would run automation
    // on the chat UI).
    const spare = pages.find((p) => p !== session.appPage && !isAppPage(p));
    session.page = spare || await openBackgroundPage(context, session.appPage);
    watchTaskPage(session.page);
    session.taskTabClosedByUser = false;
  }
  // IMPORTANT: do NOT bring the task tab to the front on ordinary actions.
  // The task runs in the background so the user can stay on the Neo tab while
  // it clicks/types. Focus is only taken when the task tab is created by a
  // brand-new run (startTaskTab) or when there is no Neo tab to protect.
  if (!session.appPage) {
    await session.page.bringToFront().catch(() => {});
  }
  // Final hard guard: the task page must never be the Neo app tab.
  if (session.page === session.appPage || isAppPage(session.page)) {
    session.page = await openBackgroundPage(context, session.appPage);
    watchTaskPage(session.page);
  }
  return session.page;
}

// Called once at the start of a run. Ensures the task tab exists WITHOUT
// stealing focus from the Neo tab, so a running task never yanks the user off
// the chat view. Playwright drives the target tab over CDP regardless of which
// tab is visually in front (verified: background clicks/navigations work), so
// the task runs behind Neo and the user stays where they are.
async function startTaskTab() {
  return ensureTaskPage({ startNew: true });
}

// Open a brand-new task tab and make it the active task page, leaving any
// previous task tab(s) open in their finished state. Used by multi-command
// runs so each pasted task gets its own tab instead of navigating away the
// previous task's result. Returns null when no browser session exists yet.
async function openNewTaskTab() {
  if (!session) return null;
  resolveAppPage();
  const page = await openBackgroundPage(session.context, session.appPage);
  session.page = page;
  session.taskTabClosedByUser = false;
  watchTaskPage(page);
  return page;
}

// True when the user closed the task tab by hand and no new run has started.
// The engine polls this alongside shouldStop() so a mid-run tab close becomes a
// clean stop instead of an error surfaced from a failed action.
function isTaskTabClosed() {
  return Boolean(session && session.taskTabClosedByUser && !session.page);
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

// Most recent live page that is not the Neo app tab (recovers if the page we
// were tracking got closed, e.g. when a link opened and closed its own tab).
function currentTaskPage() {
  if (!session) return null;
  const pages = session.context.pages().filter((p) => !p.isClosed());
  if (session.page && !session.page.isClosed() && pages.includes(session.page) && !isAppPage(session.page)) {
    return session.page;
  }
  // Never fall back to the Neo app tab.
  const next = pages.find((p) => p !== session.appPage && !isAppPage(p)) || null;
  if (next) session.page = next;
  return next;
}

async function getPageInfo() {
  const page = currentTaskPage();
  if (!page) return { title: '', url: '' };
  try {
    return { title: await page.title(), url: page.url() };
  } catch {
    let url = '';
    try {
      url = page.url();
    } catch {
      // Page vanished between checks.
    }
    return { title: '', url };
  }
}

async function dismissConsent(page) {
  const button = page.getByRole('button', { name: /^(?:accept all|reject all|i agree|accept|agree)$/i }).first();
  try {
    await button.waitFor({ state: 'visible', timeout: 600 });
    await button.click();
    await page.waitForLoadState('domcontentloaded').catch(() => {});
  } catch {
    // No consent dialog.
  }
}

async function findSearchInput(page, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  do {
    for (const selector of SEARCH_INPUTS) {
      const input = page.locator(selector).first();
      try {
        await input.waitFor({ state: 'visible', timeout: 300 });
        return input;
      } catch {
        // Try the next selector.
      }
    }
  } while (Date.now() < deadline);
  return null;
}

// ---------- Reusable controller actions ----------

// Open website: navigate the task page to a URL or site name.
async function openWebsite(target) {
  const page = await ensureTaskPage();
  const url = resolveUrl(target);
  // Already on this exact page (e.g. a follow-up command on the same tab):
  // keep the current page/scroll/video instead of reloading it.
  if (page.url() !== 'about:blank' && samePageUrl(page.url(), url)) return;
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
  let label = normalizeTargetLabel(text);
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
    page.getByRole('listitem', { name: re }),
    page.locator('[data-testid^="list-item"]').filter({ hasText: re }),
    page.locator('[role="listitem"], [role="option"], [role="row"]').filter({ hasText: re }),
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
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(900);
  const pages = context.pages();
  if (pages.length > pagesBefore) {
    const opened = [...pages].reverse().find((p) => p !== session.appPage && !isAppPage(p));
    if (opened) {
      session.page = opened;
      watchTaskPage(session.page);
      // Adopt the new tab WITHOUT bringing it forward — keep the user on Neo.
      await session.page.waitForLoadState('domcontentloaded').catch(() => {});
    }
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
  const raw = normalizeTargetLabel(target || '');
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
    const attrValue = cleaned.replace(/["\\]/g, '\\$&');
    const candidates = [
      page.getByLabel(re),
      page.getByPlaceholder(re),
      page.getByRole('textbox', { name: re }),
      page.getByRole('searchbox', { name: re }),
      page.locator(`[aria-label*="${attrValue}" i], [placeholder*="${attrValue}" i], [title*="${attrValue}" i]`),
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
    await page.waitForTimeout(900);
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
    await page.waitForTimeout(1200);
  } else {
    await page.waitForTimeout(200);
  }
}

// Calculator widget (calculator.net home page): its display is not an
// editable field, so typing into it does nothing. Click the actual calc
// buttons for each token, press equals, and read back the display value.
const CALC_LABELS = { '*': ['×', '*'], '/': ['/', '÷'], '-': ['–', '-', '−'], '+': ['+'], '=': ['='], '.': ['.'], '%': ['%'], '(': ['('], ')': [')'] };

function calcOnclickSelector(token) {
  if (/^\d$/.test(token)) return `span[onclick="r(${token})"]`;
  const arg = token === '%' ? 'pc' : token;
  return `span[onclick="r('${arg}')"]`;
}

async function clickCalcButton(page, token) {
  const labels = CALC_LABELS[token] || [token];
  const candidates = [page.locator(calcOnclickSelector(token))];
  for (const label of labels) {
    const esc = label.replace(/["\\]/g, '\\$&');
    candidates.push(
      page.locator('span').filter({ hasText: new RegExp(`^\\s*${escapeRegExp(label)}\\s*$`) }),
      page.locator(`input[type="button"][value="${esc}"], input[type="submit"][value="${esc}"]`),
      page.locator(`button[value="${esc}"], button[aria-label="${esc}"]`),
      page.getByRole('button', { name: new RegExp(`^${escapeRegExp(label)}$`) }),
    );
  }
  for (const locator of candidates) {
    const found = await firstVisible(locator, 6);
    if (!found) continue;
    await found.click({ timeout: 4000 });
    await page.waitForTimeout(200);
    return;
  }
  throw new Error(`Could not find the calculator button "${token}".`);
}

async function calculateOnPage(expression) {
  const page = await ensureTaskPage();
  const tokens = String(expression || '').match(/\d+\.?\d*|\.\d+|[+\-*/%()]/g) || [];
  if (!tokens.length) throw new Error('No calculator expression was provided.');
  // Clear any previous result so consecutive calculations don't append.
  for (const clearLabel of ['C', 'CE']) {
    try { await clickCalcButton(page, clearLabel); break; } catch { /* try next clear label */ }
  }
  for (const token of tokens) {
    if (/^\d/.test(token) || token.startsWith('.')) {
      for (const ch of token) {
        // eslint-disable-next-line no-await-in-loop
        await clickCalcButton(page, ch);
      }
    } else {
      // eslint-disable-next-line no-await-in-loop
      await clickCalcButton(page, token);
    }
  }
  await clickCalcButton(page, '=');
  await page.waitForTimeout(700);
  const display = await page.evaluate(() => {
    const out = document.querySelector('#sciOutPut');
    if (out) {
      const lines = (out.innerText || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const numeric = [...lines].reverse().find((v) => /^-?[\d,]*\.?\d+$/.test(v.replace(/,/g, '')));
      if (numeric) return numeric;
      if (lines.length) return lines[lines.length - 1];
    }
    const byId = document.querySelector('#calci, input[name="calci"], input[id*="calc" i]');
    if (byId && 'value' in byId && String(byId.value).trim()) return String(byId.value).trim();
    const readOnly = [...document.querySelectorAll('input[readonly], input[readOnly]')]
      .map((el) => String(el.value || '').trim()).find((v) => v && /^-?[\d,]*\.?\d+$/.test(v.replace(/,/g, '')));
    if (readOnly) return readOnly;
    const labelled = [...document.querySelectorAll('[class*="calc" i]')]
      .map((el) => (el.value || el.textContent || '').trim()).find((v) => v && /^-?[\d,]*\.?\d+$/.test(v.replace(/,/g, '')));
    return labelled || '';
  }).catch(() => '');
  return display;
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

  // A search must land on the site the user named. Without this, omitting
  // "site" silently reused whichever tab was focused: "Search YouTube for X"
  // searched on Wikipedia because that tab happened to be current. Only a
  // truly unknown target (no site given, blank tab) falls back to Google.
  const target = site || 'google';

  if (!visited) {
    await openWebsite(target);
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

  let pageHost = '';
  try { pageHost = new URL(page.url()).hostname.toLowerCase().replace(/^www\./, ''); } catch { /* ignore */ }
  // On WhatsApp the field may be collapsed behind a chat; poll briefly first,
  // then reveal via New chat below instead of waiting out the full timeout.
  let input = await findSearchInput(page, pageHost === 'web.whatsapp.com' ? 3000 : 12000);
  if (!input && pageHost === 'web.whatsapp.com') {
    const reveal = await firstVisible(page.getByRole('button', { name: /^new chat$/i }), 4)
      || await firstVisible(page.locator('[aria-label="New chat" i], [title="New chat" i]'), 4);
    if (reveal) {
      await reveal.click({ timeout: 4000 }).catch(() => {});
      await page.waitForTimeout(1000);
      input = await findSearchInput(page, 8000);
    }
  }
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
  await page.keyboard.press('Enter');
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(1300);
}

// Open the WhatsApp chat whose row title starts with the given name (or
// contains it). Chat rows are plain divs, not buttons/links, so clickElement
// cannot find them by accessible name. Polls briefly because the filtered
// list updates asynchronously after a search.
async function clickChatByName(name) {
  const page = await ensureTaskPage();
  const label = normalizeTargetLabel(name);
  if (!label) throw new Error('No chat name was provided.');
  const rowText = new RegExp(`^${escapeRegExp(label)}($|\\s)`, 'i');
  const textRe = new RegExp(escapeRegExp(label), 'i');
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const candidates = [
      page.locator('[data-testid^="list-item"]').filter({ hasText: rowText }),
      page.locator('[role="listitem"], [role="option"], [role="row"]').filter({ hasText: rowText }),
      page.getByText(textRe, { exact: false }),
    ];
    for (const locator of candidates) {
      const found = await firstVisible(locator, 10);
      if (!found) continue;
      await found.scrollIntoViewIfNeeded().catch(() => {});
      await found.click({ timeout: 5000 });
      await page.waitForTimeout(2500);
      return;
    }
    await page.waitForTimeout(600);
  }
  throw new Error(`Could not find a WhatsApp chat matching "${label}".`);
}

// True when the sent text is visible in the conversation and the message
// editor no longer holds it (Enter sent it instead of leaving it typed).
async function verifyWhatsAppMessageSent(text) {
  const page = currentTaskPage();
  if (!page) return false;
  try {
    return await page.evaluate((msg) => {
      const editor = document.querySelector('[aria-label^="Type a message" i], [contenteditable="true"][data-tab="10"]');
      const editorText = editor ? (editor.innerText || '').trim() : '';
      const inPage = (document.body.innerText || '').includes(msg);
      return Boolean(msg) && inPage && editorText !== msg;
    }, String(text || ''));
  } catch {
    return false;
  }
}

// Click the WhatsApp voice/video call button in the open chat header.
async function clickWhatsAppCallButton(kind = 'voice') {
  const page = await ensureTaskPage();
  const label = kind === 'video' ? 'Video call' : 'Voice call';
  const re = new RegExp(label, 'i');
  const candidates = [
    page.getByRole('button', { name: re }),
    page.locator(`[aria-label="${label}" i], [title="${label}" i]`),
  ];
  for (const locator of candidates) {
    const found = await firstVisible(locator, 6);
    if (!found) continue;
    await found.click({ timeout: 6000 });
    await page.waitForTimeout(3000);
    return label;
  }
  throw new Error(`Could not find the "${label}" button in the open WhatsApp chat.`);
}

// True when a WhatsApp call UI is up: an End-call/Mute control or a
// calling/ringing label is present after clicking the call button.
async function verifyWhatsAppCallStarted() {
  const page = currentTaskPage();
  if (!page) return false;
  try {
    return await page.evaluate(() => {
      const labelled = [...document.querySelectorAll('[aria-label], [title]')]
        .map((el) => `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.toLowerCase())
        .join(' ');
      if (/end call|hang up|mute|unmute/.test(labelled)) return true;
      const text = (document.body.innerText || '').toLowerCase();
      return /calling|ringing|connecting/.test(text);
    });
  } catch {
    return false;
  }
}

// Open the Nth search result link.
async function openSearchResult(index) {
  let page = await ensureTaskPage();
  const { context } = session;
  let target = null;
  for (const selector of RESULT_SELECTORS) {
    // Skip selectors with no matches immediately; waiting 3s on each of the
    // non-matching site selectors (e.g. Google/Bing/DuckDuckGo before the
    // YouTube one) added ~9s to every YouTube open-result step.
    const locator = page.locator(selector);
    if ((await locator.count().catch(() => 0)) === 0) continue;
    const candidate = locator.nth(index - 1);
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
  await page.waitForTimeout(1000);

  const pages = context.pages();
  if (pages.length > pagesBefore) {
    const opened = [...pages].reverse().find((p) => p !== session.appPage && !isAppPage(p));
    if (opened) {
      session.page = opened;
      page = session.page;
      watchTaskPage(session.page);
      // Adopt the new tab WITHOUT bringing it forward — keep the user on Neo.
    }
  }
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(800);
}

// Open the first search result whose title contains every keyword
// (all lowercase). Used when the user asked for a specific kind of video
// ("play the trailer"): result #1/#2 by position are often breakdown or
// reaction videos, so position alone picks the wrong video. Polls briefly
// while results render. Returns { matchedText, title, url } of the opened page.
async function openResultByTitleKeywords(keywords) {
  let page = await ensureTaskPage();
  const { context } = session;
  const wanted = (Array.isArray(keywords) ? keywords : [keywords])
    .map((k) => String(k || '').toLowerCase().trim()).filter(Boolean);
  if (!wanted.length) throw new Error('No title keywords were provided.');
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    for (const selector of RESULT_SELECTORS) {
      const locator = page.locator(selector);
      const count = await locator.count().catch(() => 0);
      for (let i = 0; i < Math.min(count, 12); i++) {
        const candidate = locator.nth(i);
        if (!(await candidate.isVisible().catch(() => false))) continue;
        const text = ((await candidate.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
        const haystack = text.toLowerCase();
        if (!wanted.every((k) => haystack.includes(k))) continue;
        const pagesBefore = context.pages().length;
        await candidate.scrollIntoViewIfNeeded().catch(() => {});
        await candidate.click({ noWaitAfter: true, timeout: 8000 });
        await page.waitForTimeout(2500);
        const pages = context.pages();
        if (pages.length > pagesBefore) {
          const opened = [...pages].reverse().find((p) => p !== session.appPage && !isAppPage(p));
          if (opened) {
            session.page = opened;
            page = session.page;
            watchTaskPage(session.page);
          }
        }
        await page.waitForLoadState('domcontentloaded').catch(() => {});
        await page.waitForTimeout(1500);
        return { matchedText: text.slice(0, 200), title: await page.title().catch(() => ''), url: page.url() };
      }
    }
    await page.waitForTimeout(700);
  }
  throw new Error(`Could not find a search result containing "${wanted.join(' ')}" on ${String(page.url()).split('?')[0]}.`);
}

// Extract the visible search results on the current page as structured items.
// Used to remember what a search found so follow-ups ("open the second one",
// "compare the first two", "make it five instead") work without re-searching.
// Best-effort: returns [] when no task page/session is available.
async function extractSearchResults(limit = 10) {
  const page = currentTaskPage();
  if (!page) return [];
  try {
    const maxItems = Math.max(1, Math.min(Number(limit) || 10, 20));
    return await page.evaluate((max) => {
      const results = [];
      const seen = new Set();
      const add = (title, url, snippet = '') => {
        const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim();
        const cleanUrl = String(url || '').trim();
        if (!cleanTitle || cleanTitle.length < 3) return;
        if (!/^https?:\/\//i.test(cleanUrl) || seen.has(cleanUrl)) return;
        if (results.length >= max) return;
        seen.add(cleanUrl);
        results.push({
          index: results.length + 1,
          title: cleanTitle.slice(0, 180),
          url: cleanUrl.slice(0, 600),
          ...(snippet ? { snippet: String(snippet).replace(/\s+/g, ' ').trim().slice(0, 220) } : {}),
        });
      };

      const host = location.hostname.toLowerCase();

      if (host.includes('youtube.com')) {
        document.querySelectorAll('ytd-video-renderer, ytd-rich-item-renderer').forEach((card) => {
          if (results.length >= max) return;
          const a = card.querySelector('a#video-title, a#video-title-link');
          if (!a) return;
          const title = a.textContent || a.getAttribute('title') || '';
          const channel = card.querySelector('#channel-name')?.textContent || '';
          add(title, a.href || '', channel ? `Channel: ${channel.trim()}` : '');
        });
      }

      if (results.length === 0 && host.includes('duckduckgo.com')) {
        document.querySelectorAll('article[data-testid="result"], .result, [data-nrn="result"]').forEach((card) => {
          if (results.length >= max) return;
          const a = card.querySelector('h2 a, a[data-testid="result-title-a"]');
          if (!a) return;
          const snippet = card.querySelector('[data-result="snippet"], .result__snippet')?.textContent || '';
          add(a.textContent || '', a.href || '', snippet);
        });
      }

      if (results.length === 0 && host.includes('google.')) {
        document.querySelectorAll('#search a h3, #rso a h3').forEach((h3) => {
          if (results.length >= max) return;
          const a = h3.closest('a');
          if (!a) return;
          const card = h3.closest('div.g, div[data-hveid]');
          const snippet = card?.querySelector('div[data-sncf], .VwiC3b')?.textContent || '';
          add(h3.textContent || '', a.href || '', snippet);
        });
      }

      if (results.length === 0 && host.includes('github.com')) {
        document.querySelectorAll('[data-testid="results-list"] a, .repo-list-item a').forEach((a) => {
          if (results.length >= max) return;
          if (!a.href || !a.href.includes('github.com/')) return;
          add(a.textContent || '', a.href, '');
        });
      }

      if (results.length === 0 && host.includes('wikipedia.org')) {
        document.querySelectorAll('#search-results .mw-search-result-heading a, .mw-search-result-heading a').forEach((a) => {
          if (results.length >= max) return;
          const card = a.closest('.mw-search-result, li');
          const snippet = card?.querySelector('.searchresult, .mw-search-result-data')?.textContent || '';
          add(a.textContent || '', a.href || '', snippet);
        });
      }

      if (results.length === 0 && host.includes('bing.com')) {
        document.querySelectorAll('#b_results h2 a, #b_results li.b_algo h2 a').forEach((a) => {
          if (results.length >= max) return;
          const card = a.closest('li.b_algo');
          const snippet = card?.querySelector('.b_caption p')?.textContent || '';
          add(a.textContent || '', a.href || '', snippet);
        });
      }

      // Generic headings/links fallback.
      if (results.length === 0) {
        document.querySelectorAll('main h2 a, main h3 a, article h2 a, h2 a, h3 a').forEach((a) => {
          if (results.length >= max) return;
          add(a.textContent || '', a.href || '', '');
        });
      }

      return results;
    }, maxItems);
  } catch {
    return [];
  }
}

// Screenshot: capture the current page into screenshots/.
async function takeScreenshot() {
  const page = await ensureTaskPage();
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  // No bringToFront: capture the background tab without stealing focus.
  await page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(1000);
  const file = `screenshot-${Date.now()}.png`;
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, file) });
  pruneScreenshots();
  return file;
}

// Keep the screenshots directory bounded: delete all but the newest
// MAX_SCREENSHOTS. Best-effort — never throw into a run.
function pruneScreenshots() {
  try {
    const files = fs.readdirSync(SCREENSHOTS_DIR)
      .filter((f) => /^screenshot-\d+\.png$/.test(f))
      .map((f) => ({ f, n: Number(f.match(/\d+/)[0]) }))
      .sort((a, b) => b.n - a.n);
    for (const { f } of files.slice(MAX_SCREENSHOTS)) {
      fs.unlinkSync(path.join(SCREENSHOTS_DIR, f));
    }
  } catch {
    // Pruning is housekeeping only.
  }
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
    page = await openBackgroundPage(context, session.appPage);
  }
  session.page = page;
  watchTaskPage(page);
  // Background tab: do not steal focus from Neo.
  if (!session.appPage) await page.bringToFront().catch(() => {});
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
  if (target === session.appPage || isAppPage(target)) {
    throw new Error(`Tab #${index} is the Neo app tab and cannot be used as a task tab.`);
  }
  session.page = target;
  watchTaskPage(target);
  // Switching the tracked tab stays in the background to keep the user on Neo.
  if (!session.appPage) await target.bringToFront().catch(() => {});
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
  const page = currentTaskPage();
  if (!page || page.url() === 'about:blank') {
    return { url: '', title: '', elements: [] };
  }
  try {
    const title = await page.title().catch(() => '');
    const elements = await page.evaluate((limit) => {
      const seen = new Set();
      const fields = [];
      const controls = [];
      const nodes = document.querySelectorAll('a, button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [contenteditable="true"], [data-testid^="list-item"], [role="option"]');
      for (const el of nodes) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;

        const tag = el.tagName.toLowerCase();
        const roleAttr = (el.getAttribute('role') || '').toLowerCase();
        const editable = el.isContentEditable || roleAttr === 'textbox' || roleAttr === 'searchbox' || tag === 'input' || tag === 'textarea' || tag === 'select';
        const role = tag === 'a' ? 'link' : (editable ? 'input' : 'button');
        const named = el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
        const isRow = el.matches('[data-testid^="list-item"], [role="option"], [role="row"]');
        const rowTitle = isRow ? (el.innerText || '').split('\n').map((part) => part.trim()).find(Boolean) || '' : '';
        const label = (named || (isRow ? rowTitle : el.innerText) || el.getAttribute('title') || el.value || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60);
        if (!label) continue;
        const entry = `${role}: "${label}"`;
        if (seen.has(entry)) continue;
        seen.add(entry);
        (editable ? fields : controls).push(entry);
      }
      return [...fields, ...controls].slice(0, limit);
    }, maxElements);
    return { url: page.url(), title, elements };
  } catch {
    return { url: page.url(), title: '', elements: [] };
  }
}

// ---- Live preview (CDP screencast) --------------------------------------
// Streams JPEG frames of the CURRENT TASK TAB (never the Neo app tab) as the
// page changes. One screencast per process; it is (re)bound to whichever task
// tab is active. Frames arrive as { data(base64 JPEG), url, ts }.
let screencast = null; // { page, cdp, onFrame, rebind }

// The tab the live preview mirrors. Independent from the automation target
// (session.page): the user can preview any open task tab without hijacking
// the running task. Null means "follow the automation tab".
let previewSelectedPage = null;
const previewReloadAt = new WeakMap();

function previewTargetPage() {
  if (!session) return null;
  try { resolveAppPage(); } catch { /* ignore */ }
  const pages = taskTabPages();
  if (previewSelectedPage && !previewSelectedPage.isClosed() && pages.includes(previewSelectedPage)) {
    return previewSelectedPage;
  }
  previewSelectedPage = null;
  if (session.page && !session.page.isClosed() && pages.includes(session.page) && !isAppPage(session.page)) {
    return session.page;
  }
  // If the tracked tab was closed while other task tabs remain, preview one of
  // them instead of leaving the panel on the closed tab's last frame.
  return pages[0] || null;
}

function taskTabPages() {
  if (!session) return [];
  try { resolveAppPage(); } catch { /* ignore */ }
  return session.context.pages().filter((p) => !p.isClosed() && p !== session.appPage && !isAppPage(p));
}

async function getPreviewTabs() {
  const pages = taskTabPages();
  const previewPage = previewTargetPage();
  return Promise.all(pages.map(async (p, i) => ({
    index: i + 1,
    title: ((await p.title().catch(() => '')) || p.url()).slice(0, 80),
    url: p.url(),
    isTaskPage: p === session.page,
    isPreview: p === previewPage,
  })));
}

// Select which tab the live preview mirrors: {index} 1-based among task
// tabs, {delta} to cycle, or {follow:true} to mirror the automation tab again.
async function setPreviewTab(body = {}) {
  const pages = taskTabPages();
  if (!pages.length) throw new Error('No browser tabs are open yet. Run a task first.');
  if (body.follow) {
    previewSelectedPage = null;
  } else if (Number(body.delta)) {
    const current = previewTargetPage();
    const at = Math.max(0, pages.indexOf(current));
    previewSelectedPage = pages[(at + Number(body.delta) + pages.length) % pages.length];
  } else {
    const target = pages[Number(body.index) - 1];
    if (!target) throw new Error(`There is no preview tab #${body.index} (${pages.length} open).`);
    previewSelectedPage = target;
  }
  await rebindScreencastNow().catch(() => {});
  return getPreviewTabs();
}

// Screenshot one specific tab for the live panel. Screencast frames can stop
// flowing for background tabs (headed Chrome throttles them), but a CDP
// screenshot works on any tab — this is the reliable fallback per tab.
async function takePreviewScreenshot(index) {
  const pages = taskTabPages();
  let page = index ? pages[Number(index) - 1] || null : null;
  if (!page) page = previewTargetPage();
  if (!page || page.isClosed()) throw new Error('No browser tab to preview yet.');
  await page.waitForLoadState('load', { timeout: 5000 }).catch(() => {});
  // A background YouTube tab left idle often lands on its "Something went
  // wrong" player error. Reload it once (throttled, and never the tab the
  // running task is using) so the preview shows the recovered video.
  try {
    const text = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
    if (page !== session.page && /something went wrong/i.test(text) && /youtube\.(com|be)\//i.test(page.url())) {
      const now = Date.now();
      if (now - (previewReloadAt.get(page) || 0) > 60000) {
        previewReloadAt.set(page, now);
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(1500);
      }
    }
  } catch { /* screenshot below still captures whatever state the page is in */ }
  const buffer = await page.screenshot({ type: 'jpeg', quality: 55 });
  return {
    data: buffer.toString('base64'),
    url: page.url(),
    title: await page.title().catch(() => ''),
    index: pages.indexOf(page) + 1,
  };
}

async function bindScreencastTo(page, onFrame, quality = 55, onPageClosed = null) {
  if (!page || page.isClosed()) return null;
  const context = page.context();
  const cdp = await context.newCDPSession(page);
  let ok = false;
  const stream = { page, cdp, onFrame, quality, onPageClosed };
  cdp.on('Page.screencastFrame', async ({ data, sessionId }) => {
    try { await cdp.send('Page.screencastFrameAck', { sessionId }); } catch { /* ignore */ }
    if (ok && typeof stream.onFrame === 'function') {
      try { stream.onFrame({ data, url: safeUrl(page), ts: Date.now() }); } catch { /* listener errors never break streaming */ }
    }
  });
  // If the user (or a task) closes the previewed tab, drop the dead stream and
  // tell the server right away so the UI clears its last frame.
  page.once('close', () => {
    if (screencast !== stream) return;
    stopPreview().catch(() => {});
    if (typeof stream.onPageClosed === 'function') {
      try { stream.onPageClosed(); } catch { /* cleanup callbacks never break close */ }
    }
  });
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality,
    maxWidth: 1280,
    maxHeight: 800,
    everyNthFrame: 1,
  }).catch(() => {});
  ok = true;
  return stream;
}

// Start (or reuse) the live screencast of the current task tab.
async function startPreview(onFrame, { quality = 55, onPageClosed = null } = {}) {
  if (!session) return false;
  try { resolveAppPage(); } catch { /* ignore */ }
  // Only stream an existing task tab — do not spawn one just for preview.
  const page = previewTargetPage();
  if (!page || page.isClosed() || isAppPage(page)) {
    await stopPreview();
    return false; // never stream the chat UI
  }

  // Reuse an existing stream if it is already bound to this same page.
  if (screencast && screencast.page === page && !screencast.page.isClosed()) {
    screencast.onFrame = onFrame;
    screencast.onPageClosed = onPageClosed;
    return true;
  }

  await stopPreview();
  try {
    screencast = await bindScreencastTo(page, onFrame, quality, onPageClosed);
    if (!screencast) return false;
    // If the task tab is swapped later (link opens a tab, tab switch), rebind.
    const generation = screencast;
    screencast.rebind = setInterval(async () => {
      try {
        if (screencast !== generation) return; // stopped/replaced meanwhile
        resolveAppPage();
        const active = previewTargetPage();
        if (active && !active.isClosed() && screencast && screencast.page !== active && !isAppPage(active)) {
          await rebindScreencastNow();
        }
      } catch { /* keep the current stream alive */ }
    }, 1500);
    if (screencast.rebind && screencast.rebind.unref) screencast.rebind.unref();
    return true;
  } catch {
    screencast = null;
    return false;
  }
}

// Rebind the live screencast to the currently selected preview tab now
// (used on tab selection instead of waiting for the 1.5s rebind interval).
async function rebindScreencastNow() {
  if (!screencast) return;
  const generation = screencast;
  const active = previewTargetPage();
  if (!active || active.isClosed() || screencast.page === active || isAppPage(active)) return;
  const onFrameRef = screencast.onFrame;
  const onPageClosed = screencast.onPageClosed;
  const next = await bindScreencastTo(active, onFrameRef, screencast.quality, onPageClosed).catch(() => null);
  if (!next || screencast !== generation) {
    if (next) next.cdp?.detach().catch(() => {});
    return;
  }
  const timer = screencast.rebind;
  const previousCdp = screencast.cdp;
  screencast = next;
  screencast.rebind = timer;
  try { await previousCdp?.send('Page.stopScreencast'); } catch { /* ignore */ }
  try { await previousCdp?.detach(); } catch { /* ignore */ }
}

async function stopPreview() {
  if (!screencast) return;
  const current = screencast;
  screencast = null;
  if (current.rebind) clearInterval(current.rebind);
  try { await current.cdp?.send('Page.stopScreencast'); } catch { /* ignore */ }
  try { await current.cdp?.detach(); } catch { /* ignore */ }
}

function isPreviewActive() {
  return Boolean(screencast && screencast.page && !screencast.page.isClosed());
}

module.exports = {
  // session
  sandboxEnabled,
  stealthEnabled,
  getBrowser,
  openApp,
  closeBrowser,
  getSession,
  ensureTaskPage,
  startTaskTab,
  openNewTaskTab,
  isTaskTabClosed,
  closeTaskTab,
  getPageInfo,
  // actions
  openWebsite,
  clickElement,
  clickChatByName,
  clickWhatsAppCallButton,
  verifyWhatsAppCallStarted,
  verifyWhatsAppMessageSent,
  normalizeTargetLabel,
  samePageUrl,
  enterText,
  calculateOnPage,
  pressKey,
  scrollPage,
  searchWeb,
  openSearchResult,
  openResultByTitleKeywords,
  extractSearchResults,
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
  isAppPage,
  resolveAppPage,
  startPreview,
  stopPreview,
  isPreviewActive,
  getPreviewTabs,
  setPreviewTab,
  takePreviewScreenshot,
  // shared
  resolveUrl,
  SCREENSHOTS_DIR,
  PROFILE_DIR,
  SITES,
  IN_USE,
};
