# BarrierZero — Product & System Architecture Specification

## 1. Mission & Judge Experience (<20-Second Hook)
BarrierZero is a zero-login, split-stage web workbench where autonomous Gemini personas experience a live rendered web interface, expose real human barriers missed by static linters, vocalize the broken screen-reader experience, synthesize a surgical code + plain-language patch, and re-run the exact journey live in a side-by-side **After** viewport to verify that the barrier is resolved.

- **Low-friction access:** Public HTTPS URL on Google Cloud Run (`europe-west1`), no login wall, no paywall, no client-side API key entry.
- **Interactive workbench (not a chatbox or static dashboard):** Dual live viewport stage (`Before` vs. `After Remediated`) with real-time focus-ring/cursor highlights, calibrated probability gauges, audible screen-reader comparison, and an exportable Unified Git Diff.

## 2. Verified Runtime Gemini API Stack (Late-2026 Wire Contracts)
All Gemini calls execute server-side in Rust over HTTPS using header `x-goog-api-key: $GEMINI_API_KEY`.
Deprecated models (`gemini-4-argon`, `gemini-2.5-flash`, `gemini-2.5-pro`) are blocked in config sanitization.

1. **Parallel Calibrated Rubric Triage — `POST /v1beta/decisions` (`gemini-decision-2`)**
   - Evaluates 4 atomic questions in one forward pass (~200ms, 0 output tokens):
     - `focus_escapability` (`type: "choice"` -> `escapable` | `trapped`)
     - `visual_clipping` (`type: "score"`, 3 ordered criteria `0..2`)
     - `screen_reader_clarity` (`type: "score"`, 3 ordered criteria `0..2`)
     - `plain_language_clarity` (`type: "score"`, 3 ordered criteria `0..2`)
   - Returns calibrated `probabilities`, expected `score` / `choice`, and `confidence` per question.
2. **Stateful Persona Navigation — `POST /v1beta/interactions` (`gemini-helium`)**
   - Uses `store: true` and `previous_interaction_id` across up to 6 navigation steps per run.
   - Enforces structured JSON output via `response_mime_type: "application/json"` and `response_format` JSON Schema (`action`: `TAB` | `SHIFT_TAB` | `ENTER` | `SPACE` | `ESCAPE` | `CLICK_ID` | `GOAL_REACHED` | `BLOCKED`, `target_node_id`, `persona_thought`, `barrier_summary`).
3. **Audible Screen-Reader Proof — `POST /v1beta/interactions` (`gemini-3.8-flash-tts`)**
   - Sends structured `user_input` with `annotations: [{"type": "speech_metadata", "style": "clear neutral assistive screen reader"}]`, `response_format: {"type": "audio"}`, and `generation_config: {"speech_config": [{"voice": "Kore"}]}`.
   - Extracts base64 `audio/wav` (`RIFF/WAVE`) from `steps[type=="model_output"].content[type=="audio"].data`.
4. **Surgical Code Remediation — `POST /v1beta/interactions` (`gemini-helium`, optional escalation to `gemini-4-neon`)**
   - Receives original HTML/CSS source, deterministic DOM physics defects, failed persona trace, and `gemini-decision-2` rubric scores.
   - Escalates from `gemini-helium` to `gemini-4-neon` when `focus_escapability == "trapped"` AND multiple severe rubric scores (`>= 1.5`) co-occur, or when Deep Architectural Repair is selected.
   - Outputs structured JSON (`patched_html`, `change_summary`, `wcag_and_plain_language_fixes[]`) and computes a unified diff server-side.

## 3. Security, Rate-Limit & Cloud Run Constraints
- **Secrets:** `GEMINI_API_KEY` lives only in local `.env` (git-ignored) and Cloud Run environment config. No keys in client JS/HTML or Git history.
- **Resilience:** Rust Gemini client retries `HTTP 429` and `HTTP 503` with exponential backoff + random jitter (max 3 retries).
- **Abuse & Quota Protection:** In-memory per-IP token-bucket limiter on `/api/*` endpoints + payload size limit (256 KB max HTML input).
- **SSRF Protection on `/api/fetch-target`:** Permits `https://` and `http://` on standard ports only; resolves DNS first and rejects loopback (`127.0.0.0/8`, `::1`), private RFC1918 (`10/8`, `172.16/12`, `192.168/16`), link-local/Cloud metadata (`169.254.0.0/16`, `fe80::/10`), and CGNAT (`100.64.0.0/10`), with 8s timeout and 512 KB response cap.
- **Container:** Multi-stage build compiling a static `musl` Rust binary (`rustls-tls-webpki-roots`) packaged with `web/dist` and CA roots into `FROM scratch`.

## 4. Three Built-In Showcase Target Apps
Each target renders inside `<iframe sandbox="allow-scripts">`, passes naive tag checks, and exhibits distinct real-world barriers across 3 personas (*Maya: Screen-Reader & Keyboard*, *Arthur: 200% Low-Vision & Compact 360dp*, *Amina: +35% Localization & Plain-Language Civic User*):
1. `civic-permit`: **Municipal Housing & Utility Assistance Portal** (focus-trapped help/upload modal without `Escape` exit, unlabeled SVG icon buttons, bureaucratic legal jargon, and 360dp clipped localized submit CTA).
2. `transit-kiosk`: **Regional Rail & Bus Pass Kiosk** (`<div onclick>` fare cards unreachable via `Tab`/keyboard, 2.1:1 low-contrast muted fare badges, and 200%-zoom sticky footer covering the confirm button).
3. `shift-roster`: **Workplace Shift & Leave Swap Portal** (visual-only custom switches missing `role="switch"`/`aria-checked`, color-only urgent status pills, and rigid flex header buttons clipping under +35% Dutch/German text expansion).
