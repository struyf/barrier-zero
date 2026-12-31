import type {
  QuickDemoStageState,
  QuickDemoState,
  StudioErrorNotice,
} from '../types/contracts';

export interface QuickDemoPanelRenderOptions {
  demo: QuickDemoState;
  activeTargetTitle: string;
  selectedPersonaLabel: string;
  canRunDemo: boolean;
  geminiKeyConfigured: boolean | null;
  globalNotice: StudioErrorNotice | null;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(ms: number | null): string {
  if (ms === null || ms < 0) return '';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function stageIcon(status: QuickDemoStageState['status']): string {
  switch (status) {
    case 'done':
      return '✓';
    case 'active':
      return '●';
    case 'warning':
      return '!';
    case 'error':
      return '✕';
    case 'skipped':
      return '–';
    default:
      return '○';
  }
}

function renderGlobalNotice(notice: StudioErrorNotice | null): string {
  if (!notice) return '';
  const toneClass =
    notice.kind === 'quota' || notice.kind === 'config' || notice.kind === 'unavailable'
      ? 'warn'
      : 'error';
  return `
    <div class="resilience-banner is-${toneClass}" id="studio-resilience-banner" role="alert">
      <div class="resilience-banner-body">
        <div class="resilience-banner-head">
          <span class="metric-pill ${toneClass === 'warn' ? 'warn' : 'critical'}">${escapeHtml(notice.kind.toUpperCase())}</span>
          <strong>${escapeHtml(notice.title)}</strong>
          ${
            notice.sourceStage
              ? `<span class="mono resilience-stage-chip">Stage: ${escapeHtml(notice.sourceStage)}</span>`
              : ''
          }
        </div>
        <p class="resilience-banner-msg">${escapeHtml(notice.message)}</p>
        <p class="resilience-banner-tip">${escapeHtml(notice.suggestion)}</p>
      </div>
      <div class="resilience-banner-actions">
        ${
          notice.retryable
            ? `<button type="button" class="btn btn-sm btn-accent" id="retry-demo-notice-btn">Retry Demo</button>`
            : ''
        }
        <button type="button" class="btn btn-sm" id="dismiss-resilience-btn" aria-label="Dismiss error banner">Dismiss</button>
      </div>
    </div>
  `;
}

export function renderQuickDemoPanelMarkup(opts: QuickDemoPanelRenderOptions): string {
  const { demo, activeTargetTitle, selectedPersonaLabel, canRunDemo, geminiKeyConfigured } = opts;
  const running = demo.phase === 'running';

  const statusPillHtml = (() => {
    switch (demo.phase) {
      case 'running':
        return `<span class="metric-pill focus persona-pulse">Executing Closed-Loop Pipeline…</span>`;
      case 'completed':
        return `<span class="metric-pill clean">CLOSED-LOOP PASS · ${escapeHtml(formatDuration(demo.totalElapsedMs))}</span>`;
      case 'error':
        return `<span class="metric-pill critical">Halted · Graceful Recovery</span>`;
      case 'cancelled':
        return `<span class="metric-pill warn">Stopped</span>`;
      default:
        return `<span class="metric-pill focus">1-Click Judge Experience · &lt;20s Proof</span>`;
    }
  })();

  const keyConfigWarningHtml =
    geminiKeyConfigured === false
      ? `<div class="resilience-banner is-warn" role="status">
          <div class="resilience-banner-body">
            <div class="resilience-banner-head">
              <span class="metric-pill warn">LOCAL PROBE MODE</span>
              <strong>GEMINI_API_KEY is not configured on the backend</strong>
            </div>
            <p class="resilience-banner-tip">
              Deterministic DOM Physics probing, focus simulation, and viewport toggles work offline. Set <code>GEMINI_API_KEY</code> on the server to activate Gemini Decision-2, Persona Agents, TTS Proof, and Surgical Remediation.
            </p>
          </div>
        </div>`
      : '';

  const activeErrorNotice = demo.errorNotice ?? opts.globalNotice;

  const stagesHtml = demo.stages
    .map(
      (s) => `
        <li class="demo-stage-chip is-${s.status}" data-demo-stage="${s.id}">
          <div class="demo-stage-top">
            <span class="demo-stage-icon mono" aria-hidden="true">${stageIcon(s.status)}</span>
            <span class="demo-stage-name">${escapeHtml(s.shortLabel)}</span>
            <span class="demo-stage-time mono">${escapeHtml(
              s.elapsedMs !== null ? formatDuration(s.elapsedMs) : s.modelTag
            )}</span>
          </div>
          <div class="demo-stage-detail">${escapeHtml(s.detail ?? s.label)}</div>
        </li>`
    )
    .join('');

  const completionProofHtml =
    demo.phase === 'completed'
      ? `
        <div class="demo-complete-strip" role="status">
          <div class="demo-complete-copy">
            <span class="metric-pill clean">VERIFIED BEFORE → AFTER</span>
            <strong>${escapeHtml(demo.proofHeadline ?? 'Closed-loop remediation completed.')}</strong>
            ${
              demo.summaryMetrics.modelUsed
                ? `<span class="mono demo-complete-model">Patched by ${escapeHtml(demo.summaryMetrics.modelUsed)}${demo.summaryMetrics.escalated ? ' (escalated)' : ''}</span>`
                : ''
            }
          </div>
          <div class="demo-complete-actions">
            <button type="button" class="btn btn-sm btn-accent" id="demo-jump-diff-btn">Inspect Unified Diff</button>
            <button type="button" class="btn btn-sm" id="demo-hear-ab-btn">▶ Hear Before → After</button>
          </div>
        </div>`
      : '';

  return `
    <section class="quick-demo-hero" aria-label="1-Click Closed-Loop Judge Demo">
      <div class="quick-demo-top">
        <div class="quick-demo-pitch">
          <div class="quick-demo-kicker-row">
            ${statusPillHtml}
            <span class="metric-pill">Target: ${escapeHtml(activeTargetTitle)}</span>
            <span class="metric-pill">Persona: ${escapeHtml(selectedPersonaLabel)}</span>
          </div>
          <h2 class="quick-demo-title">
            Prove &amp; Repair Real Human Barriers in One Autonomous Closed Loop
          </h2>
          <p class="quick-demo-desc">
            Runs <strong>DOM Physics Probe</strong> → <strong>Decision-2 Triage</strong> (0 output tokens) →
            <strong>Persona Failure</strong> → <strong>Audible TTS Proof</strong> →
            <strong>Surgical Patch</strong> → <strong>Re-Verified Pass</strong> live across side-by-side viewports.
          </p>
        </div>

        <div class="quick-demo-cta-cluster">
          <button
            type="button"
            id="run-full-demo-btn"
            class="btn-hero-demo"
            ${!canRunDemo || running ? 'disabled' : ''}
          >
            <span class="hero-cta-icon" aria-hidden="true">${running ? '◌' : '▶'}</span>
            <span>${
              running
                ? 'Running Closed-Loop Demo…'
                : demo.phase === 'completed'
                  ? 'Run Full Closed-Loop Demo Again'
                  : 'Run Full Closed-Loop Demo'
            }</span>
          </button>

          ${
            running
              ? `<button type="button" id="stop-full-demo-btn" class="btn btn-danger">Stop Demo</button>`
              : ''
          }
        </div>
      </div>

      <ol class="demo-pipeline-track" aria-label="Closed-loop demo stages">
        ${stagesHtml}
      </ol>

      ${keyConfigWarningHtml}
      ${renderGlobalNotice(activeErrorNotice)}
      ${completionProofHtml}
    </section>
  `;
}
