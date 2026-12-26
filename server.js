// Tiny local server that runs plain-English or AI-planned browser commands for the UI.
// Run: node server.js  ->  http://localhost:3001
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { Server } = require('socket.io');
const { runCommand, openApp, closeBrowser, StopError } = require('./automation');
const { runAgentCommand } = require('./agentEngine');
const { runChatMessage, splitCommandLines } = require('./chatEngine');
const { describeAIAction } = require('./aiPlan');
const { takeScreenshot, isTaskTabClosed, startPreview, stopPreview, isPreviewActive, openNewTaskTab, getPreviewTabs, setPreviewTab, takePreviewScreenshot } = require('./controller');
const taskManager = require('./taskManager');
const ai = require('./ai');

const app = express();
const PORT = process.env.PORT || 3001;
const APP_URL = process.env.NEO_APP_URL || `http://localhost:${PORT}`;
const DIST_DIR = path.join(__dirname, 'my-project', 'dist');

app.use(cors());
app.use(express.json({ limit: '64kb' }));

const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: { origin: '*' },
});

// Live state helpers — every change goes to polling clients AND socket clients.
function statePayload() {
  const snap = taskManager.snapshot();
  const task = taskManager.getTask();
  return {
    running: taskManager.isRunning(),
    steps: task ? task.steps : [],
    currentIndex: task ? task.currentIndex : -1,
    mode: task ? task.mode : 'ai',
    stopRequested: task ? task.stopRequested : false,
    status: task ? task.status : 'idle',
    paused: task ? Boolean(task.paused) : false,
    approval: snap.task?.approval || null,
    timeline: task ? task.timeline.slice(-60) : [],
    history: snap.history,
    ai: { provider: ai.getConfig().provider, model: ai.getConfig().model },
  };
}

function broadcastState() {
  io.emit('neo:state', statePayload());
  // If someone is watching the live preview but the screencast isn't bound yet
  // (e.g. the task tab did not exist when they subscribed), try to (re)bind it.
  if (preview.viewers.size > 0 && !isPreviewActive() && taskManager.isRunning()) {
    ensurePreviewStream().catch(() => {});
  }
}

function pushEvent(event) {
  const stored = taskManager.pushEvent(event);
  io.emit('neo:event', stored);
  return stored;
}

// ---- Live preview over Socket.IO -----------------------------------------
// A single CDP screencast of the current task tab is shared by all viewers.
// Frames are throttled and only broadcast while at least one client watches.
const preview = { viewers: new Set(), startedAt: 0, lastFrameAt: 0 };
const PREVIEW_FPS_MS = 200; // ~5 fps ceiling, keeps bandwidth + CPU low
let previewStarting = null;

async function broadcastPreviewTabs() {
  if (preview.viewers.size === 0) return;
  try {
    io.emit('neo:preview:tabs', { tabs: await getPreviewTabs() });
  } catch {
    // Tab listing is best-effort; the client also polls as a fallback.
  }
}

async function ensurePreviewStream() {
  if (preview.viewers.size === 0) return;
  if (isPreviewActive()) return;
  if (previewStarting) return previewStarting;
  previewStarting = (async () => {
    const ok = await startPreview(
      (frame) => {
        const now = Date.now();
        if (now - preview.lastFrameAt < PREVIEW_FPS_MS) return;
        preview.lastFrameAt = now;
        io.emit('neo:frame', frame);
      },
      {
        onPageClosed: () => {
          // The previewed tab was closed: clear stale frames on viewers now
          // and move the stream to another open task tab if there is one.
          preview.lastFrameAt = 0;
          broadcastPreviewTabs().catch(() => {});
          ensurePreviewStream().catch(() => {});
        },
      }
    );
    if (ok) preview.startedAt = Date.now();
  })().finally(() => {
    previewStarting = null;
  });
  return previewStarting;
}

async function maybeStopPreviewStream() {
  if (preview.viewers.size === 0) {
    await stopPreview();
    preview.startedAt = 0;
  }
}

io.on('connection', (socket) => {
  // Send the full current snapshot so a late joiner sees everything.
  socket.emit('neo:state', statePayload());

  socket.on('neo:preview:start', async () => {
    preview.viewers.add(socket.id);
    await ensurePreviewStream();
    socket.emit('neo:preview:status', { active: isPreviewActive() });
  });

  socket.on('neo:preview:stop', async () => {
    preview.viewers.delete(socket.id);
    await maybeStopPreviewStream();
  });

  socket.on('disconnect', async () => {
    preview.viewers.delete(socket.id);
    await maybeStopPreviewStream();
  });
});

app.get('/api/status', (req, res) => {
  res.json(statePayload());
});

app.post('/api/run', async (req, res) => {
  const command = typeof req.body?.command === 'string' ? req.body.command.trim() : '';
  if (!command) {
    return res.status(400).json({ ok: false, error: 'Please enter a command.' });
  }
  if (taskManager.isRunning()) {
    return res.status(409).json({ ok: false, error: 'A command is already running.' });
  }

  // Modes: 'chat' (default — a normal assistant that can use the browser when
  // asked), 'task' (force the Observe→Think→Act→Verify automation loop), and
  // 'rules' (deterministic parser). The UI sends the conversation history so
  // chat messages are real context instead of fresh commands.
  // Stable per-chat id from the UI so follow-ups ("open the second one",
  // "make it five instead") can use that conversation's stored context.
  const conversationId = typeof req.body?.conversationId === 'string' && req.body.conversationId.trim()
    ? req.body.conversationId.trim()
    : (typeof req.body?.chatId === 'string' && req.body.chatId.trim() ? req.body.chatId.trim() : 'default');
  const requestedMode = ['task', 'rules'].includes(req.body?.mode) ? req.body.mode : 'chat';
  const history = Array.isArray(req.body?.history)
    ? req.body.history
        .filter((entry) => entry && (entry.role === 'user' || entry.role === 'assistant') && typeof entry.text === 'string')
        .slice(-12)
        .map((entry) => ({ role: entry.role, text: entry.text.slice(0, 1500) }))
    : [];
  const task = taskManager.startTask({ command, mode: requestedMode });
  taskManager.setStatus(taskManager.STATUS.PLANNING);
  broadcastState();

  const shouldStop = () => taskManager.shouldStop();
  const onStep = (label, index) => {
    const steps = taskManager.getTask()?.steps || [];
    steps[index] = label;
    taskManager.setSteps(steps, index);
    broadcastState();
  };
  const onPlan = (labels) => {
    taskManager.setSteps(labels);
    broadcastState();
  };

  try {
    taskManager.setStatus(taskManager.STATUS.RUNNING);
    broadcastState();

    const approveAction = async (action, sensitive) => {
      const label = describeAIAction(action);

      const pendingApproval = taskManager.requestApproval(action, sensitive, label);

      // Broadcast only once pendingApproval is registered, so the UI receives
      // the prompt while the run is actually waiting on it.
      broadcastState();

      try {
        return await pendingApproval;
      } finally {
        broadcastState();
      }
    };
    const hooks = { appUrl: APP_URL, onStep, onPlan, onEvent: pushEvent, shouldStop, isPaused: taskManager.waitWhilePaused, approveAction };

    let result;
    const commandLines = splitCommandLines(command);
    if (commandLines) {
      // Several pasted commands: run each line as its own task, in order,
      // sharing one timeline/steps list. Each line after the first gets a
      // fresh task tab so earlier results stay open instead of being
      // navigated away. A failed line is reported and the remaining lines
      // still run (pasted test blocks must not die at line 1).
      const aggSteps = [];
      const aggPlan = [];
      const aggLinks = [];
      const answers = [];
      let last = null;
      let allCompleted = true;
      const failedLines = [];
      let runningHistory = [...history];
      for (let i = 0; i < commandLines.length; i += 1) {
        if (shouldStop()) throw new StopError();
        if (i > 0) {
          // Fresh tab per task: leaves the previous task's page untouched.
          try { await openNewTaskTab(); } catch { /* browser starts inside the line run */ }
        }
        const offset = aggSteps.length;
        const stepHooks = {
          onStep: (label, index) => {
            const steps = taskManager.getTask()?.steps || [];
            steps[offset + index] = label;
            taskManager.setSteps(steps, offset + index);
            broadcastState();
          },
          onPlan: (labels) => {
            const steps = [...aggSteps.slice(0, offset), ...labels];
            aggSteps.length = 0;
            aggSteps.push(...steps);
            taskManager.setSteps(steps);
            broadcastState();
          },
        };
        const lineHooks = { ...hooks, ...stepHooks };
        let lineResult;
        if (requestedMode === 'task') {
          lineResult = await runAgentCommand(commandLines[i], { ...lineHooks, memory: taskManager.getHistory() });
        } else if (requestedMode === 'chat') {
          lineResult = await runChatMessage(commandLines[i], { ...lineHooks, history: runningHistory, memory: taskManager.getHistory(), conversationId });
        } else {
          lineResult = await runCommand(commandLines[i], { appUrl: APP_URL, onStep: stepHooks.onStep, shouldStop });
        }
        aggSteps.splice(offset, aggSteps.length - offset, ...(lineResult.steps || []));
        taskManager.setSteps([...aggSteps]);
        broadcastState();
        aggPlan.push(...(lineResult.plan || []));
        aggLinks.push(...(lineResult.links || []));
        answers.push(`${i + 1}. ${String(lineResult.answer || '').trim()}`);
        runningHistory = [
          ...runningHistory,
          { role: 'user', text: commandLines[i] },
          { role: 'assistant', text: String(lineResult.answer || '') },
        ].slice(-12);
        last = lineResult;
        if (lineResult.completed === false) {
          allCompleted = false;
          failedLines.push(i + 1);
        }
      }
      const failedNote = failedLines.length
        ? `\nTask(s) ${failedLines.join(', ')} did not complete.`
        : '';
      result = {
        ...(last || {}),
        answer: `${answers.join('\n')}${failedNote}`,
        steps: [...aggSteps],
        plan: aggPlan,
        links: aggLinks,
        title: last?.title || '',
        url: last?.url || '',
        acted: aggSteps.length > 0,
        completed: allCompleted,
        mode: last?.mode || requestedMode,
      };
    } else if (requestedMode === 'task') {
      result = await runAgentCommand(command, { ...hooks, memory: taskManager.getHistory() });
    } else if (requestedMode === 'chat') {
      result = await runChatMessage(command, { ...hooks, history, memory: taskManager.getHistory(), conversationId });
    } else {
      result = await runCommand(command, { appUrl: APP_URL, onStep, shouldStop });
    }

    const completed = result.completed !== false;
    taskManager.setStatus(completed ? taskManager.STATUS.COMPLETED : taskManager.STATUS.FAILED, { result });
    broadcastState();

    res.json({
      ok: true,
      title: result.title,
      url: result.url,
      steps: result.steps,
      screenshot: result.screenshotFile ? `/screenshots/${result.screenshotFile}` : null,
      content: result.content || '',
      answer: result.answer || '',
      links: result.links || [],
      plan: result.plan || null,
      mode: result.mode || requestedMode,
      acted: Boolean(result.acted),
      completed,
      timeline: taskManager.getTask()?.timeline || [],
      taskId: task.id,
      ...(result.verification ? { verification: result.verification } : {}),
      ...(result.recoveryAttempts !== undefined ? { recoveryAttempts: result.recoveryAttempts } : {}),
      ...(result.followUp ? { followUp: result.followUp } : {}),
      ...(result.intent ? { intent: result.intent } : {}),
      ...(result.pageAnswer ? { pageAnswer: result.pageAnswer } : {}),
      ...(result.clarification ? { clarification: result.clarification } : {}),
    });
  } catch (error) {
    if (error instanceof StopError || taskManager.shouldStop()) {
      const closedTab = !taskManager.shouldStop() && isTaskTabClosed();
      const stopMessage = closedTab ? 'Task tab was closed.' : 'Stopped by user.';
      taskManager.setStatus(taskManager.STATUS.CANCELLED, { error: stopMessage });
      broadcastState();
      return res.json({
        ok: false,
        error: stopMessage,
        stopped: true,
        steps: taskManager.getTask()?.steps || [],
        timeline: taskManager.getTask()?.timeline || [],
        mode: requestedMode,
        taskId: task.id,
      });
    }
    taskManager.setStatus(taskManager.STATUS.FAILED, { error: error.message });
    broadcastState();
    res.status(500).json({
      ok: false,
      error: error.message,
      steps: taskManager.getTask()?.steps || [],
      timeline: taskManager.getTask()?.timeline || [],
      mode: requestedMode,
      taskId: task.id,
    });
  }
});

// Stop mechanism: cooperative checks between actions and during AI requests.
app.post('/api/stop', (req, res) => {
  if (!taskManager.isRunning()) return res.json({ ok: false, error: 'Nothing is running.' });
  taskManager.requestStop();
  broadcastState();
  res.json({ ok: true, stopped: true });
});

// Pause / resume (AI pauses between steps; stop still wins while paused).
app.post('/api/pause', (req, res) => {
  if (!taskManager.isRunning()) return res.json({ ok: false, error: 'Nothing is running.' });
  const ok = taskManager.pause();
  pushEvent({ at: Date.now(), type: 'status', label: 'Paused by user.' });
  broadcastState();
  res.json({ ok });
});

app.post('/api/resume', (req, res) => {
  const ok = taskManager.resume();
  pushEvent({ at: Date.now(), type: 'status', label: 'Resumed by user.' });
  broadcastState();
  res.json({ ok });
});

// Approval gate for sensitive actions (purchases, sending, deleting...).
app.post('/api/approve', (req, res) => {
  const verdict = req.body?.verdict === 'approved' ? 'approved' : 'rejected';
  const ok = taskManager.resolveApproval(verdict);
  pushEvent({
    at: Date.now(),
    type: 'status',
    label: verdict === 'approved' ? 'User approved the sensitive action.' : 'User declined the sensitive action.',
  });
  broadcastState();
  res.json({ ok, verdict });
});

// Task history + current task (for the sidebar).
app.get('/api/tasks', (req, res) => {
  res.json(taskManager.snapshot());
});

// On-demand live preview (screenshots happen only when the user
// asks for the preview, per the product rules).
// Snapshot fallback (kept for clients that don't use the live socket stream).
app.get('/api/preview', async (req, res) => {
  try {
    if (req.query.tab !== undefined) {
      const shot = await takePreviewScreenshot(req.query.tab);
      return res.json({ ok: true, data: shot.data, pageUrl: shot.url, title: shot.title, index: shot.index, at: Date.now() });
    }
    const file = await takeScreenshot();
    res.json({ ok: true, url: `/screenshots/${file}`, at: Date.now() });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

// Live-panel tab switcher: list open task tabs and choose which one the
// preview mirrors (preview-only; automation keeps its own target tab).
app.get('/api/preview/tabs', async (req, res) => {
  try {
    res.json({ ok: true, tabs: await getPreviewTabs() });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message, tabs: [] });
  }
});

app.post('/api/preview/tab', async (req, res) => {
  try {
    const tabs = await setPreviewTab(req.body || {});
    res.json({ ok: true, tabs });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message, tabs: [] });
  }
});

// AI settings: pluggable providers (ollama default, openai-compatible, anthropic, gemini).
app.get('/api/ai/config', (req, res) => {
  res.json(ai.getConfig());
});

app.post('/api/ai/config', (req, res) => {
  try {
    res.json(ai.saveConfig(req.body || {}));
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post('/api/ai/test', async (req, res) => {
  try {
    const overrides = req.body && Object.keys(req.body).length > 0 ? req.body : null;
    res.json(await ai.testConnection({ overrides }));
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.use('/screenshots', express.static(path.join(__dirname, 'screenshots')));

// Serve the built UI (my-project/dist) when it exists, so one server is enough.
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
}

httpServer.listen(PORT, () => {
  console.log(`Neo server running at ${APP_URL}`);
  // Open the Neo app in Chrome; tasks then run in tabs beside it.
  openApp(APP_URL)
    .then(() => console.log('Neo opened in Chrome. Tasks run in a new tab beside it.'))
    .catch((error) => console.log(`Could not open Chrome automatically: ${error.message}`));
});

httpServer.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Is the Neo server already running?`);
    process.exit(1);
  }
  throw error;
});

// Close the automation Chrome window when the server stops.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await closeBrowser();
    process.exit(0);
  });
}
