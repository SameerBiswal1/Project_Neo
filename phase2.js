// Phase 2 milestone: exercise every browser controller action in a visible Chrome window.
// Run: node phase2.js  (or npm run phase2)
const path = require('path');
const controller = require('./controller');

async function main() {
  const info = () => controller.getPageInfo();
  const log = (label, value = '') => console.log(`${label}${value ? `: ${value}` : ''}`);

  // Persistent, visible Chrome session (never headless).
  await controller.getBrowser(null);

  // 1. Open website
  await controller.openWebsite('https://www.wikipedia.org');
  log('Open website', (await info()).title);

  // 2. Read page
  const home = await controller.readPageContent();
  log('Read page', `${home.text.length} chars`);

  // 3. Scroll
  await controller.scrollPage('down');
  log('Scroll', 'down');

  // 4. Click
  await controller.clickElement('English');
  log('Click', `English -> ${(await info()).title}`);

  // 5. Type into a field + Search (fill search field and submit)
  await controller.enterText('Playwright', 'search box');
  log('Type', '"Playwright" into the search box');
  await controller.pressKey('Enter');
  await controller.waitFor(1500);
  log('Search', `${(await info()).title} (${(await info()).url})`);

  // 6. Read the results page
  const results = await controller.readPageContent();
  log('Read page', `${results.text.length} chars${results.headings[0] ? ` — "${results.headings[0]}"` : ''}`);

  // 7. Scroll + Screenshot
  await controller.scrollPage('down');
  const file = await controller.takeScreenshot();
  log('Screenshot', path.join(controller.SCREENSHOTS_DIR, file));

  // 8. Navigate back
  await controller.goBackPage();
  log('Navigate back', (await info()).title);
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await controller.closeBrowser();
  });
