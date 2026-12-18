# Neo — Project Status

_Last updated: 2026-12-18_

Neo is a Windows desktop-style browser-task automation app: a plain-English command bar drives a **visible, persistent Chrome browser** through Playwright. The app has completed Phase 1 (command bar + browser control) and the Phase 2 browser-controller work is implemented and tested, but **not yet committed/pushed**.

---

## 1. Project objective and architecture

**Objective:** Let a user type plain-English commands in a minimal monochrome web UI and have Neo perform real browser actions (navigate, search, click, type, scroll, read, screenshot, go back) in a visible Chrome window, with persistent browser session and chat history.

**High-level architecture**

```
my-project/ (React 19 + Vite 8 + Tailwind v4 UI, http://localhost:5173 in dev)
        │  fetch /api/run, /api/status   (Vite proxies /api and /screenshots → :3001)
        ▼
server.js (Express 5 API, http://localhost:3001)
        │  runCommand(command, { appUrl, onStep })
        ▼
automation.js  ── rule-based plain-English parser + command runner
        │        parseCommand() → actions[] → controller calls
        ▼
controller.js  ── persistent visible Chrome session (Playwright)
        │        Neo tab + task tab in one maximized Chrome window
        ▼
Chrome (installed Chrome via Playwright channel:'chrome', persistent profile .chrome-profile/)
```

- **Runtime flow:** UI `POST /api/run { command }` → `runCommand` parses the command into actions → controller functions run them on the **task tab** beside the Neo tab → server returns `{ ok, title, url, steps, screenshot, content }`. While running, the UI polls `GET /api/status` (every 350 ms) to tick off steps.
- **Single shared Chrome window, tab-based:** The Neo app is the first tab (`appPage`). The first command opens a **new tab beside it** (`context.newPage()`); follow-up commands reuse that task tab. The window is maximized at startup via CDP. After a command completes, focus **stays on the task tab** (no switch back to Neo). `close tab` / `Close task tab` closes only the task tab and brings the Neo tab forward. A standalone run without `appUrl` uses Chrome's first tab and closes the whole browser on close.
- **Browser stays open between commands** and only closes when the user asks to close (or the server stops gracefully via SIGINT/SIGTERM). **Screenshots are taken only when the command requests one.**
- **Parser:** deterministic rule-based parser (`parseCommand` in `automation.js`) — not an LLM; designed so it can be swapped for an LLM later while keeping the controller API and `runCommand` contract.
- **Dev runner:** `scripts/dev.js` starts the backend and Vite together; `NEO_APP_URL` defaults to `http://localhost:5173/` so the Chrome Neo tab points at the Vite URL. If port 5173 is already listening on IPv4/IPv6, it reuses that Vite instead of spawning a duplicate (works around Vite 8's single-dev-process command lock).

---

## 2. Technologies and dependencies

**Backend / automation (root `package.json`, CommonJS)**

| Package | Version | Use |
|---|---|---|
| `playwright` | ^1.66.0 | Browser automation, persistent context, CDP (`newCDPSession`) for maximizing window |
| `express` | ^5.3.0 | HTTP API + static file serving |
| `cors` | ^2.8.6 | Enabled on the API |
| `tailwindcss` + `@tailwindcss/vite` | ^4.3.5 | Tailwind v4, plugin registered in `my-project/vite.config.js` |
| `dotenv` | ^18.0.10 | Installed but currently unused |
| `mongoose` | ^9.13.6 | Installed but currently unused (no database in the project) |
| `socket.io` | ^4.8.4 | Installed but currently unused |

**Frontend (`my-project/package.json`, ESM)**

- React 19 (`react`, `react-dom` ^19.3.1)
- Vite ^8.4.3 with `@vitejs/plugin-react` and `@tailwindcss/vite`
- `oxlint` dev dependency
- Styling: Tailwind v4 (`@import "tailwindcss";` in `my-project/src/index.css`), dark monochrome theme (neutral-950/900/800 + white accents, no divider lines)
- Chat persistence: browser `localStorage`

**Browser / platform**

- Windows, Node.js, installed Google Chrome (`channel: 'chrome'`, `headless: false` — **never headless**)
- Persistent Playwright profile at `.chrome-profile/` (gitignored)
- Launch flags: `ignoreDefaultArgs: ['--enable-automation']`, `args: ['--disable-blink-features=AutomationControlled']`, `viewport: null`
- CDP used only to maximize the Chrome window (`Browser.getWindowForTarget` / `Browser.setWindowBounds`)

**Git / remote**

- Repo root: `C:\Project_Neo`, branch `main`, remote `origin` → `https://github.com/SameerBiswal1/Project_Neo.git`
- Remote `main` is at `0685439` ("Maximize task window and use natural viewport for tabs")
- Earlier git history was rewritten once (orphan clean commit) to remove ~95 MB of `node_modules`/`.chrome-profile` blobs; do not commit those directories (root `.gitignore` covers `node_modules/`, `.chrome-profile/`, `dist/`, `screenshots/`).

---

## 3. Features completed

### Phase 1 — Command bar & browser control (committed, working)
- Minimal monochrome React chat UI with "Ask anything..." command bar, tool chips, circular white ↑ send button, auto-growing textarea, Enter to send (Shift+Enter newline).
- Chat history sidebar: New chat, pin/unpin, rename, delete, sorted pinned-first then recent; persisted in `localStorage` under `neo.chats.v1`.
- Express server `server.js` on port 3001 with `/api/status`, `/api/run`, static `/screenshots`, optional static serving of built UI (`my-project/dist`).
- Auto-opens Chrome to the Neo app on server start (`openApp`), and closes Chrome on SIGINT/SIGTERM.
- Generic command engine with site aliases (`SITES`), search engines, open Nth result, click by text, wait, scroll, screenshot (unique `screenshots/screenshot-<timestamp>.png`), close task tab.
- UI shows step checklist with live progress polling, result chip (title/URL), error box, and screenshot image only when requested.
- Persistent Chrome profile avoids Google `/sorry/` CAPTCHA; friendly error if profile is already in use.
- Root scripts: `npm run dev` (backend + Vite via `scripts/dev.js`), `npm run build`, `npm run server`, `npm run phase1`, `npm run phase2`.
- `scripts/dev.js` reuses an already-running Vite on 5173 (checks both `127.0.0.1` and `::1`), handles Ctrl+C by waiting up to 4 s for children to exit gracefully (server closes Chrome), and stops the sibling process if one exits unexpectedly.
- Task opens in a **new tab next to the Neo tab** in the same maximized Chrome window; stays on the task tab after completion; `Close tab` closes only the task tab. (A temporary split-screen/two-window experiment was reverted.)

### Phase 2 — Browser controller (implemented & tested, **uncommitted**)
- New **`controller.js`** — reusable Playwright controller on a persistent visible Chrome session (`getBrowser`, `openApp`, `closeBrowser`, `ensureTaskPage`, `closeTaskTab`, `getPageInfo`, `getSession`):
  - **Open website** — `openWebsite(target)`: resolves site aliases/URLs/naked domains, waits for `domcontentloaded`, dismisses common consent buttons.
  - **Click** — `clickElement(text)`: link by accessible name (regex, case-insensitive), else visible text; detects popup/new-tab clicks via `context.pages()` and switches active task page; waits for load.
  - **Type** — `enterText(text, target, { submit })`: finds fields by direct CSS selector, label, placeholder, accessible name, common field tokens (`search`, `email`, `password`, `phone`, `message`, etc.), attributes (`name`, `id`, `placeholder`, `aria-label`, `autocomplete`, `title`), search-box selectors, or single editable field fallback. Uses `fill` (replaces), keyboard fallback, optional Enter submit.
  - **Scroll** — `scrollPage(direction)`: `down` (wheel 700), `up`, `top`, `bottom`.
  - **Search** — `searchWeb(query, site)`: navigates to site if needed, fills site search box and presses Enter (fallback to Google if page has no search box; detects Google `/sorry/` CAPTCHA).
  - **Screenshot** — `takeScreenshot()`: saves `screenshots/screenshot-<timestamp>.png`.
  - **Read page** — `readPageContent()`: extracts relevant visible text (prefers `article`, `main`, `[role="main"]`, `#mw-content-text`, `#content`, else `body`; clones and strips scripts/styles/nav/header/footer/aside/form/button/dialogs; renders offscreen to keep line breaks via `innerText`); returns `{ title, url, headings, text (≤6000 chars), truncated }`; falls back to full visible text if cleaned text is under 120 chars.
  - **Navigate back** — `goBackPage()`: `page.goBack({ waitUntil: 'domcontentloaded' })`; friendly error if no previous page.
  - Extras: `openSearchResult(index)`, `pressKey(key)` (Enter/Return/Escape/Tab/Space/Backspace/Delete/Arrows/PageUp/PageDown; Enter waits for load), `waitFor(ms)`, `resolveUrl(target)`, exported `SITES`, `SCREENSHOTS_DIR`, `PROFILE_DIR`, `IN_USE`.
- **`automation.js`** refactored onto `controller.js` (keeps `parseCommand`, `runCommand`, and backwards-compatible exports `runCommand, parseCommand, openApp, getBrowser, closeBrowser, SCREENSHOTS_DIR`).
- **Parser additions** (quote-aware `splitClauses`, so commas/"in"/"and press" inside quotes are safe):
  - `type` — `"Type \"MERN stack\" into the search box"`, `"type hello into the search box"`, `"enter john in the name field"`, `"fill the email field with test@example.com"`, CSS selector targets (e.g. `input[name="q"]`), quoted single/double/curly quotes.
  - `press` — `"press Enter"`, `"hit escape"`, etc. (combinable: `type ... and press Enter`).
  - `back` — `"go back"`, `"navigate back"`, `"back"`, `"go to the previous page"`, `"previous page"`, `"navigate back to the previous page"`. (`"go back to google.com"` is treated as goto.)
  - `read` — `"read the page"`, `"read page content"`, `"extract relevant content"`, `"get page text"`, `"read"`, `"summarize this page"`, etc.
  - Existing actions kept: `goto`, `search`, `openResult`, `click`, `wait`, `scroll`, `screenshot`, `close` (`"scroll"` alone now scrolls down).
  - `runCommand` returns `{ ...title/url info, steps, screenshotFile, content, read }`.
- **`server.js`**: `POST /api/run` response now includes `content: result.content || ''`; `APP_URL` supports `NEO_APP_URL` env override; clean `EADDRINUSE` message.
- **UI (`my-project/src/App.jsx`)**:
  - "More actions" menu now includes **Type into field**, **Read page**, **Go back** alongside Click on text, Scroll down, Wait 2 seconds, Close task tab (new `pencil`, `eye`, `arrowLeft` icons).
  - Assistant messages render a monochrome **"Page content"** card (scrollable, max-height 64) when `data.content` is returned.
  - Reply message schema includes `content`.
- **`phase2.js`** + `npm run phase2`: standalone visible-Chrome milestone script exercising all 8 controller actions on Wikipedia (open → read → scroll → click English → type Playwright → press Enter/search → read → scroll/screenshot → go back → close browser).
- **Verified after Phase 2 changes:**
  - `npm run phase2` passed all steps (Open website, Read page 1096 chars, Scroll, Click English, Type, Search, Read 6000 chars, Screenshot file saved, Navigate back, browser closed).
  - Through `http://localhost:5173/api/run`: `Open wikipedia.org, read the page` (1096 chars), `Type "Playwright" into the search box and press Enter, wait 2 seconds, read the page` (title playwright article, 6000 chars), `Go back` (back to wikipedia.org), `Take a screenshot` (served HTTP 200), `Close tab` (leaves Neo window).
  - UI menu shows new tools and the reply renders the "Page content" card.
  - `npm run build` succeeds (dist rebuilt with Phase 2 UI; `my-project/dist` is gitignored).
  - `npm run phase1` passed after the refactor (MERN Stack Explained result opened, screenshot saved, Chrome closed). A minimal controller fix was required: `clickElement` and `openSearchResult` now call `locator.click({ noWaitAfter: true })` so links that open a new tab don't hang Playwright's navigation wait.

### UI refinements (latest sessions)
- Sidebar is resizable by dragging its right edge (240–480 px, persisted as `neo.sidebar.width`), has subtle monochrome scrollbars, and separates the logo/New chat header from chat history with a border and a plain "Chats" section label (no count badge).
- The sidebar logo in `my-project/public/neo-logo.svg` is the supplied uppercase `NEO` wordmark (heavy N, three-bar E, circular O) in white, sized to fit directly on the black sidebar with no border or chip; the old "N" badge/text placeholder was removed.
- New chat uses a plus icon with a refined subtle border and hover state. The assistant "N" avatar was replaced with a small sparkle glyph; no "Neo" text sits beside commands. The empty-state heading above the command bar reads "What's on your mind today?".
- Command bar simplified: the Search / Open site / Screenshot chips were removed. Only the More actions menu, the experimental voice button, and the send button remain.
- Experimental voice-to-command button uses the browser Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`), appends recognized speech to the existing draft, and reports unsupported/denied/no-speech states. Chrome/localhost recommended.
- User commands have a Copy button underneath (clipboard API with a legacy `execCommand` fallback) that is hidden until the command is hovered/focused, with transient "Copied" feedback.
- Project text uses a ChatGPT-like system UI font stack (`ui-sans-serif`, `-apple-system`, `Segoe UI`, ...); no external font download.

---

## 4. Features currently in progress

- Phase 2 was committed and pushed as `0f9ef45`; the interrupted `npm run phase1` regression passed before that commit.
- The latest UI refinements above are applied and committed with the updated status document.
- No partially written code or known broken feature.

---

## 5. Features remaining

- Commit and push the Phase 2 changes, and re-confirm `npm run phase1`.
- Eventually replace the rule-based parser with an LLM/intent parser (planned "swap later" decision), keeping `runCommand` and `controller.js` as the stable boundary.
- Optional/future polish (not required by Phase 1/2):
  - Richer parser coverage / natural-language synonyms and follow-up context.
  - Persistent chat/task storage beyond browser `localStorage` (database is not used yet; `mongoose` is installed but unused).
  - Multi-task/queue support (server currently allows only one run at a time via 409 guard).
  - UI polish such as streaming results instead of polling, optional screenshot-on-demand controls (already only taken on request), cleanup of old screenshots.
  - Removing unused dependencies (`dotenv`, `mongoose`, `socket.io`) if not needed later.

---

## 6. Important files and their purposes

| Path | Purpose |
|---|---|
| `controller.js` | **Phase 2 browser controller.** Persistent visible Chrome session + reusable action functions (`openWebsite`, `clickElement`, `enterText`, `pressKey`, `scrollPage`, `searchWeb`, `openSearchResult`, `takeScreenshot`, `readPageContent`, `goBackPage`, `waitFor`), task-tab lifecycle, URL resolution, site aliases. |
| `automation.js` | Plain-English parser + `runCommand` orchestrator; imports controller functions; exports `runCommand, parseCommand, openApp, getBrowser, closeBrowser, SCREENSHOTS_DIR`. |
| `server.js` | Express API on port 3001: `/api/status`, `/api/run`, `/screenshots`, static dist UI, startup `openApp`, graceful Chrome shutdown on SIGINT/SIGTERM, `NEO_APP_URL` override, `EADDRINUSE` handling. |
| `phase1.js` | Legacy Phase 1 milestone script (`npm run phase1`): runs a fixed command (`Open Google, search for "MERN stack", open the first result, take a screenshot, close Chrome`) standalone. |
| `phase2.js` | Phase 2 milestone/demo script (`npm run phase2`): exercises all 8 controller actions in visible Chrome on Wikipedia; always closes the browser at the end. |
| `scripts/dev.js` | One-command dev runner (`npm run dev`): starts backend with `NEO_APP_URL=http://localhost:5173/` and Vite (or reuses existing Vite on 5173); signal handling/clean shutdown. |
| `my-project/src/App.jsx` | Full React chat UI: resizable history sidebar with scrollbar and divided header, composer/menu, experimental voice input, copy-under-command, step checklist, screenshot card, result chip, Page content card, `/api/run` + `/api/status` integration, localStorage persistence. |
| `my-project/public/neo-logo.svg` | NEO wordmark used in the sidebar logo area (monochrome, scales cleanly). |
| `my-project/src/main.jsx`, `index.html`, `src/index.css`, `vite.config.js` | React entry/title (`Neo — Task Automation`), Tailwind import, Vite config with Tailwind plugin and `/api` + `/screenshots` proxy to port 3001. |
| `my-project/src/App.css`, `src/assets/*`, `public/*` | Scaffold assets/styles (largely unused by current UI). |
| `package.json` (root) | Backend deps + scripts: `dev`, `dev:web`, `build`, `phase1`, `phase2`, `server`. |
| `my-project/package.json` | Frontend deps/scripts (`dev`, `build`, `lint`, `preview`). |
| `.gitignore` | Ignores `node_modules/`, `.chrome-profile/`, `dist/`, `screenshots/`. |
| `.chrome-profile/` | Persistent Chrome user-data profile (cookies/logins, gitignored; only one Chrome process may use it at a time). |
| `screenshots/` | Generated screenshots `screenshot-<timestamp>.png` (gitignored; currently empty after cleanup). |
| `my-project/dist/` | Built UI served by `npm run server` (gitignored; rebuild with `npm run build`). |
| `my-project/.gitignore` | Original Vite ignore file (node_modules, dist, logs, editor files). |

**Supported command examples (rule-based parser):**

- Open website: `Open google.com`, `go to example.com`, `visit wikipedia.org`, `navigate to https://...`
- Search: `search for "MERN stack"`, `search google for "lofi beats"`, `search for cats on youtube`, `google cats`; then `open the first result` / `click the 2nd link` / `open result 3` (bare unrecognized text becomes a Google search)
- Type: `Type "MERN stack" into the search box`, `type hello into the search box`, `enter john in the name field`, `fill the email field with test@example.com`, `type "text" into input[name="q"]`
- Press key: `press Enter`, `hit escape`, etc.
- Click: `click Sign in`, `click the Next button`
- Scroll: `scroll down`, `scroll up`, `scroll to bottom`, `scroll to top`, `scroll` (= down)
- Read: `read the page`, `read page content`, `extract relevant content`, `get page text`
- Navigate back: `go back`, `navigate back`, `back`, `go to the previous page`, `previous page`
- Screenshot: `take a screenshot` (only time screenshots are captured)
- Wait: `wait 2 seconds` / `wait 500ms`
- Close: `close tab`, `close task tab`, `close chrome` (closes task tab in app context; closes browser in standalone script)
- Multiple clauses can be joined with commas, `;`, newlines, `then`, `and <action verb>` (outside quotes).

---

## 7. Bugs and unresolved errors

**Current repo / environment state (after this session):**
- `npm run dev` is running: backend on 3001, Vite on 5173, automation Chrome open on the Neo tab. A separate non-automation Chrome window may also be open; it is untouched.
- Phase 2 was committed/pushed as `0f9ef45`; the UI refinements and this status update are committed together. `git status` is clean.
- `screenshots/` is empty (test screenshots removed).
- **Regression resolved:** The earlier `npm run phase1` run was interrupted, then a retry exposed a real hang: Google result links that open a new tab made `locator.click()` wait for a navigation that never settles on the original page. Fixed in `controller.js` by clicking with `{ noWaitAfter: true }` in both `clickElement` and `openSearchResult` (new tabs are already detected via `context.pages()`). `npm run phase1` now passes end-to-end and its test screenshot was removed.
- **Documentation note:** there is no `AGENTS.md` in the repo or checked parent/home locations. The only `README.md` is `my-project/README.md` (untouched Vite template text); this file is the authoritative project status.

**Known limitations / operational notes (not blocking Phase 2):**
- **Profile lock:** only one Chrome process can use `.chrome-profile`. Running `npm run phase1` / `npm run phase2` while `npm run dev`/server is running will fail with a friendly "Chrome is already open with Neo's profile" error. Force-stopping the server via `Stop-Process` can leave the automation Chrome open (profile locked); closing that Chrome window or stopping via Ctrl+C avoids it. After forced kills Chrome may show a "Restore pages?" bubble.
- **Vite 8 single-dev-process lock:** second Vite for `my-project` fails; `scripts/dev.js` avoids this by reusing port 5173 if reachable on `127.0.0.1`/`::1`. Edge case: if a non-Vite process occupies 5173, `dev.js` will wrongly assume Vite is running and skip starting Vite.
- **Windows coordinates/DIPs:** window maximize uses CDP `windowState: 'maximized'`; no tiling/split logic remains.
- **Google CAPTCHA:** Google may redirect to `/sorry/`; `searchWeb` throws a friendly CAPTCHA error. Persistent profile normally avoids this.
- **Parser limits:** rule-based, only the phrasings listed above; unquoted type text containing ` in ` / ` to ` / ` on ` can split ambiguously (use quotes). Unknown text falls back to Google search.
- **Read extraction:** truncates at 6000 chars; nav/forms/headers/footers removed; if cleaned text is < 120 chars it falls back to raw visible text; heading list may include generic headings first (e.g. "Contents" on Wikipedia). Some sites rendering content only in JS frames/canvas may yield little text.
- **Screenshots accumulate** in `screenshots/` when requested (directory is gitignored; test screenshots were removed).
- **Chat history** is per Chrome profile in `localStorage` (`neo.chats.v1`); the sidebar width is stored in `neo.sidebar.width`. Clearing browser data clears both. No database.
- **Voice input is experimental:** requires a browser with the Web Speech API (Chrome recommended), localhost/HTTPS, and microphone permission; speech is inserted into the draft for review, not sent automatically.
- **Single run at a time:** `/api/run` returns 409 while another command is running.
- Git reports LF→CRLF conversion warnings on Windows (cosmetic; not an error).

---

## 8. Database structure and API endpoints

**Database:** None currently. `mongoose` is present in `package.json` but no schema/model/connection code exists. Persistent state is:
- Sidebar width: `localStorage['neo.sidebar.width']` — pixel width as a string, clamped to 240–480.
- Browser chat history: `localStorage['neo.chats.v1']` — JSON array of chats:
  ```js
  {
    id: string,
    title: string,
    pinned: boolean,
    createdAt: number,       // ms timestamp
    updatedAt: number,
    messages: [
      // user message
      { id, role: 'user', text, createdAt },
      // assistant message
      {
        id, role: 'assistant', createdAt,
        running?: boolean,
        steps?: string[],          // step labels
        currentIndex?: number,     // live step from /api/status while running
        completed?: number,        // number of completed steps
        error?: string,
        title?: string,
        url?: string,
        screenshot?: string | null, // '/screenshots/<file>.png'
        content?: string            // extracted page text when a read action ran
      }
    ]
  }
  ```
- In-memory controller session: `{ context, appPage, page }` (Playwright persistent context + Neo page + active task page). Singleton in `controller.js`.
- Chrome profile on disk: `.chrome-profile/` (playwright persistent context; gitignored).
- Screenshot files: `screenshots/screenshot-<timestamp>.png` (gitignored).

**HTTP API (Express, default port 3001; CORS enabled; JSON body parser):**

| Method | Endpoint | Request | Response |
|---|---|---|---|
| GET | `/api/status` | — | `200 { running: boolean, steps: string[], currentIndex: number }` (`currentIndex` is `-1` when idle; `steps` holds the latest run's labels) |
| POST | `/api/run` | `{ "command": string }` | `200 { ok: true, title, url, steps: string[], screenshot: "/screenshots/<file>" \| null, content: string }`; `400 { ok:false, error }` empty command; `409 { ok:false, error }` already running; `500 { ok:false, error }` command failure |
| GET | `/screenshots/<file>` | — | Static PNG from `screenshots/` |
| GET | `/*` (when `my-project/dist` exists) | — | Static built React UI (used by `npm run server` on port 3001) |

**Dev server:** Vite on `http://localhost:5173` serves the live React UI and proxies `/api` and `/screenshots` to `http://localhost:3001` (`my-project/vite.config.js`).

**Frontend calls:** `POST /api/run`, `GET /api/status` (polled every 350 ms while a command is running). `screenshot` values are `/screenshots/...` URLs used directly by `<img>`.

---

## 9. Commands to run the project

Run from `C:\Project_Neo` (unless noted):

```powershell
# Install (only if node_modules are missing)
npm install
npm --prefix my-project install

# One-command dev: starts backend (:3001) + Vite (:5173) and opens Neo in Chrome
npm run dev

# Build UI into my-project/dist (so `npm run server` can serve it on :3001)
npm run build

# Backend only (serves built UI on http://localhost:3001, opens Chrome at :3001)
npm run server

# Vite UI only (if you want to run it separately; backend must also run)
npm run dev:web

# Phase 2 controller demo (visible Chrome, all 8 actions; STOP the dev/server first!)
npm run phase2

# Phase 1 legacy milestone demo (STOP the dev/server first!)
npm run phase1
```

- Stop `npm run dev` with **Ctrl+C** in its terminal (lets the backend close Chrome cleanly).
- URLs: UI `http://localhost:5173/` (dev) or `http://localhost:3001/` (built UI via `npm run server`); API `http://localhost:3001`.
- On a clean checkout, `.chrome-profile` is created automatically on first launch; run `npm run build` before `npm run server`.

---

## 10. Exact next development task

1. **Finalize Phase 2 (commit/push + final dev check):** _The Phase 1 regression is already done and passing._
   - Ensure no server/Chrome is using the profile; if a leftover automation Chrome process exists (command line contains `Project_Neo\.chrome-profile`), close it.
   - Test screenshot(s) from the regression were removed; `screenshots/` is empty.
   - Rebuild UI if needed (`npm run build`; `my-project/dist` is gitignored and already current).
   - Stage and commit the Phase 2 work (plus this status document):
     ```powershell
     git add automation.js controller.js phase2.js server.js package.json my-project/src/App.jsx PROJECT_STATUS.md
     git commit -m "Phase 2: add reusable browser controller with type, read, back and press"
     git push origin main
     ```
     (`scripts/dev.js` is unchanged since its last commit; verify with `git status`.)
   - Start the app with `npm run dev` and sanity-check one command from the UI (e.g. `Open example.com, read the page`).

2. **Following task (next phase / planned enhancement):** swap the rule-based `parseCommand` in `automation.js` for an LLM/intent parser while keeping `runCommand(command, { onStep, appUrl })` and the `controller.js` action API unchanged (all 8 actions are already exposed as reusable functions). Keep screenshots on-request-only, keep Chrome visible, and preserve the tab-beside-Neo + stays-on-task-tab behavior.
