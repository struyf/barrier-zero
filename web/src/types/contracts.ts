export type ViewportMode =
  | 'desktop'
  | 'mobile_360'
  | 'zoom_200'
  | 'i18n_expand_35';

export type StageSlot = 'before' | 'after';

export type PersonaId = 'maya' | 'arthur' | 'amina';

export type EmpathyLensMode =
  | 'off'
  | 'blind_curtain'
  | 'low_vision'
  | 'cognitive_friction';

export type DefectSeverity = 'critical' | 'high' | 'medium' | 'low';

export type DefectKind =
  | 'focus_trap'
  | 'unlabeled_control'
  | 'keyboard_unreachable'
  | 'occluded_control'
  | 'clipped_content'
  | 'low_contrast'
  | 'small_touch_target'
  | 'missing_aria_state';

export interface ProbeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProbeNode {
  node_id: string;
  tag: string;
  role: string;
  accessible_name: string;
  visible_text: string;
  tab_index: number;
  focusable: boolean;
  disabled: boolean;
  rect: ProbeRect;
  clipped_x: boolean;
  clipped_y: boolean;
  occluded: boolean;
  contrast_ratio: number | null;
  small_touch_target: boolean;
}

export interface ProbeDefect {
  kind: DefectKind;
  severity: DefectSeverity;
  node_id: string | null;
  detail: string;
}

export interface ProbeSnapshot {
  viewport_mode: ViewportMode;
  viewport_width: number;
  viewport_height: number;
  active_node_id: string | null;
  modal_trap_detected: boolean;
  nodes: ProbeNode[];
  defects: ProbeDefect[];
  visible_copy_sample: string;
}

export type ProbeActionType =
  | 'TAB'
  | 'SHIFT_TAB'
  | 'ENTER'
  | 'SPACE'
  | 'ESCAPE'
  | 'CLICK_ID';

export type AgentActionType = ProbeActionType | 'GOAL_REACHED' | 'BLOCKED';

export interface ActionRequest {
  action: ProbeActionType;
  target_node_id?: string | null;
}

export interface ActionExecutionResult {
  ok: boolean;
  action: ProbeActionType;
  effect: string;
  previous_node_id: string | null;
  active_node_id: string | null;
  modal_trap_detected: boolean;
  snapshot: ProbeSnapshot;
}

export interface HealthModels {
  reasoning: string;
  escalation: string;
  decision: string;
  tts: string;
}

export interface HealthResponse {
  status: string;
  service: string;
  version: string;
  gemini_key_configured: boolean;
  rate_limit_per_min?: number;
  active_rate_limit_buckets?: number;
  models: HealthModels;
}

export interface TargetAppSummary {
  id: string;
  title: string;
  category: string;
  default_persona: 'maya' | 'arthur' | 'amina';
  user_goal: string;
  naive_linter_score: number;
  html: string;
}

export interface TargetsResponse {
  targets: TargetAppSummary[];
}

export interface FetchTargetRequest {
  url: string;
}

export interface FetchTargetResponse {
  url: string;
  title: string;
  sanitized_html: string;
  byte_len: number;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
  retry_after_seconds?: number;
}

export type StudioErrorKind =
  | 'quota'
  | 'config'
  | 'unavailable'
  | 'network'
  | 'validation'
  | 'upstream';

export interface StudioErrorNotice {
  kind: StudioErrorKind;
  title: string;
  message: string;
  suggestion: string;
  code?: string;
  status?: number;
  retryable: boolean;
  retryAfterSeconds?: number;
  sourceStage?: string;
}

export type QuickDemoStageId =
  | 'probe'
  | 'triage'
  | 'persona_before'
  | 'patch'
  | 'verify';

export type QuickDemoStageStatus =
  | 'pending'
  | 'active'
  | 'done'
  | 'warning'
  | 'error'
  | 'skipped';

export interface QuickDemoStageState {
  id: QuickDemoStageId;
  label: string;
  shortLabel: string;
  modelTag: string;
  status: QuickDemoStageStatus;
  detail: string | null;
  elapsedMs: number | null;
}

export type QuickDemoPhase =
  | 'idle'
  | 'running'
  | 'completed'
  | 'error'
  | 'cancelled';

export interface QuickDemoState {
  phase: QuickDemoPhase;
  activeStageId: QuickDemoStageId | null;
  failedStageId: QuickDemoStageId | null;
  targetTitle: string | null;
  personaName: string | null;
  startedAtMs: number | null;
  totalElapsedMs: number | null;
  stages: QuickDemoStageState[];
  errorNotice: StudioErrorNotice | null;
  proofHeadline: string | null;
  summaryMetrics: {
    beforeDefects: number | null;
    afterDefects: number | null;
    beforeFocus: string | null;
    afterFocus: string | null;
    beforePersona: PersonaRunStatus | null;
    afterPersona: PersonaRunStatus | null;
    modelUsed: string | null;
    escalated: boolean;
    ttsReady: boolean;
    resolved: boolean | null;
  };
}

export type TargetSourceKind = 'showcase' | 'custom' | 'url';

export interface ActiveTargetContext {
  id: string;
  source: TargetSourceKind;
  title: string;
  category: string;
  default_persona: 'maya' | 'arthur' | 'amina';
  user_goal: string;
  naive_linter_score: number | null;
  source_url?: string;
  byte_len: number;
  html: string;
}

export interface StudioActionLogEntry {
  id: string;
  timestamp: string;
  slot: StageSlot;
  action:
    | ProbeActionType
    | 'PROBE'
    | 'VIEWPORT'
    | 'TRIAGE'
    | 'PERSONA'
    | 'TTS'
    | 'REMEDIATE'
    | 'VERIFY'
    | 'DEMO';
  effect: string;
  previous_node_id: string | null;
  active_node_id: string | null;
  modal_trap_detected: boolean;
  defect_count: number;
}

export interface PersonaTokenUsage {
  total_tokens: number;
  total_input_tokens: number;
  total_cached_tokens: number;
  total_output_tokens: number;
  total_thought_tokens: number;
}

export interface PersonaStepRequest {
  persona_id: PersonaId;
  target_title?: string;
  user_goal: string;
  step_index: number;
  max_steps: number;
  previous_interaction_id: string | null;
  last_action_effect: string | null;
  probe: ProbeSnapshot;
}

export interface PersonaStepResponse {
  interaction_id: string;
  model: string;
  latency_ms: number;
  action: AgentActionType;
  target_node_id: string | null;
  persona_thought: string;
  spoken_screen_reader: string;
  barrier_summary: string | null;
  usage: PersonaTokenUsage;
}

export interface PersonaTimelineEntry {
  step_index: number;
  max_steps: number;
  timestamp: string;
  slot: StageSlot;
  persona_id: PersonaId;
  interaction_id: string;
  previous_interaction_id: string | null;
  model: string;
  latency_ms: number;
  action: AgentActionType;
  target_node_id: string | null;
  persona_thought: string;
  spoken_screen_reader: string;
  barrier_summary: string | null;
  dom_effect: string | null;
  previous_node_id: string | null;
  active_node_id: string | null;
  modal_trap_detected: boolean;
  defect_count: number;
  usage: PersonaTokenUsage;
}

export type PersonaRunStatus =
  | 'idle'
  | 'running'
  | 'goal_reached'
  | 'blocked'
  | 'max_steps'
  | 'stopped'
  | 'error';

export interface PersonaSessionState {
  status: PersonaRunStatus;
  persona_id: PersonaId;
  max_steps: number;
  current_step: number;
  last_interaction_id: string | null;
  last_action_effect: string | null;
  total_latency_ms: number;
  total_tokens: number;
  cached_tokens: number;
  final_barrier_summary: string | null;
  error: string | null;
  steps: PersonaTimelineEntry[];
}

export interface DecisionAnswer {
  type: 'choice' | 'score' | 'noul' | string;
  confidence: number;
  noul?: number | null;
  choice?: string | null;
  score?: number | null;
  probabilities: Record<string, number>;
  legend?: Record<string, string>;
}

export interface TriageAnswers {
  focus_escapability: DecisionAnswer;
  visual_clipping: DecisionAnswer;
  screen_reader_clarity: DecisionAnswer;
  plain_language_clarity: DecisionAnswer;
}

export interface TriageRequest {
  target_title: string;
  user_goal: string;
  probe: ProbeSnapshot;
}

export interface TriageResponse {
  model: string;
  latency_ms: number;
  input_tokens: number;
  output_tokens: number;
  answers: TriageAnswers;
}

export interface TriageSlotState {
  loading: boolean;
  stale: boolean;
  error: string | null;
  result: TriageResponse | null;
  evaluated_at: string | null;
}

export type TtsCacheStatus = 'HIT' | 'MISS' | 'UNKNOWN';

export type TtsTranscriptSource =
  | 'persona_timeline'
  | 'dom_probe'
  | 'remediation_preview';

export interface TtsRequest {
  transcript: string;
  voice?: string;
}

export interface TtsSynthesisResult {
  blob: Blob;
  objectUrl: string | null;
  cacheStatus: TtsCacheStatus;
  voice: string;
  chars: number;
  latencyMs: number;
  byteLength: number;
  durationSec?: number | null;
  cacheKeyPrefix: string | null;
  transcript: string;
}

export interface TtsBuiltTranscript {
  transcript: string;
  source: TtsTranscriptSource;
  sourceLabel: string;
  defectCount: number;
}

export type TtsPlaybackStatus =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'ready'
  | 'error';

export interface TtsSlotState {
  status: TtsPlaybackStatus;
  transcript: string;
  source: TtsTranscriptSource;
  sourceLabel: string;
  voice: string;
  audioUrl: string | null;
  audioTranscript: string | null;
  audioVoice: string | null;
  cacheStatus: TtsCacheStatus | null;
  latencyMs: number | null;
  byteLength: number | null;
  durationSec?: number | null;
  chars: number;
  cacheKeyPrefix: string | null;
  error: string | null;
}

export interface DiffStats {
  additions: number;
  deletions: number;
  hunks: number;
}

export interface RemediateRequest {
  original_html: string;
  target_title?: string;
  user_goal: string;
  persona_id: PersonaId;
  deep_repair: boolean;
  probe: ProbeSnapshot;
  triage_summary: TriageResponse | TriageAnswers | null;
  failed_trace: Array<Record<string, unknown>>;
  screenshot_base64?: string | null;
  screenshot_mime_type?: string | null;
}

export interface RemediateResponse {
  model_used: string;
  escalated: boolean;
  escalation_reason?: string | null;
  latency_ms: number;
  patched_html: string;
  change_summary: string;
  fixes_applied: string[];
  unified_diff: string;
  diff_stats?: DiffStats;
  patch_strategy?: string | null;
  edits_applied?: number | null;
  vision_used?: boolean | null;
  usage: PersonaTokenUsage;
}

export type RemediationPhase =
  | 'idle'
  | 'synthesizing'
  | 'mounting'
  | 'verifying_triage'
  | 'verifying_persona'
  | 'verified'
  | 'error'
  | 'cancelled';

export interface VerificationSummary {
  beforeDefects: number;
  afterDefects: number;
  beforeTrap: boolean;
  afterTrap: boolean;
  beforeFocusChoice: string | null;
  afterFocusChoice: string | null;
  beforeAvgRubric: number | null;
  afterAvgRubric: number | null;
  beforePersonaStatus: PersonaRunStatus;
  afterPersonaStatus: PersonaRunStatus;
  resolved: boolean;
  headline: string;
}

export interface RemediationState {
  phase: RemediationPhase;
  deepRepair: boolean;
  autoVerify: boolean;
  result: RemediateResponse | null;
  error: string | null;
  completedAt: string | null;
  verification: VerificationSummary | null;
}

export type DiffLineKind = 'file-header' | 'hunk' | 'add' | 'del' | 'context';

export interface ParsedDiffLine {
  kind: DiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  prefix: string;
  content: string;
}

export type HostToIframeMessage =
  | {
      type: 'BZ_RUN_PROBE';
      channel_id: string;
      request_id: string;
      show_overlays: boolean;
    }
  | {
      type: 'BZ_EXEC_ACTION';
      channel_id: string;
      request_id: string;
      action: ProbeActionType;
      target_node_id?: string | null;
      show_overlays: boolean;
    }
  | {
      type: 'BZ_SET_VIEWPORT_MODE';
      channel_id: string;
      request_id: string;
      viewport_mode: ViewportMode;
      show_overlays: boolean;
    }
  | {
      type: 'BZ_SET_OVERLAYS';
      channel_id: string;
      show_overlays: boolean;
    }
  | {
      type: 'BZ_HIGHLIGHT_NODE';
      channel_id: string;
      node_id: string | null;
    }
  | {
      type: 'BZ_SET_EMPATHY_LENS';
      channel_id: string;
      lens_mode: EmpathyLensMode;
      request_id?: string;
    };

export type IframeToHostMessage =
  | {
      type: 'BZ_PROBE_READY';
      channel_id: string;
      snapshot: ProbeSnapshot;
    }
  | {
      type: 'BZ_PROBE_RESULT';
      channel_id: string;
      request_id: string;
      snapshot: ProbeSnapshot;
    }
  | {
      type: 'BZ_ACTION_RESULT';
      channel_id: string;
      request_id: string;
      result: ActionExecutionResult;
    }
  | {
      type: 'BZ_PROBE_ERROR';
      channel_id: string;
      request_id?: string;
      error: string;
    };
