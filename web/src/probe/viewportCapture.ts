export interface CapturedViewportScreenshot {
  base64: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  byteLength: number;
}

export interface ViewportCaptureOptions {
  width?: number;
  height?: number;
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
  timeoutMs?: number;
}

const MAX_CAPTURED_BASE64_CHARS = 150 * 1024;

/**
 * Strips scripts, embedded frames, and cross-origin external links/images so
 * SVG `<foreignObject>` rasterization never stalls or taints the offscreen canvas.
 */
export function sanitizeHtmlForSvgForeignObject(rawHtml: string): string {
  return rawHtml
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, '')
    .replace(/<embed\b[^>]*\/?>/gi, '')
    .replace(/<link\b[^>]*\bhref\s*=\s*(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*')[^>]*\/?>/gi, '')
    .replace(/\bsrc\s*=\s*(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*')/gi, 'src=""')
    .replace(/url\(\s*['"]?https?:\/\/[^)'"]+['"]?\s*\)/gi, 'none');
}

/**
 * Serializes self-contained HTML into a valid XHTML-in-SVG `<foreignObject>` data URL.
 */
export function buildSvgForeignObjectDataUrl(
  rawHtml: string,
  width: number,
  height: number
): string | null {
  if (!rawHtml.trim() || typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') {
    return null;
  }

  const safeW = Math.max(240, Math.min(1440, Math.round(width || 1024)));
  const safeH = Math.max(200, Math.min(1200, Math.round(height || 430)));
  const sanitized = sanitizeHtmlForSvgForeignObject(rawHtml);

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(sanitized, 'text/html');
    const rootEl = doc.documentElement;
    if (!rootEl) return null;

    if (!rootEl.getAttribute('xmlns')) {
      rootEl.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    }

    const xhtml = new XMLSerializer().serializeToString(rootEl);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${safeW}" height="${safeH}" viewBox="0 0 ${safeW} ${safeH}">` +
      `<foreignObject x="0" y="0" width="100%" height="100%">${xhtml}</foreignObject>` +
      `</svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  } catch {
    return null;
  }
}

/**
 * Best-effort, zero-dependency browser screenshot capture of the Before stage HTML.
 * Returns `null` cleanly in headless/jsdom environments or if the canvas is tainted.
 */
export async function captureHtmlViewportScreenshot(
  rawHtml: string,
  opts: ViewportCaptureOptions = {}
): Promise<CapturedViewportScreenshot | null> {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    typeof Image === 'undefined'
  ) {
    return null;
  }

  const srcW = Math.max(240, Math.min(1440, Math.round(opts.width ?? 1024)));
  const srcH = Math.max(200, Math.min(1200, Math.round(opts.height ?? 430)));
  const maxW = Math.max(320, Math.min(1024, Math.round(opts.maxWidth ?? 768)));
  const maxH = Math.max(240, Math.min(960, Math.round(opts.maxHeight ?? 640)));
  const quality = Math.max(0.45, Math.min(0.88, opts.quality ?? 0.72));
  const timeoutMs = Math.max(200, Math.min(2500, Math.round(opts.timeoutMs ?? 900)));

  const svgDataUrl = buildSvgForeignObjectDataUrl(rawHtml, srcW, srcH);
  if (!svgDataUrl) return null;

  const scale = Math.min(1, maxW / srcW, maxH / srcH);
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));

  try {
    const img = await new Promise<HTMLImageElement | null>((resolve) => {
      const el = new Image();
      let settled = false;
      const done = (val: HTMLImageElement | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        el.onload = null;
        el.onerror = null;
        resolve(val);
      };
      const timer = window.setTimeout(() => done(null), timeoutMs);
      el.onload = () => done(el);
      el.onerror = () => done(null);
      el.src = svgDataUrl;
    });

    if (!img) return null;

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext?.('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(img, 0, 0, outW, outH);

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const prefix = 'data:image/jpeg;base64,';
    if (!dataUrl.startsWith(prefix)) return null;

    const base64 = dataUrl.slice(prefix.length).trim();
    if (base64.length < 128 || base64.length > MAX_CAPTURED_BASE64_CHARS) {
      return null;
    }

    return {
      base64,
      mimeType: 'image/jpeg',
      width: outW,
      height: outH,
      byteLength: Math.floor((base64.length * 3) / 4),
    };
  } catch {
    return null;
  }
}