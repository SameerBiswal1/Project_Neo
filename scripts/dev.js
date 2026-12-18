// Starts the Neo backend (port 3001) and the Vite dev server (port 5173) together.
// Run: npm run dev   (from the project root)
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');

const root = path.join(__dirname, '..');
const frontend = path.join(root, 'my-project');
const appUrl = process.env.NEO_APP_URL || 'http://localhost:5173/';

const children = [];
let shuttingDown = false;
let forcedExit = null;

function killRemaining() {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

function shutdown(code = 0, fromSignal = false) {
  if (shuttingDown) return;
  shuttingDown = true;

  if (!fromSignal) {
    // One side died on its own: stop the other one too.
    killRemaining();
    process.exit(code);
  }

  // On Ctrl+C the terminal signals the children too (the server closes Chrome),
  // so give them a moment to exit cleanly, then force-kill whatever is left.
  forcedExit = setTimeout(() => {
    killRemaining();
    process.exit(code);
  }, 4000);
  if (children.every((c) => c.exitCode !== null || c.signalCode !== null)) {
    clearTimeout(forcedExit);
    process.exit(code);
  }
}

process.on('SIGINT', () => shutdown(0, true));
process.on('SIGTERM', () => shutdown(0, true));

function startChild(name, script, cwd, env) {
  const child = spawn(process.execPath, [script], {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'inherit',
  });
  child.on('exit', (code) => {
    if (shuttingDown) {
      if (children.every((c) => c.exitCode !== null || c.signalCode !== null)) {
        if (forcedExit) clearTimeout(forcedExit);
        process.exit(0);
      }
      return;
    }
    console.log(`${name} exited (code ${code}).`);
    shutdown(code ?? 0);
  });
  children.push(child);
  return child;
}

function canConnect(host, port, timeout) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

async function isPortOpen(port, timeout = 600) {
  // Vite may bind to IPv4 or IPv6 localhost only.
  const results = await Promise.all(['127.0.0.1', '::1'].map((host) => canConnect(host, port, timeout)));
  return results.some(Boolean);
}

async function main() {
  let webPort = 5173;
  try {
    webPort = Number(new URL(appUrl).port) || 80;
  } catch {
    // keep default
  }
  const webAlreadyRunning = await isPortOpen(webPort);

  // Backend: opens Chrome at the Vite URL so the Neo tab and task tabs share one window.
  startChild('Neo server', path.join(root, 'server.js'), root, { NEO_APP_URL: appUrl });

  if (webAlreadyRunning) {
    console.log(`Vite is already running at ${appUrl} — reusing it.`);
  } else {
    startChild('Vite', path.join(frontend, 'node_modules', 'vite', 'bin', 'vite.js'), frontend, {});
  }
}

main();
