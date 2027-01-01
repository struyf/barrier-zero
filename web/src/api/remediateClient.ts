import type {
  ApiErrorResponse,
  DiffStats,
  ParsedDiffLine,
  PersonaSessionState,
  PersonaTimelineEntry,
  ProbeSnapshot,
  RemediateRequest,
  RemediateResponse,
  RemediationState,
  TriageAnswers,
  TriageResponse,
  VerificationSummary,
} from '../types/contracts';

export class RemediateApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status: number, code?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'RemediateApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function createInitialRemediationState(): RemediationState {
  return {
    phase: 'idle',
    deepRepair: false,
    autoVerify: true,
    result: null,
    error: null,
    completedAt: null,
    verification: null,
  };
}

/**
 * Strips any runtime probe artifacts (`<script data-bz-probe...>...</script>`,
 * `<style data-bz-probe...>...</style>`, `data-bz-id="..."`, `data-bz-expanded="..."`)
 * before sending HTML to `/api/remediate` or downloading patched output.
 */
export function stripProbeArtifactsFromHtml(rawHtml: string): string {
  return rawHtml
    .replace(/\r\n/g, '\n')
    .replace(/<script\b[^>]*\bdata-bz-probe\b[^>]*>[\s\S]*?<\/script>\n?/gi, '')
    .replace(/<style\b[^>]*\bdata-bz-probe\b[^>]*>[\s\S]*?<\/style>\n?/gi, '')
    .replace(/[ \t]+\bdata-bz-id\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>/]+)/gi, '')
    .replace(/[ \t]+\bdata-bz-expanded\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>/]+)/gi, '')
    .trim();
}

export function serializeFailedTrace(
  steps: ReadonlyArray<PersonaTimelineEntry>
): Array<Record<string, unknown>> {
  return steps.slice(0, 10).map((s) => ({
    step_index: s.step_index,
    action: s.action,
    target_node_id: s.target_node_id,
    persona_thought: s.persona_thought,
    spoken_screen_reader: s.spoken_screen_reader,
    dom_effect: s.dom_effect,
    barrier_summary: s.barrier_summary,
    modal_trap_detected: s.modal_trap_detected,
    defect_count: s.defect_count,
  }));
}

export function parseUnifiedDiff(diffText: string): {
  lines: ParsedDiffLine[];
  stats: DiffStats;
} {
  const normalized = diffText.replace(/\r\n/g, '\n').trimEnd();
  if (!normalized) {
    return {
      lines: [],
      stats: { additions: 0, deletions: 0, hunks: 0 },
    };
  }

  const rawLines = normalized.split('\n');
  const lines: ParsedDiffLine[] = [];
  const stats: DiffStats = { additions: 0, deletions: 0, hunks: 0 };

  let oldCursor = 0;
  let newCursor = 0;

  for (const raw of rawLines) {
    if (raw.startsWith('--- ') || raw.startsWith('+++ ')) {
      lines.push({
        kind: 'file-header',
        oldLine: null,
        newLine: null,
        prefix: raw.slice(0, 3),
        content: raw.slice(3),
      });
      continue;
    }

    if (raw.startsWith('@@ ')) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (match) {
        oldCursor = Number(match[1]);
        newCursor = Number(match[2]);
      }
      stats.hunks += 1;
      lines.push({
        kind: 'hunk',
        oldLine: null,
        newLine: null,
        prefix: '@@',
        content: raw,
      });
      continue;
    }

    if (raw.startsWith('+')) {
      stats.additions += 1;
      lines.push({
        kind: 'add',
        oldLine: null,
        newLine: newCursor > 0 ? newCursor : null,
        prefix: '+',
        content: raw.slice(1),
      });
      if (newCursor > 0) newCursor += 1;
      continue;
    }

    if (raw.startsWith('-')) {
      stats.deletions += 1;
      lines.push({
        kind: 'del',
        oldLine: oldCursor > 0 ? oldCursor : null,
        newLine: null,
        prefix: '-',
        content: raw.slice(1),
      });
      if (oldCursor > 0) oldCursor += 1;
      continue;
    }

    const content = raw.startsWith(' ') ? raw.slice(1) : raw;
    lines.push({
      kind: 'context',
      oldLine: oldCursor > 0 ? oldCursor : null,
      newLine: newCursor > 0 ? newCursor : null,
      prefix: ' ',
      content,
    });
    if (oldCursor > 0) oldCursor += 1;
    if (newCursor > 0) newCursor += 1;
  }

  return { lines, stats };
}

function averageScoreRubrics(answers: TriageAnswers | null | undefined): number | null {
  if (!answers) return null;
  const scores = [
    answers.visual_clipping?.score,
    answers.screen_reader_clarity?.score,
    answers.plain_language_clarity?.score,
  ].filter((v): v is number => typeof v === 'number' && !Number.isNaN(v));
  if (scores.length === 0) return null;
  return scores.reduce((acc, s) => acc + s, 0) / scores.length;
}

export function computeVerificationSummary(opts: {
  beforeSnap: ProbeSnapshot | null;
  afterSnap: ProbeSnapshot | null;
  beforeTriage: TriageResponse | null;
  afterTriage: TriageResponse | null;
  beforePersona: PersonaSessionState;
  afterPersona: PersonaSessionState;
}): VerificationSummary {
  const beforeDefects = opts.beforeSnap?.defects.length ?? 0;
  const afterDefects = opts.afterSnap?.defects.length ?? 0;
  const beforeTrap =
    Boolean(opts.beforeSnap?.modal_trap_detected) ||
    opts.beforePersona.steps.some((step) => step.modal_trap_detected);
  const afterTrap = Boolean(opts.afterSnap?.modal_trap_detected);
  const beforeFocusChoice = beforeTrap
    ? 'trapped'
    : (opts.beforeTriage?.answers.focus_escapability.choice ?? null);
  const afterFocusChoice = afterTrap
    ? 'trapped'
    : (opts.afterTriage?.answers.focus_escapability.choice ?? null);
  const beforeAvgRubric = averageScoreRubrics(opts.beforeTriage?.answers);
  const afterAvgRubric = averageScoreRubrics(opts.afterTriage?.answers);
  const beforePersonaStatus = opts.beforePersona.status;
  const afterPersonaStatus = opts.afterPersona.status;

  const trapCleared = !afterTrap && afterFocusChoice !== 'trapped';
  const defectsImproved = afterDefects === 0 || afterDefects < beforeDefects;
  const rubricClean = afterAvgRubric === null || afterAvgRubric < 0.75;
  const personaClean =
    afterPersonaStatus === 'goal_reached' ||
    (afterPersonaStatus !== 'blocked' && afterPersonaStatus !== 'error' && afterDefects === 0);

  const resolved = trapCleared && defectsImproved && rubricClean && personaClean;

  let headline: string;
  if (resolved && afterPersonaStatus === 'goal_reached') {
    headline = `Verified Resolved · ${beforeDefects} → ${afterDefects} defects & persona reached goal cleanly`;
  } else if (resolved) {
    headline = `Verified Improved · ${beforeDefects} → ${afterDefects} defects with escapable focus`;
  } else if (afterPersonaStatus === 'blocked') {
    headline = `Partial Patch · Persona still reported a blocker on After stage (${afterDefects} defects)`;
  } else {
    headline = `Partial Patch · ${beforeDefects} → ${afterDefects} deterministic defects remaining`;
  }

  return {
    beforeDefects,
    afterDefects,
    beforeTrap,
    afterTrap,
    beforeFocusChoice,
    afterFocusChoice,
    beforeAvgRubric,
    afterAvgRubric,
    beforePersonaStatus,
    afterPersonaStatus,
    resolved,
    headline,
  };
}

export function buildDownloadFilename(targetId: string, ext: 'patch' | 'html'): string {
  const safeId =
    targetId
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'target';
  return ext === 'patch'
    ? `barrierzero-${safeId}.patch`
    : `barrierzero-${safeId}-remediated.html`;
}

const defaultBoundFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

export async function requestRemediation(
  req: RemediateRequest,
  fetchImpl: typeof fetch = defaultBoundFetch,
  signal?: AbortSignal
): Promise<RemediateResponse> {
  const cleanHtml = stripProbeArtifactsFromHtml(req.original_html);
  const resp = await fetchImpl('/api/remediate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      ...req,
      original_html: cleanHtml,
    }),
    signal,
  });

  if (!resp.ok) {
    let message = `Remediation request failed (HTTP ${resp.status})`;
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
      // Keep status fallback
    }
    throw new RemediateApiError(message, resp.status, code, retryAfterSeconds);
  }

  const data = (await resp.json()) as RemediateResponse;
  if (!data || typeof data.patched_html !== 'string' || !data.patched_html.trim()) {
    throw new RemediateApiError(
      'Malformed /api/remediate response payload',
      500,
      'invalid_response'
    );
  }

  return data;
}
