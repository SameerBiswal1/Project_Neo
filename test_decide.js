// Live check: agent decision loop against the configured provider (Ollama).
const ai = require('./ai');
const promptManager = require('./promptManager');

async function main() {
  const config = ai.getConfig();
  console.log('provider:', config.provider, '| model:', config.model, '| ctx:', config.contextLength, '| temp:', config.temperature);

  // Turn 1: blank page, simple goal — expect a "navigate" decision.
  const turns1 = [{ page: { url: 'about:blank', title: '', elements: [] } }];
  const msgs1 = promptManager.buildDecisionMessages({ command: 'Open example.com', turns: turns1 });
  const d1 = await ai.decideNextAction(msgs1, { config });
  console.log('decision 1:', JSON.stringify(d1));

  // Turn 2: page loaded, goal reached — expect "done".
  const turns2 = [
    { page: { url: 'about:blank', title: '', elements: [] } },
    { decision: d1, step: 'Navigate to example.com', status: 'ok', page: { url: 'https://example.com', title: 'Example Domain', elements: ['link: "More information..."'] } },
  ];
  const msgs2 = promptManager.buildDecisionMessages({ command: 'Open example.com', turns: turns2 });
  const d2 = await ai.decideNextAction(msgs2, { config });
  console.log('decision 2:', JSON.stringify(d2));

  // Turn 3: a search-results page where the model should compare before opening.
  const turns3 = [
    { page: { url: 'about:blank', title: '', elements: [] } },
    {
      decision: { decision: 'act', action: { action: 'search', query: 'MERN stack tutorials', site: 'youtube' }, reason: 'search' },
      step: 'Search for "MERN stack tutorials" on youtube',
      status: 'ok',
      page: {
        url: 'https://www.youtube.com/results?search_query=MERN+stack+tutorials',
        title: 'MERN stack tutorials - YouTube',
        elements: [
          'link: "MERN Stack Tutorial for Beginners 2026"',
          'link: "Build a MERN Stack App from Scratch"',
          'link: "Full MERN Course - React, Express, MongoDB"',
          'button: "Search"',
        ],
      },
    },
  ];
  const msgs3 = promptManager.buildDecisionMessages({ command: 'Find three good MERN stack tutorials on YouTube and open the best one', turns: turns3 });
  const d3 = await ai.decideNextAction(msgs3, { config });
  console.log('decision 3:', JSON.stringify(d3));

  const ok1 = d1.decision === 'act' && d1.action?.action === 'navigate';
  const ok2 = d2.decision === 'done';
  const ok3 = d3.decision === 'act' && ['openResult', 'click', 'getPageText', 'inspectPage'].includes(d3.action?.action);
  console.log(ok1 ? 'PASS decision 1 (navigate)' : 'FAIL decision 1');
  console.log(ok2 ? 'PASS decision 2 (done)' : 'FAIL decision 2');
  console.log(ok3 ? 'PASS decision 3 (evaluate then open)' : 'FAIL decision 3: ' + JSON.stringify(d3.action));
  process.exit(ok1 && ok2 && ok3 ? 0 : 1);
}

main().catch((error) => {
  console.error('ERROR:', error.message);
  process.exit(1);
});
