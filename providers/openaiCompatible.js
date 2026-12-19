// OpenAI-compatible adapter — any endpoint that speaks the OpenAI
// /chat/completions protocol (DeepSeek, Groq, LM Studio, vLLM, ...).
// Wire behaviour is identical to the OpenAI adapter; only the registry
// entry (label/defaults) differs, so it reuses the same implementation.
const openai = require('./openai');

module.exports = {
  chat: openai.chat,
  test: openai.test,
  meta: {
    label: 'OpenAI-compatible (custom)',
    defaultBaseUrl: '',
    defaultModel: 'gpt-4o-mini',
    requiresApiKey: false,
    envKeys: ['OPENAI_API_KEY', 'NEO_AI_API_KEY'],
  },
};
