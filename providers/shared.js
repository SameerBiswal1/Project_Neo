// Shared helpers for all provider adapters.
async function fetchJson(url, options, label) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    const error = new Error(`${label} returned ${response.status}${detail ? `: ${detail}` : '.'}`);
    error.status = response.status;
    const retryAfter = Number(response.headers.get('retry-after'));
    if (response.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0) {
      error.retryAfterMs = Math.min(15000, retryAfter * 1000);
    }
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

// OpenAI-compatible APIs require assistant tool_calls entries to carry an id
// and a type, with arguments serialized as a JSON string. Neo's transcript
// keeps arguments as an object (Ollama's wire format), so normalize outgoing
// messages for Groq/OpenAI/CrowLLM without mutating the shared transcript.
function normalizeOpenAIMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map((message, messageIndex) => {
    if (!message || message.role !== 'assistant' || !Array.isArray(message.tool_calls) || !message.tool_calls.length) {
      return message;
    }
    return {
      ...message,
      tool_calls: message.tool_calls.map((call, callIndex) => {
        const fn = call.function || {};
        const args = fn.arguments;
        return {
          ...call,
          id: call.id || `call_${messageIndex}_${callIndex}`,
          type: call.type || 'function',
          function: {
            ...fn,
            name: fn.name || call.name || '',
            arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
          },
        };
      }),
    };
  });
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

module.exports = { fetchJson, splitSystem, requireKey, safeParseArgs, normalizeOpenAIMessages, requestContext };
