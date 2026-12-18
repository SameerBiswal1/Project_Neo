// Phase 3 milestone: AI planner + allowlisted action validation.
// Run: npm run phase3             -> plan a sample command (no browser needed)
//      npm run phase3 -- --run    -> also execute the plan in visible Chrome
//                                    (stop the dev/server first: Chrome profile lock)
const ai = require('./ai');
const { describeAIAction } = require('./aiPlan');

const args = process.argv.slice(2);
const EXECUTE = args.includes('--run');
const COMMAND = args.filter((arg) => arg !== '--run').join(' ').trim()
  || 'Open Google and search for the latest React tutorials.';

async function main() {
  const config = ai.getConfig();
  console.log(`Model: ${config.model} at ${config.baseUrl}`);
  console.log(`Command: ${COMMAND}`);

  const { actions } = await ai.planCommand(COMMAND, { config });
  console.log(`Validated plan (${actions.length}/${config.maxActions} actions):`);
  actions.forEach((action, index) => console.log(`  ${index + 1}. ${describeAIAction(action)}`));

  if (EXECUTE) {
    const { runAICommand } = require('./automation');
    const result = await runAICommand(COMMAND, {
      onStep: (label, index) => console.log(`  [${index + 1}/${actions.length}] ${label}`),
    });
    console.log(`\nAnswer: ${result.answer}`);
    console.log(`URL: ${result.url}`);
    for (const link of (result.links || []).slice(0, 5)) {
      console.log(`  Link: ${link.text} -> ${link.href}`);
    }
  }
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (EXECUTE) {
      const { closeBrowser } = require('./automation');
      await closeBrowser();
    }
  });
