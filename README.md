# BarrierZero

**Autonomous Multimodal Web Accessibility, Localization & Cognitive-Friction Simulator with Closed-Loop Live Code Remediation.**

Built newly during **Build the future with the Gemini API (New Year Virtual Hackathon, Dec 31, 2026 – Jan 10, 2027)**.

## Why BarrierZero?

Web interfaces frequently pass static tag linters while still blocking real people:
- **Screen-reader & keyboard-only users** hit inescapable modal focus traps or unlabeled SVG icon controls.
- **Low-vision (200% zoom) & compact 360dp mobile users** encounter clipped primary action buttons (`overflow: hidden`) and overlapping sticky bars.
- **Non-native & civic-service users (+35% localization expansion)** face truncated translated labels and opaque bureaucratic phrasing.

**BarrierZero** replaces passive checklists with an active split-stage simulation and self-healing workbench:
1. **Browser Physics & A11y Probe:** Measures rendered bounding-box clipping, Tab focus paths, touch-target dimensions, WCAG contrast, and +35% text expansion inside a sandboxed viewport.
2. **Parallel Calibrated Rubric Triage (`gemini-decision-2` via `POST /v1beta/decisions`):** Evaluates keyboard escapability, visual clipping, screen-reader clarity, and plain-language clarity in ~200ms with calibrated probabilities and zero output tokens.
3. **Stateful Autonomous Persona Agents (`gemini-helium` via `POST /v1beta/interactions`):** Navigates the live UI step-by-step using `previous_interaction_id` and structured JSON schemas to complete the user goal or expose a concrete barrier.
4. **Audible Screen-Reader Proof (`gemini-3.8-flash-tts` via `POST /v1beta/interactions`):** Vocalizes the *Before vs. After* screen-reader experience (`audio/wav`).
5. **Surgical Remediation & Closed-Loop Re-Verification (`gemini-helium` / `gemini-4-neon`):** Synthesizes a minimal HTML/CSS/ARIA + plain-language patch, mounts it into the *After* viewport, re-runs the persona and calibrated rubrics to verify the fix, and exports a unified Git diff.

## Architecture

- **Backend:** Memory-safe **Rust** (`axum`, `tokio`, `reqwest` with `rustls-tls-webpki-roots`) compiled into a static container (`FROM scratch`) on **Google Cloud Run** (`europe-west1`), keeping `GEMINI_API_KEY` server-side with IP token-bucket rate limiting, SSRF filtering, and exponential backoff + jitter.
- **Frontend:** Split-stage TypeScript + Vite interactive studio served directly by the Rust binary for single-URL access without a paywall.

## Local Development

1. Copy `.env.example` to `.env` and set `GEMINI_API_KEY` (excluded from Git).
2. Run backend checks and server:
   ```bash
   cargo test
   cargo run
   ```
3. Open `http://localhost:8080`.
