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
const { describeAIAction } = require('./aiPlan');
const { takeScreenshot } = require('./controller');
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
}

function pushEvent(event) {
  const stored = taskManager.pushEvent(event);
  io.emit('neo:event', stored);
  return stored;
}

io.on('connection', (socket) => {
  // Send the full current snapshot so a late joiner sees everything.
  socket.emit('neo:state', statePayload());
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

  // AI is the default; rules remain available as an explicit fallback.
  const requestedMode = req.body?.mode === 'rules' ? 'rules' : 'ai';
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

    const result = requestedMode === 'ai'
      ? await runAgentCommand(command, {
          appUrl: APP_URL,
          onStep,
          onPlan,
          onEvent: pushEvent,
          shouldStop,
          isPaused: taskManager.waitWhilePaused,
          memory: taskManager.getHistory(),
          approveAction: async (action, sensitive) => {
            const label = describeAIAction(action);
            pushEvent({ at: Date.now(), type: 'approval', label: `Confirmation needed: ${label}` });
            broadcastState();
            const verdict = await taskManager.requestApproval(action, sensitive, label);
            broadcastState();
            return verdict;
          },
        })
      : await runCommand(command, { appUrl: APP_URL, onStep, shouldStop });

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
      mode: requestedMode,
      completed,
      timeline: taskManager.getTask()?.timeline || [],
      taskId: task.id,
    });
  } catch (error) {
    if (error instanceof StopError || taskManager.shouldStop()) {
      taskManager.setStatus(taskManager.STATUS.CANCELLED, { error: 'Stopped by user.' });
      broadcastState();
      return res.json({
        ok: false,
        error: 'Stopped by user.',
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

// On-demand live browser preview (screenshots happen only when the user
// asks for the preview, per the product rules).
app.get('/api/preview', async (req, res) => {
  try {
    const file = await takeScreenshot();
    res.json({ ok: true, url: `/screenshots/${file}`, at: Date.now() });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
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
