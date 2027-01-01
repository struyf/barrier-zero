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
import { StudioApp } from './StudioApp';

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
  it('executes all 5 non-blocking stages in exact order without blocking on TTS and produces a verified pass', async () => {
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
      'patch',
      'verify',
    ]);
    expect(finalState.phase).toBe('completed');
    expect(finalState.stages).toHaveLength(5);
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
      resolved: true,
    });
    expect(finalState.totalElapsedMs).toBeGreaterThan(0);
    expect(snapshots.length).toBeGreaterThanOrEqual(6);
  });

  it('never shows green Fixed & Verified badge when verification is partial', async () => {
    const controller = new AbortController();
    const blockedAfterPersona = {
      ...createInitialPersonaSession('maya', 6),
      status: 'blocked' as const,
      current_step: 2,
      final_barrier_summary: 'Still blocked',
    };
    const partialVerification = computeVerificationSummary({
      beforeSnap: BEFORE_SNAP,
      afterSnap: AFTER_SNAP,
      beforeTriage: BEFORE_TRIAGE,
      afterTriage: AFTER_TRIAGE,
      beforePersona: { ...createInitialPersonaSession('maya', 6), status: 'blocked' },
      afterPersona: blockedAfterPersona,
    });
    expect(partialVerification.resolved).toBe(false);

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
      runPatchAndMount: async () => ({
        remediation: SAMPLE_REMEDIATION,
        afterSnapshot: AFTER_SNAP,
      }),
      runVerifyAfter: async () => ({
        afterTriage: AFTER_TRIAGE,
        afterPersona: blockedAfterPersona,
        verification: partialVerification,
      }),
    });

    expect(finalState.phase).toBe('completed');
    expect(finalState.summaryMetrics.resolved).toBe(false);

    const partialHtml = renderQuickDemoPanelMarkup({
      demo: finalState,
      activeTargetTitle: 'Civic Portal',
      selectedPersonaLabel: 'Maya',
      canRunDemo: true,
      geminiKeyConfigured: true,
      globalNotice: null,
      hasMountedAfterPatch: true,
    });
    expect(partialHtml).toContain('Partial Fix');
    expect(partialHtml).toContain('is-partial');
    expect(partialHtml).not.toContain('Fixed &amp; Verified');
    expect(partialHtml).toContain('Hear Blind User (Before)');
    expect(partialHtml).toContain('Hear Blind User (After)');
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

  it('collapses status bar when idle and renders compact 1-line progress bar and graceful error banners', () => {
    const cleanIdleHtml = renderQuickDemoPanelMarkup({
      demo: createInitialQuickDemoState(),
      activeTargetTitle: 'Municipal Housing & Utility Assistance Portal',
      selectedPersonaLabel: 'Maya (Keyboard-Only · ARIA)',
      canRunDemo: true,
      geminiKeyConfigured: true,
      globalNotice: null,
    });
    expect(cleanIdleHtml.trim()).toBe('');

    const localProbeIdleHtml = renderQuickDemoPanelMarkup({
      demo: createInitialQuickDemoState(),
      activeTargetTitle: 'Municipal Housing & Utility Assistance Portal',
      selectedPersonaLabel: 'Maya (Keyboard-Only · ARIA)',
      canRunDemo: true,
      geminiKeyConfigured: false,
      globalNotice: null,
    });
    expect(localProbeIdleHtml).toContain('LOCAL PROBE MODE');

    const runningDemo: QuickDemoState = {
      ...createInitialQuickDemoState(),
      phase: 'running',
      activeStageId: 'triage',
    };
    const runningHtml = renderQuickDemoPanelMarkup({
      demo: runningDemo,
      activeTargetTitle: 'Civic Portal',
      selectedPersonaLabel: 'Maya',
      canRunDemo: true,
      geminiKeyConfigured: true,
      globalNotice: null,
    });
    const runDom = new JSDOM(runningHtml);
    expect(runDom.window.document.querySelectorAll('[data-demo-stage]')).toHaveLength(5);
    expect(runDom.window.document.querySelector('#stop-full-demo-inline-btn')).not.toBeNull();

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

  it('renders Stage-First layout: slim topbar with Simulate & Fix, dual stage first, and 3-tab bottom drawer', () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/',
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    try {
      const root = dom.window.document.getElementById('root')!;
      const app = new StudioApp(root);
      // Invoke private renderShell via bracket access to verify DOM structure without network calls
      (app as unknown as { renderShell: () => void }).renderShell();
      (app as unknown as { wireControls: () => void }).wireControls();

      const header = root.querySelector('header.studio-topbar');
      expect(header).not.toBeNull();
      const skipLink = root.querySelector<HTMLAnchorElement>('a.skip-link');
      expect(skipLink).not.toBeNull();
      expect(skipLink?.getAttribute('href')).toBe('#studio-main');
      expect(skipLink?.textContent?.trim()).toBe('Skip to main workspace');
      expect(root.querySelector('main#studio-main.studio-main')).not.toBeNull();
      const headerText = header?.textContent ?? '';
      expect(headerText).toContain('BarrierZero');
      expect(headerText).toContain('URL / HTML');
      expect(headerText).toContain('Desktop');
      expect(headerText).toContain('360px');
      expect(headerText).toContain('200% Zoom');
      expect(headerText).toContain('+35% i18n');
      expect(headerText).toContain('Simulate & Fix');

      // Ensure hackathon meta-jargon is absent from the main header
      expect(headerText).not.toContain('1-Click Judge Experience');
      expect(headerText).not.toContain('<20s Proof');
      expect(headerText).not.toContain('0 output tokens');
      expect(headerText).not.toContain('DOM Physics Probe');

      // 3-second clarity strip directly beneath slim topbar with above-the-fold personas
      const clarityStrip = root.querySelector('#clarity-strip');
      expect(clarityStrip?.querySelector('.clarity-strip-text')?.textContent?.trim()).toBe(
        'AI tests your website as a blind, low-vision, or non-native user — then patches the code live.'
      );
      const clarityPills = Array.from(
        root.querySelectorAll<HTMLButtonElement>('[data-clarity-persona-id]')
      ).map((btn) => btn.textContent?.trim());
      expect(clarityPills).toEqual([
        'Maya · Blind/Keyboard',
        'Arthur · 200% Zoom',
        'Amina · +35% Language',
      ]);

      // Invite-to-action After preview card is visible before a run with "Why a 96/100 linter fails here"
      const afterPreviewCard = root.querySelector('#after-preview-card');
      expect(afterPreviewCard).not.toBeNull();
      expect(afterPreviewCard?.textContent).toContain('Why a 96/100 linter fails here');
      expect(afterPreviewCard?.textContent).toContain('1. Simulate:');
      expect(afterPreviewCard?.textContent).toContain('Maya tries the left page and hits real barriers');
      expect(afterPreviewCard?.textContent).toContain('2. Patch:');
      expect(afterPreviewCard?.textContent).toContain('Gemini rewrites HTML, CSS, ARIA & plain language');
      expect(afterPreviewCard?.textContent).toContain('3. Verify:');
      expect(afterPreviewCard?.textContent).toContain('The fixed page mounts here and re-tests to 0 defects');
      const afterPreviewCta = root.querySelector<HTMLButtonElement>('#after-preview-cta-btn')!;
      expect(afterPreviewCta.textContent?.trim()).toContain('Run Maya on Civic Portal');
      // Secondary outline trigger in After preview card; topbar Simulate & Fix is the single primary CTA
      expect(afterPreviewCta.classList.contains('btn-primary-cta')).toBe(false);
      expect(afterPreviewCta.classList.contains('after-preview-cta')).toBe(true);

      // Primary CTA button exists in topbar as the single primary button
      const ctaBtn = header?.querySelector<HTMLButtonElement>('#run-full-demo-btn');
      expect(ctaBtn).not.toBeNull();
      expect(root.querySelectorAll('.btn-primary-cta')).toHaveLength(1);

      // Default overlaysEnabled is false on initial load ("Looks Fine?" first impression), manual toggle works
      expect(app.isOverlaysEnabled()).toBe(false);
      const overlayBtn = root.querySelector<HTMLButtonElement>('#toggle-overlays-btn')!;
      expect(overlayBtn.getAttribute('aria-pressed')).toBe('false');
      expect(overlayBtn.textContent?.trim()).toBe('Overlays: Off');
      overlayBtn.click();
      expect(app.isOverlaysEnabled()).toBe(true);
      expect(overlayBtn.getAttribute('aria-pressed')).toBe('true');
      expect(overlayBtn.textContent?.trim()).toBe('Overlays: On');
      overlayBtn.click();
      expect(app.isOverlaysEnabled()).toBe(false);
      expect(overlayBtn.getAttribute('aria-pressed')).toBe('false');
      expect(overlayBtn.textContent?.trim()).toBe('Overlays: Off');

      // Before stage header displays crisp green Static Linter score pill alongside muted/amber hidden barriers pill
      const nineBarrierSnap: ProbeSnapshot = {
        ...BEFORE_SNAP,
        defects: Array.from({ length: 9 }, (_, idx) => ({
          kind: 'small_touch_target' as const,
          severity: 'medium' as const,
          node_id: `bz-${idx + 1}`,
          detail: `Barrier ${idx + 1}`,
        })),
      };
      (
        app as unknown as {
          renderStageTelemetry: (slot: 'before' | 'after', snap: ProbeSnapshot) => void;
        }
      ).renderStageTelemetry('before', nineBarrierSnap);
      const beforeMeta = root.querySelector('#meta-before')!;
      const linterPill = beforeMeta.querySelector('.linter-score-pill')!;
      const barrierPill = beforeMeta.querySelector('.hidden-barriers-pill')!;
      expect(linterPill.textContent?.trim()).toBe('Static Linter: 96/100 ✓');
      expect(linterPill.classList.contains('clean')).toBe(true);
      expect(barrierPill.textContent?.trim()).toBe('9 hidden barriers');
      expect(barrierPill.classList.contains('warn')).toBe(true);

      // Both Before and After stage headers use matching two-row .stage-card-header layout with viewport dimensions in Row 1
      const beforeHeader = root.querySelector('[data-stage-header="before"]')!;
      const afterHeader = root.querySelector('[data-stage-header="after"]')!;
      expect(beforeHeader.classList.contains('stage-card-header')).toBe(true);
      expect(afterHeader.classList.contains('stage-card-header')).toBe(true);
      expect(beforeHeader.querySelectorAll('.stage-header-row')).toHaveLength(2);
      expect(afterHeader.querySelectorAll('.stage-header-row')).toHaveLength(2);
      expect(root.querySelector('#stage-viewport-size-before')?.textContent?.trim()).toBe('1024×430');

      // Side-by-side Before and After iframes appear before the 3-tab bottom drawer,
      // and live caption slot sits right above the split stage
      const main = root.querySelector('main.studio-main')!;
      const children = Array.from(main.children);
      const captionIdx = children.findIndex((el) => el.id === 'live-caption-slot');
      const stageIdx = children.findIndex((el) => el.classList.contains('split-stage-grid'));
      const drawerIdx = children.findIndex((el) => el.classList.contains('workbench-drawer'));
      expect(captionIdx).toBeGreaterThanOrEqual(0);
      expect(stageIdx).toBeGreaterThan(captionIdx);
      expect(drawerIdx).toBeGreaterThan(stageIdx);
      expect(root.querySelector('#iframe-before')).not.toBeNull();
      expect(root.querySelector('#iframe-after')).not.toBeNull();

      // Manual debug controls are hidden by default and toggle cleanly via "Manual Controls"
      const manualBars = Array.from(root.querySelectorAll<HTMLElement>('[data-manual-controls-bar]'));
      expect(manualBars).toHaveLength(2);
      expect(manualBars.every((bar) => bar.hidden)).toBe(true);
      const manualToggleBtn = root.querySelector<HTMLButtonElement>('#toggle-manual-controls-btn');
      expect(manualToggleBtn?.textContent?.trim()).toBe('Manual Controls');
      manualToggleBtn?.click();
      expect(manualBars.every((bar) => !bar.hidden)).toBe(true);
      manualToggleBtn?.click();
      expect(manualBars.every((bar) => bar.hidden)).toBe(true);

      // Lower panels omit raw API jargon
      const lowerText = root.querySelector('#workbench-drawer')?.textContent ?? '';
      expect(lowerText).not.toContain('store: true');
      expect(lowerText).not.toContain('previous_interaction_id');
      expect(lowerText).not.toContain('SHA-256 WAV Cache');

      // Unpatched After placeholder telemetry displays "Waiting for patch" instead of "0 defects"
      const placeholderSnap: ProbeSnapshot = {
        viewport_mode: 'desktop',
        viewport_width: 600,
        viewport_height: 540,
        active_node_id: null,
        modal_trap_detected: false,
        nodes: [],
        defects: [],
        visible_copy_sample:
          'After · Waiting for Patch Click Simulate & Fix to generate and verify the repaired page here.',
      };
      (
        app as unknown as {
          renderStageTelemetry: (slot: 'before' | 'after', snap: ProbeSnapshot) => void;
        }
      ).renderStageTelemetry('after', placeholderSnap);
      const afterMetaText = root.querySelector('#meta-after')?.textContent ?? '';
      expect(afterMetaText).toContain('Waiting for patch');
      expect(afterMetaText).not.toContain('0 defects');

      // 3-tab bottom drawer switches cleanly between Agent & Audio, Rubric Scores, and Code Diff
      const drawerTabs = Array.from(
        root.querySelectorAll<HTMLButtonElement>('[data-drawer-tab]')
      ).map((b) => b.textContent?.trim());
      expect(drawerTabs).toEqual(['Agent & Audio', 'Rubric Scores', 'Code Diff']);

      expect(app.getActiveDrawerTab()).toBe('agent');
      expect(root.querySelector<HTMLElement>('#drawer-panel-agent')?.hidden).toBe(false);
      expect(root.querySelector<HTMLElement>('#drawer-panel-rubrics')?.hidden).toBe(true);
      expect(root.querySelector<HTMLElement>('#drawer-panel-diff')?.hidden).toBe(true);

      root.querySelector<HTMLButtonElement>('#drawer-tab-rubrics')?.click();
      expect(app.getActiveDrawerTab()).toBe('rubrics');
      expect(root.querySelector<HTMLElement>('#drawer-panel-rubrics')?.hidden).toBe(false);
      expect(root.querySelector<HTMLElement>('#drawer-panel-agent')?.hidden).toBe(true);

      root.querySelector<HTMLButtonElement>('#drawer-tab-diff')?.click();
      expect(app.getActiveDrawerTab()).toBe('diff');
      expect(root.querySelector<HTMLElement>('#drawer-panel-diff')?.hidden).toBe(false);

      // URL / HTML modal opens and contains both URL loader and Custom HTML editor
      root.querySelector<HTMLButtonElement>('#open-custom-drawer-btn')?.click();
      expect(root.querySelector<HTMLElement>('#custom-html-drawer')?.hidden).toBe(false);
      expect(root.querySelector('#url-loader-form')).not.toBeNull();
      expect(root.querySelector('#custom-html-textarea')).not.toBeNull();

      app.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      dom.window.close();
    }
  });

  it('shows immediate spinner loading feedback in top bar, audio panel, and live caption banner when clicking Hear Blind User, then transitions to playing', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/',
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const prevAudio = globalThis.Audio;
    const prevCreateObjectUrl = URL.createObjectURL;
    const prevRevokeObjectUrl = URL.revokeObjectURL;

    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    let resolveTtsFetch!: (resp: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveTtsFetch = resolve;
        })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const audioMockInstances: Array<{
      play: ReturnType<typeof vi.fn>;
      pause: ReturnType<typeof vi.fn>;
      onended: (() => void) | null;
      onerror: (() => void) | null;
      src: string;
      currentTime: number;
    }> = [];
    class MockAudio {
      src = '';
      currentTime = 0;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = vi.fn(() => Promise.resolve());
      pause = vi.fn();
      constructor() {
        audioMockInstances.push(this);
      }
    }
    globalThis.Audio = MockAudio as unknown as typeof Audio;
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/mock-tts-wav');
    URL.revokeObjectURL = vi.fn();

    try {
      const root = dom.window.document.getElementById('root')!;
      const app = new StudioApp(root);
      (app as unknown as { renderShell: () => void }).renderShell();
      (app as unknown as { wireControls: () => void }).wireControls();

      // Put demo into completed state so top status bar Hear Blind User buttons are visible
      const completedDemo: QuickDemoState = {
        ...createInitialQuickDemoState(),
        phase: 'completed',
        proofHeadline: 'Resolved 2 → 0 defects',
        totalElapsedMs: 5200,
        summaryMetrics: {
          ...createInitialQuickDemoState().summaryMetrics,
          resolved: true,
        },
      };
      (app as unknown as { quickDemoState: QuickDemoState }).quickDemoState = completedDemo;
      (app as unknown as { afterIsPlaceholder: boolean }).afterIsPlaceholder = false;
      (app as unknown as { renderQuickDemoPanel: () => void }).renderQuickDemoPanel();
      (app as unknown as { renderTtsPanel: () => void }).renderTtsPanel();

      const topBeforeBtn = root.querySelector<HTMLButtonElement>('#demo-hear-before-btn')!;
      expect(topBeforeBtn.textContent).toContain('Hear Blind User (Before)');

      // Click Hear Blind User (Before) in top status bar
      topBeforeBtn.click();

      // Immediately synchronously transitions to loading state before fetch resolves
      const topBtnLoading = root.querySelector<HTMLButtonElement>('#demo-hear-before-btn')!;
      const panelBtnLoading = root.querySelector<HTMLButtonElement>('#tts-play-before-btn')!;
      const liveCaptionLoading = root.querySelector<HTMLElement>('#live-caption-banner')!;

      expect(topBtnLoading.textContent).toContain('Generating voice...');
      expect(topBtnLoading.querySelector('.bz-spinner')).not.toBeNull();
      expect(topBtnLoading.disabled).toBe(true);

      expect(panelBtnLoading.textContent).toContain('Generating voice...');
      expect(panelBtnLoading.querySelector('.bz-spinner')).not.toBeNull();
      expect(panelBtnLoading.disabled).toBe(true);

      expect(liveCaptionLoading).not.toBeNull();
      expect(liveCaptionLoading.classList.contains('is-loading')).toBe(true);
      expect(liveCaptionLoading.textContent).toContain('Generating screen-reader audio (~3s)...');
      expect(liveCaptionLoading.querySelector('.bz-spinner')).not.toBeNull();

      // Resolve TTS response with fake WAV
      const fakeWav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]);
      resolveTtsFetch({
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'audio/wav',
          'x-tts-cache': 'MISS',
          'x-tts-voice': 'Kore',
          'x-tts-chars': '48',
          'x-tts-key': '1234567890abcdef',
        }),
        arrayBuffer: async () => fakeWav.buffer,
      } as unknown as Response);

      // Wait for async microtasks to transition into playing state
      await new Promise((r) => setTimeout(r, 15));

      const topBtnPlaying = root.querySelector<HTMLButtonElement>('#demo-hear-before-btn')!;
      const liveCaptionPlaying = root.querySelector<HTMLElement>('#live-caption-banner')!;
      const stopBtn = root.querySelector<HTMLButtonElement>('#live-caption-stop-btn')!;

      expect(topBtnPlaying.textContent).toContain('Stop');
      expect(liveCaptionPlaying.classList.contains('is-playing')).toBe(true);
      expect(liveCaptionPlaying.textContent).not.toContain('Generating screen-reader audio (~3s)...');
      expect(stopBtn.textContent).toContain('Stop');
      expect(audioMockInstances).toHaveLength(1);
      expect(audioMockInstances[0].play).toHaveBeenCalledTimes(1);

      // Clicking Stop dismisses live caption banner and restores button
      stopBtn.click();
      expect(root.querySelector('#live-caption-banner')).toBeNull();
      expect(root.querySelector('#demo-hear-before-btn')?.textContent).toContain(
        'Hear Blind User (Before)'
      );

      app.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
      globalThis.Audio = prevAudio;
      URL.createObjectURL = prevCreateObjectUrl;
      URL.revokeObjectURL = prevRevokeObjectUrl;
      dom.window.close();
    }
  });

  it('syncs above-the-fold clarity personas with bottom panel, triggers Simulate & Fix from After preview CTA, and renders live thought pills on active viewport', () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/',
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    try {
      const root = dom.window.document.getElementById('root')!;
      const app = new StudioApp(root);
      (app as unknown as { renderShell: () => void }).renderShell();
      (app as unknown as { wireControls: () => void }).wireControls();

      // 1. Clicking Arthur in the top clarity strip syncs the bottom persona panel and After preview card
      const arthurTopPill = root.querySelector<HTMLButtonElement>(
        '[data-clarity-persona-id="arthur"]'
      )!;
      arthurTopPill.click();
      expect(arthurTopPill.getAttribute('aria-pressed')).toBe('true');
      expect(
        root
          .querySelector<HTMLButtonElement>('[data-persona-id="arthur"]')
          ?.getAttribute('aria-pressed')
      ).toBe('true');
      expect(root.querySelector('#after-preview-card')?.textContent).toContain(
        'Arthur tries the left page and hits real barriers'
      );
      expect(root.querySelector('#after-preview-cta-btn')?.textContent).toContain(
        'Run Arthur on Civic Portal'
      );

      // Clicking Amina in the bottom persona panel syncs back up to the top clarity strip
      const aminaBottomCard = root.querySelector<HTMLButtonElement>('[data-persona-id="amina"]')!;
      aminaBottomCard.click();
      expect(
        root
          .querySelector<HTMLButtonElement>('[data-clarity-persona-id="amina"]')
          ?.getAttribute('aria-pressed')
      ).toBe('true');
      expect(root.querySelector('#after-preview-cta-btn')?.textContent).toContain(
        'Run Amina on Civic Portal'
      );

      // 2. Clicking the inline CTA button in the After preview card triggers runFullClosedLoopDemo
      const demoSpy = vi
        .spyOn(app, 'runFullClosedLoopDemo')
        .mockResolvedValue(createInitialQuickDemoState());
      root.querySelector<HTMLButtonElement>('#after-preview-cta-btn')!.click();
      expect(demoSpy).toHaveBeenCalledTimes(1);

      // 3. Thought pills are hidden when idle
      const beforePill = root.querySelector<HTMLElement>('#thought-pill-before')!;
      const afterPill = root.querySelector<HTMLElement>('#thought-pill-after')!;
      expect(beforePill.hidden).toBe(true);
      expect(afterPill.hidden).toBe(true);

      // 4. While Before persona is running, floating dark pill appears on Before viewport with step & persona_thought
      (
        app as unknown as {
          personaState: Record<'before' | 'after', ReturnType<typeof createInitialPersonaSession>>;
        }
      ).personaState.before = {
        ...createInitialPersonaSession('amina', 6),
        status: 'running',
        current_step: 2,
        steps: [
          {
            step_index: 2,
            max_steps: 6,
            timestamp: '22:00:00',
            slot: 'before',
            persona_id: 'amina',
            interaction_id: 'v1_turn_2',
            previous_interaction_id: 'v1_turn_1',
            model: 'gemini-helium',
            latency_ms: 280,
            action: 'ESCAPE',
            target_node_id: null,
            persona_thought: 'Pressing Escape to close the modal so I can reach the submit button.',
            spoken_screen_reader: 'Dialog open.',
            barrier_summary: null,
            dom_effect: 'Escape failed',
            previous_node_id: 'bz-3',
            active_node_id: 'bz-3',
            modal_trap_detected: true,
            defect_count: 3,
            usage: {
              total_tokens: 200,
              total_input_tokens: 150,
              total_cached_tokens: 0,
              total_output_tokens: 50,
              total_thought_tokens: 10,
            },
          },
        ],
      };
      (app as unknown as { renderPersonaPanel: () => void }).renderPersonaPanel();

      expect(beforePill.hidden).toBe(false);
      expect(beforePill.textContent).toContain('Amina · Step 2/6');
      expect(beforePill.textContent).toContain(
        'Pressing Escape to close the modal so I can reach the submit button.'
      );
      expect(afterPill.hidden).toBe(true);

      // 5. When Simulate & Fix moves to After verification, thought pill moves to After viewport
      (
        app as unknown as {
          personaState: Record<'before' | 'after', ReturnType<typeof createInitialPersonaSession>>;
        }
      ).personaState.before = {
        ...createInitialPersonaSession('amina', 6),
        status: 'blocked',
        current_step: 2,
      };
      (
        app as unknown as {
          personaState: Record<'before' | 'after', ReturnType<typeof createInitialPersonaSession>>;
        }
      ).personaState.after = {
        ...createInitialPersonaSession('amina', 6),
        status: 'running',
        current_step: 1,
        steps: [
          {
            step_index: 1,
            max_steps: 6,
            timestamp: '22:00:05',
            slot: 'after',
            persona_id: 'amina',
            interaction_id: 'v1_after_1',
            previous_interaction_id: null,
            model: 'gemini-helium',
            latency_ms: 210,
            action: 'TAB',
            target_node_id: null,
            persona_thought: 'Tabbing through the repaired page — every label is clear now.',
            spoken_screen_reader: 'Button, Submit Application.',
            barrier_summary: null,
            dom_effect: 'Focused submit button',
            previous_node_id: null,
            active_node_id: 'bz-5',
            modal_trap_detected: false,
            defect_count: 0,
            usage: {
              total_tokens: 180,
              total_input_tokens: 140,
              total_cached_tokens: 0,
              total_output_tokens: 40,
              total_thought_tokens: 5,
            },
          },
        ],
      };
      (app as unknown as { afterIsPlaceholder: boolean }).afterIsPlaceholder = false;
      (app as unknown as { renderAfterPreviewCard: () => void }).renderAfterPreviewCard();
      (app as unknown as { renderPersonaPanel: () => void }).renderPersonaPanel();

      expect(root.querySelector<HTMLElement>('#after-preview-overlay')?.hidden).toBe(true);
      expect(beforePill.hidden).toBe(true);
      expect(afterPill.hidden).toBe(false);
      expect(afterPill.textContent).toContain('Amina · Step 1/6');
      expect(afterPill.textContent).toContain(
        'Tabbing through the repaired page — every label is clear now.'
      );

      // 6. Once run finishes (goal_reached), both pills hide cleanly
      (
        app as unknown as {
          personaState: Record<'before' | 'after', ReturnType<typeof createInitialPersonaSession>>;
        }
      ).personaState.after.status = 'goal_reached';
      (app as unknown as { renderPersonaPanel: () => void }).renderPersonaPanel();
      expect(beforePill.hidden).toBe(true);
      expect(afterPill.hidden).toBe(true);

      app.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      dom.window.close();
    }
  });

  it('resets viewport mode to target persona recommended viewport and clears stale After state on selectTargetById', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/',
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    try {
      const root = dom.window.document.getElementById('root')!;
      const app = new StudioApp(root);
      (app as unknown as { renderShell: () => void }).renderShell();
      (app as unknown as { wireControls: () => void }).wireControls();

      // Seed the 3 built-in targets and stub iframe mountHtml so selectTargetById runs deterministically in JSDOM
      const mockTargets = [
        {
          id: 'civic-permit',
          title: 'Municipal Housing & Utility Assistance Portal',
          category: 'Civic Services',
          default_persona: 'maya' as const,
          user_goal: 'Submit application cleanly',
          naive_linter_score: 96,
          html: '<!doctype html><html><body><h1>Civic</h1></body></html>',
        },
        {
          id: 'transit-kiosk',
          title: 'Regional Rail & Bus Pass Kiosk',
          category: 'Public Transit',
          default_persona: 'arthur' as const,
          user_goal: 'Confirm regional day pass',
          naive_linter_score: 98,
          html: '<!doctype html><html><body><h1>Transit</h1></body></html>',
        },
        {
          id: 'shift-roster',
          title: 'Workplace Shift & Leave Swap Portal',
          category: 'Workforce Ops',
          default_persona: 'amina' as const,
          user_goal: 'Enable weekend swap and submit shift swap request',
          naive_linter_score: 94,
          html: '<!doctype html><html><body><h1>Shift Roster</h1></body></html>',
        },
      ];
      (app as unknown as { targets: typeof mockTargets }).targets = mockTargets;

      const mountedModes: Array<{ slot: string; mode: string; showOverlays: boolean }> = [];
      const mockBeforeMount = vi.fn(async (_html: string, mode: string, showOverlays: boolean) => {
        mountedModes.push({ slot: 'before', mode, showOverlays });
        return { ...BEFORE_SNAP, viewport_mode: mode as ProbeSnapshot['viewport_mode'] };
      });
      const mockAfterMount = vi.fn(async (_html: string, mode: string, showOverlays: boolean) => {
        mountedModes.push({ slot: 'after', mode, showOverlays });
        return {
          ...AFTER_SNAP,
          viewport_mode: mode as ProbeSnapshot['viewport_mode'],
          visible_copy_sample: 'After · Waiting for Patch',
        };
      });
      (app as unknown as { beforeBridge: { mountHtml: typeof mockBeforeMount } }).beforeBridge.mountHtml =
        mockBeforeMount;
      (app as unknown as { afterBridge: { mountHtml: typeof mockAfterMount } }).afterBridge.mountHtml =
        mockAfterMount;

      // 1. Switch to Transit Kiosk -> resets viewport to zoom_200 (Arthur), clean overlays=false, 98/100 linter pill
      await app.selectTargetById('transit-kiosk');
      expect(app.getViewportMode()).toBe('zoom_200');
      expect(app.isOverlaysEnabled()).toBe(false);
      expect(root.querySelector('#meta-before')?.textContent).toContain('Static Linter: 98/100 ✓');
      expect(root.querySelector('#after-preview-card')?.textContent).toContain(
        'Why a 98/100 linter fails here'
      );
      expect(root.querySelector<HTMLElement>('#frame-before')?.dataset.mode).toBe('zoom_200');
      expect(root.querySelector<HTMLElement>('#frame-after')?.dataset.mode).toBe('zoom_200');
      expect(
        root
          .querySelector<HTMLButtonElement>('[data-vp-mode="zoom_200"]')
          ?.getAttribute('aria-pressed')
      ).toBe('true');

      // Simulate stale remediated After stage, enabled overlays, and Code Diff tab left over from Transit Kiosk
      app.setOverlays(true);
      (app as unknown as { afterIsPlaceholder: boolean }).afterIsPlaceholder = false;
      app.setDrawerTab('diff');
      expect(app.getActiveDrawerTab()).toBe('diff');

      // 2. Switch to Shift Roster -> MUST reset viewport from zoom_200 to i18n_expand_35 (Amina)
      // and clear stale After stage + drawer tab state + reset overlays to false + show 94/100 linter pill
      await app.selectTargetById('shift-roster');
      expect(app.getViewportMode()).toBe('i18n_expand_35');
      expect(app.isOverlaysEnabled()).toBe(false);
      expect(root.querySelector('#meta-before')?.textContent).toContain('Static Linter: 94/100 ✓');
      expect(root.querySelector('#after-preview-card')?.textContent).toContain(
        'Why a 94/100 linter fails here'
      );
      expect(root.querySelector<HTMLElement>('#frame-before')?.dataset.mode).toBe('i18n_expand_35');
      expect(root.querySelector<HTMLElement>('#frame-after')?.dataset.mode).toBe('i18n_expand_35');
      expect(
        root
          .querySelector<HTMLButtonElement>('[data-vp-mode="zoom_200"]')
          ?.getAttribute('aria-pressed')
      ).toBe('false');
      expect(
        root
          .querySelector<HTMLButtonElement>('[data-vp-mode="i18n_expand_35"]')
          ?.getAttribute('aria-pressed')
      ).toBe('true');
      expect(app.hasMountedAfterPatch()).toBe(false);
      expect(app.getActiveDrawerTab()).toBe('agent');
      expect(root.querySelector('#meta-after')?.textContent).toContain('Waiting for patch');
      expect(root.querySelector<HTMLElement>('#after-preview-overlay')?.hidden).toBe(false);
      expect(root.querySelector('#after-preview-cta-btn')?.textContent).toContain(
        'Run Amina on Shift Roster'
      );
      expect(mountedModes.slice(-2)).toEqual([
        { slot: 'before', mode: 'i18n_expand_35', showOverlays: false },
        { slot: 'after', mode: 'i18n_expand_35', showOverlays: false },
      ]);

      // 3. Switch back to Civic Portal -> resets viewport to desktop (Maya)
      await app.selectTargetById('civic-permit');
      expect(app.getViewportMode()).toBe('desktop');
      expect(root.querySelector<HTMLElement>('#frame-before')?.dataset.mode).toBe('desktop');
      expect(
        root
          .querySelector<HTMLButtonElement>('[data-vp-mode="desktop"]')
          ?.getAttribute('aria-pressed')
      ).toBe('true');

      app.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      dom.window.close();
    }
  });

  it('auto-enables overlays when Simulate & Fix or a persona run starts and renders unwrapped 1280px completed status bar', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/',
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    try {
      const root = dom.window.document.getElementById('root')!;
      const app = new StudioApp(root);
      (app as unknown as { renderShell: () => void }).renderShell();
      (app as unknown as { wireControls: () => void }).wireControls();

      expect(app.isOverlaysEnabled()).toBe(false);

      // Stub before snapshot & abort signal so starting persona auto-enables overlays cleanly
      const beforeBridge = (
        app as unknown as {
          beforeBridge: { lastSnapshot: ProbeSnapshot | null; setOverlays: (v: boolean) => void };
        }
      ).beforeBridge;
      const overlaySpy = vi.spyOn(beforeBridge, 'setOverlays');
      beforeBridge.lastSnapshot = BEFORE_SNAP;

      const abortCtrl = new AbortController();
      abortCtrl.abort();
      await app.runPersona('before', { externalSignal: abortCtrl.signal });
      expect(app.isOverlaysEnabled()).toBe(true);
      expect(overlaySpy).toHaveBeenCalledWith(true);
      expect(root.querySelector('#toggle-overlays-btn')?.textContent?.trim()).toBe('Overlays: On');
      expect(root.querySelector('#toggle-overlays-btn')?.getAttribute('aria-pressed')).toBe('true');

      // Reset overlays off, verify runFullClosedLoopDemo also auto-enables overlays
      app.setOverlays(false);
      expect(app.isOverlaysEnabled()).toBe(false);
      const runProbeSpy = vi
        .spyOn(
          (app as unknown as { beforeBridge: { runProbe: () => Promise<ProbeSnapshot> } })
            .beforeBridge,
          'runProbe'
        )
        .mockRejectedValue(new DOMException('Aborted', 'AbortError'));
      await app.runFullClosedLoopDemo();
      expect(app.isOverlaysEnabled()).toBe(true);
      expect(runProbeSpy).toHaveBeenCalled();

      // Verify completed status bar layout prevents 2-line verdict pill wrap and strips redundant headline prefix
      const completedState: QuickDemoState = {
        ...createInitialQuickDemoState(),
        phase: 'completed',
        totalElapsedMs: 47000,
        proofHeadline: 'Verified Resolved · 9 → 0 defects & persona reached goal cleanly',
        summaryMetrics: {
          ...createInitialQuickDemoState().summaryMetrics,
          resolved: true,
        },
      };
      const html = renderQuickDemoPanelMarkup({
        demo: completedState,
        activeTargetTitle: 'Municipal Housing & Utility Assistance Portal',
        selectedPersonaLabel: 'Maya',
        canRunDemo: true,
        geminiKeyConfigured: true,
        globalNotice: null,
        hasMountedAfterPatch: true,
      });
      const barDom = new JSDOM(html);
      const bar = barDom.window.document.querySelector('.stage-status-bar')!;
      const verdictPill = bar.querySelector('.stage-status-verdict')!;
      const summary = bar.querySelector('.stage-status-summary')!;
      expect(bar.classList.contains('is-two-row')).toBe(true);
      expect(bar.querySelector('.stage-status-primary')).not.toBeNull();
      expect(verdictPill.textContent?.trim()).toBe('Fixed & Verified · 47.0s');
      expect(summary.textContent?.trim()).toBe('9 → 0 defects & persona reached goal cleanly');

      app.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      dom.window.close();
    }
  });

  it('toggles Interactive Empathy Lens across Maya, Arthur, and Amina, flashes Keystroke HUD, and shows Live Patch Theater with emerald reveal flash', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/',
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    try {
      const root = dom.window.document.getElementById('root')!;
      const app = new StudioApp(root);
      (app as unknown as { renderShell: () => void }).renderShell();
      (app as unknown as { wireControls: () => void }).wireControls();

      const beforeBridge = (
        app as unknown as {
          beforeBridge: {
            lastSnapshot: ProbeSnapshot | null;
            setEmpathyLens: (mode: string) => void;
            executeAction: (action: string, target?: string | null) => Promise<unknown>;
          };
        }
      ).beforeBridge;
      const afterBridge = (
        app as unknown as {
          afterBridge: {
            mountHtml: (html: string, mode: string, showOverlays: boolean) => Promise<ProbeSnapshot>;
          };
        }
      ).afterBridge;

      const lensSpy = vi.spyOn(beforeBridge, 'setEmpathyLens');
      beforeBridge.lastSnapshot = BEFORE_SNAP;

      // 1. Empathy Lens toggle button exists in Before stage header and starts Off
      const lensBtn = root.querySelector<HTMLButtonElement>('#empathy-lens-btn')!;
      const beforeIframe = root.querySelector<HTMLIFrameElement>('#iframe-before')!;
      const lowVisionBadge = root.querySelector<HTMLElement>('#empathy-lens-badge-before')!;

      expect(lensBtn).not.toBeNull();
      expect(lensBtn.textContent?.trim()).toBe('Empathy Lens: Off');
      expect(lensBtn.getAttribute('aria-pressed')).toBe('false');
      expect(app.isEmpathyLensActive()).toBe(false);
      expect(beforeIframe.classList.contains('empathy-low-vision')).toBe(false);
      expect(lowVisionBadge.hidden).toBe(true);

      // Click toggle for Maya -> blind_curtain
      lensBtn.click();
      expect(app.isEmpathyLensActive()).toBe(true);
      expect(app.getEffectiveEmpathyLensMode()).toBe('blind_curtain');
      expect(lensBtn.textContent?.trim()).toBe('Empathy Lens: Active');
      expect(lensBtn.getAttribute('aria-pressed')).toBe('true');
      expect(lensSpy).toHaveBeenLastCalledWith('blind_curtain');

      // Switch to Arthur while active -> host-level CSS optical filter + Low-Vision Simulation badge
      app.setPersona('arthur');
      expect(app.getEffectiveEmpathyLensMode()).toBe('low_vision');
      expect(beforeIframe.classList.contains('empathy-low-vision')).toBe(true);
      expect(lowVisionBadge.hidden).toBe(false);
      expect(lowVisionBadge.textContent).toContain('Low-Vision Simulation');
      expect(lensSpy).toHaveBeenLastCalledWith('low_vision');

      // Switch to Amina while active -> clears low-vision filter and enables cognitive_friction
      app.setPersona('amina');
      expect(app.getEffectiveEmpathyLensMode()).toBe('cognitive_friction');
      expect(beforeIframe.classList.contains('empathy-low-vision')).toBe(false);
      expect(lowVisionBadge.hidden).toBe(true);
      expect(lensSpy).toHaveBeenLastCalledWith('cognitive_friction');

      // 2. Live Keystroke HUD flashes mechanical keycap pills on active viewport
      const beforeHud = root.querySelector<HTMLElement>('#keystroke-hud-before')!;
      const afterHud = root.querySelector<HTMLElement>('#keystroke-hud-after')!;
      expect(beforeHud.hidden).toBe(true);

      app.flashKeystrokeHud('before', 'SHIFT_TAB');
      expect(beforeHud.hidden).toBe(false);
      expect(beforeHud.dataset.action).toBe('SHIFT_TAB');
      expect(beforeHud.textContent).toContain('SHIFT+TAB');

      app.flashKeystrokeHud('before', 'ESCAPE');
      expect(beforeHud.textContent).toContain('ESC');

      app.flashKeystrokeHud('after', 'CLICK_ID', 'bz-4');
      expect(afterHud.hidden).toBe(false);
      expect(afterHud.textContent).toContain('CLICK');
      expect(afterHud.textContent).toContain('bz-4');

      // 3. Live Patch Theater renders real barrier categories, synthesis indicator, and escalated model pill during Fix phase
      (app as unknown as { triageState: { before: { result: TriageResponse | null } } }).triageState.before.result =
        BEFORE_TRIAGE;
      (app as unknown as { quickDemoState: QuickDemoState }).quickDemoState = {
        ...createInitialQuickDemoState(),
        phase: 'running',
        activeStageId: 'patch',
      };
      (app as unknown as { renderAfterPreviewCard: () => void }).renderAfterPreviewCard();

      const theaterCard = root.querySelector<HTMLElement>('#after-preview-card')!;
      expect(theaterCard.dataset.patchTheater).toBe('active');
      expect(theaterCard.querySelector('.bz-spinner')).not.toBeNull();
      expect(theaterCard.querySelector('.patch-theater-model-pill')?.textContent).toContain(
        'gemini-4-neon'
      );
      expect(theaterCard.textContent).toContain('Focus trap');
      expect(theaterCard.textContent).toContain('Unlabeled controls');
      expect(theaterCard.textContent).toContain('Bureaucratic jargon');

      // 4. Mounting repaired After page turns off Empathy Lens cleanly and triggers subtle emerald reveal flash
      vi.spyOn(afterBridge, 'mountHtml').mockResolvedValue(AFTER_SNAP);
      await app.loadAfterHtml('<!doctype html><html><body><main>Fixed</main></body></html>', {
        isPlaceholder: false,
      });

      expect(app.isEmpathyLensActive()).toBe(false);
      expect(lensBtn.textContent?.trim()).toBe('Empathy Lens: Off');
      expect(root.querySelector<HTMLElement>('#frame-after')?.classList.contains('is-reveal-flash')).toBe(
        true
      );
      expect(
        root.querySelector<HTMLElement>('#after-reveal-flash')?.classList.contains('is-active')
      ).toBe(true);

      // Still manually toggleable after patch mounts
      lensBtn.click();
      expect(app.isEmpathyLensActive()).toBe(true);
      expect(lensBtn.textContent?.trim()).toBe('Empathy Lens: Active');

      app.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      dom.window.close();
    }
  });

  it('dismisses auto-activated Empathy Lens when Patch stage begins, clears false After Stale badge, and propagates trapped -> escapable focus delta', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/',
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    try {
      const root = dom.window.document.getElementById('root')!;
      const app = new StudioApp(root);
      (app as unknown as { renderShell: () => void }).renderShell();
      (app as unknown as { wireControls: () => void }).wireControls();

      const beforeBridge = (
        app as unknown as {
          beforeBridge: {
            lastSnapshot: ProbeSnapshot | null;
            runProbe: () => Promise<ProbeSnapshot>;
            executeAction: (a: string, id?: string | null) => Promise<unknown>;
          };
        }
      ).beforeBridge;
      const afterBridge = (
        app as unknown as {
          afterBridge: {
            lastSnapshot: ProbeSnapshot | null;
            mountHtml: (html: string, mode: string, showOverlays: boolean) => Promise<ProbeSnapshot>;
            executeAction: (a: string, id?: string | null) => Promise<unknown>;
          };
        }
      ).afterBridge;

      const preModalBeforeSnap: ProbeSnapshot = {
        ...BEFORE_SNAP,
        modal_trap_detected: false,
        defects: [
          { kind: 'unlabeled_control', severity: 'high', node_id: 'bz-9', detail: 'Unlabeled icon' },
        ],
      };
      const trappedBeforeSnap: ProbeSnapshot = {
        ...BEFORE_SNAP,
        modal_trap_detected: true,
      };
      const cleanAfterSnap: ProbeSnapshot = {
        ...AFTER_SNAP,
        nodes: [
          {
            node_id: 'bz-1',
            tag: 'button',
            role: 'button',
            accessible_name: 'Submit Application',
            visible_text: 'Submit Application',
            tab_index: 0,
            focusable: true,
            disabled: false,
            rect: { x: 10, y: 100, width: 160, height: 48 },
            clipped_x: false,
            clipped_y: false,
            occluded: false,
            contrast_ratio: 8.2,
            small_touch_target: false,
          },
        ],
      };

      beforeBridge.lastSnapshot = preModalBeforeSnap;
      vi.spyOn(beforeBridge, 'runProbe').mockResolvedValue(preModalBeforeSnap);
      vi.spyOn(afterBridge, 'mountHtml').mockImplementation(async () => {
        afterBridge.lastSnapshot = cleanAfterSnap;
        return cleanAfterSnap;
      });
      vi.spyOn(afterBridge, 'executeAction').mockResolvedValue({
        ok: true,
        action: 'CLICK_ID',
        effect: 'Clicked bz-1 ("Submit Application").',
        previous_node_id: null,
        active_node_id: 'bz-1',
        modal_trap_detected: false,
        snapshot: {
          ...cleanAfterSnap,
          active_node_id: 'bz-1',
          visible_copy_sample: 'Application submitted — Reference #MH-2026-4091',
        },
      });

      let empathyDuringBeforePersona = false;
      let empathyWhenPatchStarted = true;
      let triageCallCount = 0;

      const preModalBeforeTriage: TriageResponse = {
        ...BEFORE_TRIAGE,
        answers: {
          ...BEFORE_TRIAGE.answers,
          focus_escapability: {
            type: 'choice',
            choice: 'escapable',
            confidence: 0.92,
            probabilities: { trapped: 0.08, escapable: 0.92 },
          },
        },
      };

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/triage')) {
          triageCallCount += 1;
          const body = triageCallCount === 1 ? preModalBeforeTriage : AFTER_TRIAGE;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => body,
          } as unknown as Response;
        }
        if (url.endsWith('/api/remediate')) {
          // Verify Empathy Lens was already turned OFF when Patch stage started (before patch returns)
          empathyWhenPatchStarted = app.isEmpathyLensActive();
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => SAMPLE_REMEDIATION,
          } as unknown as Response;
        }
        if (url.endsWith('/api/persona/step')) {
          // On Before stage, confirm Empathy Lens is active and Maya hits the modal trap
          if (triageCallCount === 1) {
            empathyDuringBeforePersona = app.isEmpathyLensActive();
            beforeBridge.lastSnapshot = trappedBeforeSnap;
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => ({
                interaction_id: 'v1_before_trap',
                model: 'gemini-helium',
                latency_ms: 140,
                action: 'BLOCKED',
                target_node_id: null,
                persona_thought: 'Escape failed and Tab loops inside the modal.',
                spoken_screen_reader: 'Dialog open, trapped.',
                barrier_summary: 'Modal focus trap blocks keyboard exit.',
                usage: {
                  total_tokens: 120,
                  total_input_tokens: 90,
                  total_cached_tokens: 0,
                  total_output_tokens: 30,
                  total_thought_tokens: 0,
                },
              }),
            } as unknown as Response;
          }

          // On After stage, execute a clean click and then reach goal
          const afterCalls = app.getPersonaSession('after').steps.length;
          if (afterCalls === 0) {
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => ({
                interaction_id: 'v1_after_1',
                model: 'gemini-helium',
                latency_ms: 120,
                action: 'CLICK_ID',
                target_node_id: 'bz-1',
                persona_thought: 'Activating the reachable Submit Application button.',
                spoken_screen_reader: 'Button, Submit Application.',
                barrier_summary: null,
                usage: {
                  total_tokens: 110,
                  total_input_tokens: 80,
                  total_cached_tokens: 0,
                  total_output_tokens: 30,
                  total_thought_tokens: 0,
                },
              }),
            } as unknown as Response;
          }

          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              interaction_id: 'v1_after_2',
              model: 'gemini-helium',
              latency_ms: 110,
              action: 'GOAL_REACHED',
              target_node_id: null,
              persona_thought: 'Submitted cleanly with 0 defects.',
              spoken_screen_reader: 'Application submitted.',
              barrier_summary: null,
              usage: {
                total_tokens: 100,
                total_input_tokens: 75,
                total_cached_tokens: 0,
                total_output_tokens: 25,
                total_thought_tokens: 0,
              },
            }),
          } as unknown as Response;
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as unknown as typeof fetch;

      const finalDemo = await app.runFullClosedLoopDemo();

      expect(finalDemo.phase).toBe('completed');
      // 1. Empathy Lens was auto-activated during Simulate (Before) and dismissed as soon as Patch started
      expect(empathyDuringBeforePersona).toBe(true);
      expect(empathyWhenPatchStarted).toBe(false);
      expect(app.isEmpathyLensActive()).toBe(false);

      // 2. After Rubric Scores must NOT show false "Stale · Re-run" badge after verified 0-defect After persona completion
      const triagePanelText = root.querySelector('#triage-slot')?.textContent ?? '';
      expect(triagePanelText).not.toContain('Stale · Re-run');

      // 3. Before modal trap confirmed by Maya propagates trapped -> escapable into Rubric Scores and Closed-Loop Proof
      expect(app.getTriageResult('before')?.answers.focus_escapability.choice).toBe('trapped');
      expect(triagePanelText).toContain('trapped → escapable');
      expect(app.getRemediationState().verification?.beforeFocusChoice).toBe('trapped');
      expect(app.getRemediationState().verification?.afterFocusChoice).toBe('escapable');
      expect(root.querySelector('#remediation-slot')?.textContent).toContain('trapped');
      expect(finalDemo.summaryMetrics.beforeFocus).toBe('trapped');
      expect(finalDemo.summaryMetrics.afterFocus).toBe('escapable');

      app.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
      dom.window.close();
    }
  });

  it('silently pre-warms Before and After TTS in background after demo completion for 0-ms instant playback and aborts cleanly on target switch', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/',
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const prevAudio = globalThis.Audio;
    const prevCreateObjectUrl = URL.createObjectURL;
    const prevRevokeObjectUrl = URL.revokeObjectURL;

    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    const audioMockInstances: Array<{
      play: ReturnType<typeof vi.fn>;
      pause: ReturnType<typeof vi.fn>;
      onended: (() => void) | null;
      onerror: (() => void) | null;
      src: string;
      currentTime: number;
    }> = [];
    class MockAudio {
      src = '';
      currentTime = 0;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = vi.fn(() => Promise.resolve());
      pause = vi.fn();
      constructor() {
        audioMockInstances.push(this);
      }
    }
    globalThis.Audio = MockAudio as unknown as typeof Audio;
    let urlSeq = 0;
    URL.createObjectURL = vi.fn(() => `blob:http://localhost/prewarm-wav-${++urlSeq}`);
    URL.revokeObjectURL = vi.fn();

    const fakeWav = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
    ]);
    const ttsSignals: AbortSignal[] = [];
    const pendingTtsResolvers: Array<(resp: Response) => void> = [];
    let ttsFetchCount = 0;
    let triageCalls = 0;

    try {
      const root = dom.window.document.getElementById('root')!;
      const app = new StudioApp(root);
      (app as unknown as { renderShell: () => void }).renderShell();
      (app as unknown as { wireControls: () => void }).wireControls();

      const beforeBridge = (
        app as unknown as {
          beforeBridge: {
            lastSnapshot: ProbeSnapshot | null;
            runProbe: () => Promise<ProbeSnapshot>;
            mountHtml: (html: string, mode: string, showOverlays: boolean) => Promise<ProbeSnapshot>;
          };
        }
      ).beforeBridge;
      const afterBridge = (
        app as unknown as {
          afterBridge: {
            lastSnapshot: ProbeSnapshot | null;
            mountHtml: (html: string, mode: string, showOverlays: boolean) => Promise<ProbeSnapshot>;
          };
        }
      ).afterBridge;

      beforeBridge.lastSnapshot = BEFORE_SNAP;
      vi.spyOn(beforeBridge, 'runProbe').mockResolvedValue(BEFORE_SNAP);
      vi.spyOn(beforeBridge, 'mountHtml').mockResolvedValue(BEFORE_SNAP);
      vi.spyOn(afterBridge, 'mountHtml').mockImplementation(async (_html, _mode) => {
        afterBridge.lastSnapshot = AFTER_SNAP;
        return AFTER_SNAP;
      });

      globalThis.fetch = vi.fn(function (
        this: unknown,
        input: RequestInfo | URL,
        init?: RequestInit
      ) {
        if (this !== globalThis) {
          throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
        }
        const url = String(input);
        if (url.endsWith('/api/triage')) {
          triageCalls += 1;
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => (triageCalls === 1 ? BEFORE_TRIAGE : AFTER_TRIAGE),
          } as unknown as Response);
        }
        if (url.endsWith('/api/remediate')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => SAMPLE_REMEDIATION,
          } as unknown as Response);
        }
        if (url.endsWith('/api/persona/step')) {
          const isBefore = triageCalls === 1;
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              interaction_id: isBefore ? 'v1_b1' : 'v1_a1',
              model: 'gemini-helium',
              latency_ms: 80,
              action: isBefore ? 'BLOCKED' : 'GOAL_REACHED',
              target_node_id: null,
              persona_thought: isBefore ? 'Trapped in modal.' : 'Completed cleanly.',
              spoken_screen_reader: isBefore
                ? 'Unlabeled button, focus trapped.'
                : 'Submit Application, confirmation received.',
              barrier_summary: isBefore ? 'Modal traps focus.' : null,
              usage: {
                total_tokens: 100,
                total_input_tokens: 75,
                total_cached_tokens: 0,
                total_output_tokens: 25,
                total_thought_tokens: 0,
              },
            }),
          } as unknown as Response);
        }
        if (url.endsWith('/api/tts')) {
          ttsFetchCount += 1;
          if (init?.signal) {
            ttsSignals.push(init.signal);
          }
          return new Promise<Response>((resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true }
            );
            pendingTtsResolvers.push(resolve);
          });
        }
        return Promise.reject(new Error(`Unexpected URL: ${url}`));
      }) as unknown as typeof fetch;

      // 1. Run demo — MUST complete immediately without waiting for pending /api/tts pre-warm
      const finalDemo = await app.runFullClosedLoopDemo();
      expect(finalDemo.phase).toBe('completed');
      expect(ttsFetchCount).toBe(2); // silent background pre-warm fired for before & after
      expect(app.getTtsState('before').status).toBe('idle');
      expect(app.getTtsState('after').status).toBe('idle');
      expect(root.querySelector('#live-caption-banner')).toBeNull();
      expect(root.querySelector('#demo-hear-before-btn')?.textContent).toContain(
        'Hear Blind User (Before)'
      );
      expect(root.querySelector('#demo-hear-after-btn')?.textContent).toContain(
        'Hear Blind User (After)'
      );

      // 2. Resolve both background pre-warm responses
      for (const resolve of pendingTtsResolvers.splice(0)) {
        resolve({
          ok: true,
          status: 200,
          headers: new Headers({
            'content-type': 'audio/wav',
            'x-tts-cache': 'MISS',
            'x-tts-voice': 'Kore',
            'x-tts-chars': '40',
            'x-tts-key': 'prewarmkey123456',
          }),
          arrayBuffer: async () => fakeWav.buffer,
        } as unknown as Response);
      }
      await new Promise((r) => setTimeout(r, 15));

      expect(app.getTtsState('before').status).toBe('ready');
      expect(app.getTtsState('before').audioUrl).toContain('blob:http://localhost/prewarm-wav-');
      expect(app.getTtsState('after').status).toBe('ready');
      expect(app.getTtsState('after').audioUrl).toContain('blob:http://localhost/prewarm-wav-');

      // 3. Clicking Hear Blind User (Before) plays instantaneously in 0 ms with ZERO extra /api/tts fetch and NO loading spinner
      root.querySelector<HTMLButtonElement>('#demo-hear-before-btn')!.click();
      expect(ttsFetchCount).toBe(2);
      expect(app.getTtsState('before').status).toBe('playing');
      expect(root.querySelector('#live-caption-banner')?.classList.contains('is-playing')).toBe(
        true
      );
      expect(audioMockInstances).toHaveLength(1);
      expect(audioMockInstances[0].play).toHaveBeenCalledTimes(1);

      // Clicking Hear Blind User (After) also plays instantaneously in 0 ms with ZERO extra /api/tts fetch
      root.querySelector<HTMLButtonElement>('#demo-hear-after-btn')!.click();
      expect(ttsFetchCount).toBe(2);
      expect(app.getTtsState('after').status).toBe('playing');
      expect(audioMockInstances).toHaveLength(2);
      expect(audioMockInstances[1].play).toHaveBeenCalledTimes(1);

      // 4. Verify target switch cleanly aborts any in-flight background pre-warm
      (app as unknown as { targets: Array<Record<string, unknown>> }).targets = [
        {
          id: 'transit-kiosk',
          title: 'Regional Rail & Bus Pass Kiosk',
          category: 'Public Transit',
          default_persona: 'arthur',
          user_goal: 'Confirm pass',
          naive_linter_score: 98,
          html: '<!doctype html><html><body><h1>Transit</h1></body></html>',
        },
      ];
      // Trigger another prewarm with cleared URLs to simulate in-flight prewarm at target switch time
      app.stopAllTts();
      (app as unknown as { ttsState: { before: { audioUrl: string | null }; after: { audioUrl: string | null } } }).ttsState.before.audioUrl = null;
      (app as unknown as { ttsState: { before: { audioUrl: string | null }; after: { audioUrl: string | null } } }).ttsState.after.audioUrl = null;
      const activeRunToken = (app as unknown as { runToken: number }).runToken;
      void (
        app as unknown as { prewarmTtsInBackground: (t: number) => Promise<void> }
      ).prewarmTtsInBackground(activeRunToken);
      expect(ttsFetchCount).toBe(4);
      const latestSignals = ttsSignals.slice(-2);
      expect(latestSignals.every((s) => !s.aborted)).toBe(true);

      await app.selectTargetById('transit-kiosk');
      expect(latestSignals.every((s) => s.aborted)).toBe(true);

      app.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
      globalThis.Audio = prevAudio;
      URL.createObjectURL = prevCreateObjectUrl;
      URL.revokeObjectURL = prevRevokeObjectUrl;
      dom.window.close();
    }
  });

  it('clears stale "Loaded ..." status banner on runFullClosedLoopDemo, runPersona, and runRemediation and surfaces 128 KB 413 notices cleanly', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/',
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    try {
      const root = dom.window.document.getElementById('root')!;
      const app = new StudioApp(root);
      (app as unknown as { renderShell: () => void }).renderShell();
      (app as unknown as { wireControls: () => void }).wireControls();

      const beforeBridge = (
        app as unknown as {
          beforeBridge: { lastSnapshot: ProbeSnapshot | null };
        }
      ).beforeBridge;
      const showBanner = (
        app as unknown as {
          showBanner: (kind: 'info' | 'success' | 'error', msg: string) => void;
        }
      ).showBanner.bind(app);

      // 1. runFullClosedLoopDemo clears stale "Loaded ..." banner immediately
      showBanner(
        'success',
        'Loaded "Hacker News" (34.2 KB) with SSRF & script sanitization active.'
      );
      expect(root.querySelector('#target-status-banner')?.textContent).toContain(
        'SSRF & script sanitization active'
      );
      beforeBridge.lastSnapshot = null;
      await app.runFullClosedLoopDemo();
      expect(root.querySelector('#target-status-banner')).toBeNull();

      // 2. runPersona clears stale "Loaded ..." banner immediately
      showBanner(
        'success',
        'Loaded "Hacker News" (34.2 KB) with SSRF & script sanitization active.'
      );
      expect(root.querySelector('#target-status-banner')).not.toBeNull();
      beforeBridge.lastSnapshot = BEFORE_SNAP;
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          interaction_id: 'v1_p1',
          model: 'gemini-helium',
          latency_ms: 40,
          action: 'BLOCKED',
          target_node_id: null,
          persona_thought: 'Blocked.',
          spoken_screen_reader: 'Blocked.',
          barrier_summary: 'Trapped.',
          usage: {
            total_tokens: 50,
            total_input_tokens: 30,
            total_cached_tokens: 0,
            total_output_tokens: 20,
            total_thought_tokens: 0,
          },
        }),
      }) as unknown as typeof fetch;
      await app.runPersona('before');
      expect(root.querySelector('#target-status-banner')).toBeNull();

      // 3. runRemediation clears stale banner AND surfaces HTTP 413 128 KB cap in resilience banner
      showBanner(
        'success',
        'Loaded "Large Site" (165.0 KB) with SSRF & script sanitization active.'
      );
      expect(root.querySelector('#target-status-banner')).not.toBeNull();
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 413,
        headers: new Headers(),
        json: async () => ({
          code: 'payload_too_large',
          error:
            'Page HTML (165.0 KB) exceeds the 128 KB live single-document rewrite limit. Inspect DOM barriers & Rubric Scores directly, or paste a focused HTML section (< 128 KB) in URL / HTML.',
        }),
      }) as unknown as typeof fetch;

      const remResult = await app.runRemediation();
      expect(remResult).toBeNull();
      expect(root.querySelector('#target-status-banner')).toBeNull();

      const resilienceBanner = root.querySelector('#studio-resilience-banner');
      expect(resilienceBanner).not.toBeNull();
      expect(resilienceBanner?.textContent).toContain('128 KB live single-document rewrite limit');
      expect(resilienceBanner?.textContent).not.toContain('max 256 KB');

      app.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
      dom.window.close();
    }
  });

  it('resets auto-activated Empathy Lens and clears active stage chip on mid-run Stop, while preserving manually toggled Empathy Lens', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/',
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    try {
      const root = dom.window.document.getElementById('root')!;
      const app = new StudioApp(root);
      (app as unknown as { renderShell: () => void }).renderShell();
      (app as unknown as { wireControls: () => void }).wireControls();

      const beforeBridge = (
        app as unknown as {
          beforeBridge: {
            lastSnapshot: ProbeSnapshot | null;
            runProbe: () => Promise<ProbeSnapshot>;
            setEmpathyLens: (mode: string) => void;
          };
        }
      ).beforeBridge;
      beforeBridge.lastSnapshot = BEFORE_SNAP;
      vi.spyOn(beforeBridge, 'runProbe').mockResolvedValue(BEFORE_SNAP);
      const lensSpy = vi.spyOn(beforeBridge, 'setEmpathyLens');

      let notifyPersonaStarted!: () => void;
      const createPersonaGate = () =>
        new Promise<void>((resolve) => {
          notifyPersonaStarted = resolve;
        });

      const installMidRunFetchMock = () => {
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith('/api/triage')) {
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => BEFORE_TRIAGE,
            } as unknown as Response;
          }
          if (url.endsWith('/api/persona/step')) {
            notifyPersonaStarted();
            return await new Promise<Response>((_resolve, reject) => {
              const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
              if (init?.signal?.aborted) {
                onAbort();
                return;
              }
              init?.signal?.addEventListener('abort', onAbort, { once: true });
            });
          }
          throw new Error(`Unexpected fetch URL: ${url}`);
        }) as unknown as typeof fetch;
      };

      // Case 1: Auto-activated Empathy Lens (Maya Blind Curtain) MUST dismiss on mid-run Stop,
      // and the active "● Simulate" stage chip MUST clear cleanly.
      expect(app.isEmpathyLensActive()).toBe(false);
      let personaStarted = createPersonaGate();
      installMidRunFetchMock();

      const run1Promise = app.runFullClosedLoopDemo();
      await personaStarted;

      // Mid-simulation: Empathy Lens was auto-activated and Simulate chip is active
      expect(app.isEmpathyLensActive()).toBe(true);
      expect(root.querySelector('#empathy-lens-btn')?.textContent?.trim()).toBe(
        'Empathy Lens: Active'
      );
      expect(app.getQuickDemoState().activeStageId).toBe('persona_before');
      expect(
        root
          .querySelector<HTMLElement>('[data-demo-stage="persona_before"]')
          ?.classList.contains('is-active')
      ).toBe(true);

      // Click Stop mid-simulation
      root.querySelector<HTMLButtonElement>('#stop-full-demo-btn')!.click();
      await run1Promise;

      expect(app.isEmpathyLensActive()).toBe(false);
      expect(lensSpy).toHaveBeenLastCalledWith('off');
      expect(root.querySelector('#empathy-lens-btn')?.textContent?.trim()).toBe('Empathy Lens: Off');
      expect(root.querySelector('#empathy-lens-btn')?.getAttribute('aria-pressed')).toBe('false');
      expect(app.getQuickDemoState().phase).toBe('cancelled');
      expect(app.getQuickDemoState().activeStageId).toBeNull();
      expect(root.querySelectorAll('.stage-step-pill.is-active')).toHaveLength(0);
      const simChipAfterStop = root.querySelector<HTMLElement>(
        '[data-demo-stage="persona_before"]'
      )!;
      expect(simChipAfterStop.classList.contains('is-skipped')).toBe(true);
      expect(simChipAfterStop.textContent).not.toContain('●');
      expect(root.querySelector<HTMLElement>('#thought-pill-before')?.hidden).toBe(true);

      // Case 2: Manually enabled Empathy Lens MUST remain active when clicking Stop mid-run
      root.querySelector<HTMLButtonElement>('#empathy-lens-btn')!.click();
      expect(app.isEmpathyLensActive()).toBe(true);

      personaStarted = createPersonaGate();
      installMidRunFetchMock();
      const run2Promise = app.runFullClosedLoopDemo();
      await personaStarted;

      root.querySelector<HTMLButtonElement>('#stop-full-demo-btn')!.click();
      await run2Promise;

      expect(app.isEmpathyLensActive()).toBe(true);
      expect(root.querySelector('#empathy-lens-btn')?.textContent?.trim()).toBe(
        'Empathy Lens: Active'
      );
      expect(app.getQuickDemoState().phase).toBe('cancelled');
      expect(app.getQuickDemoState().activeStageId).toBeNull();
      expect(root.querySelectorAll('.stage-step-pill.is-active')).toHaveLength(0);

      app.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
      dom.window.close();
    }
  });

  it('exports a PR-ready Markdown report via #export-pr-report-btn with zero network latency and sets a clean site-agnostic user_goal on fetched external URLs', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/',
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const prevCreateObjectUrl = URL.createObjectURL;
    const prevRevokeObjectUrl = URL.revokeObjectURL;

    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    let capturedBlob: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return 'blob:http://localhost/pr-report-md';
    });
    URL.revokeObjectURL = vi.fn();

    try {
      const root = dom.window.document.getElementById('root')!;
      const app = new StudioApp(root);
      (app as unknown as { renderShell: () => void }).renderShell();
      (app as unknown as { wireControls: () => void }).wireControls();

      // 1. Start on Civic Portal with Winter Heating Assistance goal in activeTarget and drawer input
      const civicGoal =
        'Open the Winter Heating Assistance instructions, dismiss the dialog via Escape, and submit the application.';
      (
        app as unknown as {
          activeTarget: {
            id: string;
            source: 'showcase' | 'custom' | 'url';
            title: string;
            category: string;
            default_persona: 'maya' | 'arthur' | 'amina';
            user_goal: string;
            naive_linter_score: number | null;
            byte_len: number;
            html: string;
          };
        }
      ).activeTarget = {
        id: 'civic-permit',
        source: 'showcase',
        title: 'Municipal Housing & Utility Assistance Portal',
        category: 'Civic',
        default_persona: 'maya',
        user_goal: civicGoal,
        naive_linter_score: 96,
        byte_len: 120,
        html: '<!doctype html><html><body><h1>Civic</h1></body></html>',
      };
      app.openCustomDrawer();
      const goalInput = root.querySelector<HTMLInputElement>('#custom-goal-input')!;
      expect(goalInput.value).toBe(civicGoal);

      // Stub iframe mounting so handleFetchPublicUrl runs deterministically in jsdom
      const beforeBridge = (
        app as unknown as {
          beforeBridge: {
            lastSnapshot: ProbeSnapshot | null;
            mountHtml: (h: string) => Promise<ProbeSnapshot>;
          };
        }
      ).beforeBridge;
      const afterBridge = (
        app as unknown as {
          afterBridge: {
            lastSnapshot: ProbeSnapshot | null;
            mountHtml: (h: string) => Promise<ProbeSnapshot>;
          };
        }
      ).afterBridge;
      vi.spyOn(beforeBridge, 'mountHtml').mockImplementation(async () => {
        beforeBridge.lastSnapshot = BEFORE_SNAP;
        return BEFORE_SNAP;
      });
      vi.spyOn(afterBridge, 'mountHtml').mockImplementation(async () => {
        afterBridge.lastSnapshot = AFTER_SNAP;
        return AFTER_SNAP;
      });

      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          url: 'https://news.ycombinator.com/',
          title: 'Hacker News',
          sanitized_html: '<!doctype html><html><body><h1>Hacker News</h1><a href="/newest">new</a></body></html>',
          byte_len: 86,
        }),
      });
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      // 2. Fetch external URL via handleFetchPublicUrl
      await (
        app as unknown as { handleFetchPublicUrl: (url: string) => Promise<void> }
      ).handleFetchPublicUrl('https://news.ycombinator.com/');

      const expectedGoal =
        'Navigate "Hacker News" cleanly via keyboard and screen reader, check contrast and touch targets, and activate primary controls without traps.';
      expect(app.getActiveTarget().source).toBe('url');
      expect(app.getActiveTarget().source_url).toBe('https://news.ycombinator.com/');
      expect(app.getActiveTarget().user_goal).toBe(expectedGoal);
      expect(app.getActiveTarget().user_goal).not.toContain('Winter Heating Assistance');
      expect(root.querySelector<HTMLInputElement>('#custom-goal-input')?.value).toBe(expectedGoal);

      // 3. Populate remediation + verification state and click #export-pr-report-btn
      (app as unknown as { triageState: { before: { result: TriageResponse | null }; after: { result: TriageResponse | null } } }).triageState.before.result =
        BEFORE_TRIAGE;
      (app as unknown as { triageState: { before: { result: TriageResponse | null }; after: { result: TriageResponse | null } } }).triageState.after.result =
        AFTER_TRIAGE;
      (app as unknown as { remediationState: Record<string, unknown> }).remediationState = {
        phase: 'verified',
        deepRepair: false,
        autoVerify: true,
        result: SAMPLE_REMEDIATION,
        error: null,
        completedAt: '12:00:00',
        verification: computeVerificationSummary({
          beforeSnap: BEFORE_SNAP,
          afterSnap: AFTER_SNAP,
          beforeTriage: BEFORE_TRIAGE,
          afterTriage: AFTER_TRIAGE,
          beforePersona: { ...createInitialPersonaSession('maya', 6), status: 'blocked' },
          afterPersona: { ...createInitialPersonaSession('maya', 6), status: 'goal_reached' },
        }),
      };
      (app as unknown as { renderRemediationPanel: () => void }).renderRemediationPanel();

      const exportBtn = root.querySelector<HTMLButtonElement>('#export-pr-report-btn');
      expect(exportBtn).not.toBeNull();
      expect(exportBtn?.textContent?.trim()).toBe('Export PR Report (.md)');

      let downloadedFilename = '';
      const origCreateElement = dom.window.document.createElement.bind(dom.window.document);
      vi.spyOn(dom.window.document, 'createElement').mockImplementation(((tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'a') {
          vi.spyOn(el as HTMLAnchorElement, 'click').mockImplementation(() => {
            downloadedFilename = (el as HTMLAnchorElement).download;
          });
        }
        return el;
      }) as typeof dom.window.document.createElement);

      const fetchCallsBeforeExport = fetchSpy.mock.calls.length;
      exportBtn!.click();

      // Zero network latency on export
      expect(fetchSpy.mock.calls.length).toBe(fetchCallsBeforeExport);
      expect(downloadedFilename).toBe('barrierzero-hacker-news-accessibility-report.md');
      expect(capturedBlob).not.toBeNull();
      expect(capturedBlob!.type).toContain('text/markdown');

      const exportedText = await new Promise<string>((resolve, reject) => {
        const reader = new dom.window.FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
        reader.readAsText(capturedBlob!);
      });
      expect(exportedText).toContain('# BarrierZero Accessibility Audit & Remediation Report');
      expect(exportedText).toContain('External URL — https://news.ycombinator.com/');
      expect(exportedText).toContain('## Calibrated Gemini Decision-2 Rubric Table');
      expect(exportedText).toContain('## Surgical Fixes Applied');
      expect(exportedText).toContain('## Autonomous Persona Evidence');
      expect(exportedText).toContain('```diff\n--- a/target.html');

      app.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
      URL.createObjectURL = prevCreateObjectUrl;
      URL.revokeObjectURL = prevRevokeObjectUrl;
      dom.window.close();
    }
  });
});
