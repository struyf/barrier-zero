use crate::{
    gemini::{CreateDecisionRequest, DecisionAnswer, DecisionQuestion, GeminiClient, GeminiError},
    probe::ProbeSnapshot,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, time::Instant};

pub const RUBRIC_FOCUS_ESCAPABILITY: &str = "focus_escapability";
pub const RUBRIC_VISUAL_CLIPPING: &str = "visual_clipping";
pub const RUBRIC_SCREEN_READER_CLARITY: &str = "screen_reader_clarity";
pub const RUBRIC_PLAIN_LANGUAGE_CLARITY: &str = "plain_language_clarity";

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TriageRequest {
    #[serde(default)]
    pub target_title: String,
    #[serde(default)]
    pub user_goal: String,
    pub probe: ProbeSnapshot,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TriageAnswers {
    pub focus_escapability: DecisionAnswer,
    pub visual_clipping: DecisionAnswer,
    pub screen_reader_clarity: DecisionAnswer,
    pub plain_language_clarity: DecisionAnswer,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TriageResponse {
    pub model: String,
    pub latency_ms: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub answers: TriageAnswers,
}

/// Builds the 4-rubric parallel `POST /v1beta/decisions` request for `gemini-decision-2`.
pub fn build_triage_decision_request(model: &str, req: &TriageRequest) -> CreateDecisionRequest {
    let digest = req
        .probe
        .format_compact_digest(&req.target_title, &req.user_goal);

    let mut focus_criteria = BTreeMap::new();
    focus_criteria.insert(
        "escapable".to_string(),
        "Keyboard focus moves freely across controls, modals/overlays can be dismissed with Escape or a keyboard-reachable close control, and no focus trap blocks the user goal.".to_string(),
    );
    focus_criteria.insert(
        "trapped".to_string(),
        "Keyboard focus is trapped inside a modal or widget without Escape/Tab exit, or critical primary controls cannot be reached or operated with a keyboard.".to_string(),
    );

    let mut questions = BTreeMap::new();
    questions.insert(
        RUBRIC_FOCUS_ESCAPABILITY.to_string(),
        DecisionQuestion::Choice {
            instructions: "Can a keyboard-only user navigate and escape overlays/modals without getting focus-trapped or blocked from primary controls?".to_string(),
            criteria: focus_criteria,
        },
    );
    questions.insert(
        RUBRIC_VISUAL_CLIPPING.to_string(),
        DecisionQuestion::Score {
            instructions: "Rate the severity of visual clipping, element occlusion, insufficient color contrast, or undersized touch targets in this viewport.".to_string(),
            criteria: vec![
                "None: Controls and copy fit cleanly inside the viewport with zero clipping, zero occlusion, adequate WCAG contrast (>= 4.5:1), and >= 44px touch targets.".to_string(),
                "Minor: Minor contrast, touch-target (< 44px), or mild edge overflow/clipping friction exists, while primary controls remain visible and usable.".to_string(),
                "Severe: Primary buttons, inputs, or content are clipped off-screen, occluded by sticky bars/overlays, or unreadable due to severe visual or contrast failure.".to_string(),
            ],
        },
    );
    questions.insert(
        RUBRIC_SCREEN_READER_CLARITY.to_string(),
        DecisionQuestion::Score {
            instructions: "Rate the severity of screen-reader and ARIA accessibility barriers across interactive controls (unlabeled buttons, missing roles/states, non-semantic clickable divs).".to_string(),
            criteria: vec![
                "Clear: Interactive controls expose descriptive accessible names, semantic roles, and accurate ARIA states for assistive technology.".to_string(),
                "Ambiguous: Some controls have vague labels, incomplete ARIA states, or weak semantic context that creates navigation friction.".to_string(),
                "Broken: Critical controls are unlabeled (empty accessible name), rely on non-semantic clickable divs or visual-only switches without roles/states, or mislead screen-reader users.".to_string(),
            ],
        },
    );
    questions.insert(
        RUBRIC_PLAIN_LANGUAGE_CLARITY.to_string(),
        DecisionQuestion::Score {
            instructions: "Rate the severity of cognitive and plain-language barriers in the visible user-facing copy, headings, labels, and instructions.".to_string(),
            criteria: vec![
                "Plain & clear: Copy, headings, and calls to action use direct, everyday plain language that residents and customers understand immediately.".to_string(),
                "Moderately complex: Copy contains some dense institutional, bureaucratic, or technical phrasing that increases cognitive load.".to_string(),
                "Opaque jargon: Copy relies heavily on legalistic, bureaucratic, or arcane terminology and convoluted instructions that impede comprehension.".to_string(),
            ],
        },
    );

    CreateDecisionRequest {
        model: model.to_string(),
        input: Value::String(digest),
        questions,
    }
}

pub async fn run_triage(
    gemini: &GeminiClient,
    decision_model: &str,
    req: &TriageRequest,
) -> Result<TriageResponse, GeminiError> {
    let decision_req = build_triage_decision_request(decision_model, req);
    let started = Instant::now();
    let resp = gemini.create_decision(&decision_req).await?;
    let latency_ms = started.elapsed().as_millis() as u64;

    let mut answers = resp.answers;
    let take_answer = |map: &mut BTreeMap<String, DecisionAnswer>,
                       key: &str|
     -> Result<DecisionAnswer, GeminiError> {
        map.remove(key).ok_or_else(|| {
            GeminiError::Decode(format!(
                "Decisions response missing required rubric answer '{key}'"
            ))
        })
    };

    let triage_answers = TriageAnswers {
        focus_escapability: take_answer(&mut answers, RUBRIC_FOCUS_ESCAPABILITY)?,
        visual_clipping: take_answer(&mut answers, RUBRIC_VISUAL_CLIPPING)?,
        screen_reader_clarity: take_answer(&mut answers, RUBRIC_SCREEN_READER_CLARITY)?,
        plain_language_clarity: take_answer(&mut answers, RUBRIC_PLAIN_LANGUAGE_CLARITY)?,
    };

    let (input_tokens, output_tokens) = match resp.usage {
        Some(u) => (u.total_input_tokens, u.total_output_tokens),
        None => (0, 0),
    };

    Ok(TriageResponse {
        model: decision_model.to_string(),
        latency_ms,
        input_tokens,
        output_tokens,
        answers: triage_answers,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::probe::{ProbeDefect, ProbeNode};

    #[test]
    fn builds_four_atomic_rubrics_for_gemini_decision_2() {
        let req = TriageRequest {
            target_title: "Municipal Housing & Utility Assistance Portal".to_string(),
            user_goal: "Submit utility relief application".to_string(),
            probe: ProbeSnapshot {
                viewport_mode: "mobile_360".to_string(),
                viewport_width: 360.0,
                viewport_height: 480.0,
                modal_trap_detected: true,
                nodes: vec![ProbeNode {
                    node_id: "bz-1".to_string(),
                    tag: "button".to_string(),
                    role: "button".to_string(),
                    focusable: true,
                    clipped_x: true,
                    ..Default::default()
                }],
                defects: vec![ProbeDefect {
                    kind: "focus_trap".to_string(),
                    severity: "critical".to_string(),
                    node_id: Some("bz-1".to_string()),
                    detail: "Modal traps keyboard focus".to_string(),
                }],
                visible_copy_sample: "Pursuant to Ordinance 42-B, remit attested affidavit."
                    .to_string(),
                ..Default::default()
            },
        };

        let decision_req = build_triage_decision_request("gemini-decision-2", &req);
        assert_eq!(decision_req.model, "gemini-decision-2");
        assert_eq!(decision_req.questions.len(), 4);

        let serialized = serde_json::to_value(&decision_req).expect("serialize request");
        assert_eq!(
            serialized["questions"]["focus_escapability"]["type"],
            "choice"
        );
        assert!(serialized["questions"]["focus_escapability"]["criteria"]["escapable"].is_string());
        assert!(serialized["questions"]["focus_escapability"]["criteria"]["trapped"].is_string());

        for key in [
            RUBRIC_VISUAL_CLIPPING,
            RUBRIC_SCREEN_READER_CLARITY,
            RUBRIC_PLAIN_LANGUAGE_CLARITY,
        ] {
            assert_eq!(serialized["questions"][key]["type"], "score");
            let criteria = serialized["questions"][key]["criteria"]
                .as_array()
                .expect("ordered criteria array");
            assert_eq!(criteria.len(), 3);
        }

        let input_str = serialized["input"].as_str().expect("string digest");
        assert!(input_str.contains("Municipal Housing & Utility Assistance Portal"));
        assert!(input_str.contains("Ordinance 42-B"));
    }
}
