# Neo

Neo is a Windows desktop-style app: a minimal command bar in the browser drives a
**visible, persistent Chrome window** through Playwright so plain-English requests become
real browser actions. An **Observe → Think → Act → Verify** agent loop decides one
allowlisted action at a time, verifies the real result, and reports honestly.

> Full design, feature log, test results and API reference live in
> [`PROJECT_STATUS.md`](./PROJECT_STATUS.md). This README is the quick start.

## Quick start

```powershell
# Install (only first time)
npm install
npm --prefix my-project install

# One command: backend (:3001) + Vite (:5173), opens Neo in Chrome
npm run dev
```

- UI: http://localhost:5173 (dev) or :3001 (built UI)
- AI mode needs a provider. Default is **Ollama** (`qwen2.5:7b`) — `ollama pull qwen2.5:7b`.
  Or pick OpenAI / Anthropic / Gemini in the model badge and paste a key.
- Stop with **Ctrl+C** so the backend can close Chrome cleanly.

## Common commands

| Command | What it does |
|---|---|
| `npm run dev` | Backend + Vite + opens Chrome |
| `npm run build` | Build the UI into `my-project/dist` |
| `npm run server` | Backend only (serves built UI if present) |
| `npm test` | Fast unit checks (allowlist + task lifecycle), no network |
| `npm run test:ai` | Live decision checks (needs Ollama) |
| `npm run phase3` | Legacy planner demo |

## Architecture (short)

```
UI (my-project, React+Vite)  ──/api/* + Socket.IO──▶  server.js (Express)
                                                          │
                                            taskManager.js (state, pause, approval, history)
                                                          │
                                            agentEngine.js  (Observe→Think→Act→Verify)
                                              ├─ ai.js / aiFactory.js / providers/*.js
                                              ├─ promptManager.js, toolRegistry.js
                                              └─ aiPlan.js   ← the ONLY execution boundary
                                                          │
                                            automation.js (shared runActions executor)
                                                          │
                                            controller.js (persistent visible Chrome)
```

The model never runs JavaScript, shell or code: every proposed action is validated by
`aiPlan.js` (allowlist, forbidden fields, private-URL blocking) before anything executes.
Sensitive actions (purchase/send/delete) pause for explicit user approval.

## Secrets & local state (gitignored — never commit)

- `neo-ai-config.json` — AI provider config **including API keys**
- `neo-history.json` — last 50 finished tasks (local memory)
- `.chrome-profile/` — persistent Chrome profile
- `screenshots/` — captured pages (auto-pruned to the newest 30)
- `bench_*.js` — throwaway scripts that may read live keys

To use a key without saving it, set env vars instead:
`NEO_AI_PROVIDER`, `NEO_AI_MODEL`, `NEO_AI_BASE_URL`, `NEO_AI_API_KEY`
(or `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY`).

## Requirements

- Windows, Node 18+, installed Google Chrome (Neo uses `channel:'chrome'`, never headless).
