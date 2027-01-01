import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.resolve('web/node_modules/playwright-core'));

const BASE_URL = process.env.BZ_TEST_URL || 'http://127.0.0.1:18095';
const CHROME_PATH = process.env.BZ_CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT_DIR = path.resolve('logs/audit-t20');
fs.mkdirSync(OUT_DIR, { recursive: true });

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
});

const report = { baseUrl: BASE_URL, dogfood: null, realUrl: null, ttsPrewarm: null };

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const ttsResponses = [];
  page.on('response', (res) => {
    if (res.url().includes('/api/tts')) {
      ttsResponses.push({ status: res.status(), cache: res.headers()['x-tts-cache'] || null });
    }
  });

  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(900);

  // 1. Dogfooding A11y check
  report.dogfood = await page.evaluate(() => {
    const skip = document.querySelector('a.skip-link, a[href="#studio-main"]');
    const pills = Array.from(document.querySelectorAll('.topbar-segmented button, .clarity-persona-pill')).map((el) =>
      Math.round(el.getBoundingClientRect().height)
    );
    return {
      hasSkipLink: Boolean(skip),
      hasStudioMainId: Boolean(document.querySelector('#studio-main')),
      minControlHeightPx: pills.length ? Math.min(...pills) : 0,
      horizOverflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    };
  });

  // 2. Shift Roster cognitive lens screenshot (verify no h1 overlap)
  await page.getByRole('button', { name: /^Shift Roster$/i }).first().click();
  await page.waitForTimeout(900);
  await page.locator('#empathy-lens-btn').click();
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(OUT_DIR, '01-shift-t20-cognitive.png') });
  await page.locator('#empathy-lens-btn').click();
  await page.waitForTimeout(250);

  // 3. Real public URL render test (Hacker News with <base href>)
  const fetchResp = await page.evaluate(async () => {
    const res = await fetch('/api/fetch-target', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://news.ycombinator.com' }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      status: res.status,
      title: data.title || null,
      byteLen: data.byte_len || 0,
      hasBaseHref: /<base\s+href="https:\/\/news\.ycombinator\.com\/?"/i.test(data.sanitized_html || ''),
    };
  });
  report.realUrl = fetchResp;

  await page.getByRole('button', { name: /URL\s*\/\s*HTML/i }).first().click();
  const drawer = page.locator('#custom-html-drawer');
  await drawer.waitFor({ state: 'visible', timeout: 5000 });
  await drawer.locator('#url-loader-input').fill('https://news.ycombinator.com');
  await drawer.locator('#url-loader-btn').click();
  await page.waitForTimeout(2600);
  await page.screenshot({ path: path.join(OUT_DIR, '02-real-url-hackernews.png') });

  // 4. Civic Portal -> Simulate & Fix -> verify real background TTS prewarm & 0-ms click
  await page.getByRole('button', { name: /^Civic Portal$/i }).first().click();
  await page.waitForTimeout(900);
  const startTtsCount = ttsResponses.length;
  await page.getByRole('button', { name: /Simulate & Fix/i }).first().click();
  await page.waitForFunction(
    () => /Fixed & Verified|Partial Fix/i.test(document.body.innerText),
    null,
    { timeout: 115000 }
  );
  // Wait up to 9s for background pre-warm /api/tts responses to settle
  const tWait = Date.now();
  while (Date.now() - tWait < 9000 && ttsResponses.length - startTtsCount < 2) {
    await page.waitForTimeout(300);
  }
  const prewarmCalls = ttsResponses.slice(startTtsCount);
  const hearBtn = page.locator('#demo-hear-before-btn').first();
  await hearBtn.click();
  await page.waitForTimeout(220);
  const btnTextAfter = (await hearBtn.innerText()).trim();
  const captionText = (await page.locator('#live-caption-banner').innerText().catch(() => '')).trim();
  report.ttsPrewarm = {
    prewarmCallsCount: prewarmCalls.length,
    prewarmCalls,
    btnText220msAfterClick: btnTextAfter,
    instantPlay: /Stop/i.test(btnTextAfter) && !/Generating/i.test(captionText),
  };

  console.log('\n=== TASK 20 TARGETED CHECK ===');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
