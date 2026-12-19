// Quick check: goal-drift guard — "Open Google." should end in done after navigate.
const ai = require('./ai');
const promptManager = require('./promptManager');

async function main() {
  const config = ai.getConfig();
  const command = 'Open Google.';
  const turns = [
    { page: { url: 'about:blank', title: '', elements: [] } },
    {
      decision: { decision: 'act', action: { action: 'navigate', url: 'google.com' }, reason: 'open the site' },
      step: 'Navigate to google.com',
      status: 'ok',
      page: {
        url: 'https://www.google.com/',
        title: 'Google',
        elements: ['button: "Search"', 'button: "I\'m Feeling Lucky"', 'link: "About"', 'link: "Privacy"'],
      },
    },
  ];
  const msgs = promptManager.buildDecisionMessages({ command, turns });
  const d = await ai.decideNextAction(msgs, { config });
  console.log('decision after opening Google:', JSON.stringify(d));
  if (d.decision === 'done') {
    console.log('PASS goal reached -> done');
    process.exit(0);
  }
  console.log('FAIL expected done, got', JSON.stringify(d.action));
  process.exit(1);
}
main().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
