// Phase 1 milestone: control a visible Chrome window with one command.
// Run directly: node phase1.js
const path = require('path');
const { runCommand, SCREENSHOTS_DIR } = require('./automation');

const COMMAND = 'Open Google, search for "MERN stack", open the first result, take a screenshot, close Chrome';

async function main() {
  const result = await runCommand(COMMAND, {
    onStep: (step) => console.log(step),
  });
  console.log(`Opened: ${result.title}`);
  console.log(`URL: ${result.url}`);
  if (result.screenshotFile) {
    console.log(`Screenshot saved: ${path.join(SCREENSHOTS_DIR, result.screenshotFile)}`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
