import { describe, expect, it } from 'vitest';
import { classifyStudioError, isAbortLikeError } from './errorHandling';
import { PersonaApiError } from './personaClient';
import { RemediateApiError } from './remediateClient';
import { TriageApiError } from './triageClient';
import { TtsApiError } from './ttsClient';

describe('errorHandling.classifyStudioError', () => {
  it('classifies HTTP 429 per-IP rate limit and Gemini quota errors with retry guidance', () => {
    const localLimit = classifyStudioError(
      new TriageApiError('Rate limit exceeded for this IP', 429, 'rate_limited', 15),
      { sourceStage: 'Decision-2 Triage' }
    );
    expect(localLimit.kind).toBe('quota');
    expect(localLimit.retryable).toBe(true);
    expect(localLimit.retryAfterSeconds).toBe(15);
    expect(localLimit.sourceStage).toBe('Decision-2 Triage');
    expect(localLimit.title).toContain('Per-IP Rate Limit');

    const upstreamQuota = classifyStudioError(
      new RemediateApiError('Gemini API rate limit or quota exceeded', 429, 'gemini_quota_exceeded', 20)
    );
    expect(upstreamQuota.kind).toBe('quota');
    expect(upstreamQuota.retryable).toBe(true);
    expect(upstreamQuota.retryAfterSeconds).toBe(20);
    expect(upstreamQuota.suggestion).toContain('20s');
  });

  it('classifies missing GEMINI_API_KEY (503) as non-retryable config notice', () => {
    const notice = classifyStudioError(
      new PersonaApiError('GEMINI_API_KEY is not configured on the server.', 503, 'gemini_not_configured')
    );
    expect(notice.kind).toBe('config');
    expect(notice.retryable).toBe(false);
    expect(notice.title).toContain('Not Configured');
    expect(notice.suggestion).toContain('Deterministic DOM Physics Probing');
  });

  it('classifies temporary 503 service unavailable and network TypeError as retryable', () => {
    const unavail = classifyStudioError(
      new TtsApiError('Gemini API temporarily unavailable', 503, 'gemini_unavailable', 10)
    );
    expect(unavail.kind).toBe('unavailable');
    expect(unavail.retryable).toBe(true);
    expect(unavail.retryAfterSeconds).toBe(10);

    const net = classifyStudioError(new TypeError('Failed to fetch'));
    expect(net.kind).toBe('network');
    expect(net.retryable).toBe(true);
    expect(net.code).toBe('network_error');
  });

  it('classifies SSRF 403, payload size 413, and AbortError accurately', () => {
    const ssrf = classifyStudioError({
      message: 'Blocked non-public IPv4 address: 169.254.169.254',
      status: 403,
      code: 'ssrf_blocked',
    });
    expect(ssrf.kind).toBe('validation');
    expect(ssrf.retryable).toBe(false);
    expect(ssrf.title).toContain('SSRF');

    const tooLarge = classifyStudioError({
      message: 'Payload too large',
      status: 413,
      code: 'payload_too_large',
    });
    expect(tooLarge.kind).toBe('validation');
    expect(tooLarge.title).toContain('413');

    expect(isAbortLikeError(new DOMException('Aborted', 'AbortError'))).toBe(true);
    expect(isAbortLikeError(new Error('Normal error'))).toBe(false);
  });
});
