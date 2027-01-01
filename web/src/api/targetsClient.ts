import type {
  ApiErrorResponse,
  FetchTargetResponse,
  TargetAppSummary,
  TargetsResponse,
} from '../types/contracts';

export const MAX_CUSTOM_HTML_BYTES = 256 * 1024;

export class TargetApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'TargetApiError';
    this.status = status;
    this.code = code;
  }
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function validateCustomHtmlInput(html: string): { ok: true; bytes: number } | { ok: false; error: string; bytes: number } {
  const bytes = utf8ByteLength(html);
  if (!html.trim()) {
    return { ok: false, error: 'HTML/CSS source cannot be empty.', bytes };
  }
  if (bytes > MAX_CUSTOM_HTML_BYTES) {
    return {
      ok: false,
      error: `Custom HTML exceeds the 256 KB limit (${(bytes / 1024).toFixed(1)} KB).`,
      bytes,
    };
  }
  return { ok: true, bytes };
}

const defaultBoundFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

export async function fetchShowcaseTargets(
  fetchImpl: typeof fetch = defaultBoundFetch
): Promise<TargetAppSummary[]> {
  const resp = await fetchImpl('/api/targets', {
    headers: { Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new TargetApiError(`Failed to load showcase targets (HTTP ${resp.status})`, resp.status);
  }
  const data = (await resp.json()) as TargetsResponse;
  if (!data || !Array.isArray(data.targets)) {
    throw new TargetApiError('Malformed /api/targets response', 500);
  }
  return data.targets;
}

export async function fetchExternalTarget(
  rawUrl: string,
  fetchImpl: typeof fetch = defaultBoundFetch
): Promise<FetchTargetResponse> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new TargetApiError('Enter a public http:// or https:// URL to load.', 400, 'invalid_url');
  }

  const resp = await fetchImpl('/api/fetch-target', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ url: trimmed }),
  });

  if (!resp.ok) {
    let message = `Failed to load URL (HTTP ${resp.status})`;
    let code: string | undefined;
    try {
      const errBody = (await resp.json()) as ApiErrorResponse;
      if (errBody?.error) {
        message = errBody.error;
      }
      code = errBody?.code;
    } catch {
      // Keep status-based fallback message
    }
    throw new TargetApiError(message, resp.status, code);
  }

  const payload = (await resp.json()) as FetchTargetResponse;
  if (!payload || typeof payload.sanitized_html !== 'string') {
    throw new TargetApiError('Malformed /api/fetch-target response', 500);
  }
  return payload;
}

export function buildExternalUrlUserGoal(title: string, fallbackUrl?: string): string {
  const normalizedTitle = title.replace(/\s+/g, ' ').replace(/"/g, "'").trim();
  const label = normalizedTitle || fallbackUrl?.trim() || 'this webpage';
  return `Navigate "${label}" cleanly via keyboard and screen reader, check contrast and touch targets, and activate primary controls without traps.`;
}

export function buildAwaitingRemediationHtml(title: string, userGoal: string): string {
  const safeTitle = title
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeGoal = userGoal
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Awaiting Remediation · ${safeTitle}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    main {
      max-width: 460px;
      width: 100%;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-top: 4px solid #059669;
      border-radius: 12px;
      padding: 20px;
    }
    .tag {
      display: inline-block;
      background: #ecfdf5;
      color: #065f46;
      border: 1px solid #a7f3d0;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 0.78rem;
      font-weight: 700;
      margin-bottom: 10px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 1.08rem;
      color: #0f172a;
    }
    p {
      margin: 0 0 10px;
      font-size: 0.88rem;
      color: #334155;
      line-height: 1.5;
    }
    .goal-box {
      background: #f1f5f9;
      border-left: 3px solid #0284c7;
      border-radius: 6px;
      padding: 10px 12px;
      font-size: 0.84rem;
      color: #1e293b;
    }
  </style>
</head>
<body>
  <main data-bz-placeholder="awaiting-patch">
    <span class="tag">After · Waiting for Patch</span>
    <h1>${safeTitle}</h1>
    <p>Click <strong>Simulate &amp; Fix</strong> to generate and verify the repaired page here.</p>
    <div class="goal-box"><strong>User Goal:</strong> ${safeGoal}</div>
  </main>
</body>
</html>`;
}

export const CUSTOM_STARTER_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Custom Accessibility Sandbox</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; padding: 18px; }
    main { max-width: 520px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; padding: 16px; }
    .muted-badge { display: inline-block; background: #f1f5f9; color: #9ea9b8; padding: 4px 10px; border-radius: 999px; font-size: 0.78rem; }
    .clickable-div { margin-top: 12px; border: 1px solid #94a3b8; border-radius: 8px; padding: 12px; cursor: pointer; }
    .icon-btn { width: 32px; height: 32px; border-radius: 6px; border: 1px solid #cbd5e1; background: #f8fafc; cursor: pointer; }
    .submit-btn { margin-top: 14px; background: #1d4ed8; color: #fff; border: none; border-radius: 8px; padding: 10px 16px; font-weight: 700; cursor: pointer; }
  </style>
</head>
<body>
  <main>
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <h1 style="margin:0;font-size:1.1rem;">Custom Form Audit Target</h1>
      <button type="button" class="icon-btn" id="custom-info-btn">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="10"></circle>
          <line x1="12" y1="16" x2="12" y2="12"></line>
          <line x1="12" y1="8" x2="12.01" y2="8"></line>
        </svg>
      </button>
    </div>
    <p style="font-size:0.85rem;color:#334155;">Paste any HTML/CSS snippet to inspect keyboard focus order, contrast ratios, occlusion, and touch targets.</p>
    <span class="muted-badge">Low-contrast hint badge (2.1:1)</span>
    <div class="clickable-div" onclick="document.getElementById('custom-out').textContent='Plan selected';">
      <strong>Standard Service Plan</strong> — Clickable &lt;div&gt; missing keyboard focusability
    </div>
    <div id="custom-out" style="margin-top:10px;font-size:0.82rem;color:#1e40af;"></div>
    <button type="button" class="submit-btn" onclick="document.getElementById('custom-out').textContent='Submitted!';">Continue</button>
  </main>
</body>
</html>`;
