import { classifyStudioError } from '../api/errorHandling';
import {
  DEFAULT_PERSONA_MAX_STEPS,
  PERSONA_PROFILES,
  createInitialPersonaSession,
  executeSinglePersonaTurn,
  runPersonaSessionLoop,
  type PersonaStepDriver,
} from '../api/personaClient';
import {
  CUSTOM_STARTER_HTML,
  MAX_CUSTOM_HTML_BYTES,
  TargetApiError,
  buildAwaitingRemediationHtml,
  buildExternalUrlUserGoal,
  fetchExternalTarget,
  fetchShowcaseTargets,
  utf8ByteLength,
  validateCustomHtmlInput,
} from '../api/targetsClient';
import {
  TriageApiError,
  runRubricTriage,
  shouldRecommendNeonEscalation,
} from '../api/triageClient';
import {
  DEFAULT_TTS_VOICE,
  TtsApiError,
  buildScreenReaderTranscript,
  capTtsTranscript,
  createInitialTtsSlotState,
  isAwaitingRemediationSnapshot,
  requestScreenReaderTts,
} from '../api/ttsClient';
import {
  RemediateApiError,
  buildDownloadFilename,
  buildPrAuditReportMarkdown,
  computeVerificationSummary,
  createInitialRemediationState,
  requestRemediation,
  serializeFailedTrace,
  stripProbeArtifactsFromHtml,
} from '../api/remediateClient';
import { DEFAULT_AFTER_HTML, DEFAULT_BEFORE_HTML } from '../fixtures/sandboxPreview';
import { SandboxedStageBridge } from '../probe/stageBridge';
import { captureHtmlViewportScreenshot } from '../probe/viewportCapture';
import {
  createInitialQuickDemoState,
  runClosedLoopDemoSequence,
} from './demoOrchestrator';
import { renderPersonaPanelMarkup } from './PersonaPanel';
import { renderQuickDemoPanelMarkup } from './QuickDemoPanel';
import { renderRemediationPanelMarkup } from './RemediationPanel';
import { renderTriagePanelMarkup } from './TriagePanel';
import {
  renderLiveCaptionBannerMarkup,
  renderTtsProofPanelMarkup,
} from './TtsProofPanel';
import type {
  ActionExecutionResult,
  ActiveTargetContext,
  EmpathyLensMode,
  HealthResponse,
  PersonaId,
  PersonaSessionState,
  PersonaTimelineEntry,
  ProbeActionType,
  ProbeDefect,
  ProbeSnapshot,
  QuickDemoState,
  RemediateResponse,
  RemediationState,
  StageSlot,
  StudioActionLogEntry,
  StudioErrorNotice,
  TargetAppSummary,
  TriageResponse,
  TriageSlotState,
  TtsSlotState,
  TtsSynthesisResult,
  ViewportMode,
} from '../types/contracts';

type InspectorTab = 'defects' | 'a11y' | 'log' | 'json';
type DrawerTab = 'agent' | 'rubrics' | 'diff';
type BannerKind = 'info' | 'success' | 'error';

const boundFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

const VIEWPORT_MODES: ReadonlyArray<{ mode: ViewportMode; label: string; title: string }> = [
  { mode: 'desktop', label: 'Desktop', title: 'Standard desktop viewport' },
  { mode: 'mobile_360', label: '360px', title: 'Compact 360px mobile viewport' },
  { mode: 'zoom_200', label: '200% Zoom', title: '200% zoom reflow simulation' },
  { mode: 'i18n_expand_35', label: '+35% i18n', title: '+35% localized text expansion' },
];

const TARGET_SHORT_LABELS: Record<string, string> = {
  'civic-permit': 'Civic Portal',
  'transit-kiosk': 'Transit Kiosk',
  'shift-roster': 'Shift Roster',
};

const CLARITY_PERSONA_PILLS: ReadonlyArray<{ id: PersonaId; label: string; title: string }> = [
  {
    id: 'maya',
    label: 'Maya · Blind/Keyboard',
    title: 'Blind & keyboard-only screen-reader user (Desktop)',
  },
  {
    id: 'arthur',
    label: 'Arthur · 200% Zoom',
    title: 'Low-vision 200% zoom & 360px compact viewport user',
  },
  {
    id: 'amina',
    label: 'Amina · +35% Language',
    title: '+35% localized text expansion & plain-language user',
  },
];

const KEY_ACTIONS: ReadonlyArray<{ action: ProbeActionType; label: string }> = [
  { action: 'TAB', label: 'Tab' },
  { action: 'SHIFT_TAB', label: 'Shift+Tab' },
  { action: 'ENTER', label: 'Enter' },
  { action: 'SPACE', label: 'Space' },
  { action: 'ESCAPE', label: 'Escape' },
];

const PATCH_THEATER_JARGON_RE =
  /\b(pursuant|ordinance|domiciliary|antecedent|solvency|corroborated|arrears|instrumentation|provisional|disbursement|adjudication|attestation|dossier|bilateral|concurrence|remunerated|differential|ratification|contingent|reassignments|sla-tier|statutory|aforementioned|forfeiture|indemnify|notwithstanding|affidavit)\b/i;

function empathyLensForPersona(personaId: PersonaId): Exclude<EmpathyLensMode, 'off'> {
  switch (personaId) {
    case 'maya':
      return 'blind_curtain';
    case 'arthur':
      return 'low_vision';
    case 'amina':
      return 'cognitive_friction';
  }
}

function empathyLensDescription(personaId: PersonaId): string {
  switch (personaId) {
    case 'maya':
      return 'Maya: Screen-reader curtain with focus spotlight & live ARIA readout';
    case 'arthur':
      return 'Arthur: Optical low-vision blur & contrast reduction filter';
    case 'amina':
      return 'Amina: Amber callouts highlighting bureaucratic jargon & clipped overflow';
  }
}

function formatKeystrokeHud(action: ProbeActionType): {
  keycap: string;
  tone: 'nav' | 'activate' | 'escape' | 'click';
} {
  switch (action) {
    case 'TAB':
      return { keycap: 'TAB', tone: 'nav' };
    case 'SHIFT_TAB':
      return { keycap: 'SHIFT+TAB', tone: 'nav' };
    case 'ENTER':
      return { keycap: 'ENTER', tone: 'activate' };
    case 'SPACE':
      return { keycap: 'SPACE', tone: 'activate' };
    case 'ESCAPE':
      return { keycap: 'ESC', tone: 'escape' };
    case 'CLICK_ID':
      return { keycap: 'CLICK', tone: 'click' };
  }
}

interface PatchTheaterCategory {
  key: string;
  label: string;
  countLabel: string;
  remediationGoal: string;
  severity: 'critical' | 'high' | 'medium';
}

function summarizeDetectedBarrierCategories(
  beforeSnap: ProbeSnapshot | null,
  beforeTriage: TriageResponse | null
): PatchTheaterCategory[] {
  const counts = new Map<string, number>();
  for (const defect of beforeSnap?.defects ?? []) {
    counts.set(defect.kind, (counts.get(defect.kind) ?? 0) + 1);
  }
  if (beforeSnap?.modal_trap_detected && !counts.has('focus_trap')) {
    counts.set('focus_trap', 1);
  }

  const catalog: Array<{
    key: string;
    label: string;
    remediationGoal: string;
    severity: 'critical' | 'high' | 'medium';
  }> = [
    {
      key: 'focus_trap',
      label: 'Focus trap',
      remediationGoal: 'Escape dismissal & accessible close button',
      severity: 'critical',
    },
    {
      key: 'keyboard_unreachable',
      label: 'Keyboard-unreachable controls',
      remediationGoal: 'Semantic <button> controls & Tab order',
      severity: 'critical',
    },
    {
      key: 'occluded_control',
      label: 'Occluded controls',
      remediationGoal: 'Clear sticky-bar spacing & stacking order',
      severity: 'critical',
    },
    {
      key: 'unlabeled_control',
      label: 'Unlabeled controls',
      remediationGoal: 'Descriptive ARIA labels for screen readers',
      severity: 'high',
    },
    {
      key: 'missing_aria_state',
      label: 'Missing ARIA states',
      remediationGoal: 'role="switch" & live aria-checked sync',
      severity: 'high',
    },
    {
      key: 'clipped_content',
      label: 'Clipped overflow',
      remediationGoal: 'Responsive wrap & +35% text expansion fit',
      severity: 'high',
    },
    {
      key: 'low_contrast',
      label: 'Low-contrast text',
      remediationGoal: 'WCAG AA >= 4.5:1 foreground contrast',
      severity: 'high',
    },
    {
      key: 'small_touch_target',
      label: 'Small touch targets',
      remediationGoal: 'Minimum 44×44px accessible hit areas',
      severity: 'medium',
    },
  ];

  const items: PatchTheaterCategory[] = [];
  for (const entry of catalog) {
    const count = counts.get(entry.key) ?? 0;
    if (count > 0) {
      items.push({
        key: entry.key,
        label: entry.label,
        countLabel: String(count),
        remediationGoal: entry.remediationGoal,
        severity: entry.severity,
      });
    }
  }

  const copySample = beforeSnap?.visible_copy_sample ?? '';
  const plainScore = beforeTriage?.answers.plain_language_clarity?.score ?? 0;
  if (PATCH_THEATER_JARGON_RE.test(copySample) || plainScore >= 1.0) {
    items.push({
      key: 'jargon',
      label: 'Bureaucratic jargon',
      countLabel: 'copy',
      remediationGoal: 'Plain-language rewrite for clarity',
      severity: 'medium',
    });
  }

  if (items.length === 0) {
    items.push({
      key: 'hardening',
      label: 'Semantic & layout hardening',
      countLabel: 'pass',
      remediationGoal: 'ARIA roles, contrast, and plain language',
      severity: 'medium',
    });
  }

  return items;
}

function shortTargetLabel(target: TargetAppSummary): string {
  if (TARGET_SHORT_LABELS[target.id]) {
    return TARGET_SHORT_LABELS[target.id];
  }
  const clean = target.title.trim();
  return clean.length > 18 ? `${clean.slice(0, 17)}…` : clean;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function nowStamp(): string {
  return new Date().toTimeString().slice(0, 8);
}

function formatKb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * BarrierZero Split-Stage Studio Controller.
 * Owns the showcase target selector, SSRF-safe public URL loader, Custom HTML/CSS editor drawer,
 * side-by-side Before/After sandboxed iframes, viewport mode controls, postMessage DOM physics
 * probe bridges, live action executor, and inspector dock.
 */
export class StudioApp {
  private readonly root: HTMLElement;
  private viewportMode: ViewportMode = 'desktop';
  private overlaysEnabled = false;
  private empathyLensActive = false;
  private empathyLensAutoActivated = false;
  private showManualControls = false;
  private afterIsPlaceholder = true;
  private keystrokeHudTimers: Record<StageSlot, number | null> = { before: null, after: null };
  private afterRevealTimer: number | null = null;
  private activeDrawerTab: DrawerTab = 'agent';
  private activeTab: InspectorTab = 'defects';
  private inspectorSlot: StageSlot = 'before';
  private actionLog: StudioActionLogEntry[] = [];
  private logSeq = 0;
  private statusBanner: { kind: BannerKind; message: string } | null = null;

  private targets: TargetAppSummary[] = [];
  private activeTarget: ActiveTargetContext = {
    id: 'local-preview',
    source: 'showcase',
    title: 'Civic Utility Relief Portal',
    category: 'Local Preview',
    default_persona: 'maya',
    user_goal: 'Complete the utility relief application without encountering keyboard or visual barriers.',
    naive_linter_score: 96,
    byte_len: utf8ByteLength(DEFAULT_BEFORE_HTML),
    html: DEFAULT_BEFORE_HTML,
  };
  private fetchingUrl = false;
  private drawerOpen = false;
  private prReportModalOpen = false;
  private prReportMarkdown = '';
  private triageSlot: StageSlot = 'before';
  private decisionModelName = 'gemini-decision-2';
  private reasoningModelName = 'gemini-helium';
  private escalationModelName = 'gemini-4-neon';
  private ttsModelName = 'gemini-3.8-flash-tts';
  private geminiKeyConfigured: boolean | null = null;
  private globalNotice: StudioErrorNotice | null = null;
  private quickDemoState: QuickDemoState = createInitialQuickDemoState();
  private quickDemoAbortController: AbortController | null = null;
  private runToken = 0;
  private remediationAbortController: AbortController | null = null;
  private remediationState: RemediationState = createInitialRemediationState();
  private copiedDiff = false;
  private copiedDiffTimer: number | null = null;
  private triageState: Record<StageSlot, TriageSlotState> = {
    before: { loading: false, stale: false, error: null, result: null, evaluated_at: null },
    after: { loading: false, stale: false, error: null, result: null, evaluated_at: null },
  };
  private triageSnapshotSignatures: Record<StageSlot, string | null> = {
    before: null,
    after: null,
  };
  private personaSlot: StageSlot = 'before';
  private selectedPersona: PersonaId = 'maya';
  private personaAbortController: AbortController | null = null;
  private personaState: Record<StageSlot, PersonaSessionState> = {
    before: createInitialPersonaSession('maya', DEFAULT_PERSONA_MAX_STEPS),
    after: createInitialPersonaSession('maya', DEFAULT_PERSONA_MAX_STEPS),
  };
  private selectedTtsVoice = DEFAULT_TTS_VOICE;
  private ttsComparing = false;
  private ttsAbortController: AbortController | null = null;
  private ttsPrewarmAbortController: AbortController | null = null;
  private ttsPrewarmInflight: Record<
    StageSlot,
    { transcript: string; voice: string; promise: Promise<TtsSynthesisResult | null> } | null
  > = {
    before: null,
    after: null,
  };
  private ttsState: Record<StageSlot, TtsSlotState> = {
    before: createInitialTtsSlotState(DEFAULT_TTS_VOICE),
    after: createInitialTtsSlotState(DEFAULT_TTS_VOICE),
  };
  private ttsPlayers: Record<StageSlot, HTMLAudioElement | null> = {
    before: null,
    after: null,
  };
  private stepAudioPlayer: HTMLAudioElement | null = null;
  private stepAudioUrl: string | null = null;
  private stepAudioStatus: {
    activeKey: string | null;
    slot: StageSlot | null;
    transcript: string | null;
    loading: boolean;
    playing: boolean;
    cacheStatus: string | null;
    error: string | null;
  } = {
    activeKey: null,
    slot: null,
    transcript: null,
    loading: false,
    playing: false,
    cacheStatus: null,
    error: null,
  };

  private beforeBridge!: SandboxedStageBridge;
  private afterBridge!: SandboxedStageBridge;
  private beforeFrame!: HTMLElement;
  private afterFrame!: HTMLElement;
  private statusAnnouncer!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async init(): Promise<void> {
    this.renderShell();
    this.wireControls();
    void this.refreshHealth();

    try {
      const loadedTargets = await fetchShowcaseTargets();
      if (loadedTargets.length > 0) {
        this.targets = loadedTargets;
        this.renderTargetDock();
        await this.selectTargetById(loadedTargets[0].id);
        return;
      }
    } catch {
      this.renderTargetDock();
      this.showBanner(
        'info',
        'Backend /api/targets unavailable — running local diagnostic preview. Custom HTML/CSS editor remains active.'
      );
    }

    await Promise.allSettled([
      this.loadBeforeHtml(DEFAULT_BEFORE_HTML),
      this.loadAfterHtml(DEFAULT_AFTER_HTML, { isPlaceholder: false }),
    ]);
  }

  getTargets(): ReadonlyArray<TargetAppSummary> {
    return this.targets;
  }

  getActiveTarget(): ActiveTargetContext {
    return this.activeTarget;
  }

  async selectTargetById(targetId: string): Promise<void> {
    const found = this.targets.find((t) => t.id === targetId);
    if (!found) return;

    this.clearBanner();
    this.cancelActiveRuns();
    const switchToken = this.runToken;

    this.activeTarget = {
      id: found.id,
      source: 'showcase',
      title: found.title,
      category: found.category,
      default_persona: found.default_persona,
      user_goal: found.user_goal,
      naive_linter_score: found.naive_linter_score,
      byte_len: utf8ByteLength(found.html),
      html: found.html,
    };

    const recommendedViewport = PERSONA_PROFILES[found.default_persona].recommendedViewport;
    this.globalNotice = null;
    this.quickDemoState = createInitialQuickDemoState();
    this.selectedPersona = found.default_persona;
    this.afterIsPlaceholder = true;
    this.setOverlays(false);
    this.setEmpathyLens(false);
    this.triageSlot = 'before';
    this.personaSlot = 'before';
    this.setInspectorSlot('before');
    this.applyViewportModeUi(recommendedViewport);
    this.setDrawerTab('agent');
    this.resetRemediationState();
    this.resetTriageState();
    this.resetPersonaSessions();
    this.resetTtsState();
    this.renderQuickDemoPanel();
    this.renderTargetDock();
    this.syncClarityPersonaPills();
    this.renderAfterPreviewCard();
    this.renderViewportThoughtPills();
    this.updateStageSubtitles(found.title, 'Waiting for patch');
    this.renderBeforeBootTelemetry();
    this.renderAfterPlaceholderTelemetry();

    // Wait one animation frame so viewport container dimensions settle before mounting & probing
    await this.waitAnimationFrame();
    if (switchToken !== this.runToken) return;

    const awaitingHtml = buildAwaitingRemediationHtml(found.title, found.user_goal);
    await Promise.allSettled([
      this.loadBeforeHtml(found.html),
      this.loadAfterHtml(awaitingHtml, { isPlaceholder: true }),
    ]);
    if (switchToken !== this.runToken) return;
    this.announce(`Loaded showcase target: ${found.title} (${recommendedViewport})`);
  }

  hasMountedAfterPatch(): boolean {
    return !this.afterIsPlaceholder && this.afterBridge.snapshot !== null;
  }

  async loadBeforeHtml(html: string): Promise<ProbeSnapshot> {
    this.activeTarget = {
      ...this.activeTarget,
      html,
      byte_len: utf8ByteLength(html),
    };
    const snap = await this.beforeBridge.mountHtml(html, this.viewportMode, this.overlaysEnabled);
    this.pushLog(
      'before',
      'PROBE',
      `Mounted Before stage (${snap.defects.length} defects detected)`,
      null,
      snap.active_node_id,
      snap.modal_trap_detected,
      snap.defects.length
    );
    this.renderStageTelemetry('before', snap);
    this.markTriageStale('before');
    this.resetPersonaSlot('before');
    this.syncTtsTranscripts();
    this.renderTriagePanel();
    this.renderRemediationPanel();
    this.renderQuickDemoPanel();
    this.renderTtsPanel();
    this.renderPersonaPanel();
    this.renderInspector();
    return snap;
  }

  async loadAfterHtml(
    html: string,
    options: { isPlaceholder?: boolean } = {}
  ): Promise<ProbeSnapshot> {
    const wasPlaceholder = this.afterIsPlaceholder;
    this.afterIsPlaceholder = Boolean(options.isPlaceholder);
    const snap = await this.afterBridge.mountHtml(html, this.viewportMode, this.overlaysEnabled);
    if (!options.isPlaceholder && isAwaitingRemediationSnapshot(snap)) {
      this.afterIsPlaceholder = true;
    }
    if (!this.afterIsPlaceholder) {
      if (this.empathyLensActive) {
        this.setEmpathyLens(false);
      }
      this.empathyLensAutoActivated = false;
      if (wasPlaceholder || this.remediationState.phase === 'mounting') {
        this.triggerAfterRevealFlash();
      }
    }
    this.pushLog(
      'after',
      'PROBE',
      this.afterIsPlaceholder
        ? 'After stage waiting for remediation patch'
        : `Mounted After stage (${snap.defects.length} defects detected)`,
      null,
      snap.active_node_id,
      snap.modal_trap_detected,
      this.afterIsPlaceholder ? 0 : snap.defects.length
    );
    this.renderStageTelemetry('after', snap);
    this.renderAfterPreviewCard();
    this.markTriageStale('after');
    this.resetPersonaSlot('after');
    this.syncTtsTranscripts();
    this.renderTriagePanel();
    this.renderRemediationPanel();
    this.renderQuickDemoPanel();
    this.renderTtsPanel();
    this.renderPersonaPanel();
    this.renderInspector();
    return snap;
  }

  getSnapshot(slot: StageSlot): ProbeSnapshot | null {
    return slot === 'before' ? this.beforeBridge.snapshot : this.afterBridge.snapshot;
  }

  getTriageResult(slot: StageSlot): TriageResponse | null {
    return this.triageState[slot].result;
  }

  getPersonaSession(slot: StageSlot): PersonaSessionState {
    return this.personaState[slot];
  }

  getTtsState(slot: StageSlot): TtsSlotState {
    return this.ttsState[slot];
  }

  getRemediationState(): RemediationState {
    return this.remediationState;
  }

  getQuickDemoState(): QuickDemoState {
    return this.quickDemoState;
  }

  getActiveDrawerTab(): DrawerTab {
    return this.activeDrawerTab;
  }

  setDrawerTab(tab: DrawerTab, options: { scrollIntoView?: boolean } = {}): void {
    this.activeDrawerTab = tab;
    this.root.querySelectorAll<HTMLButtonElement>('[data-drawer-tab]').forEach((btn) => {
      btn.setAttribute('aria-selected', String(btn.dataset.drawerTab === tab));
    });
    this.root.querySelectorAll<HTMLElement>('[data-drawer-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.drawerPanel !== tab;
    });
    if (options.scrollIntoView) {
      const drawer = this.root.querySelector<HTMLElement>('#workbench-drawer');
      drawer?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  cancelActiveRuns(): void {
    this.runToken += 1;
    if (this.empathyLensAutoActivated && this.empathyLensActive) {
      this.setEmpathyLens(false);
    }
    this.empathyLensAutoActivated = false;
    this.abortTtsPrewarm();
    if (this.quickDemoAbortController) {
      this.quickDemoAbortController.abort();
      this.quickDemoAbortController = null;
    }
    if (this.remediationAbortController) {
      this.remediationAbortController.abort();
      this.remediationAbortController = null;
    }
    this.stopPersonaRun();
    this.stopAllTts();
    if (
      this.remediationState.phase === 'synthesizing' ||
      this.remediationState.phase === 'mounting' ||
      this.remediationState.phase === 'verifying_triage' ||
      this.remediationState.phase === 'verifying_persona'
    ) {
      this.remediationState = {
        ...this.remediationState,
        phase: 'cancelled',
        error: null,
      };
      this.renderRemediationPanel();
    }
    if (this.quickDemoState.phase === 'running') {
      this.quickDemoState = {
        ...this.quickDemoState,
        phase: 'cancelled',
        activeStageId: null,
        stages: this.quickDemoState.stages.map((s) =>
          s.status === 'active' ? { ...s, status: 'skipped', detail: 'Cancelled' } : s
        ),
      };
      this.renderQuickDemoPanel();
    }
  }

  stopFullDemo(): void {
    this.cancelActiveRuns();
    this.announce('Stopped closed-loop demo sequence.');
  }

  dismissGlobalNotice(): void {
    this.globalNotice = null;
    if (this.quickDemoState.errorNotice) {
      this.quickDemoState = {
        ...this.quickDemoState,
        errorNotice: null,
      };
    }
    this.renderQuickDemoPanel();
  }

  async runFullClosedLoopDemo(): Promise<QuickDemoState> {
    this.clearBanner();
    if (!this.getSnapshot('before')) {
      this.globalNotice = classifyStudioError(
        new Error('Wait for the Before stage probe to initialize before starting the demo.'),
        { sourceStage: 'DOM Physics Probe' }
      );
      this.renderQuickDemoPanel();
      return this.quickDemoState;
    }

    this.cancelActiveRuns();
    if (!this.overlaysEnabled) {
      this.setOverlays(true);
    }
    const token = ++this.runToken;
    const controller = new AbortController();
    this.quickDemoAbortController = controller;
    this.globalNotice = null;

    // Reset downstream panels so judges see a crisp Before -> After closed-loop proof
    this.resetRemediationState();
    this.resetTriageState();
    this.resetPersonaSessions();
    this.resetTtsState();
    this.triageSlot = 'before';
    this.personaSlot = 'before';
    this.updateStageSubtitles(this.activeTarget.title, 'Waiting for patch');
    this.renderTriagePanel();
    this.renderPersonaPanel();
    this.renderRemediationPanel();

    const personaProfile = PERSONA_PROFILES[this.selectedPersona];
    if (this.viewportMode !== personaProfile.recommendedViewport) {
      await this.setViewportMode(personaProfile.recommendedViewport);
      if (token !== this.runToken || controller.signal.aborted) {
        return this.quickDemoState;
      }
    }

    this.announce(
      `Starting simulation and fix on ${this.activeTarget.title} with ${personaProfile.name}.`
    );

    try {
      const finalState = await runClosedLoopDemoSequence({
        targetTitle: this.activeTarget.title,
        personaName: personaProfile.name,
        signal: controller.signal,
        onStateChange: (next) => {
          if (token !== this.runToken) return;
          const prevStage = this.quickDemoState.activeStageId;
          const prevPhase = this.quickDemoState.phase;
          this.quickDemoState = next;
          if (next.activeStageId !== prevStage) {
            if (next.activeStageId === 'triage') {
              this.setDrawerTab('rubrics');
            } else if (next.activeStageId === 'persona_before') {
              this.setDrawerTab('agent');
              if (!this.empathyLensActive) {
                this.empathyLensAutoActivated = true;
                this.setEmpathyLens(true);
              }
            } else if (next.activeStageId === 'patch') {
              if (this.empathyLensAutoActivated && this.empathyLensActive) {
                this.setEmpathyLens(false);
              }
              this.empathyLensAutoActivated = false;
              this.setDrawerTab('diff');
            }
          }
          if (next.phase === 'cancelled' || next.phase === 'error') {
            if (this.empathyLensAutoActivated && this.empathyLensActive) {
              this.setEmpathyLens(false);
            }
            this.empathyLensAutoActivated = false;
            if (next.phase === 'cancelled' && next.activeStageId !== null) {
              this.quickDemoState = {
                ...next,
                activeStageId: null,
              };
            }
          }
          if (next.phase === 'completed' && prevPhase !== 'completed') {
            this.setDrawerTab('diff');
          }
          this.renderQuickDemoPanel();
          this.updateDrawerBadges();
        },
        runProbeBefore: async () => {
          const snap = await this.beforeBridge.runProbe();
          this.renderStageTelemetry('before', snap);
          this.syncTtsTranscripts();
          this.renderTtsPanel();
          this.renderInspector();
          return snap;
        },
        runTriageBefore: async (sig) => {
          this.triageSlot = 'before';
          const res = await this.runTriage('before', sig, { throwOnError: true });
          if (!res) {
            throw new Error('Decision-2 triage did not return a calibrated response.');
          }
          return res;
        },
        runPersonaBefore: async (sig) => {
          this.personaSlot = 'before';
          if (!this.empathyLensActive) {
            this.empathyLensAutoActivated = true;
            this.setEmpathyLens(true);
          }
          try {
            const session = await this.runPersona('before', {
              resetBeforeRun: true,
              stepDelayMs: 120,
              externalSignal: sig,
            });
            if (session.status === 'error') {
              throw new Error(session.error ?? 'Autonomous persona step failed.');
            }
            return session;
          } finally {
            if (this.empathyLensAutoActivated && this.empathyLensActive) {
              this.setEmpathyLens(false);
            }
            this.empathyLensAutoActivated = false;
          }
        },
        runPatchAndMount: async (sig) => {
          if (this.empathyLensAutoActivated && this.empathyLensActive) {
            this.setEmpathyLens(false);
          }
          this.empathyLensAutoActivated = false;
          const beforeSnap = this.getSnapshot('before');
          if (!beforeSnap) {
            throw new Error('Before stage probe snapshot unavailable for remediation.');
          }
          this.remediationState = {
            ...this.remediationState,
            phase: 'synthesizing',
            error: null,
            verification: null,
          };
          this.renderRemediationPanel();

          const cleanBeforeHtml = stripProbeArtifactsFromHtml(this.activeTarget.html);
          const screenshot = await captureHtmlViewportScreenshot(cleanBeforeHtml, {
            width: Math.round(beforeSnap.viewport_width || 1024),
            height: Math.round(beforeSnap.viewport_height || 430),
          });

          const res = await requestRemediation(
            {
              original_html: cleanBeforeHtml,
              target_title: this.activeTarget.title,
              user_goal: this.activeTarget.user_goal,
              persona_id: this.selectedPersona,
              deep_repair: this.remediationState.deepRepair,
              probe: beforeSnap,
              triage_summary: this.triageState.before.result,
              failed_trace: serializeFailedTrace(this.personaState.before.steps),
              ...(screenshot
                ? {
                    screenshot_base64: screenshot.base64,
                    screenshot_mime_type: screenshot.mimeType,
                  }
                : {}),
            },
            boundFetch,
            sig
          );

          if (token !== this.runToken || sig.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }

          this.remediationState = {
            ...this.remediationState,
            phase: 'mounting',
            result: res,
            error: null,
          };
          this.pushLog(
            'after',
            'REMEDIATE',
            `${res.model_used}${res.escalated ? ' [ESCALATED]' : ''} (${res.latency_ms}ms): ${res.change_summary}`,
            null,
            null,
            false,
            beforeSnap.defects.length
          );
          this.renderRemediationPanel();
          this.updateStageSubtitles(
            this.activeTarget.title,
            `Patched via ${res.model_used} (${res.latency_ms}ms)`
          );

          const afterSnapshot = await this.loadAfterHtml(res.patched_html, {
            isPlaceholder: false,
          });
          return { remediation: res, afterSnapshot };
        },
        runVerifyAfter: async (sig) => {
          await this.verifyAfterStageInternal(token, sig);
          const verification =
            this.remediationState.verification ??
            computeVerificationSummary({
              beforeSnap: this.getSnapshot('before'),
              afterSnap: this.getSnapshot('after'),
              beforeTriage: this.triageState.before.result,
              afterTriage: this.triageState.after.result,
              beforePersona: this.personaState.before,
              afterPersona: this.personaState.after,
            });
          return {
            afterTriage: this.triageState.after.result,
            afterPersona: this.personaState.after,
            verification,
          };
        },
      });

      if (token === this.runToken) {
        this.quickDemoState = finalState;
        if (finalState.phase === 'completed') {
          this.pushLog(
            'after',
            'DEMO',
            `Closed-loop demo finished in ${((finalState.totalElapsedMs ?? 0) / 1000).toFixed(1)}s — ${finalState.proofHeadline ?? 'Verified'}`,
            null,
            this.getSnapshot('after')?.active_node_id ?? null,
            this.getSnapshot('after')?.modal_trap_detected ?? false,
            finalState.summaryMetrics.afterDefects ?? 0
          );
          this.renderInspector();
          this.announce(finalState.proofHeadline ?? 'Closed-loop demo completed.');
          if (this.hasMountedAfterPatch()) {
            void this.prewarmTtsInBackground(token);
          }
        } else if (finalState.phase === 'error' && finalState.errorNotice) {
          this.announce(`Demo halted: ${finalState.errorNotice.title}`);
        }
        this.renderQuickDemoPanel();
      }
      return finalState;
    } finally {
      if (this.quickDemoAbortController === controller) {
        this.quickDemoAbortController = null;
      }
    }
  }

  cancelRemediation(): void {
    const wasActive =
      this.remediationState.phase === 'synthesizing' ||
      this.remediationState.phase === 'mounting' ||
      this.remediationState.phase === 'verifying_triage' ||
      this.remediationState.phase === 'verifying_persona';
    this.cancelActiveRuns();
    if (wasActive) {
      this.announce('Cancelled active remediation and verification sequence.');
    }
  }

  async runRemediation(
    options: { deepRepair?: boolean; autoVerify?: boolean } = {}
  ): Promise<RemediateResponse | null> {
    this.clearBanner();
    const beforeSnap = this.getSnapshot('before');
    if (!beforeSnap) {
      this.remediationState = {
        ...this.remediationState,
        phase: 'error',
        error: 'Wait for the Before stage probe to finish before synthesizing a patch.',
      };
      this.renderRemediationPanel();
      return null;
    }

    this.cancelActiveRuns();
    if (!this.overlaysEnabled) {
      this.setOverlays(true);
    }
    const token = ++this.runToken;
    const controller = new AbortController();
    this.remediationAbortController = controller;

    const deepRepair = options.deepRepair ?? this.remediationState.deepRepair;
    const autoVerify = options.autoVerify ?? this.remediationState.autoVerify;

    this.remediationState = {
      ...this.remediationState,
      phase: 'synthesizing',
      deepRepair,
      autoVerify,
      error: null,
      verification: null,
    };
    this.setDrawerTab('diff');
    this.renderRemediationPanel();
    this.announce('Synthesizing surgical remediation patch with Gemini…');

    try {
      const cleanBeforeHtml = stripProbeArtifactsFromHtml(this.activeTarget.html);
      const screenshot = await captureHtmlViewportScreenshot(cleanBeforeHtml, {
        width: Math.round(beforeSnap.viewport_width || 1024),
        height: Math.round(beforeSnap.viewport_height || 430),
      });

      const res = await requestRemediation(
        {
          original_html: cleanBeforeHtml,
          target_title: this.activeTarget.title,
          user_goal: this.activeTarget.user_goal,
          persona_id: this.selectedPersona,
          deep_repair: deepRepair,
          probe: beforeSnap,
          triage_summary: this.triageState.before.result,
          failed_trace: serializeFailedTrace(this.personaState.before.steps),
          ...(screenshot
            ? {
                screenshot_base64: screenshot.base64,
                screenshot_mime_type: screenshot.mimeType,
              }
            : {}),
        },
        boundFetch,
        controller.signal
      );

      if (token !== this.runToken || controller.signal.aborted) {
        return null;
      }

      this.remediationState = {
        ...this.remediationState,
        phase: 'mounting',
        result: res,
        error: null,
      };
      this.pushLog(
        'after',
        'REMEDIATE',
        `${res.model_used}${res.escalated ? ' [ESCALATED]' : ''} (${res.latency_ms}ms): ${res.change_summary}`,
        null,
        null,
        false,
        beforeSnap.defects.length
      );
      this.renderRemediationPanel();
      this.renderInspector();

      this.updateStageSubtitles(
        this.activeTarget.title,
        `Patched via ${res.model_used} (${res.latency_ms}ms)`
      );
      await this.loadAfterHtml(res.patched_html, { isPlaceholder: false });

      if (token !== this.runToken || controller.signal.aborted) {
        return res;
      }

      if (autoVerify) {
        await this.verifyAfterStageInternal(token, controller.signal);
      } else {
        const verification = computeVerificationSummary({
          beforeSnap: this.getSnapshot('before'),
          afterSnap: this.getSnapshot('after'),
          beforeTriage: this.triageState.before.result,
          afterTriage: this.triageState.after.result,
          beforePersona: this.personaState.before,
          afterPersona: this.personaState.after,
        });
        this.remediationState = {
          ...this.remediationState,
          phase: 'verified',
          completedAt: nowStamp(),
          verification,
        };
        this.renderRemediationPanel();
        this.announce(`Mounted remediated HTML into After stage (${verification.afterDefects} defects).`);
      }

      return res;
    } catch (err) {
      if (
        token !== this.runToken ||
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return null;
      }
      const message =
        err instanceof RemediateApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Code remediation failed.';
      this.remediationState = {
        ...this.remediationState,
        phase: 'error',
        error: message,
      };
      this.maybeSurfaceGlobalNotice(err, 'Surgical Remediation');
      this.renderRemediationPanel();
      this.announce(`Remediation failed: ${message}`);
      return null;
    } finally {
      if (this.remediationAbortController === controller) {
        this.remediationAbortController = null;
      }
    }
  }

  async reverifyAfterStage(): Promise<void> {
    if (!this.getSnapshot('after')) return;
    this.cancelActiveRuns();
    if (!this.overlaysEnabled) {
      this.setOverlays(true);
    }
    const token = ++this.runToken;
    const controller = new AbortController();
    this.remediationAbortController = controller;

    try {
      await this.verifyAfterStageInternal(token, controller.signal);
    } finally {
      if (this.remediationAbortController === controller) {
        this.remediationAbortController = null;
      }
    }
  }

  private async verifyAfterStageInternal(token: number, signal: AbortSignal): Promise<void> {
    if (token !== this.runToken || signal.aborted) return;

    this.remediationState = {
      ...this.remediationState,
      phase: 'verifying_triage',
      error: null,
    };
    this.triageSlot = 'after';
    this.renderRemediationPanel();
    this.renderTriagePanel();

    await this.runTriage('after', signal);
    if (token !== this.runToken || signal.aborted) return;

    this.remediationState = {
      ...this.remediationState,
      phase: 'verifying_persona',
    };
    this.personaSlot = 'after';
    this.renderRemediationPanel();
    this.renderPersonaPanel();

    await this.runPersona('after', {
      resetBeforeRun: true,
      stepDelayMs: 120,
      externalSignal: signal,
    });
    if (token !== this.runToken || signal.aborted) return;

    const afterSnap = this.getSnapshot('after');
    this.propagateConfirmedBeforeTrap(this.personaState.before);
    if (
      afterSnap &&
      afterSnap.defects.length === 0 &&
      !afterSnap.modal_trap_detected &&
      this.triageState.after.result
    ) {
      this.triageState.after = {
        ...this.triageState.after,
        stale: false,
      };
      this.triageSnapshotSignatures.after = this.buildTriageSnapshotSignature(afterSnap);
    }

    const verification = computeVerificationSummary({
      beforeSnap: this.getSnapshot('before'),
      afterSnap,
      beforeTriage: this.triageState.before.result,
      afterTriage: this.triageState.after.result,
      beforePersona: this.personaState.before,
      afterPersona: this.personaState.after,
    });

    this.remediationState = {
      ...this.remediationState,
      phase: 'verified',
      completedAt: nowStamp(),
      verification,
      error: null,
    };
    this.pushLog(
      'after',
      'VERIFY',
      verification.headline,
      null,
      afterSnap?.active_node_id ?? null,
      afterSnap?.modal_trap_detected ?? false,
      verification.afterDefects
    );
    this.syncTtsTranscripts();
    if (afterSnap) {
      this.renderStageTelemetry('after', afterSnap);
    }
    this.renderTriagePanel();
    this.renderTtsPanel();
    this.renderRemediationPanel();
    this.renderInspector();
    this.announce(verification.headline);
  }

  setPersona(personaId: PersonaId): void {
    if (this.isPersonaRunning() || this.quickDemoState.phase === 'running') return;
    this.selectedPersona = personaId;
    this.resetPersonaSessions();
    this.setEmpathyLens(this.empathyLensActive);
    this.syncClarityPersonaPills();
    this.renderAfterPreviewCard();
    this.renderQuickDemoPanel();
    this.announce(`Selected autonomous persona: ${PERSONA_PROFILES[personaId].name}`);
  }

  stopPersonaRun(): void {
    if (this.empathyLensAutoActivated && this.empathyLensActive) {
      this.setEmpathyLens(false);
    }
    this.empathyLensAutoActivated = false;
    if (this.personaAbortController) {
      this.personaAbortController.abort();
      this.personaAbortController = null;
    }
    let changed = false;
    for (const slot of ['before', 'after'] as const) {
      if (this.personaState[slot].status === 'running') {
        this.personaState[slot] = {
          ...this.personaState[slot],
          status: 'stopped',
        };
        changed = true;
      }
    }
    if (changed) {
      this.renderPersonaPanel();
    }
  }

  resetPersonaSlot(slot: StageSlot): void {
    if (this.personaState[slot].status === 'running') {
      this.stopPersonaRun();
    }
    this.personaState[slot] = createInitialPersonaSession(
      this.selectedPersona,
      DEFAULT_PERSONA_MAX_STEPS
    );
    this.renderPersonaPanel();
  }

  async runPersona(
    slot: StageSlot,
    options: { resetBeforeRun?: boolean; stepDelayMs?: number; externalSignal?: AbortSignal } = {}
  ): Promise<PersonaSessionState> {
    this.clearBanner();
    if (this.isPersonaRunning()) {
      this.stopPersonaRun();
    }

    if (!this.overlaysEnabled) {
      this.setOverlays(true);
    }

    const existing = this.personaState[slot];
    const shouldReset =
      options.resetBeforeRun !== false &&
      (existing.steps.length > 0 ||
        existing.persona_id !== this.selectedPersona ||
        existing.status !== 'idle');

    const initialSession = shouldReset
      ? createInitialPersonaSession(this.selectedPersona, DEFAULT_PERSONA_MAX_STEPS)
      : { ...existing, persona_id: this.selectedPersona };

    this.personaSlot = slot;
    this.personaState[slot] = initialSession;
    this.renderPersonaPanel();

    const controller = new AbortController();
    this.personaAbortController = controller;
    const onExternalAbort = () => controller.abort();
    if (options.externalSignal) {
      if (options.externalSignal.aborted) {
        controller.abort();
      } else {
        options.externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const driver = this.buildPersonaDriver(slot, controller.signal, options.stepDelayMs ?? 380);

    try {
      const finalState = await runPersonaSessionLoop(initialSession, driver);
      this.personaState[slot] = finalState;
      if (slot === 'before') {
        this.propagateConfirmedBeforeTrap(finalState);
        this.renderTriagePanel();
      }
      this.renderPersonaPanel();
      this.announcePersonaOutcome(slot, finalState);
      return finalState;
    } finally {
      options.externalSignal?.removeEventListener('abort', onExternalAbort);
      if (this.personaAbortController === controller) {
        this.personaAbortController = null;
      }
    }
  }

  async stepPersonaOnce(slot: StageSlot): Promise<PersonaSessionState> {
    if (this.isPersonaRunning()) {
      return this.personaState[slot];
    }

    if (!this.overlaysEnabled) {
      this.setOverlays(true);
    }

    this.personaSlot = slot;
    const current =
      this.personaState[slot].persona_id === this.selectedPersona
        ? this.personaState[slot]
        : createInitialPersonaSession(this.selectedPersona, DEFAULT_PERSONA_MAX_STEPS);

    const controller = new AbortController();
    this.personaAbortController = controller;
    const driver = this.buildPersonaDriver(slot, controller.signal, 0);

    try {
      const { state } = await executeSinglePersonaTurn(current, driver);
      this.personaState[slot] = state;
      this.renderPersonaPanel();
      if (state.status === 'blocked' || state.status === 'goal_reached') {
        this.announcePersonaOutcome(slot, state);
      }
      return state;
    } finally {
      if (this.personaAbortController === controller) {
        this.personaAbortController = null;
      }
    }
  }

  async runTriage(
    slot: StageSlot,
    signal?: AbortSignal,
    options: { throwOnError?: boolean } = {}
  ): Promise<TriageResponse | null> {
    const snap = this.getSnapshot(slot);
    if (!snap) {
      const msg = `Wait for the ${slot} stage probe to complete before running triage.`;
      this.triageState[slot] = {
        ...this.triageState[slot],
        loading: false,
        error: msg,
      };
      this.renderTriagePanel();
      if (options.throwOnError) {
        throw new Error(msg);
      }
      return null;
    }

    this.triageState[slot] = {
      ...this.triageState[slot],
      loading: true,
      error: null,
    };
    this.renderTriagePanel();

    try {
      const stageTitle =
        slot === 'before'
          ? this.activeTarget.title
          : `${this.activeTarget.title} (After Remediation)`;
      const res = await runRubricTriage(
        {
          target_title: stageTitle,
          user_goal: this.activeTarget.user_goal,
          probe: snap,
        },
        boundFetch,
        signal
      );

      if (signal?.aborted) {
        this.triageState[slot] = {
          ...this.triageState[slot],
          loading: false,
        };
        this.renderTriagePanel();
        return null;
      }

      this.decisionModelName = res.model;
      this.globalNotice = null;
      this.triageState[slot] = {
        loading: false,
        stale: false,
        error: null,
        result: res,
        evaluated_at: nowStamp(),
      };
      this.triageSnapshotSignatures[slot] = this.buildTriageSnapshotSignature(snap);

      const focusLabel = res.answers.focus_escapability.choice ?? 'unknown';
      const clipScore = (res.answers.visual_clipping.score ?? 0).toFixed(2);
      const srScore = (res.answers.screen_reader_clarity.score ?? 0).toFixed(2);
      const plainScore = (res.answers.plain_language_clarity.score ?? 0).toFixed(2);

      this.pushLog(
        slot,
        'TRIAGE',
        `${res.model} (${res.latency_ms}ms, ${res.input_tokens} in / ${res.output_tokens} out): focus=${focusLabel}, clip=${clipScore}, sr=${srScore}, plain=${plainScore}`,
        snap.active_node_id,
        snap.active_node_id,
        snap.modal_trap_detected,
        snap.defects.length
      );
      this.renderTriagePanel();
      this.renderRemediationPanel();
      this.renderQuickDemoPanel();
      this.renderInspector();
      this.announce(
        `Calibrated triage completed for ${slot} stage in ${res.latency_ms} milliseconds with zero output tokens.`
      );
      return res;
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        this.triageState[slot] = {
          ...this.triageState[slot],
          loading: false,
        };
        this.renderTriagePanel();
        if (options.throwOnError) {
          throw err;
        }
        return null;
      }
      const message =
        err instanceof TriageApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to run calibrated triage.';
      this.triageState[slot] = {
        ...this.triageState[slot],
        loading: false,
        error: message,
      };
      this.maybeSurfaceGlobalNotice(err, 'Decision-2 Triage');
      this.renderTriagePanel();
      this.announce(`Triage failed for ${slot} stage: ${message}`);
      if (options.throwOnError) {
        throw err;
      }
      return null;
    }
  }

  async runTriageBoth(): Promise<void> {
    await Promise.all([this.runTriage('before'), this.runTriage('after')]);
  }

  getViewportMode(): ViewportMode {
    return this.viewportMode;
  }

  private applyViewportModeUi(mode: ViewportMode): void {
    this.viewportMode = mode;
    this.beforeFrame.dataset.mode = mode;
    this.afterFrame.dataset.mode = mode;

    this.root.querySelectorAll<HTMLButtonElement>('[data-vp-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.vpMode === mode));
    });
  }

  private setInspectorSlot(slot: StageSlot): void {
    this.inspectorSlot = slot;
    this.root.querySelectorAll<HTMLButtonElement>('[data-inspector-slot]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.inspectorSlot === slot));
    });
  }

  private renderBeforeBootTelemetry(): void {
    const metaEl = this.root.querySelector<HTMLElement>('#meta-before');
    if (!metaEl) return;
    const score = this.activeTarget.naive_linter_score;
    const linterPill =
      score !== null
        ? `<span class="metric-pill clean linter-score-pill" data-linter-score="${score}" title="Score from traditional static HTML/ARIA tag checks">Static Linter: ${score}/100 ✓</span>`
        : '';
    metaEl.innerHTML = `${linterPill}<span class="metric-pill">Scanning…</span>`;
  }

  private renderAfterPlaceholderTelemetry(): void {
    const metaEl = this.root.querySelector<HTMLElement>('#meta-after');
    if (metaEl) {
      metaEl.innerHTML = `<span class="metric-pill warn" data-after-placeholder-badge="true">Waiting for patch</span>`;
    }
    const select = this.root.querySelector<HTMLSelectElement>('#node-select-after');
    if (select) {
      select.innerHTML = `<option value="">Waiting for patch…</option>`;
    }
  }

  private waitAnimationFrame(): Promise<void> {
    if (typeof requestAnimationFrame !== 'function') {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }

  async setViewportMode(mode: ViewportMode): Promise<void> {
    this.applyViewportModeUi(mode);

    // Wait one animation frame so iframe container dimensions settle before probing
    await this.waitAnimationFrame();

    const [beforeSnap, afterSnap] = await Promise.all([
      this.beforeBridge.setViewportMode(mode).catch(() => null),
      this.afterBridge.setViewportMode(mode).catch(() => null),
    ]);

    if (beforeSnap) {
      this.renderStageTelemetry('before', beforeSnap);
      this.markTriageStale('before');
      this.pushLog(
        'before',
        'VIEWPORT',
        `Switched viewport to ${mode} (${beforeSnap.viewport_width}x${beforeSnap.viewport_height})`,
        beforeSnap.active_node_id,
        beforeSnap.active_node_id,
        beforeSnap.modal_trap_detected,
        beforeSnap.defects.length
      );
    }
    if (afterSnap) {
      this.renderStageTelemetry('after', afterSnap);
      this.markTriageStale('after');
    }
    this.syncTtsTranscripts();
    this.renderTriagePanel();
    this.renderTtsPanel();
    this.renderPersonaPanel();
    this.renderInspector();
    this.announce(`Viewport switched to ${mode}`);
  }

  async executeAction(
    slot: StageSlot,
    action: ProbeActionType,
    targetNodeId?: string | null
  ): Promise<ActionExecutionResult> {
    this.flashKeystrokeHud(slot, action, targetNodeId);
    const bridge = slot === 'before' ? this.beforeBridge : this.afterBridge;
    const result = await bridge.executeAction(action, targetNodeId ?? null);
    this.renderStageTelemetry(slot, result.snapshot);
    this.syncTriageStaleFromSnapshot(slot, result.snapshot);
    this.syncTtsTranscripts();
    this.renderTriagePanel();
    this.renderTtsPanel();
    this.pushLog(
      slot,
      action,
      result.effect,
      result.previous_node_id,
      result.active_node_id,
      result.modal_trap_detected,
      result.snapshot.defects.length
    );
    this.renderInspector();
    this.announce(`${slot} stage: ${result.effect}`);
    return result;
  }

  async reprobeBoth(): Promise<void> {
    const [b, a] = await Promise.all([
      this.beforeBridge.runProbe().catch(() => null),
      this.afterBridge.runProbe().catch(() => null),
    ]);
    if (b) this.renderStageTelemetry('before', b);
    if (a) this.renderStageTelemetry('after', a);
    this.syncTtsTranscripts();
    this.renderTtsPanel();
    this.renderInspector();
    this.announce('Re-probed Before and After stages');
  }

  isOverlaysEnabled(): boolean {
    return this.overlaysEnabled;
  }

  isEmpathyLensActive(): boolean {
    return this.empathyLensActive;
  }

  getEffectiveEmpathyLensMode(): EmpathyLensMode {
    return this.empathyLensActive ? empathyLensForPersona(this.selectedPersona) : 'off';
  }

  setEmpathyLens(active: boolean): void {
    this.empathyLensActive = active;
    const mode = this.getEffectiveEmpathyLensMode();
    const btn = this.root.querySelector<HTMLButtonElement>('#empathy-lens-btn');
    if (btn) {
      btn.setAttribute('aria-pressed', String(active));
      btn.dataset.lensMode = mode;
      btn.textContent = active ? 'Empathy Lens: Active' : 'Empathy Lens: Off';
      btn.title = `${empathyLensDescription(this.selectedPersona)} (${active ? 'Active' : 'Click to preview'})`;
    }

    const beforeIframe = this.root.querySelector<HTMLIFrameElement>('#iframe-before');
    if (beforeIframe) {
      beforeIframe.classList.toggle('empathy-low-vision', mode === 'low_vision');
    }
    if (this.beforeFrame) {
      this.beforeFrame.dataset.empathyLens = mode;
    }

    const badge = this.root.querySelector<HTMLElement>('#empathy-lens-badge-before');
    if (badge) {
      badge.hidden = mode !== 'low_vision';
    }

    if (this.beforeBridge) {
      this.beforeBridge.setEmpathyLens(mode);
    }
  }

  flashKeystrokeHud(
    slot: StageSlot,
    action: ProbeActionType,
    targetNodeId?: string | null
  ): void {
    const hud = this.root.querySelector<HTMLElement>(`#keystroke-hud-${slot}`);
    if (!hud) return;

    const existingTimer = this.keystrokeHudTimers[slot];
    if (existingTimer !== null) {
      window.clearTimeout(existingTimer);
      this.keystrokeHudTimers[slot] = null;
    }

    const formatted = formatKeystrokeHud(action);
    const nodeSuffix =
      action === 'CLICK_ID' && targetNodeId
        ? `<span class="keystroke-node mono">${escapeHtml(targetNodeId)}</span>`
        : '';

    hud.hidden = false;
    hud.dataset.action = action;
    hud.className = `keystroke-hud tone-${formatted.tone}`;
    hud.innerHTML = `<kbd class="keystroke-cap mono">${escapeHtml(formatted.keycap)}</kbd>${nodeSuffix}`;
    // Retrigger keyframe animation cleanly when consecutive actions occur rapidly
    void hud.offsetWidth;
    hud.classList.add('is-flashing');

    this.keystrokeHudTimers[slot] = window.setTimeout(() => {
      hud.hidden = true;
      hud.classList.remove('is-flashing');
      this.keystrokeHudTimers[slot] = null;
    }, 1150);
  }

  private triggerAfterRevealFlash(): void {
    const flashEl = this.root.querySelector<HTMLElement>('#after-reveal-flash');
    if (this.afterRevealTimer !== null) {
      window.clearTimeout(this.afterRevealTimer);
      this.afterRevealTimer = null;
    }
    this.afterFrame.classList.remove('is-reveal-flash');
    if (flashEl) {
      flashEl.classList.remove('is-active');
      void flashEl.offsetWidth;
      flashEl.classList.add('is-active');
    }
    void this.afterFrame.offsetWidth;
    this.afterFrame.classList.add('is-reveal-flash');

    this.afterRevealTimer = window.setTimeout(() => {
      this.afterFrame.classList.remove('is-reveal-flash');
      flashEl?.classList.remove('is-active');
      this.afterRevealTimer = null;
    }, 900);
  }

  setOverlays(enabled: boolean): void {
    this.overlaysEnabled = enabled;
    const btn = this.root.querySelector<HTMLButtonElement>('#toggle-overlays-btn');
    if (btn) {
      btn.setAttribute('aria-pressed', String(enabled));
      btn.textContent = enabled ? 'Overlays: On' : 'Overlays: Off';
    }
    this.beforeBridge.setOverlays(enabled);
    this.afterBridge.setOverlays(enabled);
    const beforeSnap = this.beforeBridge.snapshot;
    if (beforeSnap) {
      this.renderStageTelemetry('before', beforeSnap);
    }
  }

  setManualControls(visible: boolean): void {
    this.showManualControls = visible;
    const btn = this.root.querySelector<HTMLButtonElement>('#toggle-manual-controls-btn');
    if (btn) {
      btn.setAttribute('aria-pressed', String(visible));
      btn.setAttribute('aria-expanded', String(visible));
    }
    this.root.querySelectorAll<HTMLElement>('[data-manual-controls-bar]').forEach((bar) => {
      bar.hidden = !visible;
    });
  }

  openCustomDrawer(): void {
    const drawer = this.mustQuery<HTMLElement>('#custom-html-drawer');
    const titleInput = this.mustQuery<HTMLInputElement>('#custom-title-input');
    const goalInput = this.mustQuery<HTMLInputElement>('#custom-goal-input');
    const htmlArea = this.mustQuery<HTMLTextAreaElement>('#custom-html-textarea');
    const errEl = this.mustQuery<HTMLElement>('#custom-drawer-error');
    const urlErrEl = this.root.querySelector<HTMLElement>('#url-modal-error');
    const urlInput = this.root.querySelector<HTMLInputElement>('#url-loader-input');

    titleInput.value = this.activeTarget.title;
    goalInput.value = this.activeTarget.user_goal;
    htmlArea.value = this.activeTarget.html;
    if (urlInput && this.activeTarget.source_url) {
      urlInput.value = this.activeTarget.source_url;
    }
    errEl.hidden = true;
    errEl.textContent = '';
    if (urlErrEl) {
      urlErrEl.hidden = true;
      urlErrEl.textContent = '';
    }
    this.updateCustomByteCounter(htmlArea.value);

    drawer.hidden = false;
    this.drawerOpen = true;
    (urlInput ?? htmlArea).focus();
  }

  closeCustomDrawer(): void {
    const drawer = this.mustQuery<HTMLElement>('#custom-html-drawer');
    drawer.hidden = true;
    this.drawerOpen = false;
    const opener = this.root.querySelector<HTMLButtonElement>('#open-custom-drawer-btn');
    opener?.focus();
  }

  destroy(): void {
    this.cancelActiveRuns();
    this.revokeTtsUrls();
    if (this.copiedDiffTimer !== null) {
      window.clearTimeout(this.copiedDiffTimer);
      this.copiedDiffTimer = null;
    }
    for (const slot of ['before', 'after'] as const) {
      if (this.keystrokeHudTimers[slot] !== null) {
        window.clearTimeout(this.keystrokeHudTimers[slot]!);
        this.keystrokeHudTimers[slot] = null;
      }
    }
    if (this.afterRevealTimer !== null) {
      window.clearTimeout(this.afterRevealTimer);
      this.afterRevealTimer = null;
    }
    document.removeEventListener('keydown', this.handleGlobalKeydown);
    this.beforeBridge.destroy();
    this.afterBridge.destroy();
  }

  private handleGlobalKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.prReportModalOpen) {
      event.preventDefault();
      this.closePrReportPreview();
      return;
    }
    if (event.key === 'Escape' && this.drawerOpen) {
      event.preventDefault();
      this.closeCustomDrawer();
    }
  };

  private renderShell(): void {
    const vpButtons = VIEWPORT_MODES.map(
      (item) => `
        <button
          type="button"
          class="seg-btn"
          data-vp-mode="${item.mode}"
          aria-pressed="${item.mode === this.viewportMode}"
          title="${escapeHtml(item.title)}"
        >${escapeHtml(item.label)}</button>`
    ).join('');

    const clarityPersonaButtons = CLARITY_PERSONA_PILLS.map(
      (item) => `
        <button
          type="button"
          class="clarity-persona-pill"
          data-clarity-persona-id="${item.id}"
          aria-pressed="${item.id === this.selectedPersona}"
          title="${escapeHtml(item.title)}"
        >${escapeHtml(item.label)}</button>`
    ).join('');

    this.root.innerHTML = `
      <div class="studio-shell">
        <a class="skip-link" href="#studio-main">Skip to main workspace</a>
        <header class="studio-topbar">
          <div class="topbar-left">
            <div class="brand-cluster" id="health-pill" title="Checking backend status…">
              <div class="brand-logo" aria-hidden="true">B0</div>
              <h1 class="brand-title">BarrierZero</h1>
              <span class="health-dot" id="health-dot" aria-label="API status"></span>
              <span id="health-text" class="sr-only">Checking API…</span>
            </div>

            <div class="topbar-target-group">
              <div
                id="topbar-target-switcher"
                class="segmented-control target-switcher"
                role="group"
                aria-label="Target websites"
              ></div>
              <button
                type="button"
                id="open-custom-drawer-btn"
                class="btn btn-toolbar"
                aria-pressed="false"
                title="Load a public URL or paste custom HTML/CSS"
              >URL / HTML</button>
            </div>
          </div>

          <div class="topbar-right">
            <div class="segmented-control viewport-switcher" role="group" aria-label="Viewport mode">
              ${vpButtons}
            </div>

            <div class="topbar-cta-group">
              <button
                type="button"
                id="run-full-demo-btn"
                class="btn-primary-cta"
                disabled
              >
                <span class="cta-icon" aria-hidden="true">▶</span>
                <span class="cta-label">Simulate &amp; Fix</span>
              </button>
              <button
                type="button"
                id="stop-full-demo-btn"
                class="btn btn-sm btn-danger"
                hidden
              >Stop</button>
            </div>
          </div>
        </header>

        <section class="clarity-strip" id="clarity-strip" aria-label="Product overview and persona selector">
          <p class="clarity-strip-text">AI tests your website as a blind, low-vision, or non-native user — then patches the code live.</p>
          <div class="clarity-persona-pills" id="clarity-persona-pills" role="group" aria-label="Select AI test persona">
            ${clarityPersonaButtons}
          </div>
        </section>

        <main id="studio-main" class="studio-main" tabindex="-1">
          <section id="quick-demo-slot" class="stage-status-slot" aria-label="Simulation status"></section>
          <section id="live-caption-slot" class="live-caption-slot" aria-live="polite" aria-atomic="true"></section>

          <section class="split-stage-grid" aria-label="Before and After live sandboxed viewports">
            ${this.renderStageCard('before', 'Before')}
            ${this.renderStageCard('after', 'After')}
          </section>

          <section class="workbench-drawer" id="workbench-drawer" aria-label="Inspection panels">
            <div class="workbench-drawer-bar">
              <div class="workbench-drawer-tabs" role="tablist" aria-label="Inspector sections">
                <button
                  type="button"
                  class="drawer-tab-btn"
                  role="tab"
                  id="drawer-tab-agent"
                  data-drawer-tab="agent"
                  aria-controls="drawer-panel-agent"
                  aria-selected="${this.activeDrawerTab === 'agent'}"
                >
                  <span>Agent &amp; Audio</span>
                  <span class="drawer-tab-badge" id="drawer-badge-agent" hidden></span>
                </button>
                <button
                  type="button"
                  class="drawer-tab-btn"
                  role="tab"
                  id="drawer-tab-rubrics"
                  data-drawer-tab="rubrics"
                  aria-controls="drawer-panel-rubrics"
                  aria-selected="${this.activeDrawerTab === 'rubrics'}"
                >
                  <span>Rubric Scores</span>
                  <span class="drawer-tab-badge" id="drawer-badge-rubrics" hidden></span>
                </button>
                <button
                  type="button"
                  class="drawer-tab-btn"
                  role="tab"
                  id="drawer-tab-diff"
                  data-drawer-tab="diff"
                  aria-controls="drawer-panel-diff"
                  aria-selected="${this.activeDrawerTab === 'diff'}"
                >
                  <span>Code Diff</span>
                  <span class="drawer-tab-badge" id="drawer-badge-diff" hidden></span>
                </button>
              </div>

              <div class="workbench-drawer-tools">
                <button
                  type="button"
                  id="toggle-manual-controls-btn"
                  class="btn btn-sm"
                  aria-pressed="false"
                  aria-expanded="false"
                  title="Show or hide manual keyboard and click controls below both viewports"
                >Manual Controls</button>
                <button type="button" id="toggle-overlays-btn" class="btn btn-sm" aria-pressed="${this.overlaysEnabled}">${this.overlaysEnabled ? 'Overlays: On' : 'Overlays: Off'}</button>
                <button type="button" id="reprobe-btn" class="btn btn-sm">Re-Scan</button>
              </div>
            </div>

            <div class="workbench-drawer-body">
              <div
                id="drawer-panel-agent"
                class="drawer-tab-panel"
                role="tabpanel"
                aria-labelledby="drawer-tab-agent"
                data-drawer-panel="agent"
                ${this.activeDrawerTab !== 'agent' ? 'hidden' : ''}
              >
                <div id="persona-slot" class="persona-slot"></div>
                <div id="tts-slot" class="tts-slot"></div>
              </div>

              <div
                id="drawer-panel-rubrics"
                class="drawer-tab-panel"
                role="tabpanel"
                aria-labelledby="drawer-tab-rubrics"
                data-drawer-panel="rubrics"
                ${this.activeDrawerTab !== 'rubrics' ? 'hidden' : ''}
              >
                <div id="triage-slot" class="triage-slot"></div>

                <details class="dom-diagnostics-details">
                  <summary class="dom-diagnostics-summary">
                    <span>DOM Tree, Defects &amp; Raw Snapshot Inspector</span>
                    <span class="mono dom-diagnostics-hint" id="dom-diagnostics-summary-count"></span>
                  </summary>
                  <section class="inspector-dock" aria-label="DOM and Accessibility Inspector">
                    <div class="inspector-header">
                      <div class="inspector-tabs" role="tablist" aria-label="Inspector views">
                        <button type="button" class="tab-btn" role="tab" data-tab="defects" aria-selected="true">Defects &amp; Delta</button>
                        <button type="button" class="tab-btn" role="tab" data-tab="a11y" aria-selected="false">Accessibility Tree</button>
                        <button type="button" class="tab-btn" role="tab" data-tab="log" aria-selected="false">Action Timeline</button>
                        <button type="button" class="tab-btn" role="tab" data-tab="json" aria-selected="false">Snapshot JSON</button>
                      </div>
                      <div class="topbar-controls">
                        <div class="segmented-control" role="group" aria-label="Inspector stage focus">
                          <button type="button" class="seg-btn" data-inspector-slot="before" aria-pressed="true">Before</button>
                          <button type="button" class="seg-btn" data-inspector-slot="after" aria-pressed="false">After</button>
                        </div>
                        <button type="button" class="btn btn-sm" id="copy-json-btn">Copy JSON</button>
                      </div>
                    </div>
                    <div class="inspector-body" id="inspector-body"></div>
                  </section>
                </details>
              </div>

              <div
                id="drawer-panel-diff"
                class="drawer-tab-panel"
                role="tabpanel"
                aria-labelledby="drawer-tab-diff"
                data-drawer-panel="diff"
                ${this.activeDrawerTab !== 'diff' ? 'hidden' : ''}
              >
                <div id="remediation-slot" class="remediation-slot"></div>
              </div>
            </div>
          </section>
        </main>

        <div
          id="custom-html-drawer"
          class="drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="custom-drawer-title"
          hidden
        >
          <div class="drawer-panel">
            <div class="drawer-header">
              <div>
                <h2 id="custom-drawer-title" class="drawer-title">Load Public URL or Custom HTML</h2>
                <div class="drawer-subtitle">Fetch any public webpage (SSRF-protected) or paste self-contained HTML/CSS (max 256 KB).</div>
              </div>
              <button type="button" class="btn btn-sm" id="close-custom-drawer-btn" aria-label="Close URL and HTML loader">Close</button>
            </div>

            <div class="drawer-body">
              <div class="modal-url-section">
                <label for="url-loader-input" class="field-label">Fetch Public URL</label>
                <form id="url-loader-form" class="url-loader-form" novalidate>
                  <input
                    type="url"
                    id="url-loader-input"
                    class="text-input url-input"
                    placeholder="https://example.org"
                    autocomplete="url"
                  />
                  <button type="submit" id="url-loader-btn" class="btn btn-accent">Fetch URL</button>
                </form>
                <div id="url-modal-error" class="inline-alert error" role="alert" hidden></div>
              </div>

              <div class="modal-divider"><span>or edit HTML / CSS directly</span></div>

              <div class="drawer-fields">
                <div class="field-group">
                  <label for="custom-title-input" class="field-label">Target Title</label>
                  <input type="text" id="custom-title-input" class="text-input" placeholder="e.g. Checkout Flow Prototype" />
                </div>
                <div class="field-group">
                  <label for="custom-goal-input" class="field-label">User Goal</label>
                  <input type="text" id="custom-goal-input" class="text-input" placeholder="e.g. Complete form and submit cleanly" />
                </div>
              </div>

              <div class="drawer-editor-bar">
                <label for="custom-html-textarea" class="field-label">HTML / CSS Source</label>
                <div class="drawer-editor-tools">
                  <span id="custom-byte-counter" class="mono byte-counter">0 B / 256 KB</span>
                  <button type="button" class="btn btn-sm" id="drawer-sync-btn">Sync Current Before</button>
                  <button type="button" class="btn btn-sm" id="drawer-starter-btn">Load Starter Snippet</button>
                </div>
              </div>

              <textarea
                id="custom-html-textarea"
                class="code-textarea"
                spellcheck="false"
                placeholder="<!doctype html>..."
              ></textarea>

              <div id="custom-drawer-error" class="inline-alert error" role="alert" hidden></div>
            </div>

            <div class="drawer-footer">
              <button type="button" class="btn" id="apply-after-html-btn">Apply to After Stage</button>
              <button type="button" class="btn btn-accent" id="apply-before-html-btn">Apply to Before Stage</button>
            </div>
          </div>
        </div>

        <div
          id="pr-report-drawer"
          class="drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pr-report-drawer-title"
          hidden
        >
          <div class="drawer-panel">
            <div class="drawer-header">
              <div>
                <h2 id="pr-report-drawer-title" class="drawer-title">PR Accessibility Audit Report (.md)</h2>
                <div class="drawer-subtitle">Ready to paste into a GitHub Pull Request description with rubric deltas, persona proof, and unified diff.</div>
              </div>
              <button type="button" class="btn btn-sm" id="close-pr-report-drawer-btn" aria-label="Close PR report preview">Close</button>
            </div>
            <div class="drawer-body">
              <textarea
                id="pr-report-preview-textarea"
                class="code-textarea"
                readonly
                spellcheck="false"
                aria-label="PR accessibility audit Markdown preview"
              ></textarea>
            </div>
            <div class="drawer-footer">
              <button type="button" class="btn" id="copy-pr-report-btn">Copy Markdown</button>
              <button type="button" class="btn btn-accent" id="download-pr-report-modal-btn">Download .md</button>
            </div>
          </div>
        </div>

        <div id="studio-announcer" class="sr-only" role="status" aria-live="polite"></div>
      </div>
    `;

    this.beforeFrame = this.mustQuery<HTMLElement>('#frame-before');
    this.afterFrame = this.mustQuery<HTMLElement>('#frame-after');
    this.statusAnnouncer = this.mustQuery<HTMLElement>('#studio-announcer');

    const beforeIframe = this.mustQuery<HTMLIFrameElement>('#iframe-before');
    const afterIframe = this.mustQuery<HTMLIFrameElement>('#iframe-after');

    this.beforeBridge = new SandboxedStageBridge('before', beforeIframe, {
      onSnapshot: (slot, snap) => {
        this.renderStageTelemetry(slot, snap);
        this.syncTtsTranscripts();
        this.renderTriagePanel();
        this.renderTtsPanel();
        this.renderPersonaPanel();
        this.renderInspector();
        this.updateDrawerBadges();
      },
      onError: (slot, err) => this.announce(`${slot} probe error: ${err}`),
    });

    this.afterBridge = new SandboxedStageBridge('after', afterIframe, {
      onSnapshot: (slot, snap) => {
        this.renderStageTelemetry(slot, snap);
        this.syncTtsTranscripts();
        this.renderTriagePanel();
        this.renderTtsPanel();
        this.renderPersonaPanel();
        this.renderInspector();
        this.updateDrawerBadges();
      },
      onError: (slot, err) => this.announce(`${slot} probe error: ${err}`),
    });

    this.renderQuickDemoPanel();
    this.renderTargetDock();
    this.syncClarityPersonaPills();
    this.renderAfterPreviewCard();
    this.renderViewportThoughtPills();
    this.syncTtsTranscripts();
    this.renderTriagePanel();
    this.renderRemediationPanel();
    this.renderTtsPanel();
    this.renderPersonaPanel();
    this.updateDrawerBadges();
  }

  private renderTargetDock(): void {
    const switcher = this.root.querySelector<HTMLElement>('#topbar-target-switcher');
    if (switcher) {
      if (this.targets.length > 0) {
        switcher.innerHTML = this.targets
          .map((t) => {
            const isSelected =
              this.activeTarget.source === 'showcase' && this.activeTarget.id === t.id;
            const tooltip = `${t.title} — ${t.user_goal} (Static linter: ${t.naive_linter_score}/100)`;
            return `
              <button
                type="button"
                class="seg-btn"
                data-target-id="${escapeHtml(t.id)}"
                aria-pressed="${isSelected}"
                title="${escapeHtml(tooltip)}"
              >${escapeHtml(shortTargetLabel(t))}</button>
            `;
          })
          .join('');

        switcher.querySelectorAll<HTMLButtonElement>('[data-target-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.dataset.targetId;
            if (id) {
              void this.selectTargetById(id);
            }
          });
        });
      } else {
        switcher.innerHTML = `<span class="target-loading-pill">Loading targets…</span>`;
      }
    }

    const modalTrigger = this.root.querySelector<HTMLButtonElement>('#open-custom-drawer-btn');
    if (modalTrigger) {
      const isCustomOrUrl =
        this.activeTarget.source === 'url' || this.activeTarget.source === 'custom';
      modalTrigger.setAttribute('aria-pressed', String(isCustomOrUrl));
      modalTrigger.textContent = isCustomOrUrl
        ? this.activeTarget.source === 'url'
          ? 'URL •'
          : 'HTML •'
        : 'URL / HTML';
      modalTrigger.title = isCustomOrUrl
        ? `Active: ${this.activeTarget.title}${this.activeTarget.source_url ? ` (${this.activeTarget.source_url})` : ''} — click to edit`
        : 'Load a public URL or paste custom HTML/CSS';
    }
  }

  private async handleFetchPublicUrl(rawUrl: string): Promise<void> {
    if (this.fetchingUrl) return;
    const urlErrEl = this.root.querySelector<HTMLElement>('#url-modal-error');
    const setModalError = (msg: string | null) => {
      if (!urlErrEl) return;
      if (!msg) {
        urlErrEl.hidden = true;
        urlErrEl.textContent = '';
      } else {
        urlErrEl.hidden = false;
        urlErrEl.textContent = msg;
      }
    };

    const trimmed = rawUrl.trim();
    if (!trimmed) {
      setModalError('Enter a public http:// or https:// URL to fetch.');
      return;
    }

    setModalError(null);
    this.fetchingUrl = true;
    const btn = this.root.querySelector<HTMLButtonElement>('#url-loader-btn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Fetching…';
    }

    try {
      const res = await fetchExternalTarget(trimmed);
      const cleanTitle = res.title.trim() || res.url;
      const goal = buildExternalUrlUserGoal(cleanTitle, res.url);
      this.activeTarget = {
        id: 'url-target',
        source: 'url',
        title: cleanTitle,
        category: 'External URL',
        default_persona: 'maya',
        user_goal: goal,
        naive_linter_score: null,
        source_url: res.url,
        byte_len: res.byte_len,
        html: res.sanitized_html,
      };
      const titleInput = this.root.querySelector<HTMLInputElement>('#custom-title-input');
      const goalInput = this.root.querySelector<HTMLInputElement>('#custom-goal-input');
      const htmlArea = this.root.querySelector<HTMLTextAreaElement>('#custom-html-textarea');
      if (titleInput) titleInput.value = cleanTitle;
      if (goalInput) goalInput.value = goal;
      if (htmlArea) {
        htmlArea.value = res.sanitized_html;
        this.updateCustomByteCounter(res.sanitized_html);
      }
      this.cancelActiveRuns();
      this.globalNotice = null;
      this.quickDemoState = createInitialQuickDemoState();
      this.selectedPersona = 'maya';
      this.afterIsPlaceholder = true;
      this.setOverlays(false);
      this.setEmpathyLens(false);
      this.triageSlot = 'before';
      this.personaSlot = 'before';
      this.setInspectorSlot('before');
      this.applyViewportModeUi(PERSONA_PROFILES.maya.recommendedViewport);
      this.setDrawerTab('agent');
      this.resetRemediationState();
      this.resetTriageState();
      this.resetPersonaSessions();
      this.resetTtsState();
      this.renderQuickDemoPanel();
      this.renderTargetDock();
      this.syncClarityPersonaPills();
      this.renderAfterPreviewCard();
      this.renderViewportThoughtPills();
      this.updateStageSubtitles(cleanTitle, 'Waiting for patch');
      this.renderAfterPlaceholderTelemetry();
      this.closeCustomDrawer();
      const sanitizedBytes = new TextEncoder().encode(res.sanitized_html).length;
      if (sanitizedBytes > 256 * 1024) {
        this.showBanner(
          'error',
          `Loaded "${cleanTitle}" (${formatKb(sanitizedBytes)}). Inspection and triage work now; auto-remediation caps HTML at 256 KB (trim extra markup in Custom HTML to patch).`
        );
      } else {
        this.showBanner(
          'success',
          `Loaded "${cleanTitle}" (${formatKb(sanitizedBytes)}) with SSRF & script sanitization active.`
        );
      }

      await this.waitAnimationFrame();
      await Promise.allSettled([
        this.loadBeforeHtml(res.sanitized_html),
        this.loadAfterHtml(buildAwaitingRemediationHtml(cleanTitle, goal), {
          isPlaceholder: true,
        }),
      ]);
      this.announce(`Fetched and probed external URL: ${cleanTitle}`);
    } catch (err) {
      const msg =
        err instanceof TargetApiError
          ? `${err.code === 'ssrf_blocked' ? 'SSRF Protection Blocked: ' : ''}${err.message}`
          : err instanceof Error
            ? err.message
            : 'Unable to fetch target URL';
      setModalError(msg);
      this.announce(`URL fetch failed: ${msg}`);
    } finally {
      this.fetchingUrl = false;
      const updatedBtn = this.root.querySelector<HTMLButtonElement>('#url-loader-btn');
      if (updatedBtn) {
        updatedBtn.disabled = false;
        updatedBtn.textContent = 'Fetch URL';
      }
    }
  }

  private async handleApplyCustomHtml(slot: StageSlot): Promise<void> {
    const titleInput = this.mustQuery<HTMLInputElement>('#custom-title-input');
    const goalInput = this.mustQuery<HTMLInputElement>('#custom-goal-input');
    const htmlArea = this.mustQuery<HTMLTextAreaElement>('#custom-html-textarea');
    const errEl = this.mustQuery<HTMLElement>('#custom-drawer-error');

    const rawHtml = htmlArea.value;
    const validation = validateCustomHtmlInput(rawHtml);
    if (!validation.ok) {
      errEl.textContent = validation.error;
      errEl.hidden = false;
      return;
    }

    errEl.hidden = true;
    const title = titleInput.value.trim() || 'Custom HTML/CSS Target';
    const goal =
      goalInput.value.trim() ||
      'Verify keyboard focus flow, ARIA semantics, contrast, and responsive layout.';

    if (slot === 'before') {
      this.activeTarget = {
        id: 'custom-html',
        source: 'custom',
        title,
        category: 'Custom Editor',
        default_persona: this.activeTarget.default_persona,
        user_goal: goal,
        naive_linter_score: null,
        byte_len: validation.bytes,
        html: rawHtml,
      };
      this.cancelActiveRuns();
      this.globalNotice = null;
      this.quickDemoState = createInitialQuickDemoState();
      this.afterIsPlaceholder = true;
      this.setOverlays(false);
      this.setEmpathyLens(false);
      this.triageSlot = 'before';
      this.personaSlot = 'before';
      this.setInspectorSlot('before');
      this.setDrawerTab('agent');
      this.resetRemediationState();
      this.resetTriageState();
      this.resetPersonaSessions();
      this.resetTtsState();
      this.renderQuickDemoPanel();
      this.renderTargetDock();
      this.renderAfterPreviewCard();
      this.renderViewportThoughtPills();
      this.updateStageSubtitles(title, 'Waiting for patch');
      this.renderAfterPlaceholderTelemetry();
      this.closeCustomDrawer();
      this.showBanner('success', `Mounted custom HTML into Before stage (${formatKb(validation.bytes)}).`);
      await Promise.allSettled([
        this.loadBeforeHtml(rawHtml),
        this.loadAfterHtml(buildAwaitingRemediationHtml(title, goal), {
          isPlaceholder: true,
        }),
      ]);
      this.announce(`Mounted custom HTML into Before stage: ${title}`);
    } else {
      this.updateStageSubtitles(this.activeTarget.title, 'Custom After comparison');
      this.closeCustomDrawer();
      this.showBanner('success', `Mounted custom HTML into After stage (${formatKb(validation.bytes)}).`);
      await this.loadAfterHtml(rawHtml, { isPlaceholder: false });
      this.announce('Mounted custom HTML into After stage');
    }
  }

  private updateCustomByteCounter(html: string): void {
    const el = this.root.querySelector<HTMLElement>('#custom-byte-counter');
    if (!el) return;
    const bytes = utf8ByteLength(html);
    el.textContent = `${formatKb(bytes)} / 256 KB`;
    el.classList.toggle('over-limit', bytes > MAX_CUSTOM_HTML_BYTES);
  }

  private showBanner(kind: BannerKind, message: string): void {
    this.statusBanner = { kind, message };
    this.renderQuickDemoPanel();
  }

  private clearBanner(): void {
    if (this.statusBanner === null) return;
    this.statusBanner = null;
    this.renderQuickDemoPanel();
  }

  private updateStageSubtitles(beforeTitle: string, afterStatus: string): void {
    const beforeSub = this.root.querySelector<HTMLElement>('#stage-subtitle-before');
    const afterSub = this.root.querySelector<HTMLElement>('#stage-subtitle-after');
    if (beforeSub) beforeSub.textContent = beforeTitle;
    if (afterSub) afterSub.textContent = afterStatus;
  }

  private renderStageCard(slot: StageSlot, heading: string): string {
    const keyButtons = KEY_ACTIONS.map(
      (k) =>
        `<button type="button" class="key-btn" data-stage-action="${k.action}" data-slot="${slot}">${escapeHtml(k.label)}</button>`
    ).join('');

    const initialMetaHtml =
      slot === 'before'
        ? `${
            this.activeTarget.naive_linter_score !== null
              ? `<span class="metric-pill clean linter-score-pill" data-linter-score="${this.activeTarget.naive_linter_score}" title="Score from traditional static HTML/ARIA tag checks">Static Linter: ${this.activeTarget.naive_linter_score}/100 ✓</span>`
              : ''
          }<span class="metric-pill">Scanning…</span>`
        : `<span class="metric-pill warn" data-after-placeholder-badge="true">Waiting for patch</span>`;

    const empathyLensBtnHtml =
      slot === 'before'
        ? `<button
            type="button"
            id="empathy-lens-btn"
            class="empathy-lens-btn"
            aria-pressed="${this.empathyLensActive}"
            data-lens-mode="${this.getEffectiveEmpathyLensMode()}"
            title="${escapeHtml(empathyLensDescription(this.selectedPersona))} (Click to preview)"
          >${this.empathyLensActive ? 'Empathy Lens: Active' : 'Empathy Lens: Off'}</button>`
        : '';

    return `
      <article class="stage-card ${slot}-card" data-stage-card="${slot}">
        <div class="stage-header stage-card-header" data-stage-header="${slot}">
          <div class="stage-header-row stage-header-row-top">
            <div class="stage-title-row">
              <span class="slot-badge ${slot}">${escapeHtml(heading)}</span>
              <span class="stage-subtitle" id="stage-subtitle-${slot}"></span>
            </div>
            <span class="metric-pill stage-viewport-pill" id="stage-viewport-size-${slot}">—</span>
          </div>
          <div class="stage-header-row stage-header-row-bottom">
            ${empathyLensBtnHtml}
            <div class="stage-meta-pills" id="meta-${slot}">
              ${initialMetaHtml}
            </div>
          </div>
        </div>

        <div class="viewport-stage-well">
          <div class="viewport-frame" id="frame-${slot}" data-mode="${this.viewportMode}">
            <iframe
              id="iframe-${slot}"
              class="stage-iframe"
              sandbox="allow-scripts"
              title="${escapeHtml(heading)} sandboxed viewport"
            ></iframe>
            ${
              slot === 'before'
                ? `<div
                    id="empathy-lens-badge-before"
                    class="empathy-lens-badge"
                    role="status"
                    aria-live="polite"
                    hidden
                  >
                    <span class="empathy-lens-badge-dot" aria-hidden="true"></span>
                    <span>Low-Vision Simulation</span>
                  </div>`
                : ''
            }
            <div
              id="keystroke-hud-${slot}"
              class="keystroke-hud"
              data-keystroke-hud="${slot}"
              aria-hidden="true"
              hidden
            ></div>
            ${
              slot === 'after'
                ? `<div id="after-preview-overlay" class="after-preview-overlay" aria-label="How BarrierZero repairs this page"></div>
                   <div id="after-reveal-flash" class="after-reveal-flash" aria-hidden="true"></div>`
                : ''
            }
            <div
              id="thought-pill-${slot}"
              class="viewport-thought-pill"
              data-thought-pill="${slot}"
              role="status"
              aria-live="polite"
              hidden
            ></div>
          </div>
        </div>

        <div
          class="stage-action-bar"
          data-manual-controls-bar="${slot}"
          aria-label="Manual keyboard and click controls for ${slot} stage"
          ${this.showManualControls ? '' : 'hidden'}
        >
          <div class="action-key-group">
            ${keyButtons}
          </div>
          <div class="click-target-group">
            <select id="node-select-${slot}" class="node-select" aria-label="Target node for click in ${slot} stage">
              <option value="">Select node…</option>
            </select>
            <button type="button" class="key-btn" data-click-selected="${slot}">Click ID</button>
          </div>
        </div>
      </article>
    `;
  }

  private wireControls(): void {
    document.addEventListener('keydown', this.handleGlobalKeydown);

    this.mustQuery<HTMLButtonElement>('#run-full-demo-btn').addEventListener('click', () => {
      void this.runFullClosedLoopDemo();
    });

    this.mustQuery<HTMLButtonElement>('#stop-full-demo-btn').addEventListener('click', () => {
      this.stopFullDemo();
    });

    this.mustQuery<HTMLButtonElement>('#open-custom-drawer-btn').addEventListener('click', () => {
      this.openCustomDrawer();
    });

    this.mustQuery<HTMLFormElement>('#url-loader-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = this.mustQuery<HTMLInputElement>('#url-loader-input');
      void this.handleFetchPublicUrl(input.value);
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-drawer-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.drawerTab as DrawerTab | undefined;
        if (tab) {
          this.setDrawerTab(tab);
        }
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-vp-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.vpMode as ViewportMode | undefined;
        if (mode) {
          void this.setViewportMode(mode);
        }
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-clarity-persona-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.clarityPersonaId as PersonaId | undefined;
        if (id && id !== this.selectedPersona) {
          this.setPersona(id);
        }
      });
    });

    this.mustQuery<HTMLButtonElement>('#toggle-manual-controls-btn').addEventListener('click', () => {
      this.setManualControls(!this.showManualControls);
    });

    this.mustQuery<HTMLButtonElement>('#toggle-overlays-btn').addEventListener('click', () => {
      this.setOverlays(!this.overlaysEnabled);
    });

    this.mustQuery<HTMLButtonElement>('#empathy-lens-btn').addEventListener('click', () => {
      this.empathyLensAutoActivated = false;
      this.setEmpathyLens(!this.empathyLensActive);
      const mode = this.getEffectiveEmpathyLensMode();
      this.announce(
        this.empathyLensActive
          ? `Empathy Lens active (${mode.replace(/_/g, ' ')}) on Before stage.`
          : 'Empathy Lens turned off.'
      );
    });

    this.mustQuery<HTMLButtonElement>('#reprobe-btn').addEventListener('click', () => {
      void this.reprobeBoth();
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-stage-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.slot as StageSlot;
        const action = btn.dataset.stageAction as ProbeActionType;
        void this.executeAction(slot, action);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-click-selected]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.clickSelected as StageSlot;
        const select = this.mustQuery<HTMLSelectElement>(`#node-select-${slot}`);
        if (select.value) {
          void this.executeAction(slot, 'CLICK_ID', select.value);
        }
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as InspectorTab;
        this.activeTab = tab;
        this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((t) => {
          t.setAttribute('aria-selected', String(t.dataset.tab === tab));
        });
        this.renderInspector();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-inspector-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.inspectorSlot as StageSlot;
        this.inspectorSlot = slot;
        this.root.querySelectorAll<HTMLButtonElement>('[data-inspector-slot]').forEach((b) => {
          b.setAttribute('aria-pressed', String(b.dataset.inspectorSlot === slot));
        });
        this.renderInspector();
      });
    });

    this.mustQuery<HTMLButtonElement>('#copy-json-btn').addEventListener('click', async () => {
      const snap = this.getSnapshot(this.inspectorSlot);
      if (!snap) return;
      try {
        await navigator.clipboard.writeText(JSON.stringify(snap, null, 2));
        this.announce(`Copied ${this.inspectorSlot} ProbeSnapshot JSON to clipboard`);
      } catch {
        this.announce('Clipboard copy unavailable in this browser context');
      }
    });

    // Custom HTML/CSS drawer wiring
    const drawer = this.mustQuery<HTMLElement>('#custom-html-drawer');
    drawer.addEventListener('click', (e) => {
      if (e.target === drawer) {
        this.closeCustomDrawer();
      }
    });

    this.mustQuery<HTMLButtonElement>('#close-custom-drawer-btn').addEventListener('click', () => {
      this.closeCustomDrawer();
    });

    const prDrawer = this.root.querySelector<HTMLElement>('#pr-report-drawer');
    prDrawer?.addEventListener('click', (e) => {
      if (e.target === prDrawer) {
        this.closePrReportPreview();
      }
    });
    this.root.querySelector<HTMLButtonElement>('#close-pr-report-drawer-btn')?.addEventListener('click', () => {
      this.closePrReportPreview();
    });
    this.root.querySelector<HTMLButtonElement>('#copy-pr-report-btn')?.addEventListener('click', () => {
      void this.copyPrReportMarkdown();
    });
    this.root.querySelector<HTMLButtonElement>('#download-pr-report-modal-btn')?.addEventListener('click', () => {
      this.exportPrAuditReport();
    });

    const htmlArea = this.mustQuery<HTMLTextAreaElement>('#custom-html-textarea');
    htmlArea.addEventListener('input', () => {
      this.updateCustomByteCounter(htmlArea.value);
    });

    this.mustQuery<HTMLButtonElement>('#drawer-sync-btn').addEventListener('click', () => {
      htmlArea.value = this.activeTarget.html;
      this.mustQuery<HTMLInputElement>('#custom-title-input').value = this.activeTarget.title;
      this.mustQuery<HTMLInputElement>('#custom-goal-input').value = this.activeTarget.user_goal;
      this.updateCustomByteCounter(htmlArea.value);
    });

    this.mustQuery<HTMLButtonElement>('#drawer-starter-btn').addEventListener('click', () => {
      htmlArea.value = CUSTOM_STARTER_HTML;
      this.mustQuery<HTMLInputElement>('#custom-title-input').value = 'Custom Accessibility Sandbox';
      this.mustQuery<HTMLInputElement>('#custom-goal-input').value =
        'Select the Standard Service Plan via keyboard and submit the form.';
      this.updateCustomByteCounter(htmlArea.value);
    });

    this.mustQuery<HTMLButtonElement>('#apply-before-html-btn').addEventListener('click', () => {
      void this.handleApplyCustomHtml('before');
    });

    this.mustQuery<HTMLButtonElement>('#apply-after-html-btn').addEventListener('click', () => {
      void this.handleApplyCustomHtml('after');
    });
  }

  private async refreshHealth(): Promise<void> {
    const dot = this.mustQuery<HTMLElement>('#health-dot');
    const text = this.mustQuery<HTMLElement>('#health-text');
    try {
      const resp = await fetch('/api/health');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as HealthResponse;
      dot.className = data.gemini_key_configured ? 'health-dot ok' : 'health-dot warn';
      this.geminiKeyConfigured = data.gemini_key_configured;
      this.decisionModelName = data.models.decision || 'gemini-decision-2';
      this.reasoningModelName = data.models.reasoning || 'gemini-helium';
      this.escalationModelName = data.models.escalation || 'gemini-4-neon';
      this.ttsModelName = data.models.tts || 'gemini-3.8-flash-tts';
      text.textContent = `${data.models.reasoning} · ${data.models.decision}`;
      const pill = this.mustQuery<HTMLElement>('#health-pill');
      pill.title = `v${data.version} | reasoning=${data.models.reasoning} | escalation=${data.models.escalation} | decision=${data.models.decision} | tts=${data.models.tts}`;
      this.renderQuickDemoPanel();
      this.renderTriagePanel();
      this.renderRemediationPanel();
      this.renderTtsPanel();
      this.renderPersonaPanel();
    } catch {
      dot.className = 'health-dot warn';
      text.textContent = 'Local Probe Mode';
      this.renderQuickDemoPanel();
    }
  }

  private renderStageTelemetry(slot: StageSlot, snap: ProbeSnapshot): void {
    const metaEl = this.mustQuery<HTMLElement>(`#meta-${slot}`);
    const select = this.mustQuery<HTMLSelectElement>(`#node-select-${slot}`);
    const vpEl = this.root.querySelector<HTMLElement>(`#stage-viewport-size-${slot}`);
    if (vpEl) {
      vpEl.textContent = `${snap.viewport_width}×${snap.viewport_height}`;
    }

    if (slot === 'after' && (this.afterIsPlaceholder || isAwaitingRemediationSnapshot(snap))) {
      this.afterIsPlaceholder = true;
      metaEl.innerHTML = `<span class="metric-pill warn" data-after-placeholder-badge="true">Waiting for patch</span>`;
      select.innerHTML = `<option value="">Waiting for patch…</option>`;
      this.renderAfterPreviewCard();
      return;
    }

    const critCount = snap.defects.filter((d) => d.severity === 'critical' || d.severity === 'high').length;
    const totalDefects = snap.defects.length;

    if (slot === 'before') {
      const score = this.activeTarget.naive_linter_score;
      const linterPill =
        score !== null
          ? `<span class="metric-pill clean linter-score-pill" data-linter-score="${score}" title="Score from traditional static HTML/ARIA tag checks">Static Linter: ${score}/100 ✓</span>`
          : '';
      const barrierClass = totalDefects === 0 ? 'clean' : 'warn';
      const barrierLabel = `${totalDefects} ${totalDefects === 1 ? 'hidden barrier' : 'hidden barriers'}`;
      const barrierPill = `<span class="metric-pill ${barrierClass} hidden-barriers-pill" data-hidden-barriers="${totalDefects}">${barrierLabel}</span>`;
      const showLiveTrap =
        snap.modal_trap_detected &&
        (this.overlaysEnabled || this.personaState.before.steps.length > 0);
      const trapPill = showLiveTrap
        ? `<span class="metric-pill critical">FOCUS TRAP</span>`
        : '';
      const focusPill = snap.active_node_id
        ? `<span class="metric-pill focus">Focus: ${escapeHtml(snap.active_node_id)}</span>`
        : '';

      metaEl.innerHTML = `
        ${linterPill}
        ${barrierPill}
        ${trapPill}
        ${focusPill}
      `;
    } else {
      const defectClass = totalDefects === 0 ? 'clean' : critCount > 0 ? 'critical' : 'warn';
      const verification = this.remediationState.verification;
      const verdictPill = verification
        ? verification.resolved
          ? `<span class="metric-pill clean" data-after-verdict-pill="resolved">Verified Pass ✓</span>`
          : `<span class="metric-pill warn" data-after-verdict-pill="partial">Partial Fix</span>`
        : this.remediationState.result
          ? `<span class="metric-pill focus" data-after-verdict-pill="patched">Patched · ${escapeHtml(this.remediationState.result.model_used)}</span>`
          : '';
      const trapPill = snap.modal_trap_detected
        ? `<span class="metric-pill critical">FOCUS TRAP</span>`
        : '';
      const focusPill = snap.active_node_id
        ? `<span class="metric-pill focus">Focus: ${escapeHtml(snap.active_node_id)}</span>`
        : `<span class="metric-pill">Focus: none</span>`;

      metaEl.innerHTML = `
        <span class="metric-pill ${defectClass}">${totalDefects} ${totalDefects === 1 ? 'defect' : 'defects'}</span>
        ${verdictPill}
        ${trapPill}
        ${focusPill}
      `;
    }

    // Populate CLICK_ID dropdown with probed nodes
    const prevValue = select.value;
    const clickableNodes = snap.nodes.filter(
      (n) =>
        n.focusable ||
        ['button', 'link', 'textbox', 'checkbox', 'radio', 'switch', 'combobox', 'generic'].includes(
          n.role
        )
    );
    const optionsHtml = clickableNodes
      .slice(0, 45)
      .map((n) => {
        const label = n.accessible_name || n.visible_text || '(unlabeled)';
        return `<option value="${escapeHtml(n.node_id)}">${escapeHtml(n.node_id)} · ${escapeHtml(n.tag)} "${escapeHtml(label.slice(0, 26))}"</option>`;
      })
      .join('');
    select.innerHTML = `<option value="">Select node…</option>${optionsHtml}`;
    if (prevValue && clickableNodes.some((n) => n.node_id === prevValue)) {
      select.value = prevValue;
    }
  }

  private renderInspector(): void {
    const body = this.mustQuery<HTMLElement>('#inspector-body');
    const beforeSnap = this.beforeBridge.snapshot;
    const afterSnap = this.afterBridge.snapshot;

    const afterWaiting = this.afterIsPlaceholder || isAwaitingRemediationSnapshot(afterSnap);

    if (this.activeTab === 'defects') {
      body.innerHTML = `
        <div class="defects-split">
          <div>
            <h2 class="defect-column-title">
              <span>Before Stage Defects</span>
              <span>${beforeSnap ? beforeSnap.defects.length : 0} found</span>
            </h2>
            ${this.renderDefectList('before', beforeSnap?.defects ?? [])}
          </div>
          <div>
            <h2 class="defect-column-title">
              <span>After Stage Defects</span>
              <span>${afterWaiting ? 'Waiting for patch' : `${afterSnap ? afterSnap.defects.length : 0} found`}</span>
            </h2>
            ${
              afterWaiting
                ? `<div class="empty-state">Waiting for patch — click Simulate &amp; Fix to generate and verify the repaired page.</div>`
                : this.renderDefectList('after', afterSnap?.defects ?? [])
            }
          </div>
        </div>
      `;
      body.querySelectorAll<HTMLButtonElement>('[data-highlight-slot]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const slot = btn.dataset.highlightSlot as StageSlot;
          const nodeId = btn.dataset.highlightNode || null;
          const bridge = slot === 'before' ? this.beforeBridge : this.afterBridge;
          bridge.highlightNode(nodeId);
        });
      });
      return;
    }

    if (this.activeTab === 'a11y') {
      const snap = this.getSnapshot(this.inspectorSlot);
      if (!snap) {
        body.innerHTML = `<div class="empty-state">Waiting for ${this.inspectorSlot} stage probe…</div>`;
        return;
      }
      const rows = snap.nodes
        .map((n) => {
          const flags: string[] = [];
          if (n.clipped_x) flags.push('<span class="flag-chip">CLIP-X</span>');
          if (n.clipped_y) flags.push('<span class="flag-chip">CLIP-Y</span>');
          if (n.occluded) flags.push('<span class="flag-chip">OCCLUDED</span>');
          if (n.small_touch_target) flags.push('<span class="flag-chip">&lt;44px</span>');
          if (flags.length === 0) flags.push('<span class="flag-chip ok">OK</span>');
          const contrastStr = n.contrast_ratio !== null ? `${n.contrast_ratio.toFixed(2)}:1` : '—';
          const nameDisplay = n.accessible_name
            ? escapeHtml(n.accessible_name.slice(0, 42))
            : '<span class="flag-chip">UNLABELED</span>';
          return `
            <tr>
              <td class="mono">${escapeHtml(n.node_id)}</td>
              <td class="mono">&lt;${escapeHtml(n.tag)}&gt; / ${escapeHtml(n.role)}</td>
              <td>${nameDisplay}</td>
              <td class="mono">${n.focusable ? `tab=${n.tab_index}` : 'no'}</td>
              <td class="mono">${contrastStr}</td>
              <td>${flags.join('')}</td>
              <td>
                <button type="button" class="key-btn" data-row-hl="${escapeHtml(n.node_id)}">Ping</button>
                <button type="button" class="key-btn" data-row-click="${escapeHtml(n.node_id)}">Click</button>
              </td>
            </tr>
          `;
        })
        .join('');

      body.innerHTML = `
        <div class="a11y-table-wrap">
          <table class="a11y-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Tag / Role</th>
                <th>Accessible Name</th>
                <th>Focus</th>
                <th>Contrast</th>
                <th>Physics</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      `;

      body.querySelectorAll<HTMLButtonElement>('[data-row-hl]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const bridge = this.inspectorSlot === 'before' ? this.beforeBridge : this.afterBridge;
          bridge.highlightNode(btn.dataset.rowHl || null);
        });
      });
      body.querySelectorAll<HTMLButtonElement>('[data-row-click]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.rowClick;
          if (id) void this.executeAction(this.inspectorSlot, 'CLICK_ID', id);
        });
      });
      return;
    }

    if (this.activeTab === 'log') {
      if (this.actionLog.length === 0) {
        body.innerHTML = `<div class="empty-state">Execute Tab, Enter, Space, Escape, or Click ID to inspect live DOM transitions.</div>`;
        return;
      }
      const items = this.actionLog
        .slice(0, 40)
        .map(
          (entry) => `
            <div class="log-row">
              <span class="mono" style="color:var(--text-muted)">${escapeHtml(entry.timestamp)}</span>
              <span class="slot-badge ${entry.slot}">${entry.slot}</span>
              <span class="mono" style="color:var(--text-primary)">${escapeHtml(entry.action)}</span>
              <span>${escapeHtml(entry.effect)}</span>
              <span class="mono" style="color:var(--text-secondary)">${entry.active_node_id ? `→ ${escapeHtml(entry.active_node_id)}` : ''}</span>
            </div>
          `
        )
        .join('');
      body.innerHTML = `<div class="log-list">${items}</div>`;
      return;
    }

    const jsonSnap = this.getSnapshot(this.inspectorSlot);
    body.innerHTML = `<pre class="snapshot-pre">${escapeHtml(
      JSON.stringify(jsonSnap, null, 2)
    )}</pre>`;
  }

  private renderDefectList(slot: StageSlot, defects: ProbeDefect[]): string {
    if (defects.length === 0) {
      return `<div class="empty-state">Zero deterministic DOM physics or accessibility barriers detected in ${escapeHtml(this.viewportMode)} mode.</div>`;
    }
    const items = defects
      .map(
        (d) => `
          <button
            type="button"
            class="defect-item ${escapeHtml(d.severity)}"
            data-highlight-slot="${slot}"
            data-highlight-node="${escapeHtml(d.node_id ?? '')}"
          >
            <div class="defect-top">
              <span class="sev-tag ${escapeHtml(d.severity)}">${escapeHtml(d.severity)}</span>
              <span>${escapeHtml(d.kind)}</span>
              <span style="color:var(--text-muted)">${d.node_id ? escapeHtml(d.node_id) : 'document'}</span>
            </div>
            <div class="defect-detail">${escapeHtml(d.detail)}</div>
          </button>
        `
      )
      .join('');
    return `<div class="defect-list">${items}</div>`;
  }

  private resetTriageState(): void {
    this.triageState = {
      before: { loading: false, stale: false, error: null, result: null, evaluated_at: null },
      after: { loading: false, stale: false, error: null, result: null, evaluated_at: null },
    };
    this.triageSnapshotSignatures = {
      before: null,
      after: null,
    };
    this.renderTriagePanel();
  }

  private buildTriageSnapshotSignature(snap: ProbeSnapshot): string {
    const defectKeys = snap.defects
      .map((d) => `${d.kind}:${d.severity}:${d.node_id ?? ''}`)
      .sort()
      .join('|');
    return `${snap.viewport_mode}#${snap.modal_trap_detected ? 'trap' : 'ok'}#${snap.nodes.length}#${defectKeys}`;
  }

  private syncTriageStaleFromSnapshot(slot: StageSlot, snap: ProbeSnapshot): void {
    if (!this.triageState[slot].result) return;
    const baseline = this.triageSnapshotSignatures[slot];
    if (!baseline) {
      this.markTriageStale(slot);
      return;
    }
    const nextSig = this.buildTriageSnapshotSignature(snap);
    const shouldBeStale = nextSig !== baseline;
    if (this.triageState[slot].stale !== shouldBeStale) {
      this.triageState[slot] = {
        ...this.triageState[slot],
        stale: shouldBeStale,
      };
    }
  }

  private propagateConfirmedBeforeTrap(session: PersonaSessionState): void {
    const beforeSnap = this.getSnapshot('before');
    const confirmedTrap =
      Boolean(beforeSnap?.modal_trap_detected) ||
      session.steps.some((step) => step.modal_trap_detected);
    if (!confirmedTrap) return;

    const existing = this.triageState.before.result;
    if (!existing) return;
    if (existing.answers.focus_escapability.choice === 'trapped') return;

    const prevFocus = existing.answers.focus_escapability;
    this.triageState.before = {
      ...this.triageState.before,
      result: {
        ...existing,
        answers: {
          ...existing.answers,
          focus_escapability: {
            ...prevFocus,
            choice: 'trapped',
            confidence: Math.max(prevFocus.confidence ?? 0, 0.99),
            probabilities: {
              ...prevFocus.probabilities,
              trapped: 0.99,
              escapable: 0.01,
            },
          },
        },
      },
    };
  }

  private markTriageStale(slot: StageSlot): void {
    if (this.triageState[slot].result) {
      this.triageState[slot] = {
        ...this.triageState[slot],
        stale: true,
      };
    }
  }

  private renderTriagePanel(): void {
    const host = this.root.querySelector<HTMLElement>('#triage-slot');
    if (!host) return;

    host.innerHTML = renderTriagePanelMarkup({
      activeSlot: this.triageSlot,
      before: this.triageState.before,
      after: this.triageState.after,
      canRunBefore: this.beforeBridge.snapshot !== null,
      canRunAfter: this.hasMountedAfterPatch(),
      modelName: this.decisionModelName,
    });

    host.querySelectorAll<HTMLButtonElement>('[data-triage-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.triageSlot as StageSlot | undefined;
        if (slot && slot !== this.triageSlot) {
          this.triageSlot = slot;
          this.renderTriagePanel();
        }
      });
    });

    host.querySelector<HTMLButtonElement>('#run-triage-active-btn')?.addEventListener('click', () => {
      void this.runTriage(this.triageSlot);
    });

    host.querySelector<HTMLButtonElement>('#run-triage-both-btn')?.addEventListener('click', () => {
      void this.runTriageBoth();
    });

    this.updateDrawerBadges();
  }

  private isPersonaRunning(): boolean {
    return (
      this.personaState.before.status === 'running' ||
      this.personaState.after.status === 'running'
    );
  }

  private resetPersonaSessions(): void {
    this.personaState = {
      before: createInitialPersonaSession(this.selectedPersona, DEFAULT_PERSONA_MAX_STEPS),
      after: createInitialPersonaSession(this.selectedPersona, DEFAULT_PERSONA_MAX_STEPS),
    };
    this.renderPersonaPanel();
  }

  private buildPersonaDriver(
    slot: StageSlot,
    signal: AbortSignal,
    stepDelayMs: number
  ): PersonaStepDriver {
    const bridge = slot === 'before' ? this.beforeBridge : this.afterBridge;
    const stageTitle =
      slot === 'before'
        ? this.activeTarget.title
        : `${this.activeTarget.title} (After Remediation)`;

    return {
      slot,
      targetTitle: stageTitle,
      userGoal: this.activeTarget.user_goal,
      getSnapshot: () => this.getSnapshot(slot),
      executeDomAction: (action, targetNodeId) =>
        this.executeAction(slot, action, targetNodeId),
      highlightNode: (nodeId) => bridge.highlightNode(nodeId),
      abortSignal: signal,
      stepDelayMs,
      nowTimestamp: nowStamp,
      onStateChange: (nextState: PersonaSessionState, latestEntry?: PersonaTimelineEntry) => {
        this.personaState[slot] = nextState;
        if (latestEntry) {
          const actionSummary =
            latestEntry.action === 'CLICK_ID' && latestEntry.target_node_id
              ? `${latestEntry.action} ${latestEntry.target_node_id}`
              : latestEntry.action;
          this.pushLog(
            slot,
            'PERSONA',
            `[${PERSONA_PROFILES[latestEntry.persona_id].name} step ${latestEntry.step_index}/${latestEntry.max_steps}] ${actionSummary} — ${latestEntry.persona_thought}`,
            latestEntry.previous_node_id,
            latestEntry.active_node_id,
            latestEntry.modal_trap_detected,
            latestEntry.defect_count
          );
          this.renderInspector();
        }
        this.syncTtsTranscripts();
        this.renderTtsPanel();
        this.renderPersonaPanel();
        if (latestEntry) {
          const list = this.root.querySelector<HTMLElement>('#persona-timeline-list');
          if (list) {
            list.scrollTop = list.scrollHeight;
          }
        }
      },
    };
  }

  private announcePersonaOutcome(slot: StageSlot, state: PersonaSessionState): void {
    const name = PERSONA_PROFILES[state.persona_id].name;
    if (state.status === 'blocked') {
      this.announce(
        `${name} blocked on ${slot} stage at step ${state.current_step}: ${state.final_barrier_summary ?? 'accessibility barrier encountered'}`
      );
    } else if (state.status === 'goal_reached') {
      this.announce(
        `${name} completed the goal on ${slot} stage in ${state.current_step} steps.`
      );
    } else if (state.status === 'error' && state.error) {
      this.maybeSurfaceGlobalNotice(new Error(state.error), 'Autonomous Persona Agent');
      this.announce(`Persona agent error: ${state.error}`);
    }
  }

  private renderPersonaPanel(): void {
    const host = this.root.querySelector<HTMLElement>('#persona-slot');
    if (!host) return;

    host.innerHTML = renderPersonaPanelMarkup({
      activeSlot: this.personaSlot,
      selectedPersona: this.selectedPersona,
      viewportMode: this.viewportMode,
      reasoningModel: this.reasoningModelName,
      before: this.personaState.before,
      after: this.personaState.after,
      canRunBefore: this.beforeBridge.snapshot !== null,
      canRunAfter: this.hasMountedAfterPatch(),
      activeTtsStepKey: this.stepAudioStatus.activeKey,
      ttsStepLoading: this.stepAudioStatus.loading,
    });

    host.querySelectorAll<HTMLButtonElement>('[data-persona-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.personaSlot as StageSlot | undefined;
        if (slot && slot !== this.personaSlot && !this.isPersonaRunning()) {
          this.personaSlot = slot;
          this.renderPersonaPanel();
        }
      });
    });

    host.querySelectorAll<HTMLButtonElement>('[data-persona-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.personaId as PersonaId | undefined;
        if (id && id !== this.selectedPersona) {
          this.setPersona(id);
        }
      });
    });

    host.querySelector<HTMLButtonElement>('#persona-apply-vp-btn')?.addEventListener('click', () => {
      const targetMode = PERSONA_PROFILES[this.selectedPersona].recommendedViewport;
      void this.setViewportMode(targetMode);
    });

    host.querySelector<HTMLButtonElement>('#run-persona-loop-btn')?.addEventListener('click', () => {
      void this.runPersona(this.personaSlot);
    });

    host.querySelector<HTMLButtonElement>('#step-persona-once-btn')?.addEventListener('click', () => {
      void this.stepPersonaOnce(this.personaSlot);
    });

    host.querySelector<HTMLButtonElement>('#stop-persona-btn')?.addEventListener('click', () => {
      this.stopPersonaRun();
      this.announce('Stopped autonomous persona run');
    });

    host.querySelector<HTMLButtonElement>('#reset-persona-btn')?.addEventListener('click', () => {
      this.resetPersonaSlot(this.personaSlot);
      this.announce(`Reset ${this.personaSlot} persona timeline`);
    });

    host.querySelectorAll<HTMLButtonElement>('[data-persona-ping-node]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = (btn.dataset.personaPingSlot as StageSlot | undefined) ?? this.personaSlot;
        const nodeId = btn.dataset.personaPingNode || null;
        const bridge = slot === 'before' ? this.beforeBridge : this.afterBridge;
        bridge.highlightNode(nodeId);
      });
    });

    host.querySelectorAll<HTMLButtonElement>('[data-tts-step-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stepKey = btn.dataset.ttsStepKey;
        const slot = (btn.dataset.ttsStepSlot as StageSlot | undefined) ?? this.personaSlot;
        const text = btn.dataset.ttsStepText ?? '';
        if (stepKey && text.trim()) {
          void this.playStepTts(stepKey, slot, text);
        }
      });
    });

    this.syncClarityPersonaPills();
    this.renderAfterPreviewCard();
    this.renderViewportThoughtPills();
    this.updateDrawerBadges();
  }

  private shortActiveTargetLabel(): string {
    if (this.activeTarget.id === 'local-preview') {
      return 'Civic Portal';
    }
    if (TARGET_SHORT_LABELS[this.activeTarget.id]) {
      return TARGET_SHORT_LABELS[this.activeTarget.id];
    }
    const clean = this.activeTarget.title.trim();
    return clean.length > 22 ? `${clean.slice(0, 21)}…` : clean;
  }

  private syncClarityPersonaPills(): void {
    const busy = this.isPersonaRunning() || this.quickDemoState.phase === 'running';
    this.root.querySelectorAll<HTMLButtonElement>('[data-clarity-persona-id]').forEach((btn) => {
      const id = btn.dataset.clarityPersonaId as PersonaId | undefined;
      btn.setAttribute('aria-pressed', String(id === this.selectedPersona));
      btn.disabled = busy;
    });
  }

  private renderAfterPreviewCard(): void {
    const overlay = this.root.querySelector<HTMLElement>('#after-preview-overlay');
    if (!overlay) return;

    if (!this.afterIsPlaceholder) {
      overlay.hidden = true;
      overlay.innerHTML = '';
      return;
    }

    const personaName = PERSONA_PROFILES[this.selectedPersona].name;
    const targetShort = this.shortActiveTargetLabel();
    const running = this.quickDemoState.phase === 'running';
    const activeStage = this.quickDemoState.activeStageId;
    const isPatchTheater =
      (running && activeStage === 'patch') ||
      this.remediationState.phase === 'synthesizing' ||
      this.remediationState.phase === 'mounting';

    if (isPatchTheater) {
      const beforeSnap = this.getSnapshot('before');
      const beforeTriage = this.triageState.before.result;
      const categories = summarizeDetectedBarrierCategories(beforeSnap, beforeTriage);
      const willEscalate =
        this.remediationState.deepRepair ||
        (beforeTriage
          ? shouldRecommendNeonEscalation(
              beforeTriage.answers,
              this.personaState.before.status === 'blocked'
            )
          : false);
      const activeModel =
        this.remediationState.result?.model_used ??
        (willEscalate ? this.escalationModelName : this.reasoningModelName);
      const totalBarriers = beforeSnap?.defects.length ?? categories.length;
      const isMounting = this.remediationState.phase === 'mounting';

      const itemsHtml = categories
        .map(
          (cat) => `
            <li class="patch-theater-item sev-${cat.severity}" data-barrier-category="${escapeHtml(cat.key)}">
              <span class="patch-theater-dot" aria-hidden="true"></span>
              <div class="patch-theater-item-body">
                <div class="patch-theater-item-top">
                  <strong class="patch-theater-item-label">${escapeHtml(cat.label)}</strong>
                  <span class="patch-theater-count mono">${escapeHtml(cat.countLabel)}</span>
                </div>
                <span class="patch-theater-goal">${escapeHtml(cat.remediationGoal)}</span>
              </div>
              <span class="patch-theater-state mono">${isMounting ? 'Mounting' : 'Patching…'}</span>
            </li>`
        )
        .join('');

      overlay.hidden = false;
      overlay.innerHTML = `
        <div
          class="after-preview-card is-patch-theater"
          id="after-preview-card"
          data-patch-theater="active"
        >
          <div class="patch-theater-head">
            <div class="patch-theater-synth" role="status" aria-live="polite">
              <span class="bz-spinner" aria-hidden="true"></span>
              <span>${isMounting ? 'Hot-Mounting Repaired Page' : 'Synthesizing Live Repair'}</span>
            </div>
            <span
              class="metric-pill ${willEscalate ? 'critical' : 'focus'} patch-theater-model-pill"
              data-active-model="${escapeHtml(activeModel)}"
            >${escapeHtml(activeModel)}${willEscalate ? ' · Escalated' : ''}</span>
          </div>

          <h2 class="after-preview-heading">
            Repairing ${totalBarriers} detected ${totalBarriers === 1 ? 'barrier' : 'barriers'} on ${escapeHtml(targetShort)}
          </h2>

          <div class="patch-theater-progress" aria-hidden="true">
            <div class="patch-theater-progress-bar"></div>
          </div>

          <ul class="patch-theater-list" aria-label="Detected barrier categories being repaired">
            ${itemsHtml}
          </ul>

          <div class="patch-theater-foot mono">
            <span>Target: 0 DOM defects · Escapable focus · Plain language</span>
          </div>
        </div>
      `;
      return;
    }

    const step1Class =
      running && (activeStage === 'probe' || activeStage === 'triage' || activeStage === 'persona_before')
        ? ' is-active'
        : running && (activeStage === 'patch' || activeStage === 'verify')
          ? ' is-done'
          : '';
    const step2Class =
      running && activeStage === 'patch'
        ? ' is-active'
        : running && activeStage === 'verify'
          ? ' is-done'
          : '';
    const step3Class = running && activeStage === 'verify' ? ' is-active' : '';

    const linterScore = this.activeTarget.naive_linter_score;
    const previewHeading =
      linterScore !== null
        ? `Why a ${linterScore}/100 linter fails here`
        : 'Why static linters miss real barriers';

    overlay.hidden = false;
    overlay.innerHTML = `
      <div class="after-preview-card" id="after-preview-card">
        <div class="after-preview-eyebrow">
          <span>After · Live Repaired Stage</span>
        </div>
        <h2 class="after-preview-heading">${escapeHtml(previewHeading)}</h2>
        <ol class="after-preview-steps">
          <li class="after-preview-step${step1Class}">
            <span class="after-step-num mono" aria-hidden="true">1</span>
            <div class="after-step-body">
              <strong class="after-step-title">1. Simulate:</strong>
              <span>${escapeHtml(personaName)} tries the left page and hits real barriers</span>
            </div>
          </li>
          <li class="after-preview-step${step2Class}">
            <span class="after-step-num mono" aria-hidden="true">2</span>
            <div class="after-step-body">
              <strong class="after-step-title">2. Patch:</strong>
              <span>Gemini rewrites HTML, CSS, ARIA &amp; plain language</span>
            </div>
          </li>
          <li class="after-preview-step${step3Class}">
            <span class="after-step-num mono" aria-hidden="true">3</span>
            <div class="after-step-body">
              <strong class="after-step-title">3. Verify:</strong>
              <span>The fixed page mounts here and re-tests to 0 defects</span>
            </div>
          </li>
        </ol>
        <div class="after-preview-cta-wrap">
          <button
            type="button"
            class="btn after-preview-cta"
            id="after-preview-cta-btn"
            ${running ? 'disabled' : ''}
          >
            <span class="cta-icon" aria-hidden="true">${running ? '◌' : '▶'}</span>
            <span>${running ? `Running ${escapeHtml(personaName)}…` : `Run ${escapeHtml(personaName)} on ${escapeHtml(targetShort)}`}</span>
          </button>
        </div>
      </div>
    `;

    overlay.querySelector<HTMLButtonElement>('#after-preview-cta-btn')?.addEventListener('click', () => {
      void this.runFullClosedLoopDemo();
    });
  }

  private getActiveThoughtPillData(slot: StageSlot): {
    stepLabel: string;
    actionLabel: string | null;
    thought: string;
    tone: 'focus' | 'warn' | 'clean' | 'critical';
  } | null {
    const personaSession = this.personaState[slot];
    const personaName = PERSONA_PROFILES[personaSession.persona_id].name;

    if (personaSession.status === 'running') {
      const latest =
        personaSession.steps.length > 0
          ? personaSession.steps[personaSession.steps.length - 1]
          : null;
      if (latest) {
        const actionLabel =
          latest.action === 'CLICK_ID' && latest.target_node_id
            ? `${latest.action} ${latest.target_node_id}`
            : latest.action;
        const tone =
          latest.action === 'BLOCKED' || latest.modal_trap_detected
            ? 'critical'
            : latest.action === 'GOAL_REACHED'
              ? 'clean'
              : latest.action === 'ESCAPE'
                ? 'warn'
                : 'focus';
        return {
          stepLabel: `${personaName} · Step ${latest.step_index}/${latest.max_steps}`,
          actionLabel,
          thought: latest.persona_thought,
          tone,
        };
      }
      const nextStep = Math.min(personaSession.current_step + 1, personaSession.max_steps);
      return {
        stepLabel: `${personaName} · Step ${nextStep}/${personaSession.max_steps}`,
        actionLabel: 'THINKING',
        thought:
          slot === 'before'
            ? 'Inspecting interactive controls and planning the first action…'
            : 'Inspecting the repaired page to verify every barrier is resolved…',
        tone: 'focus',
      };
    }

    if (this.quickDemoState.phase === 'running') {
      const stage = this.quickDemoState.activeStageId;
      const selectedName = PERSONA_PROFILES[this.selectedPersona].name;
      if (slot === 'before' && (stage === 'probe' || stage === 'triage')) {
        return {
          stepLabel: stage === 'probe' ? 'Step 1/5 · Scanning' : 'Step 2/5 · Triage',
          actionLabel: stage === 'probe' ? 'PROBE' : 'RUBRICS',
          thought:
            stage === 'probe'
              ? `Scanning DOM focus order, contrast, and layout physics before ${selectedName} starts…`
              : 'Scoring focus traps, visual clipping, screen-reader clarity, and plain language…',
          tone: 'focus',
        };
      }
      if (slot === 'before' && stage === 'persona_before') {
        return {
          stepLabel: `${selectedName} · Step 1/${DEFAULT_PERSONA_MAX_STEPS}`,
          actionLabel: 'STARTING',
          thought: 'Launching live persona test on the original page…',
          tone: 'focus',
        };
      }
      if (slot === 'after' && stage === 'patch') {
        return {
          stepLabel: 'Step 4/5 · Patching',
          actionLabel: 'GEMINI',
          thought: `Rewriting HTML, CSS, ARIA & plain language to fix the barriers ${selectedName} hit…`,
          tone: 'warn',
        };
      }
      if (slot === 'after' && stage === 'verify') {
        return {
          stepLabel: 'Step 5/5 · Verifying',
          actionLabel: 'RE-TEST',
          thought: `Re-scoring the repaired page and preparing ${selectedName} to re-test…`,
          tone: 'clean',
        };
      }
    }

    if (
      slot === 'after' &&
      (this.remediationState.phase === 'synthesizing' ||
        this.remediationState.phase === 'mounting' ||
        this.remediationState.phase === 'verifying_triage' ||
        this.remediationState.phase === 'verifying_persona')
    ) {
      const selectedName = PERSONA_PROFILES[this.selectedPersona].name;
      if (this.remediationState.phase === 'synthesizing') {
        return {
          stepLabel: 'Patching',
          actionLabel: 'GEMINI',
          thought: 'Synthesizing surgical HTML, CSS, ARIA & plain-language fixes…',
          tone: 'warn',
        };
      }
      if (this.remediationState.phase === 'mounting') {
        return {
          stepLabel: 'Mounting',
          actionLabel: 'LIVE DOM',
          thought: 'Mounting the repaired webpage into the After viewport…',
          tone: 'focus',
        };
      }
      return {
        stepLabel: 'Verifying',
        actionLabel: 'RE-TEST',
        thought: `Re-testing the repaired page with calibrated rubrics and ${selectedName}…`,
        tone: 'clean',
      };
    }

    return null;
  }

  private renderViewportThoughtPills(): void {
    for (const slot of ['before', 'after'] as const) {
      const pill = this.root.querySelector<HTMLElement>(`#thought-pill-${slot}`);
      if (!pill) continue;
      const data = this.getActiveThoughtPillData(slot);
      if (!data) {
        pill.hidden = true;
        pill.innerHTML = '';
        continue;
      }
      pill.hidden = false;
      pill.className = `viewport-thought-pill tone-${data.tone}`;
      pill.innerHTML = `
        <span class="thought-pill-dot" aria-hidden="true"></span>
        <span class="thought-pill-step mono">${escapeHtml(data.stepLabel)}</span>
        ${data.actionLabel ? `<span class="thought-pill-action mono">${escapeHtml(data.actionLabel)}</span>` : ''}
        <span class="thought-pill-text">${escapeHtml(data.thought)}</span>
      `;
    }
  }

  private revokeTtsUrls(): void {
    if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
    for (const slot of ['before', 'after'] as const) {
      const url = this.ttsState[slot].audioUrl;
      if (url) {
        URL.revokeObjectURL(url);
      }
    }
    if (this.stepAudioUrl) {
      URL.revokeObjectURL(this.stepAudioUrl);
      this.stepAudioUrl = null;
    }
  }

  private abortTtsPrewarm(): void {
    if (this.ttsPrewarmAbortController) {
      this.ttsPrewarmAbortController.abort();
      this.ttsPrewarmAbortController = null;
    }
    this.ttsPrewarmInflight = { before: null, after: null };
  }

  private prewarmTtsInBackground(expectedToken: number): Promise<void> {
    this.abortTtsPrewarm();
    if (expectedToken !== this.runToken || !this.hasMountedAfterPatch()) {
      return Promise.resolve();
    }

    this.syncTtsTranscripts();
    const voice = this.selectedTtsVoice;
    const prewarmController = new AbortController();
    this.ttsPrewarmAbortController = prewarmController;

    const tasks = (['before', 'after'] as const).map((slot) => {
      const capped = capTtsTranscript(this.ttsState[slot].transcript);
      if (!capped) {
        return Promise.resolve();
      }
      const existing = this.ttsState[slot];
      if (
        existing.audioUrl &&
        existing.audioTranscript === capped &&
        existing.audioVoice === voice
      ) {
        return Promise.resolve();
      }

      const promise: Promise<TtsSynthesisResult | null> = requestScreenReaderTts(
        {
          transcript: capped,
          voice,
        },
        boundFetch,
        prewarmController.signal
      )
        .then((result) => {
          if (
            expectedToken !== this.runToken ||
            prewarmController.signal.aborted ||
            this.selectedTtsVoice !== voice ||
            capTtsTranscript(this.ttsState[slot].transcript) !== capped
          ) {
            if (
              result.objectUrl &&
              typeof URL !== 'undefined' &&
              typeof URL.revokeObjectURL === 'function'
            ) {
              URL.revokeObjectURL(result.objectUrl);
            }
            return null;
          }

          const current = this.ttsState[slot];
          if (
            current.audioUrl &&
            current.audioTranscript === capped &&
            current.audioVoice === voice
          ) {
            if (
              result.objectUrl &&
              result.objectUrl !== current.audioUrl &&
              typeof URL !== 'undefined' &&
              typeof URL.revokeObjectURL === 'function'
            ) {
              URL.revokeObjectURL(result.objectUrl);
            }
            return result;
          }

          if (
            current.audioUrl &&
            current.audioUrl !== result.objectUrl &&
            typeof URL !== 'undefined' &&
            typeof URL.revokeObjectURL === 'function'
          ) {
            URL.revokeObjectURL(current.audioUrl);
          }

          this.ttsState[slot] = {
            ...current,
            status: current.status === 'idle' ? 'ready' : current.status,
            audioUrl: result.objectUrl,
            audioTranscript: result.transcript,
            audioVoice: result.voice,
            cacheStatus: result.cacheStatus,
            latencyMs: result.latencyMs,
            byteLength: result.byteLength,
            durationSec: result.durationSec ?? null,
            chars: result.chars,
            cacheKeyPrefix: result.cacheKeyPrefix,
            error: current.status === 'error' ? null : current.error,
          };
          this.renderTtsPanel();
          return result;
        })
        .catch(() => null)
        .finally(() => {
          if (this.ttsPrewarmInflight[slot]?.promise === promise) {
            this.ttsPrewarmInflight[slot] = null;
          }
        });

      this.ttsPrewarmInflight[slot] = { transcript: capped, voice, promise };
      return promise.then(() => undefined);
    });

    return Promise.allSettled(tasks).then(() => {
      if (this.ttsPrewarmAbortController === prewarmController) {
        this.ttsPrewarmAbortController = null;
      }
    });
  }

  private resetTtsState(): void {
    this.abortTtsPrewarm();
    this.stopAllTts();
    this.revokeTtsUrls();
    this.ttsState = {
      before: createInitialTtsSlotState(this.selectedTtsVoice),
      after: createInitialTtsSlotState(this.selectedTtsVoice),
    };
    this.syncTtsTranscripts();
    this.renderTtsPanel();
  }

  private syncTtsTranscripts(): void {
    for (const slot of ['before', 'after'] as const) {
      const built = buildScreenReaderTranscript({
        slot,
        targetTitle: this.activeTarget.title,
        userGoal: this.activeTarget.user_goal,
        snapshot: this.getSnapshot(slot),
        personaSession: this.personaState[slot],
      });
      this.ttsState[slot] = {
        ...this.ttsState[slot],
        transcript: built.transcript,
        source: built.source,
        sourceLabel: built.sourceLabel,
        voice: this.selectedTtsVoice,
      };
    }
  }

  stopAllTts(): void {
    this.ttsComparing = false;
    if (this.ttsAbortController) {
      this.ttsAbortController.abort();
      this.ttsAbortController = null;
    }

    for (const slot of ['before', 'after'] as const) {
      const player = this.ttsPlayers[slot];
      if (player) {
        player.pause();
        player.currentTime = 0;
        player.onended = null;
        player.onerror = null;
      }
      if (this.ttsState[slot].status === 'playing' || this.ttsState[slot].status === 'loading') {
        this.ttsState[slot] = {
          ...this.ttsState[slot],
          status: this.ttsState[slot].audioUrl ? 'ready' : 'idle',
        };
      }
    }

    if (this.stepAudioPlayer) {
      this.stepAudioPlayer.pause();
      this.stepAudioPlayer.currentTime = 0;
      this.stepAudioPlayer.onended = null;
      this.stepAudioPlayer.onerror = null;
    }
    if (this.stepAudioStatus.activeKey || this.stepAudioStatus.loading || this.stepAudioStatus.playing) {
      this.stepAudioStatus = {
        activeKey: null,
        slot: null,
        transcript: null,
        loading: false,
        playing: false,
        cacheStatus: null,
        error: null,
      };
    }

    this.renderTtsPanel();
    this.renderPersonaPanel();
  }

  async playTtsSlot(slot: StageSlot, options: { keepCompare?: boolean } = {}): Promise<boolean> {
    if (slot === 'after' && !this.hasMountedAfterPatch()) {
      return false;
    }

    if (this.ttsState[slot].status === 'playing') {
      this.stopAllTts();
      this.announce(`Stopped ${slot} screen-reader audio.`);
      return false;
    }

    const wasComparing = options.keepCompare === true;
    this.stopAllTts();
    if (wasComparing) {
      this.ttsComparing = true;
    }

    this.syncTtsTranscripts();
    const transcript = this.ttsState[slot].transcript.trim();
    const cappedTranscript = capTtsTranscript(transcript);
    if (!cappedTranscript) {
      this.ttsState[slot] = {
        ...this.ttsState[slot],
        status: 'error',
        error: `No ${slot} screen-reader transcript is available yet.`,
      };
      this.renderTtsPanel();
      return false;
    }

    const controller = new AbortController();
    this.ttsAbortController = controller;

    // 0-ms instant playback when background pre-warm or prior synthesis already cached this exact WAV
    const cachedSlot = this.ttsState[slot];
    if (
      cachedSlot.audioUrl &&
      cachedSlot.audioTranscript === cappedTranscript &&
      cachedSlot.audioVoice === this.selectedTtsVoice
    ) {
      try {
        return await this.playAudioUrlForSlot(slot, cachedSlot.audioUrl, controller.signal);
      } finally {
        if (this.ttsAbortController === controller) {
          this.ttsAbortController = null;
        }
      }
    }

    this.ttsState[slot] = {
      ...this.ttsState[slot],
      status: 'loading',
      error: null,
    };
    this.renderTtsPanel();
    this.announce(`Generating screen-reader audio for ${slot} stage…`);

    try {
      const inflight = this.ttsPrewarmInflight[slot];
      let result: TtsSynthesisResult | null = null;
      if (
        inflight &&
        inflight.transcript === cappedTranscript &&
        inflight.voice === this.selectedTtsVoice
      ) {
        result = await new Promise<TtsSynthesisResult | null>((resolve, reject) => {
          const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
          if (controller.signal.aborted) {
            onAbort();
            return;
          }
          controller.signal.addEventListener('abort', onAbort, { once: true });
          inflight.promise.then(
            (res) => {
              controller.signal.removeEventListener('abort', onAbort);
              resolve(res);
            },
            () => {
              controller.signal.removeEventListener('abort', onAbort);
              resolve(null);
            }
          );
        });
      }

      if (!result) {
        result = await requestScreenReaderTts(
          {
            transcript: cappedTranscript,
            voice: this.selectedTtsVoice,
          },
          boundFetch,
          controller.signal
        );
      }

      if (controller.signal.aborted) {
        if (
          result.objectUrl &&
          result.objectUrl !== this.ttsState[slot].audioUrl &&
          typeof URL !== 'undefined' &&
          typeof URL.revokeObjectURL === 'function'
        ) {
          URL.revokeObjectURL(result.objectUrl);
        }
        return false;
      }

      const prevUrl = this.ttsState[slot].audioUrl;
      if (prevUrl && prevUrl !== result.objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(prevUrl);
      }

      this.ttsState[slot] = {
        ...this.ttsState[slot],
        status: 'ready',
        audioUrl: result.objectUrl,
        audioTranscript: result.transcript,
        audioVoice: result.voice,
        cacheStatus: result.cacheStatus,
        latencyMs: result.latencyMs,
        byteLength: result.byteLength,
        durationSec: result.durationSec ?? null,
        chars: result.chars,
        cacheKeyPrefix: result.cacheKeyPrefix,
        error: null,
      };

      const snap = this.getSnapshot(slot);
      this.pushLog(
        slot,
        'TTS',
        `${this.ttsModelName} (${result.latencyMs}ms, X-TTS-Cache: ${result.cacheStatus}, voice=${result.voice}, ${(result.byteLength / 1024).toFixed(1)} KB WAV)`,
        snap?.active_node_id ?? null,
        snap?.active_node_id ?? null,
        snap?.modal_trap_detected ?? false,
        snap?.defects.length ?? 0
      );
      this.renderInspector();

      if (!result.objectUrl) {
        this.renderTtsPanel();
        return true;
      }

      return await this.playAudioUrlForSlot(slot, result.objectUrl, controller.signal);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return false;
      }
      const message =
        err instanceof TtsApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Screen-reader TTS synthesis failed.';
      this.ttsState[slot] = {
        ...this.ttsState[slot],
        status: 'error',
        error: message,
      };
      this.maybeSurfaceGlobalNotice(err, 'Audible TTS Proof');
      this.renderTtsPanel();
      this.announce(`Screen-reader audio failed for ${slot}: ${message}`);
      return false;
    } finally {
      if (this.ttsAbortController === controller) {
        this.ttsAbortController = null;
      }
    }
  }

  private playAudioUrlForSlot(
    slot: StageSlot,
    audioUrl: string,
    signal: AbortSignal
  ): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let player = this.ttsPlayers[slot];
      if (!player) {
        player = new Audio();
        this.ttsPlayers[slot] = player;
      }

      player.pause();
      player.src = audioUrl;
      player.currentTime = 0;

      player.onloadedmetadata = () => {
        if (
          player &&
          Number.isFinite(player.duration) &&
          player.duration > 0 &&
          !this.ttsState[slot].durationSec
        ) {
          this.ttsState[slot] = {
            ...this.ttsState[slot],
            durationSec: Math.round(player.duration * 100) / 100,
          };
          this.renderTtsPanel();
        }
      };

      const finish = (completed: boolean) => {
        if (player) {
          player.onloadedmetadata = null;
          player.onended = null;
          player.onerror = null;
        }
        if (this.ttsState[slot].status === 'playing') {
          this.ttsState[slot] = {
            ...this.ttsState[slot],
            status: 'ready',
          };
          this.renderTtsPanel();
        }
        resolve(completed);
      };

      player.onended = () => finish(true);
      player.onerror = () => {
        this.ttsState[slot] = {
          ...this.ttsState[slot],
          status: 'error',
          error: 'Browser failed to decode audio/wav playback. Use Download .wav to inspect.',
        };
        this.renderTtsPanel();
        resolve(false);
      };

      this.ttsState[slot] = {
        ...this.ttsState[slot],
        status: 'playing',
        error: null,
      };
      this.renderTtsPanel();
      this.announce(
        slot === 'before'
          ? 'Playing broken screen-reader audio for Before stage.'
          : 'Playing remediated screen-reader audio for After stage.'
      );

      const playPromise = player.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise.catch(() => {
          if (signal.aborted) {
            resolve(false);
            return;
          }
          this.ttsState[slot] = {
            ...this.ttsState[slot],
            status: 'ready',
            error: 'Audio synthesized and ready — browser blocked autoplay; click play again or download WAV.',
          };
          this.renderTtsPanel();
          resolve(false);
        });
      }
    });
  }

  async compareTtsBeforeAfter(): Promise<void> {
    if (!this.hasMountedAfterPatch()) {
      return;
    }

    if (this.ttsComparing) {
      this.stopAllTts();
      this.announce('Stopped Before to After audio comparison.');
      return;
    }

    this.ttsComparing = true;
    this.renderTtsPanel();

    const beforeDone = await this.playTtsSlot('before', { keepCompare: true });
    if (!beforeDone || !this.ttsComparing) {
      this.ttsComparing = false;
      this.renderTtsPanel();
      return;
    }

    await this.playTtsSlot('after', { keepCompare: true });
    this.ttsComparing = false;
    this.renderTtsPanel();
    this.announce('Completed Before to After screen-reader audio comparison.');
  }

  async playStepTts(stepKey: string, slot: StageSlot, text: string): Promise<void> {
    if (this.stepAudioStatus.activeKey === stepKey && this.stepAudioStatus.playing) {
      this.stopAllTts();
      return;
    }

    this.stopAllTts();
    const controller = new AbortController();
    this.ttsAbortController = controller;

    this.stepAudioStatus = {
      activeKey: stepKey,
      slot,
      transcript: text,
      loading: true,
      playing: false,
      cacheStatus: null,
      error: null,
    };
    this.renderPersonaPanel();
    this.renderTtsPanel();

    try {
      const result = await requestScreenReaderTts(
        {
          transcript: text,
          voice: this.selectedTtsVoice,
        },
        boundFetch,
        controller.signal
      );

      if (controller.signal.aborted) {
        if (result.objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(result.objectUrl);
        }
        return;
      }

      if (this.stepAudioUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(this.stepAudioUrl);
      }
      this.stepAudioUrl = result.objectUrl;

      this.pushLog(
        slot,
        'TTS',
        `Step readout (${result.latencyMs}ms, X-TTS-Cache: ${result.cacheStatus}, voice=${result.voice})`,
        null,
        null,
        false,
        this.getSnapshot(slot)?.defects.length ?? 0
      );
      this.renderInspector();

      if (!result.objectUrl) {
        this.stepAudioStatus = {
          activeKey: null,
          slot: null,
          transcript: null,
          loading: false,
          playing: false,
          cacheStatus: result.cacheStatus,
          error: null,
        };
        this.renderPersonaPanel();
        this.renderTtsPanel();
        return;
      }

      if (!this.stepAudioPlayer) {
        this.stepAudioPlayer = new Audio();
      }
      this.stepAudioPlayer.pause();
      this.stepAudioPlayer.src = result.objectUrl;
      this.stepAudioPlayer.currentTime = 0;

      this.stepAudioStatus = {
        activeKey: stepKey,
        slot,
        transcript: text,
        loading: false,
        playing: true,
        cacheStatus: result.cacheStatus,
        error: null,
      };
      this.renderPersonaPanel();
      this.renderTtsPanel();

      this.stepAudioPlayer.onended = () => {
        this.stepAudioStatus = {
          activeKey: null,
          slot: null,
          transcript: null,
          loading: false,
          playing: false,
          cacheStatus: result.cacheStatus,
          error: null,
        };
        this.renderPersonaPanel();
        this.renderTtsPanel();
      };
      this.stepAudioPlayer.onerror = () => {
        this.stepAudioStatus = {
          activeKey: null,
          slot: null,
          transcript: null,
          loading: false,
          playing: false,
          cacheStatus: null,
          error: 'Unable to play synthesized step WAV audio.',
        };
        this.renderPersonaPanel();
        this.renderTtsPanel();
      };

      const p = this.stepAudioPlayer.play();
      if (p && typeof p.then === 'function') {
        p.catch(() => {
          this.stepAudioStatus = {
            activeKey: null,
            slot: null,
            transcript: null,
            loading: false,
            playing: false,
            cacheStatus: result.cacheStatus,
            error: 'Browser blocked autoplay for step readout; click Hear Step again.',
          };
          this.renderPersonaPanel();
          this.renderTtsPanel();
        });
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      const message =
        err instanceof TtsApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to synthesize step audio.';
      this.stepAudioStatus = {
        activeKey: null,
        slot: null,
        transcript: null,
        loading: false,
        playing: false,
        cacheStatus: null,
        error: message,
      };
      this.renderPersonaPanel();
      this.renderTtsPanel();
    } finally {
      if (this.ttsAbortController === controller) {
        this.ttsAbortController = null;
      }
    }
  }

  private renderLiveCaptionBanner(): void {
    const host = this.root.querySelector<HTMLElement>('#live-caption-slot');
    if (!host) return;

    const beforeActive =
      this.ttsState.before.status === 'loading' || this.ttsState.before.status === 'playing';
    const afterActive =
      this.ttsState.after.status === 'loading' || this.ttsState.after.status === 'playing';
    const stepActive =
      (this.stepAudioStatus.loading || this.stepAudioStatus.playing) &&
      Boolean(this.stepAudioStatus.transcript?.trim());

    let html = '';
    if (beforeActive) {
      html = renderLiveCaptionBannerMarkup({
        active: true,
        loading: this.ttsState.before.status === 'loading',
        slot: 'before',
        speakerLabel: 'Blind User Screen Reader · Before (Broken Page)',
        voice: this.ttsState.before.voice || this.selectedTtsVoice,
        durationSec: this.ttsState.before.durationSec ?? null,
        transcript: this.ttsState.before.transcript,
      });
    } else if (afterActive) {
      html = renderLiveCaptionBannerMarkup({
        active: true,
        loading: this.ttsState.after.status === 'loading',
        slot: 'after',
        speakerLabel: 'Blind User Screen Reader · After (Repaired Page)',
        voice: this.ttsState.after.voice || this.selectedTtsVoice,
        durationSec: this.ttsState.after.durationSec ?? null,
        transcript: this.ttsState.after.transcript,
      });
    } else if (stepActive && this.stepAudioStatus.transcript) {
      const slot = this.stepAudioStatus.slot ?? 'before';
      html = renderLiveCaptionBannerMarkup({
        active: true,
        loading: this.stepAudioStatus.loading,
        slot,
        speakerLabel:
          slot === 'before'
            ? 'Blind User Screen Reader · Before (Step)'
            : 'Blind User Screen Reader · After (Step)',
        voice: this.selectedTtsVoice,
        transcript: this.stepAudioStatus.transcript,
      });
    }

    host.innerHTML = html;
    host.querySelector<HTMLButtonElement>('#live-caption-stop-btn')?.addEventListener('click', () => {
      this.stopAllTts();
    });
  }

  private renderTtsPanel(): void {
    this.renderLiveCaptionBanner();
    this.renderQuickDemoPanel();

    const host = this.root.querySelector<HTMLElement>('#tts-slot');
    if (!host) return;

    host.innerHTML = renderTtsProofPanelMarkup({
      ttsModel: this.ttsModelName,
      selectedVoice: this.selectedTtsVoice,
      comparing: this.ttsComparing,
      before: this.ttsState.before,
      after: this.ttsState.after,
      hasMountedAfterPatch: this.hasMountedAfterPatch(),
      stepAudioStatus: this.stepAudioStatus,
    });

    host.querySelector<HTMLSelectElement>('#tts-voice-select')?.addEventListener('change', (e) => {
      const sel = e.currentTarget as HTMLSelectElement;
      this.selectedTtsVoice = sel.value || DEFAULT_TTS_VOICE;
      this.abortTtsPrewarm();
      this.syncTtsTranscripts();
      this.renderTtsPanel();
      this.announce(`Screen-reader voice set to ${this.selectedTtsVoice}`);
    });

    host.querySelector<HTMLButtonElement>('#tts-compare-ab-btn')?.addEventListener('click', () => {
      void this.compareTtsBeforeAfter();
    });

    host.querySelector<HTMLButtonElement>('#tts-stop-all-btn')?.addEventListener('click', () => {
      this.stopAllTts();
    });

    host.querySelectorAll<HTMLButtonElement>('[data-tts-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.ttsPlay as StageSlot | undefined;
        if (slot) {
          void this.playTtsSlot(slot);
        }
      });
    });

    this.updateDrawerBadges();
  }

  private resetRemediationState(): void {
    this.copiedDiff = false;
    if (this.copiedDiffTimer !== null) {
      window.clearTimeout(this.copiedDiffTimer);
      this.copiedDiffTimer = null;
    }
    this.remediationState = {
      ...createInitialRemediationState(),
      deepRepair: this.remediationState.deepRepair,
      autoVerify: this.remediationState.autoVerify,
    };
    this.renderRemediationPanel();
  }

  private triggerTextDownload(filename: string, content: string, mimeType: string): void {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private renderRemediationPanel(): void {
    const host = this.root.querySelector<HTMLElement>('#remediation-slot');
    if (!host) return;

    host.innerHTML = renderRemediationPanelMarkup({
      state: this.remediationState,
      reasoningModel: this.reasoningModelName,
      escalationModel: this.escalationModelName,
      beforeTriage: this.triageState.before.result,
      canRemediate: this.beforeBridge.snapshot !== null && Boolean(this.activeTarget.html.trim()),
      hasPatchedAfter: this.remediationState.result !== null,
      copiedDiff: this.copiedDiff,
    });

    host.querySelector<HTMLInputElement>('#deep-repair-toggle')?.addEventListener('change', (e) => {
      const checked = (e.currentTarget as HTMLInputElement).checked;
      this.remediationState = {
        ...this.remediationState,
        deepRepair: checked,
      };
      this.renderRemediationPanel();
    });

    host.querySelector<HTMLInputElement>('#auto-verify-toggle')?.addEventListener('change', (e) => {
      const checked = (e.currentTarget as HTMLInputElement).checked;
      this.remediationState = {
        ...this.remediationState,
        autoVerify: checked,
      };
      this.renderRemediationPanel();
    });

    host.querySelector<HTMLButtonElement>('#run-remediate-btn')?.addEventListener('click', () => {
      void this.runRemediation();
    });

    host.querySelector<HTMLButtonElement>('#reverify-after-btn')?.addEventListener('click', () => {
      void this.reverifyAfterStage();
    });

    host.querySelector<HTMLButtonElement>('#cancel-remediate-btn')?.addEventListener('click', () => {
      this.cancelRemediation();
    });

    host.querySelector<HTMLButtonElement>('#copy-diff-btn')?.addEventListener('click', async () => {
      const diffText = this.remediationState.result?.unified_diff ?? '';
      if (!diffText) return;
      try {
        await navigator.clipboard.writeText(diffText);
        this.copiedDiff = true;
        this.renderRemediationPanel();
        if (this.copiedDiffTimer !== null) {
          window.clearTimeout(this.copiedDiffTimer);
        }
        this.copiedDiffTimer = window.setTimeout(() => {
          this.copiedDiff = false;
          this.copiedDiffTimer = null;
          this.renderRemediationPanel();
        }, 2000);
        this.announce('Copied Unified Git Diff to clipboard.');
      } catch {
        this.announce('Clipboard copy unavailable; use Download .patch instead.');
      }
    });

    host.querySelector<HTMLButtonElement>('#download-patch-btn')?.addEventListener('click', () => {
      const diffText = this.remediationState.result?.unified_diff ?? '';
      if (!diffText) return;
      const filename = buildDownloadFilename(this.activeTarget.id, 'patch');
      this.triggerTextDownload(filename, diffText, 'text/x-diff;charset=utf-8');
      this.announce(`Downloaded ${filename}`);
    });

    host.querySelector<HTMLButtonElement>('#download-html-btn')?.addEventListener('click', () => {
      const htmlText = this.remediationState.result?.patched_html ?? '';
      if (!htmlText) return;
      const filename = buildDownloadFilename(this.activeTarget.id, 'html');
      this.triggerTextDownload(filename, htmlText, 'text/html;charset=utf-8');
      this.announce(`Downloaded ${filename}`);
    });

    host.querySelector<HTMLButtonElement>('#preview-pr-report-btn')?.addEventListener('click', () => {
      this.openPrReportPreview();
    });

    host.querySelector<HTMLButtonElement>('#export-pr-report-btn')?.addEventListener('click', () => {
      this.exportPrAuditReport();
    });

    this.renderAfterPreviewCard();
    this.renderViewportThoughtPills();
    this.updateDrawerBadges();
  }

  buildPrAuditReportText(): string | null {
    const result = this.remediationState.result;
    if (!result) return null;

    const personaProfile = PERSONA_PROFILES[this.selectedPersona];
    return buildPrAuditReportMarkdown({
      targetTitle: this.activeTarget.title,
      targetId: this.activeTarget.id,
      targetSource: this.activeTarget.source,
      targetUrl: this.activeTarget.source_url ?? null,
      userGoal: this.activeTarget.user_goal,
      viewportMode: this.viewportMode,
      personaId: this.selectedPersona,
      personaLabel: `${personaProfile.name} — ${personaProfile.roleTitle}`,
      decisionModel: this.decisionModelName,
      reasoningModel: this.reasoningModelName,
      remediation: result,
      verification: this.remediationState.verification,
      beforeSnap: this.getSnapshot('before'),
      afterSnap: this.getSnapshot('after'),
      beforeTriage: this.triageState.before.result,
      afterTriage: this.triageState.after.result,
      beforePersona: this.personaState.before,
      afterPersona: this.personaState.after,
      generatedAtIso: new Date().toISOString(),
    });
  }

  openPrReportPreview(): string | null {
    const markdown = this.buildPrAuditReportText();
    if (!markdown) return null;
    this.prReportMarkdown = markdown;
    const drawer = this.root.querySelector<HTMLElement>('#pr-report-drawer');
    const textarea = this.root.querySelector<HTMLTextAreaElement>('#pr-report-preview-textarea');
    const copyBtn = this.root.querySelector<HTMLButtonElement>('#copy-pr-report-btn');
    if (textarea) textarea.value = markdown;
    if (copyBtn) copyBtn.textContent = 'Copy Markdown';
    if (drawer) {
      drawer.hidden = false;
      this.prReportModalOpen = true;
      textarea?.focus();
    }
    this.announce('Opened PR accessibility audit report preview.');
    return markdown;
  }

  closePrReportPreview(): void {
    const drawer = this.root.querySelector<HTMLElement>('#pr-report-drawer');
    if (drawer) drawer.hidden = true;
    this.prReportModalOpen = false;
    this.root.querySelector<HTMLButtonElement>('#preview-pr-report-btn')?.focus();
  }

  async copyPrReportMarkdown(): Promise<void> {
    const markdown = this.prReportMarkdown || this.buildPrAuditReportText();
    if (!markdown) return;
    const copyBtn = this.root.querySelector<HTMLButtonElement>('#copy-pr-report-btn');
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(markdown);
      }
      if (copyBtn) copyBtn.textContent = 'Copied Markdown ✓';
      this.announce('Copied PR accessibility report Markdown to clipboard.');
    } catch {
      if (copyBtn) copyBtn.textContent = 'Copy failed — use Download .md';
    }
  }

  exportPrAuditReport(): string | null {
    const markdown = this.buildPrAuditReportText();
    if (!markdown) return null;

    const slugSource =
      this.activeTarget.source === 'showcase'
        ? this.activeTarget.id
        : this.activeTarget.title || this.activeTarget.id;
    const filename = buildDownloadFilename(slugSource, 'md');
    this.triggerTextDownload(filename, markdown, 'text/markdown;charset=utf-8');
    this.announce(`Exported PR accessibility report: ${filename}`);
    return markdown;
  }

  private maybeSurfaceGlobalNotice(err: unknown, sourceStage: string): void {
    const notice = classifyStudioError(err, { sourceStage });
    if (
      notice.kind === 'quota' ||
      notice.kind === 'config' ||
      notice.kind === 'unavailable' ||
      notice.kind === 'network' ||
      notice.status === 413 ||
      notice.code === 'payload_too_large'
    ) {
      this.globalNotice = notice;
      this.renderQuickDemoPanel();
    }
  }

  private updateTopbarCta(): void {
    const ctaBtn = this.root.querySelector<HTMLButtonElement>('#run-full-demo-btn');
    const stopBtn = this.root.querySelector<HTMLButtonElement>('#stop-full-demo-btn');
    const running = this.quickDemoState.phase === 'running';
    const canRun = this.beforeBridge.snapshot !== null && Boolean(this.activeTarget.html.trim());

    if (ctaBtn) {
      ctaBtn.disabled = !canRun || running;
      const iconEl = ctaBtn.querySelector<HTMLElement>('.cta-icon');
      const labelEl = ctaBtn.querySelector<HTMLElement>('.cta-label');
      if (iconEl) {
        iconEl.textContent = running ? '◌' : '▶';
      }
      if (labelEl) {
        labelEl.textContent = running ? 'Simulating…' : 'Simulate & Fix';
      }
    }
    if (stopBtn) {
      stopBtn.hidden = !running;
    }
  }

  private updateDrawerBadges(): void {
    const setBadge = (
      id: string,
      text: string | null,
      tone: 'neutral' | 'focus' | 'clean' | 'warn' | 'critical' = 'neutral'
    ) => {
      const el = this.root.querySelector<HTMLElement>(`#${id}`);
      if (!el) return;
      if (!text) {
        el.hidden = true;
        el.textContent = '';
        el.className = 'drawer-tab-badge';
        return;
      }
      el.hidden = false;
      el.textContent = text;
      el.className = `drawer-tab-badge tone-${tone}`;
    };

    // 1. Agent & Audio badge
    const pBefore = this.personaState.before;
    const pAfter = this.personaState.after;
    const ttsLoading =
      this.ttsState.before.status === 'loading' ||
      this.ttsState.after.status === 'loading' ||
      this.stepAudioStatus.loading;
    const ttsPlaying =
      this.ttsState.before.status === 'playing' ||
      this.ttsState.after.status === 'playing' ||
      this.stepAudioStatus.playing;
    if (pBefore.status === 'running' || pAfter.status === 'running') {
      setBadge('drawer-badge-agent', 'Running', 'focus');
    } else if (ttsLoading) {
      setBadge('drawer-badge-agent', 'Generating…', 'focus');
    } else if (ttsPlaying) {
      setBadge('drawer-badge-agent', 'Audio', 'focus');
    } else if (pAfter.status === 'goal_reached') {
      setBadge('drawer-badge-agent', 'Pass', 'clean');
    } else if (pBefore.status === 'blocked') {
      setBadge('drawer-badge-agent', 'Blocked', 'critical');
    } else if (pBefore.steps.length + pAfter.steps.length > 0) {
      setBadge('drawer-badge-agent', `${pBefore.steps.length + pAfter.steps.length} steps`, 'neutral');
    } else {
      setBadge('drawer-badge-agent', null);
    }

    // 2. Rubric Scores badge
    const beforeTriage = this.triageState.before.result;
    const afterTriage = this.triageState.after.result;
    const beforeSnap = this.getSnapshot('before');
    const afterSnap = this.getSnapshot('after');
    if (this.triageState.before.loading || this.triageState.after.loading) {
      setBadge('drawer-badge-rubrics', 'Scoring', 'focus');
    } else if (afterTriage) {
      const afterChoice = afterTriage.answers.focus_escapability.choice;
      setBadge(
        'drawer-badge-rubrics',
        afterChoice === 'escapable' ? 'Escapable' : afterChoice ?? 'Scored',
        afterChoice === 'escapable' ? 'clean' : 'warn'
      );
    } else if (beforeTriage) {
      const beforeChoice = beforeTriage.answers.focus_escapability.choice;
      setBadge(
        'drawer-badge-rubrics',
        beforeChoice === 'trapped' ? 'Trapped' : 'Scored',
        beforeChoice === 'trapped' ? 'critical' : 'neutral'
      );
    } else if (beforeSnap && beforeSnap.defects.length > 0) {
      setBadge(
        'drawer-badge-rubrics',
        `${beforeSnap.defects.length} ${beforeSnap.defects.length === 1 ? 'issue' : 'issues'}`,
        'warn'
      );
    } else {
      setBadge('drawer-badge-rubrics', null);
    }

    const diagCount = this.root.querySelector<HTMLElement>('#dom-diagnostics-summary-count');
    if (diagCount) {
      const bCount = beforeSnap?.defects.length ?? 0;
      const afterWaiting = this.afterIsPlaceholder || isAwaitingRemediationSnapshot(afterSnap);
      const aLabel = afterWaiting ? 'Waiting for patch' : String(afterSnap?.defects.length ?? 0);
      diagCount.textContent = `Before: ${bCount} · After: ${aLabel}`;
    }

    // 3. Code Diff badge
    const rem = this.remediationState;
    if (
      rem.phase === 'synthesizing' ||
      rem.phase === 'mounting' ||
      rem.phase === 'verifying_triage' ||
      rem.phase === 'verifying_persona'
    ) {
      setBadge('drawer-badge-diff', 'Fixing', 'focus');
    } else if (rem.verification?.resolved) {
      setBadge('drawer-badge-diff', 'Verified', 'clean');
    } else if (rem.verification && !rem.verification.resolved) {
      setBadge('drawer-badge-diff', 'Partial', 'warn');
    } else if (rem.result?.diff_stats) {
      setBadge(
        'drawer-badge-diff',
        `+${rem.result.diff_stats.additions}/-${rem.result.diff_stats.deletions}`,
        'neutral'
      );
    } else if (rem.result) {
      setBadge('drawer-badge-diff', 'Patched', 'clean');
    } else {
      setBadge('drawer-badge-diff', null);
    }
  }

  private renderQuickDemoPanel(): void {
    this.updateTopbarCta();
    this.syncClarityPersonaPills();
    this.renderAfterPreviewCard();
    this.renderViewportThoughtPills();

    const host = this.root.querySelector<HTMLElement>('#quick-demo-slot');
    if (!host) return;

    const personaProfile = PERSONA_PROFILES[this.selectedPersona];
    host.innerHTML = renderQuickDemoPanelMarkup({
      demo: this.quickDemoState,
      activeTargetTitle: this.activeTarget.title,
      selectedPersonaLabel: `${personaProfile.name} (${personaProfile.badge})`,
      canRunDemo: this.beforeBridge.snapshot !== null && Boolean(this.activeTarget.html.trim()),
      geminiKeyConfigured: this.geminiKeyConfigured,
      globalNotice: this.globalNotice,
      hasMountedAfterPatch: this.hasMountedAfterPatch(),
      ttsStatus: {
        before: this.ttsState.before.status,
        after: this.ttsState.after.status,
      },
      statusBanner: this.statusBanner,
    });

    host.querySelector<HTMLButtonElement>('#stop-full-demo-inline-btn')?.addEventListener('click', () => {
      this.stopFullDemo();
    });

    host.querySelector<HTMLButtonElement>('#retry-demo-notice-btn')?.addEventListener('click', () => {
      this.dismissGlobalNotice();
      void this.runFullClosedLoopDemo();
    });

    host.querySelector<HTMLButtonElement>('#dismiss-resilience-btn')?.addEventListener('click', () => {
      this.dismissGlobalNotice();
    });

    host.querySelector<HTMLButtonElement>('#dismiss-banner-btn')?.addEventListener('click', () => {
      this.clearBanner();
    });

    host.querySelector<HTMLButtonElement>('#demo-jump-diff-btn')?.addEventListener('click', () => {
      this.setDrawerTab('diff', { scrollIntoView: true });
    });

    host.querySelector<HTMLButtonElement>('#demo-hear-before-btn')?.addEventListener('click', () => {
      void this.playTtsSlot('before');
    });

    host.querySelector<HTMLButtonElement>('#demo-hear-after-btn')?.addEventListener('click', () => {
      void this.playTtsSlot('after');
    });
  }

  private pushLog(
    slot: StageSlot,
    action: StudioActionLogEntry['action'],
    effect: string,
    previousNodeId: string | null,
    activeNodeId: string | null,
    modalTrapDetected: boolean,
    defectCount: number
  ): void {
    this.logSeq += 1;
    this.actionLog.unshift({
      id: `log-${this.logSeq}`,
      timestamp: nowStamp(),
      slot,
      action,
      effect,
      previous_node_id: previousNodeId,
      active_node_id: activeNodeId,
      modal_trap_detected: modalTrapDetected,
      defect_count: defectCount,
    });
    if (this.actionLog.length > 80) {
      this.actionLog.length = 80;
    }
  }

  private announce(message: string): void {
    this.statusAnnouncer.textContent = message;
  }

  private mustQuery<T extends HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`Missing required studio element: ${selector}`);
    }
    return el;
  }
}
