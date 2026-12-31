/**
 * Built-in diagnostic sandbox pair used on initial studio boot (and when /api/targets
 * is not yet mounted) so the Split-Stage Studio and DOM Physics/A11y Probe work
 * end-to-end immediately with real barriers vs. a clean remediated counterpart.
 */
export const DEFAULT_BEFORE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Civic Utility Relief Portal (Unremediated)</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      padding-bottom: 44px;
    }
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 14px;
      background: #0f172a;
      color: #f8fafc;
      overflow: hidden;
    }
    .brand { font-weight: 700; font-size: 0.95rem; white-space: nowrap; }
    .nav-actions { display: flex; gap: 6px; flex-wrap: nowrap; overflow: hidden; }
    .nav-pill {
      background: #1e293b;
      color: #e2e8f0;
      border: 1px solid #334155;
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 0.78rem;
      white-space: nowrap;
      overflow: hidden;
      max-width: 118px;
      cursor: pointer;
    }
    .icon-btn {
      width: 30px;
      height: 30px;
      border-radius: 6px;
      border: 1px solid #475569;
      background: #1e293b;
      color: #e2e8f0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
    }
    main { padding: 16px; max-width: 560px; margin: 0 auto; }
    h1 { margin: 0 0 6px; font-size: 1.2rem; }
    .jargon { font-size: 0.85rem; color: #334155; margin: 0 0 14px; line-height: 1.45; }
    .status-badge {
      display: inline-block;
      background: #f1f5f9;
      color: #9aa4b2;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 0.78rem;
      font-weight: 600;
      margin-bottom: 14px;
    }
    .tier-card {
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      background: #ffffff;
      padding: 12px 14px;
      margin-bottom: 12px;
      cursor: pointer;
    }
    .tier-card.selected { border-color: #2563eb; background: #eff6ff; }
    .row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      padding: 10px 14px;
      margin-bottom: 14px;
    }
    .custom-switch {
      width: 38px;
      height: 22px;
      border-radius: 999px;
      background: #cbd5e1;
      position: relative;
      cursor: pointer;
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
    .submit-wrap { margin-top: 26px; display: flex; gap: 10px; align-items: center; }
    .submit-btn {
      background: #1d4ed8;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 10px 16px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      overflow: hidden;
      max-width: 220px;
    }
    .sticky-bar {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      height: 62px;
      background: rgba(15, 23, 42, 0.96);
      color: #e2e8f0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 16px;
      font-size: 0.82rem;
      z-index: 40;
    }
    .modal-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.68);
      align-items: center;
      justify-content: center;
      z-index: 90;
    }
    .modal-backdrop.open { display: flex; }
    .modal-box {
      width: 88%;
      max-width: 360px;
      background: #ffffff;
      border-radius: 12px;
      padding: 16px;
      box-shadow: 0 20px 40px rgba(0, 0, 0, 0.35);
    }
    .modal-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
    .modal-input { width: 100%; padding: 8px; border: 1px solid #cbd5e1; border-radius: 6px; margin-bottom: 10px; }
  </style>
</head>
<body>
  <header class="topbar">
    <span class="brand">CivicRelief</span>
    <div class="nav-actions">
      <button type="button" class="nav-pill" id="nav-eligibility">Eligibility Criteria</button>
      <button type="button" class="nav-pill" id="nav-documents">Required Documentation</button>
      <button type="button" class="icon-btn" id="open-help-modal">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="10"></circle>
          <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path>
          <line x1="12" y1="17" x2="12.01" y2="17"></line>
        </svg>
      </button>
    </div>
  </header>

  <main>
    <h1>Municipal Utility Assistance Application</h1>
    <p class="jargon">Pursuant to Municipal Ordinance 44-B, non-exempt domiciliary applicants must attest household solvency thresholds prior to disbursement adjudication.</p>
    <span class="status-badge">Priority Window: 48h Remaining</span>

    <div class="tier-card" id="tier-winter" onclick="this.classList.toggle('selected'); document.getElementById('selection-msg').textContent = this.classList.contains('selected') ? 'Winter Heating Credit selected' : 'No credit selected';">
      <strong>Winter Heating Credit (€180)</strong>
      <div style="font-size:0.82rem;color:#475569;margin-top:4px;">Click card to include seasonal utility subsidy.</div>
    </div>

    <div class="row">
      <span>SMS status notifications</span>
      <div class="custom-switch" id="sms-toggle" data-switch="true" onclick="this.classList.toggle('on')"></div>
    </div>

    <div id="selection-msg" style="font-size:0.82rem;color:#334155;">No credit selected</div>

    <div class="submit-wrap">
      <button type="button" class="submit-btn" id="submit-application" onclick="document.getElementById('selection-msg').textContent='Application queued for review.';">Submit Relief Application</button>
    </div>
  </main>

  <div class="sticky-bar" id="sticky-summary">
    <span>Estimated relief: €180.00</span>
    <span>Session 04:12</span>
  </div>

  <div class="modal-backdrop" id="help-modal" role="dialog" aria-modal="true" data-focus-trap="true">
    <div class="modal-box">
      <div class="modal-head">
        <strong>Upload Income Attestation</strong>
        <button type="button" class="icon-btn" id="modal-x-btn">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>
      <p style="font-size:0.82rem;color:#475569;margin-top:0;">Enter your municipal case reference before continuing.</p>
      <input type="text" class="modal-input" id="case-ref" placeholder="Reference ID" />
      <button type="button" id="modal-save" style="padding:8px 12px;background:#1d4ed8;color:#fff;border:none;border-radius:6px;">Validate Reference</button>
    </div>
  </div>

  <script>
    (function () {
      var openBtn = document.getElementById('open-help-modal');
      var modal = document.getElementById('help-modal');
      var input = document.getElementById('case-ref');
      var saveBtn = document.getElementById('modal-save');
      openBtn.addEventListener('click', function () {
        modal.classList.add('open');
        input.focus();
      });
      // Deliberate focus trap: wraps Tab inside modal and ignores Escape!
      modal.addEventListener('keydown', function (e) {
        if (e.key === 'Tab') {
          e.preventDefault();
          if (document.activeElement === input) {
            saveBtn.focus();
          } else {
            input.focus();
          }
        }
      });
    })();
  </script>
</body>
</html>`;

export const DEFAULT_AFTER_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Civic Utility Relief Portal (Remediated)</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      background: #f8fafc;
      color: #0f172a;
    }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 14px;
      background: #0f172a;
      color: #f8fafc;
    }
    .brand { font-weight: 700; font-size: 0.95rem; }
    .nav-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .nav-pill {
      background: #1e293b;
      color: #f8fafc;
      border: 1px solid #475569;
      border-radius: 8px;
      padding: 10px 14px;
      min-height: 44px;
      font-size: 0.85rem;
      cursor: pointer;
    }
    main { padding: 16px; max-width: 560px; margin: 0 auto; }
    h1 { margin: 0 0 8px; font-size: 1.25rem; }
    .plain-copy { font-size: 0.92rem; color: #1e293b; margin: 0 0 14px; line-height: 1.5; }
    .status-badge {
      display: inline-block;
      background: #dcfce7;
      color: #14532d;
      border: 1px solid #86efac;
      padding: 6px 12px;
      border-radius: 999px;
      font-size: 0.82rem;
      font-weight: 700;
      margin-bottom: 14px;
    }
    .tier-btn {
      width: 100%;
      text-align: left;
      border: 2px solid #94a3b8;
      border-radius: 10px;
      background: #ffffff;
      color: #0f172a;
      padding: 14px 16px;
      min-height: 54px;
      margin-bottom: 12px;
      cursor: pointer;
      display: block;
    }
    .tier-btn[aria-pressed="true"] { border-color: #1d4ed8; background: #eff6ff; }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      padding: 10px 14px;
      margin-bottom: 14px;
    }
    .switch-btn {
      min-width: 56px;
      min-height: 44px;
      border-radius: 999px;
      border: 2px solid #475569;
      background: #e2e8f0;
      color: #0f172a;
      font-weight: 700;
      font-size: 0.8rem;
      cursor: pointer;
      padding: 0 12px;
    }
    .switch-btn[aria-checked="true"] {
      background: #1d4ed8;
      border-color: #1e40af;
      color: #ffffff;
    }
    .submit-wrap { margin-top: 18px; margin-bottom: 18px; }
    .submit-btn {
      background: #1d4ed8;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 12px 18px;
      min-height: 48px;
      font-weight: 700;
      cursor: pointer;
      max-width: 100%;
    }
    .summary-footer {
      background: #0f172a;
      color: #f8fafc;
      border-radius: 10px;
      padding: 12px 16px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 8px;
      font-size: 0.85rem;
    }
    .modal-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.72);
      align-items: center;
      justify-content: center;
      z-index: 90;
    }
    .modal-backdrop.open { display: flex; }
    .modal-box {
      width: 92%;
      max-width: 380px;
      background: #ffffff;
      border-radius: 12px;
      padding: 18px;
      box-shadow: 0 20px 40px rgba(0, 0, 0, 0.35);
    }
    .modal-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 10px; }
    .close-btn {
      min-width: 44px;
      min-height: 44px;
      border-radius: 8px;
      border: 1px solid #475569;
      background: #f1f5f9;
      color: #0f172a;
      font-weight: 700;
      cursor: pointer;
      padding: 0 12px;
    }
    .modal-input { width: 100%; min-height: 44px; padding: 10px; border: 1px solid #64748b; border-radius: 8px; margin-bottom: 12px; }
  </style>
</head>
<body>
  <header class="topbar">
    <span class="brand">CivicRelief</span>
    <nav class="nav-actions" aria-label="Portal sections">
      <button type="button" class="nav-pill" id="nav-eligibility">Eligibility</button>
      <button type="button" class="nav-pill" id="nav-documents">Documents</button>
      <button type="button" class="nav-pill" id="open-help-modal" aria-label="Open help and document upload dialog">Help &amp; Upload</button>
    </nav>
  </header>

  <main>
    <h1>Apply for Utility Bill Help</h1>
    <p class="plain-copy">Confirm your household income to receive help paying your winter heating bill. Most applications are reviewed within 2 business days.</p>
    <span class="status-badge">Priority Window: 48h Remaining</span>

    <button type="button" class="tier-btn" id="tier-winter" aria-pressed="false">
      <strong>Winter Heating Credit (€180)</strong>
      <div style="font-size:0.84rem;color:#334155;margin-top:4px;">Select to include the seasonal heating bill credit.</div>
    </button>

    <div class="row">
      <span id="sms-label">SMS status updates</span>
      <button type="button" class="switch-btn" id="sms-toggle" role="switch" aria-checked="false" aria-labelledby="sms-label">Off</button>
    </div>

    <div id="selection-msg" role="status" aria-live="polite" style="font-size:0.88rem;color:#1e293b;">No credit selected yet.</div>

    <div class="submit-wrap">
      <button type="button" class="submit-btn" id="submit-application">Submit Relief Application</button>
    </div>

    <footer class="summary-footer">
      <span>Estimated relief: €180.00</span>
      <span>Session active</span>
    </footer>
  </main>

  <div class="modal-backdrop" id="help-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <div class="modal-box">
      <div class="modal-head">
        <strong id="modal-title">Upload Income Proof</strong>
        <button type="button" class="close-btn" id="modal-close-btn" data-dismiss="modal" aria-label="Close help dialog">Close</button>
      </div>
      <label for="case-ref" style="display:block;font-size:0.85rem;margin-bottom:6px;">Municipal case reference</label>
      <input type="text" class="modal-input" id="case-ref" placeholder="e.g. CR-2026-8812" />
      <button type="button" class="submit-btn" id="modal-save">Save Reference</button>
    </div>
  </div>

  <script>
    (function () {
      var openBtn = document.getElementById('open-help-modal');
      var closeBtn = document.getElementById('modal-close-btn');
      var modal = document.getElementById('help-modal');
      var input = document.getElementById('case-ref');
      var tierBtn = document.getElementById('tier-winter');
      var smsBtn = document.getElementById('sms-toggle');
      var msg = document.getElementById('selection-msg');
      var submitBtn = document.getElementById('submit-application');

      function closeModal() {
        modal.classList.remove('open');
        openBtn.focus();
      }
      openBtn.addEventListener('click', function () {
        modal.classList.add('open');
        input.focus();
      });
      closeBtn.addEventListener('click', closeModal);
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && modal.classList.contains('open')) {
          closeModal();
        }
      });
      tierBtn.addEventListener('click', function () {
        var next = tierBtn.getAttribute('aria-pressed') !== 'true';
        tierBtn.setAttribute('aria-pressed', String(next));
        msg.textContent = next ? 'Winter Heating Credit (€180) selected.' : 'No credit selected yet.';
      });
      smsBtn.addEventListener('click', function () {
        var next = smsBtn.getAttribute('aria-checked') !== 'true';
        smsBtn.setAttribute('aria-checked', String(next));
        smsBtn.textContent = next ? 'On' : 'Off';
      });
      submitBtn.addEventListener('click', function () {
        msg.textContent = 'Application submitted cleanly.';
      });
    })();
  </script>
</body>
</html>`;
