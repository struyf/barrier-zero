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
Static accessibility linters routinely award **94–98 / 100** scores to web interfaces that still lock out real people in practice. Static rules inspect markup tags in isolation and miss real behavioral, layout, and comprehension barriers: modal dialogs that trap keyboard focus without working `Escape` dismissal, clickable `<div onclick>` cards unreachable via `Tab`, visual-only switches lacking `role="switch"` and `aria-checked`, 2.1:1 low-contrast badges, sticky footers covering confirm buttons at 200% zoom, clipped controls under +35% translated text, and dense bureaucratic jargon.

### Who It Helps
- **People navigating everyday digital barriers:** Screen-reader and keyboard-only users (*Maya*), low-vision users relying on 200% zoom or compact 360dp viewports (*Arthur*), and non-native speakers encountering expanded translations and institutional jargon (*Amina*).
- **Engineers, civic-tech teams, and designers:** Teams who need reproducible live failure proof, audible screen-reader comparisons, clean reviewable Git diffs, and PR-ready accessibility audit reports rather than noisy static checklists.

### How It Works
BarrierZero is a zero-login, split-stage accessibility workbench (**Before** vs. **After**) deployed as a `6.95 MB` `FROM scratch` Rust container on Google Cloud Run. It opens on a clean, deceptively normal target page tagged **`Static Linter: 96/100 ✓`** alongside its hidden human barrier count. With one click on **Simulate & Fix** — on three full-viewport showcase portals, pasted HTML/CSS, or any public URL fetched through our DNS-first SSRF guard and sandbox navigation guard — BarrierZero executes an autonomous closed loop:

1. **Deterministic DOM Physics & A11y Probe:** Mounts the target inside `<iframe sandbox="allow-scripts">` across `Desktop`, `360px`, `200% Zoom`, and `+35% i18n` modes, measuring clipping, occlusion, Tab order, modal focus traps, `<44px` touch targets, ARIA roles/names, and WCAG contrast — with collision-free edge-clamped overlays even on dense real-world pages (verified on Hacker News `161 → 0` defects and W3C BAD `90` barriers).
2. **Parallel Calibrated Rubric Triage (`gemini-decision-2`):** Scores four atomic rubrics (`focus_escapability`, `visual_clipping`, `screen_reader_clarity`, `plain_language_clarity`) in a single forward pass with calibrated probabilities and zero output tokens.
3. **Interactive Empathy Lenses & Stateful Persona Simulation (`gemini-helium`):** Auto-activates the persona's **Empathy Lens** (Maya's Screen-Reader Blind Curtain with focus spotlight and dynamically docked ARIA readout, Arthur's 200% Zoom / Low-Vision optical lens, or Amina's +35% i18n & Cognitive Friction Jargon lens) while driving stateful keyboard/click turns with a Live Keystroke HUD and floating thought pill until the persona hits a verified blocker (`BLOCKED`).
4. **Live Patch Theater, Surgical Remediation & Re-Verification (`gemini-helium` / `gemini-4-neon`):** Displays detected barrier categories live in **Patch Theater** while synthesizing a minimal HTML/CSS/ARIA and plain-language fix (auto-escalating to `gemini-4-neon` on compound focus-trap + severe rubrics), hot-mounts the repaired page into **After**, and automatically re-runs the probe, rubrics, and persona journey to verify **`0 defects · Verified Pass`** (`trapped → escapable`, `BLOCKED → GOAL REACHED`).
5. **Instant 0-ms Screen-Reader Audio & PR Handoff (`gemini-3.8-flash-tts`):** Silently pre-warms cached `audio/wav` comparisons in the background so **Hear Blind User (Before)** and **(After)** play instantaneously with live captions, while the **Code Diff** tab exports **`Copy Diff`**, **`Download .patch`**, **`Download .html`**, and one-click **`Export PR Report (.md)`**.

---

## 3. How You Used the Gemini API and Google Tools

*(Verified word count: 235 words; target 180–270 words)*

BarrierZero calls the late-2026 Gemini REST API exclusively from a memory-safe Rust backend using `x-goog-api-key` authentication, keeping secrets off the client. Our closed-loop workbench orchestrates four Gemini models across two endpoints:

1. **Calibrated Rubric Triage (`POST /v1beta/decisions` on `gemini-decision-2`):** Evaluates four atomic rubrics (`focus_escapability`, `visual_clipping`, `screen_reader_clarity`, and `plain_language_clarity`) in one forward pass with calibrated probabilities and zero output tokens.
2. **Stateful Persona Navigation (`POST /v1beta/interactions` on `gemini-helium`):** Drives multi-turn persona journeys using `store: true`, `previous_interaction_id`, and strict scalar JSON Schemas so each keyboard or click step mutates the live sandboxed DOM and reacts to updated layout physics.
3. **Surgical Code Remediation (`POST /v1beta/interactions` on `gemini-helium` and `gemini-4-neon`):** Synthesizes minimal HTML, CSS, ARIA, and plain-language patches—automatically escalating to `gemini-4-neon` on compound focus-trap plus severe rubrics or explicit Deep Repair—enforcing a 128 KB rewrite guardrail and computing a multi-hunk Unified Git Diff plus a PR-ready Markdown report.
4. **Audible Screen-Reader Proof (`POST /v1beta/interactions` on `gemini-3.8-flash-tts`):** Produces `audio/wav` comparisons with assistive `speech_metadata` delivery, backed by a 32 MB SHA-256 LRU server cache and non-blocking 0-ms browser pre-warming with live captions.

**Google Tools & Open-Source Disclosures:** BarrierZero ships as a `6.95 MB` static `x86_64-unknown-linux-musl` `FROM scratch` container on **Google Cloud Run** (`europe-west1`) with strict SSRF and security-header hardening. Built and verified with **Google Antigravity**. Open-source dependencies are standard Rust crates (`axum`, `tokio`, `reqwest`/`rustls`, `serde`, `tower-http`, `sha2`, `url`, `tracing`) and TypeScript tooling (`vite`, `vitest`, `jsdom`, `playwright-core`), with zero UI frameworks.

---

## 4. Demo Video Script (90 Seconds, English)

- **Target Runtime:** `01:30` (90 seconds)
- **Live App Shown Within First 15 Seconds:** Yes (`0:00`–`0:15` directly on `https://barrier-zero-svjmvfhtsq-ew.a.run.app`)
- **Recording Setup:** 1080p browser capture of the live Cloud Run URL (100% zoom, Incognito window, bookmarks bar hidden) with desktop/system audio enabled so `gemini-3.8-flash-tts` playback is clearly audible.

| Timecode | Visual / On-Screen Action | Narration (Voiceover) |
| :--- | :--- | :--- |
| **0:00 – 0:06** | Open straight on `https://barrier-zero-svjmvfhtsq-ew.a.run.app`. The left **Before** page (*Metro Civic Housing Portal*) looks clean and normal, with **`Static Linter: 96/100 ✓`** right next to **`9 hidden barriers`**. | "Static accessibility linters give this city housing portal a 96 out of 100—it looks completely fine, yet real residents still get locked out." |
| **0:06 – 0:15** | **LIVE APP ON SCREEN:** Briefly highlight the top persona pills (*Maya*, *Arthur*, *Amina*) and click **Simulate & Fix**. | "This is BarrierZero, live on Google Cloud Run. With one click, autonomous Gemini personas experience the page as a real user, patch the code, and prove the fix side by side." |
| **0:15 – 0:34** | Watch `Scan` and `Rubrics` (`gemini-decision-2`, single forward pass) complete as **Maya's Empathy Lens Blind Curtain** activates on **Before**. The spotlight, dynamically docked ARIA readout, Live Keystroke HUD (`TAB`, `ENTER`, `ESC`), and floating thought pill show Maya opening the unlabeled `?` help dialog and getting trapped (`BLOCKED`). | "First, our DOM physics probe and `gemini-decision-2` score four calibrated rubrics in one forward pass. Then Maya's Blind Curtain drops: navigating strictly by keyboard with stateful `gemini-helium` interactions, she hits an unlabeled icon and gets trapped inside an inescapable modal." |
| **0:34 – 0:52** | The Blind Curtain lifts cleanly as **Live Patch Theater** appears on the right **After** stage listing the detected barriers while Gemini synthesizes the repair. The fixed page hot-mounts with an emerald flash, re-runs all checks, and lands on **`0 defects · Verified Pass`** (`trapped → escapable`, `BLOCKED → GOAL REACHED`). | "As Patch Theater synthesizes a minimal HTML, CSS, ARIA, and plain-language fix—escalating to `gemini-4-neon` on compound traps—the repaired page hot-mounts on the right and re-verifies automatically: 9 defects drop to zero, and Maya completes the form cleanly." |
| **0:52 – 1:05** | Click **Hear Blind User (Before)** (plays instantly in 0 ms from background pre-warm with live caption banner above the stages), then click **Hear Blind User (After)** for instant 0-ms comparison. | "Because `gemini-3.8-flash-tts` pre-warms silently in the background, you hear the Before-and-After screen-reader experience instantaneously—from unlabeled trapped controls to clear spoken confirmation." |
| **1:05 – 1:17** | Open the **Code Diff** tab showing the multi-hunk Unified Git Diff and click **`Export PR Report (.md)`** (alongside `Copy Diff` and `Download .patch`). | "For engineering handoff, BarrierZero generates a clean multi-hunk Git diff and a one-click PR-ready Markdown audit report with calibrated rubric deltas and persona proof." |
| **1:17 – 1:30** | Briefly click **Transit Kiosk** (*Arthur · 200% Zoom*), **Shift Roster** (*Amina · +35% i18n*), and open the **URL / HTML** modal showing the SSRF-hardened live public URL loader before ending on the split stage. | "Switch to Arthur's 200% zoom or Amina's +35% localization lens, or load any live public URL safely through our SSRF-guarded sandbox. BarrierZero turns passive scores into verified, human-usable software." |
