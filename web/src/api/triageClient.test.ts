import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { renderTriagePanelMarkup } from '../studio/TriagePanel';
import type { ProbeSnapshot, TriageResponse } from '../types/contracts';
import {
  TriageApiError,
  classifyConfidence,
  classifyScoreSeverity,
  formatProbabilityPercent,
  runRubricTriage,
  shouldRecommendNeonEscalation,
} from './triageClient';

const SAMPLE_PROBE: ProbeSnapshot = {
  viewport_mode: 'mobile_360',
  viewport_width: 360,
  viewport_height: 480,
  active_node_id: 'bz-4',
  modal_trap_detected: true,
  nodes: [],
  defects: [
    {
      kind: 'focus_trap',
      severity: 'critical',
      node_id: 'bz-4',
      detail: 'Modal traps keyboard focus on Escape',
    },
  ],
  visible_copy_sample: 'Pursuant to Municipal Ordinance 42-B, remit attested affidavit.',
};

const SAMPLE_BEFORE_TRIAGE: TriageResponse = {
  model: 'gemini-decision-2',
  latency_ms: 192,
  input_tokens: 412,
  output_tokens: 0,
  answers: {
    focus_escapability: {
      type: 'choice',
      choice: 'trapped',
      confidence: 0.964,
      probabilities: { trapped: 0.964, escapable: 0.036 },
    },
    visual_clipping: {
      type: 'score',
      score: 1.76,
      confidence: 0.81,
      probabilities: { '0': 0.02, '1': 0.2, '2': 0.78 },
      legend: { '0': 'None', '1': 'Minor', '2': 'Severe' },
    },
    screen_reader_clarity: {
      type: 'score',
      score: 1.84,
      confidence: 0.88,
      probabilities: { '0': 0.01, '1': 0.14, '2': 0.85 },
      legend: { '0': 'Clear', '1': 'Ambiguous', '2': 'Broken' },
    },
    plain_language_clarity: {
      type: 'score',
      score: 1.61,
      confidence: 0.62,
      probabilities: { '0': 0.05, '1': 0.29, '2': 0.66 },
      legend: { '0': 'Plain', '1': 'Complex', '2': 'Jargon' },
    },
  },
};

const SAMPLE_AFTER_TRIAGE: TriageResponse = {
  model: 'gemini-decision-2',
  latency_ms: 168,
  input_tokens: 398,
  output_tokens: 0,
  answers: {
    focus_escapability: {
      type: 'choice',
      choice: 'escapable',
      confidence: 0.985,
      probabilities: { trapped: 0.015, escapable: 0.985 },
    },
    visual_clipping: {
      type: 'score',
      score: 0.11,
      confidence: 0.93,
      probabilities: { '0': 0.91, '1': 0.07, '2': 0.02 },
    },
    screen_reader_clarity: {
      type: 'score',
      score: 0.09,
      confidence: 0.94,
      probabilities: { '0': 0.92, '1': 0.07, '2': 0.01 },
    },
    plain_language_clarity: {
      type: 'score',
      score: 0.18,
      confidence: 0.86,
      probabilities: { '0': 0.85, '1': 0.12, '2': 0.03 },
    },
  },
};

describe('triageClient & TriagePanel calibrated gauges', () => {
  it('posts ProbeSnapshot to /api/triage and returns typed calibrated response', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => SAMPLE_BEFORE_TRIAGE,
    });

    const res = await runRubricTriage(
      {
        target_title: 'Municipal Housing Portal',
        user_goal: 'Submit utility relief form',
        probe: SAMPLE_PROBE,
      },
      mockFetch as unknown as typeof fetch
    );

    expect(mockFetch).toHaveBeenCalledWith(
      '/api/triage',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
      })
    );
    expect(res.model).toBe('gemini-decision-2');
    expect(res.output_tokens).toBe(0);
    expect(res.answers.focus_escapability.choice).toBe('trapped');
    expect(res.answers.visual_clipping.score).toBeCloseTo(1.76, 2);
  });

  it('surfaces structured TriageApiError on HTTP 503 / 429', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({
        error: 'GEMINI_API_KEY is not configured on the server.',
        code: 'gemini_not_configured',
      }),
    });

    await expect(
      runRubricTriage(
        { target_title: 'Portal', user_goal: 'Submit', probe: SAMPLE_PROBE },
        mockFetch as unknown as typeof fetch
      )
    ).rejects.toMatchObject({
      name: 'TriageApiError',
      status: 503,
      code: 'gemini_not_configured',
    } satisfies Partial<TriageApiError>);
  });

  it('classifies confidence, score severity, probabilities, and gemini-4-neon escalation signal', () => {
    expect(classifyConfidence(0.96)).toMatchObject({ tone: 'high', percentText: '96%' });
    expect(classifyConfidence(0.74)).toMatchObject({ tone: 'medium', percentText: '74%' });
    expect(classifyConfidence(0.51)).toMatchObject({ tone: 'low', percentText: '51%' });

    expect(classifyScoreSeverity(0.15)).toMatchObject({ label: 'Clean', tone: 'clean' });
    expect(classifyScoreSeverity(0.92)).toMatchObject({ label: 'Moderate', tone: 'warn' });
    expect(classifyScoreSeverity(1.76)).toMatchObject({ label: 'Severe', tone: 'critical' });

    expect(formatProbabilityPercent(0.964)).toBe('96.4%');
    expect(formatProbabilityPercent(1.4)).toBe('100.0%');
    expect(formatProbabilityPercent(-0.2)).toBe('0.0%');

    expect(shouldRecommendNeonEscalation(SAMPLE_BEFORE_TRIAGE.answers)).toBe(true);
    expect(shouldRecommendNeonEscalation(SAMPLE_AFTER_TRIAGE.answers)).toBe(false);
  });

  it('renders all 4 calibrated probability gauges, expected scores, telemetry, and Before -> After deltas', () => {
    const html = renderTriagePanelMarkup({
      activeSlot: 'before',
      before: {
        loading: false,
        stale: false,
        error: null,
        result: SAMPLE_BEFORE_TRIAGE,
        evaluated_at: '20:48:00',
      },
      after: {
        loading: false,
        stale: false,
        error: null,
        result: SAMPLE_AFTER_TRIAGE,
        evaluated_at: '20:48:05',
      },
      canRunBefore: true,
      canRunAfter: true,
      modelName: 'gemini-decision-2',
    });

    const dom = new JSDOM(html);
    const doc = dom.window.document;

    // 4 rubric cards rendered
    const cards = doc.querySelectorAll('.rubric-card');
    expect(cards).toHaveLength(4);

    // Telemetry shows model, latency, input tokens, 0 output tokens, and escalation badge
    const telemetryText = doc.querySelector('#triage-telemetry')?.textContent ?? '';
    expect(telemetryText).toContain('gemini-decision-2');
    expect(telemetryText).toContain('192 ms');
    expect(telemetryText).toContain('412 in tokens');
    expect(telemetryText).toContain('0 output tokens');
    expect(telemetryText).toContain('Escalate: gemini-4-neon');

    // Choice card displays TRAPPED verdict, probability bars, and Before -> After transition
    const focusCard = doc.querySelector('[data-rubric="focus_escapability"]');
    expect(focusCard?.textContent).toContain('TRAPPED');
    expect(focusCard?.textContent).toContain('96.4%');
    expect(focusCard?.textContent).toContain('trapped → escapable');

    // Score cards display expected scores and negative improvement deltas
    const clipCard = doc.querySelector('[data-rubric="visual_clipping"]');
    expect(clipCard?.textContent).toContain('1.76');
    expect(clipCard?.textContent).toContain('Δ -1.65');

    // Progress bars have valid aria-valuenow attributes
    const bars = doc.querySelectorAll('[role="progressbar"]');
    expect(bars.length).toBe(2 + 3 * 3); // 2 choice options + 3 levels * 3 score rubrics
  });
});
