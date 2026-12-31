import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { createProbeInWindow } from '../probe/probeEvaluator';
import {
  MAX_CUSTOM_HTML_BYTES,
  TargetApiError,
  buildAwaitingRemediationHtml,
  fetchExternalTarget,
  fetchShowcaseTargets,
  validateCustomHtmlInput,
} from './targetsClient';

describe('targetsClient API & validation helpers', () => {
  it('fetches showcase targets from GET /api/targets', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        targets: [
          {
            id: 'civic-permit',
            title: 'Municipal Housing & Utility Assistance Portal',
            category: 'Civic Services',
            default_persona: 'maya',
            user_goal: 'Submit relief application',
            naive_linter_score: 96,
            html: '<!doctype html><html lang="en"><body><h1>Civic</h1></body></html>',
          },
        ],
      }),
    });

    const targets = await fetchShowcaseTargets(mockFetch as unknown as typeof fetch);
    expect(mockFetch).toHaveBeenCalledWith('/api/targets', {
      headers: { Accept: 'application/json' },
    });
    expect(targets).toHaveLength(1);
    expect(targets[0].id).toBe('civic-permit');
  });

  it('calls POST /api/fetch-target and returns sanitized HTML payload', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        url: 'https://example.org/',
        title: 'Example Domain',
        sanitized_html: '<!doctype html><html><body><h1>Example</h1></body></html>',
        byte_len: 58,
      }),
    });

    const result = await fetchExternalTarget('https://example.org/', mockFetch as unknown as typeof fetch);
    expect(result.title).toBe('Example Domain');
    expect(result.byte_len).toBe(58);
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/fetch-target',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ url: 'https://example.org/' }),
      })
    );
  });

  it('surfaces SSRF 403 error message and code cleanly', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({
        error: 'Blocked non-public IPv4 address: 169.254.169.254',
        code: 'ssrf_blocked',
      }),
    });

    await expect(
      fetchExternalTarget('http://169.254.169.254/latest/meta-data/', mockFetch as unknown as typeof fetch)
    ).rejects.toMatchObject({
      name: 'TargetApiError',
      status: 403,
      code: 'ssrf_blocked',
      message: 'Blocked non-public IPv4 address: 169.254.169.254',
    } satisfies Partial<TargetApiError>);
  });

  it('rejects empty and oversized (>256 KB) custom HTML input', () => {
    expect(validateCustomHtmlInput('   ').ok).toBe(false);
    const valid = validateCustomHtmlInput('<h1>Hello</h1>');
    expect(valid.ok).toBe(true);

    const oversized = 'a'.repeat(MAX_CUSTOM_HTML_BYTES + 10);
    const res = validateCustomHtmlInput(oversized);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('256 KB');
    }
  });

  it('escapes title and goal safely in awaiting remediation HTML and probes cleanly with zero defects', () => {
    const html = buildAwaitingRemediationHtml('Portal <script>', 'Finish "goal" & submit');
    expect(html).not.toContain('<script>');
    expect(html).toContain('Portal &lt;script&gt;');
    expect(html).toContain('Finish "goal" &amp; submit');

    const dom = new JSDOM(html, { pretendToBeVisual: true });
    const probe = createProbeInWindow(dom.window as unknown as Window, dom.window.document, {
      viewportMode: 'desktop',
    });
    const snap = probe.runProbe();
    expect(snap.defects).toHaveLength(0);
    expect(snap.modal_trap_detected).toBe(false);
  });
});
