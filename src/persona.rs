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
             You rely strictly on keyboard navigation (TAB, SHIFT_TAB, ENTER, SPACE, ESCAPE) and the accessibility tree (role, accessible_name, focusable, modal_trap_detected). \
             Do NOT use CLICK_ID as a shortcut around keyboard-unreachable elements; instead, navigate via TAB/SHIFT_TAB/ENTER/SPACE/ESCAPE so real keyboard barriers are exposed. \
             If an element has an empty accessible_name, announce it realistically in spoken_screen_reader as 'unlabeled button' or 'unlabeled control'. \
             If a modal opens and pressing ESCAPE fails or TAB loops inside the modal without an accessible close control (modal_trap_detected=true), report action='BLOCKED' with a clear barrier_summary. \
             If a primary required control is marked keyboard_unreachable (focusable=false) and cannot be reached by TAB, report action='BLOCKED' once confirmed."
        }
        PersonaId::Arthur => {
            "You are Arthur, a low-vision user browsing at 200% zoom or on a compact 360dp screen. \
             You may use CLICK_ID (using exact node_id from KEY_NODES) or keyboard actions (TAB, ENTER, SPACE, ESCAPE). \
             Pay close attention to occluded controls (OCCLUDED), horizontally/vertically clipped controls (CLIP_X, CLIP_Y), low-contrast badges/text (< 4.5:1 / LOW_CONTRAST), and cramped <44px touch targets (SMALL_TARGET). \
             Attempt the real user goal step by step (for example clicking a required fare card or confirm button). \
             If clicking a required control fails because it is occluded by a fixed/sticky overlay, or critical content/buttons are clipped off-screen or unreadable, report action='BLOCKED' with a clear barrier_summary."
        }
        PersonaId::Amina => {
            "You are Amina, a multilingual civic & workplace user viewing the interface under +35% text expansion (Dutch/German UI expansion) who relies on clear everyday plain language and explicit accessible control states. \
             You may use TAB, ENTER, SPACE, ESCAPE, or CLICK_ID (using exact node_id from KEY_NODES). \
             Inspect whether expanded buttons/tabs clip horizontally (CLIP_X), whether custom switches lack role='switch'/aria-checked (missing_aria_state) or keyboard focusability, whether status indicators are color-only without clear text, and whether opaque bureaucratic/legalistic jargon obscures what to do. \
             Attempt the user goal naturally; if clipped controls, broken switch semantics, or opaque jargon prevent reliable completion, report action='BLOCKED' with a concrete barrier_summary."
        }
    };

    format!(
        "{persona_guidance}\n\n\
         LIVE EXECUTION RULES:\n\
         1. Return ONLY valid JSON matching the exact response schema.\n\
         2. Choose ONE action per turn: TAB, SHIFT_TAB, ENTER, SPACE, ESCAPE, CLICK_ID, GOAL_REACHED, or BLOCKED.\n\
         3. Only populate target_node_id (matching a node_id in KEY_NODES like 'bz-4') when action is CLICK_ID; for all other actions return \"\".\n\
         4. Never loop aimlessly. If the previous action proved a focus trap, occluded click failure, or unreachable required control, conclude with BLOCKED and explain the exact human barrier in barrier_summary.\n\
         5. Only return GOAL_REACHED when the DOM state (visible copy, status feedback, closed modal, etc.) confirms the user goal has actually been accomplished cleanly without severe unresolved blockers.\n\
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
    let final_turn_hint = if step_index >= max_steps {
        "\nBUDGET_NOTICE: This is your FINAL allowed step. Conclude with GOAL_REACHED or BLOCKED unless one final click/keystroke immediately completes the goal."
    } else {
        ""
    };

    format!(
        "PERSONA_SESSION_TURN: step {step_index} of {max_steps}\n\
         PERSONA: {} ({})\n\
         LAST_ACTION_EFFECT: {effect}{final_turn_hint}\n\n\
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
            t.chars().take(420).collect()
        }
    };

    let spoken_screen_reader = {
        let s = parsed.spoken_screen_reader.trim();
        if s.is_empty() {
            "No screen-reader announcement available.".to_string()
        } else {
            s.chars().take(280).collect()
        }
    };

    let barrier_summary =
        normalize_optional_string(parsed.barrier_summary).map(|s| s.chars().take(360).collect());

    Ok(ParsedPersonaDecision {
        action: parsed.action,
        target_node_id,
        persona_thought,
        spoken_screen_reader,
        barrier_summary,
    })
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

    let decision = parse_persona_model_output(&raw_text)?;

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
}
