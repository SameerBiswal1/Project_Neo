// NEO agent engine — Observe → Think → Act → Verify loop (Priorities 1+2).
//
// Unlike the one-shot planner in runAICommand (kept for phase3/back-compat),
// this engine decides ONE action at a time: it observes the real page, asks
// the model for the next decision, validates it through the aiPlan.js
// allowlist, executes it with the shared guarded executor, verifies the real
// result, and feeds that result back into the next decision — repeating until
// the model reports the goal achieved, the step budget runs out, or recovery
// fails. Nothing here can execute JavaScript, shell commands or code.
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
  getPageLinks,
  listTabs,
  IN_USE,
} = require('./controller');

const MAX_FAILURES = 6;                // consecutive failures before giving up
const SAME_ACTION_FAILURE_LIMIT = 2;   // identical failed action N times → stop
const OBSERVATION_ELEMENTS = 30;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Every bundled provider adapter accepts native tool schemas, so the system
// prompt can drop per-tool descriptions (they travel with the tools instead).
// Kept as a function so a future text-only adapter can opt out by provider id.
function hasNativeTools(config) {
  return Boolean(config && config.provider);
}

function actionSignature(action) {
  try {
    return JSON.stringify(action);
  } catch {
    return String(action);
  }
}

// Real observation of the computer state: URL, title, visible interactive
// elements, and the open tabs when there is more than one.
// `known` lets a caller pass an already-fetched {url, title} (e.g. from the
// action result) so we skip a redundant getPageInfo() round-trip.
async function takeObservation(known = null) {
  const snap = await getPageSnapshot(OBSERVATION_ELEMENTS);
  const info = known || await getPageInfo().catch(() => ({ url: '', title: '' }));
  const observation = {
    url: info.url || snap.url || '',
    title: (info.title || snap.title || '').slice(0, 120),
    elements: snap.elements || [],
  };
  try {
    const tabs = await listTabs();
    if (tabs.length > 1) {
      observation.tabs = tabs.map((t) => ({
        index: t.index,
        current: t.current,
        title: t.title,
        url: t.url.slice(0, 120),
      }));
    }
  } catch {
    // Tabs are optional context.
  }
  return observation;
}

function summarizeResult(part, action) {
  switch (action.type) {
    case 'read':
      return part.actionResult || undefined;
    case 'links':
      return { links: (part.actionResult?.links || []).slice(0, 10) };
    case 'inspect':
      return { elements: (part.actionResult?.elements || []).length };
    case 'screenshot':
      return { file: part.screenshotFile || '' };
    default:
      return undefined;
  }
}

// Run a natural-language command as an agent loop.
// Hooks: onStep(label,index,total) checklist updates, onPlan(labels) full
// checklist replace, onEvent({type,label,...}) timeline, shouldStop(),
// isPaused() (awaits while paused), approveAction(action) → 'approved'|'rejected'.
async function runAgentCommand(command, {
  onStep = () => {},
  onPlan = () => {},
  onEvent = () => {},
  appUrl = null,
  shouldStop = () => false,
  isPaused = async () => {},
  approveAction = null,
  memory = [],
} = {}) {
  // A user closing the task tab mid-run is a clean stop, not a failed step.
  // A tab closed by an EARLIER run must not stop this one: startTaskTab() below
  // clears that flag, and it only runs after this check, so gating on it here
  // would deadlock every run that followed a closed tab.
  let tabOpened = false;
  const stopNow = () => shouldStop() || (tabOpened && isTaskTabClosed());
  if (shouldStop()) throw new StopError();
  const config = ai.getRuntimeConfig();
  const emit = (event) => {
    try {
      onEvent({ at: Date.now(), ...event });
    } catch {
      // Status reporting must never break a run.
    }
  };
  const maxIterations = Math.max(1, Number(config.maxActions) || 15);
  const deadline = Date.now() + (Number(config.taskTimeoutMs) || 480000);

  emit({ type: 'status', label: 'Understanding your request…' });

  try {
    await getBrowser(appUrl);
  } catch (error) {
    if (IN_USE.test(error.message)) {
      throw new Error("Chrome is already open with Neo's profile. Close that Chrome window and try again.");
    }
    throw error;
  }
  await startTaskTab(); // create the task tab in the background, staying on Neo
  tabOpened = true;

  const steps = [];        // checklist labels shown in the UI
  const log = [];          // execution facts for the final report
  const executed = [];     // validated actions that actually ran
  const turns = [{ page: await takeObservation() }];
  let failures = 0;
  const failureCounts = new Map();
  let done = false;
  let finalMessage = '';
  let nudged = false;
  let shotFile = null;
  let readResult = null;
  let lastInfo = { title: '', url: '' };

  emit({ type: 'status', label: 'Creating an execution plan…' });

  for (let i = 0; i < maxIterations; i++) {
    if (stopNow()) throw new StopError();
    await isPaused(); // resolves only when not paused (stop still wins)
    if (stopNow()) throw new StopError();
    if (Date.now() > deadline) {
      emit({ type: 'error', label: 'Task time limit reached.' });
      log.push({ step: 'budget', status: 'error', error: 'Task time limit reached.' });
      break;
    }

    emit({ type: 'status', label: `Thinking — step ${i + 1} of ${maxIterations}…` });
    // When the provider gets native tool schemas, the system prompt only needs
    // tool names (descriptions already travel with the tools). This keeps the
    // resent system block small across every turn.
    const messages = promptManager.buildDecisionMessages({
      command, turns, config, memory, toolDescriptions: !hasNativeTools(config),
    });

    let decision;
    try {
      // Task automation keeps the strict act-or-done protocol; conversational
      // replies are handled by chatEngine for normal chat messages.
      decision = await ai.decideNextAction(messages, { config, shouldStop, conversational: false });
    } catch (error) {
      if (stopNow()) throw new StopError();
      failures += 1;
      const msg = `The AI decision request failed: ${error.message}`;
      log.push({ step: 'decide', status: 'error', error: msg });
      emit({ type: 'error', label: msg });
      if (failures >= MAX_FAILURES) throw new Error(msg);
      turns.push({ decision: null, step: 'decide', status: 'error', error: msg, page: turns[turns.length - 1].page });
      continue;
    }

    if (decision.decision === 'done') {
      // Never accept "done" without having actually acted.
      if (executed.length === 0 && !nudged) {
        nudged = true;
        emit({ type: 'status', label: 'The task is not done yet — continuing…' });
        turns.push({
          decision,
          step: 'decide',
          status: 'error',
          error: 'You have not taken any actions yet. Actually perform the task before reporting done.',
          page: turns[turns.length - 1].page,
        });
        continue;
      }
      done = true;
      finalMessage = decision.message || '';
      emit({ type: 'status', label: 'Verifying the result…' });
      break;
    }

    // The allowlist is the only execution boundary.
    let action;
    try {
      action = validatePlan([decision.action], config)[0];
    } catch (error) {
      failures += 1;
      const msg = `Rejected action: ${error.message}`;
      const sig = actionSignature(decision.action || {});
      const count = (failureCounts.get(sig) || 0) + 1;
      failureCounts.set(sig, count);
      log.push({ step: 'propose', status: 'rejected', error: msg });
      emit({ type: 'error', label: msg });
      if (count > SAME_ACTION_FAILURE_LIMIT + 1 || failures >= MAX_FAILURES) throw new Error(msg);
      turns.push({ decision, step: 'propose', status: 'error', error: msg, page: turns[turns.length - 1].page });
      continue;
    }

    const label = describeAIAction(action);

    // Explicit user confirmation for sensitive actions (purchases, sending,
    // deleting, payment pages...). The gate is provided by the server.
    if (approveAction) {
      const sensitive = isSensitiveAction(action);
      if (sensitive) {
        emit({ type: 'approval', label: `Confirmation needed: ${label}` });
        const verdict = await approveAction(action, sensitive);
        if (stopNow()) throw new StopError();
        if (verdict !== 'approved') {
          turns.push({
            decision,
            step: label,
            status: 'rejected',
            error: 'The user declined this action. Find another way or finish without it.',
            page: turns[turns.length - 1].page,
          });
          continue;
        }
      }
    }

    const index = steps.length;
    steps.push(label);
    onStep(label, index, index + 1);
    onPlan([...steps]);
    emit({ type: 'action', label, detail: actionSignature(action), index });

    try {
      const part = await runActions([action], {
        onStep: (stepLabel) => onStep(stepLabel, index, index + 1),
        appUrl,
        shouldStop,
        actionTimeoutMs: config.actionTimeoutMs,
        retries: config.retries,
        describe: describeAIAction,
      });
      executed.push(action);
      failures = 0;
      if (part.screenshotFile) shotFile = part.screenshotFile;
      if (part.read) readResult = part.read;
      // Reuse the action's own page info instead of fetching it again — the
      // DOM snapshot still runs once to capture the post-action elements.
      const page = await takeObservation({ url: part.url, title: part.title });
      lastInfo = { title: page.title, url: page.url };
      turns.push({ decision, step: label, status: 'ok', page, result: summarizeResult(part, action) });
      log.push({ step: label, status: 'ok', url: page.url });
      emit({ type: 'result', label, status: 'ok', url: page.url });
      // Focus stays on the Neo tab; task tabs stay in the background.
    } catch (error) {
      if (error instanceof StopError || stopNow()) throw new StopError();
      failures += 1;
      const sig = actionSignature(action);
      const count = (failureCounts.get(sig) || 0) + 1;
      failureCounts.set(sig, count);
      const page = await takeObservation().catch(() => turns[turns.length - 1].page);
      const msg = error.message;

      steps[index] = `${label} — failed`;
      onStep(steps[index], index, index + 1);
      log.push({ step: label, status: 'error', error: msg });
      turns.push({ decision, step: label, status: 'error', error: msg, page });
      emit({ type: 'result', label, status: 'error', error: msg });

      if (count > SAME_ACTION_FAILURE_LIMIT) {
        throw new Error(`"${label}" failed ${count} times (${msg}). Stopping so the same action is not repeated.`);
      }
      if (failures >= MAX_FAILURES) {
        throw new Error(`${failures} steps failed in a row. Last error: ${msg}`);
      }
      // Otherwise the model sees the real error and re-decides (recovery).
    }
  }

  if (!done) {
    emit({ type: 'status', label: 'Reporting the actual status…' });
  }

  // Gather final evidence — the report must be based on real execution.
  const finalObservation = await takeObservation().catch(() => null);
  if (finalObservation && (finalObservation.title || finalObservation.url)) {
    lastInfo = { title: finalObservation.title, url: finalObservation.url };
  }
  const links = await getPageLinks(8).catch(() => []);

  let answer = '';
  // The model already wrote a factual status when it called "done". For plain
  // action tasks (nothing was read from a page) that IS the report, so skip the
  // extra model round — it only paraphrased the same text and cost 5-20s.
  const doneStatus = String(finalMessage || '').trim();
  const reusableStatus = done && !readResult && doneStatus.length >= 12 && !/^task complete\.?$/i.test(doneStatus);
  try {
    if (reusableStatus) {
      answer = doneStatus;
    } else answer = await ai.finalizeResponse(command, {
      steps: [...steps],
      log,
      title: lastInfo.title,
      url: lastInfo.url,
      excerpt: readResult ? readResult.text : '',
      links,
      completed: done,
      finalMessage,
    }, { config, shouldStop });
  } catch (error) {
    if (stopNow()) throw new StopError();
    const count = steps.length;
    answer = finalMessage || (done
      ? `Completed ${count} action${count === 1 ? '' : 's'}. Last page: ${lastInfo.title || lastInfo.url || 'the task tab'}.`
      : `Could not finish the task (${count} action${count === 1 ? '' : 's'} run). Last page: ${lastInfo.title || lastInfo.url || 'the task tab'}.`);
  }

  emit({ type: 'done', label: done ? 'Task completed.' : 'Finished with limitations.', status: done ? 'ok' : 'partial' });

  return {
    ...lastInfo,
    steps: [...steps],
    screenshotFile: shotFile,
    content: readResult ? readResult.text : '',
    read: readResult,
    answer,
    links,
    plan: executed,
    mode: 'ai',
    completed: done,
  };
}

module.exports = {
  runAgentCommand,
  takeObservation,
};
