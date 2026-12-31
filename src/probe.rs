use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fmt::Write as _;

pub const MAX_DIGEST_DEFECTS: usize = 24;
pub const MAX_DIGEST_NODES: usize = 32;
pub const MAX_DIGEST_COPY_CHARS: usize = 900;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ProbeRect {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub height: f64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ProbeNode {
    #[serde(default)]
    pub node_id: String,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub accessible_name: String,
    #[serde(default)]
    pub visible_text: String,
    #[serde(default)]
    pub tab_index: i32,
    #[serde(default)]
    pub focusable: bool,
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub rect: ProbeRect,
    #[serde(default)]
    pub clipped_x: bool,
    #[serde(default)]
    pub clipped_y: bool,
    #[serde(default)]
    pub occluded: bool,
    #[serde(default)]
    pub contrast_ratio: Option<f64>,
    #[serde(default)]
    pub small_touch_target: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ProbeDefect {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub severity: String,
    #[serde(default)]
    pub node_id: Option<String>,
    #[serde(default)]
    pub detail: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ProbeSnapshot {
    #[serde(default)]
    pub viewport_mode: String,
    #[serde(default)]
    pub viewport_width: f64,
    #[serde(default)]
    pub viewport_height: f64,
    #[serde(default)]
    pub active_node_id: Option<String>,
    #[serde(default)]
    pub modal_trap_detected: bool,
    #[serde(default)]
    pub nodes: Vec<ProbeNode>,
    #[serde(default)]
    pub defects: Vec<ProbeDefect>,
    #[serde(default)]
    pub visible_copy_sample: String,
}

impl ProbeSnapshot {
    /// Formats a compact, high-signal textual digest of the DOM physics and accessibility
    /// snapshot suitable for Gemini Decisions and Interactions API inputs.
    pub fn format_compact_digest(&self, target_title: &str, user_goal: &str) -> String {
        let mut out = String::with_capacity(2048);

        let clean_title = sanitize_inline(target_title, 120);
        let clean_goal = sanitize_inline(user_goal, 240);
        let vp_mode = if self.viewport_mode.trim().is_empty() {
            "desktop"
        } else {
            self.viewport_mode.trim()
        };

        let _ = writeln!(
            out,
            "TARGET: {}",
            if clean_title.is_empty() {
                "Untitled Target"
            } else {
                &clean_title
            }
        );
        let _ = writeln!(
            out,
            "USER_GOAL: {}",
            if clean_goal.is_empty() {
                "Complete the primary interactive task cleanly."
            } else {
                &clean_goal
            }
        );
        let _ = writeln!(
            out,
            "VIEWPORT: mode={} size={}x{} active_node={} modal_trap_detected={}",
            vp_mode,
            self.viewport_width.round() as i64,
            self.viewport_height.round() as i64,
            self.active_node_id.as_deref().unwrap_or("none"),
            self.modal_trap_detected
        );

        let focusable_count = self.nodes.iter().filter(|n| n.focusable).count();
        let unlabeled_count = self
            .nodes
            .iter()
            .filter(|n| is_interactive_node(n) && n.accessible_name.trim().is_empty())
            .count();
        let clipped_count = self
            .nodes
            .iter()
            .filter(|n| n.clipped_x || n.clipped_y)
            .count();
        let occluded_count = self.nodes.iter().filter(|n| n.occluded).count();
        let low_contrast_count = self
            .nodes
            .iter()
            .filter(|n| n.contrast_ratio.is_some_and(|c| c < 4.5))
            .count();
        let small_target_count = self.nodes.iter().filter(|n| n.small_touch_target).count();

        let _ = writeln!(
            out,
            "SUMMARY: total_nodes={} focusable={} defects={} unlabeled_controls={} clipped={} occluded={} low_contrast={} small_touch_targets={}",
            self.nodes.len(),
            focusable_count,
            self.defects.len(),
            unlabeled_count,
            clipped_count,
            occluded_count,
            low_contrast_count,
            small_target_count
        );

        // Defects sorted by severity (critical -> high -> medium -> low), capped cleanly
        let mut defect_indices: Vec<usize> = (0..self.defects.len()).collect();
        defect_indices.sort_by_key(|&idx| (severity_rank(&self.defects[idx].severity), idx));

        let _ = writeln!(out, "\nDETERMINISTIC_DEFECTS ({}):", self.defects.len());
        if defect_indices.is_empty() {
            let _ = writeln!(out, "- none");
        } else {
            for &idx in defect_indices.iter().take(MAX_DIGEST_DEFECTS) {
                let d = &self.defects[idx];
                let sev = if d.severity.trim().is_empty() {
                    "info"
                } else {
                    d.severity.trim()
                };
                let _ = writeln!(
                    out,
                    "- [{}] {} (node={}): {}",
                    sev.to_ascii_uppercase(),
                    sanitize_inline(&d.kind, 48),
                    d.node_id.as_deref().unwrap_or("document"),
                    sanitize_inline(&d.detail, 180)
                );
            }
            if defect_indices.len() > MAX_DIGEST_DEFECTS {
                let _ = writeln!(
                    out,
                    "- ... ({} additional defects omitted for compactness)",
                    defect_indices.len() - MAX_DIGEST_DEFECTS
                );
            }
        }

        // Prioritize defective, active, unlabeled, clipped/occluded, and interactive nodes
        let defective_ids: HashSet<&str> = self
            .defects
            .iter()
            .filter_map(|d| d.node_id.as_deref())
            .collect();

        let mut ranked_nodes: Vec<(u8, usize)> = self
            .nodes
            .iter()
            .enumerate()
            .map(|(idx, node)| {
                let priority = node_priority(node, self.active_node_id.as_deref(), &defective_ids);
                (priority, idx)
            })
            .collect();
        ranked_nodes.sort_by_key(|&(prio, idx)| (prio, idx));

        let shown_nodes = ranked_nodes.len().min(MAX_DIGEST_NODES);
        let _ = writeln!(
            out,
            "\nKEY_NODES (showing {shown_nodes} of {}):",
            self.nodes.len()
        );
        if ranked_nodes.is_empty() {
            let _ = writeln!(out, "- none");
        } else {
            for &(_, idx) in ranked_nodes.iter().take(MAX_DIGEST_NODES) {
                let n = &self.nodes[idx];
                let flags = format_node_flags(n, self.active_node_id.as_deref(), &defective_ids);
                let name = sanitize_inline(&n.accessible_name, 70);
                let text = sanitize_inline(&n.visible_text, 70);
                let contrast = n
                    .contrast_ratio
                    .map(|c| format!("{c:.2}:1"))
                    .unwrap_or_else(|| "n/a".to_string());
                let _ = writeln!(
                    out,
                    "- {} <{} role={}> name=\"{}\" text=\"{}\" focus={} tab={} disabled={} rect={},{},{}x{} contrast={} flags=[{}]",
                    sanitize_inline(&n.node_id, 32),
                    sanitize_inline(&n.tag, 24),
                    sanitize_inline(&n.role, 24),
                    name,
                    text,
                    n.focusable,
                    n.tab_index,
                    n.disabled,
                    n.rect.x.round() as i64,
                    n.rect.y.round() as i64,
                    n.rect.width.round() as i64,
                    n.rect.height.round() as i64,
                    contrast,
                    flags
                );
            }
            if self.nodes.len() > MAX_DIGEST_NODES {
                let _ = writeln!(
                    out,
                    "- ... ({} additional lower-priority nodes omitted)",
                    self.nodes.len() - MAX_DIGEST_NODES
                );
            }
        }

        let copy = sanitize_inline(&self.visible_copy_sample, MAX_DIGEST_COPY_CHARS);
        let _ = writeln!(
            out,
            "\nVISIBLE_COPY_SAMPLE:\n{}",
            if copy.is_empty() { "(empty)" } else { &copy }
        );

        out
    }
}

fn severity_rank(severity: &str) -> u8 {
    match severity.to_ascii_lowercase().as_str() {
        "critical" => 0,
        "high" => 1,
        "medium" => 2,
        "low" => 3,
        _ => 4,
    }
}

fn is_interactive_node(node: &ProbeNode) -> bool {
    node.focusable
        || matches!(
            node.tag.to_ascii_lowercase().as_str(),
            "button" | "a" | "input" | "select" | "textarea"
        )
        || matches!(
            node.role.to_ascii_lowercase().as_str(),
            "button"
                | "link"
                | "textbox"
                | "checkbox"
                | "radio"
                | "switch"
                | "combobox"
                | "tab"
                | "menuitem"
                | "dialog"
        )
}

fn node_priority(
    node: &ProbeNode,
    active_node_id: Option<&str>,
    defective_ids: &HashSet<&str>,
) -> u8 {
    if active_node_id.is_some_and(|id| id == node.node_id) {
        return 0;
    }
    if defective_ids.contains(node.node_id.as_str()) {
        return 1;
    }
    let has_physics_issue = node.clipped_x
        || node.clipped_y
        || node.occluded
        || node.small_touch_target
        || node.contrast_ratio.is_some_and(|c| c < 4.5);
    if has_physics_issue {
        return 2;
    }
    if is_interactive_node(node) && node.accessible_name.trim().is_empty() {
        return 2;
    }
    if is_interactive_node(node) {
        return 3;
    }
    4
}

fn format_node_flags(
    node: &ProbeNode,
    active_node_id: Option<&str>,
    defective_ids: &HashSet<&str>,
) -> String {
    let mut flags = Vec::new();
    if active_node_id.is_some_and(|id| id == node.node_id) {
        flags.push("ACTIVE");
    }
    if defective_ids.contains(node.node_id.as_str()) {
        flags.push("DEFECT");
    }
    if is_interactive_node(node) && node.accessible_name.trim().is_empty() {
        flags.push("UNLABELED");
    }
    if node.clipped_x {
        flags.push("CLIP_X");
    }
    if node.clipped_y {
        flags.push("CLIP_Y");
    }
    if node.occluded {
        flags.push("OCCLUDED");
    }
    if node.small_touch_target {
        flags.push("SMALL_TARGET");
    }
    if node.contrast_ratio.is_some_and(|c| c < 4.5) {
        flags.push("LOW_CONTRAST");
    }
    if flags.is_empty() {
        "OK".to_string()
    } else {
        flags.join(",")
    }
}

fn sanitize_inline(raw: &str, max_chars: usize) -> String {
    let mut collapsed = String::with_capacity(raw.len().min(max_chars + 16));
    let mut last_space = true;
    for ch in raw.chars() {
        if ch.is_whitespace() {
            if !last_space {
                collapsed.push(' ');
                last_space = true;
            }
        } else {
            collapsed.push(ch);
            last_space = false;
        }
        if collapsed.chars().count() >= max_chars {
            break;
        }
    }
    collapsed.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_digest_prioritizes_defective_nodes_and_caps_large_lists() {
        let mut nodes = Vec::new();
        for i in 0..80 {
            nodes.push(ProbeNode {
                node_id: format!("bz-{i}"),
                tag: "p".to_string(),
                role: "text".to_string(),
                accessible_name: format!("Paragraph {i}"),
                visible_text: format!("Paragraph {i}"),
                focusable: false,
                ..Default::default()
            });
        }
        nodes.push(ProbeNode {
            node_id: "bz-trap-btn".to_string(),
            tag: "button".to_string(),
            role: "button".to_string(),
            accessible_name: String::new(),
            visible_text: String::new(),
            focusable: true,
            clipped_x: true,
            contrast_ratio: Some(2.1),
            small_touch_target: true,
            rect: ProbeRect {
                x: 320.0,
                y: 140.0,
                width: 28.0,
                height: 28.0,
            },
            ..Default::default()
        });

        let snap = ProbeSnapshot {
            viewport_mode: "mobile_360".to_string(),
            viewport_width: 360.0,
            viewport_height: 480.0,
            active_node_id: Some("bz-trap-btn".to_string()),
            modal_trap_detected: true,
            nodes,
            defects: vec![ProbeDefect {
                kind: "focus_trap".to_string(),
                severity: "critical".to_string(),
                node_id: Some("bz-trap-btn".to_string()),
                detail: "Escape key did not close dialog".to_string(),
            }],
            visible_copy_sample: "A".repeat(1500),
        };

        let digest = snap.format_compact_digest("Civic Portal", "Submit utility relief form");
        assert!(digest.contains("modal_trap_detected=true"));
        assert!(digest.contains("bz-trap-btn"));
        assert!(digest.contains("ACTIVE,DEFECT,UNLABELED,CLIP_X,SMALL_TARGET,LOW_CONTRAST"));
        assert!(digest.contains("showing 32 of 81"));
        assert!(digest.contains("49 additional lower-priority nodes omitted"));
        // Copy sample should be capped to MAX_DIGEST_COPY_CHARS
        let copy_section = digest.split("VISIBLE_COPY_SAMPLE:\n").nth(1).unwrap();
        assert!(copy_section.trim().len() <= MAX_DIGEST_COPY_CHARS);
    }
}
