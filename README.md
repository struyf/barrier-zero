# BarrierZero

**Autonomous Multimodal Web Accessibility, Localization & Cognitive-Friction Simulator with Closed-Loop Live Code Remediation.**

- **Live Public App (Google Cloud Run — zero login, zero API-key wall):** [https://barrier-zero-987983970797.europe-west1.run.app](https://barrier-zero-987983970797.europe-west1.run.app)
- **Built newly for:** *Build the future with the Gemini API (New Year Virtual Hackathon, Dec 31, 2026 – Jan 10, 2027)*

---

## Why BarrierZero?

Static accessibility linters routinely award **94–98 / 100** scores to pages that completely block real people in practice:
- **Screen-reader & keyboard-only users (*Maya*)** get trapped inside modals with no `Escape` dismissal, hit unlabeled SVG icon buttons, or cannot tab to `<div onclick>` cards and visual-only switches.
- **Low-vision (200% zoom) & compact 360dp mobile users (*Arthur*)** encounter clipped primary CTAs (`overflow: hidden`), sub-44px tap targets, 2.1:1 low-contrast badges, and sticky footers covering confirm buttons.
- **Non-native & civic-service users (+35% localization expansion, *Amina*)** hit truncated translated labels, color-only status pills, and opaque bureaucratic jargon.

**BarrierZero** replaces passive checklists with an interactive split-stage workbench (**Before** vs. **After Remediated**) that experiences the live UI, proves the barrier audibly and visually, synthesizes a minimal surgical patch, and re-verifies the fix live in one click.

---

## System Architecture

```mermaid
flowchart LR
    UI["Split-Stage Web Studio (TypeScript + Vite)<br/>Before / After Sandboxed Iframes + DOM Physics Probe"]
    API["Rust Axum Server (FROM scratch on Cloud Run)<br/>IP Rate Limiter + SSRF Guard + Backoff/Jitter + Diff Engine"]
    DEC["POST /v1beta/decisions<br/>gemini-decision-2<br/>(4 Parallel Calibrated Rubrics)"]
    PER["POST /v1beta/interactions<br/>gemini-helium<br/>(Stateful Persona Loop)"]
    TTS["POST /v1beta/interactions<br/>gemini-3.8-flash-tts<br/>(Audible Screen-Reader WAV)"]
    REM["POST /v1beta/interactions<br/>gemini-helium / gemini-4-neon<br/>(Surgical HTML/CSS/ARIA Patch)"]

    UI -->|"ProbeSnapshot JSON"| API
    API --> DEC
    API --> PER
    API --> TTS
    API --> REM
    API -->|"Patched HTML + Multi-Hunk Unified Diff"| UI
```

### Closed-Loop 5-Stage Pipeline

1. **Deterministic DOM Physics & A11y Probe (`web/`):** Mounts target HTML inside `<iframe sandbox="allow-scripts">` across four viewport stress modes (`desktop`, `mobile_360`, `zoom_200`, `i18n_expand_35`) and measures rendered `getBoundingClientRect()` clipping/occlusion, Tab order, modal focus traps, `<44px` touch targets, accessible names/roles, and computed WCAG contrast ratios.
2. **Parallel Calibrated Rubric Triage (`POST /api/triage` -> `POST /v1beta/decisions` on `gemini-decision-2`):** Evaluates `focus_escapability` (`escapable` | `trapped`), `visual_clipping`, `screen_reader_clarity`, and `plain_language_clarity` in a single forward pass with calibrated probability distributions and zero output tokens.
3. **Stateful Autonomous Persona Agents (`POST /api/persona/step` -> `POST /v1beta/interactions` on `gemini-helium`):** Navigates the live DOM turn-by-turn with `store: true`, `previous_interaction_id`, and strict scalar JSON Schema actions (`TAB`, `SHIFT_TAB`, `ENTER`, `SPACE`, `ESCAPE`, `CLICK_ID`, `GOAL_REACHED`, `BLOCKED`).
4. **Audible Screen-Reader Proof (`POST /api/tts` -> `POST /v1beta/interactions` on `gemini-3.8-flash-tts`):** Synthesizes *Before* vs. *After* screen-reader announcements (`audio/wav` with `speech_metadata` assistive delivery) backed by a bounded in-memory SHA-256 LRU cache (`X-TTS-Cache: HIT|MISS`).
5. **Surgical Remediation, Escalation & Live Re-Verification (`POST /api/remediate` -> `gemini-helium` / `gemini-4-neon`):**
   - Automatically escalates to `gemini-4-neon` when `focus_escapability == "trapped"` co-occurs with at least two severe rubrics (`>= 1.5`), or when **Deep Repair** is requested.
   - Strips runtime probe artifacts (`data-bz-id`, `data-bz-expanded`, `<script data-bz-probe>`) and Markdown fences, preserves multi-line indentation (with literal `\n` unescaping and a deterministic Rust HTML/CSS multi-line pretty-formatter fallback whenever a model collapses line count below 35% of `original_html`), and computes a clean multi-hunk Unified Git Diff (`--- a/target.html`, `+++ b/target.html`).
   - Hot-mounts the patched HTML into the **After Remediated** iframe and automatically re-runs the DOM physics probe, `gemini-decision-2` rubrics, and persona verification to prove resolution.

### Built-In Showcase Targets & Custom Inputs

| Target ID | Application | Naive Linter Score | Default Persona | Key Human Barriers Exposed |
| :--- | :--- | :---: | :--- | :--- |
| `civic-permit` | Municipal Housing & Utility Assistance Portal | 96 / 100 | Maya (Keyboard / Screen Reader) | Modal focus trap (no `Escape`), unlabeled SVG icon buttons, dense legal jargon, 360dp clipped CTA |
| `transit-kiosk` | Regional Rail & Bus Pass Kiosk | 98 / 100 | Arthur (200% Zoom / 360dp) | Non-semantic `<div onclick>` fare cards, 2.1:1 low-contrast badges, 200%-zoom sticky footer occlusion |
| `shift-roster` | Workplace Shift & Leave Swap Portal | 94 / 100 | Amina (+35% i18n / Plain Language) | Visual-only switches missing `role="switch"` / `aria-checked`, color-only urgent pills, +35% header clipping |

Users can also paste **Custom HTML/CSS** directly in the studio drawer or load a public webpage via the SSRF-hardened **URL Loader** (`POST /api/fetch-target`).

---

## Backend HTTP API Endpoints

| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/health` | Service status, configured Gemini models, rate-limit settings, and key readiness (`gemini_key_configured`) |
| `GET /api/targets` | Returns the 3 built-in realistic showcase target HTML applications |
| `POST /api/fetch-target` | SSRF-filtered, CSP-sanitized public webpage fetcher (8s timeout, 512 KB cap) |
| `POST /api/triage` | 4-rubric calibrated `gemini-decision-2` evaluation over a `ProbeSnapshot` |
| `POST /api/persona/step` | Stateful multi-turn `gemini-helium` persona step (`store: true`, `previous_interaction_id`) |
| `POST /api/tts` | `gemini-3.8-flash-tts` screen-reader WAV audio synthesis with SHA-256 cache |
| `POST /api/remediate` | Surgical patch generation (`gemini-helium` / `gemini-4-neon`) + multi-hunk Unified Git Diff |

---

## Security & Resilience Design

- **Server-Side Secret Isolation:** `GEMINI_API_KEY` is read strictly from environment variables (`.env` locally, Cloud Run env config in production), never bundled into `web/dist` or exposed to clients, and redacted from upstream error logs.
- **Deprecated Model Guard:** `AppConfig::sanitize_model` blocks deprecated models (`gemini-4-argon`, `gemini-2.5-*`, `gemini-2.0-*`, `gemini-1.*`) and falls back safely to late-2026 models.
- **Strict DNS-First SSRF Protection (`POST /api/fetch-target`):** Allows only `http://` (port 80) and `https://` (port 443) without embedded credentials; resolves DNS before connecting and blocks loopback (`127.0.0.0/8`, `::1`), RFC1918 private networks (`10/8`, `172.16/12`, `192.168/16`), link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), and IPv6 local/multicast ranges on every redirect hop (max 3 hops). Injects a restrictive sandbox CSP `<meta>` into fetched HTML.
- **Sandboxed Execution:** Both *Before* and *After* target previews execute inside `<iframe sandbox="allow-scripts">` (opaque origin, no `allow-same-origin` privilege escalation).
- **Abuse & Reliability Controls:** Per-IP token-bucket rate limiter (`RATE_LIMIT_PER_MIN`, default `90`, honoring `X-Forwarded-For` on Cloud Run), `256 KB` API request payload cap, `120s` Gemini HTTP timeout, and exponential backoff with random jitter on `HTTP 429/502/503/504` (up to 3 retries).
- **Minimal Hardened Container:** Multi-stage `Dockerfile` builds `web/dist` and cross-compiles a static `x86_64-unknown-linux-musl` Rust binary (`reqwest` with `rustls-tls-webpki-roots`), packaged into `FROM scratch` running as unprivileged user `65532:65532`.

---

## Local Development & Verification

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
npm test          # Vitest suite (DOM physics probe, diff parser, timeline state)
npm run build     # TypeScript check + production Vite bundle into web/dist
cd ..
```

### 3. Lint, Test & Run the Rust Server
```bash
cargo clippy --all-targets -- -D warnings
cargo test        # Deterministic unit + in-process mock HTTP integration tests
cargo run
```
Open `http://localhost:8080` and click **Run Full Closed-Loop Demo**.

---

## License

MIT License. See `Cargo.toml` and repository files for open-source dependency attributions.
