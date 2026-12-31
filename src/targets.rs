use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct TargetApp {
    pub id: String,
    pub title: String,
    pub category: String,
    pub default_persona: String,
    pub user_goal: String,
    pub naive_linter_score: u8,
    pub html: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct TargetsResponse {
    pub targets: Vec<TargetApp>,
}

pub fn builtin_targets() -> Vec<TargetApp> {
    vec![
        TargetApp {
            id: "civic-permit".to_string(),
            title: "Municipal Housing & Utility Assistance Portal".to_string(),
            category: "Civic Services".to_string(),
            default_persona: "maya".to_string(),
            user_goal: "Open the document upload help dialog, check the instructions, close it cleanly, and submit the Winter Heating Assistance application.".to_string(),
            naive_linter_score: 96,
            html: CIVIC_PERMIT_HTML.to_string(),
        },
        TargetApp {
            id: "transit-kiosk".to_string(),
            title: "Regional Rail & Bus Pass Kiosk".to_string(),
            category: "Public Transit".to_string(),
            default_persona: "arthur".to_string(),
            user_goal: "Select the Off-Peak Regional Day Pass fare tier, read its validity badge, and confirm ticket purchase.".to_string(),
            naive_linter_score: 98,
            html: TRANSIT_KIOSK_HTML.to_string(),
        },
        TargetApp {
            id: "shift-roster".to_string(),
            title: "Workplace Shift & Leave Swap Portal".to_string(),
            category: "Workforce Ops".to_string(),
            default_persona: "amina".to_string(),
            user_goal: "Enable weekend swap availability, identify the urgent uncovered shift, and submit a shift swap request.".to_string(),
            naive_linter_score: 94,
            html: SHIFT_ROSTER_HTML.to_string(),
        },
    ]
}

const CIVIC_PERMIT_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Municipal Housing &amp; Utility Assistance Portal</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #f4f6f9;
      color: #0f172a;
      line-height: 1.45;
    }
    .civic-header {
      background: #102a43;
      color: #f8fafc;
      padding: 10px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      border-bottom: 3px solid #2563eb;
    }
    .civic-brand {
      display: flex;
      align-items: center;
      gap: 9px;
      font-weight: 700;
      font-size: 0.92rem;
      white-space: nowrap;
    }
    .civic-crest {
      width: 26px;
      height: 26px;
      border-radius: 6px;
      background: #2563eb;
      display: inline-grid;
      place-items: center;
      font-size: 0.72rem;
      font-weight: 800;
      color: #ffffff;
    }
    .header-tools {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .header-link {
      background: #1e3a5f;
      color: #e2e8f0;
      border: 1px solid #33557f;
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 0.76rem;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }
    .icon-btn {
      width: 32px;
      height: 32px;
      border-radius: 6px;
      border: 1px solid #486581;
      background: #1e3a5f;
      color: #f8fafc;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
    }
    .icon-btn-light {
      width: 30px;
      height: 30px;
      border-radius: 6px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      color: #334155;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
    }
    main {
      max-width: 580px;
      margin: 0 auto;
      padding: 14px 16px 24px;
    }
    .case-banner {
      background: #ffffff;
      border: 1px solid #d9e2ec;
      border-radius: 10px;
      padding: 14px 16px;
      box-shadow: 0 2px 6px rgba(15, 23, 42, 0.05);
    }
    h1 {
      margin: 0 0 6px;
      font-size: 1.12rem;
      color: #102a43;
    }
    .legal-notice {
      margin: 0 0 12px;
      font-size: 0.8rem;
      color: #334e68;
      background: #f0f4f8;
      border-left: 3px solid #2563eb;
      padding: 8px 10px;
      border-radius: 4px;
    }
    .field-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin-bottom: 12px;
    }
    @media (max-width: 420px) {
      .field-grid { grid-template-columns: 1fr; }
    }
    label {
      display: block;
      font-size: 0.76rem;
      font-weight: 600;
      color: #243b53;
      margin-bottom: 4px;
    }
    input[type="text"],
    select {
      width: 100%;
      padding: 8px 10px;
      border: 1px solid #bcccdc;
      border-radius: 6px;
      font-size: 0.84rem;
      color: #102a43;
      background: #ffffff;
    }
    .upload-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      background: #f8fafc;
      border: 1px dashed #9fb3c8;
      border-radius: 8px;
      padding: 9px 11px;
      margin-bottom: 12px;
      font-size: 0.8rem;
      color: #334e68;
    }
    .upload-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .cta-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-top: 12px;
      overflow: hidden;
    }
    .submit-cta {
      background: #1d4ed8;
      color: #ffffff;
      border: none;
      border-radius: 7px;
      padding: 10px 14px;
      font-size: 0.84rem;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      overflow: hidden;
      max-width: 192px;
      flex-shrink: 0;
    }
    .status-line {
      font-size: 0.78rem;
      color: #1e40af;
      font-weight: 600;
    }
    .modal-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(16, 42, 67, 0.72);
      align-items: center;
      justify-content: center;
      z-index: 90;
      padding: 14px;
    }
    .modal-backdrop.open { display: flex; }
    .modal-panel {
      width: 100%;
      max-width: 370px;
      background: #ffffff;
      border-radius: 10px;
      padding: 16px;
      box-shadow: 0 20px 44px rgba(15, 23, 42, 0.35);
    }
    .modal-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 8px;
    }
    .modal-head h2 {
      margin: 0;
      font-size: 0.96rem;
      color: #102a43;
    }
    .modal-desc {
      margin: 0 0 10px;
      font-size: 0.79rem;
      color: #486581;
    }
    .modal-submit {
      margin-top: 10px;
      width: 100%;
      padding: 9px 12px;
      background: #1d4ed8;
      color: #ffffff;
      border: none;
      border-radius: 6px;
      font-weight: 600;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <header class="civic-header">
    <div class="civic-brand">
      <span class="civic-crest" aria-hidden="true">MH</span>
      <span>Metro Civic Housing Portal</span>
    </div>
    <div class="header-tools">
      <button type="button" class="header-link" id="btn-ordinance">Ordinance §44-B</button>
      <button type="button" class="icon-btn" id="open-help-modal">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
          <circle cx="12" cy="12" r="10"></circle>
          <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path>
          <line x1="12" y1="17" x2="12.01" y2="17"></line>
        </svg>
      </button>
    </div>
  </header>

  <main>
    <section class="case-banner">
      <h1>Municipal Housing &amp; Utility Assistance Application</h1>
      <p class="legal-notice">
        Pursuant to Municipal Ordinance §44-B(iii), non-exempt domiciliary applicants must attest antecedent
        fiscal-quarter solvency thresholds and furnish corroborated arrears instrumentation prior to
        provisional disbursement adjudication.
      </p>

      <form id="relief-form" onsubmit="return false;">
        <div class="field-grid">
          <div>
            <label for="account-no">Utility Account Number</label>
            <input type="text" id="account-no" value="UTL-88421-W" />
          </div>
          <div>
            <label for="benefit-program">Assistance Allocation Tier</label>
            <select id="benefit-program">
              <option value="winter">Winter Heating Assistance (€180)</option>
              <option value="arrears">Municipal Arrears Deferral (€240)</option>
            </select>
          </div>
        </div>

        <div class="upload-strip">
          <span id="upload-label">Income attestation packet: pending verification</span>
          <div class="upload-actions">
            <button type="button" class="icon-btn-light" id="attach-doc-btn">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path>
              </svg>
            </button>
          </div>
        </div>

        <div class="cta-bar">
          <span class="status-line" id="submission-status">Ready for attestation</span>
          <button type="button" class="submit-cta" id="submit-relief-btn">Submit Provisional Relief Adjudication</button>
        </div>
      </form>
    </section>
  </main>

  <div class="modal-backdrop" id="help-modal" role="dialog" aria-modal="true" data-focus-trap="true">
    <div class="modal-panel">
      <div class="modal-head">
        <h2>Document Upload &amp; Eligibility Help</h2>
        <button type="button" class="icon-btn-light" id="modal-close-icon">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>
      <p class="modal-desc">
        Submit your antecedent municipal dossier token to corroborate household solvency before adjudication.
      </p>
      <label for="case-ref">Municipal Dossier Reference</label>
      <input type="text" id="case-ref" placeholder="DOS-2026-0091" />
      <button type="button" class="modal-submit" id="modal-validate">Validate Dossier Token</button>
    </div>
  </div>

  <script>
    (function () {
      var helpBtn = document.getElementById('open-help-modal');
      var attachBtn = document.getElementById('attach-doc-btn');
      var modal = document.getElementById('help-modal');
      var caseInput = document.getElementById('case-ref');
      var validateBtn = document.getElementById('modal-validate');
      var statusEl = document.getElementById('submission-status');
      var uploadLabel = document.getElementById('upload-label');
      var submitBtn = document.getElementById('submit-relief-btn');
      var ordinanceBtn = document.getElementById('btn-ordinance');

      function openModal() {
        modal.classList.add('open');
        caseInput.focus();
      }

      helpBtn.addEventListener('click', openModal);
      attachBtn.addEventListener('click', openModal);
      ordinanceBtn.addEventListener('click', function () {
        statusEl.textContent = 'Ordinance §44-B(iii) attestation required prior to disbursement.';
      });

      validateBtn.addEventListener('click', function () {
        uploadLabel.textContent = 'Dossier token checked (' + (caseInput.value || 'pending') + ')';
      });

      // Intentional keyboard focus trap: loops Tab between input and validate button and ignores Escape.
      modal.addEventListener('keydown', function (e) {
        if (e.key === 'Tab') {
          e.preventDefault();
          if (document.activeElement === caseInput) {
            validateBtn.focus();
          } else {
            caseInput.focus();
          }
        }
      });

      submitBtn.addEventListener('click', function () {
        statusEl.textContent = 'Application submitted — Reference #MH-2026-4091';
      });
    })();
  </script>
</body>
</html>"#;

const TRANSIT_KIOSK_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Regional Rail &amp; Bus Pass Kiosk</title>
  <style>
    * { box-sizing: border-box; }
    html { font-size: 15px; }
    body {
      margin: 0;
      font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #f1f5f9;
      color: #0f172a;
      line-height: 1.4;
    }
    .kiosk-header {
      background: #0b2545;
      color: #ffffff;
      padding: 0.65rem 1rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }
    .kiosk-brand {
      font-weight: 800;
      font-size: 0.95rem;
      letter-spacing: -0.01em;
    }
    .station-tag {
      font-size: 0.74rem;
      background: #133c6d;
      color: #dbeafe;
      padding: 0.2rem 0.55rem;
      border-radius: 999px;
    }
    main {
      max-width: 560px;
      margin: 0 auto;
      padding: 0.75rem 1rem 0.5rem;
    }
    h1 {
      margin: 0 0 0.25rem;
      font-size: 1.08rem;
      color: #0f172a;
    }
    .kiosk-sub {
      margin: 0 0 0.65rem;
      font-size: 0.8rem;
      color: #475569;
    }
    .fare-grid {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      margin-bottom: 0.7rem;
    }
    .fare-card {
      background: #ffffff;
      border: 2px solid #cbd5e1;
      border-radius: 10px;
      padding: 0.6rem 0.85rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      cursor: pointer;
      transition: border-color 120ms ease, background 120ms ease;
    }
    .fare-card.selected {
      border-color: #2563eb;
      background: #eff6ff;
    }
    .fare-name {
      font-weight: 700;
      font-size: 0.88rem;
      color: #0f172a;
      display: block;
    }
    /* Deliberate ~2.1:1 contrast ratio (#9ea9b8 on #eef2f6) */
    .fare-badge {
      display: inline-block;
      margin-top: 0.2rem;
      background: #eef2f6;
      color: #9ea9b8;
      padding: 0.14rem 0.48rem;
      border-radius: 999px;
      font-size: 0.74rem;
      font-weight: 600;
    }
    .fare-price {
      font-weight: 800;
      font-size: 1rem;
      color: #1e3a8a;
      white-space: nowrap;
    }
    .checkout-panel {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      margin-top: 0.55rem;
    }
    .kiosk-status {
      font-size: 0.78rem;
      color: #334155;
      font-weight: 600;
    }
    .confirm-btn {
      background: #1d4ed8;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 0.65rem 1.05rem;
      font-size: 0.86rem;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
    }
    /* Fixed bottom bar overlaps the Confirm & Pay button, especially at 200% zoom */
    .sticky-checkout {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      min-height: 82px;
      background: rgba(11, 37, 69, 0.97);
      color: #f8fafc;
      border-top: 2px solid #38bdf8;
      padding: 0.75rem 1rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      z-index: 50;
      font-size: 0.84rem;
    }
    .sticky-total {
      font-weight: 800;
      color: #7dd3fc;
      font-size: 0.95rem;
    }
  </style>
</head>
<body>
  <header class="kiosk-header">
    <span class="kiosk-brand">RegioRail &amp; Bus Kiosk</span>
    <span class="station-tag">Central Terminal · Zones A–C</span>
  </header>

  <main>
    <h1>Select Your Transit Pass</h1>
    <p class="kiosk-sub">Choose a fare option below to issue an instant mobile or printed QR ticket.</p>

    <div class="fare-grid">
      <div class="fare-card" id="fare-single" data-fare="single" onclick="selectFare('single', 'Single Zone Ride', '€4.80')">
        <div>
          <span class="fare-name">Single Zone Ride</span>
          <span class="fare-badge">Valid 60 min · Zone A only</span>
        </div>
        <span class="fare-price">€4.80</span>
      </div>

      <div class="fare-card" id="fare-offpeak" data-fare="offpeak" onclick="selectFare('offpeak', 'Off-Peak Regional Day Pass', '€12.50')">
        <div>
          <span class="fare-name">Off-Peak Regional Day Pass</span>
          <span class="fare-badge">Valid after 09:00 · Zones A–C Rail &amp; Bus</span>
        </div>
        <span class="fare-price">€12.50</span>
      </div>

      <div class="fare-card" id="fare-flex" data-fare="flex" onclick="selectFare('flex', '3-Day Commuter Flex Pass', '€29.00')">
        <div>
          <span class="fare-name">3-Day Commuter Flex Pass</span>
          <span class="fare-badge">Peak &amp; Off-Peak · 72h Unlimited</span>
        </div>
        <span class="fare-price">€29.00</span>
      </div>
    </div>

    <div class="checkout-panel">
      <span class="kiosk-status" id="kiosk-status">Selected: none</span>
      <button type="button" class="confirm-btn" id="confirm-pass-btn">Confirm &amp; Pay Pass</button>
    </div>
  </main>

  <footer class="sticky-checkout" id="sticky-checkout-bar">
    <div>
      <div>Contactless Terminal Ready</div>
      <div style="font-size:0.74rem;color:#cbd5e1;" id="sticky-selected-label">Tap a fare tier to begin</div>
    </div>
    <span class="sticky-total" id="sticky-total">€0.00</span>
  </footer>

  <script>
    var activeFare = null;
    function selectFare(key, label, price) {
      activeFare = { key: key, label: label, price: price };
      var cards = document.querySelectorAll('.fare-card');
      for (var i = 0; i < cards.length; i++) {
        cards[i].classList.toggle('selected', cards[i].getAttribute('data-fare') === key);
      }
      document.getElementById('kiosk-status').textContent = 'Selected: ' + label + ' (' + price + ')';
      document.getElementById('sticky-selected-label').textContent = label;
      document.getElementById('sticky-total').textContent = price;
    }
    document.getElementById('confirm-pass-btn').addEventListener('click', function () {
      if (!activeFare) {
        document.getElementById('kiosk-status').textContent = 'Please choose a fare tier first.';
        return;
      }
      document.getElementById('kiosk-status').textContent =
        'Pass issued: ' + activeFare.label + ' (' + activeFare.price + ') — QR Ticket Ready';
    });
  </script>
</body>
</html>"#;

const SHIFT_ROSTER_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Workplace Shift &amp; Leave Swap Portal</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #f8fafc;
      color: #0f172a;
      line-height: 1.45;
    }
    .roster-header {
      background: #111827;
      color: #f9fafb;
      padding: 10px 14px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      overflow: hidden;
    }
    .roster-brand {
      font-weight: 800;
      font-size: 0.9rem;
      white-space: nowrap;
      flex-shrink: 0;
    }
    /* Rigid flex nav clips labels under +35% Dutch/German expansion and compact viewports */
    .roster-nav {
      display: flex;
      flex-wrap: nowrap;
      gap: 6px;
      overflow: hidden;
      min-width: 0;
    }
    .nav-tab {
      flex: 0 0 auto;
      max-width: 112px;
      height: 34px;
      background: #1f2937;
      color: #e5e7eb;
      border: 1px solid #374151;
      border-radius: 6px;
      padding: 0 10px;
      font-size: 0.76rem;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      cursor: pointer;
    }
    main {
      max-width: 580px;
      margin: 0 auto;
      padding: 14px 16px 22px;
    }
    h1 {
      margin: 0 0 4px;
      font-size: 1.12rem;
    }
    .policy-jargon {
      margin: 0 0 12px;
      font-size: 0.79rem;
      color: #475569;
    }
    .panel {
      background: #ffffff;
      border: 1px solid #dbe2ea;
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 12px;
    }
    .panel-title {
      margin: 0 0 8px;
      font-size: 0.84rem;
      font-weight: 700;
      color: #1e293b;
    }
    .pref-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 7px 0;
      border-bottom: 1px solid #f1f5f9;
      font-size: 0.84rem;
    }
    .pref-row:last-child { border-bottom: none; }
    /* Visual-only custom switch without role="switch", aria-checked, or keyboard focusability */
    .custom-switch {
      width: 38px;
      height: 22px;
      border-radius: 999px;
      background: #cbd5e1;
      position: relative;
      cursor: pointer;
      flex-shrink: 0;
      transition: background 150ms ease;
    }
    .custom-switch.on { background: #2563eb; }
    .custom-switch::after {
      content: "";
      position: absolute;
      top: 3px;
      left: 3px;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      background: #ffffff;
      transition: transform 150ms ease;
    }
    .custom-switch.on::after { transform: translateX(16px); }
    .shift-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 10px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      margin-bottom: 8px;
      font-size: 0.82rem;
    }
    .shift-left {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    /* Color-only status indicators with no accessible status label */
    .status-dot {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      display: inline-block;
      flex-shrink: 0;
    }
    .dot-urgent { background: #ef4444; }
    .dot-review { background: #f59e0b; }
    .dot-covered { background: #22c55e; }
    .sla-pill {
      display: inline-block;
      background: #f3f4f6;
      color: #9ca3af;
      font-size: 0.72rem;
      font-weight: 600;
      padding: 2px 7px;
      border-radius: 999px;
    }
    .swap-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-top: 10px;
    }
    .swap-btn {
      background: #1d4ed8;
      color: #ffffff;
      border: none;
      border-radius: 7px;
      padding: 9px 14px;
      font-size: 0.82rem;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      overflow: hidden;
      max-width: 185px;
    }
    .feedback {
      font-size: 0.79rem;
      color: #1e40af;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <header class="roster-header">
    <span class="roster-brand">ShiftGrid Ops</span>
    <nav class="roster-nav" aria-label="Roster navigation">
      <button type="button" class="nav-tab" id="tab-roster">My Shift Schedule</button>
      <button type="button" class="nav-tab" id="tab-swaps">Swap Marketplace</button>
      <button type="button" class="nav-tab" id="tab-overtime">Leave &amp; Overtime</button>
      <button type="button" class="nav-tab" id="tab-policy">Coverage Policy</button>
    </nav>
  </header>

  <main>
    <h1>Shift Swap &amp; Coverage Board</h1>
    <p class="policy-jargon">
      Contingent SLA-Tier-2 coverage reassignments require bilateral shift-swap concurrence and
      remunerated differential ratification prior to roster lock-in.
    </p>

    <section class="panel">
      <h2 class="panel-title">Availability Preferences</h2>
      <div class="pref-row">
        <span>Weekend swap availability</span>
        <div class="custom-switch" id="toggle-weekend-swap" data-switch="true" onclick="togglePref(this, 'Weekend swap availability')"></div>
      </div>
      <div class="pref-row">
        <span>Instant shift-fill notifications</span>
        <div class="custom-switch on" id="toggle-sms-alerts" data-switch="true" onclick="togglePref(this, 'Instant shift-fill notifications')"></div>
      </div>
    </section>

    <section class="panel">
      <h2 class="panel-title">Open Department Shifts</h2>
      <div class="shift-row">
        <div class="shift-left">
          <span class="status-dot dot-urgent"></span>
          <span><strong>Sat 14:00–22:00</strong> · Ward B Intake</span>
        </div>
        <span class="sla-pill">Tier-2 SLA</span>
      </div>
      <div class="shift-row">
        <div class="shift-left">
          <span class="status-dot dot-review"></span>
          <span><strong>Sun 07:00–15:00</strong> · Front Desk</span>
        </div>
        <span class="sla-pill">Pending</span>
      </div>
      <div class="shift-row">
        <div class="shift-left">
          <span class="status-dot dot-covered"></span>
          <span><strong>Mon 09:00–17:00</strong> · Logistics</span>
        </div>
        <span class="sla-pill">Staffed</span>
      </div>

      <div class="swap-actions">
        <span class="feedback" id="roster-feedback">Weekend swap is currently off</span>
        <button type="button" class="swap-btn" id="request-swap-btn">Request Urgent Shift Swap</button>
      </div>
    </section>
  </main>

  <script>
    function togglePref(el, label) {
      el.classList.toggle('on');
      var on = el.classList.contains('on');
      document.getElementById('roster-feedback').textContent = label + ': ' + (on ? 'enabled' : 'disabled');
    }
    document.getElementById('request-swap-btn').addEventListener('click', function () {
      var weekendOn = document.getElementById('toggle-weekend-swap').classList.contains('on');
      document.getElementById('roster-feedback').textContent = weekendOn
        ? 'Swap request queued for Shift #SR-418 (Sat 14:00–22:00)'
        : 'Enable weekend swap availability before requesting Saturday coverage.';
    });
  </script>
</body>
</html>"#;

#[cfg(test)]
mod tests {
    use super::builtin_targets;

    #[test]
    fn provides_all_three_showcase_targets_with_expected_ids_and_barriers() {
        let targets = builtin_targets();
        assert_eq!(targets.len(), 3);

        let ids: Vec<&str> = targets.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, vec!["civic-permit", "transit-kiosk", "shift-roster"]);

        for t in &targets {
            assert!(!t.title.is_empty());
            assert!(!t.category.is_empty());
            assert!(!t.user_goal.is_empty());
            assert!(t.naive_linter_score >= 90);
            assert!(t.html.contains("<!doctype html>"));
            assert!(t.html.contains("<html lang=\"en\">"));
            assert!(t.html.contains("<main>"));
            assert!(t.html.contains("<h1>"));
        }

        // Verify signature barriers exist in each showcase target
        assert!(targets[0].html.contains("data-focus-trap=\"true\""));
        assert!(targets[0].html.contains("Ordinance §44-B"));

        assert!(targets[1].html.contains("class=\"fare-card\""));
        assert!(targets[1].html.contains("onclick="));
        assert!(targets[1].html.contains("sticky-checkout"));

        assert!(targets[2].html.contains("data-switch=\"true\""));
        assert!(targets[2].html.contains("roster-nav"));
        assert!(targets[2].html.contains("dot-urgent"));
    }
}
