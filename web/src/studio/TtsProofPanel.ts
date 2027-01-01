import { MAX_TTS_TRANSCRIPT_CHARS, TTS_VOICE_OPTIONS } from '../api/ttsClient';
import type { StageSlot, TtsSlotState } from '../types/contracts';

export interface TtsProofPanelRenderOptions {
  ttsModel: string;
  selectedVoice: string;
  comparing: boolean;
  before: TtsSlotState;
  after: TtsSlotState;
  hasMountedAfterPatch?: boolean;
  stepAudioStatus: {
    activeKey: string | null;
    loading: boolean;
    playing: boolean;
    cacheStatus: string | null;
    error: string | null;
  };
}

export interface LiveCaptionBannerOptions {
  active: boolean;
  loading: boolean;
  slot: StageSlot;
  speakerLabel: string;
  voice: string;
  durationSec?: number | null;
  transcript: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatAudioKb(bytes: number | null): string {
  if (bytes === null || bytes <= 0) return '—';
  return `${(bytes / 1024).toFixed(1)} KB WAV`;
}

function formatAudioDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec <= 0) return '';
  return `${sec.toFixed(1)}s`;
}

function cacheBadgeHtml(state: TtsSlotState): string {
  if (!state.cacheStatus) return '';
  if (state.cacheStatus === 'HIT') {
    return `<span class="metric-pill clean" title="Served from server audio cache">Cached Audio</span>`;
  }
  if (state.cacheStatus === 'MISS') {
    return `<span class="metric-pill focus" title="Synthesized live via Gemini TTS">Live Audio</span>`;
  }
  return `<span class="metric-pill">Audio Ready</span>`;
}

function statusBadgeHtml(slot: StageSlot, state: TtsSlotState, awaitingPatch: boolean): string {
  if (awaitingPatch) {
    return `<span class="metric-pill warn">Waiting for patch</span>`;
  }
  switch (state.status) {
    case 'loading':
      return `<span class="metric-pill focus persona-pulse"><span class="bz-spinner bz-spinner-xs" aria-hidden="true"></span> Generating voice...</span>`;
    case 'playing':
      return `<span class="metric-pill ${slot === 'before' ? 'critical' : 'clean'} tts-playing-pill">Speaking Audio</span>`;
    case 'ready':
      return `<span class="metric-pill">Audio Ready</span>`;
    case 'paused':
      return `<span class="metric-pill warn">Paused</span>`;
    case 'error':
      return `<span class="metric-pill critical">Audio Error</span>`;
    default:
      return `<span class="metric-pill">On-demand</span>`;
  }
}

function renderSlotCard(slot: StageSlot, state: TtsSlotState, hasMountedAfterPatch: boolean): string {
  const isBefore = slot === 'before';
  const awaitingPatch = !isBefore && !hasMountedAfterPatch;
  const heading = isBefore ? 'Before · Broken Page' : 'After · Repaired Page';
  const primaryLabel =
    state.status === 'loading'
      ? 'Generating voice...'
      : state.status === 'playing'
        ? isBefore
          ? 'Stop Blind User Audio (Before)'
          : 'Stop Blind User Audio (After)'
        : isBefore
          ? 'Hear Blind User (Before)'
          : 'Hear Blind User (After)';

  const primaryClass =
    state.status === 'loading'
      ? 'btn btn-tts-loading'
      : state.status === 'playing'
        ? 'btn btn-danger'
        : isBefore
          ? 'btn btn-tts-before'
          : 'btn btn-tts-after';

  const sourceChipClass =
    awaitingPatch
      ? 'warn'
      : state.source === 'persona_timeline'
        ? 'focus'
        : state.source === 'remediation_preview'
          ? 'warn'
          : '';

  const displayTranscript = awaitingPatch
    ? 'Click Simulate & Fix to generate the repaired page and unlock After-stage screen-reader audio.'
    : state.transcript || 'Waiting for page scan…';
  const charCount = awaitingPatch ? 0 : state.transcript.length;
  const disabled = awaitingPatch || !state.transcript.trim() || state.status === 'loading';
  const disabledTitle = awaitingPatch
    ? 'Run Simulate & Fix to mount a repaired page in the After stage first'
    : '';

  return `
    <article class="tts-card ${slot}-tts-card ${state.status === 'playing' ? 'is-playing' : ''} ${state.status === 'loading' ? 'is-loading' : ''}" data-tts-card="${slot}">
      <div class="tts-card-head">
        <div class="tts-card-title-row">
          <span class="slot-badge ${slot}">${escapeHtml(heading)}</span>
          ${statusBadgeHtml(slot, state, awaitingPatch)}
        </div>
        <div class="tts-card-telemetry">
          ${cacheBadgeHtml(state)}
          ${state.latencyMs !== null ? `<span class="metric-pill">${state.latencyMs} ms</span>` : ''}
          ${state.durationSec ? `<span class="metric-pill mono" title="Exact WAV audio duration">${escapeHtml(formatAudioDuration(state.durationSec))}</span>` : ''}
          ${state.byteLength !== null ? `<span class="metric-pill">${escapeHtml(formatAudioKb(state.byteLength))}</span>` : ''}
        </div>
      </div>

      <div class="tts-transcript-box">
        <div class="tts-transcript-meta">
          <span class="metric-pill ${sourceChipClass}">${escapeHtml(awaitingPatch ? 'Waiting for patch' : state.sourceLabel)}</span>
          <span class="mono tts-char-budget">${charCount}/${MAX_TTS_TRANSCRIPT_CHARS} chars</span>
        </div>
        <p class="tts-transcript-text mono" id="tts-transcript-${slot}">${
          awaitingPatch
            ? escapeHtml(displayTranscript)
            : `“${escapeHtml(displayTranscript)}”`
        }</p>
      </div>

      <div class="tts-card-actions">
        <button
          type="button"
          class="${primaryClass}"
          id="tts-play-${slot}-btn"
          data-tts-play="${slot}"
          aria-busy="${state.status === 'loading' ? 'true' : 'false'}"
          ${disabled ? 'disabled' : ''}
          ${disabledTitle ? `title="${escapeHtml(disabledTitle)}"` : ''}
        >
          ${
            state.status === 'loading'
              ? '<span class="bz-spinner" aria-hidden="true"></span><span>Generating voice...</span>'
              : `${state.status === 'playing' ? '■ ' : '▶ '}${escapeHtml(primaryLabel)}`
          }
        </button>

        ${
          state.audioUrl && !awaitingPatch
            ? `<a
                class="btn btn-sm"
                href="${escapeHtml(state.audioUrl)}"
                download="barrierzero-${slot}-screen-reader.wav"
                title="Download synthesized audio file"
              >Download .wav</a>`
            : ''
        }

        ${
          state.status === 'playing'
            ? `<div class="tts-wave" aria-hidden="true"><span></span><span></span><span></span><span></span></div>`
            : ''
        }
      </div>

      ${
        state.error
          ? `<div class="inline-alert error" role="alert"><span>${escapeHtml(state.error)}</span></div>`
          : ''
      }
    </article>
  `;
}

export function renderLiveCaptionBannerMarkup(opts: LiveCaptionBannerOptions): string {
  if (!opts.active || (!opts.loading && !opts.transcript.trim())) {
    return '';
  }

  const toneClass = opts.slot === 'before' ? 'is-before' : 'is-after';
  const stateClass = opts.loading ? 'is-loading' : 'is-playing';
  const statusPill = opts.loading
    ? `<span class="metric-pill focus persona-pulse"><span class="bz-spinner bz-spinner-xs" aria-hidden="true"></span> Generating voice...</span>`
    : `<span class="metric-pill ${opts.slot === 'before' ? 'critical' : 'clean'} tts-playing-pill">Speaking Live</span>`;
  const stopBtnHtml = opts.loading
    ? `<button type="button" class="btn btn-sm" id="live-caption-stop-btn">Cancel</button>`
    : `<button type="button" class="btn btn-sm btn-danger" id="live-caption-stop-btn">■ Stop</button>`;
  const bodyHtml = opts.loading
    ? `<p class="live-caption-text live-caption-loading" id="live-caption-transcript"><span class="bz-spinner" aria-hidden="true"></span><span>Generating screen-reader audio (~3s)...</span></p>`
    : `<p class="live-caption-text" id="live-caption-transcript">“${escapeHtml(opts.transcript)}”</p>`;

  return `
    <div class="live-caption-banner ${toneClass} ${stateClass}" id="live-caption-banner" role="region" aria-label="Live screen-reader captions" aria-busy="${opts.loading ? 'true' : 'false'}">
      <div class="live-caption-head">
        <div class="live-caption-speaker">
          ${statusPill}
          <strong class="live-caption-who">${escapeHtml(opts.speakerLabel)}</strong>
          <span class="metric-pill mono">Voice: ${escapeHtml(opts.voice)}</span>
          ${!opts.loading && opts.durationSec ? `<span class="metric-pill mono" id="live-caption-duration" title="Exact WAV duration">${escapeHtml(formatAudioDuration(opts.durationSec))}</span>` : ''}
          ${
            !opts.loading
              ? `<div class="tts-wave" aria-hidden="true"><span></span><span></span><span></span><span></span></div>`
              : ''
          }
        </div>
        ${stopBtnHtml}
      </div>
      ${bodyHtml}
    </div>
  `;
}

export function renderTtsProofPanelMarkup(opts: TtsProofPanelRenderOptions): string {
  const voiceOptionsHtml = TTS_VOICE_OPTIONS.map(
    (v) =>
      `<option value="${escapeHtml(v.id)}" ${v.id === opts.selectedVoice ? 'selected' : ''}>${escapeHtml(v.label)}</option>`
  ).join('');

  const hasMountedAfterPatch = opts.hasMountedAfterPatch !== false;
  const anyLoading = opts.before.status === 'loading' || opts.after.status === 'loading';
  const anyPlaying =
    opts.before.status === 'playing' ||
    opts.after.status === 'playing' ||
    opts.stepAudioStatus.playing;
  const canCompare =
    Boolean(opts.before.transcript.trim()) &&
    hasMountedAfterPatch &&
    Boolean(opts.after.transcript.trim()) &&
    !anyLoading;

  return `
    <section class="tts-panel" aria-label="Blind User Screen-Reader Audio">
      <div class="tts-header">
        <div class="tts-title-group">
          <div class="triage-eyebrow">Blind User Screen-Reader Audio</div>
          <div class="tts-telemetry" id="tts-telemetry">
            <span class="metric-pill focus">${escapeHtml(opts.ttsModel)}</span>
            <span class="metric-pill">Assistive Screen-Reader Voice</span>
            <span class="metric-pill">On-Demand Audio</span>
          </div>
        </div>

        <div class="tts-controls">
          <label for="tts-voice-select" class="sr-only">Screen-reader voice</label>
          <select id="tts-voice-select" class="node-select tts-voice-select" aria-label="Screen-reader voice">
            ${voiceOptionsHtml}
          </select>

          <button
            type="button"
            class="btn btn-accent"
            id="tts-compare-ab-btn"
            ${!canCompare ? 'disabled' : ''}
            title="${hasMountedAfterPatch ? 'Play Before then After screen-reader audio back to back' : 'Run Simulate & Fix to unlock Before → After audio comparison'}"
          >
            ${opts.comparing ? '■ Stop Comparison' : '▶ Compare Before → After'}
          </button>

          ${
            anyPlaying
              ? `<button type="button" class="btn btn-sm btn-danger" id="tts-stop-all-btn">Stop Audio</button>`
              : ''
          }
        </div>
      </div>

      ${
        opts.stepAudioStatus.error
          ? `<div class="inline-alert error" role="alert"><span>${escapeHtml(opts.stepAudioStatus.error)}</span></div>`
          : ''
      }

      <div class="tts-split-grid">
        ${renderSlotCard('before', opts.before, hasMountedAfterPatch)}
        ${renderSlotCard('after', opts.after, hasMountedAfterPatch)}
      </div>
    </section>
  `;
}
