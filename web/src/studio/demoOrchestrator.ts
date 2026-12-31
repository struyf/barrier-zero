import { classifyStudioError, isAbortLikeError } from '../api/errorHandling';
import type {
  PersonaSessionState,
  ProbeSnapshot,
  QuickDemoStageId,
  QuickDemoStageState,
  QuickDemoState,
  RemediateResponse,
  StudioErrorNotice,
  TriageResponse,
  VerificationSummary,
} from '../types/contracts';

export const QUICK_DEMO_STAGE_DEFINITIONS: ReadonlyArray<{
  id: QuickDemoStageId;
  label: string;
  shortLabel: string;
  modelTag: string;
}> = [
  {
    id: 'probe',
    label: '1. DOM Physics Probe',
    shortLabel: 'Probe',
    modelTag: 'Deterministic',
  },
  {
    id: 'triage',
    label: '2. Decision-2 Triage',
    shortLabel: 'Decision-2',
    modelTag: 'gemini-decision-2',
  },
  {
    id: 'persona_before',
    label: '3. Persona Failure',
    shortLabel: 'Persona Fail',
    modelTag: 'gemini-helium',
  },
  {
    id: 'tts_before',
    label: '4. TTS Proof',
    shortLabel: 'TTS Proof',
    modelTag: 'gemini-3.8-flash-tts',
  },
  {
    id: 'patch',
    label: '5. Surgical Patch',
    shortLabel: 'Patch',
    modelTag: 'helium / 4-neon',
  },
  {
    id: 'verify',
    label: '6. Re-Verified Pass',
    shortLabel: 'Re-Verify',
    modelTag: 'Closed-Loop',
  },
];

export function createInitialQuickDemoState(): QuickDemoState {
  return {
    phase: 'idle',
    activeStageId: null,
    failedStageId: null,
    targetTitle: null,
    personaName: null,
    startedAtMs: null,
    totalElapsedMs: null,
    stages: QUICK_DEMO_STAGE_DEFINITIONS.map((def) => ({
      ...def,
      status: 'pending',
      detail: null,
      elapsedMs: null,
    })),
    errorNotice: null,
    proofHeadline: null,
    summaryMetrics: {
      beforeDefects: null,
      afterDefects: null,
      beforeFocus: null,
      afterFocus: null,
      beforePersona: null,
      afterPersona: null,
      modelUsed: null,
      escalated: false,
      ttsReady: false,
    },
  };
}

export interface QuickDemoTtsOutcome {
  ok: boolean;
  autoplayBlocked?: boolean;
  cacheStatus?: string | null;
  detail: string;
  error?: unknown;
}

export interface QuickDemoPatchOutcome {
  remediation: RemediateResponse;
  afterSnapshot: ProbeSnapshot;
}

export interface QuickDemoVerifyOutcome {
  afterTriage: TriageResponse | null;
  afterPersona: PersonaSessionState;
  verification: VerificationSummary;
}

export interface QuickDemoDriver {
  targetTitle: string;
  personaName: string;
  signal: AbortSignal;
  nowMs?: () => number;
  onStateChange: (state: QuickDemoState) => void;
  runProbeBefore: () => Promise<ProbeSnapshot>;
  runTriageBefore: (signal: AbortSignal) => Promise<TriageResponse>;
  runPersonaBefore: (signal: AbortSignal) => Promise<PersonaSessionState>;
  runTtsProofBefore: (signal: AbortSignal) => Promise<QuickDemoTtsOutcome>;
  runPatchAndMount: (signal: AbortSignal) => Promise<QuickDemoPatchOutcome>;
  runVerifyAfter: (signal: AbortSignal) => Promise<QuickDemoVerifyOutcome>;
}

function updateStage(
  stages: QuickDemoStageState[],
  id: QuickDemoStageId,
  patch: Partial<QuickDemoStageState>
): QuickDemoStageState[] {
  return stages.map((stage) => (stage.id === id ? { ...stage, ...patch } : stage));
}

function defaultNowMs(): number {
  return typeof performance !== 'undefined' ? Math.round(performance.now()) : Date.now();
}

/**
 * Orchestrates the 1-click Judge Quick-Demo closed-loop sequence:
 * Probe -> Decision-2 Triage -> Persona Failure -> TTS Proof -> Surgical Patch -> Re-Verified Pass.
 * Guarded by `AbortSignal` so switching targets or stopping mid-run cleanly halts without races.
 */
export async function runClosedLoopDemoSequence(
  driver: QuickDemoDriver
): Promise<QuickDemoState> {
  const now = driver.nowMs ?? defaultNowMs;
  const startedAtMs = now();

  let state: QuickDemoState = {
    ...createInitialQuickDemoState(),
    phase: 'running',
    targetTitle: driver.targetTitle,
    personaName: driver.personaName,
    startedAtMs,
  };

  const emit = (next: QuickDemoState): QuickDemoState => {
    state = next;
    driver.onStateChange(state);
    return state;
  };

  const abortIfCancelled = (): boolean => {
    if (!driver.signal.aborted) return false;
    emit({
      ...state,
      phase: 'cancelled',
      activeStageId: null,
      totalElapsedMs: Math.max(0, now() - startedAtMs),
      stages: state.stages.map((s) =>
        s.status === 'active' ? { ...s, status: 'skipped', detail: 'Cancelled' } : s
      ),
    });
    return true;
  };

  const failStage = (stageId: QuickDemoStageId, stageLabel: string, err: unknown): QuickDemoState => {
    if (isAbortLikeError(err) || driver.signal.aborted) {
      abortIfCancelled();
      return state;
    }
    const notice: StudioErrorNotice = classifyStudioError(err, { sourceStage: stageLabel });
    return emit({
      ...state,
      phase: 'error',
      activeStageId: null,
      failedStageId: stageId,
      totalElapsedMs: Math.max(0, now() - startedAtMs),
      errorNotice: notice,
      stages: updateStage(state.stages, stageId, {
        status: 'error',
        detail: notice.title,
      }),
    });
  };

  emit(state);

  // Stage 1: Deterministic DOM Physics Probe (Before)
  if (abortIfCancelled()) return state;
  const probeStart = now();
  emit({
    ...state,
    activeStageId: 'probe',
    stages: updateStage(state.stages, 'probe', {
      status: 'active',
      detail: 'Scanning DOM physics & A11y tree…',
    }),
  });

  let beforeSnap: ProbeSnapshot;
  try {
    beforeSnap = await driver.runProbeBefore();
    if (abortIfCancelled()) return state;
    const probeMs = Math.max(0, now() - probeStart);
    emit({
      ...state,
      stages: updateStage(state.stages, 'probe', {
        status: 'done',
        detail: `${beforeSnap.defects.length} defects · ${beforeSnap.nodes.length} nodes`,
        elapsedMs: probeMs,
      }),
      summaryMetrics: {
        ...state.summaryMetrics,
        beforeDefects: beforeSnap.defects.length,
      },
    });
  } catch (err) {
    return failStage('probe', 'DOM Physics Probe', err);
  }

  // Stage 2: Parallel Calibrated Rubric Triage (gemini-decision-2)
  if (abortIfCancelled()) return state;
  const triageStart = now();
  emit({
    ...state,
    activeStageId: 'triage',
    stages: updateStage(state.stages, 'triage', {
      status: 'active',
      detail: 'Scoring 4 rubrics (0 output tok)…',
    }),
  });

  let beforeTriage: TriageResponse;
  try {
    beforeTriage = await driver.runTriageBefore(driver.signal);
    if (abortIfCancelled()) return state;
    const triageMs = Math.max(0, now() - triageStart);
    const focusChoice = beforeTriage.answers.focus_escapability.choice ?? 'scored';
    emit({
      ...state,
      stages: updateStage(state.stages, 'triage', {
        status: 'done',
        detail: `focus=${focusChoice} (${beforeTriage.latency_ms}ms)`,
        elapsedMs: triageMs,
      }),
      summaryMetrics: {
        ...state.summaryMetrics,
        beforeFocus: focusChoice,
      },
    });
  } catch (err) {
    return failStage('triage', 'Decision-2 Triage', err);
  }

  // Stage 3: Autonomous Persona Failure Loop (gemini-helium)
  if (abortIfCancelled()) return state;
  const personaStart = now();
  emit({
    ...state,
    activeStageId: 'persona_before',
    stages: updateStage(state.stages, 'persona_before', {
      status: 'active',
      detail: `${driver.personaName} navigating live DOM…`,
    }),
  });

  let beforePersona: PersonaSessionState;
  try {
    beforePersona = await driver.runPersonaBefore(driver.signal);
    if (abortIfCancelled()) return state;
    if (beforePersona.status === 'error') {
      throw new Error(beforePersona.error ?? 'Persona agent encountered an API error.');
    }
    if (beforePersona.status === 'stopped') {
      abortIfCancelled();
      return state;
    }
    const personaMs = Math.max(0, now() - personaStart);
    const detail =
      beforePersona.status === 'blocked'
        ? `Blocked @ step ${beforePersona.current_step}/${beforePersona.max_steps}`
        : beforePersona.status === 'goal_reached'
          ? `Goal reached (${beforePersona.current_step} turns)`
          : `${beforePersona.current_step} turns (${beforePersona.status})`;
    emit({
      ...state,
      stages: updateStage(state.stages, 'persona_before', {
        status: 'done',
        detail,
        elapsedMs: personaMs,
      }),
      summaryMetrics: {
        ...state.summaryMetrics,
        beforePersona: beforePersona.status,
      },
    });
  } catch (err) {
    return failStage('persona_before', 'Persona Failure Loop', err);
  }

  // Stage 4: Audible Screen-Reader Proof (gemini-3.8-flash-tts)
  if (abortIfCancelled()) return state;
  const ttsStart = now();
  emit({
    ...state,
    activeStageId: 'tts_before',
    stages: updateStage(state.stages, 'tts_before', {
      status: 'active',
      detail: 'Synthesizing broken screen-reader WAV…',
    }),
  });

  try {
    const ttsRes = await driver.runTtsProofBefore(driver.signal);
    if (abortIfCancelled()) return state;
    const ttsMs = Math.max(0, now() - ttsStart);
    if (!ttsRes.ok) {
      const notice = classifyStudioError(ttsRes.error ?? new Error(ttsRes.detail), {
        sourceStage: 'TTS Proof',
      });
      // Halt on hard quota/config failures so we don't cascade 429s/503s; otherwise warn & continue to Patch.
      if (notice.kind === 'quota' || notice.kind === 'config') {
        return failStage('tts_before', 'TTS Proof', ttsRes.error ?? new Error(ttsRes.detail));
      }
      emit({
        ...state,
        stages: updateStage(state.stages, 'tts_before', {
          status: 'warning',
          detail: ttsRes.detail,
          elapsedMs: ttsMs,
        }),
      });
    } else {
      emit({
        ...state,
        stages: updateStage(state.stages, 'tts_before', {
          status: ttsRes.autoplayBlocked ? 'warning' : 'done',
          detail: ttsRes.detail,
          elapsedMs: ttsMs,
        }),
        summaryMetrics: {
          ...state.summaryMetrics,
          ttsReady: true,
        },
      });
    }
  } catch (err) {
    return failStage('tts_before', 'TTS Proof', err);
  }

  // Stage 5: Surgical Code Remediation & Hot-Mount (gemini-helium / gemini-4-neon)
  if (abortIfCancelled()) return state;
  const patchStart = now();
  emit({
    ...state,
    activeStageId: 'patch',
    stages: updateStage(state.stages, 'patch', {
      status: 'active',
      detail: 'Synthesizing surgical HTML/ARIA patch…',
    }),
  });

  let patchOut: QuickDemoPatchOutcome;
  try {
    patchOut = await driver.runPatchAndMount(driver.signal);
    if (abortIfCancelled()) return state;
    const patchMs = Math.max(0, now() - patchStart);
    const diffSummary = patchOut.remediation.diff_stats
      ? `+${patchOut.remediation.diff_stats.additions}/-${patchOut.remediation.diff_stats.deletions}`
      : 'diff ready';
    emit({
      ...state,
      stages: updateStage(state.stages, 'patch', {
        status: 'done',
        detail: `${patchOut.remediation.model_used} · ${diffSummary}`,
        elapsedMs: patchMs,
      }),
      summaryMetrics: {
        ...state.summaryMetrics,
        afterDefects: patchOut.afterSnapshot.defects.length,
        modelUsed: patchOut.remediation.model_used,
        escalated: patchOut.remediation.escalated,
      },
    });
  } catch (err) {
    return failStage('patch', 'Surgical Remediation', err);
  }

  // Stage 6: Closed-Loop Re-Verification (After Triage + After Persona)
  if (abortIfCancelled()) return state;
  const verifyStart = now();
  emit({
    ...state,
    activeStageId: 'verify',
    stages: updateStage(state.stages, 'verify', {
      status: 'active',
      detail: 'Re-scoring rubrics & re-running persona…',
    }),
  });

  try {
    const verifyOut = await driver.runVerifyAfter(driver.signal);
    if (abortIfCancelled()) return state;
    const verifyMs = Math.max(0, now() - verifyStart);
    const v = verifyOut.verification;
    return emit({
      ...state,
      phase: 'completed',
      activeStageId: null,
      failedStageId: null,
      totalElapsedMs: Math.max(0, now() - startedAtMs),
      proofHeadline: v.headline,
      stages: updateStage(state.stages, 'verify', {
        status: v.resolved ? 'done' : 'warning',
        detail: `${v.beforeDefects}→${v.afterDefects} defects · ${verifyOut.afterPersona.status.replace('_', ' ')}`,
        elapsedMs: verifyMs,
      }),
      summaryMetrics: {
        ...state.summaryMetrics,
        beforeDefects: v.beforeDefects,
        afterDefects: v.afterDefects,
        beforeFocus: v.beforeFocusChoice ?? state.summaryMetrics.beforeFocus,
        afterFocus: v.afterFocusChoice ?? (v.afterTrap ? 'trapped' : 'escapable'),
        beforePersona: v.beforePersonaStatus,
        afterPersona: v.afterPersonaStatus,
      },
    });
  } catch (err) {
    return failStage('verify', 'Closed-Loop Verification', err);
  }
}
