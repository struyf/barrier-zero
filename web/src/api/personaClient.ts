import type {
  ActionExecutionResult,
  AgentActionType,
  ApiErrorResponse,
  PersonaId,
  PersonaSessionState,
  PersonaStepRequest,
  PersonaStepResponse,
  PersonaTimelineEntry,
  ProbeActionType,
  ProbeSnapshot,
  StageSlot,
  ViewportMode,
} from '../types/contracts';

export const DEFAULT_PERSONA_MAX_STEPS = 6;

export interface PersonaProfile {
  id: PersonaId;
  name: string;
  roleTitle: string;
  badge: string;
  recommendedViewport: ViewportMode;
  recommendedViewportLabel: string;
  summary: string;
}

export const PERSONA_PROFILES: Record<PersonaId, PersonaProfile> = {
  maya: {
    id: 'maya',
    name: 'Maya',
    roleTitle: 'Screen-Reader & Keyboard Navigator',
    badge: 'Keyboard-Only · ARIA',
    recommendedViewport: 'desktop',
    recommendedViewportLabel: 'Desktop',
    summary:
      'Navigates strictly via Tab, Shift+Tab, Enter, Space, and Escape. Exposes modal traps, unlabeled icon buttons, and keyboard-unreachable controls.',
  },
  arthur: {
    id: 'arthur',
    name: 'Arthur',
    roleTitle: '200% Zoom / Low-Vision & 360dp User',
    badge: '200% Zoom · 360dp',
    recommendedViewport: 'zoom_200',
    recommendedViewportLabel: '200% Zoom',
    summary:
      'Tests compact and magnified layouts. Exposes occluded sticky bars, clipped primary actions, weak contrast ratios, and undersized <44px targets.',
  },
  amina: {
    id: 'amina',
    name: 'Amina',
    roleTitle: '+35% Localization & Plain-Language User',
    badge: '+35% i18n · Plain Copy',
    recommendedViewport: 'i18n_expand_35',
    recommendedViewportLabel: '+35% i18n',
    summary:
      'Evaluates expanded multilingual labels and everyday clarity. Exposes clipped flex buttons, visual-only switches, color-only statuses, and dense jargon.',
  },
};

export const PERSONA_ORDER: ReadonlyArray<PersonaId> = ['maya', 'arthur', 'amina'];

const DOM_ACTIONS: ReadonlySet<string> = new Set<ProbeActionType>([
  'TAB',
  'SHIFT_TAB',
  'ENTER',
  'SPACE',
  'ESCAPE',
  'CLICK_ID',
]);

export function isDomProbeAction(action: AgentActionType): action is ProbeActionType {
  return DOM_ACTIONS.has(action);
}

export function isTerminalAgentAction(action: AgentActionType): boolean {
  return action === 'GOAL_REACHED' || action === 'BLOCKED';
}

export class PersonaApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status: number, code?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'PersonaApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function createInitialPersonaSession(
  personaId: PersonaId,
  maxSteps: number = DEFAULT_PERSONA_MAX_STEPS
): PersonaSessionState {
  return {
    status: 'idle',
    persona_id: personaId,
    max_steps: maxSteps,
    current_step: 0,
    last_interaction_id: null,
    last_action_effect: null,
    total_latency_ms: 0,
    total_tokens: 0,
    cached_tokens: 0,
    final_barrier_summary: null,
    error: null,
    steps: [],
  };
}

const defaultBoundFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

export async function requestPersonaStep(
  req: PersonaStepRequest,
  fetchImpl: typeof fetch = defaultBoundFetch,
  signal?: AbortSignal
): Promise<PersonaStepResponse> {
  const resp = await fetchImpl('/api/persona/step', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(req),
    signal,
  });

  if (!resp.ok) {
    let message = `Persona step failed (HTTP ${resp.status})`;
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
      // Preserve HTTP status fallback
    }
    throw new PersonaApiError(message, resp.status, code, retryAfterSeconds);
  }

  const data = (await resp.json()) as PersonaStepResponse;
  if (!data || !data.interaction_id || !data.action) {
    throw new PersonaApiError(
      'Malformed /api/persona/step response payload',
      500,
      'invalid_response'
    );
  }

  return data;
}

export interface PersonaStepDriver {
  slot: StageSlot;
  targetTitle: string;
  userGoal: string;
  getSnapshot: () => ProbeSnapshot | null | Promise<ProbeSnapshot | null>;
  executeDomAction: (
    action: ProbeActionType,
    targetNodeId: string | null
  ) => Promise<ActionExecutionResult>;
  highlightNode?: (nodeId: string | null) => void;
  callPersonaStep?: (
    req: PersonaStepRequest,
    signal?: AbortSignal
  ) => Promise<PersonaStepResponse>;
  onStateChange?: (state: PersonaSessionState, latestEntry?: PersonaTimelineEntry) => void;
  abortSignal?: AbortSignal;
  stepDelayMs?: number;
  nowTimestamp?: () => string;
}

function defaultTimestamp(): string {
  return new Date().toTimeString().slice(0, 8);
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof DOMException && err.name === 'AbortError'
  ) || (err instanceof Error && err.name === 'AbortError');
}

/**
 * Executes a single stateful turn of the autonomous persona agent:
 * 1) Sends current ProbeSnapshot + previous_interaction_id + last_action_effect to /api/persona/step
 * 2) If Gemini returns a DOM action, executes it inside the live iframe (mutating DOM, animating
 *    focus/highlight overlays, and re-running the deterministic DOM physics probe)
 * 3) Returns the updated immutable PersonaSessionState and latest timeline entry.
 */
export async function executeSinglePersonaTurn(
  session: PersonaSessionState,
  driver: PersonaStepDriver
): Promise<{ state: PersonaSessionState; entry: PersonaTimelineEntry | null }> {
  if (driver.abortSignal?.aborted) {
    const stopped: PersonaSessionState = { ...session, status: 'stopped' };
    driver.onStateChange?.(stopped);
    return { state: stopped, entry: null };
  }

  const nextStepIndex = session.current_step + 1;
  if (nextStepIndex > session.max_steps) {
    const capped: PersonaSessionState = { ...session, status: 'max_steps' };
    driver.onStateChange?.(capped);
    return { state: capped, entry: null };
  }

  const snapshot = await driver.getSnapshot();
  if (!snapshot) {
    const failed: PersonaSessionState = {
      ...session,
      status: 'error',
      error: `Wait for the ${driver.slot} stage probe to finish before running the persona agent.`,
    };
    driver.onStateChange?.(failed);
    return { state: failed, entry: null };
  }

  const runningState: PersonaSessionState = {
    ...session,
    status: 'running',
    error: null,
  };
  driver.onStateChange?.(runningState);

  const stepCaller =
    driver.callPersonaStep ??
    ((req: PersonaStepRequest, signal?: AbortSignal) =>
      requestPersonaStep(req, defaultBoundFetch, signal));

  const prevInteractionId = runningState.last_interaction_id;

  try {
    const stepResp = await stepCaller(
      {
        persona_id: runningState.persona_id,
        target_title: driver.targetTitle,
        user_goal: driver.userGoal,
        step_index: nextStepIndex,
        max_steps: runningState.max_steps,
        previous_interaction_id: prevInteractionId,
        last_action_effect: runningState.last_action_effect,
        probe: snapshot,
      },
      driver.abortSignal
    );

    if (driver.abortSignal?.aborted) {
      const stopped: PersonaSessionState = { ...runningState, status: 'stopped' };
      driver.onStateChange?.(stopped);
      return { state: stopped, entry: null };
    }

    let domEffect: string | null = null;
    let domActionOk = false;
    let latestVisibleCopy = snapshot.visible_copy_sample;
    let previousNodeId: string | null = snapshot.active_node_id;
    let activeNodeId: string | null = snapshot.active_node_id;
    let modalTrapDetected = snapshot.modal_trap_detected;
    let defectCount = snapshot.defects.length;

    if (isDomProbeAction(stepResp.action)) {
      if (stepResp.target_node_id) {
        driver.highlightNode?.(stepResp.target_node_id);
      }
      const domResult = await driver.executeDomAction(
        stepResp.action,
        stepResp.target_node_id ?? null
      );
      domActionOk = domResult.ok;
      domEffect = domResult.effect;
      latestVisibleCopy = domResult.snapshot.visible_copy_sample;
      previousNodeId = domResult.previous_node_id;
      activeNodeId = domResult.active_node_id;
      modalTrapDetected = domResult.modal_trap_detected;
      defectCount = domResult.snapshot.defects.length;

      // Clear temporary pink inspector ping so the live blue animated focus ring stands out
      driver.highlightNode?.(
        stepResp.action === 'CLICK_ID' && !domResult.ok
          ? stepResp.target_node_id ?? null
          : null
      );
    }

    const entry: PersonaTimelineEntry = {
      step_index: nextStepIndex,
      max_steps: runningState.max_steps,
      timestamp: (driver.nowTimestamp ?? defaultTimestamp)(),
      slot: driver.slot,
      persona_id: runningState.persona_id,
      interaction_id: stepResp.interaction_id,
      previous_interaction_id: prevInteractionId,
      model: stepResp.model,
      latency_ms: stepResp.latency_ms,
      action: stepResp.action,
      target_node_id: stepResp.target_node_id ?? null,
      persona_thought: stepResp.persona_thought,
      spoken_screen_reader: stepResp.spoken_screen_reader,
      barrier_summary: stepResp.barrier_summary ?? null,
      dom_effect: domEffect,
      previous_node_id: previousNodeId,
      active_node_id: activeNodeId,
      modal_trap_detected: modalTrapDetected,
      defect_count: defectCount,
      usage: stepResp.usage ?? {
        total_tokens: 0,
        total_input_tokens: 0,
        total_cached_tokens: 0,
        total_output_tokens: 0,
        total_thought_tokens: 0,
      },
    };

    let nextStatus = runningState.status;
    if (stepResp.action === 'GOAL_REACHED') {
      nextStatus = 'goal_reached';
    } else if (stepResp.action === 'BLOCKED') {
      nextStatus = 'blocked';
    } else if (nextStepIndex >= runningState.max_steps) {
      const lowerCopy = latestVisibleCopy.toLowerCase();
      const confirmedSubmission =
        lowerCopy.includes('application submitted') ||
        lowerCopy.includes('submitted cleanly') ||
        lowerCopy.includes('queued for review') ||
        lowerCopy.includes('pass issued') ||
        lowerCopy.includes('qr ticket ready') ||
        lowerCopy.includes('swap request submitted') ||
        lowerCopy.includes('swap request queued') ||
        lowerCopy.includes('queued for shift') ||
        lowerCopy.includes('shift #sr-') ||
        lowerCopy.includes('request confirmed') ||
        lowerCopy.includes('reference #');
      if (
        driver.slot === 'after' &&
        domActionOk &&
        defectCount === 0 &&
        !modalTrapDetected &&
        confirmedSubmission
      ) {
        nextStatus = 'goal_reached';
      } else {
        nextStatus = 'max_steps';
      }
    }

    const updated: PersonaSessionState = {
      ...runningState,
      status: nextStatus,
      current_step: nextStepIndex,
      last_interaction_id: stepResp.interaction_id,
      last_action_effect: domEffect ?? runningState.last_action_effect,
      total_latency_ms: runningState.total_latency_ms + stepResp.latency_ms,
      total_tokens: runningState.total_tokens + (entry.usage.total_tokens || 0),
      cached_tokens: runningState.cached_tokens + (entry.usage.total_cached_tokens || 0),
      final_barrier_summary:
        stepResp.barrier_summary ?? runningState.final_barrier_summary,
      error: null,
      steps: [...runningState.steps, entry],
    };

    driver.onStateChange?.(updated, entry);
    return { state: updated, entry };
  } catch (err) {
    if (isAbortError(err) || driver.abortSignal?.aborted) {
      const stopped: PersonaSessionState = {
        ...runningState,
        status: 'stopped',
        error: null,
      };
      driver.onStateChange?.(stopped);
      return { state: stopped, entry: null };
    }
    const message =
      err instanceof PersonaApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : 'Unexpected error during persona step.';
    const failed: PersonaSessionState = {
      ...runningState,
      status: 'error',
      error: message,
    };
    driver.onStateChange?.(failed);
    return { state: failed, entry: null };
  }
}

/**
 * Runs the autonomous multi-turn persona loop until `GOAL_REACHED`, `BLOCKED`, `max_steps`,
 * user cancellation (`abortSignal`), or error.
 */
export async function runPersonaSessionLoop(
  initialSession: PersonaSessionState,
  driver: PersonaStepDriver
): Promise<PersonaSessionState> {
  let current: PersonaSessionState = {
    ...initialSession,
    status: 'running',
    error: null,
  };
  const delayMs = driver.stepDelayMs ?? 380;

  while (current.current_step < current.max_steps) {
    if (driver.abortSignal?.aborted) {
      current = { ...current, status: 'stopped' };
      driver.onStateChange?.(current);
      break;
    }

    const { state, entry } = await executeSinglePersonaTurn(current, driver);
    current = state;

    if (
      !entry ||
      current.status === 'goal_reached' ||
      current.status === 'blocked' ||
      current.status === 'max_steps' ||
      current.status === 'stopped' ||
      current.status === 'error'
    ) {
      break;
    }

    if (delayMs > 0) {
      try {
        await waitMs(delayMs, driver.abortSignal);
      } catch {
        current = { ...current, status: 'stopped' };
        driver.onStateChange?.(current);
        break;
      }
    }
  }

  return current;
}
