// Tiny local server that runs plain-English or AI-planned browser commands for the UI.
// Run: node server.js  ->  http://localhost:3001
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { runCommand, openApp, closeBrowser, StopError } = require('./automation');
const { runAgentCommand } = require('./agentEngine');
const ai = require('./ai');

const app = express();
const PORT = process.env.PORT || 3001;
const APP_URL = process.env.NEO_APP_URL || `http://localhost:${PORT}`;
const DIST_DIR = path.join(__dirname, 'my-project', 'dist');

app.use(cors());
app.use(express.json({ limit: '64kb' }));

let running = false;
let steps = [];
let currentIndex = -1;
let mode = 'ai';
let stopRequested = false;
let timeline = [];

const TIMELINE_STATUS_LIMIT = 60;

function pushEvent(event) {
  timeline.push(event);
  if (timeline.length > 300) timeline.shift();
}

app.get('/api/status', (req, res) => {
  res.json({
    running,
    steps,
    currentIndex,
    mode,
    stopRequested,
    timeline: timeline.slice(-TIMELINE_STATUS_LIMIT),
    ai: { provider: ai.getConfig().provider, model: ai.getConfig().model },
  });
});

app.post('/api/run', async (req, res) => {
  const command = typeof req.body?.command === 'string' ? req.body.command.trim() : '';
  if (!command) {
    return res.status(400).json({ ok: false, error: 'Please enter a command.' });
  }
  if (running) {
    return res.status(409).json({ ok: false, error: 'A command is already running.' });
  }

  // AI is the default; rules remain available as an explicit fallback.
  const requestedMode = req.body?.mode === 'rules' ? 'rules' : 'ai';
  running = true;
  steps = [];
  currentIndex = -1;
  mode = requestedMode;
  stopRequested = false;
  timeline = [];
  const shouldStop = () => stopRequested;
  const onStep = (label, index) => {
    steps[index] = label;
    currentIndex = index;
  };

  try {
    const result = requestedMode === 'ai'
      ? await runAgentCommand(command, {
          appUrl: APP_URL,
          onStep,
          shouldStop,
          onPlan: (labels) => { steps = labels; },
          onEvent: pushEvent,
        })
      : await runCommand(command, { appUrl: APP_URL, onStep, shouldStop });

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
      completed: result.completed !== false,
      timeline,
    });
  } catch (error) {
    if (error instanceof StopError || stopRequested) {
      return res.json({ ok: false, error: 'Stopped by user.', stopped: true, steps, timeline, mode });
    }
    res.status(500).json({ ok: false, error: error.message, steps, timeline, mode });
  } finally {
    running = false;
    currentIndex = -1;
    stopRequested = false;
  }
});

// Stop mechanism: cooperative checks between actions and during AI requests.
app.post('/api/stop', (req, res) => {
  if (!running) return res.json({ ok: false, error: 'Nothing is running.' });
  stopRequested = true;
  res.json({ ok: true, stopped: true });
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

const httpServer = app.listen(PORT, () => {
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
