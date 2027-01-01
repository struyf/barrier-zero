use crate::{
    gemini::{CreateInteractionRequest, GeminiClient, GeminiError, TokenUsage},
    persona::PersonaId,
    probe::ProbeSnapshot,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::fmt::Write as _;
use std::time::Instant;

pub const MAX_REMEDIATE_HTML_BYTES: usize = 256 * 1024;
const FULL_REWRITE_FALLBACK_MAX_BYTES: usize = 128 * 1024;
pub const MAX_SCREENSHOT_BASE64_BYTES: usize = 160 * 1024;

const DIFF_CONTEXT_LINES: usize = 3;
const MAX_LCS_CELLS: usize = 2_000_000;
const MAX_FAILED_TRACE_ITEMS: usize = 10;

/// Checks whether cleaned HTML exceeds the 128 KB live single-document rewrite limit.
pub fn validate_remediate_html_size(clean_original_html: &str) -> Result<(), String> {
    if clean_original_html.len() > MAX_REMEDIATE_HTML_BYTES {
        let size_kb = clean_original_html.len() as f64 / 1024.0;
        return Err(format!(
            "Page HTML ({size_kb:.1} KB) exceeds the 256 KB live surgical remediation limit. Inspect DOM barriers & Rubric Scores directly, or paste a focused HTML section (< 256 KB) in URL / HTML."
        ));
    }
    Ok(())
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RemediateRequest {
    pub original_html: String,
    #[serde(default)]
    pub target_title: String,
    #[serde(default)]
    pub user_goal: String,
    #[serde(default)]
    pub persona_id: Option<PersonaId>,
    #[serde(default)]
    pub deep_repair: bool,
    #[serde(default)]
    pub probe: ProbeSnapshot,
    #[serde(default)]
    pub triage_summary: Option<Value>,
    #[serde(default)]
    pub failed_trace: Vec<Value>,
    #[serde(default)]
    pub screenshot_base64: Option<String>,
    #[serde(default)]
    pub screenshot_mime_type: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffStats {
    pub additions: usize,
    pub deletions: usize,
    pub hunks: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RemediateResponse {
    pub model_used: String,
    pub escalated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub escalation_reason: Option<String>,
    pub latency_ms: u64,
    pub patched_html: String,
    pub change_summary: String,
    pub fixes_applied: Vec<String>,
    pub unified_diff: String,
    pub diff_stats: DiffStats,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patch_strategy: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edits_applied: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vision_used: Option<bool>,
    pub usage: TokenUsage,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelSelection {
    pub model_used: String,
    pub escalated: bool,
    pub escalation_reason: Option<String>,
}

fn deserialize_null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: Deserializer<'de>,
{
    let opt = Option::<T>::deserialize(deserializer)?;
    Ok(opt.unwrap_or_default())
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct HtmlEdit {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub search: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub replace: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SurgicalApplyOutcome {
    pub patched_html: String,
    pub applied_count: usize,
    pub failed_count: usize,
    pub total_count: usize,
}

#[derive(Debug, Deserialize)]
struct RawRemediationOutput {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    edits: Vec<HtmlEdit>,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    patched_html: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    change_summary: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    fixes_applied: Vec<String>,
}

/// Evaluates whether remediation should run on `gemini-helium` or automatically escalate
/// to `gemini-4-neon`:
/// - `deep_repair: true` explicitly requested, OR
/// - (`focus_escapability == "trapped"` OR persona trace hit `BLOCKED` / modal trap)
///   AND at least 2 severe rubric scores (`>= 1.5`) co-occur.
pub fn select_remediation_model(
    reasoning_model: &str,
    escalation_model: &str,
    deep_repair: bool,
    triage_summary: Option<&Value>,
) -> ModelSelection {
    select_remediation_model_with_trace(
        reasoning_model,
        escalation_model,
        deep_repair,
        triage_summary,
        &[],
    )
}

pub fn select_remediation_model_with_trace(
    reasoning_model: &str,
    escalation_model: &str,
    deep_repair: bool,
    triage_summary: Option<&Value>,
    failed_trace: &[Value],
) -> ModelSelection {
    if deep_repair {
        return ModelSelection {
            model_used: escalation_model.to_string(),
            escalated: true,
            escalation_reason: Some(format!(
                "Deep Repair requested; escalated to {escalation_model}."
            )),
        };
    }

    if let Some(triage) = triage_summary {
        let answers = triage.get("answers").unwrap_or(triage);
        let focus_trapped = answers
            .get("focus_escapability")
            .and_then(|v| v.get("choice"))
            .and_then(Value::as_str)
            .is_some_and(|c| c.eq_ignore_ascii_case("trapped"));

        let trace_blocked = failed_trace.iter().any(|step| {
            step.get("action")
                .and_then(Value::as_str)
                .is_some_and(|a| a.eq_ignore_ascii_case("BLOCKED"))
                || step
                    .get("modal_trap_detected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
        });

        if focus_trapped || trace_blocked {
            let severe_rubrics: Vec<&str> = [
                ("visual_clipping", "visual_clipping"),
                ("screen_reader_clarity", "screen_reader_clarity"),
                ("plain_language_clarity", "plain_language_clarity"),
            ]
            .into_iter()
            .filter_map(|(key, label)| {
                let score = answers
                    .get(key)
                    .and_then(|v| v.get("score"))
                    .and_then(Value::as_f64)?;
                (score >= 1.5).then_some(label)
            })
            .collect();

            if severe_rubrics.len() >= 2 {
                let trigger = if focus_trapped {
                    "focus_escapability=trapped"
                } else {
                    "persona BLOCKED"
                };
                return ModelSelection {
                    model_used: escalation_model.to_string(),
                    escalated: true,
                    escalation_reason: Some(format!(
                        "Compound barrier detected: {trigger} with {} severe rubrics ({}) >= 1.5.",
                        severe_rubrics.len(),
                        severe_rubrics.join(", ")
                    )),
                };
            }
        }
    }

    ModelSelection {
        model_used: reasoning_model.to_string(),
        escalated: false,
        escalation_reason: None,
    }
}

/// Strict scalar JSON Schema for surgical remediation structured output.
/// Uses simple scalar types and arrays of strings (no union type arrays like `["string", "null"]`).
pub fn remediate_json_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "patched_html": {
                "type": "string",
                "description": "Complete, self-contained, multi-line HTML5 document (<!doctype html> ... </html>) with surgical accessibility, responsive layout, contrast, ARIA, and plain-language fixes applied. MUST preserve multi-line formatting with newline characters (\\n) and matching 2-space indentation from ORIGINAL_HTML. NEVER minify onto a single line and NEVER wrap in Markdown code fences."
            },
            "change_summary": {
                "type": "string",
                "description": "Concise 1-2 sentence summary describing the root-cause barriers resolved and how the repaired page restores full usability."
            },
            "fixes_applied": {
                "type": "array",
                "items": {
                    "type": "string"
                },
                "description": "List of 3 to 8 concrete surgical fixes applied (e.g., Escape modal dismissal, accessible button labels, keyboard-accessible cards/switches, 360px/200% zoom reflow, >=4.5:1 contrast, plain language)."
            }
        },
        "required": ["patched_html", "change_summary", "fixes_applied"]
    })
}

/// Compact JSON Schema for fast surgical search/replace edits (~80-90% fewer output tokens).
pub fn remediate_edits_json_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "edits": {
                "type": "array",
                "description": "Ordered list of 2 to 14 minimal, verbatim search/replace hunks applied directly to ORIGINAL_HTML.",
                "items": {
                    "type": "object",
                    "properties": {
                        "search": {
                            "type": "string",
                            "description": "Exact verbatim multi-line snippet from ORIGINAL_HTML (1 to 30 lines, matching indentation)."
                        },
                        "replace": {
                            "type": "string",
                            "description": "Replacement multi-line HTML/CSS/ARIA/JS snippet preserving indentation. Never include data-bz-id, data-bz-expanded, or data-bz-probe."
                        }
                    },
                    "required": ["search", "replace"]
                }
            },
            "change_summary": {
                "type": "string",
                "description": "Concise 1-2 sentence summary of root-cause barriers resolved."
            },
            "fixes_applied": {
                "type": "array",
                "items": { "type": "string" },
                "description": "List of 3 to 8 concrete surgical fixes applied."
            }
        },
        "required": ["edits", "change_summary", "fixes_applied"]
    })
}

/// Normalizes line endings to `\n` and removes any BarrierZero runtime probe artifacts
/// (`<script data-bz-probe...>...</script>`, `<style data-bz-probe...>...</style>`,
/// `data-bz-id="..."`, `data-bz-expanded="..."`) so prompts and diffs stay clean.
pub fn strip_probe_artifacts(raw_html: &str) -> String {
    let normalized = raw_html.replace("\r\n", "\n").replace('\r', "\n");
    let without_scripts = strip_tagged_probe_blocks(&normalized, "script");
    let without_styles = strip_tagged_probe_blocks(&without_scripts, "style");
    let without_bz_id = strip_html_attribute(&without_styles, "data-bz-id");
    let without_bz_exp = strip_html_attribute(&without_bz_id, "data-bz-expanded");
    without_bz_exp.trim().to_string()
}

fn strip_tagged_probe_blocks(html: &str, tag: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    let mut out = String::with_capacity(html.len());
    let mut cursor = 0;

    while let Some(rel_start) = lower[cursor..].find(&open_pat) {
        let start = cursor + rel_start;
        let after_tag_name = start + open_pat.len();
        let next_ch = lower[after_tag_name..].chars().next();
        if !matches!(next_ch, Some(' ' | '\t' | '\n' | '>')) {
            out.push_str(&html[cursor..after_tag_name]);
            cursor = after_tag_name;
            continue;
        }
        let Some(rel_open_end) = lower[start..].find('>') else {
            break;
        };
        let open_end = start + rel_open_end + 1;
        let open_tag_lower = &lower[start..open_end];
        if open_tag_lower.contains("data-bz-probe") {
            out.push_str(&html[cursor..start]);
            if let Some(rel_close) = lower[open_end..].find(&close_pat) {
                cursor = open_end + rel_close + close_pat.len();
                // Trim a single trailing newline left behind by injected block
                if html[cursor..].starts_with('\n') {
                    cursor += 1;
                }
            } else {
                cursor = html.len();
                break;
            }
        } else {
            out.push_str(&html[cursor..open_end]);
            cursor = open_end;
        }
    }

    out.push_str(&html[cursor..]);
    out
}

fn strip_html_attribute(html: &str, attr_name: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let target = attr_name.to_ascii_lowercase();
    let bytes = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let mut cursor = 0;

    while let Some(rel_pos) = lower[cursor..].find(&target) {
        let attr_start = cursor + rel_pos;
        // Verify attribute boundary (preceded by ASCII whitespace)
        let preceded_by_ws = attr_start > 0 && bytes[attr_start - 1].is_ascii_whitespace();
        let after_name = attr_start + target.len();
        if !preceded_by_ws {
            out.push_str(&html[cursor..after_name]);
            cursor = after_name;
            continue;
        }

        // Skip optional whitespace before '='
        let mut p = after_name;
        while p < bytes.len() && bytes[p].is_ascii_whitespace() {
            p += 1;
        }
        if p >= bytes.len() || bytes[p] != b'=' {
            out.push_str(&html[cursor..after_name]);
            cursor = after_name;
            continue;
        }
        p += 1;
        while p < bytes.len() && bytes[p].is_ascii_whitespace() {
            p += 1;
        }
        if p >= bytes.len() {
            out.push_str(&html[cursor..after_name]);
            cursor = after_name;
            continue;
        }

        let end_pos = if bytes[p] == b'"' || bytes[p] == b'\'' {
            let quote = bytes[p];
            p += 1;
            while p < bytes.len() && bytes[p] != quote {
                p += 1;
            }
            if p < bytes.len() {
                p + 1
            } else {
                p
            }
        } else {
            while p < bytes.len()
                && !bytes[p].is_ascii_whitespace()
                && bytes[p] != b'>'
                && bytes[p] != b'/'
            {
                p += 1;
            }
            p
        };

        // Include leading whitespace immediately before the attribute when removing
        let mut strip_start = attr_start;
        while strip_start > cursor && bytes[strip_start - 1].is_ascii_whitespace() {
            // Preserve newlines/indentation; only eat horizontal spaces directly before attr
            if bytes[strip_start - 1] == b'\n' {
                break;
            }
            strip_start -= 1;
        }
        out.push_str(&html[cursor..strip_start]);
        cursor = end_pos;
    }

    out.push_str(&html[cursor..]);
    out
}

/// Strips outer Markdown code fences (e.g. ```` ```html ... ``` ```` or ```` ```json ... ``` ````).
pub fn strip_markdown_code_fences(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(after_open) = trimmed.strip_prefix("```") {
        // Consume optional language tag on the opening fence line
        let after_lang = match after_open.find('\n') {
            Some(nl) => &after_open[nl + 1..],
            None => after_open,
        };
        let without_close = after_lang
            .trim_end()
            .strip_suffix("```")
            .unwrap_or(after_lang);
        return without_close.trim().to_string();
    }
    trimmed.to_string()
}

pub fn remediation_system_instruction() -> String {
    "You are BarrierZero's Principal Accessibility, Localization & Front-End Remediation Engineer.\n\
     Your task is to synthesize a MINIMAL, SURGICAL, COMPLETE self-contained HTML5 document (`<!doctype html> ... </html>`) \
     that resolves every human accessibility, keyboard, responsive physics, contrast, and plain-language barrier detected in the target web app.\n\n\
     MANDATORY REMEDIATION REQUIREMENTS:\n\
     1. KEYBOARD & FOCUS TRAPS: Ensure every modal/dialog uses `role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"...\"`, \
        dismisses reliably on `Escape` by attaching the `Escape` `keydown` dismissal handler on `document` (not only on the modal element) so `Escape` works regardless of which element has focus, \
        provides a visible keyboard-focusable labeled close `<button type=\"button\" aria-label=\"Close ...\">` (with visible `×` or `Close`), \
        cycles focus cleanly inside the open modal without blocking Escape, and restores focus to the trigger control on close.\n\
     2. SEMANTIC INTERACTIVE ROLES & ARIA: Replace clickable non-semantic `<div onclick>` or `<span>` controls with native `<button type=\"button\">` \
        (or add proper `role=\"switch\"`, `aria-checked=\"true|false\"`, `tabindex=\"0\"`, and `Enter`/`Space` keydown activation). \
        For custom toggle/switch controls (such as `.custom-switch` or `[data-switch]`), replace the `<div>` with a native `<button type=\"button\" role=\"switch\" aria-checked=\"true|false\" aria-label=\"...\">` \
        whose button hit box is at least `48px × 44px` (`min-width: 48px; min-height: 44px;`, centering a decorative pill track marked `aria-hidden=\"true\"` inside the button), \
        and update `aria-checked` dynamically whenever toggled by click, `Enter`, or `Space`. \
        Ensure every icon-only button has a clear `aria-label` (or visible text) and mark decorative SVGs `aria-hidden=\"true\"`. \
        Add clear visible `:focus-visible` focus rings on all interactive elements.\n\
     3. COMPACT 360px / 200% ZOOM / +35% LOCALIZATION LAYOUT & OCCLUSION: Eliminate horizontal clipping (`CLIP_X`), vertical clipping (`CLIP_Y`), \
        and sticky-footer/overlay occlusion (`OCCLUDED`). Use `flex-wrap: wrap`, responsive CSS grid (`min-width: 0`), `white-space: normal`, \
        remove rigid `max-width` + `overflow: hidden` truncation on buttons/tabs/pills, ensure ALL interactive touch/click targets (nav tabs, icon buttons, toggle switch buttons, and submit buttons) are at least `44px × 44px` \
        (`min-height: 44px; min-width: 44px`), and add sufficient bottom clearance (or switch sticky/fixed bars to normal flow on compact viewports) so no sticky footer ever covers primary buttons.\n\
     4. WCAG AA CONTRAST & NON-COLOR CUES: Ensure all text, badges, muted labels, and buttons achieve >= 4.5:1 WCAG AA contrast ratio against their backgrounds. \
        Never rely on color alone to communicate urgent/required status — always pair status dots/colors with explicit high-contrast text labels.\n\
     5. PLAIN-LANGUAGE REWRITE: Rewrite dense bureaucratic, legalistic, or institutional jargon into clear, direct, everyday plain language while keeping exact factual meaning, \
        form inputs, and workflows understandable to every resident or worker.\n\
     6. PRESERVE IDENTITY, MULTI-LINE FORMATTING & WORKING INTERACTIVITY: Keep the app's visual brand identity, layout structure, and interactive JavaScript working end-to-end \
        (opening/closing modals, selecting fare cards, toggling switches, submitting forms with visible confirmation inside an `aria-live=\"polite\"` status element). \
        STRICTLY preserve multi-line formatting with real `\\n` line breaks and matching 2-space indentation from `ORIGINAL_HTML`. \
        NEVER minify HTML, CSS, or JavaScript onto a single line, and keep all untouched lines identical so the Unified Git Diff produces clean, minimal, multi-hunk surgical diffs.\n\
     7. NEVER include `data-bz-id`, `data-bz-expanded`, or `<script data-bz-probe>` artifacts in `patched_html`, and NEVER wrap `patched_html` in Markdown fences.\n\
     8. Return ONLY valid JSON conforming strictly to the provided response schema."
        .to_string()
}

pub fn format_remediation_prompt(req: &RemediateRequest, clean_original_html: &str) -> String {
    let mut out = String::with_capacity(clean_original_html.len() + 3072);

    let title = if req.target_title.trim().is_empty() {
        "Target Web Application"
    } else {
        req.target_title.trim()
    };
    let goal = if req.user_goal.trim().is_empty() {
        "Complete the primary task cleanly via keyboard, screen reader, 360px/200% zoom, and +35% text expansion."
    } else {
        req.user_goal.trim()
    };

    let _ = writeln!(out, "REMEDIATION_REQUEST");
    let _ = writeln!(out, "TARGET_TITLE: {title}");
    let _ = writeln!(out, "USER_GOAL: {goal}");
    if let Some(persona) = req.persona_id {
        let _ = writeln!(
            out,
            "PRIMARY_PERSONA: {} ({})",
            persona.as_str(),
            persona.display_name()
        );
    }
    let _ = writeln!(out, "DEEP_REPAIR: {}", req.deep_repair);

    let digest = req.probe.format_compact_digest(title, goal);
    let _ = writeln!(out, "\n=== DETERMINISTIC DOM PHYSICS & A11Y PROBE ===");
    let _ = writeln!(out, "{digest}");

    if let Some(triage) = &req.triage_summary {
        let answers = triage.get("answers").unwrap_or(triage);
        let _ = writeln!(out, "\n=== GEMINI-DECISION-2 CALIBRATED RUBRICS ===");
        if let Some(choice) = answers
            .get("focus_escapability")
            .and_then(|v| v.get("choice"))
            .and_then(Value::as_str)
        {
            let conf = answers
                .get("focus_escapability")
                .and_then(|v| v.get("confidence"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let _ = writeln!(
                out,
                "- focus_escapability: choice={choice} (confidence={conf:.2})"
            );
        }
        for key in [
            "visual_clipping",
            "screen_reader_clarity",
            "plain_language_clarity",
        ] {
            if let Some(score) = answers
                .get(key)
                .and_then(|v| v.get("score"))
                .and_then(Value::as_f64)
            {
                let conf = answers
                    .get(key)
                    .and_then(|v| v.get("confidence"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                let _ = writeln!(out, "- {key}: score={score:.2}/2.00 (confidence={conf:.2})");
            }
        }
    }

    if !req.failed_trace.is_empty() {
        let _ = writeln!(
            out,
            "\n=== FAILED PERSONA TRACE ({} steps) ===",
            req.failed_trace.len().min(MAX_FAILED_TRACE_ITEMS)
        );
        for (idx, step) in req.failed_trace.iter().take(MAX_FAILED_TRACE_ITEMS).enumerate() {
            let step_num = step
                .get("step_index")
                .and_then(Value::as_u64)
                .unwrap_or((idx + 1) as u64);
            let action = step
                .get("action")
                .and_then(Value::as_str)
                .unwrap_or("UNKNOWN");
            let thought = step
                .get("persona_thought")
                .and_then(Value::as_str)
                .unwrap_or("");
            let spoken = step
                .get("spoken_screen_reader")
                .and_then(Value::as_str)
                .unwrap_or("");
            let effect = step
                .get("dom_effect")
                .and_then(Value::as_str)
                .unwrap_or("");
            let barrier = step
                .get("barrier_summary")
                .and_then(Value::as_str)
                .unwrap_or("");

            let _ = writeln!(out, "- Step {step_num} [{action}]: thought=\"{thought}\"");
            if !spoken.is_empty() {
                let _ = writeln!(out, "  screen_reader=\"{spoken}\"");
            }
            if !effect.is_empty() {
                let _ = writeln!(out, "  dom_effect=\"{effect}\"");
            }
            if !barrier.is_empty() {
                let _ = writeln!(out, "  barrier_summary=\"{barrier}\"");
            }
        }
    }

    let _ = writeln!(
        out,
        "\nFORMATTING REQUIREMENT: Preserve multi-line \\n line breaks and matching indentation from ORIGINAL_HTML. Keep untouched lines identical; do NOT minify patched_html onto a single line."
    );
    let _ = writeln!(out, "\n=== ORIGINAL_HTML ===");
    let _ = writeln!(out, "{clean_original_html}");

    out
}

pub fn build_remediation_interaction_request(
    selection: &ModelSelection,
    req: &RemediateRequest,
    clean_original_html: &str,
) -> CreateInteractionRequest {
    // Keep standard and auto-escalated gemini-4-neon runs fast with low thinking;
    // reserve medium thinking strictly for explicit deep_repair: true requests.
    let thinking_level = if req.deep_repair { "medium" } else { "low" };

    CreateInteractionRequest {
        model: selection.model_used.clone(),
        input: build_remediation_input(
            format_remediation_prompt(req, clean_original_html),
            sanitize_screenshot_attachment(req).as_ref(),
        ),
        system_instruction: Some(remediation_system_instruction()),
        previous_interaction_id: None,
        store: None,
        response_mime_type: None,
        response_format: Some(json!({
            "type": "text",
            "mime_type": "application/json",
            "schema": remediate_json_schema()
        })),
        generation_config: Some(json!({
            "thinking_level": thinking_level,
            "temperature": 0.15
        })),
    }
}

pub fn surgical_remediation_system_instruction() -> String {
    remediation_system_instruction()
        .replace(
            "Your task is to synthesize a MINIMAL, SURGICAL, COMPLETE self-contained HTML5 document (`<!doctype html> ... </html>`)",
            "Your task is to synthesize 2 to 14 compact, VERBATIM SEARCH/REPLACE EDITS (`edits`) against `ORIGINAL_HTML`",
        )
        .replace(
            "7. NEVER include `data-bz-id`, `data-bz-expanded`, or `<script data-bz-probe>` artifacts in `patched_html`, and NEVER wrap `patched_html` in Markdown fences.",
            "7. SURGICAL HUNK RULES: Emit ONLY targeted `{ \"search\", \"replace\" }` hunks for CSS, HTML, copy, and JS that need fixes. Copy each `search` VERBATIM from `ORIGINAL_HTML` with unique surrounding lines; never echo untouched sections, never include `data-bz-id`, `data-bz-expanded`, or `<script data-bz-probe>`, and never wrap in Markdown fences.",
        )
}

pub fn format_surgical_remediation_prompt(req: &RemediateRequest, clean_original_html: &str) -> String {
    format_remediation_prompt(req, clean_original_html).replace(
        "FORMATTING REQUIREMENT: Preserve multi-line \\n line breaks and matching indentation from ORIGINAL_HTML. Keep untouched lines identical; do NOT minify patched_html onto a single line.",
        "SURGICAL PATCH REQUIREMENT: Return compact verbatim `edits` (`search` / `replace` hunks) against ORIGINAL_HTML instead of echoing unchanged lines. Preserve multi-line \\n line breaks and 2-space indentation inside each `replace` block.",
    )
}

/// Validates and normalizes an optional client-captured viewport screenshot for multimodal Gemini Vision input.
pub fn sanitize_screenshot_attachment(req: &RemediateRequest) -> Option<(String, String)> {
    let raw = req.screenshot_base64.as_deref()?.trim();
    if raw.is_empty() {
        return None;
    }

    let (inferred_mime, payload) = if let Some(rest) = raw.strip_prefix("data:") {
        let (meta, b64) = rest.split_once(";base64,")?;
        (Some(meta.trim()), b64.trim())
    } else {
        (None, raw)
    };

    let compact: String = payload.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    if compact.len() < 64 || compact.len() > MAX_SCREENSHOT_BASE64_BYTES {
        return None;
    }
    if !compact
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
    {
        return None;
    }

    let raw_mime = req
        .screenshot_mime_type
        .as_deref()
        .or(inferred_mime)
        .unwrap_or("image/jpeg")
        .trim()
        .to_ascii_lowercase();
    let mime = match raw_mime.as_str() {
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/png" => "image/png",
        "image/webp" => "image/webp",
        _ => return None,
    };

    Some((compact, mime.to_string()))
}

pub fn build_remediation_input(prompt: String, screenshot: Option<&(String, String)>) -> Value {
    match screenshot {
        Some((data, mime_type)) => json!([
            {
                "type": "text",
                "text": format!("{prompt}\n\nVISUAL SNAPSHOT ATTACHED: Inspect the attached Before-stage viewport screenshot alongside ORIGINAL_HTML and ProbeSnapshot to catch visual overlap, sticky-footer occlusion, clipping, contrast, and truncation.")
            },
            {
                "type": "image",
                "data": data,
                "mime_type": mime_type
            }
        ]),
        None => Value::String(prompt),
    }
}

pub fn build_surgical_remediation_interaction_request(
    selection: &ModelSelection,
    req: &RemediateRequest,
    clean_original_html: &str,
) -> CreateInteractionRequest {
    let thinking_level = if req.deep_repair { "medium" } else { "low" };
    CreateInteractionRequest {
        model: selection.model_used.clone(),
        input: build_remediation_input(
            format_surgical_remediation_prompt(req, clean_original_html),
            sanitize_screenshot_attachment(req).as_ref(),
        ),
        system_instruction: Some(surgical_remediation_system_instruction()),
        previous_interaction_id: None,
        store: None,
        response_mime_type: None,
        response_format: Some(json!({
            "type": "text",
            "mime_type": "application/json",
            "schema": remediate_edits_json_schema()
        })),
        generation_config: Some(json!({
            "thinking_level": thinking_level,
            "temperature": 0.15
        })),
    }
}

fn line_byte_spans(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut start = 0usize;
    for (idx, b) in text.bytes().enumerate() {
        if b == b'\n' {
            spans.push((start, idx));
            start = idx + 1;
        }
    }
    spans.push((start, text.len()));
    spans
}

fn find_line_window_range(doc: &str, search_lines: &[&str], collapse_ws: bool) -> Option<(usize, usize)> {
    if search_lines.is_empty() { return None; }
    let spans = line_byte_spans(doc);
    if spans.len() < search_lines.len() { return None; }
    let norm = |s: &str| {
        if collapse_ws { s.split_whitespace().collect::<Vec<_>>().join(" ") } else { s.trim().to_string() }
    };
    let doc_norm: Vec<String> = spans.iter().map(|&(s, e)| norm(&doc[s..e])).collect();
    let search_norm: Vec<String> = search_lines.iter().map(|l| norm(l)).collect();
    let win = search_norm.len();
    for i in 0..=doc_norm.len() - win {
        if doc_norm[i..i + win] == search_norm[..] {
            return Some((spans[i].0, spans[i + win - 1].1));
        }
    }
    None
}

pub fn apply_surgical_edits(clean_original_html: &str, edits: &[HtmlEdit]) -> SurgicalApplyOutcome {
    let mut doc = clean_original_html.replace("\r\n", "\n").replace('\r', "\n");
    let mut applied_count = 0usize;
    let mut failed_count = 0usize;

    for edit in edits {
        let search_norm = if edit.search.trim_start().starts_with("```") {
            strip_markdown_code_fences(&edit.search)
        } else {
            edit.search.replace("\r\n", "\n").replace('\r', "\n")
        };
        let replace_norm = if edit.replace.trim_start().starts_with("```") {
            strip_markdown_code_fences(&edit.replace)
        } else {
            edit.replace.replace("\r\n", "\n").replace('\r', "\n")
        };
        if search_norm.trim().is_empty() {
            failed_count += 1;
            continue;
        }
        if let Some(pos) = doc.find(&search_norm) {
            let at_line_start = pos == 0 || doc.as_bytes()[pos - 1] == b'\n';
            let end_pos = pos + search_norm.len();
            let at_line_end = end_pos == doc.len() || doc.as_bytes()[end_pos] == b'\n';
            if at_line_start && at_line_end {
                doc.replace_range(pos..end_pos, &replace_norm);
                applied_count += 1;
                continue;
            }
        }
        let s_trim = search_norm.strip_suffix('\n').unwrap_or(&search_norm);
        let r_trim = replace_norm.strip_suffix('\n').unwrap_or(&replace_norm);
        let s_lines: Vec<&str> = s_trim.split('\n').collect();
        if let Some((start, end)) = find_line_window_range(&doc, &s_lines, false)
            .or_else(|| find_line_window_range(&doc, &s_lines, true))
        {
            doc.replace_range(start..end, r_trim);
            applied_count += 1;
            continue;
        }
        if let Some(pos) = doc.find(&search_norm) {
            doc.replace_range(pos..pos + search_norm.len(), &replace_norm);
            applied_count += 1;
            continue;
        }
        failed_count += 1;
    }

    SurgicalApplyOutcome {
        patched_html: strip_probe_artifacts(&doc),
        applied_count,
        failed_count,
        total_count: edits.len(),
    }
}

/// If `html` contains no raw `\n` newline characters but contains literal `\n` (or `\r\n`)
/// escape sequences (for example when a model double-escapes newlines inside a JSON string),
/// restores real `\n` line breaks while leaving `\n` escapes inside `<script>` JS string
/// literals untouched so JavaScript syntax remains valid.
pub fn unescape_literal_newlines_if_collapsed(html: &str) -> String {
    if html.contains('\n') || (!html.contains("\\n") && !html.contains("\\r\\n")) {
        return html.to_string();
    }

    let bytes = html.as_bytes();
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len());
    let mut i = 0_usize;
    let mut in_script = false;
    let mut js_quote: Option<u8> = None;

    while i < bytes.len() {
        if !in_script {
            if lower[i..].starts_with("<script") {
                let after = i + 7;
                if after < bytes.len()
                    && matches!(bytes[after], b' ' | b'\t' | b'\r' | b'\n' | b'>')
                {
                    if let Some(rel_end) = html[i..].find('>') {
                        let tag_end = i + rel_end + 1;
                        out.push_str(&html[i..tag_end]);
                        i = tag_end;
                        in_script = true;
                        js_quote = None;
                        continue;
                    }
                }
            }

            if html[i..].starts_with("\\r\\n") {
                out.push('\n');
                i += 4;
                continue;
            }
            if html[i..].starts_with("\\n") {
                out.push('\n');
                i += 2;
                continue;
            }

            let ch = html[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        } else {
            if js_quote.is_none() && lower[i..].starts_with("</script") {
                in_script = false;
                let ch = html[i..].chars().next().unwrap();
                out.push(ch);
                i += ch.len_utf8();
                continue;
            }

            if let Some(q) = js_quote {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    out.push('\\');
                    let next_ch = html[i + 1..].chars().next().unwrap();
                    out.push(next_ch);
                    i += 1 + next_ch.len_utf8();
                    continue;
                }
                if bytes[i] == q {
                    js_quote = None;
                }
                let ch = html[i..].chars().next().unwrap();
                out.push(ch);
                i += ch.len_utf8();
            } else {
                if matches!(bytes[i], b'\'' | b'"' | b'`') {
                    js_quote = Some(bytes[i]);
                    out.push(bytes[i] as char);
                    i += 1;
                    continue;
                }
                if html[i..].starts_with("\\r\\n") {
                    out.push('\n');
                    i += 4;
                    continue;
                }
                if html[i..].starts_with("\\n") {
                    out.push('\n');
                    i += 2;
                    continue;
                }
                let ch = html[i..].chars().next().unwrap();
                out.push(ch);
                i += ch.len_utf8();
            }
        }
    }

    out
}

fn count_lines(text: &str) -> usize {
    if text.is_empty() {
        0
    } else {
        text.split('\n').count()
    }
}

/// Returns `true` when `patched_html` collapsed to strictly below 35% of `original_html`'s
/// line count, indicating single-line or aggressive JSON minification.
pub fn should_pretty_format_html(original_html: &str, patched_html: &str) -> bool {
    let orig_lines = count_lines(original_html);
    let patched_lines = count_lines(patched_html);
    orig_lines > 0 && patched_lines.saturating_mul(100) < orig_lines.saturating_mul(35)
}

/// Restores multi-line layout on `patched_html` if the model emitted double-escaped literal `\n`
/// sequences or minified the output below 35% of `original_html`'s line count.
pub fn ensure_multiline_patched_html(clean_original_html: &str, patched_html: &str) -> String {
    let unescaped = unescape_literal_newlines_if_collapsed(patched_html);
    if should_pretty_format_html(clean_original_html, &unescaped) {
        format_html_css_multiline(&unescaped)
    } else {
        unescaped
    }
}

#[derive(Debug)]
enum HtmlToken {
    Doctype(String),
    Comment(String),
    RawBlock {
        open_tag: String,
        tag_name: String,
        body: String,
        close_tag: String,
    },
    OpenTag {
        raw: String,
        name: String,
        self_closing: bool,
    },
    CloseTag {
        raw: String,
        name: String,
    },
    Text(String),
}

fn is_void_html_tag(tag_lower: &str) -> bool {
    matches!(
        tag_lower,
        "area"
            | "base"
            | "br"
            | "col"
            | "embed"
            | "hr"
            | "img"
            | "input"
            | "link"
            | "meta"
            | "param"
            | "source"
            | "track"
            | "wbr"
    )
}

fn is_raw_content_tag(tag_lower: &str) -> bool {
    matches!(tag_lower, "style" | "script" | "pre" | "textarea")
}

fn find_tag_close(html: &str, start: usize) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut i = start;
    let mut quote: Option<u8> = None;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == q {
                quote = None;
            }
        } else if b == b'"' || b == b'\'' {
            quote = Some(b);
        } else if b == b'>' {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn extract_tag_name(raw_tag: &str) -> String {
    let inner = raw_tag
        .trim_start_matches('<')
        .trim_start_matches('/')
        .trim_start();
    inner
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == ':' || *c == '_')
        .collect::<String>()
        .to_ascii_lowercase()
}

fn tokenize_html(html: &str) -> Vec<HtmlToken> {
    let mut tokens = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut i = 0_usize;

    while i < html.len() {
        if html.as_bytes()[i] == b'<' {
            if html[i..].starts_with("<!--") {
                let end = html[i + 4..]
                    .find("-->")
                    .map(|p| i + 4 + p + 3)
                    .unwrap_or(html.len());
                tokens.push(HtmlToken::Comment(html[i..end].to_string()));
                i = end;
                continue;
            }

            if lower[i..].starts_with("<!doctype") {
                let end = find_tag_close(html, i).map(|p| p + 1).unwrap_or(html.len());
                tokens.push(HtmlToken::Doctype(html[i..end].to_string()));
                i = end;
                continue;
            }

            if html[i..].starts_with("</") {
                if let Some(close_idx) = find_tag_close(html, i) {
                    let raw = html[i..=close_idx].to_string();
                    let name = extract_tag_name(&raw);
                    tokens.push(HtmlToken::CloseTag { raw, name });
                    i = close_idx + 1;
                    continue;
                }
            } else if let Some(close_idx) = find_tag_close(html, i) {
                let raw = html[i..=close_idx].to_string();
                let name = extract_tag_name(&raw);
                if !name.is_empty() {
                    let self_closing = raw.trim_end().ends_with("/>") || is_void_html_tag(&name);
                    if !self_closing && is_raw_content_tag(&name) {
                        let close_pat = format!("</{name}");
                        let body_start = close_idx + 1;
                        if let Some(rel_close) = lower[body_start..].find(&close_pat) {
                            let close_tag_start = body_start + rel_close;
                            let close_tag_end = find_tag_close(html, close_tag_start)
                                .map(|p| p + 1)
                                .unwrap_or(html.len());
                            tokens.push(HtmlToken::RawBlock {
                                open_tag: raw,
                                tag_name: name,
                                body: html[body_start..close_tag_start].to_string(),
                                close_tag: html[close_tag_start..close_tag_end].to_string(),
                            });
                            i = close_tag_end;
                            continue;
                        }
                    }

                    tokens.push(HtmlToken::OpenTag {
                        raw,
                        name,
                        self_closing,
                    });
                    i = close_idx + 1;
                    continue;
                }
            }
        }

        // Plain text until the next '<'
        let step = html[i..]
            .chars()
            .next()
            .map(char::len_utf8)
            .unwrap_or(1);
        let next_lt = html[i + step..]
            .find('<')
            .map(|p| i + step + p)
            .unwrap_or(html.len());
        tokens.push(HtmlToken::Text(html[i..next_lt].to_string()));
        i = next_lt;
    }

    tokens
}

fn collapse_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prev_ws = false;
    for ch in text.trim().chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    out
}

fn push_indent(out: &mut String, spaces: usize) {
    for _ in 0..spaces {
        out.push(' ');
    }
}

/// Deterministically pretty-formats CSS blocks (`<style>...</style>`) into clean,
/// 2-space indented multi-line rules while preserving strings, comments, `@media` nesting,
/// and semicolons inside `url(...)` parentheses.
fn format_css_block(css: &str, base_indent: usize) -> String {
    let mut out = String::with_capacity(css.len() + 256);
    let bytes = css.as_bytes();
    let mut i = 0_usize;
    let mut depth = 0_usize;
    let mut paren_depth = 0_usize;
    let mut quote: Option<u8> = None;
    let mut buf = String::new();

    while i < bytes.len() {
        if let Some(q) = quote {
            if bytes[i] == b'\\' && i + 1 < bytes.len() {
                buf.push('\\');
                let next_ch = css[i + 1..].chars().next().unwrap();
                buf.push(next_ch);
                i += 1 + next_ch.len_utf8();
                continue;
            }
            if bytes[i] == q {
                quote = None;
            }
            let ch = css[i..].chars().next().unwrap();
            buf.push(ch);
            i += ch.len_utf8();
            continue;
        }

        // Preserve CSS comments cleanly on their own indented line
        if css[i..].starts_with("/*") {
            let trimmed_buf = collapse_whitespace(&buf);
            if !trimmed_buf.is_empty() {
                push_indent(&mut out, base_indent + depth * 2);
                out.push_str(&trimmed_buf);
                out.push('\n');
                buf.clear();
            }
            let end = css[i + 2..]
                .find("*/")
                .map(|p| i + 2 + p + 2)
                .unwrap_or(css.len());
            push_indent(&mut out, base_indent + depth * 2);
            out.push_str(css[i..end].trim());
            out.push('\n');
            i = end;
            continue;
        }

        let b = bytes[i];
        if b == b'"' || b == b'\'' {
            quote = Some(b);
            buf.push(b as char);
            i += 1;
            continue;
        }
        if b == b'(' {
            paren_depth += 1;
            buf.push('(');
            i += 1;
            continue;
        }
        if b == b')' {
            paren_depth = paren_depth.saturating_sub(1);
            buf.push(')');
            i += 1;
            continue;
        }

        if paren_depth == 0 && b == b'{' {
            let selector = collapse_whitespace(&buf);
            buf.clear();
            push_indent(&mut out, base_indent + depth * 2);
            if !selector.is_empty() {
                out.push_str(&selector);
                out.push(' ');
            }
            out.push_str("{\n");
            depth += 1;
            i += 1;
            continue;
        }

        if paren_depth == 0 && b == b';' {
            let decl = collapse_whitespace(&buf);
            buf.clear();
            if !decl.is_empty() {
                push_indent(&mut out, base_indent + depth * 2);
                out.push_str(&decl);
                out.push_str(";\n");
            }
            i += 1;
            continue;
        }

        if paren_depth == 0 && b == b'}' {
            let trailing = collapse_whitespace(&buf);
            buf.clear();
            if !trailing.is_empty() {
                push_indent(&mut out, base_indent + depth * 2);
                out.push_str(&trailing);
                out.push('\n');
            }
            depth = depth.saturating_sub(1);
            push_indent(&mut out, base_indent + depth * 2);
            out.push_str("}\n");
            i += 1;
            continue;
        }

        let ch = css[i..].chars().next().unwrap();
        buf.push(ch);
        i += ch.len_utf8();
    }

    let rem = collapse_whitespace(&buf);
    if !rem.is_empty() {
        push_indent(&mut out, base_indent + depth * 2);
        out.push_str(&rem);
        out.push('\n');
    }

    out.trim_end_matches('\n').to_string()
}

fn prev_non_ws_byte(bytes: &[u8], idx: usize) -> Option<u8> {
    let mut j = idx;
    while j > 0 {
        j -= 1;
        if !bytes[j].is_ascii_whitespace() {
            return Some(bytes[j]);
        }
    }
    None
}

fn can_start_js_regex(bytes: &[u8], slash_idx: usize) -> bool {
    match prev_non_ws_byte(bytes, slash_idx) {
        None => true,
        Some(b) => matches!(
            b,
            b'=' | b'(' | b',' | b':' | b'[' | b'!' | b'&' | b'|' | b'?' | b'{' | b'}' | b';'
        ),
    }
}

/// Deterministically formats inline `<script>` blocks onto multiple lines without breaking
/// JS string literals, template literals, comments, regexes, or `for (...)` headers.
fn format_js_block(js: &str, base_indent: usize) -> String {
    let trimmed = js.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    // If script is already nicely multi-line, preserve its structure with normalized indentation
    if trimmed.lines().count() >= 3 {
        let min_ws = trimmed
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| l.len() - l.trim_start().len())
            .min()
            .unwrap_or(0);
        let mut out = String::with_capacity(trimmed.len() + 64);
        for line in trimmed.lines() {
            if line.trim().is_empty() {
                out.push('\n');
            } else {
                let stripped = if line.len() >= min_ws {
                    &line[min_ws..]
                } else {
                    line.trim_start()
                };
                push_indent(&mut out, base_indent);
                out.push_str(stripped.trim_end());
                out.push('\n');
            }
        }
        return out.trim_end_matches('\n').to_string();
    }

    let bytes = trimmed.as_bytes();
    let mut out = String::with_capacity(trimmed.len() + 128);
    let mut i = 0_usize;
    let mut brace_depth = 0_usize;
    let mut paren_depth = 0_usize;
    let mut line_start = true;
    let mut quote: Option<u8> = None;

    while i < bytes.len() {
        if let Some(q) = quote {
            if bytes[i] == b'\\' && i + 1 < bytes.len() {
                out.push('\\');
                let next_ch = trimmed[i + 1..].chars().next().unwrap();
                out.push(next_ch);
                i += 1 + next_ch.len_utf8();
                continue;
            }
            if bytes[i] == q {
                quote = None;
            }
            let ch = trimmed[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }

        // Skip leading whitespace at line starts
        if line_start && bytes[i].is_ascii_whitespace() {
            i += 1;
            continue;
        }

        // Single-line comment
        if trimmed[i..].starts_with("//") {
            if line_start {
                push_indent(&mut out, base_indent + brace_depth * 2);
            }
            let end = trimmed[i..]
                .find('\n')
                .map(|p| i + p)
                .unwrap_or(trimmed.len());
            out.push_str(trimmed[i..end].trim_end());
            out.push('\n');
            line_start = true;
            i = if end < trimmed.len() { end + 1 } else { end };
            continue;
        }

        // Block comment
        if trimmed[i..].starts_with("/*") {
            if line_start {
                push_indent(&mut out, base_indent + brace_depth * 2);
                line_start = false;
            }
            let end = trimmed[i + 2..]
                .find("*/")
                .map(|p| i + 2 + p + 2)
                .unwrap_or(trimmed.len());
            out.push_str(&trimmed[i..end]);
            i = end;
            continue;
        }

        // Regex literal
        if bytes[i] == b'/' && can_start_js_regex(bytes, i) {
            if line_start {
                push_indent(&mut out, base_indent + brace_depth * 2);
                line_start = false;
            }
            out.push('/');
            i += 1;
            let mut in_class = false;
            while i < bytes.len() {
                let b = bytes[i];
                if b == b'\\' && i + 1 < bytes.len() {
                    out.push('\\');
                    let next_ch = trimmed[i + 1..].chars().next().unwrap();
                    out.push(next_ch);
                    i += 1 + next_ch.len_utf8();
                    continue;
                }
                if b == b'[' {
                    in_class = true;
                } else if b == b']' {
                    in_class = false;
                } else if b == b'/' && !in_class {
                    out.push('/');
                    i += 1;
                    break;
                }
                let ch = trimmed[i..].chars().next().unwrap();
                out.push(ch);
                i += ch.len_utf8();
            }
            continue;
        }

        let b = bytes[i];
        if matches!(b, b'\'' | b'"' | b'`') {
            if line_start {
                push_indent(&mut out, base_indent + brace_depth * 2);
                line_start = false;
            }
            quote = Some(b);
            out.push(b as char);
            i += 1;
            continue;
        }

        if b == b'(' {
            if line_start {
                push_indent(&mut out, base_indent + brace_depth * 2);
                line_start = false;
            }
            paren_depth += 1;
            out.push('(');
            i += 1;
            continue;
        }
        if b == b')' {
            paren_depth = paren_depth.saturating_sub(1);
            out.push(')');
            i += 1;
            continue;
        }

        if paren_depth == 0 && b == b'{' {
            if line_start {
                push_indent(&mut out, base_indent + brace_depth * 2);
            }
            out.push_str("{\n");
            brace_depth += 1;
            line_start = true;
            i += 1;
            continue;
        }

        if paren_depth == 0 && b == b'}' {
            if !line_start {
                while out.ends_with(' ') || out.ends_with('\t') {
                    out.pop();
                }
                out.push('\n');
            }
            brace_depth = brace_depth.saturating_sub(1);
            push_indent(&mut out, base_indent + brace_depth * 2);
            out.push('}');
            i += 1;
            // Peek next non-whitespace char: keep `});`, `},`, `};` on the same line
            let mut look = i;
            while look < bytes.len() && bytes[look].is_ascii_whitespace() {
                look += 1;
            }
            if look < bytes.len() && matches!(bytes[look], b';' | b',' | b')') {
                line_start = false;
            } else {
                out.push('\n');
                line_start = true;
            }
            continue;
        }

        if paren_depth == 0 && b == b';' {
            if line_start {
                push_indent(&mut out, base_indent + brace_depth * 2);
            }
            out.push_str(";\n");
            line_start = true;
            i += 1;
            continue;
        }

        if line_start {
            push_indent(&mut out, base_indent + brace_depth * 2);
            line_start = false;
        }
        let ch = trimmed[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out.trim_end_matches('\n').to_string()
}

/// Deterministic Rust HTML/CSS/JS multi-line pretty-formatter fallback.
/// Produces clean 2-space indented HTML5 with `<style>` CSS rules and `<script>` blocks
/// expanded onto readable lines so unified diffs remain surgical and multi-hunk.
pub fn format_html_css_multiline(html: &str) -> String {
    let normalized = html.replace("\r\n", "\n").replace('\r', "\n");
    let tokens = tokenize_html(&normalized);
    let mut lines: Vec<String> = Vec::with_capacity(tokens.len());
    let mut indent = 0_usize;
    let mut idx = 0_usize;

    while idx < tokens.len() {
        match &tokens[idx] {
            HtmlToken::Doctype(raw) => {
                lines.push(raw.trim().to_string());
                idx += 1;
            }
            HtmlToken::Comment(raw) => {
                let mut line = String::new();
                push_indent(&mut line, indent);
                line.push_str(raw.trim());
                lines.push(line);
                idx += 1;
            }
            HtmlToken::RawBlock {
                open_tag,
                tag_name,
                body,
                close_tag,
            } => {
                if tag_name == "pre" || tag_name == "textarea" {
                    let mut line = String::new();
                    push_indent(&mut line, indent);
                    line.push_str(open_tag.trim());
                    line.push_str(body);
                    line.push_str(close_tag.trim());
                    lines.push(line);
                } else {
                    let mut open_line = String::new();
                    push_indent(&mut open_line, indent);
                    open_line.push_str(open_tag.trim());
                    lines.push(open_line);

                    let formatted_body = if tag_name == "style" {
                        format_css_block(body, indent + 2)
                    } else {
                        format_js_block(body, indent + 2)
                    };
                    if !formatted_body.is_empty() {
                        for b_line in formatted_body.split('\n') {
                            lines.push(b_line.to_string());
                        }
                    }

                    let mut close_line = String::new();
                    push_indent(&mut close_line, indent);
                    close_line.push_str(close_tag.trim());
                    lines.push(close_line);
                }
                idx += 1;
            }
            HtmlToken::OpenTag {
                raw,
                name,
                self_closing,
            } => {
                // Keep leaf elements (`<tag>text</tag>` or `<tag></tag>`) compact on one line
                if !self_closing {
                    if let Some(HtmlToken::CloseTag {
                        raw: close_raw,
                        name: close_name,
                    }) = tokens.get(idx + 1)
                    {
                        if close_name == name {
                            let mut line = String::new();
                            push_indent(&mut line, indent);
                            line.push_str(raw.trim());
                            line.push_str(close_raw.trim());
                            lines.push(line);
                            idx += 2;
                            continue;
                        }
                    }

                    if let (
                        Some(HtmlToken::Text(text)),
                        Some(HtmlToken::CloseTag {
                            raw: close_raw,
                            name: close_name,
                        }),
                    ) = (tokens.get(idx + 1), tokens.get(idx + 2))
                    {
                        if close_name == name {
                            let compact = collapse_whitespace(text);
                            let mut line = String::new();
                            push_indent(&mut line, indent);
                            line.push_str(raw.trim());
                            line.push_str(&compact);
                            line.push_str(close_raw.trim());
                            lines.push(line);
                            idx += 3;
                            continue;
                        }
                    }
                }

                let mut line = String::new();
                push_indent(&mut line, indent);
                line.push_str(raw.trim());
                lines.push(line);

                // Root <html> does not add extra indentation before <head> / <body>
                if !self_closing && name != "html" {
                    indent += 2;
                }
                idx += 1;
            }
            HtmlToken::CloseTag { raw, name } => {
                if name != "html" {
                    indent = indent.saturating_sub(2);
                }
                let mut line = String::new();
                push_indent(&mut line, indent);
                line.push_str(raw.trim());
                lines.push(line);
                idx += 1;
            }
            HtmlToken::Text(text) => {
                let compact = collapse_whitespace(text);
                if !compact.is_empty() {
                    let mut line = String::new();
                    push_indent(&mut line, indent);
                    line.push_str(&compact);
                    lines.push(line);
                }
                idx += 1;
            }
        }
    }

    lines.join("\n")
}

#[derive(Clone, Debug)]
pub struct ParsedRemediationOutput {
    pub patched_html: String,
    pub change_summary: String,
    pub fixes_applied: Vec<String>,
}

pub fn parse_remediation_model_output(
    raw_text: &str,
) -> Result<ParsedRemediationOutput, GeminiError> {
    let cleaned_json = strip_markdown_code_fences(raw_text);
    let parsed: RawRemediationOutput = serde_json::from_str(&cleaned_json)
        .map_err(|e| GeminiError::Decode(format!("Remediation JSON parse failed: {e}")))?;

    let unfenced_html = strip_markdown_code_fences(&parsed.patched_html);
    let unescaped_html = unescape_literal_newlines_if_collapsed(&unfenced_html);
    let clean_html = strip_probe_artifacts(&unescaped_html);

    if clean_html.is_empty() || !clean_html.contains('<') || !clean_html.contains('>') {
        return Err(GeminiError::Decode(
            "Model returned empty or non-HTML patched_html".to_string(),
        ));
    }

    let change_summary = {
        let s = parsed.change_summary.trim();
        if s.is_empty() {
            "Applied surgical accessibility, responsive layout, contrast, and plain-language fixes."
                .to_string()
        } else {
            s.chars().take(500).collect()
        }
    };

    let fixes_applied: Vec<String> = parsed
        .fixes_applied
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(12)
        .collect();

    Ok(ParsedRemediationOutput {
        patched_html: clean_html,
        change_summary,
        fixes_applied,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DiffOp<'a> {
    Equal(&'a str),
    Delete(&'a str),
    Insert(&'a str),
}

/// Computes a standard Unified Git Diff (`--- a/target.html`, `+++ b/target.html`, `@@ ... @@`)
/// along with exact line additions, deletions, and hunk statistics.
pub fn compute_unified_diff(original: &str, patched: &str) -> (String, DiffStats) {
    let norm_old = original.replace("\r\n", "\n").replace('\r', "\n");
    let norm_new = patched.replace("\r\n", "\n").replace('\r', "\n");

    let old_lines: Vec<&str> = split_lines_preserving_empty(&norm_old);
    let new_lines: Vec<&str> = split_lines_preserving_empty(&norm_new);

    if old_lines == new_lines {
        return (String::new(), DiffStats::default());
    }

    let ops = diff_lines(&old_lines, &new_lines);
    format_unified_hunks(&ops, "a/target.html", "b/target.html", DIFF_CONTEXT_LINES)
}

fn split_lines_preserving_empty(text: &str) -> Vec<&str> {
    if text.is_empty() {
        return Vec::new();
    }
    text.split('\n').collect()
}

fn diff_lines<'a>(old: &[&'a str], new: &[&'a str]) -> Vec<DiffOp<'a>> {
    // 1. Trim common prefix and suffix to keep the DP matrix compact and fast.
    let mut prefix = 0;
    while prefix < old.len() && prefix < new.len() && old[prefix] == new[prefix] {
        prefix += 1;
    }

    let mut suffix = 0;
    while suffix < (old.len() - prefix)
        && suffix < (new.len() - prefix)
        && old[old.len() - 1 - suffix] == new[new.len() - 1 - suffix]
    {
        suffix += 1;
    }

    let old_mid = &old[prefix..old.len() - suffix];
    let new_mid = &new[prefix..new.len() - suffix];

    let mut ops = Vec::with_capacity(old.len() + new.len());
    for &line in &old[..prefix] {
        ops.push(DiffOp::Equal(line));
    }

    if old_mid.is_empty() {
        for &line in new_mid {
            ops.push(DiffOp::Insert(line));
        }
    } else if new_mid.is_empty() {
        for &line in old_mid {
            ops.push(DiffOp::Delete(line));
        }
    } else if old_mid.len().saturating_mul(new_mid.len()) > MAX_LCS_CELLS {
        // Bounded-memory fallback for very large unrelated documents
        for &line in old_mid {
            ops.push(DiffOp::Delete(line));
        }
        for &line in new_mid {
            ops.push(DiffOp::Insert(line));
        }
    } else {
        // Exact bottom-up LCS DP over the trimmed middle slice
        let m = old_mid.len();
        let n = new_mid.len();
        let stride = n + 1;
        let mut dp = vec![0_u32; (m + 1) * stride];

        for i in (0..m).rev() {
            let row = i * stride;
            let next_row = (i + 1) * stride;
            for j in (0..n).rev() {
                dp[row + j] = if old_mid[i] == new_mid[j] {
                    dp[next_row + j + 1] + 1
                } else {
                    dp[next_row + j].max(dp[row + j + 1])
                };
            }
        }

        let mut i = 0;
        let mut j = 0;
        while i < m && j < n {
            if old_mid[i] == new_mid[j] {
                ops.push(DiffOp::Equal(old_mid[i]));
                i += 1;
                j += 1;
            } else if dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)] {
                ops.push(DiffOp::Delete(old_mid[i]));
                i += 1;
            } else {
                ops.push(DiffOp::Insert(new_mid[j]));
                j += 1;
            }
        }
        while i < m {
            ops.push(DiffOp::Delete(old_mid[i]));
            i += 1;
        }
        while j < n {
            ops.push(DiffOp::Insert(new_mid[j]));
            j += 1;
        }
    }

    for &line in &old[old.len() - suffix..] {
        ops.push(DiffOp::Equal(line));
    }

    ops
}

fn format_unified_hunks(
    ops: &[DiffOp<'_>],
    old_label: &str,
    new_label: &str,
    context: usize,
) -> (String, DiffStats) {
    // Annotate each op with 1-based (old_line, new_line) coordinates before consuming it
    let mut coords: Vec<(usize, usize)> = Vec::with_capacity(ops.len());
    let mut old_ln = 1_usize;
    let mut new_ln = 1_usize;
    let mut change_indices = Vec::new();

    for (idx, op) in ops.iter().enumerate() {
        coords.push((old_ln, new_ln));
        match op {
            DiffOp::Equal(_) => {
                old_ln += 1;
                new_ln += 1;
            }
            DiffOp::Delete(_) => {
                old_ln += 1;
                change_indices.push(idx);
            }
            DiffOp::Insert(_) => {
                new_ln += 1;
                change_indices.push(idx);
            }
        }
    }

    if change_indices.is_empty() {
        return (String::new(), DiffStats::default());
    }

    // Group changes into merged hunks with `context` surrounding lines
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for idx in change_indices {
        let start = idx.saturating_sub(context);
        let end = (idx + context + 1).min(ops.len());
        if let Some(last) = ranges.last_mut() {
            if start <= last.1 {
                last.1 = last.1.max(end);
                continue;
            }
        }
        ranges.push((start, end));
    }

    let mut out = String::with_capacity(2048);
    let _ = writeln!(out, "--- {old_label}");
    let _ = writeln!(out, "+++ {new_label}");

    let mut stats = DiffStats::default();

    for (start, end) in ranges {
        let slice = &ops[start..end];
        let mut old_count = 0_usize;
        let mut new_count = 0_usize;
        for op in slice {
            match op {
                DiffOp::Equal(_) => {
                    old_count += 1;
                    new_count += 1;
                }
                DiffOp::Delete(_) => {
                    old_count += 1;
                    stats.deletions += 1;
                }
                DiffOp::Insert(_) => {
                    new_count += 1;
                    stats.additions += 1;
                }
            }
        }

        let (mut old_start, mut new_start) = coords[start];
        if old_count == 0 {
            old_start = old_start.saturating_sub(1);
        }
        if new_count == 0 {
            new_start = new_start.saturating_sub(1);
        }

        let _ = writeln!(
            out,
            "@@ -{},{} +{},{} @@",
            old_start, old_count, new_start, new_count
        );
        stats.hunks += 1;

        for op in slice {
            match op {
                DiffOp::Equal(line) => {
                    let _ = writeln!(out, " {line}");
                }
                DiffOp::Delete(line) => {
                    let _ = writeln!(out, "-{line}");
                }
                DiffOp::Insert(line) => {
                    let _ = writeln!(out, "+{line}");
                }
            }
        }
    }

    (out, stats)
}

pub async fn run_remediation(
    gemini: &GeminiClient,
    reasoning_model: &str,
    escalation_model: &str,
    req: &RemediateRequest,
) -> Result<RemediateResponse, GeminiError> {
    let clean_original_html = strip_probe_artifacts(&req.original_html);
    if let Err(message) = validate_remediate_html_size(&clean_original_html) {
        return Err(GeminiError::HttpStatus {
            status: 413,
            message,
        });
    }
    let selection = select_remediation_model_with_trace(
        reasoning_model,
        escalation_model,
        req.deep_repair,
        req.triage_summary.as_ref(),
        &req.failed_trace,
    );

    let mut vision_used = sanitize_screenshot_attachment(req).is_some();
    let started = Instant::now();
    let mut surgical_req =
        build_surgical_remediation_interaction_request(&selection, req, &clean_original_html);
    let primary_resp = match gemini.create_interaction(&surgical_req).await {
        Ok(resp) => resp,
        Err(GeminiError::HttpStatus { status: 400, .. }) if vision_used => {
            vision_used = false;
            surgical_req.input =
                Value::String(format_surgical_remediation_prompt(req, &clean_original_html));
            gemini.create_interaction(&surgical_req).await?
        }
        Err(err) => return Err(err),
    };

    if let Some(raw_text) = primary_resp.extract_text() {
        let cleaned_json = strip_markdown_code_fences(&raw_text);
        if let Ok(raw_out) = serde_json::from_str::<RawRemediationOutput>(&cleaned_json) {
            if !raw_out.edits.is_empty() {
                let outcome = apply_surgical_edits(&clean_original_html, &raw_out.edits);
                let is_large = clean_original_html.len() > FULL_REWRITE_FALLBACK_MAX_BYTES;
                let all_ok = outcome.failed_count == 0 && outcome.applied_count > 0;
                let large_ok = is_large && outcome.applied_count > 0 && outcome.applied_count * 5 >= outcome.total_count * 3;
                let html_ok = outcome.patched_html.contains('<') && outcome.patched_html.contains('>') && outcome.patched_html != clean_original_html;
                if (all_ok || large_ok) && html_ok {
                    let change_summary = {
                        let s = raw_out.change_summary.trim();
                        if s.is_empty() {
                            "Applied surgical accessibility, responsive layout, contrast, and plain-language fixes.".to_string()
                        } else {
                            s.chars().take(500).collect()
                        }
                    };
                    let fixes_applied: Vec<String> = raw_out.fixes_applied.into_iter()
                        .map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).take(12).collect();
                    let (unified_diff, diff_stats) = compute_unified_diff(&clean_original_html, &outcome.patched_html);
                    return Ok(RemediateResponse {
                        model_used: selection.model_used,
                        escalated: selection.escalated,
                        escalation_reason: selection.escalation_reason,
                        latency_ms: started.elapsed().as_millis() as u64,
                        patched_html: outcome.patched_html,
                        change_summary,
                        fixes_applied,
                        unified_diff,
                        diff_stats,
                        patch_strategy: Some("surgical_hunks".to_string()),
                        edits_applied: Some(outcome.applied_count),
                        vision_used: Some(vision_used),
                        usage: primary_resp.usage.unwrap_or_default(),
                    });
                }
            } else if !raw_out.patched_html.trim().is_empty() {
                let parsed = parse_remediation_model_output(&raw_text)?;
                let patched_html = ensure_multiline_patched_html(&clean_original_html, &parsed.patched_html);
                let (unified_diff, diff_stats) = compute_unified_diff(&clean_original_html, &patched_html);
                return Ok(RemediateResponse {
                    model_used: selection.model_used,
                    escalated: selection.escalated,
                    escalation_reason: selection.escalation_reason,
                    latency_ms: started.elapsed().as_millis() as u64,
                    patched_html,
                    change_summary: parsed.change_summary,
                    fixes_applied: parsed.fixes_applied,
                    unified_diff,
                    diff_stats,
                    patch_strategy: Some("full_rewrite".to_string()),
                    edits_applied: None,
                    vision_used: Some(vision_used),
                    usage: primary_resp.usage.unwrap_or_default(),
                });
            }
        }
    }

    if clean_original_html.len() > FULL_REWRITE_FALLBACK_MAX_BYTES {
        return Err(GeminiError::Decode(
            "Surgical patch hunks did not cleanly match this large (>128 KB) document.".to_string(),
        ));
    }

    let mut fallback_req = build_remediation_interaction_request(&selection, req, &clean_original_html);
    if !vision_used {
        fallback_req.input = Value::String(format_remediation_prompt(req, &clean_original_html));
    }
    let fallback_resp = gemini.create_interaction(&fallback_req).await?;
    let latency_ms = started.elapsed().as_millis() as u64;
    let raw_text = fallback_resp.extract_text().ok_or(GeminiError::EmptyOutput("remediation json"))?;
    let parsed = parse_remediation_model_output(&raw_text)?;
    let patched_html = ensure_multiline_patched_html(&clean_original_html, &parsed.patched_html);
    let (unified_diff, diff_stats) = compute_unified_diff(&clean_original_html, &patched_html);

    Ok(RemediateResponse {
        model_used: selection.model_used,
        escalated: selection.escalated,
        escalation_reason: selection.escalation_reason,
        latency_ms,
        patched_html,
        change_summary: parsed.change_summary,
        fixes_applied: parsed.fixes_applied,
        unified_diff,
        diff_stats,
        patch_strategy: Some("full_rewrite_fallback".to_string()),
        edits_applied: None,
        vision_used: Some(vision_used),
        usage: fallback_resp.usage.unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_probe_scripts_and_bz_attributes_cleanly() {
        let dirty = "<!doctype html>\r\n<html>\r\n<body>\r\n  <button data-bz-id=\"bz-4\" class=\"cta\" data-bz-expanded='true'>Submit</button>\r\n<script data-bz-probe=\"runtime\">\nwindow.__BZ__ = true;\n</script>\r\n</body>\r\n</html>";
        let clean = strip_probe_artifacts(dirty);
        assert!(!clean.contains("data-bz-id"));
        assert!(!clean.contains("data-bz-expanded"));
        assert!(!clean.contains("data-bz-probe"));
        assert!(!clean.contains("window.__BZ__"));
        assert!(clean.contains("<button class=\"cta\">Submit</button>"));
        assert!(!clean.contains('\r'));
    }

    #[test]
    fn strips_outer_markdown_code_fences() {
        let fenced_html = "```html\n<!doctype html>\n<html><body><main>OK</main></body></html>\n```";
        assert_eq!(
            strip_markdown_code_fences(fenced_html),
            "<!doctype html>\n<html><body><main>OK</main></body></html>"
        );

        let fenced_json = "```json\n{\"patched_html\":\"<html></html>\"}\n```";
        assert_eq!(
            strip_markdown_code_fences(fenced_json),
            "{\"patched_html\":\"<html></html>\"}"
        );
    }

    #[test]
    fn escalates_to_gemini_4_neon_on_compound_trap_or_deep_repair() {
        let compound_triage = json!({
            "answers": {
                "focus_escapability": { "choice": "trapped", "confidence": 0.96 },
                "visual_clipping": { "score": 1.65, "confidence": 0.80 },
                "screen_reader_clarity": { "score": 1.82, "confidence": 0.91 },
                "plain_language_clarity": { "score": 1.20, "confidence": 0.70 }
            }
        });
        let escalated = select_remediation_model(
            "gemini-helium",
            "gemini-4-neon",
            false,
            Some(&compound_triage),
        );
        assert!(escalated.escalated);
        assert_eq!(escalated.model_used, "gemini-4-neon");
        assert!(escalated.escalation_reason.is_some());

        // Single severe score + trapped stays on gemini-helium unless deep_repair=true
        let mild_triage = json!({
            "focus_escapability": { "choice": "trapped", "confidence": 0.90 },
            "visual_clipping": { "score": 0.40 },
            "screen_reader_clarity": { "score": 1.75 },
            "plain_language_clarity": { "score": 0.90 }
        });
        let standard = select_remediation_model(
            "gemini-helium",
            "gemini-4-neon",
            false,
            Some(&mild_triage),
        );
        assert!(!standard.escalated);
        assert_eq!(standard.model_used, "gemini-helium");

        // Explicit deep_repair escalates regardless of triage
        let forced = select_remediation_model("gemini-helium", "gemini-4-neon", true, None);
        assert!(forced.escalated);
        assert_eq!(forced.model_used, "gemini-4-neon");

        // Persona BLOCKED + >=2 severe rubrics escalates even when initial triage was escapable
        let escapable_severe = json!({
            "answers": {
                "focus_escapability": { "choice": "escapable" },
                "visual_clipping": { "score": 1.6 },
                "screen_reader_clarity": { "score": 1.9 },
                "plain_language_clarity": { "score": 1.7 }
            }
        });
        let blocked_trace = vec![json!({ "step_index": 2, "action": "BLOCKED" })];
        let blocked_escalated = select_remediation_model_with_trace(
            "gemini-helium",
            "gemini-4-neon",
            false,
            Some(&escapable_severe),
            &blocked_trace,
        );
        assert!(blocked_escalated.escalated);
        assert_eq!(blocked_escalated.model_used, "gemini-4-neon");
    }

    #[test]
    fn sets_thinking_level_low_for_standard_and_auto_escalated_and_medium_only_for_deep_repair() {
        let base_req = RemediateRequest {
            screenshot_base64: None,
            screenshot_mime_type: None,
            original_html: "<!doctype html><html><body><button>Go</button></body></html>"
                .to_string(),
            target_title: "Civic Portal".to_string(),
            user_goal: "Submit form".to_string(),
            persona_id: Some(PersonaId::Maya),
            deep_repair: false,
            probe: ProbeSnapshot::default(),
            triage_summary: None,
            failed_trace: vec![],
        };

        let standard_sel = ModelSelection {
            model_used: "gemini-helium".to_string(),
            escalated: false,
            escalation_reason: None,
        };
        let standard_built =
            build_remediation_interaction_request(&standard_sel, &base_req, &base_req.original_html);
        assert_eq!(
            standard_built.generation_config.as_ref().unwrap()["thinking_level"],
            "low"
        );

        let auto_escalated_sel = ModelSelection {
            model_used: "gemini-4-neon".to_string(),
            escalated: true,
            escalation_reason: Some("Compound barrier".to_string()),
        };
        let auto_escalated_built = build_remediation_interaction_request(
            &auto_escalated_sel,
            &base_req,
            &base_req.original_html,
        );
        assert_eq!(auto_escalated_built.model, "gemini-4-neon");
        assert_eq!(
            auto_escalated_built.generation_config.as_ref().unwrap()["thinking_level"],
            "low"
        );

        let deep_req = RemediateRequest {
            screenshot_base64: None,
            screenshot_mime_type: None,
            deep_repair: true,
            ..base_req
        };
        let deep_built = build_remediation_interaction_request(
            &auto_escalated_sel,
            &deep_req,
            &deep_req.original_html,
        );
        assert_eq!(deep_built.model, "gemini-4-neon");
        assert_eq!(
            deep_built.generation_config.as_ref().unwrap()["thinking_level"],
            "medium"
        );
    }

    #[test]
    fn computes_valid_unified_git_diff_with_hunks_and_stats() {
        let before = "\
<!doctype html>
<html>
<body>
  <div class=\"card\" onclick=\"pick()\">Select Pass</div>
  <button class=\"close-btn\">×</button>
  <p>Pursuant to Ordinance 42-B, remit attested affidavit.</p>
</body>
</html>";

        let after = "\
<!doctype html>
<html>
<body>
  <button type=\"button\" class=\"card\" onclick=\"pick()\">Select Pass</button>
  <button type=\"button\" class=\"close-btn\" aria-label=\"Close dialog\">×</button>
  <p>Upload your utility bill to apply for heating support.</p>
</body>
</html>";

        let (diff, stats) = compute_unified_diff(before, after);
        assert!(diff.starts_with("--- a/target.html\n+++ b/target.html\n"));
        assert!(diff.contains("@@ -1,8 +1,8 @@"));
        assert!(diff.contains("-  <div class=\"card\" onclick=\"pick()\">Select Pass</div>"));
        assert!(diff.contains("+  <button type=\"button\" class=\"card\" onclick=\"pick()\">Select Pass</button>"));
        assert_eq!(stats.additions, 3);
        assert_eq!(stats.deletions, 3);
        assert_eq!(stats.hunks, 1);

        let (empty_diff, empty_stats) = compute_unified_diff(before, before);
        assert!(empty_diff.is_empty());
        assert_eq!(empty_stats, DiffStats::default());
    }

    #[test]
    fn schema_uses_only_scalar_and_string_array_types() {
        let schema = remediate_json_schema();
        assert_eq!(schema["type"], "object");
        assert_eq!(schema["properties"]["patched_html"]["type"], "string");
        assert_eq!(schema["properties"]["change_summary"]["type"], "string");
        assert_eq!(schema["properties"]["fixes_applied"]["type"], "array");
        assert_eq!(
            schema["properties"]["fixes_applied"]["items"]["type"],
            "string"
        );
    }

    #[test]
    fn prompt_and_schema_explicitly_require_multiline_preservation() {
        let schema = remediate_json_schema();
        let desc = schema["properties"]["patched_html"]["description"]
            .as_str()
            .expect("patched_html description");
        assert!(desc.contains("multi-line"));
        assert!(desc.contains("\\n"));
        assert!(desc.contains("indentation"));

        let sys = remediation_system_instruction();
        assert!(sys.contains("multi-line"));
        assert!(sys.contains("indentation"));
        assert!(sys.contains("NEVER minify"));
        assert!(sys.contains("on `document` (not only on the modal element)"));
    }

    #[test]
    fn unescapes_literal_newlines_when_no_raw_newlines_exist_preserving_js_strings() {
        let double_escaped = "<!doctype html>\\n<html lang=\"en\">\\n<head>\\n  <title>Demo</title>\\n</head>\\n<body>\\n  <button type=\"button\">Submit</button>\\n  <script>\\n    const label = \"Line 1\\nLine 2\";\\n    console.log(label);\\n  </script>\\n</body>\\n</html>";
        let restored = unescape_literal_newlines_if_collapsed(double_escaped);

        assert!(restored.lines().count() >= 12);
        assert!(restored.contains("<!doctype html>\n<html lang=\"en\">\n"));
        // JS string literal escape must stay intact inside quotes!
        assert!(restored.contains("const label = \"Line 1\\nLine 2\";"));

        // Already multi-line HTML must not be altered
        let already_multiline = "<!doctype html>\n<html>\n<body>\n  <script>const x = \"a\\nb\";</script>\n</body>\n</html>";
        assert_eq!(
            unescape_literal_newlines_if_collapsed(already_multiline),
            already_multiline
        );
    }

    #[test]
    fn pretty_formatter_fallback_expands_collapsed_html_and_css_below_35_percent() {
        let original = "\
<!doctype html>
<html lang=\"en\">
<head>
  <meta charset=\"utf-8\" />
  <title>Portal</title>
  <style>
    body {
      margin: 0;
      color: #0f172a;
    }
    .cta {
      min-height: 32px;
      background: #1d4ed8;
    }
    @media (max-width: 420px) {
      .cta {
        width: 100%;
      }
    }
  </style>
</head>
<body>
  <header>
    <h1>Housing Portal</h1>
    <button type=\"button\" id=\"help\">?</button>
  </header>
  <main>
    <p>Submit your request.</p>
    <button type=\"button\" class=\"cta\">Apply</button>
  </main>
</body>
</html>";

        let minified = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\" /><title>Portal</title><style>body{margin:0;color:#0f172a;background:url(data:image/svg+xml;utf8,<svg/>);}.cta{min-height:44px;background:#1d4ed8;}@media (max-width: 420px){.cta{width:100%;}}</style></head><body><header><h1>Housing Portal</h1><button type=\"button\" id=\"help\" aria-label=\"Open help\">?</button></header><main><p>Submit your request.</p><button type=\"button\" class=\"cta\">Apply</button></main></body></html>";

        assert!(should_pretty_format_html(original, minified));
        let formatted = ensure_multiline_patched_html(original, minified);
        assert!(formatted.lines().count() >= 24);
        assert!(formatted.contains("  <style>\n"));
        assert!(formatted.contains("    .cta {\n"));
        assert!(formatted.contains("      min-height:44px;\n"));
        assert!(formatted.contains("    @media (max-width: 420px) {\n"));
        // Semicolon inside url(data:...) must NOT split the CSS declaration
        assert!(formatted.contains("background:url(data:image/svg+xml;utf8,<svg/>);"));
        assert!(formatted.contains("    <button type=\"button\" id=\"help\" aria-label=\"Open help\">?</button>"));

        // Non-collapsed patch (>= 35% line count) must be preserved verbatim
        assert!(!should_pretty_format_html(original, &formatted));
        assert_eq!(ensure_multiline_patched_html(original, &formatted), formatted);
    }

    #[test]
    fn produces_multi_hunk_surgical_diff_for_multiline_double_escaped_and_minified_patches() {
        let original = "\
<!doctype html>
<html lang=\"en\">
<head>
  <meta charset=\"utf-8\" />
  <title>Civic Portal</title>
  <style>
    body {
      margin: 0;
      font-family: sans-serif;
      background: #f4f6f9;
      color: #0f172a;
    }
    .cta {
      min-height: 32px;
      padding: 8px 12px;
      background: #1d4ed8;
      color: #ffffff;
    }
    .muted {
      color: #94a3b8;
      font-size: 0.8rem;
    }
  </style>
</head>
<body>
  <header>
    <h1>Municipal Utility Support</h1>
    <button type=\"button\" id=\"help-btn\">?</button>
  </header>
  <main>
    <section class=\"intro\">
      <p>Enter your account details below.</p>
      <label for=\"acct\">Account Number</label>
      <input type=\"text\" id=\"acct\" value=\"UTL-100\" />
    </section>
    <section class=\"terms\">
      <p>Review your eligibility tier before applying.</p>
      <p>Support is available for all qualifying households.</p>
      <p>Processing takes up to five business days.</p>
    </section>
    <div class=\"footer-bar\">
      <span class=\"muted\">Pending attestation</span>
      <button type=\"button\" class=\"cta\" id=\"submit-btn\">Remit Adjudication</button>
    </div>
  </main>
</body>
</html>";

        // Case 1: Model returns double-escaped literal `\\n` across two separated regions
        let patched_multiline = original
            .replace("min-height: 32px;", "min-height: 44px;")
            .replace(
                "<button type=\"button\" id=\"help-btn\">?</button>",
                "<button type=\"button\" id=\"help-btn\" aria-label=\"Open help\">?</button>",
            )
            .replace("Remit Adjudication", "Submit Application");
        let double_escaped = patched_multiline.replace('\n', "\\n");
        let restored = ensure_multiline_patched_html(original, &double_escaped);
        let (diff_escaped, stats_escaped) = compute_unified_diff(original, &restored);
        assert!(diff_escaped.starts_with("--- a/target.html\n+++ b/target.html\n"));
        assert!(
            stats_escaped.hunks >= 3,
            "expected >= 3 surgical hunks, got {}:\n{diff_escaped}",
            stats_escaped.hunks
        );
        assert_eq!(stats_escaped.additions, 3);
        assert_eq!(stats_escaped.deletions, 3);

        // Case 2: Model minifies the entire patched document onto a single line (< 35% lines)
        let minified_one_line: String = patched_multiline
            .lines()
            .map(str::trim)
            .collect::<Vec<_>>()
            .join("");
        assert_eq!(count_lines(&minified_one_line), 1);
        assert!(should_pretty_format_html(original, &minified_one_line));

        let formatted_fallback = ensure_multiline_patched_html(original, &minified_one_line);
        let (diff_minified, stats_minified) = compute_unified_diff(original, &formatted_fallback);
        assert!(diff_minified.starts_with("--- a/target.html\n+++ b/target.html\n"));
        assert!(
            stats_minified.hunks >= 3,
            "expected multi-hunk surgical diff after pretty-formatter fallback, got {}:\n{diff_minified}",
            stats_minified.hunks
        );
        assert!(stats_minified.additions < 10);
        assert!(stats_minified.deletions < 10);
        assert!(diff_minified.contains("-      min-height: 32px;"));
        assert!(diff_minified.contains("+      min-height: 44px;"));
        assert!(diff_minified.contains("+    <button type=\"button\" id=\"help-btn\" aria-label=\"Open help\">?</button>"));
        assert!(diff_minified.contains("+      <button type=\"button\" class=\"cta\" id=\"submit-btn\">Submit Application</button>"));
    }

    #[test]
    fn pretty_formatter_fallback_produces_multi_hunk_diff_on_builtin_target() {
        let targets = crate::targets::builtin_targets();
        let civic = targets
            .iter()
            .find(|t| t.id == "civic-permit")
            .expect("civic-permit builtin target");

        let patched_multiline = civic
            .html
            .replace("max-width: 192px;", "min-height: 44px;")
            .replace(
                "id=\"open-help-modal\">",
                "id=\"open-help-modal\" aria-label=\"Open help dialog\">",
            )
            .replace("Submit Provisional Relief Adjudication", "Submit Application");

        // Simulate aggressive single-line JSON minification on real target HTML
        let collapsed: String = patched_multiline
            .lines()
            .map(str::trim)
            .collect::<Vec<_>>()
            .join(" ");

        assert!(should_pretty_format_html(&civic.html, &collapsed));
        let formatted = ensure_multiline_patched_html(&civic.html, &collapsed);
        assert!(formatted.lines().count() > 100);
        let (diff, stats) = compute_unified_diff(&civic.html, &formatted);
        assert!(
            stats.hunks >= 2,
            "expected multi-hunk diff on real civic-permit target, got {} hunks",
            stats.hunks
        );
        assert!(diff.contains("--- a/target.html\n+++ b/target.html\n"));
    }

    #[test]
    fn enforces_256_kb_surgical_remediation_size_cap() {
        assert_eq!(MAX_REMEDIATE_HTML_BYTES, 256 * 1024);
        assert!(validate_remediate_html_size(&"a".repeat(MAX_REMEDIATE_HTML_BYTES)).is_ok());
        let err = validate_remediate_html_size(&"a".repeat(MAX_REMEDIATE_HTML_BYTES + 1024))
            .expect_err("should reject > 256 KB");
        assert!(err.contains("257.0 KB"));
        assert!(err.contains("256 KB live surgical remediation limit"));
        assert!(err.contains("URL / HTML"));
    }

    #[test]
    fn surgical_edits_schema_and_three_tier_matcher_preserve_untouched_lines() {
        let schema = remediate_edits_json_schema();
        assert_eq!(schema["properties"]["edits"]["type"], "array");
        let original = "<!doctype html>\n<html lang=\"en\">\n<head>\n  <style>\n    .cta { max-width: 120px; overflow: hidden; }\n  </style>\n</head>\n<body>\n  <header>Civic Portal</header>\n  <nav aria-label=\"Primary\">\n    <a href=\"#form\">Housing Form</a>\n  </nav>\n  <main>\n    <p>Resident utility support.</p>\n    <button class=\"icon-close\">×</button>\n    <button class=\"cta\">Submit</button>\n  </main>\n</body>\n</html>";
        let edits = vec![
            HtmlEdit {
                search: "    <button class=\"icon-close\">×</button>".to_string(),
                replace: "    <button type=\"button\" class=\"icon-close\" aria-label=\"Close dialog\">×</button>".to_string(),
            },
            HtmlEdit {
                search: ".cta { max-width: 120px; overflow: hidden; }".to_string(),
                replace: "    .cta { min-height: 44px; min-width: 44px; white-space: normal; }".to_string(),
            },
        ];
        let outcome = apply_surgical_edits(original, &edits);
        assert_eq!(outcome.applied_count, 2);
        assert_eq!(outcome.failed_count, 0);
        assert!(outcome.patched_html.contains("aria-label=\"Close dialog\""));
        assert!(outcome.patched_html.contains("<header>Civic Portal</header>"));
        assert!(!outcome.patched_html.contains("        .cta"));
        let (_, stats) = compute_unified_diff(original, &outcome.patched_html);
        assert_eq!(stats.hunks, 2);
    }

    #[test]
    fn multimodal_screenshot_attachment_builds_image_content_array_and_rejects_oversized() {
        let valid_b64 = "A".repeat(128);
        let req = RemediateRequest {
            screenshot_base64: Some(format!("data:image/jpeg;base64,{valid_b64}")),
            screenshot_mime_type: Some("image/jpeg".to_string()),
            original_html: "<!doctype html><html><body><button>X</button></body></html>".to_string(),
            target_title: "Demo".to_string(),
            user_goal: "Submit".to_string(),
            persona_id: Some(PersonaId::Maya),
            deep_repair: false,
            probe: ProbeSnapshot::default(),
            triage_summary: None,
            failed_trace: vec![],
        };

        let attached = sanitize_screenshot_attachment(&req).expect("valid jpeg attachment");
        assert_eq!(attached.1, "image/jpeg");
        assert_eq!(attached.0.len(), 128);

        let selection = ModelSelection {
            model_used: "gemini-4-neon".to_string(),
            escalated: true,
            escalation_reason: None,
        };
        let built = build_surgical_remediation_interaction_request(&selection, &req, &req.original_html);
        let arr = built.input.as_array().expect("multimodal content array");
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["type"], "text");
        assert!(arr[0]["text"].as_str().unwrap().contains("VISUAL SNAPSHOT ATTACHED"));
        assert_eq!(arr[1]["type"], "image");
        assert_eq!(arr[1]["mime_type"], "image/jpeg");
        assert_eq!(arr[1]["data"], valid_b64);

        // Oversized screenshot is safely ignored (falls back to text-only String input)
        let mut oversized = req.clone();
        oversized.screenshot_base64 = Some("A".repeat(MAX_SCREENSHOT_BASE64_BYTES + 16));
        assert!(sanitize_screenshot_attachment(&oversized).is_none());
        let text_only = build_surgical_remediation_interaction_request(&selection, &oversized, &oversized.original_html);
        assert!(text_only.input.is_string());
    }
}