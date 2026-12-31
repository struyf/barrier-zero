import { MAX_TTS_TRANSCRIPT_CHARS, TTS_VOICE_OPTIONS } from '../api/ttsClient';
import type { StageSlot, TtsSlotState } from '../types/contracts';

export interface TtsProofPanelRenderOptions {
  ttsModel: string;
  selectedVoice: string;
  comparing: boolean;
  before: TtsSlotState;
  after: TtsSlotState;
  stepAudioStatus: {
    activeKey: string | null;
    loading: boolean;
    playing: boolean;
    cacheStatus: string | null;
    error: string | null;
  };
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

function cacheBadgeHtml(state: TtsSlotState): string {
  if (!state.cacheStatus) return '';
  if (state.cacheStatus === 'HIT') {
    return `<span class="metric-pill clean" title="Served from Rust in-memory SHA-256 WAV cache">X-TTS-Cache: HIT</span>`;
  }
  if (state.cacheStatus === 'MISS') {
    return `<span class="metric-pill focus" title="Synthesized live via gemini-3.8-flash-tts and cached by SHA-256">X-TTS-Cache: MISS</span>`;
  }
  return `<span class="metric-pill">audio/wav</span>`;
}

function statusBadgeHtml(slot: StageSlot, state: TtsSlotState): string {
  switch (state.status) {
    case 'loading':
      return `<span class="metric-pill focus persona-pulse">Synthesizing WAV…</span>`;
    case 'playing':
      return `<span class="metric-pill ${slot === 'before' ? 'critical' : 'clean'} tts-playing-pill">Speaking Audio</span>`;
    case 'ready':
      return `<span class="metric-pill">WAV Ready</span>`;
    case 'paused':
      return `<span class="metric-pill warn">Paused</span>`;
    case 'error':
      return `<span class="metric-pill critical">TTS Error</span>`;
    default:
      return `<span class="metric-pill">Ready to synthesize</span>`;
  }
}

function renderSlotCard(slot: StageSlot, state: TtsSlotState): string {
  const isBefore = slot === 'before';
  const heading = isBefore ? 'Before · Broken Screen Reader' : 'After · Remediated Screen Reader';
  const primaryLabel =
    state.status === 'loading'
      ? 'Synthesizing audio/wav…'
      : state.status === 'playing'
        ? isBefore
          ? 'Stop Broken Audio'
          : 'Stop Remediated Audio'
        : isBefore
          ? 'Hear Broken Screen Reader (Before)'
          : 'Hear Remediated Screen Reader (After)';

  const primaryClass =
    state.status === 'playing'
      ? 'btn btn-danger'
      : isBefore
        ? 'btn btn-tts-before'
        : 'btn btn-tts-after';

  const sourceChipClass =
    state.source === 'persona_timeline'
      ? 'focus'
      : state.source === 'remediation_preview'
        ? 'warn'
        : '';

  const charCount = state.transcript.length;
  const disabled = !state.transcript.trim() || state.status === 'loading';

  return `
    <article class="tts-card ${slot}-tts-card ${state.status === 'playing' ? 'is-playing' : ''}" data-tts-card="${slot}">
      <div class="tts-card-head">
        <div class="tts-card-title-row">
          <span class="slot-badge ${slot}">${escapeHtml(heading)}</span>
          ${statusBadgeHtml(slot, state)}
        </div>
        <div class="tts-card-telemetry">
          ${cacheBadgeHtml(state)}
          ${state.latencyMs !== null ? `<span class="metric-pill">${state.latencyMs} ms</span>` : ''}
          ${state.byteLength !== null ? `<span class="metric-pill">${escapeHtml(formatAudioKb(state.byteLength))}</span>` : ''}
        </div>
      </div>

      <div class="tts-transcript-box">
        <div class="tts-transcript-meta">
          <span class="metric-pill ${sourceChipClass}">${escapeHtml(state.sourceLabel)}</span>
          <span class="mono tts-char-budget">${charCount}/${MAX_TTS_TRANSCRIPT_CHARS} chars</span>
        </div>
        <p class="tts-transcript-text mono" id="tts-transcript-${slot}">“${escapeHtml(
          state.transcript || 'Waiting for stage probe…'
        )}”</p>
      </div>

      <div class="tts-card-actions">
        <button
          type="button"
          class="${primaryClass}"
          id="tts-play-${slot}-btn"
          data-tts-play="${slot}"
          ${disabled ? 'disabled' : ''}
        >
          ${state.status === 'playing' ? '■ ' : '▶ '}${escapeHtml(primaryLabel)}
        </button>

        ${
          state.audioUrl
            ? `<a
                class="btn btn-sm"
                href="${escapeHtml(state.audioUrl)}"
                download="barrierzero-${slot}-screen-reader.wav"
                title="Download synthesized RIFF/WAVE file"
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

export function renderTtsProofPanelMarkup(opts: TtsProofPanelRenderOptions): string {
  const voiceOptionsHtml = TTS_VOICE_OPTIONS.map(
    (v) =>
      `<option value="${escapeHtml(v.id)}" ${v.id === opts.selectedVoice ? 'selected' : ''}>${escapeHtml(v.label)}</option>`
  ).join('');

  const anyLoading = opts.before.status === 'loading' || opts.after.status === 'loading';
  const anyPlaying =
    opts.before.status === 'playing' ||
    opts.after.status === 'playing' ||
    opts.stepAudioStatus.playing;
  const canCompare =
    Boolean(opts.before.transcript.trim()) &&
    Boolean(opts.after.transcript.trim()) &&
    !anyLoading;

  return `
    <section class="tts-panel" aria-label="Audible Screen-Reader Proof">
      <div class="tts-header">
        <div class="tts-title-group">
          <div class="triage-eyebrow">Audible Screen-Reader Proof</div>
          <div class="tts-telemetry" id="tts-telemetry">
            <span class="metric-pill focus">${escapeHtml(opts.ttsModel)}</span>
            <span class="metric-pill">speech_metadata · assistive style</span>
            <span class="metric-pill">SHA-256 WAV Cache</span>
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
          >
            ${opts.comparing ? '■ Stop A → B Comparison' : '▶ Compare Before → After'}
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
        ${renderSlotCard('before', opts.before)}
        ${renderSlotCard('after', opts.after)}
      </div>
    </section>
  `;
}
