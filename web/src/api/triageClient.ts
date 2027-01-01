import type {
  ApiErrorResponse,
  TriageAnswers,
  TriageRequest,
  TriageResponse,
} from '../types/contracts';

export class TriageApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status: number, code?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'TriageApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface ConfidenceBadge {
  label: string;
  tone: 'high' | 'medium' | 'low';
  percentText: string;
}

export interface ScoreSeverityBadge {
  label: string;
  tone: 'clean' | 'warn' | 'critical';
}

export function clampProbability(value: number | null | undefined): number {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}

export function formatProbabilityPercent(prob: number | null | undefined): string {
  const clamped = clampProbability(prob);
  return `${(clamped * 100).toFixed(1)}%`;
}

export function classifyConfidence(confidence: number | null | undefined): ConfidenceBadge {
  const c = clampProbability(confidence);
  const percentText = `${Math.round(c * 100)}%`;
  if (c >= 0.85) {
    return { label: 'High conf', tone: 'high', percentText };
  }
  if (c >= 0.65) {
    return { label: 'Med conf', tone: 'medium', percentText };
  }
  return { label: 'Low conf', tone: 'low', percentText };
}

export function classifyScoreSeverity(score: number | null | undefined): ScoreSeverityBadge {
  const s = typeof score === 'number' && !Number.isNaN(score) ? score : 0;
  if (s >= 1.35) {
    return { label: 'Severe', tone: 'critical' };
  }
  if (s >= 0.6) {
    return { label: 'Moderate', tone: 'warn' };
  }
  return { label: 'Clean', tone: 'clean' };
}

/**
 * Mirrors SPEC.md escalation heuristic:
 * Escalate from `gemini-helium` to `gemini-4-neon` when `focus_escapability == "trapped"`
 * AND at least 2 severe rubric scores (`>= 1.5`) co-occur.
 */
export function shouldRecommendNeonEscalation(
  answers: TriageAnswers,
  personaBlocked = false
): boolean {
  const trappedOrBlocked = answers.focus_escapability.choice === 'trapped' || personaBlocked;
  if (!trappedOrBlocked) return false;
  const severeCount = [
    answers.visual_clipping.score ?? 0,
    answers.screen_reader_clarity.score ?? 0,
    answers.plain_language_clarity.score ?? 0,
  ].filter((score) => score >= 1.5).length;
  return severeCount >= 2;
}

const defaultBoundFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

export async function runRubricTriage(
  req: TriageRequest,
  fetchImpl: typeof fetch = defaultBoundFetch,
  signal?: AbortSignal
): Promise<TriageResponse> {
  const resp = await fetchImpl('/api/triage', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(req),
    signal,
  });

  if (!resp.ok) {
    let message = `Triage request failed (HTTP ${resp.status})`;
    let code: string | undefined;
    let retryAfterSeconds: number | undefined;
    const headerRetry = Number(resp.headers?.get('retry-after'));
    if (Number.isFinite(headerRetry) && headerRetry > 0) {
      retryAfterSeconds = headerRetry;
    }
    try {
      const errBody = (await resp.json()) as ApiErrorResponse;
      if (errBody?.error) {
        message = errBody.error;
      }
      code = errBody?.code;
      if (typeof errBody?.retry_after_seconds === 'number' && errBody.retry_after_seconds > 0) {
        retryAfterSeconds = errBody.retry_after_seconds;
      }
    } catch {
      // Keep status fallback message
    }
    throw new TriageApiError(message, resp.status, code, retryAfterSeconds);
  }

  const data = (await resp.json()) as TriageResponse;
  if (
    !data ||
    !data.answers ||
    !data.answers.focus_escapability ||
    !data.answers.visual_clipping ||
    !data.answers.screen_reader_clarity ||
    !data.answers.plain_language_clarity
  ) {
    throw new TriageApiError('Malformed /api/triage response payload', 500, 'invalid_response');
  }

  return data;
}
