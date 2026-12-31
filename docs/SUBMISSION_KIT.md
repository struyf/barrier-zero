# BarrierZero — Hackathon Submission Kit

> Prepared for **Build the future with the Gemini API (New Year Virtual Hackathon, Dec 31, 2026 – Jan 10, 2027)**
> Live Public App: [https://barrier-zero-svjmvfhtsq-ew.a.run.app](https://barrier-zero-svjmvfhtsq-ew.a.run.app)
> Public Repository: [https://github.com/struyf/barrier-zero](https://github.com/struyf/barrier-zero)

---

## 1. Project Title & One-Line Pitch

- **Project Title:** BarrierZero
- **One-Line Pitch (140 chars; limit <= 148 chars):**
  `Autonomous Gemini personas test live UIs for accessibility and jargon barriers, speak the broken UX, patch the code, and prove the fix live.`

---

## 2. Full Project Description

### The Problem
Automated accessibility linters routinely award **94–98 / 100** scores to web interfaces that still lock out real people. Static checks inspect tags in isolation, missing real behavioral and layout barriers: modal dialogs that trap keyboard focus without working `Escape` dismissal, clickable `<div onclick>` cards unreachable via `Tab`, visual-only switches lacking `role="switch"` and `aria-checked`, 2.1:1 low-contrast badges, sticky footers covering confirm buttons at 200% zoom, clipped buttons under +35% translated text, and dense bureaucratic jargon.

### Who It Helps
- **People navigating everyday digital barriers:** Screen-reader and keyboard-only users (*Maya*), low-vision users relying on 200% zoom or 360px mobile viewports (*Arthur*), and non-native speakers encountering expanded translations and dense institutional jargon (*Amina*).
- **Engineers, civic-tech teams, and designers:** Teams who need reproducible live evidence, audible screen-reader proof, and clean, reviewable code diffs rather than noisy static checklists.

### How It Works
BarrierZero is a zero-login, split-stage web studio (**Before** vs. **After**) hosted on Google Cloud Run. With one click on **Simulate & Fix** (across three built-in showcase portals, custom pasted HTML/CSS, or any public URL fetched via our SSRF-hardened loader), BarrierZero runs an autonomous five-stage closed loop:

1. **Deterministic DOM Physics & A11y Probe:** Renders the page inside `<iframe sandbox="allow-scripts">` across `Desktop`, `360px`, `200% Zoom`, and `+35% i18n` modes, measuring rendered clipping, overlay occlusion, Tab order, modal focus traps, `<44px` touch targets, accessible names/roles, and computed WCAG contrast ratios.
2. **Parallel Calibrated Rubric Triage (`gemini-decision-2`):** Evaluates four atomic rubrics (`focus_escapability`, `visual_clipping`, `screen_reader_clarity`, `plain_language_clarity`) in a single forward pass with calibrated probabilities and zero output tokens.
3. **Stateful Autonomous Persona Simulation (`gemini-helium`):** Drives live keyboard and click actions step-by-step across the sandboxed DOM, displaying a live thought pill directly on the active viewport until the persona completes the task or hits a concrete barrier.
4. **Surgical Code Remediation & Closed-Loop Re-Verification (`gemini-helium` / `gemini-4-neon`):** Synthesizes a minimal HTML/CSS/ARIA and plain-language patch—automatically escalating to `gemini-4-neon` on compound barriers or Deep Repair—computes a clean multi-hunk Unified Git Diff (with `.patch` and `.html` export), hot-mounts the repaired page into the **After** stage, and automatically re-runs the probe, calibrated rubrics, and persona journey to verify `0 defects` and `GOAL REACHED`.
5. **On-Demand Audible Screen-Reader Proof (`gemini-3.8-flash-tts`):** Generates cached `audio/wav` comparisons via **Hear Blind User (Before)** and **Hear Blind User (After)** with live synchronized captions above the viewports so anyone can immediately hear the usability gap.

---

## 3. How You Used the Gemini API and Google Tools

*(Verified word count: 255 words; target 180–270 words)*

BarrierZero calls the late-2026 Gemini REST API exclusively from a memory-safe Rust backend using `x-goog-api-key` authentication, keeping API keys off the client. Our closed-loop workbench orchestrates four Gemini models across two endpoints:

1. **Parallel Calibrated Triage (`POST /v1beta/decisions` on `gemini-decision-2`):** Scores four accessibility and comprehension rubrics (`focus_escapability`, `visual_clipping`, `screen_reader_clarity`, and `plain_language_clarity`) in one forward pass with calibrated probabilities and zero output tokens.
2. **Stateful Persona Navigation (`POST /v1beta/interactions` on `gemini-helium`):** Runs multi-turn persona journeys with `store: true`, `previous_interaction_id`, and strict scalar JSON Schemas so every keyboard or click step mutates the live sandboxed DOM and adapts to updated browser physics.
3. **Audible Screen-Reader Proof (`POST /v1beta/interactions` on `gemini-3.8-flash-tts`):** Synthesizes on-demand `audio/wav` comparisons with assistive `speech_metadata` delivery, live captions, and in-memory SHA-256 caching so users hear broken versus repaired screen-reader output.
4. **Surgical Code Remediation (`POST /v1beta/interactions` on `gemini-helium` and `gemini-4-neon`):** Generates minimal HTML, CSS, ARIA, and plain-language patches—automatically escalating to `gemini-4-neon` on compound barriers or Deep Repair—and computes a clean multi-hunk Unified Git Diff.

**Google Tools & Open-Source Disclosures:** BarrierZero ships as a static `x86_64-unknown-linux-musl` binary inside a `FROM scratch` container on **Google Cloud Run** (`europe-west1`). We built and verified the project using **Google Antigravity**. Open-source dependencies are standard Rust crates (`axum`, `tokio`, `reqwest`/`rustls`, `serde`, `tower-http`, `sha2`, `url`, `tracing`) and TypeScript tooling (`vite`, `vitest`, `jsdom`, `playwright-core`), with zero third-party UI frameworks.

---

## 4. Demo Video Script (90 Seconds, English)

- **Target Runtime:** `01:30` (90 seconds)
- **Live App Shown Within First 15 Seconds:** Yes (`0:03`–`0:15` on `https://barrier-zero-svjmvfhtsq-ew.a.run.app`)
- **Recording Setup:** 1080p browser capture of the live Cloud Run URL (100% zoom, Incognito window, bookmarks bar hidden) with desktop/system audio enabled so `gemini-3.8-flash-tts` playback is clearly audible.

| Timecode | Visual / On-Screen Action | Narration (Voiceover) |
| :--- | :--- | :--- |
| **0:00 – 0:04** | Open straight on the live browser window at `https://barrier-zero-svjmvfhtsq-ew.a.run.app` showing *Metro Civic Housing Portal* on the **Before** stage with `9 defects` (`NO LABEL`, `<44px`, `CLIPPED`). | "Static accessibility linters give this city housing portal a 96 out of 100—yet real residents still get locked out." |
| **0:04 – 0:15** | **LIVE APP ON SCREEN:** Point briefly to the 3 persona pills (*Maya*, *Arthur*, *Amina*) above the split stage, then click **Simulate & Fix** (or **Run Maya on Civic Portal**). | "This is BarrierZero, running live on Google Cloud Run. With one click, autonomous Gemini personas test the live UI, patch the code, and prove the fix side by side." |
| **0:15 – 0:32** | Watch the status bar tick through `Scan` and `Rubrics` (~200ms via `gemini-decision-2`) while **Maya** navigates the **Before** stage live, narrating each step in the floating thought pill until she hits unlabeled icons and the modal trap (`BLOCKED`). | "First, our sandboxed probe measures real layout physics while `gemini-decision-2` scores four calibrated rubrics in ~200 milliseconds with zero output tokens. Next, Maya navigates turn-by-turn with stateful `gemini-helium` interactions—and gets trapped." |
| **0:32 – 0:52** | *(Optional slight speedup during patch synthesis if needed, or narrate live.)* Show the repaired page hot-mounting into the **After** stage at `0 defects`, the clear plain-language copy, and Maya cleanly submitting the form (`Application submitted — Reference #MH-2026-4091` / `Fixed & Verified`). | "BarrierZero immediately synthesizes a surgical HTML, CSS, ARIA, and plain-language patch, hot-mounts it on the right, and re-runs the full verification loop. Nine defects drop to zero, and Maya reaches her goal cleanly." |
| **0:52 – 1:06** | Click **Hear Blind User (Before)** for 4 seconds (showing the live caption banner above the stages), then click **Hear Blind User (After)** for 4 seconds. | "With `gemini-3.8-flash-tts`, you can hear the exact difference a blind user experiences—from unlabeled broken controls to clear, guided confirmation." |
| **1:06 – 1:18** | Click the **Code Diff** tab to show `9 → 0 defects`, `BLOCKED → GOAL REACHED`, and scroll briefly over the syntax-highlighted multi-hunk **Unified Git Diff** and `Download .patch` button. | "Every run produces a reviewable multi-hunk Git diff you can copy or download as a `.patch` file." |
| **1:18 – 1:30** | Click **Transit Kiosk** (auto-switching to *Arthur · 200% Zoom*), **Shift Roster** (*Amina · +35% i18n*, noting automatic `gemini-4-neon` escalation on compound traps), and briefly open **URL / HTML** before ending on the live studio view. | "Switch to 200% zoom or +35% localization—where compound barriers automatically escalate to `gemini-4-neon`—or test any public URL. BarrierZero turns passive scores into verified, human-usable software." |
