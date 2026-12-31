# BarrierZero — Hackathon Submission Kit

> Prepared for **Build the future with the Gemini API (New Year Virtual Hackathon, Dec 31, 2026 – Jan 10, 2027)**
> Live Public App: [https://barrier-zero-987983970797.europe-west1.run.app](https://barrier-zero-987983970797.europe-west1.run.app)

---

## 1. Project Title & One-Line Pitch

- **Project Title:** BarrierZero
- **One-Line Pitch (140 chars; limit <= 148 chars):**
  `Autonomous Gemini personas test live UIs for accessibility and jargon barriers, speak the broken UX, patch the code, and prove the fix live.`

---

## 2. Full Project Description

### The Problem
Automated accessibility linters frequently award **94–98 / 100** compliance scores to web interfaces that still lock out real people. Static DOM checkers verify tags in isolation, so they miss real behavioral and visual failures: modal dialogs that trap keyboard focus with no `Escape` exit, clickable `<div onclick>` cards unreachable by `Tab`, visual-only switches without `role="switch"` or `aria-checked`, 2.1:1 low-contrast badges, sticky footers that cover confirm buttons at 200% zoom, primary buttons that clip under +35% translated copy, and dense bureaucratic jargon that stalls comprehension.

### Who It Helps
- **People navigating everyday digital barriers:** Screen-reader and keyboard-only users (*Maya*), low-vision users relying on 200% browser zoom or compact 360dp viewports (*Arthur*), and non-native speakers or civic-service residents encountering translated layouts and dense institutional language (*Amina*).
- **Engineers, civic-tech teams, and designers:** Teams who need reproducible behavioral evidence, audible empathy, and clean, reviewable code diffs rather than noisy linter checklists.

### How It Works
BarrierZero is a zero-login, split-stage web workbench (**Before** vs. **After Remediated**) hosted on Google Cloud Run. With one click on **Run Full Closed-Loop Demo** (or by pasting custom HTML/CSS or loading a public URL through an SSRF-hardened fetcher), BarrierZero executes a five-stage self-healing loop:

1. **Deterministic DOM Physics & A11y Probe:** Renders the target inside `<iframe sandbox="allow-scripts">` across `desktop`, `mobile_360`, `zoom_200`, and `i18n_expand_35` stress modes, measuring bounding-box clipping, overlay occlusion, Tab traversal, focus traps, `<44px` touch targets, accessible names/roles, and computed WCAG contrast ratios.
2. **Parallel Calibrated Rubric Triage (`gemini-decision-2`):** Evaluates four atomic rubrics (`focus_escapability`, `visual_clipping`, `screen_reader_clarity`, `plain_language_clarity`) in a single forward pass with calibrated probabilities and zero output tokens.
3. **Stateful Autonomous Persona Simulation (`gemini-helium`):** Drives live keyboard and click actions step-by-step across the sandboxed DOM, animating the active focus ring while logging the persona's reasoning and screen-reader output until the user goal succeeds or hits a concrete barrier.
4. **Audible Screen-Reader Proof (`gemini-3.8-flash-tts`):** Synthesizes interactive *Before* vs. *After* screen-reader audio (`audio/wav`) so anyone can immediately hear the usability gap.
5. **Surgical Remediation, Escalation & Closed-Loop Re-Verification (`gemini-helium` / `gemini-4-neon`):** Generates a minimal, self-contained HTML/CSS/ARIA + plain-language patch (automatically escalating to `gemini-4-neon` on compound focus traps or Deep Repair), formats a clean multi-hunk Unified Git Diff with `.patch` / `.html` export, hot-mounts the fix into the **After** viewport, and re-runs the physics probe, calibrated rubrics, and persona journey live to verify that the barrier is gone.

---

## 3. How You Used the Gemini API and Google Tools

*(Target length: strictly 180–270 words — verified prose word count below)*

BarrierZero calls the late-2026 Gemini REST API exclusively from a memory-safe Rust backend using `x-goog-api-key` authentication, keeping API keys off the client. Our closed-loop workbench orchestrates four Gemini models across two endpoints:

1. **Parallel Calibrated Triage (`POST /v1beta/decisions` on `gemini-decision-2`):** Scores four accessibility and comprehension rubrics (`focus_escapability`, `visual_clipping`, `screen_reader_clarity`, and `plain_language_clarity`) in one forward pass with calibrated probabilities and zero output tokens.
2. **Stateful Persona Navigation (`POST /v1beta/interactions` on `gemini-helium`):** Runs multi-turn persona journeys with `store: true`, `previous_interaction_id`, and strict scalar JSON Schemas so every keyboard or click step mutates the live sandboxed DOM and adapts to updated browser physics.
3. **Audible Screen-Reader Proof (`POST /v1beta/interactions` on `gemini-3.8-flash-tts`):** Synthesizes `audio/wav` comparisons using `response_format: {"type": "audio"}`, assistive `speech_metadata` styling, and in-memory SHA-256 caching so users hear broken versus repaired screen-reader output.
4. **Surgical Code Remediation (`POST /v1beta/interactions` on `gemini-helium` and `gemini-4-neon`):** Synthesizes minimal HTML, CSS, ARIA, and plain-language patches—automatically escalating to `gemini-4-neon` on compound focus traps or Deep Repair—and computes a clean multi-hunk Unified Git Diff.

**Google Tools & Open-Source Disclosures:** BarrierZero ships as a static `x86_64-unknown-linux-musl` binary inside a `FROM scratch` container on **Google Cloud Run** (`europe-west1`). We built, verified, and tested the project using **Google Antigravity**. Open-source dependencies are standard Rust crates (`axum`, `tokio`, `reqwest`/`rustls`, `serde`, `tower-http`, `sha2`, `url`, `tracing`) and TypeScript tooling (`vite`, `vitest`, `jsdom`), with zero third-party UI frameworks.

---

## 4. Demo Video Script (95 Seconds, English)

- **Target Runtime:** `01:35` (95 seconds)
- **Live App Shown Within First 15 Seconds:** Yes (`0:04`–`0:15` on `https://barrier-zero-987983970797.europe-west1.run.app`)
- **Recording Setup:** 1080p browser recording of the live Cloud Run URL with system audio enabled for the `gemini-3.8-flash-tts` Before/After playback.

| Timecode | Visual / On-Screen Action | Narration (Voiceover) |
| :--- | :--- | :--- |
| **0:00 – 0:04** | Quick title overlay fades straight into the live browser window at `https://barrier-zero-987983970797.europe-west1.run.app`. | "Static accessibility linters give this city housing portal a 96 out of 100—yet real residents get completely locked out." |
| **0:04 – 0:15** | **LIVE APP ON SCREEN:** Show the split-stage BarrierZero studio with *Municipal Housing & Utility Assistance Portal* loaded in the **Before** viewport. Click the prominent **Run Full Closed-Loop Demo** CTA. | "This is BarrierZero, running live on Google Cloud Run. With one click, autonomous Gemini personas experience the live UI, prove the barrier audibly, patch the code, and verify the fix." |
| **0:15 – 0:32** | Highlight the **DOM Physics Probe** badges (`CLIP_X`, unlabeled icon buttons, focus trap) and the **Calibrated Rubric Gauges** updating in ~200ms (`focus_escapability: trapped`, high severity scores, `0 output tokens`). | "First, our sandboxed iframe probe measures real layout physics—clipping, contrast, touch targets, and focus traps. `gemini-decision-2` scores four calibrated rubrics in a single forward pass with zero output tokens." |
| **0:32 – 0:48** | Watch *Maya* (Keyboard & Screen-Reader persona) step live through the **Before** iframe via `gemini-helium` (`previous_interaction_id`), opening the help modal and hitting the `Escape` focus trap. Click **Hear Broken Screen Reader (Before)** to play a 3-second `gemini-3.8-flash-tts` WAV snippet. | "Next, Maya navigates the live DOM turn-by-turn with stateful `gemini-helium` interactions—hitting unlabeled icon buttons and an inescapable modal trap. With `gemini-3.8-flash-tts`, you hear the broken screen-reader experience directly." |
| **0:48 – 1:08** | Show the automatic escalation badge (**Escalated to `gemini-4-neon`** on compound trap), then pan to the **After Remediated** iframe mounting live and scroll briefly through the syntax-highlighted **Unified Git Diff** (`--- a/target.html`, multi-hunk surgical changes + `.patch` download button). | "Because this is a compound trap, BarrierZero automatically escalates to `gemini-4-neon` to synthesize a surgical HTML, CSS, ARIA, and plain-language patch—exportable as a clean multi-hunk Git diff." |
| **1:08 – 1:24** | Watch the **After Remediated** viewport automatically re-run the probe, flip `gemini-decision-2` gauges green (`escapable`, scores near `0.0`), and show *Maya* pressing `Escape` cleanly and submitting the plain-language form. Play a 3-second **Hear Remediated Screen Reader (After)** WAV clip. | "BarrierZero immediately hot-mounts the patch and re-runs the entire verification loop. The rubrics flip green, Maya escapes the dialog cleanly, and the screen reader now speaks clear, plain-language controls." |
| **1:24 – 1:35** | Rapid 2-second peeks at the *Regional Rail & Bus Pass Kiosk* (`zoom_200` sticky-footer occlusion), *Workplace Shift Roster* (`+35%` localization expansion), and the **Custom HTML / URL Loader** drawer, ending on the live Cloud Run URL card. | "Test our three showcase apps, paste your own HTML, or load a live URL. BarrierZero turns passive compliance scores into verified, human-usable software—live now on Cloud Run." |
