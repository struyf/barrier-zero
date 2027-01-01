import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
  buildSvgForeignObjectDataUrl,
  sanitizeHtmlForSvgForeignObject,
} from './viewportCapture';

describe('viewportCapture', () => {
  it('strips scripts and external network URLs while preserving inline CSS and DOM structure', () => {
    const html = `<!doctype html>
      <html lang="en">
      <head>
        <link rel="stylesheet" href="https://cdn.example.com/site.css" />
        <style>.cta { background: #111; color: #fff; }</style>
      </head>
      <body>
        <img src="https://cdn.example.com/hero.png" alt="Hero" />
        <button class="cta">Submit</button>
        <script>alert("x")</script>
      </body>
      </html>`;

    const clean = sanitizeHtmlForSvgForeignObject(html);
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('cdn.example.com');
    expect(clean).toContain('.cta { background: #111; color: #fff; }');
    expect(clean).toContain('<button class="cta">Submit</button>');
  });

  it('serializes valid XHTML inside an SVG foreignObject data URL', () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const prevParser = globalThis.DOMParser;
    const prevSerializer = globalThis.XMLSerializer;
    globalThis.DOMParser = dom.window.DOMParser;
    globalThis.XMLSerializer = dom.window.XMLSerializer;
    try {
      const url = buildSvgForeignObjectDataUrl(
        '<!doctype html><html><body><button>Apply</button></body></html>',
        1024,
        430
      );
      expect(url).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
      const decoded = decodeURIComponent(url!.split(',')[1]);
      expect(decoded).toContain('<foreignObject');
      expect(decoded).toContain('width="1024" height="430"');
      expect(decoded).toContain('Apply');
    } finally {
      globalThis.DOMParser = prevParser;
      globalThis.XMLSerializer = prevSerializer;
    }
  });
});