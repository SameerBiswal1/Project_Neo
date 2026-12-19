// Stage 3 unit checks: task lifecycle, pause gate, approval handshake.
const taskManager = require('./taskManager');

let failed = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log('PASS', name);
  } catch (e) {
    failed += 1;
    console.log('FAIL', name, '-', e.message);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await t('start creates pending task', () => {
    const task = taskManager.startTask({ command: 'test cmd', mode: 'ai', shouldStop: () => false });
    if (task.status !== 'pending') throw new Error(task.status);
    if (task.command !== 'test cmd') throw new Error('command lost');
    if (!taskManager.isRunning()) throw new Error('should be running (pending is non-terminal)');
  });

  await t('status transitions to running', () => {
    taskManager.setStatus(taskManager.STATUS.RUNNING);
    if (taskManager.getTask().status !== 'running') throw new Error('bad');
    if (!taskManager.getTask().startedAt) throw new Error('startedAt missing');
  });

  await t('steps + events recorded', () => {
    taskManager.setSteps(['a', 'b'], 0);
    taskManager.pushEvent({ at: Date.now(), type: 'status', label: 'hello' });
    const task = taskManager.getTask();
    if (task.steps.join(',') !== 'a,b') throw new Error(`steps=${task.steps}`);
    if (task.timeline.length !== 1) throw new Error(`timeline=${task.timeline.length}`);
  });

  await t('pause blocks waitWhilePaused, resume unblocks', async () => {
    taskManager.pause();
    if (!taskManager.getTask().paused) throw new Error('not paused');
    let resolved = false;
    const waiter = taskManager.waitWhilePaused().then(() => { resolved = true; });
    await sleep(500);
    if (resolved) throw new Error('wait resolved while paused');
    taskManager.resume();
    await waiter;
    if (!resolved) throw new Error('wait did not resolve after resume');
  });

  await t('stop unblocks a paused wait', async () => {
    taskManager.pause();
    let resolved = false;
    const waiter = taskManager.waitWhilePaused().then(() => { resolved = true; });
    await sleep(300);
    if (resolved) throw new Error('resolved while paused');
    taskManager.requestStop();
    await waiter;
    if (!resolved) throw new Error('stop did not unblock pause');
    if (!taskManager.shouldStop()) throw new Error('shouldStop false');
  });

  await t('approval resolves via resolveApproval', async () => {
    // Fresh task (the previous one has stopRequested set).
    taskManager.startTask({ command: 'buy thing', mode: 'ai', shouldStop: () => false });
    taskManager.setStatus(taskManager.STATUS.RUNNING);
    const pending = taskManager.requestApproval({ type: 'click', text: 'Buy now' }, true, 'Click "Buy now"');
    await sleep(100);
    if (taskManager.getTask().status !== 'waiting_approval') throw new Error(taskManager.getTask().status);
    const approval = taskManager.getApproval();
    if (!approval || approval.sensitive !== true) throw new Error('getApproval wrong');
    taskManager.resolveApproval('approved');
    const verdict = await pending;
    if (verdict !== 'approved') throw new Error(`verdict=${verdict}`);
    if (taskManager.getTask().status !== 'running') throw new Error('status not restored');
    if (taskManager.getApproval() !== null) throw new Error('approval not cleared');
  });

  await t('stop during approval rejects it', async () => {
    taskManager.startTask({ command: 'delete account', mode: 'ai', shouldStop: () => false });
    taskManager.setStatus(taskManager.STATUS.RUNNING);
    const pending = taskManager.requestApproval({ type: 'click', text: 'Delete' }, true, 'Click "Delete"');
    await sleep(50);
    taskManager.requestStop();
    const verdict = await pending;
    if (verdict !== 'rejected') throw new Error(`verdict=${verdict}`);
  });

  await t('terminal status records history', () => {
    taskManager.setStatus(taskManager.STATUS.COMPLETED, { result: { title: 'T', url: 'https://x.com', answer: 'done' } });
    const history = taskManager.getHistory();
    if (!history.length) throw new Error('no history');
    const first = history[0];
    if (first.command !== 'delete account') throw new Error(first.command);
    if (first.status !== 'completed') throw new Error(first.status);
    if (first.title !== 'T') throw new Error('result not stored');
    if (taskManager.isRunning()) throw new Error('still running after terminal');
  });

  await t('snapshot exposes task + history', () => {
    const snap = taskManager.snapshot();
    if (!snap.task || snap.task.status !== 'completed') throw new Error(String(snap.task?.status));
    if (!Array.isArray(snap.history) || !snap.history.length) throw new Error('no history');
  });

  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
