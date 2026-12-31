import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.resolve('web/node_modules/playwright-core'));

const BASE_URL = 'https://barrier-zero-svjmvfhtsq-ew.a.run.app';
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT_DIR = path.resolve('logs/deep-audit');
fs.mkdirSync(OUT_DIR, { recursive: true });

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
});

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(800);

  await page.getByRole('button', { name: /Simulate & Fix/i }).first().click();
  await page.waitForFunction(
    () => /Fixed & Verified|Partial Fix|Demo failed/i.test(document.body.innerText),
    null,
    { timeout: 115000 }
  );
  await page.waitForTimeout(600);

  const tabs = [
    { name: /Agent & Audio/i, file: '05-drawer-agent-audio.png' },
    { name: /Rubric Scores/i, file: '06-drawer-rubrics.png' },
    { name: /Code Diff/i,     file: '07-drawer-diff.png' },
  ];

  for (const t of tabs) {
    const tabEl = page.getByRole('tab', { name: t.name }).first();
    await tabEl.scrollIntoViewIfNeeded();
    await tabEl.click();
    await page.waitForTimeout(350);
    await page.evaluate(() => window.scrollBy(0, 320));
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT_DIR, t.file) });
    console.log(`[AUDIT] Saved ${t.file}`);
  }
} finally {
  await browser.close();
}
