import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.resolve('web/node_modules/playwright-core'));

const BASE_URL = 'https://barrier-zero-svjmvfhtsq-ew.a.run.app';
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT_DIR = path.resolve('logs/audit-next-level');
fs.mkdirSync(OUT_DIR, { recursive: true });

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
});

const report = {
  baseUrl: BASE_URL,
  dogfoodA11y: null,
  realUrlTest: null,
  ttsPrewarmCheck: null,
};

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const ttsResponses = [];
  page.on('response', (res) => {
    if (res.url().includes('/api/tts')) {
      ttsResponses.push({
        status: res.status(),
        cache: res.headers()['x-tts-cache'] || null,
        ts: Date.now(),
      });
    }
  });

  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1000);

  // 1. Dogfooding A11y Audit on BarrierZero's own UI
  report.dogfoodA11y = await page.evaluate(() => {
    function parseRgb(str) {
      const m = String(str || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (!m) return null;
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
    }
    function lum({ r, g, b }) {
      const lin = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    }
    function contrast(fg, bg) {
      const l1 = lum(fg), l2 = lum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }
    function effectiveBg(el) {
      let cur = el;
      while (cur && cur !== document.documentElement) {
        const c = parseRgb(getComputedStyle(cur).backgroundColor);
        if (c && c.a > 0.5) return c;
        cur = cur.parentElement;
      }
      return { r: 9, g: 9, b: 11, a: 1 };
    }

    const unlabeledControls = [];
    const lowContrast = [];
    const smallButtons = [];

    document.querySelectorAll('button, a, input, select, [role="tab"]').forEach((el) => {
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (st.display === 'none' || st.visibility === 'hidden' || r.width === 0 || r.height === 0) return;

      const label = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!label) unlabeledControls.push(el.id || el.className || el.tagName);

      if (r.height < 28 || r.width < 28) {
        smallButtons.push({ text: label.slice(0, 32), w: Math.round(r.width), h: Math.round(r.height) });
      }

      const fg = parseRgb(st.color);
      const bg = effectiveBg(el);
      if (fg && bg) {
        const ratio = Math.round(contrast(fg, bg) * 100) / 100;
        if (ratio < 4.5) {
          lowContrast.push({ text: label.slice(0, 32), ratio, fg: st.color });
        }
      }
    });

    return {
      hasMain: Boolean(document.querySelector('main')),
      hasH1: Boolean(document.querySelector('h1')),
      hasSkipLink: Boolean(document.querySelector('a[href^="#"]')),
      horizOverflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      unlabeledCount: unlabeledControls.length,
      unlabeledControls: unlabeledControls.slice(0, 8),
      lowContrastCount: lowContrast.length,
      lowContrastSamples: lowContrast.slice(0, 12),
      smallButtonCount: smallButtons.length,
      smallButtonSamples: smallButtons.slice(0, 10),
    };
  });

  // 2. Real-world external URL visual check inside the studio (Hacker News)
  await page.getByRole('button', { name: /URL\s*\/\s*HTML/i }).first().click();
  const drawer = page.locator('#custom-html-drawer');
  await drawer.waitFor({ state: 'visible', timeout: 5000 });
  const urlInput = drawer.locator('input[type="url"], input[type="text"], input[placeholder*="http"]').first();
  await urlInput.fill('https://news.ycombinator.com');
  await drawer.getByRole('button', { name: /Fetch/i }).first().click();
  await page.waitForTimeout(2500);
  const loadedText = await drawer.locator('#custom-html-textarea').inputValue().catch(() => '');
  report.realUrlTest = {
    url: 'https://news.ycombinator.com',
    loadedBytes: loadedText.length,
    hasBaseHref: /<base\s+href=/i.test(loadedText),
    hasRelativeCss: /href=["'][^"':]+\.css/i.test(loadedText),
  };
  const applyBefore = drawer.getByRole('button', { name: /Apply to Before Stage/i }).first();
  if (await applyBefore.isVisible()) {
    await applyBefore.click();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(OUT_DIR, '03-real-url-hackernews.png') });
  }

  // 3. Verify 0-ms TTS background pre-warm after Civic Portal run using stable ID #demo-hear-before-btn
  await page.getByRole('button', { name: /^Civic Portal$/i }).first().click();
  await page.waitForTimeout(900);
  const beforeRunTtsCount = ttsResponses.length;
  await page.getByRole('button', { name: /Simulate & Fix/i }).first().click();
  await page.waitForFunction(
    () => /Fixed & Verified|Partial Fix/i.test(document.body.innerText),
    null,
    { timeout: 115000 }
  );
  await page.waitForTimeout(6000);
  const prewarmResponses = ttsResponses.slice(beforeRunTtsCount);
  const hearBtn = page.locator('#demo-hear-before-btn').first();
  const btnTextBeforeClick = (await hearBtn.innerText()).trim();
  const tClick = Date.now();
  await hearBtn.click();
  await page.waitForTimeout(250);
  const btnTextAfterClick = (await hearBtn.innerText()).trim();
  const captionVisible = await page.locator('#live-caption-banner').isVisible().catch(() => false);
  const captionText = captionVisible ? (await page.locator('#live-caption-banner').innerText()).trim() : '';
  report.ttsPrewarmCheck = {
    prewarmApiCallsObserved: prewarmResponses.length,
    prewarmResponses,
    btnTextBeforeClick,
    btnText250msAfterClick: btnTextAfterClick,
    captionText: captionText.slice(0, 120),
    instantPlayDetected: /Stop/i.test(btnTextAfterClick) && !/Generating/i.test(captionText),
    clickCheckMs: Date.now() - tClick,
  };

  console.log('\n=== NEXT-LEVEL AUDIT REPORT ===');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
