// AI factory — provider registry + the one place that talks to adapters.
// All provider-specific code lives in providers/*.js; everything else in the
// app uses the common chat/test interface from here, so the agent engine is
// identical regardless of the selected provider.
const { requestContext } = require('./providers/shared');

const ADAPTERS = {
  ollama: require('./providers/ollama'),
  openai: require('./providers/openai'),
  openaicompatible: require('./providers/openaiCompatible'),
  anthropic: require('./providers/anthropic'),
  gemini: require('./providers/gemini'),
  crowllm: require('./providers/crowllm'),
  groq: require('./providers/groq'),
  openrouter: require('./providers/openrouter'),
};

const PROVIDERS = Object.fromEntries(
  Object.entries(ADAPTERS).map(([id, adapter]) => [id, { id, ...adapter.meta }])
);

const PROVIDER_IDS = Object.keys(PROVIDERS);

function resolveApiKey(config, providerId = config.provider) {
  const saved = config.apiKeys?.[providerId];
  if (saved) return { key: saved, source: 'config' };
  const meta = PROVIDERS[providerId] || PROVIDERS.ollama;
  for (const name of meta.envKeys) {
    const value = (process.env[name] || '').trim();
    if (value) return { key: value, source: 'env' };
  }
  return { key: '', source: 'none' };
}

// Common interface: one chat request to the active provider.
// Returns { text, toolCalls } where toolCalls are normalized to { name, args }.
async function chatWithProvider(messages, {
  config,
  timeoutMs = 60000,
  shouldStop = () => false,
  json = false,
  tools = null,
} = {}) {
  if (typeof fetch !== 'function') throw new Error('Node 18+ is required for the AI client.');
  if (!config?.baseUrl && config?.provider !== 'ollama') {
    const meta = PROVIDERS[config.provider];
    if (meta && !meta.defaultBaseUrl) {
      throw new Error(`No base URL configured for ${meta.label}. Set it in model settings.`);
    }
  }
  if (shouldStop()) throw new Error('Stopped by user.');
  const providerId = PROVIDERS[config.provider] ? config.provider : 'ollama';
  const context = requestContext(timeoutMs, shouldStop);
  try {
    const result = await ADAPTERS[providerId].chat(messages, {
      config,
      apiKey: resolveApiKey(config, providerId).key,
      signal: context.signal,
      json,
      tools,
    });
    if (shouldStop()) throw new Error('Stopped by user.');
    if (typeof result === 'string') return { text: result, toolCalls: [] };
    return { text: String(result?.text || ''), toolCalls: result?.toolCalls || [] };
  } catch (error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') throw new Error(context.reason);
    throw error;
  } finally {
    context.stop();
  }
}

// Common interface: connection test / model listing for the settings UI.
async function testWithProvider(providerId, { config, apiKey, signal } = {}) {
  const id = PROVIDERS[providerId] ? providerId : 'ollama';
  const meta = PROVIDERS[id];
  if (id !== 'ollama' && !config?.baseUrl && meta && !meta.defaultBaseUrl) {
    throw new Error(`No base URL configured for ${meta.label}. Set it in model settings.`);
  }
  return ADAPTERS[id].test({ config, apiKey, signal });
}

module.exports = {
  PROVIDERS,
  PROVIDER_IDS,
  resolveApiKey,
  chatWithProvider,
  testWithProvider,
};
