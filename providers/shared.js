// Shared helpers for all provider adapters.
async function fetchJson(url, options, label) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    const error = new Error(`${label} returned ${response.status}${detail ? `: ${detail}` : '.'}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function splitSystem(messages) {
  return {
    system: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n').trim(),
    rest: messages.filter((m) => m.role !== 'system'),
  };
}

function requireKey(meta, apiKey) {
  if (meta.requiresApiKey && !apiKey) {
    throw new Error(`API key required for ${meta.label}. Add it in model settings or set ${meta.envKeys[0]}.`);
  }
}

function safeParseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw || '{}'));
  } catch {
    return {};
  }
}

// Abort + stop-watchdog context for one AI HTTP request.
function requestContext(timeoutMs, shouldStop) {
  const controller = new AbortController();
  let reason = 'AI request was cancelled.';
  const timer = setTimeout(() => {
    reason = `AI request timed out after ${Math.round(timeoutMs / 1000)}s.`;
    controller.abort();
  }, timeoutMs);
  const watcher = setInterval(() => {
    if (shouldStop?.()) {
      reason = 'Stopped by user.';
      controller.abort();
    }
  }, 200);
  return {
    signal: controller.signal,
    stop() {
      clearTimeout(timer);
      clearInterval(watcher);
    },
    get reason() {
      return reason;
    },
  };
}

module.exports = { fetchJson, splitSystem, requireKey, safeParseArgs, requestContext };
