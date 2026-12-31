import { PERSONA_ORDER, PERSONA_PROFILES } from '../api/personaClient';
import type {
  AgentActionType,
  PersonaId,
  PersonaSessionState,
  PersonaTimelineEntry,
  StageSlot,
  ViewportMode,
} from '../types/contracts';

export interface PersonaPanelRenderOptions {
  activeSlot: StageSlot;
  selectedPersona: PersonaId;
  viewportMode: ViewportMode;
  reasoningModel: string;
  before: PersonaSessionState;
  after: PersonaSessionState;
  canRunBefore: boolean;
  canRunAfter: boolean;
  activeTtsStepKey?: string | null;
  ttsStepLoading?: boolean;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shortId(id: string | null): string {
  if (!id) return '—';
  return id.length > 16 ? `${id.slice(0, 14)}…` : id;
}

function actionTone(action: AgentActionType): 'clean' | 'critical' | 'focus' | 'warn' {
  if (action === 'GOAL_REACHED') return 'clean';
  if (action === 'BLOCKED') return 'critical';
  if (action === 'ESCAPE') return 'warn';
  return 'focus';
}

function statusPillHtml(session: PersonaSessionState): string {
  switch (session.status) {
    case 'running':
      return `<span class="metric-pill focus persona-pulse">Running · Step ${Math.min(session.current_step + 1, session.max_steps)}/${session.max_steps}</span>`;
    case 'goal_reached':
      return `<span class="metric-pill clean">GOAL REACHED (${session.current_step}/${session.max_steps})</span>`;
    case 'blocked':
      return `<span class="metric-pill critical">BLOCKED AT STEP ${session.current_step}/${session.max_steps}</span>`;
    case 'max_steps':
      return `<span class="metric-pill warn">STEP CAP (${session.current_step}/${session.max_steps})</span>`;
    case 'stopped':
      return `<span class="metric-pill warn">STOPPED (${session.current_step}/${session.max_steps})</span>`;
    case 'error':
      return `<span class="metric-pill critical">ERROR</span>`;
    default:
      return `<span class="metric-pill">Ready · up to ${session.max_steps} turns</span>`;
  }
}

function renderTimelineEntry(
  entry: PersonaTimelineEntry,
  activeTtsStepKey?: string | null,
  ttsStepLoading?: boolean
): string {
  const tone = actionTone(entry.action);
  const actionLabel =
    entry.action === 'CLICK_ID' && entry.target_node_id
      ? `CLICK_ID ${entry.target_node_id}`
      : entry.action;

  const pingNodeId = entry.active_node_id ?? entry.target_node_id;
  const focusTransition =
    entry.previous_node_id || entry.active_node_id
      ? `${entry.previous_node_id ?? 'none'} → ${entry.active_node_id ?? 'none'}`
      : null;
  const stepKey = `${entry.slot}:${entry.step_index}:${entry.interaction_id}`;
  const isThisStepActive = activeTtsStepKey === stepKey;
  const hearLabel = isThisStepActive
    ? ttsStepLoading
      ? 'Synthesizing…'
      : '■ Stop'
    : '▶ Hear Step';

  return `
    <article class="timeline-step tone-${tone}" data-step-index="${entry.step_index}">
      <div class="timeline-step-head">
        <div class="timeline-step-left">
          <span class="step-badge mono">STEP ${entry.step_index}/${entry.max_steps}</span>
          <span class="action-pill ${tone} mono">${escapeHtml(actionLabel)}</span>
          <span class="mono step-time">${escapeHtml(entry.timestamp)}</span>
          <span class="mono step-latency">${entry.latency_ms} ms</span>
          ${
            entry.modal_trap_detected
              ? `<span class="metric-pill critical">FOCUS TRAP</span>`
              : ''
          }
        </div>
        <div class="timeline-step-right">
          <span class="mono chain-chip" title="Interaction ID: ${escapeHtml(entry.interaction_id)}${entry.previous_interaction_id ? ` ← prev: ${escapeHtml(entry.previous_interaction_id)}` : ' (root turn)'}">
            ${entry.previous_interaction_id ? '↳ ' : ''}${escapeHtml(shortId(entry.interaction_id))}
          </span>
          ${
            pingNodeId
              ? `<button type="button" class="key-btn" data-persona-ping-slot="${entry.slot}" data-persona-ping-node="${escapeHtml(pingNodeId)}">Highlight ${escapeHtml(pingNodeId)}</button>`
              : ''
          }
        </div>
      </div>

      <div class="timeline-step-grid">
        <div class="thought-box">
          <div class="box-kicker">Persona Thought (${escapeHtml(PERSONA_PROFILES[entry.persona_id].name)})</div>
          <p class="box-copy">${escapeHtml(entry.persona_thought)}</p>
        </div>

        <div class="sr-readout-box" data-sr-transcript="${escapeHtml(entry.spoken_screen_reader)}">
          <div class="sr-box-head">
            <div class="box-kicker">Screen-Reader Output</div>
            <button
              type="button"
              class="key-btn tts-step-btn ${isThisStepActive ? 'is-active' : ''}"
              data-tts-step-key="${escapeHtml(stepKey)}"
              data-tts-step-slot="${entry.slot}"
              data-tts-step-text="${escapeHtml(entry.spoken_screen_reader)}"
              ${isThisStepActive && ttsStepLoading ? 'disabled' : ''}
            >${escapeHtml(hearLabel)}</button>
          </div>
          <p class="box-copy mono">“${escapeHtml(entry.spoken_screen_reader)}”</p>
        </div>
      </div>

      ${
        entry.dom_effect
          ? `<div class="dom-effect-row">
              <span class="dom-effect-tag mono">LIVE DOM</span>
              <span class="dom-effect-text">${escapeHtml(entry.dom_effect)}</span>
              ${
                focusTransition
                  ? `<span class="mono dom-focus-shift">${escapeHtml(focusTransition)}</span>`
                  : ''
              }
              <span class="mono dom-defect-count">${entry.defect_count} ${entry.defect_count === 1 ? 'defect' : 'defects'}</span>
            </div>`
          : ''
      }

      ${
        entry.barrier_summary
          ? `<div class="barrier-callout" role="note">
              <strong>Barrier Exposed:</strong> ${escapeHtml(entry.barrier_summary)}
            </div>`
          : ''
      }
    </article>
  `;
}

export function renderPersonaPanelMarkup(opts: PersonaPanelRenderOptions): string {
  const session = opts.activeSlot === 'before' ? opts.before : opts.after;
  const profile = PERSONA_PROFILES[opts.selectedPersona];
  const anyRunning = opts.before.status === 'running' || opts.after.status === 'running';
  const canRunSlot = opts.activeSlot === 'before' ? opts.canRunBefore : opts.canRunAfter;
  const viewportMismatch = opts.viewportMode !== profile.recommendedViewport;

  const personaButtonsHtml = PERSONA_ORDER.map((id) => {
    const p = PERSONA_PROFILES[id];
    const selected = id === opts.selectedPersona;
    return `
      <button
        type="button"
        class="persona-selector-card"
        data-persona-id="${p.id}"
        aria-pressed="${selected}"
        ${anyRunning ? 'disabled' : ''}
      >
        <div class="persona-card-top">
          <span class="persona-card-name">${escapeHtml(p.name)}</span>
          <span class="persona-card-badge mono">${escapeHtml(p.badge)}</span>
        </div>
        <div class="persona-card-role">${escapeHtml(p.roleTitle)}</div>
      </button>
    `;
  }).join('');

  const canSingleStep =
    canRunSlot &&
    !anyRunning &&
    session.status !== 'goal_reached' &&
    session.status !== 'blocked' &&
    session.current_step < session.max_steps;

  const slotLabel = opts.activeSlot === 'before' ? 'Before' : 'After';
  const timelineHtml =
    session.steps.length > 0
      ? `<div class="persona-timeline-list" id="persona-timeline-list">
          ${session.steps
            .map((entry) =>
              renderTimelineEntry(entry, opts.activeTtsStepKey, opts.ttsStepLoading)
            )
            .join('')}
        </div>`
      : `<div class="persona-empty-state">
          <strong>${escapeHtml(profile.name)}</strong> · ${escapeHtml(profile.summary)}
          <div class="persona-empty-hint">
            ${
              opts.activeSlot === 'after' && !canRunSlot
                ? 'Click <strong>Simulate &amp; Fix</strong> in the top toolbar to generate the repaired page, then inspect the verified journey here.'
                : `Click <strong>Run ${escapeHtml(profile.name)} (${slotLabel})</strong> — or <strong>Simulate &amp; Fix</strong> in the top toolbar — to watch ${escapeHtml(profile.name)} test the live <strong>${slotLabel}</strong> page step by step.`
            }
          </div>
        </div>`;

  const verdictHtml =
    session.status === 'blocked'
      ? `<div class="inline-alert error" role="status">
          <span><strong>Persona Blocked:</strong> ${escapeHtml(session.final_barrier_summary ?? 'Human accessibility barrier prevented completing the user goal.')}</span>
        </div>`
      : session.status === 'goal_reached'
        ? `<div class="inline-alert success" role="status">
            <span><strong>Goal Reached:</strong> ${escapeHtml(profile.name)} completed the user journey cleanly in ${session.current_step} ${session.current_step === 1 ? 'turn' : 'turns'}.</span>
          </div>`
        : '';

  const errorHtml = session.error
    ? `<div class="inline-alert error" role="alert"><span>${escapeHtml(session.error)}</span></div>`
    : '';

  return `
    <section class="persona-panel" aria-label="AI Persona Simulation">
      <div class="persona-header">
        <div class="persona-title-group">
          <div class="triage-eyebrow">AI Persona Simulation</div>
          <div class="persona-telemetry" id="persona-telemetry">
            <span class="metric-pill focus">${escapeHtml(opts.reasoningModel)}</span>
            ${statusPillHtml(session)}
            <span class="metric-pill" title="Multi-turn persona session history">
              Session: ${session.last_interaction_id ? `${session.steps.length} turns` : 'ready'}
            </span>
            ${
              session.total_tokens > 0
                ? `<span class="metric-pill">${session.total_tokens} tok${session.cached_tokens > 0 ? ` (${session.cached_tokens} cached)` : ''}</span>`
                : ''
            }
            ${
              session.total_latency_ms > 0
                ? `<span class="metric-pill">${session.total_latency_ms} ms total</span>`
                : ''
            }
          </div>
        </div>

        <div class="persona-controls">
          <div class="segmented-control" role="group" aria-label="Persona target stage">
            <button type="button" class="seg-btn" data-persona-slot="before" aria-pressed="${opts.activeSlot === 'before'}" ${anyRunning ? 'disabled' : ''}>
              Before${opts.before.steps.length > 0 ? ` (${opts.before.steps.length})` : ''}
            </button>
            <button type="button" class="seg-btn" data-persona-slot="after" aria-pressed="${opts.activeSlot === 'after'}" ${anyRunning ? 'disabled' : ''}>
              After${opts.after.steps.length > 0 ? ` (${opts.after.steps.length})` : ''}
            </button>
          </div>

          ${
            viewportMismatch
              ? `<button type="button" class="btn btn-sm" id="persona-apply-vp-btn" title="Switch viewport to ${escapeHtml(profile.recommendedViewportLabel)} for ${escapeHtml(profile.name)}" ${anyRunning ? 'disabled' : ''}>Use ${escapeHtml(profile.recommendedViewportLabel)}</button>`
              : ''
          }

          <button
            type="button"
            class="btn btn-accent"
            id="run-persona-loop-btn"
            ${!canRunSlot || anyRunning ? 'disabled' : ''}
          >
            ${anyRunning ? 'Running Persona…' : `Run ${escapeHtml(profile.name)} (${opts.activeSlot === 'before' ? 'Before' : 'After'})`}
          </button>

          <button
            type="button"
            class="btn"
            id="step-persona-once-btn"
            ${!canSingleStep ? 'disabled' : ''}
          >
            Step +1
          </button>

          ${
            anyRunning
              ? `<button type="button" class="btn btn-danger" id="stop-persona-btn">Stop</button>`
              : `<button type="button" class="btn" id="reset-persona-btn" ${session.steps.length === 0 && !session.error ? 'disabled' : ''}>Reset</button>`
          }
        </div>
      </div>

      <div class="persona-selector-grid" role="group" aria-label="Select autonomous persona">
        ${personaButtonsHtml}
      </div>

      ${errorHtml}
      ${verdictHtml}
      ${timelineHtml}
    </section>
  `;
}
