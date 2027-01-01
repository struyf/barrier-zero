import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.resolve('web/node_modules/playwright-core'));

const BASE_URL = process.env.BZ_TEST_URL || 'https://barrier-zero-svjmvfhtsq-ew.a.run.app';
const CHROME_PATH = process.env.BZ_CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT_DIR = path.resolve('logs/deep-audit-t18');
fs.mkdirSync(OUT_DIR, { recursive: true });

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
});

const summary = { baseUrl: BASE_URL, screenshots: [], checks: {}, findings: [] };

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1000);

  // 1. Shift Roster + English i18n check + Cognitive Friction Lens
  await page.getByRole('button', { name: /^Shift Roster$/i }).first().click();
  await page.waitForTimeout(1100);
  const shiftIframeText = await page.frameLocator('#iframe-before').locator('body').innerText().catch(() => '');
  summary.checks.shiftHasDutchTokens = /(beschikbaarheid|bevestiging|aanvraag|instelling|overzicht|·\s*[bo]\b)/i.test(shiftIframeText);
  if (summary.checks.shiftHasDutchTokens) {
    summary.findings.push('FAIL: Dutch/truncated tokens still present in Shift Roster +35% i18n text.');
  }
  await page.screenshot({ path: path.join(OUT_DIR, '01-shift-english-i18n.png') });
  summary.screenshots.push('01-shift-english-i18n.png');

  await page.locator('#empathy-lens-btn').click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT_DIR, '01b-shift-cognitive-lens.png') });
  summary.screenshots.push('01b-shift-cognitive-lens.png');
  await page.locator('#empathy-lens-btn').click();
  await page.waitForTimeout(300);

  // 2. Compact URL / HTML Modal + SSRF Error
  await page.getByRole('button', { name: /URL\s*\/\s*HTML/i }).first().click();
  const drawer = page.locator('#custom-html-drawer');
  await drawer.waitFor({ state: 'visible', timeout: 5000 });
  const urlInput = drawer.locator('input[type="url"], input[type="text"], input[placeholder*="http"]').first();
  await urlInput.fill('http://169.254.169.254/latest/meta-data');
  await drawer.getByRole('button', { name: /Fetch/i }).first().click();
  await page.waitForTimeout(1400);
  const urlSecBox = await drawer.locator('.modal-url-section').boundingBox().catch(() => null);
  summary.checks.urlModalSectionHeightPx = urlSecBox ? Math.round(urlSecBox.height) : null;
  await page.screenshot({ path: path.join(OUT_DIR, '02-url-modal-compact.png') });
  summary.screenshots.push('02-url-modal-compact.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // 3. Civic Portal -> Simulate & Fix -> Capture Patch Theater (check Blind Curtain is OFF!)
  await page.getByRole('button', { name: /^Civic Portal$/i }).first().click();
  await page.waitForTimeout(1000);
  await page.getByRole('button', { name: /Simulate & Fix/i }).first().click();

  try {
    await page.waitForFunction(
      () => /Running 4\/5|Synthesizing|Repairing \d+ detected barriers/i.test(document.body.innerText),
      null,
      { timeout: 50000 }
    );
    await page.waitForTimeout(1200);
    const lensPressedDuringFix = await page.locator('#empathy-lens-btn').getAttribute('aria-pressed');
    summary.checks.empathyLensOffDuringFix = lensPressedDuringFix === 'false';
    await page.screenshot({ path: path.join(OUT_DIR, '03-civic-patch-theater.png') });
    summary.screenshots.push('03-civic-patch-theater.png');
  } catch {
    summary.findings.push('Could not capture Patch Theater during Fix stage within 50s.');
  }

  // Wait for completion
  await page.waitForFunction(
    () => /Fixed & Verified|Partial Fix|Demo failed/i.test(document.body.innerText),
    null,
    { timeout: 120000 }
  );
  await page.waitForTimeout(800);

  // 4. Rubric Scores tab (verify no "Stale · Re-run" and check trapped -> escapable)
  const rubricTab = page.getByRole('tab', { name: /Rubric Scores/i }).first();
  await rubricTab.scrollIntoViewIfNeeded();
  await rubricTab.click();
  await page.waitForTimeout(400);
  await page.evaluate(() => window.scrollBy(0, 300));
  await page.waitForTimeout(250);
  const rubricText = await page.locator('#drawer-panel-rubrics').innerText().catch(() => '');
  summary.checks.rubricsHasStaleBadge = /Stale\s*·\s*Re-run/i.test(rubricText);
  summary.checks.rubricsFocusDelta = (rubricText.match(/(trapped|escapable)\s*→\s*(trapped|escapable)/i) || [])[0] || null;
  await page.screenshot({ path: path.join(OUT_DIR, '04-drawer-rubrics.png') });
  summary.screenshots.push('04-drawer-rubrics.png');

  // 5. Code Diff tab (verify trapped -> escapable)
  const diffTab = page.getByRole('tab', { name: /Code Diff/i }).first();
  await diffTab.click();
  await page.waitForTimeout(350);
  const diffText = await page.locator('#drawer-panel-diff').innerText().catch(() => '');
  summary.checks.diffFocusDelta = (diffText.match(/(trapped|escapable)\s*→\s*(trapped|escapable)/i) || [])[0] || null;
  await page.screenshot({ path: path.join(OUT_DIR, '05-drawer-diff.png') });
  summary.screenshots.push('05-drawer-diff.png');

  console.log('\n=== TASK 18 VERIFICATION SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await browser.close();
}
