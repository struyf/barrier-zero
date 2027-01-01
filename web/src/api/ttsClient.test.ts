import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import {
  renderLiveCaptionBannerMarkup,
  renderTtsProofPanelMarkup,
} from '../studio/TtsProofPanel';
import type { PersonaSessionState, ProbeSnapshot } from '../types/contracts';
import {
  MAX_TTS_TRANSCRIPT_CHARS,
  TtsApiError,
  buildScreenReaderTranscript,
  capTtsTranscript,
  createInitialTtsSlotState,
  parseWavDurationSeconds,
  requestScreenReaderTts,
} from './ttsClient';

const BROKEN_PROBE: ProbeSnapshot = {
  viewport_mode: 'desktop',
  viewport_width: 1024,
  viewport_height: 430,
  active_node_id: 'bz-3',
  modal_trap_detected: true,
  nodes: [
    {
      node_id: 'bz-3',
      tag: 'button',
      role: 'button',
      accessible_name: '',
      visible_text: '',
      tab_index: 0,
      focusable: true,
      disabled: false,
      rect: { x: 10, y: 10, width: 32, height: 32 },
      clipped_x: false,
      clipped_y: false,
      occluded: false,
      contrast_ratio: 4.8,
      small_touch_target: true,
    },
    {
      node_id: 'bz-4',
      tag: 'div',
      role: 'generic',
      accessible_name: '',
      visible_text: 'Off-Peak Day Pass',
      tab_index: -1,
      focusable: false,
      disabled: false,
      rect: { x: 10, y: 60, width: 220, height: 64 },
      clipped_x: false,
      clipped_y: false,
      occluded: false,
      contrast_ratio: 2.1,
      small_touch_target: false,
    },
  ],
  defects: [
    {
      kind: 'focus_trap',
      severity: 'critical',
      node_id: 'bz-3',
      detail: 'Modal traps keyboard focus',
    },
    {
      kind: 'unlabeled_control',
      severity: 'high',
      node_id: 'bz-3',
      detail: 'Icon button missing accessible name',
    },
  ],
  visible_copy_sample: 'Document Upload & Eligibility Help',
};

const CLEAN_AFTER_PROBE: ProbeSnapshot = {
  viewport_mode: 'desktop',
  viewport_width: 1024,
  viewport_height: 430,
  active_node_id: 'bz-1',
  modal_trap_detected: false,
  nodes: [
    {
      node_id: 'bz-1',
      tag: 'button',
      role: 'button',
      accessible_name: 'Close Help Dialog',
      visible_text: 'Close',
      tab_index: 0,
      focusable: true,
      disabled: false,
      rect: { x: 10, y: 10, width: 48, height: 44 },
      clipped_x: false,
      clipped_y: false,
      occluded: false,
      contrast_ratio: 9.2,
      small_touch_target: false,
    },
    {
      node_id: 'bz-2',
      tag: 'button',
      role: 'button',
      accessible_name: 'Submit Application',
      visible_text: 'Submit Application',
      tab_index: 0,
      focusable: true,
      disabled: false,
      rect: { x: 10, y: 70, width: 160, height: 44 },
      clipped_x: false,
      clipped_y: false,
      occluded: false,
      contrast_ratio: 8.5,
      small_touch_target: false,
    },
  ],
  defects: [],
  visible_copy_sample: 'Apply for Utility Assistance',
};

describe('ttsClient & TtsProofPanel', () => {
  it('caps long transcripts cleanly at or below 600 chars', () => {
    const raw = 'Button, unlabeled. Dialog traps keyboard focus. '.repeat(25);
    const capped = capTtsTranscript(raw);
    expect(capped.length).toBeLessThanOrEqual(MAX_TTS_TRANSCRIPT_CHARS);
    expect(capped.length).toBeGreaterThan(520);
  });

  it('builds Before/After screen-reader transcripts from Persona timeline or DOM ProbeSnapshot', () => {
    // 1. Broken DOM Probe readout
    const broken = buildScreenReaderTranscript({
      slot: 'before',
      targetTitle: 'Municipal Housing Portal',
      userGoal: 'Dismiss help modal and submit',
      snapshot: BROKEN_PROBE,
      personaSession: null,
    });
    expect(broken.source).toBe('dom_probe');
    expect(broken.transcript).toContain('Focus trapped inside dialog');
    expect(broken.transcript).toContain('button, unlabeled');
    expect(broken.transcript.length).toBeLessThanOrEqual(MAX_TTS_TRANSCRIPT_CHARS);

    // 2. Clean remediated After DOM Probe readout
    const fixed = buildScreenReaderTranscript({
      slot: 'after',
      targetTitle: 'Municipal Housing Portal',
      userGoal: 'Dismiss help modal and submit',
      snapshot: CLEAN_AFTER_PROBE,
      personaSession: null,
    });
    expect(fixed.source).toBe('dom_probe');
    expect(fixed.transcript).toContain('Close Help Dialog');
    expect(fixed.transcript).toContain('Submit Application');
    expect(fixed.defectCount).toBe(0);

    // 3. Persona timeline takes priority over static probe
    const personaSession: PersonaSessionState = {
      status: 'blocked',
      persona_id: 'maya',
      max_steps: 6,
      current_step: 2,
      last_interaction_id: 'v1_turn_2',
      last_action_effect: 'Escape failed',
      total_latency_ms: 480,
      total_tokens: 720,
      cached_tokens: 200,
      final_barrier_summary: 'Modal ignores Escape and close button has no label.',
      error: null,
      steps: [
        {
          step_index: 1,
          max_steps: 6,
          timestamp: '21:00:00',
          slot: 'before',
          persona_id: 'maya',
          interaction_id: 'v1_turn_1',
          previous_interaction_id: null,
          model: 'gemini-helium',
          latency_ms: 240,
          action: 'ESCAPE',
          target_node_id: null,
          persona_thought: 'Trying Escape to exit modal.',
          spoken_screen_reader: 'Dialog, Document Upload Help. Button, unlabeled.',
          barrier_summary: null,
          dom_effect: 'Escape had no effect',
          previous_node_id: 'bz-3',
          active_node_id: 'bz-3',
          modal_trap_detected: true,
          defect_count: 2,
          usage: {
            total_tokens: 360,
            total_input_tokens: 300,
            total_cached_tokens: 0,
            total_output_tokens: 60,
            total_thought_tokens: 10,
          },
        },
      ],
    };

    const fromTimeline = buildScreenReaderTranscript({
      slot: 'before',
      targetTitle: 'Municipal Housing Portal',
      userGoal: 'Dismiss help modal and submit',
      snapshot: BROKEN_PROBE,
      personaSession,
    });
    expect(fromTimeline.source).toBe('persona_timeline');
    expect(fromTimeline.transcript).toContain('Dialog, Document Upload Help. Button, unlabeled.');
    expect(fromTimeline.transcript).toContain('Navigation blocked.');
  });

  it('posts to /api/tts, parses X-TTS-Cache header and WAV buffer, and throws TtsApiError on errors', async () => {
    const fakeWav = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
      0x66, 0x6d, 0x74, 0x20,
    ]);

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({
        'content-type': 'audio/wav',
        'x-tts-cache': 'HIT',
        'x-tts-voice': 'Kore',
        'x-tts-chars': '42',
        'x-tts-key': 'abcdef0123456789',
      }),
      arrayBuffer: async () => fakeWav.buffer,
    });

    const res = await requestScreenReaderTts(
      { transcript: 'Button, unlabeled. Dialog focus trapped.', voice: 'Kore' },
      mockFetch as unknown as typeof fetch
    );

    expect(mockFetch).toHaveBeenCalledWith(
      '/api/tts',
      expect.objectContaining({ method: 'POST' })
    );
    expect(res.cacheStatus).toBe('HIT');
    expect(res.voice).toBe('Kore');
    expect(res.byteLength).toBe(fakeWav.byteLength);
    expect(res.cacheKeyPrefix).toBe('abcdef0123456789');

    const failFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({
        error: 'GEMINI_API_KEY is not configured on the server.',
        code: 'gemini_not_configured',
      }),
    });

    await expect(
      requestScreenReaderTts(
        { transcript: 'Button, Submit.' },
        failFetch as unknown as typeof fetch
      )
    ).rejects.toMatchObject({
      name: 'TtsApiError',
      status: 503,
      code: 'gemini_not_configured',
    } satisfies Partial<TtsApiError>);
  });

  it('binds default fetch to globalThis so real browsers never throw Illegal invocation', async () => {
    const prevFetch = globalThis.fetch;
    const fakeWav = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
    ]);

    globalThis.fetch = function (this: unknown, input: RequestInfo | URL) {
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      expect(String(input)).toBe('/api/tts');
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'audio/wav',
          'x-tts-cache': 'MISS',
          'x-tts-voice': 'Kore',
          'x-tts-chars': '24',
        }),
        arrayBuffer: async () => fakeWav.buffer,
      } as unknown as Response);
    } as typeof fetch;

    try {
      const res = await requestScreenReaderTts({
        transcript: 'Button, Submit Application.',
        voice: 'Kore',
      });
      expect(res.byteLength).toBe(fakeWav.byteLength);
      expect(res.cacheStatus).toBe('MISS');
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('renders Before and After blind-user audio controls, disables After until patched, and renders live captions', () => {
    const beforeState = {
      ...createInitialTtsSlotState('Kore'),
      status: 'ready' as const,
      transcript: 'Dialog open. Focus trapped. Button, unlabeled.',
      sourceLabel: 'Live Persona Trace (2 turns)',
      cacheStatus: 'MISS' as const,
      latencyMs: 612,
      byteLength: 48128,
      audioUrl: 'blob:http://localhost/before-wav',
    };
    const afterState = {
      ...createInitialTtsSlotState('Kore'),
      status: 'playing' as const,
      transcript: 'Remediated portal. Button, Close Help Dialog. Button, Submit Application.',
      sourceLabel: 'Live DOM Probe (4 nodes · 0 defects)',
      cacheStatus: 'HIT' as const,
      latencyMs: 3,
      byteLength: 51200,
      audioUrl: 'blob:http://localhost/after-wav',
    };

    const html = renderTtsProofPanelMarkup({
      ttsModel: 'gemini-3.8-flash-tts',
      selectedVoice: 'Kore',
      comparing: false,
      before: beforeState,
      after: afterState,
      hasMountedAfterPatch: true,
      stepAudioStatus: {
        activeKey: null,
        loading: false,
        playing: false,
        cacheStatus: null,
        error: null,
      },
    });

    const dom = new JSDOM(html);
    const doc = dom.window.document;

    expect(doc.querySelector('#tts-telemetry')?.textContent).toContain('gemini-3.8-flash-tts');
    expect(doc.querySelector('#tts-telemetry')?.textContent).not.toContain('SHA-256 WAV Cache');
    expect(doc.querySelector('#tts-play-before-btn')?.textContent).toContain(
      'Hear Blind User (Before)'
    );
    expect(doc.querySelector('#tts-play-after-btn')?.textContent).toContain(
      'Stop Blind User Audio (After)'
    );
    expect(doc.querySelector('[data-tts-card="before"]')?.textContent).toContain('Live Audio');
    expect(doc.querySelector('[data-tts-card="after"]')?.textContent).toContain('Cached Audio');
    expect(doc.querySelectorAll('a[download$=".wav"]')).toHaveLength(2);

    // Unpatched After placeholder disables After audio button & compare button
    const unpatchedHtml = renderTtsProofPanelMarkup({
      ttsModel: 'gemini-3.8-flash-tts',
      selectedVoice: 'Kore',
      comparing: false,
      before: beforeState,
      after: createInitialTtsSlotState('Kore'),
      hasMountedAfterPatch: false,
      stepAudioStatus: {
        activeKey: null,
        loading: false,
        playing: false,
        cacheStatus: null,
        error: null,
      },
    });
    const unpatchedDom = new JSDOM(unpatchedHtml);
    const afterBtn = unpatchedDom.window.document.querySelector<HTMLButtonElement>(
      '#tts-play-after-btn'
    );
    const compareBtn = unpatchedDom.window.document.querySelector<HTMLButtonElement>(
      '#tts-compare-ab-btn'
    );
    expect(afterBtn?.disabled).toBe(true);
    expect(compareBtn?.disabled).toBe(true);
    expect(unpatchedDom.window.document.querySelector('[data-tts-card="after"]')?.textContent).toContain(
      'Waiting for patch'
    );

    // Live caption banner renders immediate loading state with spinner and transitions cleanly to playing state
    const loadingCaptionHtml = renderLiveCaptionBannerMarkup({
      active: true,
      loading: true,
      slot: 'before',
      speakerLabel: 'Blind User Screen Reader · Before (Broken Page)',
      voice: 'Kore',
      transcript: 'Dialog open. Focus trapped. Button, unlabeled.',
    });
    expect(loadingCaptionHtml).toContain('Generating screen-reader audio (~3s)...');
    expect(loadingCaptionHtml).toContain('bz-spinner');
    expect(loadingCaptionHtml).toContain('is-loading');

    const loadingPanelHtml = renderTtsProofPanelMarkup({
      ttsModel: 'gemini-3.8-flash-tts',
      selectedVoice: 'Kore',
      comparing: false,
      before: { ...beforeState, status: 'loading' },
      after: afterState,
      hasMountedAfterPatch: true,
      stepAudioStatus: {
        activeKey: null,
        loading: false,
        playing: false,
        cacheStatus: null,
        error: null,
      },
    });
    const loadingPanelDom = new JSDOM(loadingPanelHtml);
    const loadingBtn = loadingPanelDom.window.document.querySelector<HTMLButtonElement>(
      '#tts-play-before-btn'
    );
    expect(loadingBtn?.textContent).toContain('Generating voice...');
    expect(loadingBtn?.querySelector('.bz-spinner')).not.toBeNull();
    expect(loadingBtn?.disabled).toBe(true);
    expect(loadingBtn?.getAttribute('aria-busy')).toBe('true');

    // Live caption banner renders speaker + transcript when playing and collapses when inactive
    const captionHtml = renderLiveCaptionBannerMarkup({
      active: true,
      loading: false,
      slot: 'before',
      speakerLabel: 'Blind User Screen Reader · Before (Broken Page)',
      voice: 'Kore',
      transcript: 'Dialog open. Focus trapped. Button, unlabeled.',
    });
    expect(captionHtml).toContain('Blind User Screen Reader · Before (Broken Page)');
    expect(captionHtml).toContain('Dialog open. Focus trapped. Button, unlabeled.');
    expect(captionHtml).toContain('id="live-caption-stop-btn"');
    expect(captionHtml).toContain('Stop');

    expect(
      renderLiveCaptionBannerMarkup({
        active: false,
        loading: false,
        slot: 'before',
        speakerLabel: 'Blind User Screen Reader',
        voice: 'Kore',
        transcript: 'Hidden',
      })
    ).toBe('');
  });

  it('parses exact RIFF/WAVE duration and renders it in the Speaking Live banner', () => {
    const dataBytes = 120000;
    const buf = new ArrayBuffer(44 + dataBytes);
    const v = new DataView(buf);
    const writeStr = (off: number, s: string) => {
      for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    v.setUint32(4, 36 + dataBytes, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, 24000, true);
    v.setUint32(28, 48000, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    writeStr(36, 'data');
    v.setUint32(40, dataBytes, true);

    expect(parseWavDurationSeconds(buf)).toBe(2.5);
    expect(parseWavDurationSeconds(new ArrayBuffer(16))).toBeNull();

    const bannerHtml = renderLiveCaptionBannerMarkup({
      active: true,
      loading: false,
      slot: 'before',
      speakerLabel: 'Blind User · Before',
      voice: 'Kore',
      durationSec: 2.5,
      transcript: 'Button, unlabeled.',
    });
    expect(bannerHtml).toContain('id="live-caption-duration"');
    expect(bannerHtml).toContain('2.5s');
  });
});
