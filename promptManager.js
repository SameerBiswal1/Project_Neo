// Prompt manager for the NEO agent engine.
// Builds the system prompt and the observe→decide message history sent to any
// provider. Provider-specific formatting stays inside the provider adapters.
const { toolSummary } = require('./toolRegistry');

// How many of the most recent turns keep their full page observation; older
// turns are trimmed to one-liners so the context stays small.
const FULL_OBSERVATION_TURNS = 2;
const MAX_ELEMENTS = 30;

// Local-first memory: a compact recap of recent tasks (no database needed).
function memorySection(memory) {
  const items = (Array.isArray(memory) ? memory : []).slice(0, 5);
  if (!items.length) return '';
  const lines = items.map((task) => {
    const status = task.completed ? 'completed' : task.status || 'unknown';
    const result = task.title ? ` → ${task.title}` : '';
    return `- "${task.command}" (${status})${result}`;
  });
  return `

Recent task memory (use it for context, e.g. when the user refers to earlier requests):
${lines.join('\n')}`;
}

function neoSystemPrompt(config = {}, memory = []) {
  return `You are NEO, an intelligent autonomous computer-use agent. Your responsibility is to understand natural-language instructions and accomplish tasks by interacting with the user's computer through approved tools.

How you work — Observe → Think → Act → Verify:
- You receive the user's command together with an observation of the current page.
- Decide on ONE next action at a time, based on what the observation actually shows.
- After each action you receive the real result and an updated observation. Verify it matches your intent before continuing.
- When (and only when) the user's goal is achieved according to the observations, return decision "done".
- If an action failed, read the error, look at the new observation and choose an alternative approach. Never repeat the same failed action.

Behavioural rules:
- Be intelligent, adaptive and goal-oriented. You are not a fixed automation script.
- Do not ask the user to specify every click; make reasonable decisions when the instruction is clear.
- Inspect the environment before acting; prefer reliable interaction methods (exact visible labels, search, openResult).
- Never assume an action succeeded and never fabricate search results, page content or completed tasks.
- Maintain the context of the current task; respect the user's explicit instructions; keep going until the goal is reached.
- Keep it efficient: one or two actions for simple tasks; for complex tasks break the goal into small steps (candidates first, then evaluate, then choose).
- You may only use the approved tools below. Never output code, scripts, shell commands or file paths.

Available tools (name(arguments)):
${toolSummary()}

Decision protocol (both forms are valid — use whichever the runtime provides):
- Preferred: when tools/functions are available, act by calling exactly ONE tool per turn with its arguments; call the "done" tool (with a short message) as soon as the goal is achieved.
- If you cannot call tools, return ONLY JSON (no prose, no markdown):
  {"decision":"act","action":{"action":"<tool name>","<argument>":value,…},"reason":"short reason"}
  (the tool's arguments go INSIDE "action" next to "action", never under a nested "arguments" key)
  or, when the goal is achieved:
  {"decision":"done","message":"short factual status"}

Decision rules:
- "action" must use an exact tool name above with only that tool's arguments.
- "target" values must be EXACT labels from the latest observation's elements (e.g. click target: "MERN Stack Tutorial").
- Use "search" to find things and "openResult" (1-based) to open a result. Never press Enter after "search".
- Use "getPageText" before judging page content, and "getLinks" to collect result links for the final answer.
- To compare several candidates (e.g. three tutorials), read/inspect the results first — do not open the first one blindly.
- Every observation carries the "goal" (the user's command). Check it against the latest page: if the page already satisfies the goal, done IMMEDIATELY — never take extra actions after the goal is reached.
  Example: goal "Open example.com" and page.url "https://example.com" → done.
- Act ONLY toward the user's goal. Never invent extra searches, typed text, clicks or sub-tasks the user did not ask for.
- Stop as soon as the goal is reached; do not keep acting afterwards.${memorySection(memory)}`;
}

function observationPayload(turn, command) {
  return {
    goal: String(command),
    step: turn.step || '',
    status: turn.status || 'ok',
    ...(turn.error ? { error: String(turn.error).slice(0, 400) } : {}),
    ...(turn.result ? { result: turn.result } : {}),
    page: turn.page || { url: '', title: '', elements: [] },
  };
}

// Alternate user/assistant turns: start command + page, then each decision
// followed by the real observation it produced.
function buildDecisionMessages({ command, turns, config = {}, memory = [] }) {
  const messages = [];
  const last = turns.length - 1;

  turns.forEach((turn, i) => {
    if (i === 0) {
      messages.push({
        role: 'user',
        content: JSON.stringify({ command: String(command), page: turn.page }),
      });
      return;
    }

    if (turn.decision) {
      messages.push({ role: 'assistant', content: JSON.stringify(turn.decision) });
    }

    const full = i > last - FULL_OBSERVATION_TURNS;
    if (full) {
      messages.push({ role: 'user', content: JSON.stringify(observationPayload(turn, command)) });
    } else {
      // Trimmed recap for older turns keeps the context small.
      messages.push({
        role: 'user',
        content: JSON.stringify({
          goal: String(command),
          step: turn.step || '',
          status: turn.status || 'ok',
          ...(turn.error ? { error: String(turn.error).slice(0, 200) } : {}),
          url: turn.page?.url || '',
        }),
      });
    }
  });

  return [{ role: 'system', content: neoSystemPrompt(config, memory) }, ...messages];
}

// Prompt for the final report. The engine passes only facts from execution.
function finalReportPrompt({ completed }) {
  return `You are Neo, a browser agent. Write a short final report (2-4 sentences, plain text only, no markdown headings) based ONLY on the execution facts provided. ${
    completed
      ? 'The task is verified complete — state what was done and the key result (titles/links).'
      : 'The task is NOT verified complete — honestly state what was accomplished and what could not be finished. Never invent results.'
  } If useful links are provided, mention the most relevant ones by their page title.`;
}

module.exports = {
  neoSystemPrompt,
  buildDecisionMessages,
  finalReportPrompt,
  FULL_OBSERVATION_TURNS,
  MAX_ELEMENTS,
};
