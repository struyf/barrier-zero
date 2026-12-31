import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.resolve('web/node_modules/playwright-core'));

const BASE_URL = process.env.BZ_TEST_URL || 'http://127.0.0.1:18095';
const CHROME_PATH = process.env.BZ_CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT_DIR = path.resolve('logs/playtest');
fs.mkdirSync(OUT_DIR, { recursive: true });

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
});

const findings = [];
const pageErrors = [];
const failedRequests = [];

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.url().includes('/api/') && res.status() >= 400) {
      failedRequests.push(`${res.status()} ${res.url()}`);
    }
  });

  console.log(`[CRITIC] Opening ${BASE_URL} in real Chrome (1280x800)...`);
  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(OUT_DIR, '01-initial.png') });

  const initialText = await page.locator('body').innerText();
  if (!/AI tests your website/i.test(initialText)) {
    findings.push('FAIL: 3-second clarity headline missing above the fold.');
  }
  if (!/Waiting for patch/i.test(initialText)) {
    findings.push('FAIL: After stage did not show Waiting for patch before run.');
  }
  if (!/Maya/i.test(initialText) || !/Arthur/i.test(initialText) || !/Amina/i.test(initialText)) {
    findings.push('FAIL: Above-the-fold persona selector pills missing.');
  }

  // Check Empathy Lens interactive toggle before run
  let empathyLensToggleOk = false;
  const lensBtn = page.locator('#empathy-lens-btn').first();
  if (await lensBtn.isVisible()) {
    await lensBtn.click();
    await page.waitForTimeout(500);
    const pressedOn = await lensBtn.getAttribute('aria-pressed');
    await page.screenshot({ path: path.join(OUT_DIR, '01b-empathy-lens.png') });
    await lensBtn.click();
    await page.waitForTimeout(300);
    const pressedOff = await lensBtn.getAttribute('aria-pressed');
    empathyLensToggleOk = pressedOn === 'true' && pressedOff === 'false';
    if (!empathyLensToggleOk) {
      findings.push(`FAIL: Empathy Lens toggle did not flip aria-pressed cleanly (on=${pressedOn}, off=${pressedOff}).`);
    }
  } else {
    findings.push('FAIL: #empathy-lens-btn not visible in Before stage header.');
  }

  console.log('[CRITIC] Clicking Simulate & Fix...');
  const t0 = Date.now();
  const simBtn = page.getByRole('button', { name: /Simulate & Fix/i }).first();
  await simBtn.click();

  await page.waitForTimeout(7000);
  await page.screenshot({ path: path.join(OUT_DIR, '02-mid-run.png') });

  try {
    await page.waitForFunction(
      () => {
        const txt = document.body.innerText;
        return (
          /Fixed & Verified/i.test(txt) ||
          /Partial Fix/i.test(txt) ||
          /Demo failed/i.test(txt) ||
          /Verification failed/i.test(txt)
        );
      },
      null,
      { timeout: 130000 }
    );
  } catch (waitErr) {
    await page.screenshot({ path: path.join(OUT_DIR, '03-timeout.png') });
    findings.push(`FAIL: Timed out after ${Math.round((Date.now() - t0) / 1000)}s waiting for run verdict (${waitErr.message}).`);
  }

  const elapsedSec = Math.round(((Date.now() - t0) / 1000) * 10) / 10;
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(OUT_DIR, '03-after-run.png') });

  const afterText = await page.locator('body').innerText();
  const topLines = afterText
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 28);

  const hasFixedVerified = /Fixed & Verified/i.test(afterText);
  const hasPartialFix = /Partial Fix/i.test(afterText);
  const hasFocusTrapAfter = /Patched via[\s\S]{0,160}FOCUS TRAP/i.test(afterText);
  const hasZeroDefectsAfter = /Patched via[\s\S]{0,160}0 defects/i.test(afterText);

  let personaDeltaLine = null;
  const diffTab = page.getByRole('button', { name: /Code Diff/i }).first();
  if (await diffTab.isVisible()) {
    await diffTab.click();
    await page.waitForTimeout(300);
    const diffText = await page.locator('body').innerText();
    const m = diffText.match(/AUTONOMOUS PERSONA[\s\S]{0,80}/i);
    personaDeltaLine = m ? m[0].replace(/\s+/g, ' ').trim() : null;
  }

  if (!hasFixedVerified) {
    findings.push(`FAIL: Expected "Fixed & Verified" verdict, got Partial/Other (Partial=${hasPartialFix}).`);
  }
  if (hasFocusTrapAfter) {
    findings.push('FAIL: After stage still reports FOCUS TRAP after remediation.');
  }
  if (!hasZeroDefectsAfter) {
    findings.push('FAIL: After stage did not reach 0 defects.');
  }
  if (pageErrors.length > 0) {
    findings.push(`FAIL: Uncaught browser JS errors: ${pageErrors.join(' | ')}`);
  }
  if (failedRequests.length > 0) {
    findings.push(`FAIL: Failed API requests: ${failedRequests.join(' | ')}`);
  }

  let ttsFeedbackOk = false;
  const hearBeforeBtn = page.getByRole('button', { name: /Hear Blind User \(Before\)/i }).first();
  if (await hearBeforeBtn.isVisible()) {
    await hearBeforeBtn.click();
    await page.waitForTimeout(350);
    const captionText = await page.locator('body').innerText();
    ttsFeedbackOk = /(Generating|Speaking|Blind User Screen Reader)/i.test(captionText);
    if (!ttsFeedbackOk) {
      findings.push('FAIL: Clicking Hear Blind User (Before) did not show immediate loading/caption feedback.');
    }
  } else {
    findings.push('FAIL: Hear Blind User (Before) button not visible after run.');
  }

  const report = {
    passed: findings.length === 0,
    elapsedSec,
    empathyLensToggleOk,
    hasFixedVerified,
    hasPartialFix,
    hasZeroDefectsAfter,
    hasFocusTrapAfter,
    personaDeltaLine,
    ttsFeedbackOk,
    pageErrors,
    failedRequests,
    findings,
    topLines,
    screenshots: [
      path.join(OUT_DIR, '01-initial.png'),
      path.join(OUT_DIR, '01b-empathy-lens.png'),
      path.join(OUT_DIR, '02-mid-run.png'),
      path.join(OUT_DIR, '03-after-run.png'),
    ],
  };

  console.log('\n=== PLAYTEST-CRITIC REPORT ===');
  console.log(JSON.stringify(report, null, 2));

  if (!report.passed) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}
