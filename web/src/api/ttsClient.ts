import type {
  ApiErrorResponse,
  PersonaSessionState,
  ProbeNode,
  ProbeSnapshot,
  StageSlot,
  TtsBuiltTranscript,
  TtsCacheStatus,
  TtsRequest,
  TtsSlotState,
  TtsSynthesisResult,
} from '../types/contracts';

export const DEFAULT_TTS_VOICE = 'Kore';
export const MAX_TTS_TRANSCRIPT_CHARS = 600;

export interface TtsVoiceOption {
  id: string;
  label: string;
  description: string;
}

export const TTS_VOICE_OPTIONS: ReadonlyArray<TtsVoiceOption> = [
  { id: 'Kore', label: 'Kore (Assistive Default)', description: 'Clear neutral screen-reader cadence' },
  { id: 'Puck', label: 'Puck (Crisp)', description: 'Bright concise assistive readout' },
  { id: 'Charon', label: 'Charon (Measured)', description: 'Steady low-pitch assistive narrator' },
  { id: 'Aoede', label: 'Aoede (Warm)', description: 'Calm conversational clarity' },
];

export class TtsApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status: number, code?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'TtsApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function capTtsTranscript(raw: string, maxChars: number = MAX_TTS_TRANSCRIPT_CHARS): string {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  let cut = normalized.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace >= maxChars - 48) {
    cut = cut.slice(0, lastSpace);
  }
  return cut.replace(/[,;:\-\s]+$/, '').trim();
}

export function isAwaitingRemediationSnapshot(snapshot: ProbeSnapshot | null): boolean {
  if (!snapshot) return true;
  const copy = snapshot.visible_copy_sample;
  if (
    copy.includes('After · Waiting for Patch') ||
    copy.includes('Click Simulate & Fix to generate and verify the repaired page here') ||
    copy.includes('After Stage · Ready for Patch')
  ) {
    return true;
  }
  if (
    snapshot.nodes.length === 0 &&
    (copy.includes('Synthesized remediation patches') || copy.includes('Waiting for Patch'))
  ) {
    return true;
  }
  return false;
}

function formatNodeScreenReaderAnnouncement(node: ProbeNode): string {
  const roleLabel =
    node.role && node.role !== 'generic'
      ? node.role
      : node.tag === 'a'
        ? 'link'
        : node.tag === 'input'
          ? 'text field'
          : node.tag;

  const cleanName = node.accessible_name.trim();
  const cleanText = node.visible_text.trim();

  if (!cleanName) {
    if (!node.focusable && cleanText) {
      return `Skipped by keyboard: ${cleanText.slice(0, 48)}.`;
    }
    return `${roleLabel}, unlabeled.`;
  }

  const label = cleanName.slice(0, 64);
  if (node.disabled) {
    return `${roleLabel}, ${label}, disabled.`;
  }
  if (node.occluded) {
    return `${roleLabel}, ${label}, obscured by fixed overlay.`;
  }
  if (node.clipped_x || node.clipped_y) {
    return `${roleLabel}, ${label}, visually clipped.`;
  }
  return `${roleLabel}, ${label}.`;
}

function joinUniqueSentences(parts: string[], maxChars: number = MAX_TTS_TRANSCRIPT_CHARS): string {
  const seen = new Set<string>();
  const kept: string[] = [];

  for (const part of parts) {
    const cleaned = part.replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const candidate = kept.length === 0 ? cleaned : `${kept.join(' ')} ${cleaned}`;
    if (candidate.length > maxChars) {
      if (kept.length === 0) {
        return capTtsTranscript(cleaned, maxChars);
      }
      break;
    }
    kept.push(cleaned);
  }

  return capTtsTranscript(kept.join(' '), maxChars);
}

/**
 * Builds an authentic, concise screen-reader transcript (capped <= 600 chars) for either
 * the `before` (broken) or `after` (remediated) stage, prioritizing live Persona timeline
 * announcements when available and falling back to deterministic DOM ProbeSnapshot analysis.
 */
export function buildScreenReaderTranscript(opts: {
  slot: StageSlot;
  targetTitle: string;
  userGoal: string;
  snapshot: ProbeSnapshot | null;
  personaSession: PersonaSessionState | null;
}): TtsBuiltTranscript {
  const { slot, targetTitle, snapshot, personaSession } = opts;
  const title = targetTitle.trim() || 'Target Web Application';

  // 1. Live Persona timeline announcements take top priority when steps have executed on this slot.
  if (personaSession && personaSession.steps.length > 0) {
    const parts: string[] = [slot === 'before' ? 'Before fix.' : 'After fix.'];

    // Keep the most informative 2-3 spoken turns (prioritizing the final blocker/goal turn)
    // so live playback is crisp (~7-9s) and stays word-for-word aligned with live captions.
    const spokenSteps = personaSession.steps
      .map((s) => s.spoken_screen_reader.trim())
      .filter((s) => s.length > 0)
      .map((s) => (s.endsWith('.') || s.endsWith('!') || s.endsWith('?') ? s : `${s}.`));

    const keySpoken =
      spokenSteps.length <= 2
        ? spokenSteps
        : [spokenSteps[0], spokenSteps[spokenSteps.length - 1]];
    parts.push(...keySpoken);

    if (personaSession.status === 'blocked' && personaSession.final_barrier_summary) {
      const summary = personaSession.final_barrier_summary.trim();
      parts.push(`Navigation blocked. ${summary}`);
    } else if (personaSession.status === 'goal_reached') {
      parts.push('Goal reached cleanly with clear screen-reader labels.');
    }

    return {
      transcript: joinUniqueSentences(parts, 320),
      source: 'persona_timeline',
      sourceLabel: `Live Persona Trace (${personaSession.steps.length} ${personaSession.steps.length === 1 ? 'turn' : 'turns'})`,
      defectCount: snapshot?.defects.length ?? 0,
    };
  }

  // 2. If After stage currently holds the placeholder awaiting patch, do not fabricate a readout.
  if (slot === 'after' && isAwaitingRemediationSnapshot(snapshot)) {
    return {
      transcript: '',
      source: 'remediation_preview',
      sourceLabel: 'Waiting for patch',
      defectCount: 0,
    };
  }

  // 3. Deterministic DOM ProbeSnapshot readout for mounted HTML on Before or After.
  if (snapshot) {
    const defects = snapshot.defects;
    const isBroken = slot === 'before' || defects.length > 0 || snapshot.modal_trap_detected;
    const parts: string[] = [
      isBroken ? `${title}.` : `Remediated ${title}. Main landmark.`,
    ];

    if (snapshot.modal_trap_detected) {
      parts.push('Alert dialog open. Focus trapped inside dialog. Escape key does not close.');
    }

    const unlabeledCount = defects.filter((d) => d.kind === 'unlabeled_control').length;
    const unreachableCount = defects.filter((d) => d.kind === 'keyboard_unreachable').length;
    const missingAriaCount = defects.filter((d) => d.kind === 'missing_aria_state').length;
    const occludedCount = defects.filter((d) => d.kind === 'occluded_control').length;
    const clippedCount = defects.filter((d) => d.kind === 'clipped_content').length;

    // Prioritize defective interactive controls first on broken pages, or clean focusable controls on fixed pages
    const orderedNodes = [...snapshot.nodes].sort((a, b) => {
      if (isBroken) {
        const aBad =
          (!a.accessible_name && a.focusable ? 4 : 0) +
          (!a.focusable ? 3 : 0) +
          (a.occluded ? 3 : 0) +
          (a.clipped_x || a.clipped_y ? 2 : 0);
        const bBad =
          (!b.accessible_name && b.focusable ? 4 : 0) +
          (!b.focusable ? 3 : 0) +
          (b.occluded ? 3 : 0) +
          (b.clipped_x || b.clipped_y ? 2 : 0);
        return bBad - aBad;
      }
      return Number(b.focusable) - Number(a.focusable);
    });

    for (const node of orderedNodes.slice(0, 5)) {
      parts.push(formatNodeScreenReaderAnnouncement(node));
    }

    if (unlabeledCount > 0) {
      parts.push(
        `${unlabeledCount} ${unlabeledCount === 1 ? 'control has' : 'controls have'} no accessible name.`
      );
    }
    if (unreachableCount > 0) {
      parts.push(
        `${unreachableCount} interactive ${unreachableCount === 1 ? 'element cannot' : 'elements cannot'} be reached with the Tab key.`
      );
    }
    if (missingAriaCount > 0) {
      parts.push('Custom toggle missing ARIA switch role and checked state.');
    }
    if (occludedCount > 0) {
      parts.push('Primary action is covered by a fixed overlay.');
    }
    if (clippedCount > 0) {
      parts.push('Control label is clipped outside the viewport.');
    }

    if (!isBroken && defects.length === 0) {
      parts.push('All controls have clear accessible names, keyboard focus order, and readable contrast.');
    }

    return {
      transcript: joinUniqueSentences(parts),
      source: 'dom_probe',
      sourceLabel: `Live DOM Probe (${snapshot.nodes.length} nodes · ${defects.length} ${defects.length === 1 ? 'defect' : 'defects'})`,
      defectCount: defects.length,
    };
  }

  return {
    transcript: capTtsTranscript(`${title}. Waiting for DOM accessibility probe.`),
    source: 'dom_probe',
    sourceLabel: 'Awaiting DOM probe',
    defectCount: 0,
  };
}

/**
 * Parses exact playback duration (in seconds) from a RIFF/WAVE PCM buffer by
 * inspecting the `fmt ` byteRate and `data` chunk size. Returns null for non-WAV
 * or minimal mock buffers.
 */
export function parseWavDurationSeconds(buf: ArrayBuffer): number | null {
  if (buf.byteLength < 44) return null;
  const view = new DataView(buf);
  const tagAt = (offset: number): string =>
    String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3)
    );
  if (tagAt(0) !== 'RIFF' || tagAt(8) !== 'WAVE') return null;

  let byteRate = 0;
  let dataSize: number | null = null;
  let offset = 12;

  while (offset + 8 <= buf.byteLength) {
    const id = tagAt(offset);
    const size = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    if (id === 'fmt ' && payloadStart + 12 <= buf.byteLength) {
      byteRate = view.getUint32(payloadStart + 8, true);
    } else if (id === 'data') {
      const available = Math.max(0, buf.byteLength - payloadStart);
      dataSize = size > 0 && size <= available ? size : available;
      break;
    }
    const step = 8 + size + (size % 2);
    if (step <= 8) break;
    offset += step;
  }

  if (byteRate <= 0) return null;
  const bytes = dataSize ?? Math.max(0, buf.byteLength - 44);
  if (bytes <= 0) return null;
  const sec = bytes / byteRate;
  return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 100) / 100 : null;
}

export function createInitialTtsSlotState(voice: string = DEFAULT_TTS_VOICE): TtsSlotState {
  return {
    status: 'idle',
    transcript: '',
    source: 'dom_probe',
    sourceLabel: 'Waiting for probe…',
    voice,
    audioUrl: null,
    audioTranscript: null,
    audioVoice: null,
    cacheStatus: null,
    latencyMs: null,
    byteLength: null,
    durationSec: null,
    chars: 0,
    cacheKeyPrefix: null,
    error: null,
  };
}

function parseCacheStatus(headerValue: string | null): TtsCacheStatus {
  const upper = headerValue?.trim().toUpperCase();
  if (upper === 'HIT') return 'HIT';
  if (upper === 'MISS') return 'MISS';
  return 'UNKNOWN';
}

const defaultBoundFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

export async function requestScreenReaderTts(
  req: TtsRequest,
  fetchImpl: typeof fetch = defaultBoundFetch,
  signal?: AbortSignal
): Promise<TtsSynthesisResult> {
  const cappedTranscript = capTtsTranscript(req.transcript);
  if (!cappedTranscript) {
    throw new TtsApiError('Transcript cannot be empty.', 400, 'empty_transcript');
  }

  const voice = req.voice?.trim() || DEFAULT_TTS_VOICE;
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const resp = await fetchImpl('/api/tts', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'audio/wav',
    },
    body: JSON.stringify({
      transcript: cappedTranscript,
      voice,
    }),
    signal,
  });

  if (!resp.ok) {
    let message = `Screen-reader audio synthesis failed (HTTP ${resp.status})`;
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
      // Preserve HTTP fallback message
    }
    throw new TtsApiError(message, resp.status, code, retryAfterSeconds);
  }

  const buf = await resp.arrayBuffer();
  const endedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const latencyMs = Math.max(0, Math.round(endedAt - startedAt));

  if (buf.byteLength < 12) {
    throw new TtsApiError('Server returned an empty or invalid WAV audio buffer.', 502, 'invalid_audio');
  }

  const blob = new Blob([buf], { type: 'audio/wav' });
  const objectUrl =
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(blob)
      : null;

  const cacheStatus = parseCacheStatus(resp.headers?.get('x-tts-cache') ?? null);
  const respVoice = resp.headers?.get('x-tts-voice') || voice;
  const charsHeader = Number(resp.headers?.get('x-tts-chars'));
  const chars = Number.isFinite(charsHeader) && charsHeader > 0 ? charsHeader : cappedTranscript.length;
  const cacheKeyPrefix = resp.headers?.get('x-tts-key') || null;

  return {
    blob,
    objectUrl,
    cacheStatus,
    voice: respVoice,
    chars,
    latencyMs,
    byteLength: buf.byteLength,
    durationSec: parseWavDurationSeconds(buf),
    cacheKeyPrefix,
    transcript: cappedTranscript,
  };
}
