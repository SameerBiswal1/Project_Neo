// NEO chat engine — a normal AI assistant that *can* use the browser.
//
// This replaces the "every message is a task" behaviour of the original
// agent loop. A message is answered conversationally by default; browser
// tools are only invoked when the model actually decides to use one, and even
// then the engine returns to conversation mode instead of looping forever.
//
// Flow per turn:
//   1. Send the chat history + the user's message (plus one system prompt that
//      describes the tools) to the provider.
//   2. If the model replies with text → that text IS the answer. Loop ends.
//   3. If the model calls a tool → validate it through aiPlan.js, execute it
//      with the shared guarded executor, feed the real result back, and ask
//      again (bounded by maxBrowserActions, so a chat can never turn into an
//      unbounded automation run).
const ai = require('./ai');
const promptManager = require('./promptManager');
const { validatePlan, describeAIAction } = require('./aiPlan');
const { isSensitiveAction } = require('./toolRegistry');
const { runActions, StopError } = require('./automation');
const {
  getBrowser,
  startTaskTab,
  isTaskTabClosed,
  getPageInfo,
  getPageSnapshot,
  listTabs,
  IN_USE,
} = require('./controller');

const MAX_HISTORY_MESSAGES = 12;
const MAX_TOOL_ROUNDS = 6; // cap on browser actions per single message
const MAX_FAILURES = 3;
const OBSERVATION_ELEMENTS = 30;

// Local models often "answer" an explicit browser request with prose instead
// of calling a tool ("Sure, opening YouTube now.") — a lie, since nothing
// happened. Detect that an action was asked for, so the engine can retry with
// a strict instruction to actually use the tool.
const ACTION_INTENT = /\b(open|go to|goto|visit|load|launch|browse to|navigate to|show me|take me to|pull up)\b/i;
const CONVERSATIONAL = /\b(how|why|what|who|when|where|explain|summar|describe|tell me about|difference|meaning|opinion|think|remember)\b/i;
// Local models often prefix prose with the step they *wanted* to take
// ("Loading https://www.youtube.com/?themeRefresh=1") — loading/navigating/
// opening all claim progress, so they count as claims.
const ACTION_CLAIM = /\b(opening|opened|loading|loaded|navigat(?:ed|ing)|going to|heading to|taking you|i'?ll open|i will open|let me open|here (?:you are|we are)|i'?m on|you'?re on|you are on|now open(?:ed)?|https?:\/\/)\b/i;

function looksLikeActionRequest(text) {
  const value = String(text || '');
  const sentences = value.split(/[.!?\n]/).map((s) => s.trim()).filter(Boolean);
  const actionable = sentences.filter((s) => ACTION_INTENT.test(s) && !CONVERSATIONAL.test(s));
  return actionable.length > 0;
}

function claimsActionWithoutDoing(text) {
  return ACTION_CLAIM.test(String(text || ''));
}

// Assistant message echoing a decision. Ollama validates tool responses
// against the assistant turn that issued them, so when the model actually
// called tools, the echo must carry native tool_calls (not a JSON string) or
// the follow-up request is rejected.
function toolEcho(calls) {
  if (!Array.isArray(calls) || !calls.length || !calls[0]?.name) {
    return { role: 'assistant', content: JSON.stringify(calls?.[0] || calls) };
  }
  return {
    role: 'assistant',
    content: '',
    tool_calls: calls.map((call) => ({ function: { name: call.name, arguments: call.args || {} } })),
  };
}

function isRequestFailed(error) {
  return /decision request failed|did not return JSON|unexpected decision format|could not reach/i.test(error.message || '');
}

// Compact observation (only built when a tool was actually used).
async function observe() {
  const snap = await getPageSnapshot(OBSERVATION_ELEMENTS);
  const info = await getPageInfo().catch(() => ({ url: snap.url || '', title: snap.title || '' }));
  const observation = {
    url: info.url || snap.url || '',
    title: (info.title || snap.title || '').slice(0, 120),
    elements: snap.elements || [],
  };
  try {
    const tabs = await listTabs();
    if (tabs.length > 1) {
      observation.tabs = tabs.map((t) => ({ index: t.index, current: t.current, title: t.title }));
    }
  } catch {
    // tabs are optional
  }
  return observation;
}

function normalizeHistory(history, excludeText) {
  const list = (Array.isArray(history) ? history : [])
    .map((entry) => ({
      role: entry?.role === 'user' ? 'user' : 'assistant',
      text: typeof entry?.text === 'string' ? entry.text.trim() : '',
    }))
    .filter((entry) => entry.text);
  // The current message is sometimes already appended by the UI — drop the
  // final user copy so it is not sent twice.
  if (excludeText && list.length && list[list.length - 1].role === 'user' && list[list.length - 1].text === String(excludeText).trim()) {
    list.pop();
  }
  return list.slice(-MAX_HISTORY_MESSAGES);
}

/**
 * Answer one user message conversationally, optionally using browser tools.
 *
 * Hooks mirror runAgentCommand: onStep/onPlan (checklist), onEvent (timeline),
 * shouldStop, isPaused, approveAction.
 *
 * Returns:
 *   { answer, steps, plan, links, title, url, content, screenshotFile,
 *     acted: boolean, completed: boolean, mode: 'chat', timeline? }
 */
async function runChatMessage(message, {
  history = [],
  onStep = () => {},
  onPlan = () => {},
  onEvent = () => {},
  appUrl = null,
  shouldStop = () => false,
  isPaused = async () => {},
  approveAction = null,
  memory = [],
} = {}) {
  // A user closing the task tab MID-RUN is a clean stop, but a flagged closed
  // tab must not block the NEXT run: starting a task tab is what clears the
  // flag, so let this run open its tab first. Otherwise the stop check at the
  // top of the loop fires before that code can ever run, and one closed tab
  // poisons every later command (the "Task tab was closed." deadlock).
  const userClosedTab = isTaskTabClosed();
  const stopNow = () => shouldStop() || (browserStarted && isTaskTabClosed());
  const config = ai.getRuntimeConfig();
  const emit = (event) => {
    try {
      onEvent({ at: Date.now(), ...event });
    } catch {
      // status reporting must never break a reply
    }
  };
  const maxToolRounds = Math.max(1, Math.min(MAX_TOOL_ROUNDS, Number(config.maxActions) || MAX_TOOL_ROUNDS));
  const deadline = Date.now() + (Number(config.taskTimeoutMs) || 480000);

  const chatHistory = normalizeHistory(history, message);
  const decisions = []; // raw assistant decisions (for the provider history)
  const steps = [];
  const plan = [];
  const links = [];
  let screenshotFile = null;
  let readInfo = null;
  let lastInfo = { title: '', url: '' };
  let failures = 0;
  let browserStarted = false;

  const startBrowserOnce = async () => {
    if (browserStarted) return;
    try {
      await getBrowser(appUrl);
    } catch (error) {
      if (IN_USE.test(error.message)) {
        throw new Error("Chrome is already open with Neo's profile. Close that Chrome window and try again.");
      }
      throw error;
    }
    // startNew:true clears a stale taskTabClosedByUser flag for this new run.
    await startTaskTab();
    browserStarted = true;
  };

  async function ask(extra) {
    const messages = promptManager.buildChatMessages({
      history: chatHistory,
      message,
      config,
      memory,
      toolDescriptions: true,
    });
    // Append the tool round-trip (assistant decision + real tool result).
    for (const item of extra) messages.push(item);
    return ai.decideNextAction(messages, { config, shouldStop });
  }

  const transcript = [];
  let answer = '';
  // The user already closed the last task tab; open a fresh one for this run
  // instead of stopping before the conversation can start.
  if (userClosedTab && !shouldStop()) {
    await startBrowserOnce();
  }
  const wantsAction = looksLikeActionRequest(message);
  let forced = false;

  for (let round = 0; round <= maxToolRounds; round += 1) {
    if (stopNow()) throw new StopError();
    await isPaused();
    if (stopNow()) throw new StopError();
    if (Date.now() > deadline) break;

    let decision;
    try {
      decision = await ask(transcript);
    } catch (error) {
      if (stopNow()) throw new StopError();
      // Falling back to a plain chat request keeps conversation working when a
      // model cannot follow the structured protocol.
      try {
        const plain = await ai.chatReply(transcript.length ? [...transcript] : null, {
          history: chatHistory, message, config, memory, shouldStop,
        });
        answer = plain;
        break;
      } catch (plainError) {
        throw isRequestFailed(plainError) ? plainError : error;
      }
    }

    // A plain text reply is a conversation turn — never force an action.
    if (decision.kind === 'reply') {
      const reply = decision.message || '';
      // Exception: the user explicitly asked for a browser action and the
      // model only TALKED about it. Push exactly once, with the forced
      // instruction, before accepting the prose as the answer.
      if (!forced && plan.length === 0 && wantsAction && claimsActionWithoutDoing(reply)) {
        forced = true;
        answer = reply;
        transcript.push({ role: 'assistant', content: reply });
        transcript.push({
          role: 'user',
          content: JSON.stringify({
            error: 'You described the action in words, but no tool was called — nothing happened in the browser.',
            instruction: `Actually perform the user's request now by calling the correct tool (for \"open <site>\", call navigate with the full URL including https://). Do not reply with text this time.`,
          }),
        });
        emit({ type: 'status', label: 'Taking action in the browser…' });
        continue;
      }
      answer = reply;
      if (answer) break;
      failures += 1;
      if (failures >= MAX_FAILURES) throw new Error('The AI kept returning empty replies.');
      continue;
    }

    // The model chose to stop with a short status message after acting.
    if (decision.decision === 'done' && !decision.action) {
      answer = decision.message || '';
      if (answer && round > 0) break;
      if (round === 0 && !answer) {
        answer = '';
        break;
      }
      // "done" with a message but no text reply: treat it as the answer.
      if (answer) break;
    }

    const proposed = decision.action;
    if (!proposed) {
      failures += 1;
      if (failures >= MAX_FAILURES) throw new Error('The AI returned an unexpected decision format.');
      continue;
    }

    let action;
    try {
      action = validatePlan([proposed], config)[0];
    } catch (error) {
      failures += 1;
      const msg = `Rejected action: ${error.message}`;
      transcript.push(toolEcho([proposed]));
      transcript.push({ role: 'user', content: JSON.stringify({ error: msg, instruction: 'That tool call was invalid. Fix it or just reply in plain text.' }) });
      emit({ type: 'error', label: msg });
      if (failures >= MAX_FAILURES) throw new Error(msg);
      continue;
    }

    const label = describeAIAction(action);
    if (approveAction && isSensitiveAction(action)) {
      emit({ type: 'approval', label: `Confirmation needed: ${label}` });
      const verdict = await approveAction(action, true);
      if (stopNow()) throw new StopError();
      if (verdict !== 'approved') {
        transcript.push(toolEcho([proposed]));
        transcript.push({ role: 'user', content: JSON.stringify({ error: 'The user declined this action.', instruction: 'Do not retry it. Explain or ask how to proceed.' }) });
        continue;
      }
    }

    await startBrowserOnce();

    const index = steps.length;
    steps.push(label);
    plan.push(action);
    onStep(label, index, index + 1);
    onPlan([...steps]);
    emit({ type: 'action', label, detail: JSON.stringify(action), index });

    try {
      const part = await runActions([action], {
        onStep: (stepLabel) => onStep(stepLabel, index, index + 1),
        appUrl,
        shouldStop,
        actionTimeoutMs: config.actionTimeoutMs,
        retries: config.retries,
        describe: describeAIAction,
      });
      failures = 0;
      if (part.screenshotFile) screenshotFile = part.screenshotFile;
      if (part.read) readInfo = part.read;
      lastInfo = { title: part.title || '', url: part.url || '' };
      const observation = await observe().catch(() => null);
      if (observation) lastInfo = { title: observation.title || lastInfo.title, url: observation.url || lastInfo.url };
      if (observation) links.push(...(await require('./controller').getPageLinks(6).catch(() => [])));
      transcript.push(toolEcho(decision.calls || [proposed]));
      transcript.push(promptManager.browserResultMessage({ action: label, status: 'ok', observation }));
      emit({ type: 'result', label, status: 'ok', url: lastInfo.url });
      if (action.type === 'read') {
        // Read results usually deserve a summary — let the user keep chatting.
        const text = String(part.actionResult?.text || '').slice(0, 600);
        if (text) readInfo = part.read;
      }
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      failures += 1;
      const observation = await observe().catch(() => null);
      transcript.push(toolEcho(decision.calls || [proposed]));
      transcript.push(promptManager.browserResultMessage({ action: label, status: 'error', error: error.message, observation }));
      steps[index] = `${label} — failed`;
      onStep(steps[index], index, index + 1);
      emit({ type: 'result', label, status: 'error', error: error.message });
      if (failures >= MAX_FAILURES) {
        answer = `I tried "${label}" but it failed: ${error.message}`;
        break;
      }
    }
  }

  // If the model only ever acted, ask it to describe what it did.
  if (!answer && steps.length) {
    try {
      answer = await ai.chatReply(transcript, {
        history: chatHistory, message, config, memory, shouldStop,
      });
    } catch (error) {
      if (stopNow()) throw new StopError();
    }
    if (!answer) {
      answer = `Done — ${steps.length} step${steps.length === 1 ? '' : 's'} completed${lastInfo.title ? ` (now on: ${lastInfo.title})` : ''}.`;
    }
  }
  if (!answer && !steps.length) {
    answer = '';
  }

  // De-duplicate links.
  const seen = new Set();
  const uniqueLinks = links.filter((link) => {
    const key = link.href || link.url || link.text;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 6);

  emit({
    type: 'done',
    label: steps.length ? 'Reply ready.' : 'Replied.',
    status: 'ok',
  });

  return {
    ...lastInfo,
    answer,
    steps: [...steps],
    plan,
    links: uniqueLinks,
    content: readInfo ? readInfo.text : '',
    read: readInfo,
    screenshotFile,
    acted: steps.length > 0,
    completed: true,
    mode: 'chat',
  };
}

module.exports = { runChatMessage, MAX_TOOL_ROUNDS, looksLikeActionRequest };
