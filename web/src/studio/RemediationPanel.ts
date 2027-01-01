import { parseUnifiedDiff } from '../api/remediateClient';
import { shouldRecommendNeonEscalation } from '../api/triageClient';
import type {
  ParsedDiffLine,
  RemediationPhase,
  RemediationState,
  TriageResponse,
} from '../types/contracts';

export interface RemediationPanelRenderOptions {
  state: RemediationState;
  reasoningModel: string;
  escalationModel: string;
  beforeTriage: TriageResponse | null;
  canRemediate: boolean;
  hasPatchedAfter: boolean;
  copiedDiff: boolean;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isRunningPhase(phase: RemediationPhase): boolean {
  return (
    phase === 'synthesizing' ||
    phase === 'mounting' ||
    phase === 'verifying_triage' ||
    phase === 'verifying_persona'
  );
}

function stepState(
  stepIdx: number,
  phase: RemediationPhase,
  autoVerify: boolean,
  hasResult: boolean
): 'done' | 'active' | 'pending' | 'skipped' {
  if (!autoVerify && stepIdx >= 2) {
    return hasResult && phase === 'verified' ? 'skipped' : 'pending';
  }
  const order: Record<RemediationPhase, number> = {
    idle: -1,
    synthesizing: 0,
    mounting: 1,
    verifying_triage: 2,
    verifying_persona: 3,
    verified: 4,
    error: hasResult ? 2 : 0,
    cancelled: -1,
  };
  const current = order[phase];
  if (phase === 'verified') return 'done';
  if (current < 0) return 'pending';
  if (stepIdx < current) return 'done';
  if (stepIdx === current && isRunningPhase(phase)) return 'active';
  return 'pending';
}

function renderDiffLine(line: ParsedDiffLine): string {
  const oldNum = line.oldLine !== null ? String(line.oldLine) : '';
  const newNum = line.newLine !== null ? String(line.newLine) : '';
  if (line.kind === 'file-header') {
    return `
      <div class="diff-row diff-file-header">
        <span class="diff-ln"></span>
        <span class="diff-ln"></span>
        <span class="diff-code">${escapeHtml(line.prefix + line.content)}</span>
      </div>`;
  }
  if (line.kind === 'hunk') {
    return `
      <div class="diff-row diff-hunk">
        <span class="diff-ln">…</span>
        <span class="diff-ln">…</span>
        <span class="diff-code">${escapeHtml(line.content)}</span>
      </div>`;
  }
  const rowClass =
    line.kind === 'add' ? 'diff-add' : line.kind === 'del' ? 'diff-del' : 'diff-context';
  return `
    <div class="diff-row ${rowClass}">
      <span class="diff-ln">${oldNum}</span>
      <span class="diff-ln">${newNum}</span>
      <span class="diff-code"><span class="diff-sign">${escapeHtml(line.prefix)}</span>${escapeHtml(line.content)}</span>
    </div>`;
}

function formatPersonaVerdict(status: string): string {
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

export function renderRemediationPanelMarkup(opts: RemediationPanelRenderOptions): string {
  const { state, reasoningModel, escalationModel, beforeTriage } = opts;
  const running = isRunningPhase(state.phase);
  const autoEscalationRecommended = beforeTriage
    ? shouldRecommendNeonEscalation(beforeTriage.answers)
    : false;
  const willEscalate = state.deepRepair || autoEscalationRecommended;
  const targetModel = state.result?.model_used ?? (willEscalate ? escalationModel : reasoningModel);

  const phaseBadgeHtml = (() => {
    switch (state.phase) {
      case 'synthesizing':
        return `<span class="metric-pill focus persona-pulse">Synthesizing Patch (${escapeHtml(willEscalate ? escalationModel : reasoningModel)})…</span>`;
      case 'mounting':
        return `<span class="metric-pill focus persona-pulse">Hot-Mounting After Iframe &amp; Probing…</span>`;
      case 'verifying_triage':
        return `<span class="metric-pill focus persona-pulse">Re-Running Decision-2 Rubrics…</span>`;
      case 'verifying_persona':
        return `<span class="metric-pill focus persona-pulse">Re-Running Persona Verification…</span>`;
      case 'verified':
        return state.verification?.resolved
          ? `<span class="metric-pill clean">VERIFIED RESOLVED</span>`
          : `<span class="metric-pill warn">PATCH APPLIED · REVIEW DELTA</span>`;
      case 'cancelled':
        return `<span class="metric-pill warn">Cancelled</span>`;
      case 'error':
        return `<span class="metric-pill critical">Remediation Error</span>`;
      default:
        return `<span class="metric-pill">Ready · Auto-Patch &amp; Verify</span>`;
    }
  })();

  const escalationPillHtml = state.result
    ? state.result.escalated
      ? `<span class="metric-pill critical" title="${escapeHtml(state.result.escalation_reason ?? 'Escalated to gemini-4-neon')}">Escalated: ${escapeHtml(state.result.model_used)}</span>`
      : `<span class="metric-pill focus">Model: ${escapeHtml(state.result.model_used)}</span>`
    : willEscalate
      ? `<span class="metric-pill critical" title="Automatic compound-trap escalation or Deep Repair enabled">Will Escalate → ${escapeHtml(escalationModel)}</span>`
      : `<span class="metric-pill focus">Model: ${escapeHtml(targetModel)}</span>`;

  const stepsMeta = [
    { label: '1. Synthesize Patch', detail: willEscalate ? escalationModel : reasoningModel },
    { label: '2. Mount & Probe After', detail: 'DOM physics + A11y' },
    { label: '3. Re-Run Decision-2', detail: '4 calibrated rubrics' },
    { label: '4. Re-Run Persona', detail: 'Before → After proof' },
  ];

  const stepperHtml = `
    <ol class="remediation-stepper" aria-label="Closed-loop remediation progress">
      ${stepsMeta
        .map((s, idx) => {
          const st = stepState(idx, state.phase, state.autoVerify, state.result !== null);
          return `
            <li class="stepper-item is-${st}">
              <span class="stepper-dot" aria-hidden="true"></span>
              <div>
                <div class="stepper-label">${escapeHtml(s.label)}</div>
                <div class="stepper-detail mono">${escapeHtml(s.detail)}</div>
              </div>
            </li>`;
        })
        .join('')}
    </ol>
  `;

  const errorHtml = state.error
    ? `<div class="inline-alert error" role="alert"><span>${escapeHtml(state.error)}</span></div>`
    : '';

  const verificationHtml = state.verification
    ? (() => {
        const v = state.verification;
        const avgBefore = v.beforeAvgRubric !== null ? v.beforeAvgRubric.toFixed(2) : '—';
        const avgAfter = v.afterAvgRubric !== null ? v.afterAvgRubric.toFixed(2) : '—';
        const focusBefore = v.beforeFocusChoice ?? (v.beforeTrap ? 'trapped' : '—');
        const focusAfter = v.afterFocusChoice ?? (v.afterTrap ? 'trapped' : 'escapable');
        return `
          <div class="verification-proof-card ${v.resolved ? 'is-resolved' : 'is-partial'}" role="status">
            <div class="verification-proof-head">
              <span class="metric-pill ${v.resolved ? 'clean' : 'warn'}">${v.resolved ? 'CLOSED-LOOP PROOF: RESOLVED' : 'CLOSED-LOOP PROOF: PARTIAL'}</span>
              <strong class="verification-headline">${escapeHtml(v.headline)}</strong>
            </div>
            <div class="verification-delta-grid">
              <div class="delta-tile">
                <div class="delta-kicker">DOM Physics Defects</div>
                <div class="delta-values mono">
                  <span class="delta-before">${v.beforeDefects}</span>
                  <span class="delta-arrow">→</span>
                  <span class="delta-after ${v.afterDefects === 0 ? 'clean' : 'warn'}">${v.afterDefects}</span>
                </div>
              </div>
              <div class="delta-tile">
                <div class="delta-kicker">Focus Escapability</div>
                <div class="delta-values mono">
                  <span class="delta-before">${escapeHtml(focusBefore)}</span>
                  <span class="delta-arrow">→</span>
                  <span class="delta-after ${focusAfter === 'escapable' && !v.afterTrap ? 'clean' : 'critical'}">${escapeHtml(focusAfter)}</span>
                </div>
              </div>
              <div class="delta-tile">
                <div class="delta-kicker">Avg Rubric Severity</div>
                <div class="delta-values mono">
                  <span class="delta-before">${avgBefore}</span>
                  <span class="delta-arrow">→</span>
                  <span class="delta-after ${v.afterAvgRubric !== null && v.afterAvgRubric < 0.75 ? 'clean' : 'warn'}">${avgAfter}</span>
                </div>
              </div>
              <div class="delta-tile">
                <div class="delta-kicker">Autonomous Persona</div>
                <div class="delta-values mono">
                  <span class="delta-before">${escapeHtml(formatPersonaVerdict(v.beforePersonaStatus))}</span>
                  <span class="delta-arrow">→</span>
                  <span class="delta-after ${v.afterPersonaStatus === 'goal_reached' ? 'clean' : v.afterPersonaStatus === 'blocked' ? 'critical' : 'warn'}">${escapeHtml(formatPersonaVerdict(v.afterPersonaStatus))}</span>
                </div>
              </div>
            </div>
          </div>
        `;
      })()
    : '';

  const resultSectionHtml = state.result
    ? (() => {
        const res = state.result;
        const parsedDiff = parseUnifiedDiff(res.unified_diff);
        const stats = res.diff_stats ?? parsedDiff.stats;
        const fixesHtml =
          res.fixes_applied.length > 0
            ? `<ul class="fixes-list">${res.fixes_applied
                .map((f) => `<li>${escapeHtml(f)}</li>`)
                .join('')}</ul>`
            : '';

        const diffRowsHtml =
          parsedDiff.lines.length > 0
            ? parsedDiff.lines.map(renderDiffLine).join('')
            : `<div class="empty-state">No line differences between original HTML and patched HTML.</div>`;

        return `
          <div class="remediation-summary-box">
            <div class="remediation-summary-head">
              <div>
                <div class="box-kicker">Change Summary</div>
                <p class="remediation-summary-copy">${escapeHtml(res.change_summary)}</p>
              </div>
              <div class="remediation-meta-chips">
                <span class="metric-pill">${res.latency_ms} ms</span>
                ${
                  res.patch_strategy === 'surgical_hunks'
                    ? `<span class="metric-pill focus" title="Minimal verbatim search/replace hunks applied in Rust">Surgical Hunks${typeof res.edits_applied === 'number' ? ` · ${res.edits_applied} edits` : ''}</span>`
                    : ''
                }
                ${
                  res.vision_used
                    ? `<span class="metric-pill clean" title="Gemini inspected both the rendered viewport screenshot and DOM probe">Vision + DOM</span>`
                    : ''
                }
                ${
                  res.usage?.total_tokens
                    ? `<span class="metric-pill">${res.usage.total_tokens} tok</span>`
                    : ''
                }
                <span class="metric-pill clean">+${stats.additions}</span>
                <span class="metric-pill critical">-${stats.deletions}</span>
                <span class="metric-pill">${stats.hunks} ${stats.hunks === 1 ? 'hunk' : 'hunks'}</span>
              </div>
            </div>
            ${
              res.escalation_reason
                ? `<div class="escalation-note mono">${escapeHtml(res.escalation_reason)}</div>`
                : ''
            }
            ${fixesHtml}
          </div>

          <div class="diff-viewer-card">
            <div class="diff-viewer-bar">
              <div class="diff-viewer-title">
                <span class="box-kicker">Unified Git Diff</span>
                <span class="mono diff-filename">a/target.html → b/target.html</span>
              </div>
              <div class="diff-viewer-actions">
                <button type="button" class="btn btn-sm" id="copy-diff-btn">
                  ${opts.copiedDiff ? 'Copied Diff ✓' : 'Copy Diff'}
                </button>
                <button type="button" class="btn btn-sm" id="download-patch-btn">
                  Download .patch
                </button>
                <button type="button" class="btn btn-sm btn-accent" id="download-html-btn">
                  Download .html
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  id="preview-pr-report-btn"
                  title="Preview and copy the PR-ready Markdown accessibility audit report inline"
                >
                  Preview PR Report
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  id="export-pr-report-btn"
                  title="Download a GitHub PR-ready Markdown accessibility audit report with metrics, rubrics, fixes, and diff"
                >
                  Export PR Report (.md)
                </button>
              </div>
            </div>
            <div class="diff-code-scroll" role="region" aria-label="Syntax-highlighted unified git diff" tabindex="0">
              ${diffRowsHtml}
            </div>
          </div>
        `;
      })()
    : `<div class="persona-empty-state">
        <strong>Automated Code Repair</strong> · Click <strong>${state.autoVerify ? 'Synthesize Patch &amp; Re-Verify' : 'Synthesize Patch'}</strong> — or <strong>Simulate &amp; Fix</strong> in the top toolbar — to generate a minimal HTML, CSS, ARIA, and plain-language fix with
        <code>${escapeHtml(reasoningModel)}</code> (escalating to <code>${escapeHtml(escalationModel)}</code> on complex traps), mount it in the <strong>After</strong> stage, and verify the repair automatically.
      </div>`;

  return `
    <section class="remediation-panel" aria-label="Automated Code Fix and Unified Diff">
      <div class="remediation-header">
        <div class="remediation-title-group">
          <div class="triage-eyebrow">Automated Code Fix &amp; Diff</div>
          <div class="remediation-telemetry">
            ${escalationPillHtml}
            ${phaseBadgeHtml}
          </div>
        </div>

        <div class="remediation-controls">
          <label class="toggle-chip" title="Force escalation to ${escapeHtml(escalationModel)} for complex multi-barrier repairs">
            <input type="checkbox" id="deep-repair-toggle" ${state.deepRepair ? 'checked' : ''} ${running ? 'disabled' : ''} />
            <span>Deep Repair (${escapeHtml(escalationModel)})</span>
          </label>

          <label class="toggle-chip" title="Automatically re-run After DOM probe, gemini-decision-2 rubrics, and persona verification after hot-mounting">
            <input type="checkbox" id="auto-verify-toggle" ${state.autoVerify ? 'checked' : ''} ${running ? 'disabled' : ''} />
            <span>Auto Re-Verify</span>
          </label>

          <button
            type="button"
            class="btn btn-remediate"
            id="run-remediate-btn"
            ${!opts.canRemediate || running ? 'disabled' : ''}
          >
            ${running ? 'Remediating…' : state.autoVerify ? 'Synthesize Patch & Re-Verify' : 'Synthesize Patch'}
          </button>

          ${
            opts.hasPatchedAfter && !running
              ? `<button type="button" class="btn" id="reverify-after-btn">Re-Verify After Stage</button>`
              : ''
          }

          ${
            running
              ? `<button type="button" class="btn btn-danger" id="cancel-remediate-btn">Cancel</button>`
              : ''
          }
        </div>
      </div>

      ${stepperHtml}
      ${errorHtml}
      ${verificationHtml}
      ${resultSectionHtml}
    </section>
  `;
}
