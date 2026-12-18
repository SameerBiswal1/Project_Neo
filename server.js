// Tiny local server that runs plain-English browser commands for the UI.
// Run: node server.js  ->  http://localhost:3001
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { runCommand, openApp, closeBrowser } = require('./automation');

const app = express();
const PORT = process.env.PORT || 3001;
const APP_URL = process.env.NEO_APP_URL || `http://localhost:${PORT}`;
const DIST_DIR = path.join(__dirname, 'my-project', 'dist');

app.use(cors());
app.use(express.json());

let running = false;
let steps = [];
let currentIndex = -1;

app.get('/api/status', (req, res) => {
  res.json({ running, steps, currentIndex });
});

app.post('/api/run', async (req, res) => {
  const command = typeof req.body?.command === 'string' ? req.body.command.trim() : '';
  if (!command) {
    return res.status(400).json({ ok: false, error: 'Please enter a command.' });
  }
  if (running) {
    return res.status(409).json({ ok: false, error: 'A command is already running.' });
  }

  running = true;
  steps = [];
  currentIndex = -1;

  try {
    const result = await runCommand(command, {
      appUrl: APP_URL,
      onStep: (label, index) => {
        steps[index] = label;
        currentIndex = index;
      },
    });
    res.json({
      ok: true,
      title: result.title,
      url: result.url,
      steps: result.steps,
      screenshot: result.screenshotFile ? `/screenshots/${result.screenshotFile}` : null,
      content: result.content || '',
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  } finally {
    running = false;
    currentIndex = -1;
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
