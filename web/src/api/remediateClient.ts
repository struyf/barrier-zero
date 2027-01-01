import type {
  ApiErrorResponse,
  DecisionAnswer,
  DiffStats,
  ParsedDiffLine,
  PersonaId,
  PersonaRunStatus,
  PersonaSessionState,
  PersonaTimelineEntry,
  ProbeSnapshot,
  RemediateRequest,
  RemediateResponse,
  RemediationState,
  TargetSourceKind,
  TriageAnswers,
  TriageResponse,
  VerificationSummary,
  ViewportMode,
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

export function buildDownloadFilename(
  targetId: string,
  ext: 'patch' | 'html' | 'md'
): string {
  const safeId =
    targetId
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'target';
  if (ext === 'patch') {
    return `barrierzero-${safeId}.patch`;
  }
  if (ext === 'md') {
    return `barrierzero-${safeId}-accessibility-report.md`;
  }
  return `barrierzero-${safeId}-remediated.html`;
}

export interface PrAuditReportInput {
  targetTitle: string;
  targetId?: string;
  targetSource?: TargetSourceKind;
  targetUrl?: string | null;
  userGoal?: string | null;
  viewportMode: ViewportMode;
  personaId: PersonaId;
  personaLabel?: string;
  decisionModel?: string;
  reasoningModel?: string;
  remediation: RemediateResponse;
  verification?: VerificationSummary | null;
  beforeSnap?: ProbeSnapshot | null;
  afterSnap?: ProbeSnapshot | null;
  beforeTriage?: TriageResponse | null;
  afterTriage?: TriageResponse | null;
  beforePersona?: PersonaSessionState | null;
  afterPersona?: PersonaSessionState | null;
  generatedAtIso?: string;
}

const VIEWPORT_MODE_LABELS: Record<ViewportMode, string> = {
  desktop: 'Desktop (`desktop`)',
  mobile_360: 'Compact 360px (`mobile_360`)',
  zoom_200: '200% Zoom (`zoom_200`)',
  i18n_expand_35: '+35% i18n Expansion (`i18n_expand_35`)',
};

const DEFAULT_PERSONA_LABELS: Record<PersonaId, string> = {
  maya: 'Maya — Screen-Reader & Keyboard Navigator',
  arthur: 'Arthur — 200% Zoom / Low-Vision & 360dp User',
  amina: 'Amina — +35% Localization & Plain-Language User',
};

function sanitizeMdCell(raw: string): string {
  return raw.replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|').trim();
}

function formatPersonaVerdictText(status: PersonaRunStatus | null | undefined): string {
  switch (status) {
    case 'goal_reached':
      return 'GOAL REACHED';
    case 'blocked':
      return 'BLOCKED';
    case 'running':
      return 'RUNNING';
    case 'max_steps':
      return 'STEP CAP';
    case 'stopped':
      return 'STOPPED';
    case 'error':
      return 'ERROR';
    default:
      return 'NOT RUN';
  }
}

function formatConfidencePercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return '—';
  }
  const clamped = Math.max(0, Math.min(1, value));
  return `${Math.round(clamped * 100)}%`;
}

function formatConfidencePair(
  beforeAnswer: DecisionAnswer | null | undefined,
  afterAnswer: DecisionAnswer | null | undefined
): string {
  const b = formatConfidencePercent(beforeAnswer?.confidence);
  const a = formatConfidencePercent(afterAnswer?.confidence);
  if (b === '—' && a === '—') return '—';
  return `${b} → ${a}`;
}

function formatScoreValue(score: number | null | undefined): string {
  if (typeof score !== 'number' || Number.isNaN(score)) {
    return '—';
  }
  return `${score.toFixed(2)} / 2.00`;
}

function formatScoreDelta(
  beforeScore: number | null | undefined,
  afterScore: number | null | undefined
): string {
  if (
    typeof beforeScore !== 'number' ||
    Number.isNaN(beforeScore) ||
    typeof afterScore !== 'number' ||
    Number.isNaN(afterScore)
  ) {
    return '—';
  }
  const delta = afterScore - beforeScore;
  const sign = delta > 0 ? '+' : '';
  return `${sign}${delta.toFixed(2)}`;
}

function summarizePersonaBeforeEvidence(session: PersonaSessionState | null | undefined): string {
  if (!session || (session.status === 'idle' && session.steps.length === 0)) {
    return 'Not executed before remediation.';
  }
  const verdict = formatPersonaVerdictText(session.status);
  const stepText = `${session.steps.length}/${session.max_steps} ${session.steps.length === 1 ? 'step' : 'steps'}`;
  const lastStep = session.steps[session.steps.length - 1];
  const detail =
    session.final_barrier_summary?.trim() ||
    lastStep?.barrier_summary?.trim() ||
    lastStep?.persona_thought?.trim() ||
    lastStep?.dom_effect?.trim() ||
    'No barrier summary recorded.';
  return `**${verdict}** (${stepText}) — ${sanitizeMdCell(detail)}`;
}

function summarizePersonaAfterEvidence(session: PersonaSessionState | null | undefined): string {
  if (!session || (session.status === 'idle' && session.steps.length === 0)) {
    return 'Not executed after remediation.';
  }
  const verdict = formatPersonaVerdictText(session.status);
  const stepText = `${session.steps.length}/${session.max_steps} ${session.steps.length === 1 ? 'step' : 'steps'}`;
  const lastStep = session.steps[session.steps.length - 1];
  const detail =
    session.status === 'blocked'
      ? session.final_barrier_summary?.trim() ||
        lastStep?.barrier_summary?.trim() ||
        lastStep?.persona_thought?.trim() ||
        'Blocker remained on After stage.'
      : lastStep?.persona_thought?.trim() ||
        lastStep?.dom_effect?.trim() ||
        lastStep?.spoken_screen_reader?.trim() ||
        'Completed flow cleanly on the remediated page.';
  return `**${verdict}** (${stepText}) — ${sanitizeMdCell(detail)}`;
}

/**
 * Pure builder producing a GitHub Pull Request-ready Markdown accessibility audit report
 * containing target metadata, closed-loop verification deltas, calibrated Gemini Decision-2
 * rubric table, surgical fixes checklist, autonomous persona evidence, and fenced unified git diff.
 */
export function buildPrAuditReportMarkdown(input: PrAuditReportInput): string {
  const {
    targetTitle,
    targetId,
    targetSource,
    targetUrl,
    userGoal,
    viewportMode,
    personaId,
    personaLabel,
    remediation,
    beforeSnap = null,
    afterSnap = null,
    beforeTriage = null,
    afterTriage = null,
    beforePersona = null,
    afterPersona = null,
  } = input;

  const verification: VerificationSummary | null =
    input.verification ??
    (beforeSnap || afterSnap || beforeTriage || afterTriage || beforePersona || afterPersona
      ? computeVerificationSummary({
          beforeSnap,
          afterSnap,
          beforeTriage,
          afterTriage,
          beforePersona: beforePersona ?? {
            status: 'idle',
            persona_id: personaId,
            max_steps: 6,
            current_step: 0,
            last_interaction_id: null,
            last_action_effect: null,
            total_latency_ms: 0,
            total_tokens: 0,
            cached_tokens: 0,
            final_barrier_summary: null,
            error: null,
            steps: [],
          },
          afterPersona: afterPersona ?? {
            status: 'idle',
            persona_id: personaId,
            max_steps: 6,
            current_step: 0,
            last_interaction_id: null,
            last_action_effect: null,
            total_latency_ms: 0,
            total_tokens: 0,
            cached_tokens: 0,
            final_barrier_summary: null,
            error: null,
            steps: [],
          },
        })
      : null);

  const decisionModel =
    beforeTriage?.model || afterTriage?.model || input.decisionModel || 'gemini-decision-2';
  const reasoningModel =
    beforePersona?.steps[0]?.model ||
    afterPersona?.steps[0]?.model ||
    input.reasoningModel ||
    'gemini-helium';
  const remediationModel = remediation.model_used || reasoningModel;
  const escalated = remediation.escalated || remediationModel.includes('neon');
  const escalationDetail = escalated
    ? remediation.escalation_reason?.trim()
      ? ` (escalated: ${remediation.escalation_reason.trim()})`
      : ' (escalated to deep reasoning)'
    : '';

  const sourceLine = targetUrl?.trim()
    ? `External URL — ${targetUrl.trim()}`
    : targetSource === 'custom'
      ? 'Custom HTML/CSS Editor'
      : targetId?.trim()
        ? `Showcase Target (\`${targetId.trim()}\`)`
        : 'Showcase Target';

  const resolvedPersonaLabel = personaLabel?.trim() || DEFAULT_PERSONA_LABELS[personaId];
  const viewportLabel = VIEWPORT_MODE_LABELS[viewportMode] ?? `\`${viewportMode}\``;

  const beforeDefects = verification?.beforeDefects ?? beforeSnap?.defects.length ?? 0;
  const afterDefects = verification?.afterDefects ?? afterSnap?.defects.length ?? 0;
  const defectDelta = afterDefects - beforeDefects;
  const defectDeltaText = defectDelta === 0 ? '0' : `${defectDelta > 0 ? '+' : ''}${defectDelta}`;

  const beforeFocusChoice =
    verification?.beforeFocusChoice ??
    (verification?.beforeTrap ? 'trapped' : beforeTriage?.answers.focus_escapability.choice ?? null);
  const afterFocusChoice =
    verification?.afterFocusChoice ??
    (verification?.afterTrap ? 'trapped' : afterTriage?.answers.focus_escapability.choice ?? null);
  const focusBeforeDisplay = beforeFocusChoice ? `\`${beforeFocusChoice}\`` : '—';
  const focusAfterDisplay = afterFocusChoice ? `\`${afterFocusChoice}\`` : '—';
  const focusDeltaText =
    beforeFocusChoice && afterFocusChoice
      ? beforeFocusChoice === 'trapped' && afterFocusChoice === 'escapable'
        ? 'Resolved (`trapped` → `escapable`)'
        : beforeFocusChoice === afterFocusChoice
          ? 'Unchanged'
          : `${beforeFocusChoice} → ${afterFocusChoice}`
      : '—';

  const beforePersonaVerdict = formatPersonaVerdictText(
    verification?.beforePersonaStatus ?? beforePersona?.status
  );
  const afterPersonaVerdict = formatPersonaVerdictText(
    verification?.afterPersonaStatus ?? afterPersona?.status
  );

  const verdictLine = verification
    ? verification.resolved
      ? `✅ **RESOLVED** — ${verification.headline}`
      : `⚠️ **PARTIAL** — ${verification.headline}`
    : 'ℹ️ **PATCH GENERATED** — Re-verify on the After stage to record closed-loop deltas.';

  const beforeAnswers = beforeTriage?.answers;
  const afterAnswers = afterTriage?.answers;

  const rubricRows = [
    `| **Focus Escapability** (\`focus_escapability\`) | ${focusBeforeDisplay} | ${focusAfterDisplay} | ${focusDeltaText} | ${formatConfidencePair(beforeAnswers?.focus_escapability, afterAnswers?.focus_escapability)} |`,
    `| **Visual Clipping** (\`visual_clipping\`) | ${formatScoreValue(beforeAnswers?.visual_clipping?.score)} | ${formatScoreValue(afterAnswers?.visual_clipping?.score)} | ${formatScoreDelta(beforeAnswers?.visual_clipping?.score, afterAnswers?.visual_clipping?.score)} | ${formatConfidencePair(beforeAnswers?.visual_clipping, afterAnswers?.visual_clipping)} |`,
    `| **Screen-Reader Clarity** (\`screen_reader_clarity\`) | ${formatScoreValue(beforeAnswers?.screen_reader_clarity?.score)} | ${formatScoreValue(afterAnswers?.screen_reader_clarity?.score)} | ${formatScoreDelta(beforeAnswers?.screen_reader_clarity?.score, afterAnswers?.screen_reader_clarity?.score)} | ${formatConfidencePair(beforeAnswers?.screen_reader_clarity, afterAnswers?.screen_reader_clarity)} |`,
    `| **Plain-Language Clarity** (\`plain_language_clarity\`) | ${formatScoreValue(beforeAnswers?.plain_language_clarity?.score)} | ${formatScoreValue(afterAnswers?.plain_language_clarity?.score)} | ${formatScoreDelta(beforeAnswers?.plain_language_clarity?.score, afterAnswers?.plain_language_clarity?.score)} | ${formatConfidencePair(beforeAnswers?.plain_language_clarity, afterAnswers?.plain_language_clarity)} |`,
  ];

  const fixesChecklist =
    remediation.fixes_applied.length > 0
      ? remediation.fixes_applied
          .map((fix) => `- [x] ${fix.replace(/\r?\n+/g, ' ').trim()}`)
          .join('\n')
      : '- [x] Applied minimal HTML/CSS/ARIA remediation patch.';

  const normalizedDiff = remediation.unified_diff.replace(/\r\n/g, '\n').trimEnd();
  const parsedDiff = parseUnifiedDiff(normalizedDiff);
  const stats = remediation.diff_stats ?? parsedDiff.stats;
  const diffFence = normalizedDiff.includes('```') ? '````' : '```';
  const diffBody = normalizedDiff || '# No line differences between original and patched HTML.';

  const metadataLines = [
    `- **Target:** ${targetTitle.trim() || 'Untitled Target'}`,
    `- **Source:** ${sourceLine}`,
    ...(userGoal?.trim() ? [`- **User Goal:** ${userGoal.trim()}`] : []),
    `- **Viewport Mode:** ${viewportLabel}`,
    `- **Persona:** ${resolvedPersonaLabel}`,
    `- **Gemini Models:** Triage \`${decisionModel}\` · Persona \`${reasoningModel}\` · Remediation \`${remediationModel}\`${escalationDetail}`,
    ...(input.generatedAtIso ? [`- **Generated:** ${input.generatedAtIso}`] : []),
  ];

  return [
    `# BarrierZero Accessibility Audit & Remediation Report`,
    '',
    '## Target Metadata',
    '',
    ...metadataLines,
    '',
    '## Closed-Loop Verification Summary',
    '',
    `**Verdict:** ${verdictLine}`,
    '',
    '| Metric | Before | After | Delta |',
    '| --- | --- | --- | --- |',
    `| **DOM Physics Defects** | ${beforeDefects} | ${afterDefects} | ${defectDeltaText} |`,
    `| **Focus Escapability** | ${focusBeforeDisplay} | ${focusAfterDisplay} | ${focusDeltaText} |`,
    `| **Autonomous Persona** | ${beforePersonaVerdict} | ${afterPersonaVerdict} | ${beforePersonaVerdict} → ${afterPersonaVerdict} |`,
    '',
    `## Calibrated Gemini Decision-2 Rubric Table`,
    '',
    '| Rubric | Before | After | Delta | Confidence (Before → After) |',
    '| --- | --- | --- | --- | --- |',
    ...rubricRows,
    '',
    '## Surgical Fixes Applied',
    '',
    remediation.change_summary.trim() || 'Applied targeted accessibility remediation.',
    '',
    fixesChecklist,
    '',
    '## Autonomous Persona Evidence',
    '',
    `- **Before (Original Page):** ${summarizePersonaBeforeEvidence(beforePersona)}`,
    `- **After (Remediated Page):** ${summarizePersonaAfterEvidence(afterPersona)}`,
    '',
    '## Unified Git Diff',
    '',
    `Patch footprint: \`+${stats.additions}\` / \`-${stats.deletions}\` across ${stats.hunks} ${stats.hunks === 1 ? 'hunk' : 'hunks'} (${remediation.latency_ms} ms).`,
    '',
    `${diffFence}diff`,
    diffBody,
    diffFence,
    '',
  ].join('\n');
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
