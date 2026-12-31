use crate::{
    gemini::{CreateInteractionRequest, GeminiClient, GeminiError, TokenUsage},
    persona::PersonaId,
    probe::ProbeSnapshot,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::fmt::Write as _;
use std::time::Instant;

const DIFF_CONTEXT_LINES: usize = 3;
const MAX_LCS_CELLS: usize = 2_000_000;
const MAX_FAILED_TRACE_ITEMS: usize = 10;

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

#[derive(Debug, Deserialize)]
struct RawRemediationOutput {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    patched_html: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    change_summary: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    fixes_applied: Vec<String>,
}

/// Evaluates whether remediation should run on `gemini-helium` or automatically escalate
/// to `gemini-4-neon` per `SPEC.md`:
/// - `deep_repair: true` explicitly requested, OR
/// - `focus_escapability == "trapped"` AND at least 2 severe rubric scores (`>= 1.5`) co-occur.
pub fn select_remediation_model(
    reasoning_model: &str,
    escalation_model: &str,
    deep_repair: bool,
    triage_summary: Option<&Value>,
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

        if focus_trapped {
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
                return ModelSelection {
                    model_used: escalation_model.to_string(),
                    escalated: true,
                    escalation_reason: Some(format!(
                        "Compound barrier detected: focus_escapability=trapped with {} severe rubrics ({}) >= 1.5.",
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
                "description": "Complete, self-contained HTML5 document (<!doctype html> ... </html>) with surgical accessibility, responsive layout, contrast, ARIA, and plain-language fixes applied. Do not wrap in Markdown code fences."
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
        dismisses reliably on `Escape`, provides a visible keyboard-focusable labeled close `<button type=\"button\" aria-label=\"Close ...\">` (with visible `×` or `Close`), \
        cycles focus cleanly inside the open modal without blocking Escape, and restores focus to the trigger control on close.\n\
     2. SEMANTIC INTERACTIVE ROLES & ARIA: Replace clickable non-semantic `<div onclick>` or `<span>` controls with native `<button type=\"button\">` \
        (or add proper `role=\"switch\"`, `aria-checked=\"true|false\"`, `tabindex=\"0\"`, and `Enter`/`Space` keydown activation). \
        Ensure every icon-only button has a clear `aria-label` (or visible text) and mark decorative SVGs `aria-hidden=\"true\"`. \
        Add clear visible `:focus-visible` focus rings on all interactive elements.\n\
     3. COMPACT 360px / 200% ZOOM / +35% LOCALIZATION LAYOUT & OCCLUSION: Eliminate horizontal clipping (`CLIP_X`), vertical clipping (`CLIP_Y`), \
        and sticky-footer/overlay occlusion (`OCCLUDED`). Use `flex-wrap: wrap`, responsive CSS grid (`min-width: 0`), `white-space: normal`, \
        remove rigid `max-width` + `overflow: hidden` truncation on buttons/tabs/pills, ensure all primary interactive touch/click targets are at least `44px × 44px` \
        (`min-height: 44px; min-width: 44px`), and add sufficient bottom clearance (or switch sticky/fixed bars to normal flow on compact viewports) so no sticky footer ever covers primary buttons.\n\
     4. WCAG AA CONTRAST & NON-COLOR CUES: Ensure all text, badges, muted labels, and buttons achieve >= 4.5:1 WCAG AA contrast ratio against their backgrounds. \
        Never rely on color alone to communicate urgent/required status — always pair status dots/colors with explicit high-contrast text labels.\n\
     5. PLAIN-LANGUAGE REWRITE: Rewrite dense bureaucratic, legalistic, or institutional jargon into clear, direct, everyday plain language while keeping exact factual meaning, \
        form inputs, and workflows understandable to every resident or worker.\n\
     6. PRESERVE IDENTITY & WORKING INTERACTIVITY: Keep the app's visual brand identity, layout structure, and interactive JavaScript working end-to-end \
        (opening/closing modals, selecting fare cards, toggling switches, submitting forms with visible confirmation inside an `aria-live=\"polite\"` status element). \
        Keep edits clean and surgical so the Unified Git Diff is concise and human-reviewable.\n\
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

    let _ = writeln!(out, "\n=== ORIGINAL_HTML ===");
    let _ = writeln!(out, "{clean_original_html}");

    out
}

pub fn build_remediation_interaction_request(
    selection: &ModelSelection,
    req: &RemediateRequest,
    clean_original_html: &str,
) -> CreateInteractionRequest {
    let thinking_level = if selection.escalated { "medium" } else { "low" };

    CreateInteractionRequest {
        model: selection.model_used.clone(),
        input: Value::String(format_remediation_prompt(req, clean_original_html)),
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
    let clean_html = strip_probe_artifacts(&unfenced_html);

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
    let selection = select_remediation_model(
        reasoning_model,
        escalation_model,
        req.deep_repair,
        req.triage_summary.as_ref(),
    );

    let interaction_req =
        build_remediation_interaction_request(&selection, req, &clean_original_html);

    let started = Instant::now();
    let resp = gemini.create_interaction(&interaction_req).await?;
    let latency_ms = started.elapsed().as_millis() as u64;

    let raw_text = resp
        .extract_text()
        .ok_or(GeminiError::EmptyOutput("remediation json"))?;

    let parsed = parse_remediation_model_output(&raw_text)?;
    let (unified_diff, diff_stats) =
        compute_unified_diff(&clean_original_html, &parsed.patched_html);

    Ok(RemediateResponse {
        model_used: selection.model_used,
        escalated: selection.escalated,
        escalation_reason: selection.escalation_reason,
        latency_ms,
        patched_html: parsed.patched_html,
        change_summary: parsed.change_summary,
        fixes_applied: parsed.fixes_applied,
        unified_diff,
        diff_stats,
        usage: resp.usage.unwrap_or_default(),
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
}
