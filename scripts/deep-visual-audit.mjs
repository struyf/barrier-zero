import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.resolve('web/node_modules/playwright-core'));

const BASE_URL = process.env.BZ_TEST_URL || 'https://barrier-zero-svjmvfhtsq-ew.a.run.app';
const CHROME_PATH = process.env.BZ_CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT_DIR = path.resolve('logs/deep-audit');
fs.mkdirSync(OUT_DIR, { recursive: true });

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
});

const summary = { baseUrl: BASE_URL, screenshots: [], findings: [], probeDetails: {} };

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1000);

  // 1. Transit Kiosk + Arthur Low-Vision Empathy Lens
  await page.getByRole('button', { name: /^Transit Kiosk$/i }).first().click();
  await page.waitForTimeout(1100);
  const transitBeforeMeta = await page.locator('#meta-before').innerText().catch(() => '');
  summary.probeDetails.transitBeforeMeta = transitBeforeMeta.replace(/\s+/g, ' ').trim();
  await page.screenshot({ path: path.join(OUT_DIR, '01-transit-initial.png') });
  summary.screenshots.push('01-transit-initial.png');

  await page.locator('#empathy-lens-btn').click();
  await page.waitForTimeout(500);
  const transitIframeFilter = await page.locator('#iframe-before').evaluate((el) => getComputedStyle(el).filter);
  summary.probeDetails.transitLowVisionFilter = transitIframeFilter;
  await page.screenshot({ path: path.join(OUT_DIR, '01b-transit-empathy-lowvision.png') });
  summary.screenshots.push('01b-transit-empathy-lowvision.png');
  await page.locator('#empathy-lens-btn').click();
  await page.waitForTimeout(300);

  // Check if #confirm-pass-btn is actually occluded at 200% zoom on Transit Kiosk
  const transitConfirmRect = await page.frameLocator('#iframe-before').locator('#confirm-pass-btn').boundingBox().catch(() => null);
  const transitStickyRect  = await page.frameLocator('#iframe-before').locator('#sticky-checkout-bar').boundingBox().catch(() => null);
  summary.probeDetails.transitRects = { confirmBtn: transitConfirmRect, stickyBar: transitStickyRect };

  // 2. Shift Roster + Amina Cognitive Friction Empathy Lens
  await page.getByRole('button', { name: /^Shift Roster$/i }).first().click();
  await page.waitForTimeout(1100);
  const shiftBeforeMeta = await page.locator('#meta-before').innerText().catch(() => '');
  summary.probeDetails.shiftBeforeMeta = shiftBeforeMeta.replace(/\s+/g, ' ').trim();
  await page.screenshot({ path: path.join(OUT_DIR, '02-shift-initial.png') });
  summary.screenshots.push('02-shift-initial.png');

  await page.locator('#empathy-lens-btn').click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT_DIR, '02b-shift-empathy-cognitive.png') });
  summary.screenshots.push('02b-shift-empathy-cognitive.png');
  await page.locator('#empathy-lens-btn').click();
  await page.waitForTimeout(300);

  // 3. URL / HTML Modal + SSRF Error visual capture
  await page.getByRole('button', { name: /URL\s*\/\s*HTML/i }).first().click();
  const drawer = page.locator('#custom-html-drawer');
  await drawer.waitFor({ state: 'visible', timeout: 5000 });
  const urlInput = drawer.locator('input[type="url"], input[type="text"], input[placeholder*="http"]').first();
  await urlInput.fill('http://169.254.169.254/latest/meta-data');
  await drawer.getByRole('button', { name: /Fetch/i }).first().click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT_DIR, '03-url-modal-ssrf.png') });
  summary.screenshots.push('03-url-modal-ssrf.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // 4. Civic Portal -> Simulate & Fix -> Capture Live Patch Theater during Fix stage + all 3 bottom tabs after
  await page.getByRole('button', { name: /^Civic Portal$/i }).first().click();
  await page.waitForTimeout(1000);
  await page.getByRole('button', { name: /Simulate & Fix/i }).first().click();

  // Wait for Fix stage (Running 4/5 or Synthesizing) to capture Live Patch Theater
  let capturedFix = false;
  try {
    await page.waitForFunction(
      () => {
        const txt = document.body.innerText;
        return /Running 4\/5|Synthesizing|Patching|Generating surgical/i.test(txt);
      },
      null,
      { timeout: 45000 }
    );
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(OUT_DIR, '04-civic-patch-theater.png') });
    summary.screenshots.push('04-civic-patch-theater.png');
    capturedFix = true;
  } catch {
    summary.findings.push('Could not catch Fix stage for Patch Theater screenshot within 45s.');
  }
  summary.probeDetails.capturedPatchTheater = capturedFix;

  // Wait for completion
  await page.waitForFunction(
    () => /Fixed & Verified|Partial Fix|Demo failed/i.test(document.body.innerText),
    null,
    { timeout: 110000 }
  );
  await page.waitForTimeout(800);

  // Capture bottom drawer tabs (scroll to bottom drawer)
  const drawerEl = page.locator('#drawer-panel-agent, .inspector-drawer, .bottom-drawer').first();
  if (await drawerEl.isVisible()) {
    await drawerEl.scrollIntoViewIfNeeded();
  } else {
    await page.evaluate(() => window.scrollTo(0, 620));
  }
  await page.waitForTimeout(400);

  await page.getByRole('button', { name: /Agent & Audio/i }).first().click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT_DIR, '05-drawer-agent-audio.png') });
  summary.screenshots.push('05-drawer-agent-audio.png');

  await page.getByRole('button', { name: /Rubric Scores/i }).first().click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT_DIR, '06-drawer-rubrics.png') });
  summary.screenshots.push('06-drawer-rubrics.png');

  await page.getByRole('button', { name: /Code Diff/i }).first().click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT_DIR, '07-drawer-diff.png') });
  summary.screenshots.push('07-drawer-diff.png');

  // Check if After submit button is clipped below viewport at 1280x800
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
  const afterFrameBox = await page.locator('#iframe-after').boundingBox();
  const afterSubmitBox = await page.frameLocator('#iframe-after').locator('#submit-relief-btn, button[type="submit"], .submit-cta').first().boundingBox().catch(() => null);
  summary.probeDetails.civicAfterSubmitClip = { afterFrameBox, afterSubmitBox };

  console.log('\n=== DEEP VISUAL AUDIT SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await browser.close();
}
