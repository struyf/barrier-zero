# BarrierZero

**Autonomous Web Accessibility, Localization & Cognitive-Friction Simulator with Closed-Loop Live Code Remediation and Screen-Reader Audio Proof.**

- **Live Public App (Google Cloud Run — zero login, zero API-key wall):** [https://barrier-zero-svjmvfhtsq-ew.a.run.app](https://barrier-zero-svjmvfhtsq-ew.a.run.app)
- **Built newly for:** *Build the future with the Gemini API (New Year Virtual Hackathon, Dec 31, 2026 – Jan 10, 2027)*

---

## Core Hook: Static Linter 96/100 vs. Real Human Barriers

Automated accessibility linters routinely award **94–98 / 100** scores to web pages that still lock out real people in practice:
- **Screen-reader & keyboard-only users (*Maya*)** get trapped inside modals with no `Escape` dismissal, hit unlabeled SVG icon buttons, or cannot tab to `<div onclick>` cards and visual-only switches.
- **Low-vision (200% zoom) & compact 360dp mobile users (*Arthur*)** encounter clipped primary CTAs (`overflow: hidden`), sub-44px tap targets, 2.1:1 low-contrast badges, and sticky footers covering confirm buttons.
- **Non-native & civic-service users (+35% localization expansion, *Amina*)** hit truncated translated labels, color-only status pills, and dense bureaucratic jargon.

**BarrierZero** opens directly on a clean, deceptively normal **Before** webpage tagged `Static Linter: 96/100 ✓` alongside its hidden human barrier count. Click **Simulate & Fix** once to watch an autonomous Gemini persona navigate the live page through its matching **Interactive Empathy Lens**, hit real barriers, transition into **Live Patch Theater** while synthesizing a minimal surgical fix, hot-mount the repaired page into the **After** stage, and re-verify it to **0 defects · Verified Pass** (`BLOCKED → GOAL REACHED`, plus `trapped → escapable` on active modal traps).

---

## Multi-Model Gemini Architecture

```mermaid
flowchart LR
    UI["Stage-First Web Studio (TypeScript + Vite)<br/>Empathy Lenses + Live Keystroke HUD + Patch Theater + PR Report Export"]
    API["Rust Axum Server (6.7 MB FROM scratch on Cloud Run)<br/>SSRF Guard + Safe Base Href + Rate Limiter + Security Headers + Diff Engine"]
    DEC["POST /v1beta/decisions<br/>gemini-decision-2<br/>(Single-Pass Calibrated Rubrics)"]
    PER["POST /v1beta/interactions<br/>gemini-helium<br/>(Stateful Persona Navigation)"]
    REM["POST /v1beta/interactions<br/>gemini-helium -> gemini-4-neon<br/>(Surgical Patch + Conditional Escalation)"]
    TTS["POST /v1beta/interactions<br/>gemini-3.8-flash-tts<br/>(32 MB SHA-256 LRU Cache + Background Pre-Warm)"]

    UI -->|"ProbeSnapshot JSON"| API
    API --> DEC
    API --> PER
    API --> REM
    API --> TTS
    API -->|"Patched HTML + Multi-Hunk Unified Diff"| UI
```

All Gemini calls run server-side in Rust over HTTPS with `x-goog-api-key` authentication (never bundled into client JS):

1. **`gemini-decision-2` (`POST /v1beta/decisions` via `/api/triage`):** Evaluates four atomic rubrics (`focus_escapability`, `visual_clipping`, `screen_reader_clarity`, `plain_language_clarity`) in a single forward pass with calibrated probability distributions, confidence scores, and zero output tokens.
2. **`gemini-helium` (`POST /v1beta/interactions` via `/api/persona/step` & `/api/remediate`):**
   - Drives stateful multi-turn persona journeys (`store: true`, `previous_interaction_id`, strict scalar JSON Schema actions: `TAB`, `SHIFT_TAB`, `ENTER`, `SPACE`, `ESCAPE`, `CLICK_ID`, `GOAL_REACHED`, `BLOCKED`) with clean word-boundary summary truncation.
   - Synthesizes compact **surgical search/replace hunks** (applied in Rust via a 3-tier exact/line-trimmed/whitespace-collapsed matcher, cutting `gemini-4-neon` latency by ~3.4x while preserving untouched lines verbatim, with automatic full-rewrite fallback for `<= 128 KB` pages) and accepts best-effort, zero-dependency client-captured **Before viewport screenshots** (`SVG <foreignObject> -> JPEG`, for self-contained pages with automatic DOM-only fallback) for multimodal **Vision + DOM** grounding.
3. **Conditional Escalation to `gemini-4-neon` (`POST /v1beta/interactions` via `/api/remediate`):** Automatically escalates from `gemini-helium` to `gemini-4-neon` whenever compound barriers co-occur (`focus_escapability == "trapped"` OR `persona BLOCKED` AND at least two severe rubrics `>= 1.5`), or when explicit **Deep Repair** is requested (`thinking_level: "low"` for standard/auto-escalated runs, `"medium"` reserved for Deep Repair).
4. **`gemini-3.8-flash-tts` (`POST /v1beta/interactions` via `/api/tts`):** Generates assistive screen-reader `audio/wav` comparisons (`speech_metadata` styling, `Kore` voice) backed by a bounded **32 MB / 64-entry SHA-256 LRU server cache** (`X-TTS-Cache: HIT|MISS`) and **non-blocking browser background pre-warm** triggered after demo completion so clicking **Hear Blind User (Before)** or **(After)** plays instantaneously with live captions and exact WAV playback durations parsed from RIFF/WAVE PCM headers.

### Runtime Gemini API Source Map (Direct Verification)
Because the backend is written in zero-dependency-bloat Rust (calling the official Gemini `v1beta` REST endpoints via `reqwest` instead of the JS/Python SDK), judges can verify all live runtime calls directly in `src/`:
- **Gemini v1beta HTTPS client & deprecated-model guard:** [`src/gemini.rs`](src/gemini.rs) & [`src/config.rs`](src/config.rs)
- **Single-pass rubric triage (`POST /v1beta/decisions` → `gemini-decision-2`):** [`src/triage.rs`](src/triage.rs)
- **Stateful persona navigation (`POST /v1beta/interactions` → `gemini-helium`):** [`src/persona.rs`](src/persona.rs)
- **Surgical patching & auto-escalation (`gemini-helium` → `gemini-4-neon` on `focus_escapability == "trapped"` or `persona BLOCKED` + `>= 2` rubrics `>= 1.5`):** [`src/remediate.rs`](src/remediate.rs) *(Note: on Civic Portal the help modal starts closed, so initial `focus_escapability` reads `escapable → escapable` while Maya's `BLOCKED` trace + 3 severe rubrics trigger `gemini-4-neon`.)*
- **Screen-reader audio & 32 MB SHA-256 LRU cache (`gemini-3.8-flash-tts`):** [`src/tts.rs`](src/tts.rs)
---

## Interactive Empathy Lenses, Live Patch Theater & Stage-First UX

- **Interactive Empathy Lenses (`Empathy Lens` toggle + auto-activation during Simulate):**
  - **Maya — Screen-Reader Blind Curtain:** Covers the **Before** page in a dark screen-reader curtain with a glowing spotlight on the focused element and a live ARIA speech box that dynamically docks to the bottom when focused controls sit in the top `145px` (preventing collisions with top header controls), while remaining strictly excluded from DOM probe calculations.
  - **Arthur — 200% Zoom / Low-Vision Lens:** Applies a host-level optical blur and reduced-contrast filter on the **Before** iframe so 2.1:1 low-contrast badges visually fade without altering internal DOM contrast math.
  - **Amina — +35% i18n Expansion & Cognitive Friction Jargon Lens:** Expands interface text cleanly in English at word boundaries (skipping dates, counters, and metrics) and places non-overlapping amber callouts over clipped overflow and multi-term bureaucratic jargon.
- **Live Keystroke HUD & Floating Thought Pills:** Displays mechanical keycap flashes (`TAB`, `SHIFT+TAB`, `ENTER`, `SPACE`, `ESC`, `CLICK`) and real-time persona reasoning directly over the active viewport, with clean cancellation on **Stop** (automatically dismissing auto-activated lenses while preserving manual toggles).
- **Live Patch Theater:** As soon as simulation finishes and remediation starts, the auto-activated **Before** curtain clears for side-by-side inspection while the **After** stage displays a live synthesis view listing every detected barrier category and active Gemini model (`gemini-helium` or escalated `gemini-4-neon`), followed by an emerald reveal flash when the fixed page hot-mounts.

---

## Built-In Showcase Targets & Developer Handoff

| Target ID | Application | Naive Linter Score | Default Persona & Viewport | Key Human Barriers Exposed |
| :--- | :--- | :---: | :--- | :--- |
| `civic-permit` | Municipal Housing & Utility Assistance Portal | `96 / 100` | Maya · Desktop | Modal focus trap (no `Escape`), unlabeled SVG icon buttons, dense legal jargon, 360dp clipped CTA |
| `transit-kiosk` | Regional Rail & Bus Pass Kiosk | `98 / 100` | Arthur · 200% Zoom | Non-semantic `<div onclick>` fare cards, 2.1:1 low-contrast badges, 200%-zoom sticky footer occlusion |
| `shift-roster` | Workplace Shift & Leave Swap Portal | `94 / 100` | Amina · +35% i18n | Visual-only switches missing `role="switch"` / `aria-checked`, color-only urgent pills, +35% header clipping |

### Developer Handoff (`Code Diff` Tab)
Every remediation run provides one-click client-side export controls right above the syntax-highlighted multi-hunk Unified Git Diff:
- **`Copy Diff`** — Copies the unified Git diff (`--- a/target.html`, `+++ b/target.html`) to the clipboard.
- **`Download .patch`** — Downloads a standard `barrierzero-<target>.patch` file.
- **`Download .html`** — Downloads the self-contained remediated HTML document.
- **`Preview PR Report`** — Opens an accessible inline preview modal (`Escape`-dismissible) to inspect or one-click copy the full GitHub PR Markdown report without leaving the studio.
- **`Export PR Report (.md)`** — One-click zero-latency download of a GitHub Pull Request-ready Markdown audit report (`barrierzero-<target>-accessibility-report.md`) containing target/model metadata (including `gemini-4-neon` escalation reason), closed-loop Before → After verification metrics, the calibrated `gemini-decision-2` rubric table, surgical fixes checklist, autonomous persona evidence, and the fenced Unified Git Diff.

---

## Real-World Public URL Support & Production Security

Users can paste **Custom HTML/CSS** or fetch any live public webpage via **URL / HTML** (`POST /api/fetch-target`), which automatically assigns a clean site-agnostic persona goal:

- **Strict DNS-First SSRF Protection:** Permits only `http://` (port `80`) and `https://` (port `443`) without embedded credentials; resolves DNS before every connection and redirect hop (max `3`), blocking loopback (`127.0.0.0/8`, `::1`), private RFC1918 (`10/8`, `172.16/12`, `192.168/16`), link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), and IPv6-mapped/local ranges (8s timeout, `512 KB` response cap).
- **Safe `<base href>` Injection:** Strips untrusted `<base>` tags and injects an HTML-attribute-escaped `<base href="...">` derived strictly from the validated final URL right after the restrictive sandbox CSP `<meta>`, preserving relative CSS and images inside `<iframe srcdoc>`.
- **Bubble-Phase Sandbox Navigation Guard:** Intercepts `<a href>` clicks and `<form>` submissions inside `<iframe sandbox="allow-scripts">` (preserving JS handlers and in-page `#fragment` jumps) so external sites never trigger `X-Frame-Options` iframe crashes.
- **Collision-Free Edge-Clamped Dense Overlays:** Sorts defect overlays by severity and position, clamps tags inside left/bottom viewport edges, avoids tag-on-tag collisions, caps dense pages at `18` top-priority pills with a compact `+<N> more barriers in inspector` badge — verified live on **Hacker News** (`161 → 0` remediated defects) and the **W3C Before and After Demonstration (BAD)** (`90` detected barriers).
- **Guardrails, Headers & Rate Limiting:**
  - `256 KB` surgical remediation cap on `POST /api/remediate` (`HTTP 413 Payload Too Large` with actionable guidance; `128 KB` cap on automatic full-rewrite fallback).
  - Explicit `1 MB` router request body limit (`DefaultBodyLimit`) and per-IP token-bucket rate limiter (`RATE_LIMIT_PER_MIN`, default `90`, honoring the rightmost proxy-appended `X-Forwarded-For` IP on Cloud Run to prevent client header spoofing).
  - `120s` Gemini HTTP timeout and exponential backoff + random jitter retries on `HTTP 429/502/503/504` (max 3 retries), plus deprecated-model blocking (`gemini-4-argon`, `gemini-2.5-*`, `gemini-2.0-*`, `gemini-1.*`).
  - Production HTTP security headers on every API and static response: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
- **Zero-404 Asset Hygiene, Dogfooding A11y & Minimal Container:**
  - Branded `B0` inline SVG favicon + `GET /favicon.ico` route (**0 network 404s** in DevTools).
  - Dogfooded UI accessibility: visually hidden `Skip to main workspace` skip-link (`:focus-visible`), `0` contrast or label defects, and accessible keyboard focus across controls.
  - Multi-stage `Dockerfile` builds `web/dist` and cross-compiles a static `x86_64-unknown-linux-musl` Rust binary (`reqwest` + `rustls-tls-webpki-roots`) into a **`6.7 MB` `FROM scratch`** container running as unprivileged user `65532:65532` on Google Cloud Run (`europe-west1`).

---

## Backend HTTP API Endpoints

| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/health` | Service status, configured Gemini models, rate-limit settings, and key readiness (`gemini_key_configured`) |
| `GET /api/targets` | Returns the 3 built-in full-viewport showcase target HTML applications |
| `POST /api/fetch-target` | SSRF-filtered, CSP-sanitized public webpage fetcher with safe `<base href>` injection |
| `POST /api/triage` | 4-rubric single-pass calibrated `gemini-decision-2` evaluation over a `ProbeSnapshot` |
| `POST /api/persona/step` | Stateful multi-turn `gemini-helium` persona step (`store: true`, `previous_interaction_id`) |
| `POST /api/tts` | `gemini-3.8-flash-tts` screen-reader WAV synthesis with 32 MB SHA-256 LRU cache |
| `POST /api/remediate` | Multimodal Vision + DOM surgical hunk patching (`gemini-helium` / `gemini-4-neon`, `256 KB` cap) + multi-hunk Unified Git Diff |
| `GET /favicon.ico` | Serves the branded `B0` SVG favicon cleanly with cache headers (zero 404s) |

---

## Local Development & Verified Test Suite

### Verified Automated Coverage
- **Rust Backend:** **51 unit & integration tests** (`46` unit tests + `5` end-to-end deterministic mock-Gemini HTTP integration tests), verified warning-free under `cargo clippy --all-targets -- -D warnings`.
- **Frontend (`web/`):** **10 Vitest test suites (74 tests)** covering DOM physics & color math, Empathy Lenses, bubble-phase sandbox navigation guard, edge-clamped dense overlays, API clients, PR Markdown report export, and closed-loop studio orchestration.
- **Browser End-to-End Verification:** Verified in real Chromium via Playwright across all 3 showcase portals and live external public URLs (including Hacker News and W3C BAD).

### Prerequisites
- **Rust** (stable toolchain, edition 2021)
- **Node.js** 20+ / 22+ and `npm`
- A **Gemini API Key** from [Google AI Studio](https://aistudio.google.com/)

### 1. Configure Environment
```bash
cp .env.example .env
# Edit .env and set GEMINI_API_KEY=<your-key> (never commit .env)
```

Optional environment variables (defaults shown):
- `PORT=8080`
- `STATIC_DIR=web/dist`
- `RATE_LIMIT_PER_MIN=90`
- `GEMINI_REASONING_MODEL=gemini-helium`
- `GEMINI_ESCALATION_MODEL=gemini-4-neon`
- `GEMINI_DECISION_MODEL=gemini-decision-2`
- `GEMINI_TTS_MODEL=gemini-3.8-flash-tts`

### 2. Build & Test the Frontend (`web/`)
```bash
cd web
npm ci
npm test          # 10 Vitest suites (74 tests)
npm run build     # TypeScript check + production Vite bundle into web/dist
cd ..
```

### 3. Lint, Test & Run the Rust Server
```bash
cargo clippy --all-targets -- -D warnings
cargo test        # 51 deterministic unit + mock-Gemini integration tests
cargo run
```
Open `http://localhost:8080` and click **Simulate & Fix**.

---

## License

MIT License. See `Cargo.toml` and repository files for open-source dependency attributions.

---

Built solo by **Matthias Struyf** (@struyf) for *Build the future with the Gemini API (New Year Virtual Hackathon)* — MIT License.
