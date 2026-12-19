# Neo — Project Status

_Last updated: 2026-12-18_

Neo is a Windows desktop-style browser-task automation app: a plain-English command bar drives a **visible, persistent Chrome browser** through Playwright. Phases 1 and 2 are complete and pushed. Phase 3 (AI intelligence) is implemented and verified: an AI provider (local Ollama `qwen2.5:7b` by default; also OpenAI-compatible, Anthropic, Gemini) proposes an allowlisted action plan, Neo validates it, and the existing Playwright controller executes it with limits, timeouts, retries, stop, verification pauses and bounded replanning.

---

## 1. Project objective and architecture

**Objective:** Let a user type plain-English commands in a minimal monochrome web UI and have Neo perform real browser actions (navigate, search, click, type, scroll, read, screenshot, go back) in a visible Chrome window, with persistent browser session and chat history.

**High-level architecture**

```
my-project/ (React 19 + Vite 8 + Tailwind v4 UI, http://localhost:5173 in dev)
        │  fetch /api/run, /api/status, /api/ai/*  (Vite proxies /api and /screenshots → :3001)
        ▼
server.js (Express 5 API, http://localhost:3001)  ← mode: 'rules' | 'ai', stop flag, AI config
        │
        ├── rules: automation.js parseCommand(command) → validated internal actions
        └── ai:    ai.js (Ollama / OpenAI-compatible / Anthropic / Gemini)
                      → aiPlan.js validatePlan() → allowed actions
                      → DOM snapshot + bounded replanning on failure
        │
        ▼
automation.js  ── shared runActions executor (onStep, stop checks, timeouts, retries)
        │
        ▼
controller.js  ── persistent visible Chrome session (Playwright)
        │        Neo tab + task tab in one maximized Chrome window
        ▼
Chrome (installed Chrome via Playwright channel:'chrome', persistent profile .chrome-profile/)
```

- **Runtime flow:** UI `POST /api/run { command, mode }` → rules path parses with `parseCommand`, AI path asks the local model for a JSON action plan and validates it with `aiPlan.js` → `runActions` executes actions on the **task tab** beside the Neo tab → server returns `{ ok, title, url, steps, screenshot, content, answer, links, plan, mode }`. While running, the UI polls `GET /api/status` (every 350 ms) to tick off steps. `POST /api/stop` sets a cooperative stop flag checked before/during actions and during AI requests.
- **Single shared Chrome window, tab-based:** The Neo app is the first tab (`appPage`). The first command opens a **new tab beside it** (`context.newPage()`); follow-up commands reuse that task tab. The window is maximized at startup via CDP. After a command completes, focus **stays on the task tab** (no switch back to Neo). `close tab` / `Close task tab` closes only the task tab and brings the Neo tab forward. A standalone run without `appUrl` uses Chrome's first tab and closes the whole browser on close.
- **Browser stays open between commands** and only closes when the user asks to close (or the server stops gracefully via SIGINT/SIGTERM). **Screenshots are taken only when the command requests one.**
- **Two planners, one executor:** AI is now the default for every command (UI sends `mode:'ai'`; the server also defaults to AI). The deterministic rule parser (`parseCommand`) still exists as an explicit offline fallback via `POST /api/run { mode:'rules' }`. Both feed the same `runActions` executor and controller API. The AI never touches Playwright or Node APIs directly.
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
- The chat history sidebar is **open when the app loads** and is controlled by **one toggle button**: when open it sits at the far right of the NEO logo row; when closed it moves to the top-left (X = close, menu = open). The backdrop on small screens also dismisses it. When open it is resizable by dragging its right edge (240–480 px, persisted as `neo.sidebar.width`), has subtle monochrome scrollbars, and separates the logo/New chat header from chat history with a border and a plain "Chats" section label (no count badge).
- The sidebar logo in `my-project/public/neo-logo.svg` is the supplied uppercase `NEO` wordmark (heavy N, three-bar E, circular O) in white, sized to fit directly on the black sidebar with no border or chip; the old "N" badge/text placeholder was removed.
- New chat uses a plus icon with a refined subtle border and hover state. The assistant "N" avatar was replaced with a small sparkle glyph; no "Neo" text sits beside commands. The empty-state heading above the command bar reads "What's on your mind today?".
- Command bar simplified: the Search / Open site / Screenshot chips, tool menu and mode toggle were removed. The OpenCode-style bar keeps a `›` prompt, the experimental mic button, the selected-model badge, and send/Stop.
- Experimental voice-to-command button uses the browser Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`), appends recognized speech to the existing draft, and reports unsupported/denied/no-speech states. Chrome/localhost recommended.
- User commands have a Copy button underneath (clipboard API with a legacy `execCommand` fallback) that is hidden until the command is hovered/focused, with transient "Copied" feedback.
- Project text uses a ChatGPT-like system UI font stack (`ui-sans-serif`, `-apple-system`, `Segoe UI`, ...); no external font download.

### Phase 3 — AI intelligence (implemented & verified)
- **Providers (multi-provider, pluggable):** `ollama` (default `http://localhost:11434`, `qwen2.5:7b`), `openai` (OpenAI-compatible `https://api.openai.com/v1`, `gpt-4o-mini`, retries once without `response_format: json_object` on HTTP 400), `anthropic` (`https://api.anthropic.com`, `claude-3-5-sonnet-latest`, `/v1/messages` + `x-api-key`), `gemini` (`https://generativelanguage.googleapis.com/v1beta`, `gemini-2.0-flash`, `x-goog-api-key` header — key never in the URL). Keys are stored per provider in gitignored `neo-ai-config.json` or read from `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` / `NEO_AI_API_KEY`. Raw keys are never returned by the API — only `hasApiKey` and `apiKeySource` (`config` | `env` | `none`).
- **`ai.js`**: `ADAPTERS` map (`chat` + `test` per provider) with shared `fetchJson()` / `splitSystem()` helpers; config load/save with per-provider defaults and env overrides (`NEO_AI_PROVIDER`, `NEO_AI_BASE_URL`, `NEO_AI_MODEL` plus provider key envs), robust JSON extraction (fences/prose), planner + final-answer prompts, `planCommand(command, { snapshot })` and `replanCommand(command, failure, opts)` — both validated by `aiPlan.js`. Per-request AbortController timeout + stop watcher.
- **`aiPlan.js` — allowlist.** Only these actions can ever execute: `navigate`, `search`, `openResult`, `click`, `type`, `press`, `scroll`, `read`, `screenshot`, `back`, `wait`. Validation rejects:
  - any code-like field (`code`, `script`, `eval`, `shell`, `command`, `path`, …) — explicitly blocks arbitrary JS/shell execution;
  - unknown actions/keys/directions; non-`http(s)` URLs (including `javascript:` and `file:`); URLs with credentials;
  - wrong field types, overlong values, and plans above `maxActions` (default 10).
  - Model-produced targets are resolved by Neo (visible role/label/text/CSS locator); no model string is ever passed to `eval`, `Function`, a shell, or Node APIs.
  - `openResult` (index 1–10) is the reliable way to open/play a search result; the planner prompt now tells the model to use it instead of a vague click target, and not to press Enter after `search`.
- **`automation.js`** now shares `runActions` between rules and AI: `onStep`, cooperative `shouldStop`, per-action timeout (default 25 s), retries (default 1) only on safe-to-retry actions, and a 250 ms chunked wait so Stop works mid-wait. `runAICommand` plans → validates → executes → collects page links → asks the model for a short final answer (with fallback text).
- **`controller.js`** adds `getPageLinks()` (useful result links, filters Google boilerplate), `getPageSnapshot(maxElements=40)` (compact visible button/link/input labels for the planner/replanner — no raw HTML), and `isVerificationPage()` / `waitForVerification()` which **never bypass** a Google `/sorry/` gate: it brings the task tab to front, polls every 500 ms, respects Stop immediately, and resumes after the user verifies (up to 180 s).
- **`automation.js`** calls `waitForVerification` before and after each step outside `actionTimeoutMs`, relabels the step `"Waiting for you to verify in Chrome…"`, tags failures with `completedSteps` / `failedStep` / `partial`, and `runAICommand` performs bounded DOM-aware replanning (`MAX_REPLANS = 2`) after a failed step, updating the UI checklist via `onPlan`.
- **`server.js`** adds `mode` in `/api/run` and `/api/status`, `POST /api/stop`, `GET/POST /api/ai/config`, `POST /api/ai/test` (accepts optional draft provider/URL/model/key overrides so unsaved settings can be tested); AI response includes `answer`, `links`, `plan`, `mode`.
- **UI**: minimal OpenCode-style command bar (`›` prompt, textarea, mic button, selected-model badge that opens provider/base URL/model/API-key settings, and send/Stop button) — no tool chips or mode toggle. The settings popover has a Provider `<select>`, Base URL/Model inputs, a Model `<datalist>` populated by `Test`, and a password API-key input (hidden for Ollama, `Clear` when saved in config); `DEFAULT_PROVIDERS` + `applyAiConfig()` prevent a stale server config from blanking the dropdown. A custom monochrome orbital-diamond avatar replaced the assistant "sparkle" (its core pulses while running); `ICONS.sparkle` is kept for the model badge. The sidebar is open on load with one toggle button. Result card shows the final answer and link chips.
- **`phase3.js`** + `npm run phase3`: standalone planner demo; `npm run phase3 -- --run` also executes (stop dev server first due to the Chrome profile lock).
- **Verified:**
  - Validator unit checks rejected code fields, `javascript:`/`file:` URLs, unknown actions/keys, wrong types and oversized plans.
  - `npm run phase3` produced a valid 2-action plan from `qwen2.5:7b` for the sample request.
  - `POST /api/run { mode:'ai' }` with the user's example command produced: Navigate → Search → Read, final answer naming React docs/courses, and 8 result links.
  - Stop during AI planning returned `stopped: true` in ~0.3 s; stop during a 15 s wait also returned in ~0.3 s.
  - UI end-to-end: sidebar open on load with exactly one toggle button (closes and reopens); command bar shows mic, `qwen2.5:7b` badge and send/Stop; AI command → steps + Page content + Result answer + link chip; no console errors.
  - Default behavior verified: `POST /api/run` with **no** `mode` field now returns `mode:"ai"`; rules remain available with `mode:'rules'`.

---

## 4. Features currently in progress

- Phase 3 code and status update are the current uncommitted working tree; no known broken feature.
- AI is the default; rules mode is an explicit fallback via `POST /api/run { mode: 'rules' }`.

---

## 5. Features remaining

- Commit and push the Phase 3 changes.
- Optional next phases (not required by Phase 3):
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
| `ai.js` | **Phase 3 AI client.** Local Ollama config + `/api/chat` planner/finalizer, JSON extraction, timeouts, stop watcher, connection test. |
| `aiPlan.js` | **Phase 3 allowlist.** Action schema, strict validation/sanitization (no code/shell, http(s) URLs only, action/key/length limits), AI step labels. |
| `automation.js` | Rule parser + shared `runActions` executor (stop, timeout, retries) and `runAICommand` (plan → validate → execute → answer); exports `runCommand, runAICommand, parseCommand, openApp, getBrowser, closeBrowser, StopError, SCREENSHOTS_DIR`. |
| `server.js` | Express API on port 3001: `/api/status` (mode/stop/AI), `/api/run` (rules or AI), `/api/stop`, `/api/ai/config`, `/api/ai/test`, `/screenshots`, static dist UI, startup `openApp`, graceful Chrome shutdown, `NEO_APP_URL` override, `EADDRINUSE` handling. |
| `phase3.js` | Phase 3 milestone demo (`npm run phase3`): asks qwen2.5:7b for a validated plan; `--run` executes it. |
| `neo-ai-config.json` | Gitignored runtime AI config (provider/baseUrl/model/limits), editable from the UI. |
| `phase1.js` | Legacy Phase 1 milestone script (`npm run phase1`): runs a fixed command (`Open Google, search for "MERN stack", open the first result, take a screenshot, close Chrome`) standalone. |
| `phase2.js` | Phase 2 milestone/demo script (`npm run phase2`): exercises all 8 controller actions in visible Chrome on Wikipedia; always closes the browser at the end. |
| `scripts/dev.js` | One-command dev runner (`npm run dev`): starts backend with `NEO_APP_URL=http://localhost:5173/` and Vite (or reuses existing Vite on 5173); signal handling/clean shutdown. |
| `my-project/src/App.jsx` | Full React chat UI: sidebar open on load with a single toggle button, resizable/scrollable history, minimal OpenCode-style command bar with mic, selected-model badge/settings and Stop button, copy-under-command, step checklist, screenshot card, result chip, Page content card, AI Result card with links, `/api/*` integration, localStorage persistence. |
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
- Phases 1–2 and earlier UI refinements were committed/pushed (`0f9ef45`, `ed20116`, `4307972`, `15c31ca`, `545a8c1`, `e72316d`). Phase 3 files are currently uncommitted.
- `screenshots/` is empty (test screenshots removed); `neo-ai-config.json` was not created because settings were only tested, not saved.
- **Regression resolved:** The earlier `npm run phase1` run was interrupted, then a retry exposed a real hang: Google result links that open a new tab made `locator.click()` wait for a navigation that never settles on the original page. Fixed in `controller.js` by clicking with `{ noWaitAfter: true }` in both `clickElement` and `openSearchResult` (new tabs are already detected via `context.pages()`). `npm run phase1` now passes end-to-end and its test screenshot was removed.
- **AI click failures resolved (YouTube):** the model produced `click "Search"`, but `getByText` resolved to a hidden `<tp-yt-paper-tooltip>`; and `click "video title or thumbnail"` had no matching visible element. `resolveClickTarget` now prefers visible interactive elements by role/accessible name/title, skips hidden nodes, falls back to sensible result links only for genuinely vague targets, and otherwise returns a clear error. The planner now uses `openResult` for "play/open the first video" and never adds Enter after `search`. Verified: `search techno gamerz on youtube and play a video` now ends on a real Techno Gamerz video; `Open youtube.com and click Search` succeeds; rules-based `Open wikipedia.org, click English` still works.
- **Documentation note:** there is no `AGENTS.md` in the repo or checked parent/home locations. The only `README.md` is `my-project/README.md` (untouched Vite template text); this file is the authoritative project status.

**Known limitations / operational notes:**
- **Profile lock:** only one Chrome process can use `.chrome-profile`. Running `npm run phase1` / `npm run phase2` / `npm run phase3 -- --run` while `npm run dev`/server is running will fail with a friendly "Chrome is already open with Neo's profile" error. Force-stopping the server via `Stop-Process` can leave the automation Chrome open (profile locked); closing that Chrome window or stopping via Ctrl+C avoids it. After forced kills Chrome may show a "Restore pages?" bubble.
- **Vite 8 single-dev-process lock:** second Vite for `my-project` fails; `scripts/dev.js` avoids this by reusing port 5173 if reachable on `127.0.0.1`/`::1`. Edge case: if a non-Vite process occupies 5173, `dev.js` will wrongly assume Vite is running and skip starting Vite.
- **Windows coordinates/DIPs:** window maximize uses CDP `windowState: 'maximized'`; no tiling/split logic remains.
- **Google CAPTCHA:** Google may redirect to `/sorry/`; `searchWeb` throws a friendly CAPTCHA error. Persistent profile normally avoids this.
- **Parser limits:** rule-based, only the phrasings listed above; unquoted type text containing ` in ` / ` to ` / ` on ` can split ambiguously (use quotes). Unknown text falls back to Google search.
- **Read extraction:** truncates at 6000 chars; nav/forms/headers/footers removed; if cleaned text is < 120 chars it falls back to raw visible text; heading list may include generic headings first (e.g. "Contents" on Wikipedia). Some sites rendering content only in JS frames/canvas may yield little text.
- **Screenshots accumulate** in `screenshots/` when requested (directory is gitignored; test screenshots were removed).
- **Chat history** is per Chrome profile in `localStorage` (`neo.chats.v1`); the sidebar width is stored in `neo.sidebar.width`. Clearing browser data clears both. No database.
- **Voice input is experimental:** requires a browser with the Web Speech API (Chrome recommended), localhost/HTTPS, and microphone permission; speech is inserted into the draft for review, not sent automatically.
- **Single run at a time:** `/api/run` returns 409 while another command is running.
- **AI limits:** default 10 actions, 25 s per action, 1 retry on safe actions, 90 s plan timeout, 45 s answer timeout. Only one provider (local Ollama) is implemented; no cloud keys are stored. Ollama must be running for AI mode; rules mode works without it. A model may still propose a poor plan — validation guarantees safety, not success. Stop is cooperative: it aborts between actions/250 ms wait chunks and cancels in-flight AI HTTP requests; a running Playwright action itself is not hard-killed (its own timeout still applies).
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
| GET | `/api/status` | — | `200 { running, steps, currentIndex, mode: "rules"\|"ai", stopRequested, ai: { provider, model } }` (`currentIndex` is `-1` when idle) |
| POST | `/api/run` | `{ "command": string, "mode"?: "rules"\|"ai" }` | `200 { ok: true, title, url, steps: string[], screenshot, content, answer, links: [{text,href}], plan, mode }`; `400` empty; `409` already running; `500 { ok:false,error,mode }` failure; stopped runs return `200 { ok:false, error:"Stopped by user.", stopped:true, steps, mode }` |
| POST | `/api/stop` | — | `{ ok:true, stopped:true }` while running, else `{ ok:false, error:"Nothing is running." }` |
| GET | `/api/ai/config` | — | `200 { provider, baseUrl, model, planTimeoutMs, answerTimeoutMs, maxActions, actionTimeoutMs, retries }` |
| POST | `/api/ai/config` | Partial config fields | Updated config; validates base URL/model/numeric limits |
| POST | `/api/ai/test` | — | `{ ok:true, models:string[], config }` or `500 { ok:false, error }` |
| GET | `/screenshots/<file>` | — | Static PNG from `screenshots/` |
| GET | `/*` (when `my-project/dist` exists) | — | Static built React UI (used by `npm run server` on port 3001) |

**Dev server:** Vite on `http://localhost:5173` serves the live React UI and proxies `/api` and `/screenshots` to `http://localhost:3001` (`my-project/vite.config.js`).

**Frontend calls:** `POST /api/run` (always `mode:'ai'`), `GET /api/status` (polled every 350 ms), `POST /api/stop`, `GET/POST /api/ai/config`, `POST /api/ai/test`. `screenshot` values are `/screenshots/...` URLs used directly by `<img>`. AI config persists in `neo-ai-config.json` (gitignored); the sidebar is always open on load.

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

# Phase 3 AI planner demo (needs Ollama running; no browser unless --run is passed)
npm run phase3
npm run phase3 -- --run    # STOP the dev/server first (Chrome profile lock)
```

- AI mode needs Ollama running locally with `qwen2.5:7b` (default); install/pull it with `ollama pull qwen2.5:7b` if missing. Rules mode works without Ollama.
- Change the AI base URL/model by clicking the model badge in the command bar, or with env vars `NEO_AI_BASE_URL` / `NEO_AI_MODEL`.

- Stop `npm run dev` with **Ctrl+C** in its terminal (lets the backend close Chrome cleanly).
- URLs: UI `http://localhost:5173/` (dev) or `http://localhost:3001/` (built UI via `npm run server`); API `http://localhost:3001`.
- On a clean checkout, `.chrome-profile` is created automatically on first launch; run `npm run build` before `npm run server`.

---

## 10. Exact next development task

1. **Finalize Phase 3 (commit/push + final UI check):** _All Phase 3 verification is already done and passing._
   - `screenshots/` is empty and no config file was saved; `npm run build` is current.
   - Stage and commit:
     ```powershell
     git add ai.js aiPlan.js phase3.js automation.js controller.js server.js package.json .gitignore my-project/src/App.jsx PROJECT_STATUS.md
     git commit -m "Phase 3: add local AI action planner with allowlist, limits and stop"
     git push origin main
     ```
   - `npm run dev` is already running; confirm the collapsed sidebar, model badge and one AI command from the UI (already verified in this session).

2. **Following task (next enhancement, not yet required):** add more capable models/providers behind the same `ai.js` adapter interface, richer plan context (e.g. DOM snapshot passed to the model for target resolution), and optional multi-step replanning after a failed action. Keep the allowlist in `aiPlan.js` as the only execution boundary, and preserve screenshots-on-request, visible Chrome, and the tab-beside-Neo behavior.
