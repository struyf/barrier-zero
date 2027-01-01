import type { StudioErrorNotice } from '../types/contracts';

interface StructuredErrorLike {
  message?: string;
  status?: number;
  code?: string;
  retryAfterSeconds?: number;
  name?: string;
}

export function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string };
  return e.name === 'AbortError';
}

/**
 * Classifies any BarrierZero API or network error into a graceful, user-facing notice
 * with clear quota/config/retry guidance so judges never hit raw technical dead ends.
 */
export function classifyStudioError(
  err: unknown,
  context: { sourceStage?: string } = {}
): StudioErrorNotice {
  const errObj: StructuredErrorLike =
    err && typeof err === 'object' ? (err as StructuredErrorLike) : {};
  const rawMessage =
    typeof err === 'string'
      ? err
      : typeof errObj.message === 'string' && errObj.message.trim()
        ? errObj.message.trim()
        : 'An unexpected error occurred while contacting the BarrierZero backend.';
  const status = typeof errObj.status === 'number' ? errObj.status : undefined;
  const code = typeof errObj.code === 'string' ? errObj.code : undefined;
  const retryAfter =
    typeof errObj.retryAfterSeconds === 'number' && errObj.retryAfterSeconds > 0
      ? errObj.retryAfterSeconds
      : undefined;
  const lower = rawMessage.toLowerCase();

  // 1. Missing GEMINI_API_KEY configuration (503)
  if (
    code === 'gemini_not_configured' ||
    lower.includes('gemini_api_key is not configured')
  ) {
    return {
      kind: 'config',
      title: 'Gemini API Key Not Configured on Server',
      message: rawMessage,
      suggestion:
        'Set GEMINI_API_KEY in .env (local) or Cloud Run environment variables to enable AI Triage, Persona Agents, TTS Proof, and Surgical Remediation. Deterministic DOM Physics Probing remains fully functional.',
      code: code ?? 'gemini_not_configured',
      status: status ?? 503,
      retryable: false,
      sourceStage: context.sourceStage,
    };
  }

  // 2. Local IP rate limit or upstream Gemini API quota exceeded (429)
  if (
    status === 429 ||
    code === 'rate_limited' ||
    code === 'gemini_quota_exceeded' ||
    lower.includes('rate limit') ||
    lower.includes('quota')
  ) {
    const secs = retryAfter ?? (code === 'rate_limited' ? 15 : 20);
    const isLocalBucket = code === 'rate_limited';
    return {
      kind: 'quota',
      title: isLocalBucket
        ? 'Per-IP Rate Limit Reached (HTTP 429)'
        : 'Gemini API Quota or Rate Limit Reached (HTTP 429)',
      message: rawMessage,
      suggestion: `Please wait ~${secs}s for quota tokens to replenish, then click Retry. Deterministic DOM Physics probing and cached audio remain available immediately.`,
      code: code ?? 'rate_limited',
      status: 429,
      retryable: true,
      retryAfterSeconds: secs,
      sourceStage: context.sourceStage,
    };
  }

  // 3. Temporary upstream unavailability (503)
  if (
    status === 503 ||
    code === 'gemini_unavailable' ||
    lower.includes('temporarily unavailable')
  ) {
    const secs = retryAfter ?? 10;
    return {
      kind: 'unavailable',
      title: 'Gemini API Temporarily Unavailable (HTTP 503)',
      message: rawMessage,
      suggestion: `Automatic backend retries (with exponential backoff) were exhausted. Wait ~${secs}s and click Retry.`,
      code: code ?? 'gemini_unavailable',
      status: 503,
      retryable: true,
      retryAfterSeconds: secs,
      sourceStage: context.sourceStage,
    };
  }

  // 4. SSRF / validation / payload size limits (400 / 403 / 413 / 415)
  if (
    status === 400 ||
    status === 403 ||
    status === 413 ||
    status === 415 ||
    code === 'ssrf_blocked' ||
    code === 'payload_too_large' ||
    code === 'invalid_url' ||
    code === 'empty_html' ||
    code === 'empty_transcript'
  ) {
    return {
      kind: 'validation',
      title:
        code === 'ssrf_blocked'
          ? 'Blocked by SSRF Security Policy (HTTP 403)'
          : status === 413 || code === 'payload_too_large'
            ? 'Payload Exceeds Size Limit (HTTP 413)'
            : 'Request Validation Error',
      message: rawMessage,
      suggestion:
        code === 'ssrf_blocked'
          ? 'Only public HTTP/HTTPS URLs on standard ports 80/443 are permitted. Use one of the built-in showcase apps or Custom HTML/CSS.'
          : status === 413 || code === 'payload_too_large'
            ? lower.includes('128 kb')
              ? ''
              : 'Live single-document remediation supports HTML up to 128 KB. Inspect DOM barriers & Rubric Scores directly, or paste a focused HTML section (< 128 KB) in URL / HTML.'
            : 'Check your input size (max 256 KB HTML / 600 char TTS transcript) and try again.',
      code,
      status,
      retryable: false,
      sourceStage: context.sourceStage,
    };
  }

  // 5. Network / offline errors
  if (
    err instanceof TypeError ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network error') ||
    lower.includes('load failed')
  ) {
    return {
      kind: 'network',
      title: 'Backend Connection Interrupted',
      message: rawMessage,
      suggestion:
        'Check your network connection or confirm the BarrierZero Rust server is reachable, then click Retry.',
      code: 'network_error',
      retryable: true,
      sourceStage: context.sourceStage,
    };
  }

  // 6. Upstream gateway / decode / timeout errors (502 / 504 / fallback)
  return {
    kind: 'upstream',
    title:
      status === 504 || code === 'fetch_timeout'
        ? 'Request Timed Out (HTTP 504)'
        : status
          ? `Upstream Service Error (HTTP ${status})`
          : 'Operation Failed',
    message: rawMessage,
    suggestion:
      'You can retry the operation or inspect the deterministic DOM Physics snapshot and accessibility tree directly.',
    code,
    status,
    retryable: true,
    sourceStage: context.sourceStage,
  };
}
