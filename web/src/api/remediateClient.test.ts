import { describe, expect, it, vi } from 'vitest';
import {
  RemediateApiError,
  buildDownloadFilename,
  computeVerificationSummary,
  createInitialRemediationState,
  parseUnifiedDiff,
  requestRemediation,
  serializeFailedTrace,
  stripProbeArtifactsFromHtml,
} from './remediateClient';
import { renderRemediationPanelMarkup } from '../studio/RemediationPanel';
import { createInitialPersonaSession } from './personaClient';
import type { ProbeSnapshot, TriageResponse } from '../types/contracts';

const SAMPLE_BEFORE_SNAP: ProbeSnapshot = {
  viewport_mode: 'mobile_360',
  viewport_width: 360,
  viewport_height: 480,
  active_node_id: 'bz-4',
  modal_trap_detected: true,
  nodes: [],
  defects: [
    { kind: 'focus_trap', severity: 'critical', node_id: 'bz-4', detail: 'Modal trap' },
    { kind: 'unlabeled_control', severity: 'high', node_id: 'bz-5', detail: 'Unlabeled close button' },
  ],
  visible_copy_sample: 'Pursuant to Ordinance 42-B',
};

const SAMPLE_AFTER_SNAP: ProbeSnapshot = {
  viewport_mode: 'mobile_360',
  viewport_width: 360,
  viewport_height: 480,
  active_node_id: 'bz-1',
  modal_trap_detected: false,
  nodes: [],
  defects: [],
  visible_copy_sample: 'Upload your utility bill to apply.',
};

const SAMPLE_BEFORE_TRIAGE: TriageResponse = {
  model: 'gemini-decision-2',
  latency_ms: 180,
  input_tokens: 340,
  output_tokens: 0,
  answers: {
    focus_escapability: {
      type: 'choice',
      choice: 'trapped',
      confidence: 0.96,
      probabilities: { trapped: 0.96, escapable: 0.04 },
    },
    visual_clipping: {
      type: 'score',
      score: 1.7,
      confidence: 0.85,
      probabilities: { '0': 0.02, '1': 0.26, '2': 0.72 },
    },
    screen_reader_clarity: {
      type: 'score',
      score: 1.85,
      confidence: 0.9,
      probabilities: { '0': 0.01, '1': 0.13, '2': 0.86 },
    },
    plain_language_clarity: {
      type: 'score',
      score: 1.6,
      confidence: 0.78,
      probabilities: { '0': 0.04, '1': 0.32, '2': 0.64 },
    },
  },
};

const SAMPLE_AFTER_TRIAGE: TriageResponse = {
  model: 'gemini-decision-2',
  latency_ms: 165,
  input_tokens: 310,
  output_tokens: 0,
  answers: {
    focus_escapability: {
      type: 'choice',
      choice: 'escapable',
      confidence: 0.98,
      probabilities: { trapped: 0.02, escapable: 0.98 },
    },
    visual_clipping: {
      type: 'score',
      score: 0.08,
      confidence: 0.94,
      probabilities: { '0': 0.93, '1': 0.06, '2': 0.01 },
    },
    screen_reader_clarity: {
      type: 'score',
      score: 0.06,
      confidence: 0.95,
      probabilities: { '0': 0.95, '1': 0.04, '2': 0.01 },
    },
    plain_language_clarity: {
      type: 'score',
      score: 0.1,
      confidence: 0.92,
      probabilities: { '0': 0.91, '1': 0.08, '2': 0.01 },
    },
  },
};

describe('remediateClient', () => {
  it('strips runtime probe scripts and data-bz-id attributes cleanly', () => {
    const dirty =
      '<!doctype html>\n<html><body><button data-bz-id="bz-9" class="btn">OK</button><script data-bz-probe="runtime">alert(1)</script></body></html>';
    const clean = stripProbeArtifactsFromHtml(dirty);
    expect(clean).not.toContain('data-bz-id');
    expect(clean).not.toContain('data-bz-probe');
    expect(clean).toContain('<button class="btn">OK</button>');
  });

  it('parses unified git diff into numbered lines and stats', () => {
    const diff = [
      '--- a/target.html',
      '+++ b/target.html',
      '@@ -3,4 +3,5 @@',
      ' <body>',
      '-  <button>×</button>',
      '+  <button type="button" aria-label="Close dialog">×</button>',
      '+  <div aria-live="polite"></div>',
      ' </body>',
    ].join('\n');

    const parsed = parseUnifiedDiff(diff);
    expect(parsed.stats).toEqual({ additions: 2, deletions: 1, hunks: 1 });
    expect(parsed.lines[0].kind).toBe('file-header');
    expect(parsed.lines[2].kind).toBe('hunk');
    expect(parsed.lines[3]).toMatchObject({ kind: 'context', oldLine: 3, newLine: 3 });
    expect(parsed.lines[4]).toMatchObject({ kind: 'del', oldLine: 4, newLine: null });
    expect(parsed.lines[5]).toMatchObject({ kind: 'add', oldLine: null, newLine: 4 });
    expect(parsed.lines[6]).toMatchObject({ kind: 'add', oldLine: null, newLine: 5 });
    expect(parsed.lines[7]).toMatchObject({ kind: 'context', oldLine: 5, newLine: 6 });
  });

  it('computes Before -> After verification proof summary accurately', () => {
    const beforePersona = { ...createInitialPersonaSession('maya'), status: 'blocked' as const };
    const afterPersona = { ...createInitialPersonaSession('maya'), status: 'goal_reached' as const };

    const summary = computeVerificationSummary({
      beforeSnap: SAMPLE_BEFORE_SNAP,
      afterSnap: SAMPLE_AFTER_SNAP,
      beforeTriage: SAMPLE_BEFORE_TRIAGE,
      afterTriage: SAMPLE_AFTER_TRIAGE,
      beforePersona,
      afterPersona,
    });

    expect(summary.resolved).toBe(true);
    expect(summary.beforeDefects).toBe(2);
    expect(summary.afterDefects).toBe(0);
    expect(summary.beforeFocusChoice).toBe('trapped');
    expect(summary.afterFocusChoice).toBe('escapable');
    expect(summary.headline).toContain('Verified Resolved');
  });

  it('posts sanitized HTML to /api/remediate and surfaces API errors', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        model_used: 'gemini-4-neon',
        escalated: true,
        escalation_reason: 'Compound barrier detected',
        latency_ms: 2100,
        patched_html: '<!doctype html><html><body><main>Fixed</main></body></html>',
        change_summary: 'Resolved modal trap and unlabeled button.',
        fixes_applied: ['Added Escape dismissal'],
        unified_diff: '--- a/target.html\n+++ b/target.html\n@@ -1,1 +1,1 @@\n-old\n+new\n',
        diff_stats: { additions: 1, deletions: 1, hunks: 1 },
        usage: {
          total_tokens: 900,
          total_input_tokens: 600,
          total_cached_tokens: 0,
          total_output_tokens: 300,
          total_thought_tokens: 80,
        },
      }),
    });

    const res = await requestRemediation(
      {
        original_html: '<button data-bz-id="bz-1">X</button><script data-bz-probe="runtime">1</script>',
        target_title: 'Civic Portal',
        user_goal: 'Submit form',
        persona_id: 'maya',
        deep_repair: false,
        probe: SAMPLE_BEFORE_SNAP,
        triage_summary: SAMPLE_BEFORE_TRIAGE,
        failed_trace: [],
      },
      mockFetch as unknown as typeof fetch
    );

    expect(res.model_used).toBe('gemini-4-neon');
    expect(res.escalated).toBe(true);
    const bodySent = JSON.parse(mockFetch.mock.calls[0][1].body as string);
    expect(bodySent.original_html).toBe('<button>X</button>');

    const errFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ error: 'GEMINI_API_KEY not configured', code: 'gemini_not_configured' }),
    });
    await expect(
      requestRemediation(
        {
          original_html: '<html></html>',
          user_goal: 'Fix',
          persona_id: 'maya',
          deep_repair: false,
          probe: SAMPLE_BEFORE_SNAP,
          triage_summary: null,
          failed_trace: [],
        },
        errFetch as unknown as typeof fetch
      )
    ).rejects.toThrow(RemediateApiError);
  });

  it('builds safe download filenames and renders diff viewer markup', () => {
    expect(buildDownloadFilename('civic-permit', 'patch')).toBe('barrierzero-civic-permit.patch');
    expect(buildDownloadFilename('Transit Kiosk!', 'html')).toBe(
      'barrierzero-transit-kiosk-remediated.html'
    );

    const state = {
      ...createInitialRemediationState(),
      phase: 'verified' as const,
      result: {
        model_used: 'gemini-4-neon',
        escalated: true,
        escalation_reason: 'Compound trap detected',
        latency_ms: 1940,
        patched_html: '<!doctype html><html><body>Fixed</body></html>',
        change_summary: 'Fixed trap and contrast.',
        fixes_applied: ['Added Escape listener', 'Increased contrast to 7.1:1'],
        unified_diff: '--- a/target.html\n+++ b/target.html\n@@ -1,1 +1,1 @@\n-old\n+new\n',
        diff_stats: { additions: 1, deletions: 1, hunks: 1 },
        usage: {
          total_tokens: 1120,
          total_input_tokens: 720,
          total_cached_tokens: 0,
          total_output_tokens: 400,
          total_thought_tokens: 90,
        },
      },
      verification: computeVerificationSummary({
        beforeSnap: SAMPLE_BEFORE_SNAP,
        afterSnap: SAMPLE_AFTER_SNAP,
        beforeTriage: SAMPLE_BEFORE_TRIAGE,
        afterTriage: SAMPLE_AFTER_TRIAGE,
        beforePersona: { ...createInitialPersonaSession('maya'), status: 'blocked' },
        afterPersona: { ...createInitialPersonaSession('maya'), status: 'goal_reached' },
      }),
    };

    const html = renderRemediationPanelMarkup({
      state,
      reasoningModel: 'gemini-helium',
      escalationModel: 'gemini-4-neon',
      beforeTriage: SAMPLE_BEFORE_TRIAGE,
      canRemediate: true,
      hasPatchedAfter: true,
      copiedDiff: false,
    });

    expect(html).toContain('Escalated: gemini-4-neon');
    expect(html).toContain('CLOSED-LOOP PROOF: RESOLVED');
    expect(html).toContain('Download .patch');
    expect(html).toContain('Download .html');
    expect(html).toContain('diff-add');
    expect(html).toContain('diff-del');
  });

  it('parses multi-hunk unified diffs with CRLF normalization, empty diffs, and caps failed trace serialization', () => {
    const empty = parseUnifiedDiff('   \n');
    expect(empty.lines).toHaveLength(0);
    expect(empty.stats).toEqual({ additions: 0, deletions: 0, hunks: 0 });

    const multiHunk = [
      '--- a/target.html',
      '+++ b/target.html',
      '@@ -2,2 +2,3 @@',
      ' <head>',
      '+  <style>.focus:focus-visible { outline: 2px solid blue; }</style>',
      ' </head>',
      '@@ -20,2 +21,1 @@',
      '-  <div onclick="x()">Card</div>',
      ' </body>',
    ].join('\r\n');

    const parsed = parseUnifiedDiff(multiHunk);
    expect(parsed.stats).toEqual({ additions: 1, deletions: 1, hunks: 2 });
    const hunk2Del = parsed.lines.find((l) => l.kind === 'del');
    expect(hunk2Del?.oldLine).toBe(20);
    expect(hunk2Del?.newLine).toBeNull();

    // serializeFailedTrace caps at 10 steps
    const fakeSteps = Array.from({ length: 14 }, (_, idx) => ({
      step_index: idx + 1,
      max_steps: 6,
      timestamp: '12:00:00',
      slot: 'before' as const,
      persona_id: 'maya' as const,
      interaction_id: `int_${idx + 1}`,
      previous_interaction_id: idx === 0 ? null : `int_${idx}`,
      model: 'gemini-helium',
      latency_ms: 150,
      action: 'TAB' as const,
      target_node_id: null,
      persona_thought: 'Stepping',
      spoken_screen_reader: 'Button',
      barrier_summary: null,
      dom_effect: 'Moved focus',
      previous_node_id: null,
      active_node_id: 'bz-1',
      modal_trap_detected: false,
      defect_count: 1,
      usage: {
        total_tokens: 100,
        total_input_tokens: 80,
        total_cached_tokens: 0,
        total_output_tokens: 20,
        total_thought_tokens: 0,
      },
    }));
    const serialized = serializeFailedTrace(fakeSteps);
    expect(serialized).toHaveLength(10);
    expect(serialized[9].step_index).toBe(10);

    // Partial patch when After persona is still blocked
    const partial = computeVerificationSummary({
      beforeSnap: SAMPLE_BEFORE_SNAP,
      afterSnap: SAMPLE_AFTER_SNAP,
      beforeTriage: SAMPLE_BEFORE_TRIAGE,
      afterTriage: SAMPLE_AFTER_TRIAGE,
      beforePersona: { ...createInitialPersonaSession('maya'), status: 'blocked' },
      afterPersona: { ...createInitialPersonaSession('maya'), status: 'blocked' },
    });
    expect(partial.resolved).toBe(false);
    expect(partial.headline).toContain('Partial Patch');

    // Propagates beforeFocusChoice = 'trapped' when Before persona confirmed modal_trap_detected
    // even if initial pre-modal Before triage scored focus_escapability = 'escapable'
    const preModalEscapableTriage: TriageResponse = {
      ...SAMPLE_BEFORE_TRIAGE,
      answers: {
        ...SAMPLE_BEFORE_TRIAGE.answers,
        focus_escapability: {
          type: 'choice',
          choice: 'escapable',
          confidence: 0.91,
          probabilities: { trapped: 0.09, escapable: 0.91 },
        },
      },
    };
    const trapProvenByPersona = computeVerificationSummary({
      beforeSnap: { ...SAMPLE_BEFORE_SNAP, modal_trap_detected: false },
      afterSnap: SAMPLE_AFTER_SNAP,
      beforeTriage: preModalEscapableTriage,
      afterTriage: SAMPLE_AFTER_TRIAGE,
      beforePersona: {
        ...createInitialPersonaSession('maya'),
        status: 'blocked',
        steps: [
          {
            ...fakeSteps[0],
            action: 'ESCAPE',
            modal_trap_detected: true,
          },
        ],
      },
      afterPersona: { ...createInitialPersonaSession('maya'), status: 'goal_reached' },
    });
    expect(trapProvenByPersona.beforeTrap).toBe(true);
    expect(trapProvenByPersona.beforeFocusChoice).toBe('trapped');
    expect(trapProvenByPersona.afterFocusChoice).toBe('escapable');
    expect(trapProvenByPersona.resolved).toBe(true);
  });

  it('extracts retryAfterSeconds from 429 remediation responses', async () => {
    const quotaFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      headers: new Headers({ 'retry-after': '20' }),
      json: async () => ({
        error: 'Gemini quota exceeded',
        code: 'gemini_quota_exceeded',
        retry_after_seconds: 20,
      }),
    });

    await expect(
      requestRemediation(
        {
          original_html: '<html><body><button>X</button></body></html>',
          user_goal: 'Fix',
          persona_id: 'maya',
          deep_repair: false,
          probe: SAMPLE_BEFORE_SNAP,
          triage_summary: null,
          failed_trace: [],
        },
        quotaFetch as unknown as typeof fetch
      )
    ).rejects.toMatchObject({
      name: 'RemediateApiError',
      status: 429,
      code: 'gemini_quota_exceeded',
      retryAfterSeconds: 20,
    });
  });
});
