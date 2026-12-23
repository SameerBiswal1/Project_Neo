// Task lifecycle manager for Neo.
//
// States: pending → planning → running → (waiting_approval | paused) →
//         completed | failed | cancelled
//
// One task runs at a time. The manager owns the current task's state,
// its live timeline/checklist, the cooperative pause gate, and the
// sensitive-action approval handshake. Finished tasks are appended to an
// in-memory history (persisted to neo-history.json in the memory stage).
const fs = require('fs');
const path = require('path');

const HISTORY_FILE = path.join(__dirname, 'neo-history.json');
const HISTORY_LIMIT = 50;
const APPROVAL_TIMEOUT_MS = 180000; // user has 3 minutes to approve/reject

const STATUS = {
  PENDING: 'pending',
  PLANNING: 'planning',
  RUNNING: 'running',
  WAITING: 'waiting_approval',
  PAUSED: 'paused',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
};

const TERMINAL = new Set([STATUS.COMPLETED, STATUS.FAILED, STATUS.CANCELLED]);

let current = null;
let sequence = 0;
let history = loadHistory();

function loadHistory() {
  try {
    const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistHistory() {
  try {
    fs.writeFileSync(HISTORY_FILE, `${JSON.stringify(history.slice(0, HISTORY_LIMIT), null, 2)}\n`);
  } catch {
    // History persistence must never break a run.
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startTask({ command, mode, shouldStop = () => false }) {
  sequence += 1;
  current = {
    id: `task_${Date.now()}_${sequence}`,
    command: String(command),
    mode,
    status: STATUS.PENDING,
    steps: [],
    currentIndex: -1,
    timeline: [],
    createdAt: Date.now(),
    startedAt: null,
    endedAt: null,
    result: null,
    error: null,
    stopRequested: false,
    paused: false,
    pendingApproval: null, // { action, sensitive, label, resolve, timer }
    shouldStop,
  };
  return current;
}

function getTask() {
  return current;
}

function isRunning() {
  return Boolean(current && !TERMINAL.has(current.status));
}

function setStatus(status, patch = {}) {
  if (!current) return null;
  current.status = status;
  Object.assign(current, patch);
  if (status === STATUS.RUNNING && !current.startedAt) current.startedAt = Date.now();
  if (TERMINAL.has(status)) {
    current.endedAt = Date.now();
    finishTask();
  }
  return current;
}

function finishTask() {
  if (!current) return;
  const { id, command, mode, status, steps, timeline, createdAt, startedAt, endedAt, error, result } = current;
  history.unshift({
    id,
    command,
    mode,
    status,
    steps: steps.slice(0, 40),
    events: timeline.length,
    createdAt,
    startedAt,
    endedAt,
    durationMs: endedAt && startedAt ? endedAt - startedAt : null,
    error: error || null,
    title: result?.title || '',
    url: result?.url || '',
    answer: (result?.answer || '').slice(0, 400),
    completed: status === STATUS.COMPLETED,
  });
  history = history.slice(0, HISTORY_LIMIT);
  persistHistory();
}

function setSteps(steps, currentIndex = undefined) {
  if (!current) return;
  current.steps = Array.isArray(steps) ? steps : [];
  if (currentIndex !== undefined) current.currentIndex = currentIndex;
}

function pushEvent(event) {
  if (!current) return event;
  current.timeline.push(event);
  if (current.timeline.length > 300) current.timeline.shift();
  return event;
}

function requestStop() {
  if (!current || TERMINAL.has(current.status)) return false;
  current.stopRequested = true;
  current.shouldStop = () => true;
  // Unblock pause/approval waits so the run can exit promptly.
  resolveApproval('rejected');
  return true;
}

function shouldStop() {
  return Boolean(current?.stopRequested);
}

// ---- Pause / resume -------------------------------------------------------

function pause() {
  if (!current || TERMINAL.has(current.status)) return false;
  current.paused = true;
  return true;
}

function resume() {
  if (!current) return false;
  current.paused = false;
  return true;
}

// Engine hook: resolves only while the task is not paused (or stopped).
async function waitWhilePaused() {
  while (current && current.paused && !current.stopRequested && !TERMINAL.has(current.status)) {
    await sleep(200);
  }
}

// ---- Sensitive-action approval -------------------------------------------

// Engine hook: asks the UI for explicit confirmation. Resolves to
// 'approved' | 'rejected'; a stop or timeout counts as 'rejected'.
async function requestApproval(action, sensitive, label = '') {
  if (!current || current.stopRequested) return 'rejected';
  return new Promise((resolve) => {
    const entry = { action, sensitive, label, resolve };
    const settle = (verdict) => {
      if (current?.pendingApproval === entry) current.pendingApproval = null;
      clearTimeout(entry.timer);
      resolve(verdict);
    };
    entry.settle = settle;
    // Timeout is a rejection like any other: route it through resolveApproval
    // while the entry is still pending, so the task leaves waiting_approval.
    entry.timer = setTimeout(() => {
      if (current?.pendingApproval === entry) {
        resolveApproval('rejected');
      } else {
        settle('rejected');
      }
    }, APPROVAL_TIMEOUT_MS);
    current.pendingApproval = entry;
    current.status = STATUS.WAITING;
  });
}

function resolveApproval(verdict) {
  if (!current?.pendingApproval) return false;
  current.pendingApproval.settle(verdict === 'approved' ? 'approved' : 'rejected');
  if (!TERMINAL.has(current.status)) current.status = STATUS.RUNNING;
  return true;
}

function getApproval() {
  if (!current?.pendingApproval) return null;
  const { action, sensitive, label } = current.pendingApproval;
  return { action, sensitive, label };
}

function getHistory() {
  return history.slice(0, 20);
}

function snapshot() {
  return {
    task: current
      ? {
          id: current.id,
          command: current.command,
          mode: current.mode,
          status: current.status,
          paused: current.paused,
          steps: current.steps,
          currentIndex: current.currentIndex,
          error: current.error,
          approval: getApproval(),
        }
      : null,
    history: getHistory(),
  };
}

module.exports = {
  STATUS,
  startTask,
  getTask,
  isRunning,
  setStatus,
  setSteps,
  pushEvent,
  requestStop,
  shouldStop,
  pause,
  resume,
  waitWhilePaused,
  requestApproval,
  resolveApproval,
  getApproval,
  getHistory,
  snapshot,
};
