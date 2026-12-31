import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { createInitialPersonaSession } from '../api/personaClient';
import { computeVerificationSummary } from '../api/remediateClient';
import { TriageApiError } from '../api/triageClient';
import type {
  ProbeSnapshot,
  QuickDemoState,
  RemediateResponse,
  TriageResponse,
} from '../types/contracts';
import {
  createInitialQuickDemoState,
  runClosedLoopDemoSequence,
} from './demoOrchestrator';
import { renderQuickDemoPanelMarkup } from './QuickDemoPanel';

const BEFORE_SNAP: ProbeSnapshot = {
  viewport_mode: 'desktop',
  viewport_width: 1024,
  viewport_height: 430,
  active_node_id: 'bz-8',
  modal_trap_detected: true,
  nodes: [],
  defects: [
    { kind: 'focus_trap', severity: 'critical', node_id: 'bz-8', detail: 'Trapped modal' },
    { kind: 'unlabeled_control', severity: 'high', node_id: 'bz-9', detail: 'Unlabeled close button' },
  ],
  visible_copy_sample: 'Pursuant to Municipal Ordinance 44-B',
};

const AFTER_SNAP: ProbeSnapshot = {
  viewport_mode: 'desktop',
  viewport_width: 1024,
  viewport_height: 430,
  active_node_id: 'bz-2',
  modal_trap_detected: false,
  nodes: [],
  defects: [],
  visible_copy_sample: 'Apply for Housing & Utility Help',
};

const BEFORE_TRIAGE: TriageResponse = {
  model: 'gemini-decision-2',
  latency_ms: 175,
  input_tokens: 340,
  output_tokens: 0,
  answers: {
    focus_escapability: {
      type: 'choice',
      choice: 'trapped',
      confidence: 0.97,
      probabilities: { trapped: 0.97, escapable: 0.03 },
    },
    visual_clipping: { type: 'score', score: 1.6, confidence: 0.85, probabilities: { '0': 0.02, '1': 0.36, '2': 0.62 } },
    screen_reader_clarity: { type: 'score', score: 1.85, confidence: 0.92, probabilities: { '0': 0.01, '1': 0.13, '2': 0.86 } },
    plain_language_clarity: { type: 'score', score: 1.7, confidence: 0.82, probabilities: { '0': 0.02, '1': 0.26, '2': 0.72 } },
  },
};

const AFTER_TRIAGE: TriageResponse = {
  model: 'gemini-decision-2',
  latency_ms: 155,
  input_tokens: 310,
  output_tokens: 0,
  answers: {
    focus_escapability: {
      type: 'choice',
      choice: 'escapable',
      confidence: 0.99,
      probabilities: { trapped: 0.01, escapable: 0.99 },
    },
    visual_clipping: { type: 'score', score: 0.05, confidence: 0.95, probabilities: { '0': 0.95, '1': 0.05, '2': 0.0 } },
    screen_reader_clarity: { type: 'score', score: 0.04, confidence: 0.96, probabilities: { '0': 0.96, '1': 0.04, '2': 0.0 } },
    plain_language_clarity: { type: 'score', score: 0.06, confidence: 0.94, probabilities: { '0': 0.94, '1': 0.06, '2': 0.0 } },
  },
};

const SAMPLE_REMEDIATION: RemediateResponse = {
  model_used: 'gemini-4-neon',
  escalated: true,
  escalation_reason: 'Compound trap detected',
  latency_ms: 2400,
  patched_html: '<!doctype html><html><body><main>Fixed</main></body></html>',
  change_summary: 'Resolved keyboard focus trap and labeled close button.',
  fixes_applied: ['Escape closes modal', 'Labeled icon close button'],
  unified_diff: '--- a/target.html\n+++ b/target.html\n@@ -1,1 +1,1 @@\n-old\n+new\n',
  diff_stats: { additions: 1, deletions: 1, hunks: 1 },
  usage: {
    total_tokens: 1300,
    total_input_tokens: 800,
    total_cached_tokens: 0,
    total_output_tokens: 500,
    total_thought_tokens: 120,
  },
};

describe('Quick-Demo Closed-Loop Orchestrator & Panel', () => {
  it('executes all 6 stages in exact order and produces a verified closed-loop pass', async () => {
    const callOrder: string[] = [];
    const snapshots: QuickDemoState[] = [];
    let clock = 1000;
    const nowMs = () => {
      clock += 250;
      return clock;
    };

    const beforePersona = {
      ...createInitialPersonaSession('maya', 6),
      status: 'blocked' as const,
      current_step: 2,
      final_barrier_summary: 'Modal traps keyboard focus',
    };
    const afterPersona = {
      ...createInitialPersonaSession('maya', 6),
      status: 'goal_reached' as const,
      current_step: 2,
    };
    const verification = computeVerificationSummary({
      beforeSnap: BEFORE_SNAP,
      afterSnap: AFTER_SNAP,
      beforeTriage: BEFORE_TRIAGE,
      afterTriage: AFTER_TRIAGE,
      beforePersona,
      afterPersona,
    });

    const controller = new AbortController();
    const finalState = await runClosedLoopDemoSequence({
      targetTitle: 'Municipal Housing & Utility Assistance Portal',
      personaName: 'Maya',
      signal: controller.signal,
      nowMs,
      onStateChange: (s) => snapshots.push(s),
      runProbeBefore: async () => {
        callOrder.push('probe');
        return BEFORE_SNAP;
      },
      runTriageBefore: async () => {
        callOrder.push('triage');
        return BEFORE_TRIAGE;
      },
      runPersonaBefore: async () => {
        callOrder.push('persona_before');
        return beforePersona;
      },
      runTtsProofBefore: async () => {
        callOrder.push('tts_before');
        return { ok: true, cacheStatus: 'MISS', detail: 'Played WAV (MISS)' };
      },
      runPatchAndMount: async () => {
        callOrder.push('patch');
        return { remediation: SAMPLE_REMEDIATION, afterSnapshot: AFTER_SNAP };
      },
      runVerifyAfter: async () => {
        callOrder.push('verify');
        return { afterTriage: AFTER_TRIAGE, afterPersona, verification };
      },
    });

    expect(callOrder).toEqual([
      'probe',
      'triage',
      'persona_before',
      'tts_before',
      'patch',
      'verify',
    ]);
    expect(finalState.phase).toBe('completed');
    expect(finalState.stages.every((s) => s.status === 'done')).toBe(true);
    expect(finalState.summaryMetrics).toMatchObject({
      beforeDefects: 2,
      afterDefects: 0,
      beforeFocus: 'trapped',
      afterFocus: 'escapable',
      beforePersona: 'blocked',
      afterPersona: 'goal_reached',
      modelUsed: 'gemini-4-neon',
      escalated: true,
      ttsReady: true,
    });
    expect(finalState.totalElapsedMs).toBeGreaterThan(0);
    expect(snapshots.length).toBeGreaterThanOrEqual(7);
  });

  it('continues smoothly to Patch and Re-Verify when browser blocks TTS autoplay', async () => {
    const controller = new AbortController();
    const afterPersona = {
      ...createInitialPersonaSession('maya', 6),
      status: 'goal_reached' as const,
      current_step: 1,
    };
    const verification = computeVerificationSummary({
      beforeSnap: BEFORE_SNAP,
      afterSnap: AFTER_SNAP,
      beforeTriage: BEFORE_TRIAGE,
      afterTriage: AFTER_TRIAGE,
      beforePersona: { ...createInitialPersonaSession('maya', 6), status: 'blocked' },
      afterPersona,
    });

    const finalState = await runClosedLoopDemoSequence({
      targetTitle: 'Civic Portal',
      personaName: 'Maya',
      signal: controller.signal,
      onStateChange: () => {},
      runProbeBefore: async () => BEFORE_SNAP,
      runTriageBefore: async () => BEFORE_TRIAGE,
      runPersonaBefore: async () => ({
        ...createInitialPersonaSession('maya', 6),
        status: 'blocked',
        current_step: 2,
      }),
      runTtsProofBefore: async () => ({
        ok: true,
        autoplayBlocked: true,
        cacheStatus: 'HIT',
        detail: 'WAV ready (HIT) · click Play to hear',
      }),
      runPatchAndMount: async () => ({
        remediation: SAMPLE_REMEDIATION,
        afterSnapshot: AFTER_SNAP,
      }),
      runVerifyAfter: async () => ({
        afterTriage: AFTER_TRIAGE,
        afterPersona,
        verification,
      }),
    });

    expect(finalState.phase).toBe('completed');
    const ttsStage = finalState.stages.find((s) => s.id === 'tts_before');
    expect(ttsStage?.status).toBe('warning');
    expect(finalState.summaryMetrics.ttsReady).toBe(true);
  });

  it('halts cleanly on AbortController cancellation without executing subsequent stages', async () => {
    const controller = new AbortController();
    const patchSpy = vi.fn();
    const verifySpy = vi.fn();

    const finalState = await runClosedLoopDemoSequence({
      targetTitle: 'Transit Kiosk',
      personaName: 'Arthur',
      signal: controller.signal,
      onStateChange: () => {},
      runProbeBefore: async () => BEFORE_SNAP,
      runTriageBefore: async () => BEFORE_TRIAGE,
      runPersonaBefore: async () => {
        controller.abort();
        return { ...createInitialPersonaSession('arthur', 6), status: 'stopped', current_step: 1 };
      },
      runTtsProofBefore: async () => ({ ok: true, detail: 'should not run' }),
      runPatchAndMount: patchSpy,
      runVerifyAfter: verifySpy,
    });

    expect(finalState.phase).toBe('cancelled');
    expect(patchSpy).not.toHaveBeenCalled();
    expect(verifySpy).not.toHaveBeenCalled();
  });

  it('surfaces a structured graceful quota notice when HTTP 429 occurs mid-demo', async () => {
    const controller = new AbortController();
    const personaSpy = vi.fn();

    const finalState = await runClosedLoopDemoSequence({
      targetTitle: 'Shift Roster',
      personaName: 'Amina',
      signal: controller.signal,
      onStateChange: () => {},
      runProbeBefore: async () => BEFORE_SNAP,
      runTriageBefore: async () => {
        throw new TriageApiError(
          'Rate limit exceeded for this IP; please wait a moment and try again.',
          429,
          'rate_limited',
          15
        );
      },
      runPersonaBefore: personaSpy,
      runTtsProofBefore: async () => ({ ok: true, detail: '' }),
      runPatchAndMount: async () => ({
        remediation: SAMPLE_REMEDIATION,
        afterSnapshot: AFTER_SNAP,
      }),
      runVerifyAfter: async () => {
        throw new Error('should not run');
      },
    });

    expect(finalState.phase).toBe('error');
    expect(finalState.failedStageId).toBe('triage');
    expect(finalState.errorNotice?.kind).toBe('quota');
    expect(finalState.errorNotice?.retryable).toBe(true);
    expect(finalState.errorNotice?.retryAfterSeconds).toBe(15);
    expect(personaSpy).not.toHaveBeenCalled();
  });

  it('renders unmistakable 1-click CTA on initial load, 6 progress stages, and graceful banners', () => {
    const idleHtml = renderQuickDemoPanelMarkup({
      demo: createInitialQuickDemoState(),
      activeTargetTitle: 'Municipal Housing & Utility Assistance Portal',
      selectedPersonaLabel: 'Maya (Keyboard-Only · ARIA)',
      canRunDemo: true,
      geminiKeyConfigured: false,
      globalNotice: null,
    });

    const dom = new JSDOM(idleHtml);
    const doc = dom.window.document;
    const ctaBtn = doc.querySelector<HTMLButtonElement>('#run-full-demo-btn');
    expect(ctaBtn).not.toBeNull();
    expect(ctaBtn?.textContent).toContain('Run Full Closed-Loop Demo');
    expect(ctaBtn?.disabled).toBe(false);
    expect(doc.querySelectorAll('[data-demo-stage]')).toHaveLength(6);
    expect(idleHtml).toContain('LOCAL PROBE MODE');

    const errorDemo: QuickDemoState = {
      ...createInitialQuickDemoState(),
      phase: 'error',
      failedStageId: 'triage',
      errorNotice: {
        kind: 'quota',
        title: 'Per-IP Rate Limit Reached (HTTP 429)',
        message: 'Rate limit exceeded',
        suggestion: 'Wait 15s and click Retry.',
        retryable: true,
        retryAfterSeconds: 15,
        sourceStage: 'Decision-2 Triage',
      },
    };
    const errHtml = renderQuickDemoPanelMarkup({
      demo: errorDemo,
      activeTargetTitle: 'Civic Portal',
      selectedPersonaLabel: 'Maya',
      canRunDemo: true,
      geminiKeyConfigured: true,
      globalNotice: null,
    });
    expect(errHtml).toContain('Per-IP Rate Limit Reached (HTTP 429)');
    expect(errHtml).toContain('id="retry-demo-notice-btn"');
    expect(errHtml).toContain('id="dismiss-resilience-btn"');
  });
});
