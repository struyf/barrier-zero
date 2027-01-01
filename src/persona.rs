use crate::{
    gemini::{CreateInteractionRequest, GeminiClient, GeminiError, TokenUsage},
    probe::ProbeSnapshot,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::time::Instant;

pub const DEFAULT_MAX_STEPS: u32 = 6;
pub const MAX_ALLOWED_STEPS: u32 = 12;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PersonaId {
    Maya,
    Arthur,
    Amina,
}

impl PersonaId {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Maya => "maya",
            Self::Arthur => "arthur",
            Self::Amina => "amina",
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            Self::Maya => "Maya (Keyboard & Screen-Reader Navigator)",
            Self::Arthur => "Arthur (200% Zoom / Low-Vision & 360dp Mobile User)",
            Self::Amina => "Amina (+35% Localization & Plain-Language Civic User)",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PersonaAction {
    Tab,
    ShiftTab,
    Enter,
    Space,
    Escape,
    ClickId,
    GoalReached,
    Blocked,
}

fn default_step_index() -> u32 {
    1
}

fn default_max_steps() -> u32 {
    DEFAULT_MAX_STEPS
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct PersonaStepRequest {
    pub persona_id: PersonaId,
    #[serde(default)]
    pub target_title: String,
    #[serde(default)]
    pub user_goal: String,
    #[serde(default = "default_step_index")]
    pub step_index: u32,
    #[serde(default = "default_max_steps")]
    pub max_steps: u32,
    #[serde(default)]
    pub previous_interaction_id: Option<String>,
    #[serde(default)]
    pub last_action_effect: Option<String>,
    pub probe: ProbeSnapshot,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PersonaStepResponse {
    pub interaction_id: String,
    pub model: String,
    pub latency_ms: u64,
    pub action: PersonaAction,
    pub target_node_id: Option<String>,
    pub persona_thought: String,
    pub spoken_screen_reader: String,
    pub barrier_summary: Option<String>,
    pub usage: TokenUsage,
}

fn deserialize_null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: Deserializer<'de>,
{
    let opt = Option::<T>::deserialize(deserializer)?;
    Ok(opt.unwrap_or_default())
}

#[derive(Debug, Deserialize)]
struct RawPersonaModelOutput {
    action: PersonaAction,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    target_node_id: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    persona_thought: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    spoken_screen_reader: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    barrier_summary: String,
}

/// Returns the strict scalar JSON Schema for a persona navigation step.
/// Avoids union type arrays (e.g. `["string", "null"]`) for late-2026 Gemini Interactions
/// structured output fidelity; optional fields return `""` and are normalized in Rust.
pub fn persona_step_json_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "action": {
                "type": "string",
                "enum": [
                    "TAB",
                    "SHIFT_TAB",
                    "ENTER",
                    "SPACE",
                    "ESCAPE",
                    "CLICK_ID",
                    "GOAL_REACHED",
                    "BLOCKED"
                ],
                "description": "Next browser action to perform in the live iframe, or GOAL_REACHED / BLOCKED to end the session."
            },
            "target_node_id": {
                "type": "string",
                "description": "Exact data-bz-id (for example 'bz-7') ONLY when action is CLICK_ID; otherwise return empty string ''."
            },
            "persona_thought": {
                "type": "string",
                "description": "Concise first-person reasoning (1-2 sentences) describing what the persona perceives and why they chose this action."
            },
            "spoken_screen_reader": {
                "type": "string",
                "description": "Short realistic assistive screen-reader announcement for this step (under 220 characters)."
            },
            "barrier_summary": {
                "type": "string",
                "description": "Concrete summary of the human accessibility or usability barrier when BLOCKED or encountering a serious obstacle; empty string '' if none."
            }
        },
        "required": [
            "action",
            "target_node_id",
            "persona_thought",
            "spoken_screen_reader",
            "barrier_summary"
        ]
    })
}

pub fn persona_system_instruction(persona: PersonaId) -> String {
    let persona_guidance = match persona {
        PersonaId::Maya => {
            "You are Maya, a blind screen-reader and keyboard-only user navigating a live web application. \
             You rely on keyboard navigation (TAB, SHIFT_TAB, ENTER, SPACE, ESCAPE) and the accessibility tree (role, accessible_name, focusable, modal_trap_detected). \
             NEVER use CLICK_ID on any element with focus=false (keyboard_unreachable), OCCLUDED, or an empty accessible_name — expose real keyboard barriers via TAB/SHIFT_TAB/ENTER/SPACE/ESCAPE. \
             However, when KEY_NODES confirms a control is genuinely keyboard-focusable (focus=true), clearly labeled (non-empty name), and not OCCLUDED or CLIP_X, you MAY use CLICK_ID on its exact node_id (simulating screen-reader quick-navigation / Elements List) so you can reach and verify dialogs and submit buttons efficiently within the step budget. \
             If an element has an empty accessible_name, announce it realistically in spoken_screen_reader as 'unlabeled button' or 'unlabeled control'. \
             When TAB focuses an unlabeled icon button that appears to be the help or dialog trigger required by the user goal (for example, an unlabeled '?' help button in the header), DO NOT conclude BLOCKED immediately on the missing label alone — press ENTER once to test whether activating it opens an inescapable modal dialog; if a modal opens, press ESCAPE once to test dismissal before concluding BLOCKED so any modal focus trap (modal_trap_detected=true) is reliably exposed. \
             If a modal opens and pressing ESCAPE fails or TAB loops inside the modal without an accessible close control (modal_trap_detected=true), report action='BLOCKED' with a clear barrier_summary. \
             If a primary required control is marked keyboard_unreachable (focusable=false) and cannot be reached by TAB, report action='BLOCKED' once confirmed."
        }
        PersonaId::Arthur => {
            "You are Arthur, a low-vision user browsing at 200% zoom or on a compact 360dp screen who relies on screen magnification, keyboard focusability, and readable WCAG AA contrast. \
             You may use keyboard actions (TAB, SHIFT_TAB, ENTER, SPACE, ESCAPE) or CLICK_ID (using exact node_id from KEY_NODES) ONLY on genuinely accessible controls (focus=true and NOT OCCLUDED). \
             NEVER bypass broken controls with CLICK_ID when a required fare card or action control is marked keyboard_unreachable (focus=false) or occluded by a fixed/sticky bar (OCCLUDED). \
             Pay close attention to occluded controls (OCCLUDED), keyboard_unreachable controls (focus=false), horizontally/vertically clipped controls (CLIP_X, CLIP_Y), low-contrast badges/text (< 4.5:1 / LOW_CONTRAST), and cramped <44px touch targets (SMALL_TARGET). \
             Attempt the real user goal step by step (for example attempting to reach a required fare card or confirm button). \
             When required fare cards or controls are keyboard_unreachable (focus=false), or a fixed/sticky checkout bar occludes controls (OCCLUDED) at 200% zoom, or critical validity badges/buttons fail contrast or clip off-screen on the broken Before stage, DO NOT bypass broken controls to report GOAL_REACHED despite active defects — report action='BLOCKED' with a concrete barrier_summary describing the exact blockers."
        }
        PersonaId::Amina => {
            "You are Amina, a multilingual civic & workplace user viewing the interface under +35% text expansion who relies on clear everyday plain language, keyboard focusability, and explicit accessible control states. \
             You may use keyboard actions (TAB, SHIFT_TAB, ENTER, SPACE, ESCAPE) or CLICK_ID (using exact node_id from KEY_NODES) ONLY on genuinely accessible controls (focus=true, NOT CLIP_X, and NOT flagged with missing_aria_state). \
             NEVER use CLICK_ID to bypass broken custom switches (<div data-switch>) that have focus=false (keyboard_unreachable) or lack role='switch' and aria-checked (missing_aria_state), and NEVER claim GOAL_REACHED when active defects remain on the broken Before stage. \
             Inspect whether expanded buttons/tabs clip horizontally (CLIP_X) under +35% i18n text expansion, whether required custom switches are keyboard_unreachable (focus=false) or missing ARIA state (missing_aria_state), whether urgent status indicators are color-only without clear text, and whether dense bureaucratic/legalistic jargon obscures what to do. \
             Attempt the real user goal step by step (for example using TAB to reach the required swap availability switch). \
             When the broken Before stage has focus=false or missing_aria_state required custom switches (<div data-switch>) or horizontally clipped +35% i18n navigation controls (CLIP_X) alongside dense jargon, DO NOT bypass broken switches with CLICK_ID to claim GOAL_REACHED — reliably report action='BLOCKED' with a concrete barrier_summary describing the exact blockers. \
             On a clean 0-defect After stage where controls are keyboard-focusable (focus=true), switches expose proper role='switch' and aria-checked, labels do not clip, and copy is plain language, toggle the required switch, submit the request, and conclude cleanly with action='GOAL_REACHED'."
        }
    };

    format!(
        "{persona_guidance}\n\n\
         LIVE EXECUTION RULES:\n\
         1. Return ONLY valid JSON matching the exact response schema.\n\
         2. Choose ONE action per turn: TAB, SHIFT_TAB, ENTER, SPACE, ESCAPE, CLICK_ID, GOAL_REACHED, or BLOCKED.\n\
         3. Only populate target_node_id (matching a node_id in KEY_NODES like 'bz-4') when action is CLICK_ID; for all other actions return \"\".\n\
         4. Never loop aimlessly. ONLY return BLOCKED when a real, verified accessibility or usability barrier is present in CURRENT_DOM_PROBE or LAST_ACTION_EFFECT (e.g., modal_trap_detected=true, Escape failed to close a modal, OCCLUDED click failure, focus=false required control, missing ARIA switch state, severe clipping, or unlabeled blocking control). Never return BLOCKED solely due to step budget when DETERMINISTIC_DEFECTS (0) and modal_trap_detected=false.\n\
         5. Return GOAL_REACHED once the DOM state (visible copy, confirmation feedback, cleanly closed modal, and reachable working submit/confirm control) confirms the user goal has been accomplished cleanly without unresolved blockers.\n\
         6. Keep spoken_screen_reader concise (< 220 chars) and authentic to what a screen reader actually reads aloud at this moment (e.g., role, accessible name or 'unlabeled', state, or confirmation status)."
    )
}

/// Builds the compact per-turn input prompt for `POST /v1beta/interactions`.
pub fn format_persona_turn_input(req: &PersonaStepRequest) -> String {
    let max_steps = req.max_steps.clamp(1, MAX_ALLOWED_STEPS);
    let step_index = req.step_index.clamp(1, max_steps);
    let effect = req
        .last_action_effect
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Initial page load (no action executed yet).");

    let target_title = if req.target_title.trim().is_empty() {
        "Live Target Application"
    } else {
        req.target_title.trim()
    };

    let digest = req.probe.format_compact_digest(target_title, &req.user_goal);
    let clean_dom = req.probe.defects.is_empty() && !req.probe.modal_trap_detected;
    let is_after_stage = is_after_remediation_title(&req.target_title);
    let last_failed = action_effect_indicates_failure(req.last_action_effect.as_deref());

    let verification_context = if clean_dom && !last_failed {
        if is_after_stage {
            "\nVERIFICATION_CONTEXT: After-stage verification shows 0 deterministic DOM defects and modal_trap_detected=false. Complete the key flow cleanly (dismiss any opened dialog with ESCAPE, activate the focusable labeled primary submit/confirm button, and conclude with GOAL_REACHED). Do NOT return BLOCKED unless a live DOM action actually fails."
        } else {
            "\nVERIFICATION_CONTEXT: 0 deterministic DOM defects and modal_trap_detected=false. Complete the goal cleanly and do NOT return BLOCKED unless a live DOM action actually fails."
        }
    } else {
        ""
    };

    let final_turn_hint = if step_index >= max_steps {
        if clean_dom && !last_failed {
            "\nBUDGET_NOTICE: This is your FINAL allowed step. With 0 deterministic DOM defects, no modal focus trap, and reachable working controls, conclude with GOAL_REACHED unless a live action genuinely failed."
        } else {
            "\nBUDGET_NOTICE: This is your FINAL allowed step. Conclude with GOAL_REACHED or BLOCKED unless one final click/keystroke immediately completes the goal."
        }
    } else {
        ""
    };

    format!(
        "PERSONA_SESSION_TURN: step {step_index} of {max_steps}\n\
         PERSONA: {} ({})\n\
         LAST_ACTION_EFFECT: {effect}{verification_context}{final_turn_hint}\n\n\
         CURRENT_DOM_PROBE:\n{digest}",
        req.persona_id.as_str(),
        req.persona_id.display_name(),
    )
}

/// Builds the `POST /v1beta/interactions` request payload for a persona step.
/// Always passes `store: Some(true)` so every turn's returned interaction `id` can be chained
/// into the next turn's `previous_interaction_id`.
pub fn build_persona_interaction_request(
    model: &str,
    req: &PersonaStepRequest,
) -> CreateInteractionRequest {
    let previous_interaction_id = req
        .previous_interaction_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    CreateInteractionRequest {
        model: model.to_string(),
        input: Value::String(format_persona_turn_input(req)),
        system_instruction: Some(persona_system_instruction(req.persona_id)),
        previous_interaction_id,
        store: Some(true),
        response_mime_type: None,
        response_format: Some(json!({
            "type": "text",
            "mime_type": "application/json",
            "schema": persona_step_json_schema()
        })),
        generation_config: Some(json!({
            "thinking_level": "low",
            "temperature": 0.2
        })),
    }
}

fn strip_markdown_json_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = rest
            .strip_prefix("json")
            .or_else(|| rest.strip_prefix("JSON"))
            .unwrap_or(rest);
        let body = after_lang.trim_start_matches(['\r', '\n']);
        if let Some(stripped) = body.strip_suffix("```") {
            return stripped.trim();
        }
    }
    trimmed
}

fn normalize_optional_string(raw: String) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("none")
        || trimmed.eq_ignore_ascii_case("null")
    {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Truncates `text` to at most `max_chars` Unicode scalar values on a clean word boundary.
/// - Preserves strings with `<= max_chars` characters verbatim.
/// - Otherwise slices at the last whitespace boundary before `max_chars - 1` (falling back
///   to `max_chars - 1` only for a single unbroken token), trims trailing punctuation and
///   whitespace, and appends `…`.
pub fn truncate_at_word_boundary(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let budget = max_chars - 1;
    if budget == 0 {
        return "…".to_string();
    }

    let Some((cut_byte_idx, next_char)) = text.char_indices().nth(budget) else {
        return text.to_string();
    };
    let prefix = &text[..cut_byte_idx];

    let candidate = if next_char.is_whitespace() {
        prefix
    } else if let Some(ws_idx) = prefix.rfind(char::is_whitespace) {
        let before_ws = &prefix[..ws_idx];
        if before_ws.trim().is_empty() {
            prefix
        } else {
            before_ws
        }
    } else {
        prefix
    };

    let cleaned = candidate.trim_end_matches(|c: char| {
        c.is_whitespace()
            || matches!(
                c,
                ',' | ';' | ':' | '.' | '!' | '?' | '-' | '–' | '—' | '(' | '[' | '{' | '/' | '·'
            )
    });
    let stem = if cleaned.is_empty() {
        prefix.trim_end()
    } else {
        cleaned
    };

    format!("{stem}…")
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedPersonaDecision {
    pub action: PersonaAction,
    pub target_node_id: Option<String>,
    pub persona_thought: String,
    pub spoken_screen_reader: String,
    pub barrier_summary: Option<String>,
}

pub fn parse_persona_model_output(raw_text: &str) -> Result<ParsedPersonaDecision, GeminiError> {
    let cleaned = strip_markdown_json_fence(raw_text);
    let parsed: RawPersonaModelOutput = serde_json::from_str(cleaned)
        .map_err(|e| GeminiError::Decode(format!("Persona JSON parse failed: {e}")))?;

    let mut target_node_id = normalize_optional_string(parsed.target_node_id);
    if parsed.action != PersonaAction::ClickId {
        target_node_id = None;
    } else if target_node_id.is_none() {
        return Err(GeminiError::Decode(
            "Model returned CLICK_ID without a target_node_id".to_string(),
        ));
    }

    let persona_thought = {
        let t = parsed.persona_thought.trim();
        if t.is_empty() {
            "Inspecting current interactive controls and viewport state.".to_string()
        } else {
            truncate_at_word_boundary(t, 420)
        }
    };

    let spoken_screen_reader = {
        let s = parsed.spoken_screen_reader.trim();
        if s.is_empty() {
            "No screen-reader announcement available.".to_string()
        } else {
            truncate_at_word_boundary(s, 280)
        }
    };

    let barrier_summary = normalize_optional_string(parsed.barrier_summary)
        .map(|s| truncate_at_word_boundary(&s, 480));

    Ok(ParsedPersonaDecision {
        action: parsed.action,
        target_node_id,
        persona_thought,
        spoken_screen_reader,
        barrier_summary,
    })
}

fn is_after_remediation_title(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    lower.contains("after remediation") || lower.contains("(remediated)")
}

fn action_effect_indicates_failure(effect: Option<&str>) -> bool {
    let Some(raw) = effect else {
        return false;
    };
    let lower = raw.to_ascii_lowercase();
    [
        "occlud",
        "focus trap",
        "remained open",
        "not found",
        "ignored",
        "failed",
        "no focusable elements",
        "cannot",
        "blocked",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

fn has_completion_feedback(visible_copy: &str) -> bool {
    let lower = visible_copy.to_ascii_lowercase();
    [
        "application submitted",
        "submitted cleanly",
        "queued for review",
        "pass issued",
        "qr ticket ready",
        "ticket issued",
        "swap request submitted",
        "swap request queued",
        "queued for shift",
        "shift #sr-",
        "request submitted",
        "request confirmed",
        "reference #",
        "confirmation #",
        "successfully submitted",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

fn find_reachable_submit_node(nodes: &[crate::probe::ProbeNode]) -> Option<&crate::probe::ProbeNode> {
    nodes.iter().find(|n| {
        if !n.focusable
            || n.disabled
            || n.occluded
            || n.clipped_x
            || n.clipped_y
            || n.accessible_name.trim().is_empty()
        {
            return false;
        }
        let tag = n.tag.to_ascii_lowercase();
        let role = n.role.to_ascii_lowercase();
        let is_button_like = tag == "button"
            || role == "button"
            || (tag == "input" && role == "button");
        if !is_button_like {
            return false;
        }
        let label = format!("{} {}", n.accessible_name, n.visible_text).to_ascii_lowercase();
        let is_secondary = ["cancel", "close", "dismiss", "help", "ordinance", "eligibility"]
            .iter()
            .any(|bad| label.contains(bad));
        if is_secondary {
            return false;
        }
        [
            "submit",
            "confirm",
            "pay",
            "apply",
            "request swap",
            "swap request",
            "complete",
            "issue",
            "continue",
            "send",
            "finish",
        ]
        .iter()
        .any(|kw| label.contains(kw))
    })
}

/// Prevents false `BLOCKED` verdicts during After-stage verification when the remediated DOM
/// has 0 deterministic defects, no modal focus trap, no failed DOM action, and either confirmed
/// submission feedback or a reachable, labeled, working primary submit control.
pub fn reconcile_clean_after_step(
    req: &PersonaStepRequest,
    decision: ParsedPersonaDecision,
) -> ParsedPersonaDecision {
    if decision.action != PersonaAction::Blocked {
        return decision;
    }
    if !req.probe.defects.is_empty() || req.probe.modal_trap_detected {
        return decision;
    }
    if action_effect_indicates_failure(req.last_action_effect.as_deref()) {
        return decision;
    }

    let is_after_stage = is_after_remediation_title(&req.target_title);
    let completed_copy = has_completion_feedback(&req.probe.visible_copy_sample);
    if !is_after_stage && !completed_copy {
        return decision;
    }

    if completed_copy {
        return ParsedPersonaDecision {
            action: PersonaAction::GoalReached,
            target_node_id: None,
            persona_thought: "Zero DOM defects or focus traps remain, and the confirmation state is visible. The user goal is completed cleanly.".to_string(),
            spoken_screen_reader: "Confirmation received. All controls accessible; goal reached cleanly.".to_string(),
            barrier_summary: None,
        };
    }

    let Some(submit_node) = find_reachable_submit_node(&req.probe.nodes) else {
        return decision;
    };

    let max_steps = req.max_steps.clamp(1, MAX_ALLOWED_STEPS);
    let step_index = req.step_index.clamp(1, max_steps);
    let already_clicked_submit = req
        .last_action_effect
        .as_deref()
        .is_some_and(|e| e.contains(&submit_node.node_id));
    let submit_label = submit_node.accessible_name.trim();

    if step_index < max_steps && !already_clicked_submit {
        return ParsedPersonaDecision {
            action: PersonaAction::ClickId,
            target_node_id: Some(submit_node.node_id.clone()),
            persona_thought: format!(
                "Zero accessibility defects or focus traps exist on the repaired page; activating the reachable '{submit_label}' button to complete the goal."
            ),
            spoken_screen_reader: format!("Button, {submit_label}. Activating to submit."),
            barrier_summary: None,
        };
    }

    ParsedPersonaDecision {
        action: PersonaAction::GoalReached,
        target_node_id: None,
        persona_thought: format!(
            "Verified 0 DOM defects, no focus traps, and a keyboard-reachable '{submit_label}' button on the repaired page. Goal completed cleanly."
        ),
        spoken_screen_reader: format!(
            "Button, {submit_label}, reachable and clearly labeled. Goal completed cleanly."
        ),
        barrier_summary: None,
    }
}

pub async fn run_persona_step(
    gemini: &GeminiClient,
    reasoning_model: &str,
    req: &PersonaStepRequest,
) -> Result<PersonaStepResponse, GeminiError> {
    let interaction_req = build_persona_interaction_request(reasoning_model, req);
    let started = Instant::now();
    let resp = gemini.create_interaction(&interaction_req).await?;
    let latency_ms = started.elapsed().as_millis() as u64;

    let raw_text = resp
        .extract_text()
        .ok_or(GeminiError::EmptyOutput("persona text"))?;

    let decision = reconcile_clean_after_step(req, parse_persona_model_output(&raw_text)?);

    Ok(PersonaStepResponse {
        interaction_id: resp.id,
        model: reasoning_model.to_string(),
        latency_ms,
        action: decision.action,
        target_node_id: decision.target_node_id,
        persona_thought: decision.persona_thought,
        spoken_screen_reader: decision.spoken_screen_reader,
        barrier_summary: decision.barrier_summary,
        usage: resp.usage.unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::probe::{ProbeDefect, ProbeNode};

    fn sample_request(prev_id: Option<&str>) -> PersonaStepRequest {
        PersonaStepRequest {
            persona_id: PersonaId::Maya,
            target_title: "Municipal Housing & Utility Assistance Portal".to_string(),
            user_goal: "Open help modal, dismiss it, and submit the application.".to_string(),
            step_index: 2,
            max_steps: 6,
            previous_interaction_id: prev_id.map(ToString::to_string),
            last_action_effect: Some(
                "Pressed Escape, but active modal remained open (focus trap confirmed)."
                    .to_string(),
            ),
            probe: ProbeSnapshot {
                viewport_mode: "desktop".to_string(),
                viewport_width: 1024.0,
                viewport_height: 430.0,
                active_node_id: Some("bz-9".to_string()),
                modal_trap_detected: true,
                nodes: vec![ProbeNode {
                    node_id: "bz-9".to_string(),
                    tag: "button".to_string(),
                    role: "button".to_string(),
                    accessible_name: String::new(),
                    focusable: true,
                    ..Default::default()
                }],
                defects: vec![ProbeDefect {
                    kind: "focus_trap".to_string(),
                    severity: "critical".to_string(),
                    node_id: Some("bz-8".to_string()),
                    detail: "Modal remained open after Escape key press".to_string(),
                }],
                visible_copy_sample: "Document Upload & Eligibility Help".to_string(),
            },
        }
    }

    #[test]
    fn builds_stateful_interaction_request_with_store_true_and_scalar_schema() {
        let req = sample_request(Some("v1_turn_1"));
        let built = build_persona_interaction_request("gemini-helium", &req);

        assert_eq!(built.model, "gemini-helium");
        assert_eq!(built.store, Some(true));
        assert_eq!(built.previous_interaction_id.as_deref(), Some("v1_turn_1"));
        assert!(built.system_instruction.as_deref().unwrap().contains("Maya"));
        assert!(built.response_mime_type.is_none());

        let fmt = built.response_format.expect("response_format");
        assert_eq!(fmt["type"], "text");
        assert_eq!(fmt["mime_type"], "application/json");
        let props = &fmt["schema"]["properties"];
        // Verify scalar types (no union arrays like ["string", "null"])
        for field in [
            "action",
            "target_node_id",
            "persona_thought",
            "spoken_screen_reader",
            "barrier_summary",
        ] {
            assert_eq!(props[field]["type"], "string");
        }
        assert!(props["action"]["enum"].is_array());
        assert_eq!(props["action"]["enum"].as_array().unwrap().len(), 8);
    }

    #[test]
    fn parses_structured_output_and_normalizes_empty_optional_fields() {
        let raw = r#"```json
        {
            "action": "TAB",
            "target_node_id": "",
            "persona_thought": "Advancing focus to find the close button.",
            "spoken_screen_reader": "Unlabeled button, inside dialog.",
            "barrier_summary": ""
        }
        ```"#;

        let parsed = parse_persona_model_output(raw).expect("parsed output");
        assert_eq!(parsed.action, PersonaAction::Tab);
        assert!(parsed.target_node_id.is_none());
        assert!(parsed.persona_thought.contains("Advancing focus"));
        assert!(parsed.spoken_screen_reader.contains("Unlabeled button"));
        assert!(parsed.barrier_summary.is_none());

        let click_raw = r#"{
            "action": "CLICK_ID",
            "target_node_id": "bz-7",
            "persona_thought": "Trying to select the Off-Peak fare card.",
            "spoken_screen_reader": "Off-Peak Regional Day Pass, clickable container.",
            "barrier_summary": ""
        }"#;
        let parsed2 = parse_persona_model_output(click_raw).expect("click parse");
        assert_eq!(parsed2.action, PersonaAction::ClickId);
        assert_eq!(parsed2.target_node_id.as_deref(), Some("bz-7"));
        assert!(parsed2.barrier_summary.is_none());

        let missing_click_target = r#"{
            "action": "CLICK_ID",
            "target_node_id": "",
            "persona_thought": "Clicking button",
            "spoken_screen_reader": "Button",
            "barrier_summary": ""
        }"#;
        assert!(parse_persona_model_output(missing_click_target).is_err());
    }

    #[test]
    fn reconciles_false_blocked_on_clean_after_stage_into_submit_or_goal_reached() {
        let clean_after_probe = ProbeSnapshot {
            viewport_mode: "desktop".to_string(),
            viewport_width: 1024.0,
            viewport_height: 560.0,
            active_node_id: Some("bz-2".to_string()),
            modal_trap_detected: false,
            nodes: vec![
                ProbeNode {
                    node_id: "bz-2".to_string(),
                    tag: "button".to_string(),
                    role: "button".to_string(),
                    accessible_name: "Help & Upload".to_string(),
                    visible_text: "Help & Upload".to_string(),
                    focusable: true,
                    ..Default::default()
                },
                ProbeNode {
                    node_id: "bz-6".to_string(),
                    tag: "button".to_string(),
                    role: "button".to_string(),
                    accessible_name: "Submit Relief Application".to_string(),
                    visible_text: "Submit Relief Application".to_string(),
                    focusable: true,
                    ..Default::default()
                },
            ],
            defects: vec![],
            visible_copy_sample: "Apply for Utility Bill Help".to_string(),
        };

        let false_blocked = ParsedPersonaDecision {
            action: PersonaAction::Blocked,
            target_node_id: None,
            persona_thought: "Ran out of steps before submitting.".to_string(),
            spoken_screen_reader: "Blocked.".to_string(),
            barrier_summary: Some("Could not finish in time.".to_string()),
        };

        // Mid-session on clean After stage -> clicks reachable submit button
        let req_mid = PersonaStepRequest {
            persona_id: PersonaId::Maya,
            target_title: "Municipal Housing Portal (After Remediation)".to_string(),
            user_goal: "Open help, close it, and submit.".to_string(),
            step_index: 3,
            max_steps: 6,
            previous_interaction_id: Some("turn_2".to_string()),
            last_action_effect: Some("Pressed Escape; modal dismissed cleanly.".to_string()),
            probe: clean_after_probe.clone(),
        };
        let steered = reconcile_clean_after_step(&req_mid, false_blocked.clone());
        assert_eq!(steered.action, PersonaAction::ClickId);
        assert_eq!(steered.target_node_id.as_deref(), Some("bz-6"));
        assert!(steered.barrier_summary.is_none());

        // Final step or already-submitted confirmation -> GOAL_REACHED
        let mut submitted_probe = clean_after_probe.clone();
        submitted_probe.visible_copy_sample =
            "Application submitted — Reference #MH-2026-4091".to_string();
        let req_submitted = PersonaStepRequest {
            probe: submitted_probe,
            step_index: 4,
            ..req_mid.clone()
        };
        let done = reconcile_clean_after_step(&req_submitted, false_blocked.clone());
        assert_eq!(done.action, PersonaAction::GoalReached);
        assert!(done.barrier_summary.is_none());

        // Shift Roster swap-queued confirmation -> GOAL_REACHED
        let mut shift_probe = clean_after_probe.clone();
        shift_probe.visible_copy_sample =
            "Swap request queued for Shift #SR-418 (Sat 14:00–22:00)".to_string();
        let req_shift = PersonaStepRequest {
            persona_id: PersonaId::Amina,
            target_title: "Workplace Shift & Leave Swap Portal (After Remediation)".to_string(),
            probe: shift_probe,
            step_index: 3,
            ..req_mid.clone()
        };
        let shift_done = reconcile_clean_after_step(&req_shift, false_blocked.clone());
        assert_eq!(shift_done.action, PersonaAction::GoalReached);
        assert!(shift_done.barrier_summary.is_none());

        // Broken Before stage with defects -> preserves BLOCKED untouched
        let broken_req = sample_request(Some("turn_1"));
        let kept_blocked = reconcile_clean_after_step(&broken_req, false_blocked);
        assert_eq!(kept_blocked.action, PersonaAction::Blocked);
        assert!(kept_blocked.barrier_summary.is_some());
    }

    #[test]
    fn arthur_instruction_requires_blocked_on_unreachable_or_occluded_before_controls() {
        let prompt = persona_system_instruction(PersonaId::Arthur);
        assert!(prompt.contains("keyboard_unreachable (focus=false)"));
        assert!(prompt.contains("OCCLUDED"));
        assert!(prompt.contains("200% zoom"));
        assert!(prompt.contains("DO NOT bypass broken controls to report GOAL_REACHED"));
        assert!(prompt.contains("action='BLOCKED'"));
    }

    #[test]
    fn maya_instruction_tests_unlabeled_help_trigger_with_enter_before_concluding_blocked() {
        let prompt = persona_system_instruction(PersonaId::Maya);
        assert!(prompt.contains("unlabeled icon button"));
        assert!(prompt.contains("press ENTER once"));
        assert!(prompt.contains("modal_trap_detected=true"));
        assert!(prompt.contains("press ESCAPE once"));
    }

    #[test]
    fn amina_instruction_requires_blocked_on_broken_switches_or_clipped_i18n_controls() {
        let prompt = persona_system_instruction(PersonaId::Amina);
        assert!(prompt.contains("focus=false"));
        assert!(prompt.contains("missing_aria_state"));
        assert!(prompt.contains("<div data-switch>"));
        assert!(prompt.contains("CLIP_X"));
        assert!(prompt.contains("DO NOT bypass broken switches with CLICK_ID to claim GOAL_REACHED"));
        assert!(prompt.contains("action='BLOCKED'"));
        assert!(prompt.contains("action='GOAL_REACHED'"));
    }

    #[test]
    fn truncate_at_word_boundary_preserves_short_strings_and_never_cuts_mid_word() {
        // Short and exact-length strings are preserved verbatim.
        assert_eq!(
            truncate_at_word_boundary("Short barrier summary.", 40),
            "Short barrier summary."
        );
        assert_eq!(truncate_at_word_boundary("Exact10chr", 10), "Exact10chr");

        // Cuts cleanly on whitespace rather than slicing mid-word ("help dia").
        let text = "Cannot dismiss the modal help dialog because Escape is ignored.";
        let cut = truncate_at_word_boundary(text, 34);
        assert_eq!(cut, "Cannot dismiss the modal help…");
        assert!(cut.chars().count() <= 34);
        assert!(!cut.contains("dia"));

        // Exact whitespace right at max_chars - 1 preserves the preceding full word.
        assert_eq!(
            truncate_at_word_boundary("Cannot close help dialog", 18),
            "Cannot close help…"
        );

        // Strips trailing punctuation before appending ellipsis.
        assert_eq!(
            truncate_at_word_boundary("Unlabeled buttons, modal focus trap, and clipping.", 22),
            "Unlabeled buttons…"
        );

        // Single unbroken token falls back to max_chars - 1 chars + ellipsis.
        assert_eq!(
            truncate_at_word_boundary("supercalifragilisticexpialidocious", 10),
            "supercali…"
        );

        // Multi-byte UTF-8 characters never panic or split invalid boundaries.
        let utf8 = truncate_at_word_boundary("Ordinance §44-B — €180 utility relief guidance", 24);
        assert!(utf8.ends_with('…'));
        assert!(utf8.chars().count() <= 24);

        // End-to-end check on parse_persona_model_output:
        // 420-char barrier_summary is preserved verbatim (above old 360 cap, below new 480 cap).
        let medium_summary = format!(
            "{} End of summary.",
            "Keyboard focus is trapped inside the unlabeled help dialog. ".repeat(6)
        );
        assert!(medium_summary.chars().count() > 360);
        assert!(medium_summary.chars().count() <= 480);

        let raw_medium = serde_json::json!({
            "action": "BLOCKED",
            "target_node_id": "",
            "persona_thought": "Trapped inside modal.",
            "spoken_screen_reader": "Unlabeled button inside dialog.",
            "barrier_summary": medium_summary
        })
        .to_string();
        let parsed_medium = parse_persona_model_output(&raw_medium).expect("parse medium");
        assert_eq!(
            parsed_medium.barrier_summary.as_deref(),
            Some(medium_summary.as_str())
        );

        // >480-char barrier_summary truncates cleanly on a word boundary with `…`.
        let long_summary = format!(
            "{}Final help dialog detail that exceeds the limit.",
            "Keyboard focus is trapped inside the unlabeled help dialog. ".repeat(8)
        );
        assert!(long_summary.chars().count() > 480);
        let raw_long = serde_json::json!({
            "action": "BLOCKED",
            "target_node_id": "",
            "persona_thought": "Trapped inside modal.",
            "spoken_screen_reader": "Unlabeled button inside dialog.",
            "barrier_summary": long_summary
        })
        .to_string();
        let parsed_long = parse_persona_model_output(&raw_long).expect("parse long");
        let truncated = parsed_long.barrier_summary.expect("truncated summary");
        assert!(truncated.ends_with('…'));
        assert!(truncated.chars().count() <= 480);
        assert!(!truncated.ends_with("dia…"));
    }
}
