// Central tool registry for the NEO agent engine.
// One place that defines every tool the model may use: prompt text, JSON
// schemas for native provider tool-calling, and sensitivity flags used by the
// approval gate. Every tool still maps to an action validated by aiPlan.js —
// there is no path from a model to JavaScript, shell commands or the filesystem.
const { PRESS_KEYS, DIRECTIONS } = require('./aiPlan');

const TOOLS = [
  {
    name: 'navigate',
    description: 'Open a website by full http(s) URL or a known site name (google, youtube, github, wikipedia, ...).',
    properties: { url: { type: 'string', description: 'Full http(s) URL, e.g. https://example.com' } },
    required: ['url'],
  },
  {
    name: 'search',
    description: 'Search and land on the results page. The search is submitted immediately, so never press Enter afterwards. When the user names a site ("search YouTube for X", "on github"), you MUST pass it as "site": that is where the search happens. Only omit "site" when no site was mentioned.',
    properties: {
      query: { type: 'string', description: 'What to search for, without the site name' },
      site: { type: 'string', description: 'Site to search on: youtube, google, github, wikipedia, bing, duckduckgo, amazon. Required whenever the user named one.' },
    },
    required: ['query'],
  },
  {
    name: 'openResult',
    description: 'Open the Nth result (1 = first) of the current results page. Use this to open/play a result instead of clicking a vague target.',
    properties: { index: { type: 'integer', minimum: 1, maximum: 10, description: '1-based result number' } },
    required: ['index'],
  },
  {
    name: 'click',
    description: 'Click a visible button or link by its EXACT visible label as shown in the page observation (e.g. "Search", "Sign in"). Never invent a label.',
    properties: { target: { type: 'string', description: 'Exact visible label of the element' } },
    required: ['target'],
  },
  {
    name: 'type',
    description: 'Replace the content of a text field (search box, input, textarea) with text. Does not submit.',
    properties: {
      target: { type: 'string', description: 'Field label, placeholder or selector' },
      text: { type: 'string', description: 'Text to enter' },
    },
    required: ['target', 'text'],
  },
  {
    name: 'fill',
    description: 'Fill a form field with text (same behaviour as type).',
    properties: {
      target: { type: 'string', description: 'Field label, placeholder or selector' },
      text: { type: 'string', description: 'Text to enter' },
    },
    required: ['target', 'text'],
  },
  {
    name: 'pressKey',
    description: 'Press a keyboard key. Use enter to submit a form or a typed search.',
    properties: { key: { type: 'string', enum: [...PRESS_KEYS], description: 'Key to press' } },
    required: ['key'],
  },
  {
    name: 'scroll',
    description: 'Scroll the current page.',
    properties: { direction: { type: 'string', enum: [...DIRECTIONS], description: 'Scroll direction' } },
    required: ['direction'],
  },
  { name: 'goBack', description: 'Go back to the previous page in history.', properties: {}, required: [] },
  { name: 'goForward', description: 'Go forward again after a goBack.', properties: {}, required: [] },
  {
    name: 'inspectPage',
    description: 'Re-inspect the current page and return its visible interactive elements. Use when you need an up-to-date list of buttons, links and fields.',
    properties: {},
    required: [],
  },
  {
    name: 'getPageText',
    description: 'Read the main text content of the current page (title, headings and up to ~6000 characters). Use before judging or summarising page content.',
    properties: {},
    required: [],
  },
  {
    name: 'getLinks',
    description: 'Collect the useful links on the current page (text + URL). Use to gather result links for the final answer.',
    properties: {},
    required: [],
  },
  {
    name: 'takeScreenshot',
    description: 'Capture a screenshot of the current page. Only use when the user explicitly asks for a screenshot.',
    properties: {},
    required: [],
  },
  {
    name: 'waitForPage',
    description: 'Wait a short time for the page to settle or finish loading.',
    properties: { seconds: { type: 'number', minimum: 0.1, maximum: 20, description: 'Seconds to wait (default 2)' } },
    required: [],
  },
  {
    name: 'openNewTab',
    description: 'Open a new browser tab beside the current one, optionally already navigated to a URL.',
    properties: { url: { type: 'string', description: 'Optional full http(s) URL' } },
    required: [],
  },
  {
    name: 'switchTab',
    description: 'Switch to another open tab by its 1-based number (see observation.tabs).',
    properties: { index: { type: 'integer', minimum: 1, maximum: 12, description: '1-based tab number' } },
    required: ['index'],
  },
  {
    name: 'closeTab',
    description: 'Close a tab by 1-based number; without an index closes the current task tab. The Neo tab can never be closed this way.',
    properties: { index: { type: 'integer', minimum: 1, maximum: 12, description: '1-based tab number (optional)' } },
    required: [],
  },
];

// Sensitive actions pause the task until the user explicitly approves them.
const SENSITIVE_CLICK = /\b(buy now|purchase|pay now|checkout|place order|order now|submit order|confirm order|complete (?:order|purchase|payment)|transfer funds|send money|confirm payment|delete|remove|erase|empty cart|clear cart|sign out|log out|unsubscribe|close account|cancel account)\b/i;
const SENSITIVE_URL = /(paypal|checkout|payment|billing|stripe)/i;

function isSensitiveAction(action) {
  if (!action) return null;
  if (action.type === 'click' && SENSITIVE_CLICK.test(action.text || '')) {
    return `click "${action.text}"`;
  }
  if (action.type === 'navigate' && SENSITIVE_URL.test(action.target || '')) {
    return `open ${action.target}`;
  }
  return null;
}

// One-line-per-tool summary for the system prompt. When the full schemas are
// already sent natively (tool-calling providers), `full=false` produces a
// names-only list so the prompt doesn't repeat descriptions every turn.
function toolSummary(full = true) {
  return TOOLS.map((tool) => {
    const args = Object.keys(tool.properties || {}).join(', ');
    return full
      ? `- ${tool.name}(${args}) — ${tool.description}`
      : `- ${tool.name}(${args})`;
  }).join('\n');
}

// JSON-schema function declarations for providers with native tool calling.
// The `done` control tool lets the model report completion natively; OpenAI/
// Ollama shape is { type:'function', function:{...} } and the Gemini/Anthropic
// adapters unwrap `function` themselves.
function toProviderTools() {
  return [
    ...TOOLS.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: {
          type: 'object',
          properties: tool.properties || {},
          required: tool.required || [],
          additionalProperties: false,
        },
      },
    })),
    {
      type: 'function',
      function: {
        name: 'done',
        description: 'Call this tool (and no other) when the user\'s goal is verifiably achieved according to the observations.',
        parameters: {
          type: 'object',
          properties: { message: { type: 'string', description: 'Short factual status of the completed task' } },
          required: [],
          additionalProperties: false,
        },
      },
    },
  ];
}

module.exports = {
  TOOLS,
  toolSummary,
  toProviderTools,
  isSensitiveAction,
};
