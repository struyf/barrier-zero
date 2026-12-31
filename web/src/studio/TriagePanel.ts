import {
  clampProbability,
  classifyConfidence,
  classifyScoreSeverity,
  formatProbabilityPercent,
  shouldRecommendNeonEscalation,
} from '../api/triageClient';
import type {
  DecisionAnswer,
  StageSlot,
  TriageResponse,
  TriageSlotState,
} from '../types/contracts';

export interface TriagePanelRenderOptions {
  activeSlot: StageSlot;
  before: TriageSlotState;
  after: TriageSlotState;
  canRunBefore: boolean;
  canRunAfter: boolean;
  modelName: string;
}

interface ScoreRubricMeta {
  key: 'visual_clipping' | 'screen_reader_clarity' | 'plain_language_clarity';
  title: string;
  subtitle: string;
  levelLabels: [string, string, string];
}

const SCORE_RUBRICS: ReadonlyArray<ScoreRubricMeta> = [
  {
    key: 'visual_clipping',
    title: 'Visual Clipping & Contrast',
    subtitle: 'Overflow, occlusion, contrast & 44px targets',
    levelLabels: ['0 · None', '1 · Minor', '2 · Severe'],
  },
  {
    key: 'screen_reader_clarity',
    title: 'Screen-Reader Clarity',
    subtitle: 'Accessible names, ARIA roles & states',
    levelLabels: ['0 · Clear', '1 · Ambiguous', '2 · Broken'],
  },
  {
    key: 'plain_language_clarity',
    title: 'Plain-Language Clarity',
    subtitle: 'Cognitive load & bureaucratic jargon',
    levelLabels: ['0 · Plain', '1 · Complex', '2 · Jargon'],
  },
];

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderChoiceCard(
  answer: DecisionAnswer | null,
  beforeAnswer: DecisionAnswer | null,
  afterAnswer: DecisionAnswer | null,
  loading: boolean
): string {
  const choice = answer?.choice ?? null;
  const isTrapped = choice === 'trapped';
  const isEscapable = choice === 'escapable';
  const conf = answer ? classifyConfidence(answer.confidence) : null;

  const pTrapped = clampProbability(answer?.probabilities?.trapped);
  const pEscapable = clampProbability(answer?.probabilities?.escapable);

  const verdictHtml = loading
    ? `<span class="triage-verdict loading">Scoring…</span>`
    : choice
      ? `<span class="triage-verdict ${isTrapped ? 'critical' : 'clean'}">${isTrapped ? 'TRAPPED' : isEscapable ? 'ESCAPABLE' : escapeHtml(choice.toUpperCase())}</span>`
      : `<span class="triage-verdict idle">Ready</span>`;

  const confHtml = conf
    ? `<span class="conf-badge ${conf.tone}" title="Model calibrated confidence">${conf.percentText} · ${conf.label}</span>`
    : `<span class="conf-badge idle">Choice · 2 options</span>`;

  let deltaHtml = '';
  if (beforeAnswer?.choice && afterAnswer?.choice) {
    const improved = beforeAnswer.choice === 'trapped' && afterAnswer.choice === 'escapable';
    const regressed = beforeAnswer.choice === 'escapable' && afterAnswer.choice === 'trapped';
    const deltaTone = improved ? 'clean' : regressed ? 'critical' : 'neutral';
    deltaHtml = `<span class="triage-delta ${deltaTone}" title="Before → After choice transition">${escapeHtml(beforeAnswer.choice)} → ${escapeHtml(afterAnswer.choice)}</span>`;
  }

  return `
    <article class="rubric-card ${loading ? 'is-loading' : ''} ${isTrapped ? 'tone-critical' : isEscapable ? 'tone-clean' : ''}" data-rubric="focus_escapability">
      <div class="rubric-card-head">
        <div>
          <h3 class="rubric-title">Focus Escapability</h3>
          <div class="rubric-sub">Keyboard trap &amp; overlay dismissal</div>
        </div>
        ${confHtml}
      </div>

      <div class="rubric-headline">
        ${verdictHtml}
        ${deltaHtml}
      </div>

      <div class="prob-stack">
        <div class="prob-row">
          <div class="prob-label-row">
            <span class="prob-key">escapable</span>
            <span class="prob-val mono">${answer ? formatProbabilityPercent(pEscapable) : '—'}</span>
          </div>
          <div class="prob-track" role="progressbar" aria-label="Probability focus is escapable" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pEscapable * 100)}">
            <div class="prob-fill clean" style="width:${answer ? (pEscapable * 100).toFixed(1) : '0'}%"></div>
          </div>
        </div>

        <div class="prob-row">
          <div class="prob-label-row">
            <span class="prob-key">trapped</span>
            <span class="prob-val mono">${answer ? formatProbabilityPercent(pTrapped) : '—'}</span>
          </div>
          <div class="prob-track" role="progressbar" aria-label="Probability focus is trapped" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pTrapped * 100)}">
            <div class="prob-fill critical" style="width:${answer ? (pTrapped * 100).toFixed(1) : '0'}%"></div>
          </div>
        </div>
      </div>
    </article>
  `;
}

function renderScoreCard(
  meta: ScoreRubricMeta,
  answer: DecisionAnswer | null,
  beforeAnswer: DecisionAnswer | null,
  afterAnswer: DecisionAnswer | null,
  loading: boolean
): string {
  const score = typeof answer?.score === 'number' && !Number.isNaN(answer.score) ? answer.score : null;
  const sev = score !== null ? classifyScoreSeverity(score) : null;
  const conf = answer ? classifyConfidence(answer.confidence) : null;
  const scorePercent = score !== null ? Math.max(0, Math.min(100, (score / 2) * 100)) : 0;

  const confHtml = conf
    ? `<span class="conf-badge ${conf.tone}" title="Model calibrated confidence">${conf.percentText} · ${conf.label}</span>`
    : `<span class="conf-badge idle">Score · 0–2</span>`;

  let deltaHtml = '';
  if (
    typeof beforeAnswer?.score === 'number' &&
    typeof afterAnswer?.score === 'number'
  ) {
    const diff = afterAnswer.score - beforeAnswer.score;
    const sign = diff > 0 ? '+' : '';
    const tone = diff <= -0.25 ? 'clean' : diff >= 0.25 ? 'critical' : 'neutral';
    deltaHtml = `<span class="triage-delta ${tone}" title="After minus Before expected rubric score (lower is better)">Δ ${sign}${diff.toFixed(2)}</span>`;
  }

  const levelBarsHtml = (['0', '1', '2'] as const)
    .map((lvlKey, idx) => {
      const prob = clampProbability(answer?.probabilities?.[lvlKey]);
      const legendTip = answer?.legend?.[lvlKey] ?? meta.levelLabels[idx];
      const fillTone = idx === 0 ? 'clean' : idx === 1 ? 'warn' : 'critical';
      return `
        <div class="prob-row" title="${escapeHtml(legendTip)}">
          <div class="prob-label-row">
            <span class="prob-key">${escapeHtml(meta.levelLabels[idx])}</span>
            <span class="prob-val mono">${answer ? formatProbabilityPercent(prob) : '—'}</span>
          </div>
          <div class="prob-track" role="progressbar" aria-label="${escapeHtml(meta.title)} ${escapeHtml(meta.levelLabels[idx])}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(prob * 100)}">
            <div class="prob-fill ${fillTone}" style="width:${answer ? (prob * 100).toFixed(1) : '0'}%"></div>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <article class="rubric-card ${loading ? 'is-loading' : ''} ${sev ? `tone-${sev.tone}` : ''}" data-rubric="${meta.key}">
      <div class="rubric-card-head">
        <div>
          <h3 class="rubric-title">${escapeHtml(meta.title)}</h3>
          <div class="rubric-sub">${escapeHtml(meta.subtitle)}</div>
        </div>
        ${confHtml}
      </div>

      <div class="rubric-headline">
        <div class="score-readout">
          <span class="score-num mono">${loading ? '…' : score !== null ? score.toFixed(2) : '—'}</span>
          <span class="score-denom mono">/ 2.00</span>
          ${sev ? `<span class="triage-verdict ${sev.tone}">${sev.label}</span>` : ''}
        </div>
        ${deltaHtml}
      </div>

      <div class="expected-score-meter" aria-hidden="true">
        <div class="expected-score-fill ${sev?.tone ?? 'idle'}" style="width:${scorePercent.toFixed(1)}%"></div>
      </div>

      <div class="prob-stack">
        ${levelBarsHtml}
      </div>
    </article>
  `;
}

export function renderTriagePanelMarkup(opts: TriagePanelRenderOptions): string {
  const current = opts.activeSlot === 'before' ? opts.before : opts.after;
  const result: TriageResponse | null = current.result;
  const anyLoading = opts.before.loading || opts.after.loading;

  const modelLabel = result?.model ?? opts.modelName;
  const escalateNeon = result ? shouldRecommendNeonEscalation(result.answers) : false;

  const telemetryHtml = result
    ? `
      <span class="metric-pill focus" title="Gemini Decisions API model">${escapeHtml(modelLabel)}</span>
      <span class="metric-pill" title="End-to-end single-pass triage latency">${result.latency_ms} ms</span>
      <span class="metric-pill" title="Prompt input tokens evaluated in prefill pass">${result.input_tokens} in tokens</span>
      <span class="metric-pill clean" title="Zero autoregressive output tokens generated">${result.output_tokens} output tokens</span>
      ${
        current.stale
          ? `<span class="metric-pill warn" title="DOM or viewport changed since this triage run">Stale · Re-run</span>`
          : ''
      }
      ${
        escalateNeon
          ? `<span class="metric-pill critical" title="Focus trap + multiple severe rubrics (>= 1.5) detected">Escalate: gemini-4-neon</span>`
          : ''
      }
    `
    : `
      <span class="metric-pill focus">${escapeHtml(modelLabel)}</span>
      <span class="metric-pill clean">Instant single-pass scoring</span>
      <span class="metric-pill">4 accessibility rubrics</span>
    `;

  const errorBannerHtml = current.error
    ? `<div class="inline-alert error" role="alert"><span>${escapeHtml(current.error)}</span></div>`
    : '';

  const beforeAnswers = opts.before.result?.answers ?? null;
  const afterAnswers = opts.after.result?.answers ?? null;

  const cardsHtml = [
    renderChoiceCard(
      result?.answers.focus_escapability ?? null,
      beforeAnswers?.focus_escapability ?? null,
      afterAnswers?.focus_escapability ?? null,
      current.loading
    ),
    ...SCORE_RUBRICS.map((meta) =>
      renderScoreCard(
        meta,
        result?.answers[meta.key] ?? null,
        beforeAnswers?.[meta.key] ?? null,
        afterAnswers?.[meta.key] ?? null,
        current.loading
      )
    ),
  ].join('');

  return `
    <section class="triage-panel" aria-label="Calibrated Accessibility Rubric Scores">
      <div class="triage-header">
        <div class="triage-title-group">
          <div class="triage-eyebrow">Calibrated Accessibility Rubric Scores</div>
          <div class="triage-telemetry" id="triage-telemetry">
            ${telemetryHtml}
          </div>
        </div>

        <div class="triage-controls">
          <div class="segmented-control" role="group" aria-label="Triage stage view">
            <button type="button" class="seg-btn" data-triage-slot="before" aria-pressed="${opts.activeSlot === 'before'}">
              Before${opts.before.result ? ' ✓' : ''}
            </button>
            <button type="button" class="seg-btn" data-triage-slot="after" aria-pressed="${opts.activeSlot === 'after'}">
              After${opts.after.result ? ' ✓' : ''}
            </button>
          </div>

          <button
            type="button"
            class="btn btn-accent"
            id="run-triage-active-btn"
            ${(opts.activeSlot === 'before' ? !opts.canRunBefore : !opts.canRunAfter) || current.loading ? 'disabled' : ''}
          >
            ${current.loading ? 'Scoring Rubrics…' : `Run Triage (${opts.activeSlot === 'before' ? 'Before' : 'After'})`}
          </button>

          <button
            type="button"
            class="btn"
            id="run-triage-both-btn"
            ${!opts.canRunBefore || !opts.canRunAfter || anyLoading ? 'disabled' : ''}
          >
            ${opts.before.loading && opts.after.loading ? 'Comparing…' : 'Compare Both'}
          </button>
        </div>
      </div>

      ${errorBannerHtml}

      <div class="rubric-grid">
        ${cardsHtml}
      </div>
    </section>
  `;
}
