import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.resolve('web/node_modules/playwright-core'));

const BASE_URL = process.env.BZ_TEST_URL || 'https://barrier-zero-svjmvfhtsq-ew.a.run.app';
const CHROME_PATH = process.env.BZ_CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT_DIR = path.resolve('logs/playtest-all');
fs.mkdirSync(OUT_DIR, { recursive: true });

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
});

const results = [];
const pageErrors = [];
const failedRequests = [];

async function testTarget(page, buttonLabel, slug) {
  console.log(`\n[CRITIC] Testing target: ${buttonLabel}...`);
  await page.getByRole('button', { name: new RegExp(`^${buttonLabel}$`, 'i') }).first().click();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(OUT_DIR, `${slug}-01-initial.png`) });

  const initialText = await page.locator('body').innerText();
  const initialBeforeDefects = (initialText.match(/(\d+)\s+defects/i) || [])[1] || '?';

  const activeState = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('button[aria-pressed="true"], button.active, button.is-active'))
      .map((b) => (b.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
  });

  const t0 = Date.now();
  await page.getByRole('button', { name: /Simulate & Fix/i }).first().click();

  let timedOut = false;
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
      { timeout: 135000 }
    );
  } catch {
    timedOut = true;
  }

  const elapsedSec = Math.round(((Date.now() - t0) / 1000) * 10) / 10;
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(OUT_DIR, `${slug}-02-after.png`) });

  const afterText = await page.locator('body').innerText();
  const hasFixedVerified = /Fixed & Verified/i.test(afterText);
  const hasPartialFix = /Partial Fix/i.test(afterText);
  const hasZeroDefectsAfter = /Patched via[\s\S]{0,160}0 defects/i.test(afterText);
  const afterDefectsMatch = afterText.match(/Patched via[\s\S]{0,160}?(\d+)\s+defects?/i);
  const afterDefects = afterDefectsMatch ? Number(afterDefectsMatch[1]) : null;
  const hasFocusTrapAfter = /Patched via[\s\S]{0,160}FOCUS TRAP/i.test(afterText);
  const modelMatch = afterText.match(/Patched via\s+([a-z0-9.\-]+)/i);

  let personaDelta = null;
  const summaryMatch = afterText.match(/(Fixed & Verified|Partial Fix)[\s\S]{0,140}/i);
  const statusSummary = summaryMatch ? summaryMatch[0].replace(/\s+/g, ' ').trim() : null;

  const diffTab = page.getByRole('button', { name: /Code Diff/i }).first();
  if (await diffTab.isVisible()) {
    await diffTab.click();
    await page.waitForTimeout(300);
    const diffText = await page.locator('body').innerText();
    const pm = diffText.match(/AUTONOMOUS PERSONA[\s\S]{0,70}/i);
    personaDelta = pm ? pm[0].replace(/\s+/g, ' ').trim() : null;
  }

  const passed = !timedOut && hasFixedVerified && hasZeroDefectsAfter && !hasFocusTrapAfter;
  const entry = {
    target: buttonLabel,
    passed,
    timedOut,
    elapsedSec,
    activeControlsOnSelect: activeState,
    initialBeforeDefects,
    afterDefects,
    modelUsed: modelMatch ? modelMatch[1] : null,
    hasFixedVerified,
    hasPartialFix,
    hasFocusTrapAfter,
    personaDelta,
    statusSummary,
  };
  results.push(entry);
  console.log(`[CRITIC] Result ${buttonLabel}:`, JSON.stringify(entry));
}

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.url().includes('/api/') && res.status() >= 400 && !res.url().includes('/api/fetch-target')) {
      failedRequests.push(`${res.status()} ${res.url()}`);
    }
  });

  console.log(`[CRITIC] Opening live URL ${BASE_URL}...`);
  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1200);

  await testTarget(page, 'Transit Kiosk', 'transit');
  await testTarget(page, 'Shift Roster', 'shift');

  // Test 3: URL / HTML modal (scoped inside #custom-html-drawer)
  console.log('\n[CRITIC] Testing URL / HTML modal (SSRF guard + example.com)...');
  let ssrfBlockedMessage = null;
  let exampleLoadOk = false;
  try {
    await page.getByRole('button', { name: /URL\s*\/\s*HTML/i }).first().click();
    const drawer = page.locator('#custom-html-drawer');
    await drawer.waitFor({ state: 'visible', timeout: 5000 });
    const urlInput = drawer.locator('input[type="url"], input[type="text"], input[placeholder*="http"], input[placeholder*="example"]').first();
    const fetchBtn = drawer.getByRole('button', { name: /Fetch/i }).first();

    // 3a. SSRF protection test
    await urlInput.fill('http://169.254.169.254/latest/meta-data');
    await fetchBtn.click();
    await page.waitForTimeout(1500);
    const drawerText = await drawer.innerText();
    const errMatch = drawerText.match(/(blocked|private|loopback|metadata|SSRF|forbidden|not allowed|invalid|restricted)[^\n]{0,140}/i);
    ssrfBlockedMessage = errMatch ? errMatch[0].trim() : drawerText.slice(0, 220).replace(/\s+/g, ' ');
    await page.screenshot({ path: path.join(OUT_DIR, 'url-modal-ssrf.png') });

    // 3b. Valid external URL (example.com)
    await urlInput.fill('https://example.com');
    await fetchBtn.click();
    await page.waitForTimeout(3000);
    const bodyAfterExample = await page.locator('body').innerText();
    exampleLoadOk = /Example Domain/i.test(bodyAfterExample);
    await page.screenshot({ path: path.join(OUT_DIR, 'url-example-loaded.png') });
  } catch (modalErr) {
    ssrfBlockedMessage = `Modal test error: ${modalErr.message}`;
  }

  const report = {
    liveUrl: BASE_URL,
    allTargetsPassed: results.every((r) => r.passed),
    results,
    ssrfBlockedMessage,
    exampleLoadOk,
    pageErrors,
    failedRequests,
    screenshotsDir: OUT_DIR,
  };

  console.log('\n=== FULL JUDGE PLAYTEST REPORT ===');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
