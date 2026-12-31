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
  hasMountedAfterPatch?: boolean;
  statusBanner?: {
    kind: 'info' | 'success' | 'error';
    message: string;
  } | null;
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
  if (ms < 1000) return `${ms}ms`;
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
    <div class="stage-status-alert is-${toneClass}" id="studio-resilience-banner" role="alert">
      <div class="stage-status-alert-copy">
        <span class="metric-pill ${toneClass === 'warn' ? 'warn' : 'critical'}">${escapeHtml(notice.kind.toUpperCase())}</span>
        <strong>${escapeHtml(notice.title)}</strong>
        <span class="stage-status-sep" aria-hidden="true">·</span>
        <span class="stage-status-detail">${escapeHtml(notice.message)} ${escapeHtml(notice.suggestion)}</span>
      </div>
      <div class="stage-status-actions">
        ${
          notice.retryable
            ? `<button type="button" class="btn btn-sm btn-accent" id="retry-demo-notice-btn">Retry</button>`
            : ''
        }
        <button type="button" class="btn btn-sm" id="dismiss-resilience-btn" aria-label="Dismiss alert">Dismiss</button>
      </div>
    </div>
  `;
}

/**
 * Renders the compact 1-line status/progress bar integrated directly above the
 * Before/After split stage. Collapses cleanly to an empty string when idle with
 * no active notices so the target websites sit immediately below the slim toolbar.
 */
export function renderQuickDemoPanelMarkup(opts: QuickDemoPanelRenderOptions): string {
  const { demo, geminiKeyConfigured, statusBanner } = opts;
  const activeErrorNotice = demo.errorNotice ?? opts.globalNotice;
  const showProgressBar = demo.phase !== 'idle';
  const showKeyNotice = geminiKeyConfigured === false;
  const showBanner = Boolean(statusBanner && statusBanner.message.trim());

  if (!showProgressBar && !activeErrorNotice && !showKeyNotice && !showBanner) {
    return '';
  }

  const activeStage = demo.stages.find((s) => s.id === demo.activeStageId) ?? null;
  const completedCount = demo.stages.filter(
    (s) => s.status === 'done' || s.status === 'warning'
  ).length;

  const progressBarHtml = showProgressBar
    ? (() => {
        const stagesHtml = demo.stages
          .map(
            (s) => `
              <li
                class="stage-step-pill is-${s.status}"
                data-demo-stage="${s.id}"
                title="${escapeHtml(s.label)}${s.detail ? ` — ${escapeHtml(s.detail)}` : ''}"
              >
                <span class="stage-step-icon mono" aria-hidden="true">${stageIcon(s.status)}</span>
                <span class="stage-step-name">${escapeHtml(s.shortLabel)}</span>
                ${
                  s.elapsedMs !== null
                    ? `<span class="stage-step-time mono">${escapeHtml(formatDuration(s.elapsedMs))}</span>`
                    : ''
                }
              </li>`
          )
          .join('');

        const verifyStage = demo.stages.find((s) => s.id === 'verify') ?? null;
        const isResolved =
          demo.summaryMetrics.resolved !== null
            ? demo.summaryMetrics.resolved
            : verifyStage?.status === 'done';
        const barPhaseClass =
          demo.phase === 'completed'
            ? isResolved
              ? 'completed'
              : 'partial'
            : demo.phase;

        let leadBadge = '';
        let summaryText = '';
        if (demo.phase === 'running') {
          leadBadge = `<span class="metric-pill focus persona-pulse">Running ${Math.min(completedCount + 1, demo.stages.length)}/${demo.stages.length}</span>`;
          summaryText = activeStage?.detail ?? activeStage?.label ?? 'Simulating…';
        } else if (demo.phase === 'completed') {
          if (isResolved) {
            leadBadge = `<span class="metric-pill clean">Fixed &amp; Verified · ${escapeHtml(formatDuration(demo.totalElapsedMs))}</span>`;
            summaryText = demo.proofHeadline ?? 'All barriers resolved and verified.';
          } else {
            leadBadge = `<span class="metric-pill warn">Partial Fix · ${escapeHtml(formatDuration(demo.totalElapsedMs))}</span>`;
            summaryText = demo.proofHeadline ?? 'Patch applied — review remaining items below.';
          }
        } else if (demo.phase === 'error') {
          leadBadge = `<span class="metric-pill critical">Halted</span>`;
          summaryText = demo.errorNotice?.title ?? 'Simulation halted.';
        } else if (demo.phase === 'cancelled') {
          leadBadge = `<span class="metric-pill warn">Stopped</span>`;
          summaryText = 'Simulation cancelled.';
        }

        const afterAudioEnabled = opts.hasMountedAfterPatch !== false;
        const rightActionsHtml =
          demo.phase === 'completed'
            ? `
              <div class="stage-status-actions">
                <button type="button" class="btn btn-sm" id="demo-hear-before-btn" title="Listen to the screen-reader experience on the broken Before page">▶ Hear Blind User (Before)</button>
                <button type="button" class="btn btn-sm" id="demo-hear-after-btn" ${afterAudioEnabled ? '' : 'disabled'} title="${afterAudioEnabled ? 'Listen to the screen-reader experience on the repaired After page' : 'Waiting for repaired page'}">▶ Hear Blind User (After)</button>
                <button type="button" class="btn btn-sm btn-accent" id="demo-jump-diff-btn">Code Diff</button>
              </div>`
            : demo.phase === 'running'
              ? `
                <div class="stage-status-actions">
                  <button type="button" class="btn btn-sm btn-danger" id="stop-full-demo-inline-btn">Stop</button>
                </div>`
              : '';

        return `
          <div class="stage-status-bar is-${barPhaseClass}" role="status" aria-live="polite">
            <div class="stage-status-lead">
              ${leadBadge}
              <span class="stage-status-summary" title="${escapeHtml(summaryText)}">${escapeHtml(summaryText)}</span>
            </div>
            <ol class="stage-step-track" aria-label="Simulation progress">
              ${stagesHtml}
            </ol>
            ${rightActionsHtml}
          </div>
        `;
      })()
    : '';

  const keyNoticeHtml = showKeyNotice
    ? `
      <div class="stage-status-alert is-warn" role="status">
        <div class="stage-status-alert-copy">
          <span class="metric-pill warn">LOCAL PROBE MODE</span>
          <span class="stage-status-detail">
            Set <code>GEMINI_API_KEY</code> on the server to enable AI persona simulation, audio, and code fixes.
          </span>
        </div>
      </div>`
    : '';

  const bannerHtml =
    showBanner && statusBanner
      ? `
        <div
          id="target-status-banner"
          class="stage-status-alert is-${escapeHtml(statusBanner.kind)}"
          data-banner-kind="${escapeHtml(statusBanner.kind)}"
          role="status"
        >
          <div class="stage-status-alert-copy">
            <span data-banner-msg>${escapeHtml(statusBanner.message)}</span>
          </div>
          <div class="stage-status-actions">
            <button type="button" class="btn btn-sm" id="dismiss-banner-btn" aria-label="Dismiss notification">Dismiss</button>
          </div>
        </div>`
      : '';

  return `
    <div class="stage-status-stack">
      ${progressBarHtml}
      ${keyNoticeHtml}
      ${renderGlobalNotice(activeErrorNotice)}
      ${bannerHtml}
    </div>
  `;
}
