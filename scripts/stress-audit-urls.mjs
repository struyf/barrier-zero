import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.resolve('web/node_modules/playwright-core'));

const BASE_URL = 'https://barrier-zero-svjmvfhtsq-ew.a.run.app';
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT_DIR = path.resolve('logs/stress-audit');
fs.mkdirSync(OUT_DIR, { recursive: true });

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
});

const report = {
  baseUrl: BASE_URL,
  mobileManualCheck: null,
  urlRuns: [],
  pageErrors: [],
};

async function runExternalUrlE2E(page, apiLog, url, slug) {
  const startIdx = apiLog.length;
  await page.getByRole('button', { name: /URL/i }).first().click();
  const drawer = page.locator('#custom-html-drawer');
  await drawer.waitFor({ state: 'visible', timeout: 5000 });
  await drawer.locator('#url-loader-input').fill(url);
  await drawer.locator('#url-loader-btn').click();
  // Wait for drawer to close (or error)
  await page.waitForTimeout(2800);
  const stillOpen = await drawer.isVisible().catch(() => false);
  if (stillOpen) {
    const errText = await drawer.locator('#url-modal-error').innerText().catch(() => '');
    await page.screenshot({ path: path.join(OUT_DIR, `${slug}-01-load-error.png`) });
    await page.keyboard.press('Escape');
    return { url, loaded: false, loadError: errText.trim() || 'Drawer remained open' };
  }

  const beforeMeta = (await page.locator('#meta-before').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  await page.screenshot({ path: path.join(OUT_DIR, `${slug}-01-loaded.png`) });

  const t0 = Date.now();
  await page.getByRole('button', { name: /Simulate & Fix/i }).first().click();

  let outcome = 'timeout';
  try {
    await page.waitForFunction(
      () => /Fixed & Verified|Partial Fix|Demo failed|Verification failed|Remediation Failed|Rate Limit/i.test(document.body.innerText),
      null,
      { timeout: 135000 }
    );
    const body = await page.locator('body').innerText();
    if (/Fixed & Verified/i.test(body)) outcome = 'Fixed & Verified';
    else if (/Partial Fix/i.test(body)) outcome = 'Partial Fix';
    else outcome = 'Error/Halted';
  } catch {
    outcome = 'Timeout (>135s)';
  }

  const elapsedSec = Math.round(((Date.now() - t0) / 1000) * 10) / 10;
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(OUT_DIR, `${slug}-02-after.png`) });

  const afterMeta = (await page.locator('#meta-after').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  const statusBar = (await page.locator('#quick-demo-slot').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  const calls = apiLog.slice(startIdx);

  return {
    url,
    loaded: true,
    beforeMeta,
    afterMeta,
    outcome,
    elapsedSec,
    statusBar: statusBar.slice(0, 260),
    apiCalls: calls,
  };
}

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const apiLog = [];

  page.on('pageerror', (err) => report.pageErrors.push(err.message));
  page.on('response', async (res) => {
    if (res.url().includes('/api/')) {
      const endpoint = new URL(res.url()).pathname;
      const entry = { endpoint, status: res.status() };
      if (res.status() >= 400) {
        entry.errorBody = (await res.text().catch(() => '')).slice(0, 220);
      }
      apiLog.push(entry);
    }
  });

  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(900);

  // 1. Visual check: 360px Mobile mode + Manual Controls + DOM Inspector accordion
  await page.getByRole('button', { name: /^360px$/i }).first().click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /Manual Controls/i }).first().click();
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(OUT_DIR, '00-mobile-360-manual-controls.png') });
  report.mobileManualCheck = await page.evaluate(() => ({
    horizOverflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    beforeFrameMode: document.querySelector('#frame-before')?.getAttribute('data-mode') || null,
    manualBarsVisible: Array.from(document.querySelectorAll('[data-manual-controls-bar]')).filter((el) => !el.hidden).length,
  }));
  // Reset back to Desktop & hide Manual Controls
  await page.getByRole('button', { name: /Manual Controls/i }).first().click();
  await page.getByRole('button', { name: /^Desktop$/i }).first().click();
  await page.waitForTimeout(400);

  // 2. Real external URL #1: https://example.com
  console.log('[STRESS] Running full Simulate & Fix on https://example.com...');
  report.urlRuns.push(await runExternalUrlE2E(page, apiLog, 'https://example.com', '01-example'));

  // 3. Real external URL #2: https://news.ycombinator.com (31.4 KB, 161 barriers)
  console.log('[STRESS] Running full Simulate & Fix on https://news.ycombinator.com...');
  report.urlRuns.push(await runExternalUrlE2E(page, apiLog, 'https://news.ycombinator.com', '02-hackernews'));

  console.log('\n=== REAL-WORLD STRESS AUDIT REPORT ===');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
