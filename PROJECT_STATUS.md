# Neo — Project Status

_Last updated: 2026-12-26_

Neo is a Windows desktop-style browser-task automation app: a plain-English command bar drives a **visible, persistent Chrome browser** through Playwright. Phases 1–3 (command bar, browser controller, AI planning) are complete and pushed. The agent upgrade is complete: Neo now runs a real **Observe → Think → Act → Verify** agent loop with a modular multi-provider AI layer, a tool registry, recovery/retries, task states with pause/approval, Socket.IO live updates, a richer UI (activity timeline, live preview, task history) and local-first memory.

---

## 1. Project objective and architecture

**Objective:** Let a user type plain-English commands in a minimal monochrome web UI and have Neo perform real browser actions in a visible Chrome window — deciding one action at a time from real page observations, verifying each result, and stopping honestly when the goal is (or is not) achieved.

**High-level architecture**

```
my-project/ (React 19 + Vite 8 + Tailwind v4 UI, http://localhost:5173 in dev)
        │  fetch /api/*  +  Socket.IO (neo:state / neo:event)  (Vite proxies → :3001)
        ▼
server.js (Express 5 + socket.io, http://localhost:3001)
        │  taskManager.js — task states, timeline, pause gate, approval handshake, history
        │
        ├── rules: automation.js parseCommand(command)  (explicit fallback, mode:'rules')
        └── ai (default): agentEngine.js — Observe → Think → Act → Verify loop
                │   promptManager.js  — NEO system prompt + decision messages + memory
                │   ai.js             — decideNextAction / finalizeResponse (provider-agnostic)
                │   aiFactory.js      — provider registry + common chat/test interface
                │   providers/*.js    — ollama | openai | openaiCompatible | anthropic | gemini | crowllm | groq | openrouter
                │   toolRegistry.js   — 18 allowlisted tools + done control tool + sensitivity rules
                ▼
        aiPlan.js  ← THE execution boundary: every proposed action is validated here
                ▼
automation.js  ── shared runActions executor (onStep, stop, per-action timeout, retries)
                ▼
controller.js  ── persistent visible Chrome session (Playwright)
                ▼
Chrome (channel:'chrome', headless:false, persistent profile .chrome-profile/)
```

- **Chat vs task (conversational mode):** `POST /api/run` defaults to `mode:'chat'` → `chatEngine.js`. A normal assistant turn: history + message are sent to the provider; if the model replies in prose, **that prose is the answer and no browser action happens**. Browser tools are used only when the model actually calls one (validated by `aiPlan.js`, executed by `runActions`, real result fed back, max 6 tool rounds per message). `mode:'task'` opts into the strict `agentEngine.js` loop; `mode:'rules'` stays the parser fallback. `ai.decideNextAction(..., {conversational:true})` returns `{kind:'reply'}` for prose; `agentEngine` passes `conversational:false` so automation keeps act-or-done. The UI sends the last 12 chat turns as `history`, shows activity/preview only when an action actually ran, and treats the answer as a normal message.
- **Agent loop:** one decision → one validated action → one real observation per turn. The model sees the goal, the latest page (URL/title/visible elements/tabs), the previous decisions and their real results (including errors), then returns exactly one next step or `done`. Native tool calling is preferred; a JSON decision protocol is the universal fallback (including servers that reject the `tools` parameter, and prose answers that embed JSON).
- **Safety:** the model never executes JavaScript, shell or code. `aiPlan.js` allowlists actions/fields, blocks `javascript:`/`file:` URLs and **private/localhost targets for AI plans** (`allowPrivateUrls`, default off), and rejects code-like fields. Sensitive actions (purchase/delete/send patterns, payment URLs) hit an approval gate that pauses the run until the user approves or declines in the UI.
- **Single shared Chrome window, tab-based:** the Neo app is the first tab; each command runs in the task tab beside it and stays focused afterwards; `closeTab` never closes the Neo tab. Chrome stays open between commands; screenshots are taken only when requested (final screenshot on request, or the user-enabled live preview).
- **Two planners, one executor:** AI is the default (`mode:'ai'`); the deterministic rule parser remains an explicit fallback (`mode:'rules'`). Both feed the same `runActions` executor.
- **Dev runner:** `npm run dev` starts backend (:3001) + Vite (:5173) and opens Neo in Chrome.

---

## 2. Technologies and dependencies

**Backend / automation (root `package.json`, CommonJS)**

| Package | Version | Use |
|---|---|---|
| `playwright` | ^1.66.0 | Browser automation, persistent context, CDP window maximize |
| `express` | ^5.3.0 | HTTP API + static file serving |
| `cors` | ^2.8.6 | Enabled on the API |
| `socket.io` | ^4.8.4 | **Live task state/event streaming to the UI** (`neo:state`, `neo:event`) |
| `tailwindcss` + `@tailwindcss/vite` | ^4.3.5 | Tailwind v4 in `my-project/vite.config.js` |
| — | — | No database; local-first (unused `dotenv`/`mongoose` removed) |

**Frontend (`my-project/package.json`, ESM)**

- React 19, Vite ^8.4, `@vitejs/plugin-react`, `@tailwindcss/vite`, `oxlint`
- **`socket.io-client`** — live activity timeline, approval prompts, task history
- Styling: Tailwind v4, four selectable themes in `index.css` - default light (cool gray rails, near-white canvas, white cards, charcoal accents), Washi paper, Graphite dark (canvas `#111216`, sidebar `#17181D`, panel `#1C1E24`, cards `#22242B`, borders `#30323A`, text `#F3F4F6` / `#9699A5`), and moonlit indigo. Combined UI direction: Inter typography (13px supporting UI, 16px conversation text at 1.55 line-height, 14px chat-history rows, 11px/600 uppercase labels at 0.06em tracking, JetBrains Mono 12px restricted to technical logs, step counters and raw URLs) and a compact Linear-style chat rail with a Cmd/Ctrl+K search shortcut; Arc-style floating live-browser panel (rounded card, URL chrome, quiet tab pills); Raycast-style compact 32/28px controls and 8px button radius; Claude-style clean conversation (soft user bubble, plain assistant prose, subtle execution plan).
- Persistence: chat history in `localStorage['neo.chats.v1']`; sidebar width `neo.sidebar.width`

**AI providers (modular adapters in `providers/`)**

| Provider id | Default base URL | Default model | Key env vars |
|---|---|---|---|
| `ollama` (default) | `http://localhost:11434` | `qwen2.5:7b` | none required |
| `openai` | `https://api.openai.com/v1` | `gpt-4o-mini` | `OPENAI_API_KEY` / `NEO_AI_API_KEY` |
| `openaicompatible` | (user-set) | `gpt-4o-mini` | `OPENAI_API_KEY` / `NEO_AI_API_KEY` |
| `anthropic` | `https://api.anthropic.com` | `claude-3-5-sonnet-latest` | `ANTHROPIC_API_KEY` / `NEO_AI_API_KEY` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta` | `gemini-3.1-flash-lite` | `GEMINI_API_KEY` / `NEO_AI_API_KEY` |
| `crowllm` | `https://crowllm.com/v1` | `glm-5.3-flash:free` | `CROWLLM_API_KEY` / `NEO_AI_API_KEY` |
| `groq` | `https://api.groq.com/openai/v1` | `openai/gpt-oss-120b` | `GROQ_API_KEY` / `NEO_AI_API_KEY` |
| `openrouter` | `https://openrouter.ai/api/v1` | `prime-intellect/intellect-4:free` | `OPENROUTER_API_KEY` / `NEO_AI_API_KEY` |

Retired Gemini models (e.g. `gemini-2.0-flash`) saved in an old config are migrated transparently to the provider's current default model on load.

Keys are stored per provider in gitignored `neo-ai-config.json` or read from env. The API only ever returns `hasApiKey` / `apiKeySource` — **never a raw key**.

**Config defaults:** `temperature 0.2`, `contextLength 8192` (Ollama `num_ctx`), `maxActions 15`, `retries 2`, `actionTimeoutMs 25000`, `planTimeoutMs 90000`, `answerTimeoutMs 45000`, `taskTimeoutMs 480000`, `allowPrivateUrls false`.

**Browser / platform:** Windows, Node 18+, installed Chrome (`channel:'chrome'`, `headless:false`), persistent `.chrome-profile/` (gitignored), never headless.

**Chrome sandbox & flags:** Playwright appends `--no-sandbox` unless `chromiumSandbox:true`; `controller.launchBrowser` now passes `chromiumSandbox:true`, so that banner is gone (`NEO_CHROME_SANDBOX=0` or `chromeSandbox:false` re-enables it). The second banner, *"unsupported command-line flag: --disable-blink-features=AutomationControlled"*, came from Neo's own stealth arg; it is now **off by default** via `stealthEnabled()` (`NEO_CHROME_STEALTH=1` / `chromeStealth:true` turns it back on if a site serves bot checks). Both launches share `launchOptions()`, retry 3× with backoff (Windows profile-lock / Defender races), and the sandbox path falls back once to `--no-sandbox` (remembered) if the sandbox blocks startup. Net result: zero unsupported-flag banners by default; Google search still works without CAPTCHA.

**Git:** repo `C:\Project_Neo`, branch `main` → `origin/main` (`SameerBiswal1/Project_Neo`). Do not commit `node_modules/`, `.chrome-profile/`, `dist/`, `screenshots/`, `neo-ai-config.json`, `neo-history.json`.

---

## 3. Features completed

### Phase 1 — Command bar & browser control (committed)
- Monochrome React chat UI, "What's on your mind today?" empty state, OpenCode-style command bar (mic, model badge/settings, send/Stop), no tool chips or mode toggle.
- Sidebar: new chat, pin/rename/delete, resizable (240–480 px, persisted), single toggle button, NEO wordmark.
- Express server, `/screenshots` static, auto-open Chrome, graceful shutdown, `scripts/dev.js` one-command dev stack.

### Phase 2 — Browser controller (committed)
- `controller.js`: persistent visible Chrome, site aliases, open/click/type/press/scroll/search/openResult/read/screenshot/back/forward/wait, DOM snapshot + link extraction, tab management (`listTabs`, `openNewTab`, `switchTaskTab`, `closeTabByIndex` — never closes the Neo tab), CAPTCHA-friendly verification pause (never bypasses `/sorry/`).

### Phase 3 — Multi-provider AI planning (committed)
- `ai.js` + `aiPlan.js`: provider adapters, JSON plan extraction, strict allowlist validation, bounded replanning, verification pause, stop, `phase3.js` demo (`npm run phase3`).

### Agent upgrade (this session — P1–P13, all implemented)
- **P1+P2 — Agent engine (`agentEngine.js`):** the core loop. Real observation (URL/title/elements/tabs) each turn → one decision → allowlisted action → shared guarded executor → verification → next decision. Guards: max 15 actions, 8-minute task deadline, 6 consecutive failures, max 2 repeats of the same failed action, "done" rejected until at least one action actually ran, honest final report (`finalizeResponse`) that states limitations when not completed.
- **P3–P7 — Modular providers (`providers/*.js` + `aiFactory.js`):** one common `{text, toolCalls}` interface for `ollama`, `openai`, `openaiCompatible`, `anthropic`, `gemini`, `crowllm`; native tool calling per wire protocol (Ollama `tools`, OpenAI `tools`+`response_format` retry, Anthropic `tool_use`/`input_schema`, Gemini `functionDeclarations`, CrowLLM OpenAI-style `tools`+`tool_choice`); `ai.js` slimmed to provider-agnostic config/prompts/decisions; `decideNextAction` prefers native tool calls, parses JSON from prose answers, and retries once in strict JSON mode. A `done` control tool lets models report completion natively.
- **P8 — Tools & observation (`toolRegistry.js`, extended `aiPlan.js`):** 18 allowlisted tools + `done` (19 provider schemas) covering the full required set (`navigate, click, type, fill, scroll, pressKey, goBack, goForward, inspectPage, getPageText, getLinks, takeScreenshot, waitForPage, openNewTab, switchTab, closeTab` + `search/openResult`) with aliases; observations carry goal, page, elements, tabs and per-action results.
- **P9 — Recovery:** validation failures and action failures are fed back to the model with the real error so it can choose an alternative; same-action repeat limit; per-action timeout/retry via `runActions`; stop wins everywhere (including mid-pause and mid-approval).
- **P10 — Task management + Socket.IO (`taskManager.js`, `server.js`):** states `pending → planning → running → (waiting_approval | paused) → completed | failed | cancelled` with real cooperative **pause/resume** (`/api/pause`, `/api/resume`), **approval gate** (`/api/approve`) for sensitive actions (3-minute timeout ⇒ auto-reject), stop (`/api/stop`), task history (`/api/tasks`), and Socket.IO streaming (`neo:state` snapshot on connect + every change, `neo:event` per timeline event).
- **P11 — UI (`App.jsx`):** Socket.IO live updates (replaces pure polling; polling kept as fallback), **activity timeline** with timestamps in each run card, **pause/resume/stop controls**, **approval banner** (Approve/Decline with the exact action shown), **live browser preview** toggle (`GET /api/preview`, screenshots only while toggled on), and **task history in the sidebar** (status dot + command, click to re-run). Vite proxies `/socket.io` with `ws:true`.
- **P12 — Memory:** finished tasks persist to gitignored `neo-history.json` (last 50, steps/timing/result), the last 5 are injected into the system prompt as "Recent task memory", and the sidebar shows them.
- **P13 — Safety & tests:** private-network blocking, approval gate, code/JS-URL rejection all unit-tested; `npm test` (fast, no network) and `npm run test:ai` (needs Ollama) scripts added; honest TEST 1–9 results in section 7.

---

## 4. Features currently in progress

- None. All planned stages (P1–P13) are implemented, tested and committed.

---

## 5. Features remaining / known gaps

- **Cloud providers:** **Gemini is live-verified** (a saved key in the UI works; `gemini-3.1-flash-lite` completed `Search for lofi music on YouTube and open the first video` → real video opened; one transient 503 "high demand" was recovered by retrying). **CrowLLM (GLM 5.3 Flash free) is live-verified** — `providers/crowllm.js` speaks the OpenAI-compatible gateway at `https://crowllm.com/v1` with the zero-cost model `glm-5.3-flash:free`; native tool calls work and the same YouTube task completed in 59 s. Free-shelf latency is dominated by upstream load: the same request ranged 0.5–27 s and burst-rate-limited with HTTP 429. Neo's mitigations: `reasoning_effort: 'low'` on GLM flash models (median ~8.4 s → ~0.6 s per step in a 6-pair A/B test), short jittered 429 retries honouring `Retry-After`, and automatic per-request fallback through `fallbackModels` (default `glm-4.7-flash:free`, editable in the model menu as "Fallback models"). GLM-5.3-Flash forces thinking (cannot be disabled) and reasoning tokens count against `max_tokens` (8192). **OpenAI / Anthropic / openaiCompatible remain UNVERIFIED** — no keys available; only graceful error paths exercised.
- Added (live preview): a real **live preview of the task tab** in the Neo web app, streamed over Socket.IO. `controller.startPreview/stopPreview` run a CDP `Page.startScreencast` on the current task tab (never the Neo app tab) and rebind to a new active tab if it changes; `server.js` shares one screencast across viewers (`neo:preview:start|stop`, `neo:frame`, `neo:preview:status`, ~5 fps throttle) and only streams while a client is watching; the UI auto-enables preview at run start, shows a LIVE badge, and falls back to a snapshot if screencast is unavailable. Verified live: multiple JPEG frames (14-39 KB) streamed across navigations.
- Resolved (app-tab protection): the automation can no longer attach to the Neo app tab. New guards: `isAppPage()` (identity + origin match, via `originOf`), `resolveAppPage()` (re-identifies the Neo tab after reloads), `ensureTaskPage` refuses to alias/adopt the app tab (creates a new tab instead), `currentTaskPage`/new-tab adoption (`clickElement`, `openSearchResult`) pick the last *non-app* page, and `switchTaskTab` rejects the app tab. This fixes the "Neo tab closes / does random things" symptom caused by `ensureTaskPage` previously adopting `pages[0]` (the Neo tab) when `appPage` was momentarily unknown.
- Resolved (background-task focus fix): the task tab no longer steals focus during a run. All per-action `bringToFront()` calls were removed from `ensureTaskPage`, `clickElement`/`openSearchResult` new-tab adoption, `takeScreenshot`, `openNewTab` and `switchTaskTab`; the tab is only focused when there is no Neo tab to protect (or at startup/CAPTCHA). Verified live that Playwright drives background tabs (clicks/navigation over CDP work without focusing), so the user stays on the Neo tab while the task acts behind it. Also fixed: closing the task tab by hand no longer opens/focuses a new task tab on the next status check, AND a mid-run close is a clean stop (`isTaskTabClosed()` is folded into the engine's and executor's stop checks; the task ends `cancelled` with "Task tab was closed." instead of a failed-action error). A per-page `close` listener (`watchTaskPage`) flags `taskTabClosedByUser` and returns focus to the Neo app tab; `ensureTaskPage()` throws for actions in that state (never acting on the chat UI) and only a new run (`startTaskTab()`) reopens and focuses a task tab.
- Resolved (glitch/perf pass): (a) unified Gemini default to `gemini-3.8-flash` in `providers/gemini.js` (was diverging at `gemini-3.1-flash-lite`, so retired-model migration picked the wrong model); (b) `agentEngine` reuses the action's own page info + one DOM snapshot instead of two `getPageInfo` calls per step; (c) system prompt sends names-only tool list when native tool schemas are present (~1.7 KB saved per turn); (d) `decideNextAction` fires at most one strict-JSON fallback request (no double round-trip on prose answers); (e) UI live preview captures only when the run's step signature changes (was a blind 2.5s screenshot loop).
- Resolved (hygiene pass): removed unused deps (`dotenv`, `mongoose`); screenshots auto-prune to the newest 30 (`pruneScreenshots` in `controller.js`); rules/legacy planner results now report `completed:true` (they previously omitted it and were silently recorded as FAILED by `server.js`); throwaway `bench_*.js` scripts deleted and gitignored; `README.md` added.
- Optional future work: multi-task queue (single run at a time by design), richer parser synonyms, streaming token output, deduplicating rule-parser URL logic vs `aiPlan.js`.
- The agent cannot hard-kill an in-flight Playwright action; stop takes effect at the next check point (action timeout still applies).

---

## 6. Important files and their purposes

| Path | Purpose |
|---|---|
| `agentEngine.js` | **Agent loop** (Observe→Think→Act→Verify): observations, decisions, validation, execution, recovery, approval/pause hooks, honest final report. |
| `promptManager.js` | NEO system prompt (identity + loop + decision protocol), decision messages (full last 2 turns, trimmed older), memory section, final-report prompt. |
| `toolRegistry.js` | 18 tool schemas + `done`, `toolSummary()`, `toProviderTools()`, `isSensitiveAction()` (purchase/delete/send/payment patterns). |
| `aiFactory.js` | Provider registry, `resolveApiKey`, `chatWithProvider` (timeout + stop watchdog), `testWithProvider`. |
| `providers/*.js` | `shared.js` helpers + per-provider adapters: `ollama`, `openai`, `openaiCompatible`, `anthropic`, `gemini`. |
| `ai.js` | Provider-agnostic config (load/save/sanitize/limits), `planCommand`/`replanCommand` (legacy), `decideNextAction`, `finalizeResponse`, `testConnection`, `extractJson`. |
| `aiPlan.js` | **Execution boundary.** Allowlist + aliases, private-URL blocking, type/length limits, code-field rejection, `describeAIAction`. |
| `taskManager.js` | Task lifecycle, timeline, pause gate, approval handshake, history persistence (`neo-history.json`). |
| `server.js` | Express + socket.io API (see section 8), task wiring, approval/pause endpoints, preview, static dist/screenshots. |
| `automation.js` | Shared `runActions` executor (stop/timeout/retries) + rule parser; exports `runActions` for the engine. |
| `controller.js` | Persistent visible Chrome + all browser actions incl. tabs/forward/inspect/links. |
| `phase1.js`/`phase2.js`/`phase3.js` | Milestone demos (`npm run phase1/2/3`, `phase3 -- --run` executes; stop the dev server first — Chrome profile lock). |
| `test_stage1.js` | 27 unit checks: allowlist/aliases/private-URL/code rejection/sensitivity/tool schemas/prompt building. |
| `test_tasks.js` | 9 unit checks: task lifecycle, pause gate, approval handshake, history. |
| `test_decide.js`, `test_goaldone.js` | Live AI decision checks (need Ollama): navigate/done/evaluate + goal-drift guard. |
| `scripts/dev.js` | One-command dev stack (backend + Vite + opens Chrome). |
| `my-project/src/App.jsx` | Full React UI: socket live updates, activity timeline, run controls, approval banner, live preview, task history sidebar, provider settings, localStorage chats. |
| `my-project/vite.config.js` | Tailwind plugin + proxy: `/api`, `/screenshots`, `/socket.io` (ws) → :3001. |
| `neo-ai-config.json`, `neo-history.json` | Gitignored runtime state (AI config; task memory). |

---

## 7. Test results (honest)

| # | Test | Result |
|---|---|---|
| 1 | Live agent run `Open Google.` (AI, Ollama, real Chrome) | **PASS** — completed, correct title/URL, timeline events emitted (3 runs, incl. after restarts) |
| 2 | Decision loop (`npm run test:ai`: navigate → done → evaluate) | **PASS** — 2/2 runs, native tool call + JSON fallback both exercised |
| 3 | Security allowlist (`npm test` → `test_stage1.js`, 27 checks) | **PASS** — localhost/private IP blocked, `javascript:`/code fields rejected, aliases/bare domains/sensitivity correct |
| 4 | Task lifecycle + pause/resume (`test_tasks.js`, 9 checks + live) | **PASS** — live `/api/pause` → `paused:true`, `/api/resume` → `paused:false`; stop unblocks a paused run |
| 5 | Complex task `Search for MERN stack tutorials on YouTube and open the best result` | **PASS** (after fix) — search → open result #1 → real video page; 11 timeline events. First attempt failed honestly (`query must be text`): the model nested JSON args under `"arguments"` — fixed by unwrapping in `parsedToDecision` + clearer prompt |
| 6 | Rules-mode fallback `open wikipedia.org` (`mode:'rules'`) | **PASS** — `mode:rules`, correct page |
| 7 | Stop mid-run | **PASS** — `stopped:true` response, task status `cancelled` in history |
| 8 | Config API + key safety + connection test | **PASS** — defaults correct (temp 0.2, ctx 8192, max 15, retries 2), no raw keys ever returned, Ollama test lists 3 models |
| 9 | Cloud providers | **Gemini PASS (live, with real key)** — completed the lofi-YouTube task on `gemini-3.8-flash`. **OpenAI / Anthropic / openaiCompatible UNVERIFIED** (no keys; graceful errors only: OpenAI → real 401 "Missing bearer", Anthropic → "API key required", openaiCompatible without base URL → clear config error). Bugs found & fixed while verifying Gemini: (a) saved API keys were stripped from the public config object used by the engine, so only env keys reached providers — now the runtime config keeps keys and the chat wrapper re-attaches them; (b) `gemini-2.0-flash` was retired by Google (404) — default is now `gemini-3.8-flash` with automatic migration of retired saved models |

Additional checks: `node --check` on all backend files; `npm run build` (UI compiles, dist contains socket + provider code); Socket.IO polling handshake `200 {"sid":…,"upgrades":["websocket"]}`; `/api/preview` returns a screenshot URL; `/api/tasks` history correct; `npm run phase3` (legacy planner) still works; a real run launched **from the UI** (`open youtube and play a random video`) completed with 3 steps / 18 events / history entry.

**Environment quirks hit during testing (transient, not code bugs):** one Ollama CUDA crash (auto-recovered, plain chat re-verified), one `ERR_NETWORK_CHANGED` network blip, and a false-positive key-leak check caused by my own case-insensitive regex matching `apiKeySource`.

---

## 8. Database structure and API endpoints

**Database: none** (local-first). Persistent state:

- `localStorage['neo.chats.v1']` — chat history (schema unchanged from earlier phases; assistant messages additionally carry `timeline`, `paused`, `approval`).
- `localStorage['neo.sidebar.width']` — sidebar width.
- `neo-ai-config.json` (gitignored) — AI config incl. per-provider keys.
- `neo-history.json` (gitignored) — last 50 finished tasks: `{ id, command, mode, status, steps, events, createdAt/startedAt/endedAt, durationMs, error, title, url, answer, completed }`.
- `screenshots/screenshot-<ts>.png` (gitignored).

**HTTP API (Express, port 3001):**

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/status` | `{ running, steps, currentIndex, mode, stopRequested, status, paused, approval, timeline, history, ai }` |
| POST | `/api/run` | `{ command, mode? }` → `200 { ok, title, url, steps, screenshot, content, answer, links, plan, mode, completed, timeline, taskId }`; `409` while running; `500` includes `steps`+`timeline`; stopped → `200 { ok:false, stopped:true, … }` |
| POST | `/api/stop` | Cooperative stop (wins over pause and approval) |
| POST | `/api/pause` / `/api/resume` | Pause between steps / resume |
| POST | `/api/approve` | `{ verdict: "approved"\|"rejected" }` for the pending sensitive action |
| GET | `/api/tasks` | `{ task: {…current}, history: [...] }` |
| GET | `/api/preview` | On-demand screenshot URL (live preview only while the user toggles it) |
| GET/POST | `/api/ai/config` | Read/update config (never returns raw keys) |
| POST | `/api/ai/test` | Connection test / model listing (accepts draft overrides) |
| GET | `/screenshots/<file>` | Static screenshots |
| GET | `/*` | Built UI when `my-project/dist` exists |

**Socket.IO (same server):** on connect → `neo:state` full snapshot; on every change → `neo:state`; per timeline event → `neo:event` `{ at, type: status|action|result|error|approval|done, label, … }`.

**Frontend calls:** `POST /api/run` (always `mode:'ai'`), Socket.IO for live state/events (350 ms polling kept as fallback), `POST /api/stop|pause|resume|approve`, `GET /api/preview` while preview is on, `GET/POST /api/ai/config`, `POST /api/ai/test`, `GET /api/tasks` on load.

---

## 9. Commands to run the project

```powershell
# Install (only if node_modules are missing)
npm install
npm --prefix my-project install

# One-command dev: backend (:3001) + Vite (:5173), opens Neo in Chrome
npm run dev

# Build UI into my-project/dist (served by `npm run server`)
npm run build

# Backend only / Vite only
npm run server
npm run dev:web

# Tests
npm test          # fast unit checks (allowlist + task lifecycle), no network
npm run test:ai   # live AI decision checks, needs Ollama

# Milestone demos (STOP the dev server first — Chrome profile lock)
npm run phase1
npm run phase2
npm run phase3            # planner demo (needs Ollama, no browser)
npm run phase3 -- --run   # also executes the plan (needs Ollama + browser)
```

- AI mode needs Ollama running with `qwen2.5:7b` (`ollama pull qwen2.5:7b`). Rules mode works without it.
- Change provider/model/key via the model badge in the command bar, or env vars `NEO_AI_PROVIDER`, `NEO_AI_BASE_URL`, `NEO_AI_MODEL`, `NEO_AI_API_KEY` (+ `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY`).
- Stop `npm run dev` with **Ctrl+C** (lets the backend close Chrome cleanly).
- URLs: UI `http://localhost:5173/` (dev) or `:3001` (built UI); API `http://localhost:3001`.

---

## 10. Exact next development task

All planned work (P1–P13) is done, tested and committed. The only open verification gap:

1. **Verify the remaining cloud providers with real keys** (TEST 9): OpenAI, Anthropic and openaiCompatible are implemented but not executed live. Gemini is verified. Add a key in model settings, run `Test`, then one live command per provider.
2. Optional polish: multi-task queue, screenshot cleanup, removing unused deps (`dotenv`, `mongoose`).

---

## Accuracy & speed upgrade (intent router, tolerant validation, user memory)

Backend-only changes — no UI file was touched.

- **`intentRouter.js` (new) — instant deterministic commands.** Clear browser commands ("scroll down", "go back then take a screenshot", "open github and search for neo", "open the 3rd result", "type hi in the search box", "open youtube in a new tab", …) are parsed into the same allowlisted actions the model would produce and run with **zero model rounds** (each round was 10-20s and the most common source of wrong tool picks). It is **all-or-nothing**: if any clause is unclear, questions, delegated choices ("as you like"), and anything sensitive (buy/send/log in/delete/password…) return `null` and go to the model path with its approval gate. Every action still goes through `aiPlan.validatePlan`; YouTube searches go straight to the results URL; a redundant "open site" before a search on the same site is dropped; `openResult` is verified (the URL must actually change).
- **Recovery instead of dead ends.** If a router step fails part-way, `chatEngine` hands the request to the model together with the steps already done and the real error ("do not repeat completed steps"), instead of reporting a failure.
- **Fixed silently dropped instructions.** The old single-intent fast paths cut anything after "then/and" (e.g. "search X on github then scroll down" only searched). They now decline so the router/model handles the whole request.
- **`aiPlan.js` — tolerant validation (still strict about safety).** Fixed `opentab`/`newtab`/`switchtab`/`closetab` aliases that mapped to a lowercase name matching no case (the tab URL was silently lost). Added repair for what models actually send: role-prefixed targets (`button: "Sign in"`), ordinal/string indexes (`first`, `#3`, `2nd`), direction/key synonyms (`page down`, `Arrow Down`, `Return`), alternative argument names (`label`, `value`, `q`, …) and generic sites (`the web`). Forbidden fields, private-URL blocking and scheme checks are unchanged (covered by tests).
- **`userMemory.js` (new) — local memory + instant replies.** Things the user explicitly tells Neo ("my name is …", "I live in …", "remember that …") are saved to `neo-user-memory.json` (gitignored) and injected into the chat and task prompts. Greetings, thanks and "what's my name?" are answered instantly with no model call (the screenshot case where Neo claimed it had no memory). "forget my name" / "forget everything about me" wipes it.
- **`agentEngine.js`:** when the model finishes with a factual `done` message and nothing was read from a page, that message is the report — the extra `finalizeResponse` model call is skipped.
- **Tests:** `npm test` now also runs `test_intent.js` (router, validation, memory) and `test_router_flow.js` (engine flow with a fake browser and fake model: zero model calls for routed commands, failure → model hand-off, unverified result caught).

---

## Intelligence layer port (selective, on the existing stack)

Ported the useful ideas from the `enhancing-neo-intelligence-architecture` zip into the existing Express + Socket.IO + Vite app. Not adopted: Next.js/TypeScript/PostgreSQL/Drizzle rewrite, zip browser controller, zip providers, SSE transport, starter UI. Everything remains local-first JSON — no database.

- **Per-conversation context (`conversationContext.js`, gitignored `neo-conversation-context.json`):** keyed by the UI chat id (`conversationId` sent from `App.jsx`), stores the current page, previous page, last search/query/site/results, important entities, recent turns and any pending clarification. Bounded (`30` chats, `10` results, `6` turns) and isolated per chat.
- **Deterministic follow-ups (`followUpResolver.js`):** resolves “open the second one / best / last / next”, “make it five instead”, “show me ten results”, “search on github instead”, “do the same on wikipedia”, “compare the first two”, “find something better / similar”, “open previous website”, “go back”, etc. from stored context with **zero model calls**. Fresh commands (`scroll down`, `open github`, explicit site searches) stay on the normal fast path.
- **Clarification instead of guessing:** missing context or ambiguous modifications ask a short question and store it as pending; the answer (“github”, “2”, “cats”, “lofi”) is resolved deterministically on the next turn. Fresh specialized commands (WhatsApp send/call, YouTube trailer) are not swallowed as clarification answers. Clear follow-ups override an older pending clarification.
- **Grounded page Q&A (`ai.answerFromPage` + `ai.extractivePageAnswer`):** questions like “what is this page about?”, “is this course suitable for beginners?”, “is it free?”, “is this good?” read only the real live task page (never spawn Chrome just to answer) and answer from its title/headings/text; the model is constrained to that page, with a deterministic extractive fallback that avoids negated matches. With no live page, Neo asks which page to open.
- **Strict verification + recovery (`verification.js`):** `verifyActionOutcome` checks each navigate/search/openResult/click/back/forward/read against real before/after URL, title, results, DOM change or content (including CAPTCHA detection); `verifyGoalAchievement` flags unrecovered failures, results left un-opened, and incomplete/empty actionable goals. Failed `openResult` steps recover by navigating directly to the saved result URL (`recoveryAttempts`, `recovered`).
- **Response metadata (backwards compatible):** `/api/run` still returns the existing shape; results now also carry optional `verification`, `recoveryAttempts`, `followUp`, `intent`, `pageAnswer`, `clarification` and `recovered`, and timeline `result` events include verification `{ passed, summary }`.
- **Groq provider (`providers/groq.js`):** OpenAI-compatible adapter for `openai/gpt-oss-120b` (`max_completion_tokens`, `reasoning_effort`, native tools, JSON-mode retry); key lives only in gitignored `neo-ai-config.json` under `apiKeys.groq`. Tool-call history is normalized before replay; mic send-race in the UI is fixed.
- **OpenRouter provider (`providers/openrouter.js`):** OpenAI-compatible adapter for `https://openrouter.ai/api/v1` with fast tool-capable free model `prime-intellect/intellect-4:free` as the default (native tools, `tool_choice`, JSON mode with plain-text retry, `429`/`Retry-After` backoff, `/key` + `/models` connection test); key lives only in gitignored `neo-ai-config.json` under `apiKeys.openrouter`. Never returned by the config API. Avoid `openrouter/free` as the default: its random per-request routing sometimes picks models that ask questions, skip tool calls or stall for 30–90s, leaving browser tasks stuck on "Running".
- **Tests:** `npm test` runs `test_neo_intelligence.js` too — 19 checks covering context persistence/isolation, resolver + clarifications, strict verification/recovery, extractive page answers, and full engine flows with fake browser/model (follow-ups, count/site modifications, compare, saved-link recovery, unrecovered failure, grounded/no-live-page Q&A) with zero model calls on deterministic paths.
