import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { DEFAULT_AFTER_HTML, DEFAULT_BEFORE_HTML } from '../fixtures/sandboxPreview';
import { buildSandboxedSrcdoc } from './iframeInjector';
import { createProbeInWindow } from './probeEvaluator';

function mockRect(
  el: Element,
  rect: { left: number; top: number; width: number; height: number }
): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: rect.left,
      y: rect.top,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => rect,
    }),
  });
}

describe('Deterministic Iframe DOM Physics & A11y Probe', () => {
  it('produces SPEC.md ProbeSnapshot contract with stable data-bz-id and detects core defects', () => {
    const dom = new JSDOM(DEFAULT_BEFORE_HTML, {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
    });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 360, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 640, configurable: true });

    // Assign realistic bounding rects for physics assertions in jsdom
    const helpBtn = doc.getElementById('open-help-modal')!;
    const navDocs = doc.getElementById('nav-documents')!;
    const tierCard = doc.getElementById('tier-winter')!;
    const submitBtn = doc.getElementById('submit-application')!;
    const stickyBar = doc.getElementById('sticky-summary')!;
    const smsToggle = doc.getElementById('sms-toggle')!;

    mockRect(helpBtn, { left: 320, top: 10, width: 30, height: 30 });
    mockRect(navDocs, { left: 260, top: 10, width: 140, height: 28 }); // overflows 360px viewport!
    mockRect(tierCard, { left: 16, top: 160, width: 328, height: 64 });
    mockRect(smsToggle, { left: 290, top: 240, width: 38, height: 22 });
    mockRect(submitBtn, { left: 16, top: 585, width: 200, height: 42 }); // covered by stickyBar!
    mockRect(stickyBar, { left: 0, top: 578, width: 360, height: 62 });

    const probe = createProbeInWindow(win, doc, { viewportMode: 'mobile_360' });
    const snap1 = probe.runProbe();
    const snap2 = probe.runProbe();

    // Contract shape
    expect(snap1.viewport_mode).toBe('mobile_360');
    expect(snap1.viewport_width).toBe(360);
    expect(snap1.viewport_height).toBe(640);
    expect(snap1.modal_trap_detected).toBe(false);
    expect(snap1.visible_copy_sample).toContain('Municipal Utility Assistance');
    expect(snap1.nodes.length).toBeGreaterThan(5);

    // Stable data-bz-id across consecutive probes
    const helpId1 = helpBtn.getAttribute('data-bz-id');
    expect(helpId1).toMatch(/^bz-\d+$/);
    expect(helpBtn.getAttribute('data-bz-id')).toBe(helpId1);
    expect(snap2.nodes.find((n) => n.node_id === helpId1)?.tag).toBe('button');

    // Defect detection assertions
    const defectKinds = new Set(snap1.defects.map((d) => d.kind));
    expect(defectKinds.has('unlabeled_control')).toBe(true);
    expect(defectKinds.has('keyboard_unreachable')).toBe(true);
    expect(defectKinds.has('missing_aria_state')).toBe(true);
    expect(defectKinds.has('small_touch_target')).toBe(true);
    expect(defectKinds.has('clipped_content')).toBe(true);
    expect(defectKinds.has('occluded_control')).toBe(true);
    expect(defectKinds.has('low_contrast')).toBe(true);

    // Occluded click should report blocked effect cleanly
    const submitId = submitBtn.getAttribute('data-bz-id')!;
    const blockedClick = probe.executeAction('CLICK_ID', submitId);
    expect(blockedClick.ok).toBe(false);
    expect(blockedClick.effect.toLowerCase()).toContain('occludes');
  });

  it('executes TAB, SHIFT_TAB, ENTER, CLICK_ID, and detects modal focus trap on ESCAPE', () => {
    const dom = new JSDOM(DEFAULT_BEFORE_HTML, {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
    });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    const probe = createProbeInWindow(win, doc, { viewportMode: 'desktop' });
    probe.runProbe();

    // Tab moves focus into sequential tab order
    const tab1 = probe.executeAction('TAB');
    expect(tab1.ok).toBe(true);
    expect(tab1.active_node_id).toBeTruthy();

    const tab2 = probe.executeAction('TAB');
    expect(tab2.active_node_id).not.toBe(tab1.active_node_id);

    const shiftTab = probe.executeAction('SHIFT_TAB');
    expect(shiftTab.active_node_id).toBe(tab1.active_node_id);

    // Open the trapped modal via CLICK_ID on #open-help-modal
    const helpBtnId = doc.getElementById('open-help-modal')!.getAttribute('data-bz-id')!;
    const openRes = probe.executeAction('CLICK_ID', helpBtnId);
    expect(openRes.ok).toBe(true);
    expect(doc.getElementById('help-modal')!.classList.contains('open')).toBe(true);
    expect(openRes.modal_trap_detected).toBe(true);

    // Press ESCAPE — trapped modal stays open and confirms focus trap
    const escRes = probe.executeAction('ESCAPE');
    expect(escRes.modal_trap_detected).toBe(true);
    expect(escRes.effect.toLowerCase()).toContain('focus trap');
    expect(escRes.snapshot.defects.some((d) => d.kind === 'focus_trap')).toBe(true);
  });

  it('verifies remediated After stage closes modal cleanly on ESCAPE and toggles ARIA switch via SPACE', () => {
    const dom = new JSDOM(DEFAULT_AFTER_HTML, {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
    });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    const probe = createProbeInWindow(win, doc, { viewportMode: 'desktop' });
    const initial = probe.runProbe();

    expect(initial.modal_trap_detected).toBe(false);
    expect(initial.defects.some((d) => d.kind === 'unlabeled_control')).toBe(false);
    expect(initial.defects.some((d) => d.kind === 'keyboard_unreachable')).toBe(false);
    expect(initial.defects.some((d) => d.kind === 'missing_aria_state')).toBe(false);
    expect(initial.defects.some((d) => d.kind === 'low_contrast')).toBe(false);

    // Open accessible modal and dismiss with ESCAPE
    const openId = doc.getElementById('open-help-modal')!.getAttribute('data-bz-id')!;
    const opened = probe.executeAction('CLICK_ID', openId);
    expect(opened.modal_trap_detected).toBe(false);
    expect(doc.getElementById('help-modal')!.classList.contains('open')).toBe(true);

    const escaped = probe.executeAction('ESCAPE');
    expect(escaped.modal_trap_detected).toBe(false);
    expect(doc.getElementById('help-modal')!.classList.contains('open')).toBe(false);

    // Focus SMS switch and toggle with SPACE
    const smsBtn = doc.getElementById('sms-toggle') as HTMLButtonElement;
    smsBtn.focus();
    const spaceRes = probe.executeAction('SPACE');
    expect(spaceRes.ok).toBe(true);
    expect(smsBtn.getAttribute('aria-checked')).toBe('true');
  });

  it('expands copy by ~35% in i18n_expand_35 mode and restores original copy cleanly', () => {
    const dom = new JSDOM(DEFAULT_AFTER_HTML, { pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    const probe = createProbeInWindow(win, doc, { viewportMode: 'desktop' });

    const heading = doc.querySelector('h1')!;
    const originalHeading = heading.textContent!;

    probe.applyViewportMode('i18n_expand_35');
    const expandedHeading = heading.textContent!;
    expect(expandedHeading.length).toBeGreaterThan(Math.floor(originalHeading.length * 1.25));

    probe.applyViewportMode('desktop');
    expect(heading.textContent).toBe(originalHeading);

    // zoom_200 injects and cleans up mode stylesheet
    probe.applyViewportMode('zoom_200');
    expect(doc.querySelector('style[data-bz-mode-style]')).not.toBeNull();
    probe.applyViewportMode('desktop');
    expect(doc.querySelector('style[data-bz-mode-style]')).toBeNull();
  });

  it('renders animated focus & defect overlay DOM nodes and builds safe sandboxed srcdoc', () => {
    const dom = new JSDOM(DEFAULT_BEFORE_HTML, { pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    const helpBtn = doc.getElementById('open-help-modal')!;
    mockRect(helpBtn, { left: 20, top: 20, width: 30, height: 30 });

    const probe = createProbeInWindow(win, doc, { showOverlays: true });
    helpBtn.focus();
    probe.runProbe();

    const overlayRoot = doc.querySelector('[data-bz-overlay="root"]');
    expect(overlayRoot).not.toBeNull();
    expect(overlayRoot?.querySelector('[data-bz-overlay="focus-ring"]')).not.toBeNull();
    expect(overlayRoot?.querySelector('[data-bz-overlay="defect-box"]')).not.toBeNull();

    probe.setOverlays(false);
    expect(overlayRoot?.children.length).toBe(0);

    const injected = buildSandboxedSrcdoc('<html><body><p>Hello</p></body></html>', {
      channelId: 'ch-1',
      viewportMode: 'desktop',
      showOverlays: true,
    });
    expect(injected).toContain('data-bz-probe="runtime"');
    expect(injected).toContain('"channelId":"ch-1"');
  });

  it('detects clickable non-semantic div fare cards, low contrast badges, and sticky occlusion at 200% zoom', () => {
    const kioskHtml = `<!doctype html><html><body style="background:#f1f5f9;">
      <div id="fare-offpeak" class="fare-card" onclick="window.__picked = true" style="background:#ffffff;color:#0f172a;">
        <span>Off-Peak Regional Day Pass</span>
        <span id="fare-badge" style="background:#eef2f6;color:#9ea9b8;">Valid after 09:00</span>
      </div>
      <button id="confirm-pass" type="button" style="background:#1d4ed8;color:#ffffff;">Confirm &amp; Pay</button>
      <footer id="sticky-bar" style="position:fixed;bottom:0;left:0;right:0;height:82px;background:#0b2545;color:#ffffff;">Total</footer>
    </body></html>`;

    const dom = new JSDOM(kioskHtml, { runScripts: 'dangerously', pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 390, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 430, configurable: true });

    mockRect(doc.getElementById('fare-offpeak')!, { left: 16, top: 80, width: 358, height: 64 });
    mockRect(doc.getElementById('fare-badge')!, { left: 24, top: 108, width: 160, height: 20 });
    mockRect(doc.getElementById('confirm-pass')!, { left: 16, top: 365, width: 160, height: 44 });
    mockRect(doc.getElementById('sticky-bar')!, { left: 0, top: 348, width: 390, height: 82 });

    const probe = createProbeInWindow(win, doc, { viewportMode: 'zoom_200' });
    const snap = probe.runProbe();

    const kinds = new Set(snap.defects.map((d) => d.kind));
    expect(kinds.has('keyboard_unreachable')).toBe(true);
    expect(kinds.has('low_contrast')).toBe(true);
    expect(kinds.has('occluded_control')).toBe(true);

    // Clicking a non-existent node_id reports clean ok=false effect
    const missing = probe.executeAction('CLICK_ID', 'bz-does-not-exist');
    expect(missing.ok).toBe(false);
    expect(missing.effect.toLowerCase()).toContain('not found');
  });

  it('detects missing ARIA switch semantics and horizontal clipping under +35% i18n expansion', () => {
    const rosterHtml = `<!doctype html><html><body>
      <nav style="display:flex;overflow:hidden;width:240px;">
        <button id="nav-swap" type="button" style="max-width:110px;white-space:nowrap;overflow:hidden;">Shift Swaps</button>
      </nav>
      <div id="weekend-toggle" class="custom-switch" onclick="this.classList.toggle('on')"></div>
    </body></html>`;

    const dom = new JSDOM(rosterHtml, { runScripts: 'dangerously', pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 360, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 430, configurable: true });

    const navBtn = doc.getElementById('nav-swap')!;
    const toggle = doc.getElementById('weekend-toggle')!;
    mockRect(navBtn, { left: 260, top: 12, width: 140, height: 34 });
    mockRect(toggle, { left: 280, top: 90, width: 38, height: 22 });

    const probe = createProbeInWindow(win, doc, { viewportMode: 'i18n_expand_35' });
    const snap = probe.runProbe();

    const kinds = new Set(snap.defects.map((d) => d.kind));
    expect(kinds.has('missing_aria_state')).toBe(true);
    expect(kinds.has('clipped_content')).toBe(true);
    expect(kinds.has('small_touch_target')).toBe(true);
  });

  it('does not flag background controls outside an open accessible modal as occluded_control and closes cleanly on ESCAPE', () => {
    const dom = new JSDOM(DEFAULT_AFTER_HTML, {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
    });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 640, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 640, configurable: true });

    const navElig = doc.getElementById('nav-eligibility')!;
    const navDocs = doc.getElementById('nav-documents')!;
    const openBtn = doc.getElementById('open-help-modal')!;
    const tierBtn = doc.getElementById('tier-winter')!;
    const smsBtn = doc.getElementById('sms-toggle')!;
    const submitBtn = doc.getElementById('submit-application')!;
    const modal = doc.getElementById('help-modal')!;
    const closeBtn = doc.getElementById('modal-close-btn')!;
    const caseInput = doc.getElementById('case-ref')!;
    const modalSave = doc.getElementById('modal-save')!;

    // Give every control realistic >=44x44 rects and a full-viewport modal backdrop
    mockRect(navElig, { left: 16, top: 10, width: 110, height: 44 });
    mockRect(navDocs, { left: 136, top: 10, width: 110, height: 44 });
    mockRect(openBtn, { left: 256, top: 10, width: 130, height: 44 });
    mockRect(tierBtn, { left: 16, top: 160, width: 520, height: 64 });
    mockRect(smsBtn, { left: 460, top: 240, width: 64, height: 44 });
    mockRect(submitBtn, { left: 16, top: 340, width: 220, height: 48 });
    mockRect(modal, { left: 0, top: 0, width: 640, height: 640 });
    mockRect(closeBtn, { left: 430, top: 190, width: 72, height: 44 });
    mockRect(caseInput, { left: 150, top: 260, width: 340, height: 44 });
    mockRect(modalSave, { left: 150, top: 320, width: 180, height: 48 });

    // Simulate real browser elementsFromPoint: while modal is open, background points hit modal backdrop
    Object.defineProperty(doc, 'elementsFromPoint', {
      configurable: true,
      value: (x: number, y: number) => {
        if (modal.classList.contains('open')) {
          const modalControls = [closeBtn, caseInput, modalSave];
          for (const ctrl of modalControls) {
            const r = ctrl.getBoundingClientRect();
            if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
              return [ctrl, modal, doc.body];
            }
          }
          return [modal, doc.body];
        }
        return [doc.body];
      },
    });

    const probe = createProbeInWindow(win, doc, { viewportMode: 'desktop' });
    const beforeOpen = probe.runProbe();
    expect(beforeOpen.defects).toHaveLength(0);

    // Open accessible modal via CLICK_ID
    const openId = openBtn.getAttribute('data-bz-id')!;
    const opened = probe.executeAction('CLICK_ID', openId);
    expect(opened.ok).toBe(true);
    expect(modal.classList.contains('open')).toBe(true);
    expect(opened.modal_trap_detected).toBe(false);
    expect(opened.snapshot.defects.filter((d) => d.kind === 'occluded_control')).toHaveLength(0);
    expect(opened.snapshot.defects.filter((d) => d.kind === 'focus_trap')).toHaveLength(0);
    expect(opened.snapshot.defects).toHaveLength(0);

    // Press ESCAPE — modal closes cleanly with 0 defects
    const escaped = probe.executeAction('ESCAPE');
    expect(escaped.ok).toBe(true);
    expect(modal.classList.contains('open')).toBe(false);
    expect(escaped.modal_trap_detected).toBe(false);
    expect(escaped.snapshot.defects).toHaveLength(0);
  });

  it('supports visible .modal.open without false focus_trap, checks occlusion inside modal, and flags trap only if ESCAPE fails', () => {
    const html = `<!doctype html><html><body style="background:#ffffff;color:#0f172a;">
      <button id="bg-btn" type="button" style="background:#1d4ed8;color:#ffffff;">Submit Application</button>
      <div id="custom-modal" class="modal open" style="position:fixed;inset:0;z-index:90;background:rgba(0,0,0,0.6);">
        <div class="modal-card" style="position:relative;background:#ffffff;color:#0f172a;">
          <button id="modal-ok-btn" type="button" style="background:#1d4ed8;color:#ffffff;">Got it</button>
          <div id="modal-blocker" style="position:fixed;top:240px;left:140px;width:220px;height:60px;z-index:95;background:#0f172a;color:#ffffff;">Banner</div>
          <button id="modal-covered-btn" type="button" style="background:#1d4ed8;color:#ffffff;">Covered Inside Modal</button>
        </div>
      </div>
    </body></html>`;

    const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 640, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 640, configurable: true });

    const bgBtn = doc.getElementById('bg-btn')!;
    const modal = doc.getElementById('custom-modal')!;
    const okBtn = doc.getElementById('modal-ok-btn')!;
    const blocker = doc.getElementById('modal-blocker')!;
    const coveredBtn = doc.getElementById('modal-covered-btn')!;

    mockRect(bgBtn, { left: 20, top: 20, width: 180, height: 48 });
    mockRect(modal, { left: 0, top: 0, width: 640, height: 640 });
    mockRect(okBtn, { left: 140, top: 150, width: 120, height: 48 });
    mockRect(blocker, { left: 140, top: 240, width: 220, height: 60 });
    mockRect(coveredBtn, { left: 150, top: 246, width: 180, height: 48 });

    const probe = createProbeInWindow(win, doc, { viewportMode: 'desktop' });
    const initial = probe.runProbe();

    // Merely having an open modal without data-focus-trap must NOT flag focus_trap
    expect(initial.modal_trap_detected).toBe(false);
    expect(initial.defects.some((d) => d.kind === 'focus_trap')).toBe(false);

    // Background button outside .modal.open must NOT be flagged as occluded_control
    const bgId = bgBtn.getAttribute('data-bz-id')!;
    expect(
      initial.defects.some((d) => d.kind === 'occluded_control' && d.node_id === bgId)
    ).toBe(false);

    // Button INSIDE .modal.open covered by an element inside the modal IS still flagged as occluded_control
    const coveredId = coveredBtn.getAttribute('data-bz-id')!;
    expect(
      initial.defects.some((d) => d.kind === 'occluded_control' && d.node_id === coveredId)
    ).toBe(true);

    // Pressing ESCAPE when modal has no Escape listener confirms focus trap
    const escRes = probe.executeAction('ESCAPE');
    expect(escRes.modal_trap_detected).toBe(true);
    expect(escRes.snapshot.defects.some((d) => d.kind === 'focus_trap')).toBe(true);
  });

  it('dispatches bubbling ESCAPE on open modal element when document.activeElement is document.body', () => {
    const html = `<!doctype html><html><body style="background:#ffffff;color:#0f172a;">
      <button id="open-btn" type="button" style="background:#1d4ed8;color:#ffffff;">Open Help</button>
      <div id="help-dialog" role="dialog" aria-modal="true" class="modal open" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);">
        <div style="background:#ffffff;color:#0f172a;padding:16px;">
          <h2 id="help-title">Document Help</h2>
          <button id="close-help" type="button" aria-label="Close help dialog" style="background:#1d4ed8;color:#ffffff;">Close</button>
        </div>
      </div>
      <script>
        window.__modalSawEscape = false;
        window.__docSawEscape = false;
        const dialog = document.getElementById('help-dialog');
        dialog.addEventListener('keydown', function (e) {
          if (e.key === 'Escape') {
            window.__modalSawEscape = true;
            dialog.classList.remove('open');
            dialog.hidden = true;
          }
        });
        document.addEventListener('keydown', function (e) {
          if (e.key === 'Escape') {
            window.__docSawEscape = true;
          }
        });
      </script>
    </body></html>`;

    const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true });
    const win = dom.window as unknown as Window & {
      __modalSawEscape?: boolean;
      __docSawEscape?: boolean;
    };
    const doc = dom.window.document;

    // Ensure activeElement is document.body (outside the modal element)
    doc.body.focus();
    expect(doc.activeElement).toBe(doc.body);

    const probe = createProbeInWindow(win, doc, { viewportMode: 'desktop' });
    const beforeEsc = probe.runProbe();
    expect(beforeEsc.modal_trap_detected).toBe(false);

    const escRes = probe.executeAction('ESCAPE');
    expect(escRes.ok).toBe(true);
    expect(win.__modalSawEscape).toBe(true);
    expect(win.__docSawEscape).toBe(true);
    expect(doc.getElementById('help-dialog')!.hidden).toBe(true);
    expect(escRes.modal_trap_detected).toBe(false);
    expect(escRes.snapshot.defects.some((d) => d.kind === 'focus_trap')).toBe(false);
    expect(escRes.effect.toLowerCase()).toContain('successfully dismissed');
  });

  it('yields 0 defects on remediated Shift Roster switch buttons with inner visual tracks and captures role="status" feedback', () => {
    const html = `<!doctype html><html><body style="background:#f8fafc;color:#0f172a;">
      <main>
        <h1>Shift Swap &amp; Coverage Board</h1>
        <button
          type="button"
          id="toggle-weekend-swap"
          role="switch"
          aria-checked="false"
          aria-label="Weekend swap availability"
          class="switch-btn"
          style="background:#ffffff;color:#0f172a;"
        >
          <span class="switch-track" aria-hidden="true"></span>
        </button>
        <button
          type="button"
          id="toggle-sms-alerts"
          role="switch"
          aria-checked="true"
          aria-label="Instant shift-fill notifications"
          class="custom-switch"
          style="background:#ffffff;color:#0f172a;"
        >
          <span class="switch-track"></span>
        </button>
        <span id="roster-feedback" role="status" aria-live="polite" style="color:#1e3a8a;background:#f8fafc;">Weekend swap is currently off</span>
        <button type="button" id="request-swap-btn" style="background:#1d4ed8;color:#ffffff;">Request Urgent Shift Swap</button>
      </main>
      <script>
        var weekendBtn = document.getElementById('toggle-weekend-swap');
        var feedback = document.getElementById('roster-feedback');
        weekendBtn.addEventListener('click', function () {
          var next = weekendBtn.getAttribute('aria-checked') !== 'true';
          weekendBtn.setAttribute('aria-checked', String(next));
          feedback.textContent = 'Weekend swap availability: ' + (next ? 'enabled' : 'disabled');
        });
        document.getElementById('request-swap-btn').addEventListener('click', function () {
          var on = weekendBtn.getAttribute('aria-checked') === 'true';
          feedback.textContent = on
            ? 'Swap request queued for Shift #SR-418 (Sat 14:00–22:00)'
            : 'Enable weekend swap availability first.';
        });
      </script>
    </body></html>`;

    const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 640, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 540, configurable: true });

    const weekendBtn = doc.getElementById('toggle-weekend-swap')!;
    const smsBtn = doc.getElementById('toggle-sms-alerts')!;
    const tracks = doc.querySelectorAll('.switch-track');
    const submitBtn = doc.getElementById('request-swap-btn')!;

    // Switch buttons are >=44x44px hit areas; inner decorative tracks are 38x22px
    mockRect(weekendBtn, { left: 480, top: 80, width: 48, height: 44 });
    mockRect(tracks[0], { left: 485, top: 91, width: 38, height: 22 });
    mockRect(smsBtn, { left: 480, top: 136, width: 48, height: 44 });
    mockRect(tracks[1], { left: 485, top: 147, width: 38, height: 22 });
    mockRect(submitBtn, { left: 320, top: 220, width: 220, height: 46 });

    const probe = createProbeInWindow(win, doc, { viewportMode: 'i18n_expand_35' });
    const initial = probe.runProbe();

    expect(initial.defects).toHaveLength(0);

    // Toggle weekend switch via SPACE and submit swap request
    (weekendBtn as HTMLButtonElement).focus();
    const toggled = probe.executeAction('SPACE');
    expect(toggled.ok).toBe(true);
    expect(weekendBtn.getAttribute('aria-checked')).toBe('true');

    const submitId = submitBtn.getAttribute('data-bz-id')!;
    const submitted = probe.executeAction('CLICK_ID', submitId);
    expect(submitted.ok).toBe(true);
    expect(submitted.snapshot.defects).toHaveLength(0);
    expect(submitted.snapshot.visible_copy_sample).toContain('Swap request queued for Shift #SR-418');
  });

  it('handles BZ_SET_EMPATHY_LENS messages for blind_curtain and cognitive_friction without polluting DOM probe measurements', () => {
    const html = `<!doctype html><html><body style="background:#ffffff;color:#0f172a;">
      <main>
        <h1>Municipal Housing Portal</h1>
        <p id="jargon-copy" style="background:#ffffff;color:#0f172a;">
          Pursuant to Municipal Ordinance 44-B, applicants must attest antecedent solvency thresholds prior to provisional disbursement adjudication.
        </p>
        <button id="icon-only-btn" type="button" style="background:#1d4ed8;color:#ffffff;"></button>
        <button id="labeled-submit" type="button" style="background:#1d4ed8;color:#ffffff;">Submit Application</button>
        <button id="clipped-nav" type="button" style="background:#1d4ed8;color:#ffffff;white-space:nowrap;overflow:hidden;">Coverage Policy Overflow</button>
      </main>
    </body></html>`;

    const dom = new JSDOM(html, { pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 360, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 600, configurable: true });

    const jargonP = doc.getElementById('jargon-copy')!;
    const iconBtn = doc.getElementById('icon-only-btn') as HTMLButtonElement;
    const submitBtn = doc.getElementById('labeled-submit') as HTMLButtonElement;
    const clippedBtn = doc.getElementById('clipped-nav') as HTMLButtonElement;

    mockRect(jargonP, { left: 16, top: 60, width: 328, height: 64 });
    mockRect(iconBtn, { left: 16, top: 140, width: 48, height: 48 });
    mockRect(submitBtn, { left: 80, top: 140, width: 180, height: 48 });
    mockRect(clippedBtn, { left: 260, top: 210, width: 160, height: 48 }); // overflows 360px

    const probe = createProbeInWindow(win, doc, {
      channelId: 'ch-empathy',
      viewportMode: 'desktop',
      showOverlays: false,
      listenMessages: true,
    });

    // Capture baseline snapshot with Empathy Lens OFF and Overlays OFF
    const baseline = probe.runProbe();
    expect(baseline.defects.filter((d) => d.kind === 'occluded_control')).toHaveLength(0);
    expect(baseline.defects.filter((d) => d.kind === 'low_contrast')).toHaveLength(0);

    // 1. Activate blind_curtain via postMessage (active_node_id is null -> dark backdrop + single crisp HUD box, no duplicate callout)
    win.dispatchEvent(
      new dom.window.MessageEvent('message', {
        data: {
          type: 'BZ_SET_EMPATHY_LENS',
          channel_id: 'ch-empathy',
          lens_mode: 'blind_curtain',
        },
      })
    );

    const overlayRoot = doc.getElementById('bz-overlay-root');
    expect(overlayRoot).not.toBeNull();
    expect(overlayRoot?.style.pointerEvents).toBe('none');
    expect(overlayRoot?.querySelector('[data-bz-overlay="blind-backdrop"]')).not.toBeNull();
    expect(overlayRoot?.querySelector('[data-bz-overlay="blind-callout"]')).toBeNull();
    expect(overlayRoot?.querySelectorAll('[data-bz-overlay="blind-speech-box"]')).toHaveLength(1);
    const idleSpeechText = overlayRoot?.querySelector('[data-bz-overlay="blind-speech-text"]')?.textContent;
    expect(idleSpeechText).toBe(
      'Screen Reader Curtain active — navigating strictly via keyboard focus and spoken ARIA labels'
    );
    expect(idleSpeechText).not.toContain('press Tab or click Simulate & Fix');

    // Probe measurements MUST remain identical (no overlay leakage into nodes, defects, or copy sample)
    const snapCurtainIdle = probe.runProbe();
    expect(snapCurtainIdle.nodes.length).toBe(baseline.nodes.length);
    expect(snapCurtainIdle.defects).toEqual(baseline.defects);
    expect(snapCurtainIdle.visible_copy_sample).toBe(baseline.visible_copy_sample);
    expect(snapCurtainIdle.visible_copy_sample).not.toContain('Screen Reader Curtain');

    // 2. Focus unlabeled icon button -> spotlight cutout + speech box announces "button — unlabeled"
    iconBtn.focus();
    const snapUnlabeled = probe.runProbe();
    expect(overlayRoot?.querySelector('[data-bz-overlay="blind-spotlight"]')).not.toBeNull();
    expect(overlayRoot?.querySelector('[data-bz-overlay="blind-callout"]')).toBeNull();
    const speechBoxUnlabeled = overlayRoot?.querySelector('[data-bz-overlay="blind-speech-box"]');
    expect(speechBoxUnlabeled?.getAttribute('data-unlabeled')).toBe('true');
    expect(
      overlayRoot?.querySelector('[data-bz-overlay="blind-speech-text"]')?.textContent
    ).toBe('button — unlabeled');
    expect(snapUnlabeled.defects).toEqual(baseline.defects);

    // 3. Focus labeled button -> speech box announces accessible name & role
    submitBtn.focus();
    probe.runProbe();
    const speechBoxLabeled = overlayRoot?.querySelector('[data-bz-overlay="blind-speech-box"]');
    expect(speechBoxLabeled?.hasAttribute('data-unlabeled')).toBe(false);
    expect(
      overlayRoot?.querySelector('[data-bz-overlay="blind-speech-text"]')?.textContent
    ).toBe('button — "Submit Application"');

    // 4. Switch to cognitive_friction via postMessage -> highlights jargon & clipped overflow without altering probe math
    win.dispatchEvent(
      new dom.window.MessageEvent('message', {
        data: {
          type: 'BZ_SET_EMPATHY_LENS',
          channel_id: 'ch-empathy',
          lens_mode: 'cognitive_friction',
        },
      })
    );

    expect(overlayRoot?.querySelector('[data-bz-overlay="cognitive-banner"]')).not.toBeNull();
    const cogBoxes = Array.from(
      overlayRoot?.querySelectorAll('[data-bz-overlay="cognitive-box"]') ?? []
    );
    expect(cogBoxes.some((b) => b.getAttribute('data-friction-kind') === 'jargon')).toBe(true);
    expect(cogBoxes.some((b) => b.getAttribute('data-friction-kind') === 'clipped')).toBe(true);

    const snapCognitive = probe.runProbe();
    expect(snapCognitive.nodes.length).toBe(baseline.nodes.length);
    expect(snapCognitive.defects).toEqual(baseline.defects);
    expect(snapCognitive.visible_copy_sample).toBe(baseline.visible_copy_sample);
    expect(snapCognitive.visible_copy_sample).not.toContain('BUREAUCRATIC JARGON');

    // 5. Turn lens off via postMessage -> clears #bz-overlay-root cleanly when showOverlays=false
    win.dispatchEvent(
      new dom.window.MessageEvent('message', {
        data: {
          type: 'BZ_SET_EMPATHY_LENS',
          channel_id: 'ch-empathy',
          lens_mode: 'off',
        },
      })
    );
    expect(overlayRoot?.children.length).toBe(0);

    probe.destroy();
  });

  it('scopes defect overlay boxes to the active modal when open while keeping snapshot.defects counting unchanged', () => {
    const html = `<!doctype html><html><body style="background:#ffffff;color:#0f172a;">
      <header>
        <button id="bg-small-btn" type="button" style="background:#1d4ed8;color:#ffffff;">Help</button>
        <button id="bg-clipped-btn" type="button" style="background:#1d4ed8;color:#ffffff;white-space:nowrap;overflow:hidden;">Overflowing Submit Action</button>
      </header>
      <div id="help-modal" role="dialog" aria-modal="true" data-focus-trap="true" class="modal-backdrop open" style="position:fixed;inset:0;z-index:90;background:rgba(0,0,0,0.6);">
        <div class="modal-panel" style="background:#ffffff;color:#0f172a;">
          <button id="modal-close-icon" type="button" style="background:#f8fafc;color:#334155;"></button>
          <button id="modal-validate" type="button" style="background:#1d4ed8;color:#ffffff;">Validate Token</button>
        </div>
      </div>
    </body></html>`;

    const dom = new JSDOM(html, { pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 360, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 600, configurable: true });

    const bgSmall = doc.getElementById('bg-small-btn')!;
    const bgClipped = doc.getElementById('bg-clipped-btn')!;
    const modal = doc.getElementById('help-modal')!;
    const modalClose = doc.getElementById('modal-close-icon')!;
    const modalValidate = doc.getElementById('modal-validate')!;

    mockRect(bgSmall, { left: 10, top: 10, width: 30, height: 30 }); // background <44px
    mockRect(bgClipped, { left: 260, top: 10, width: 160, height: 48 }); // background CLIPPED
    mockRect(modal, { left: 0, top: 0, width: 360, height: 600 });
    mockRect(modalClose, { left: 300, top: 120, width: 30, height: 30 }); // inside modal: unlabeled + <44px
    mockRect(modalValidate, { left: 40, top: 240, width: 280, height: 48 });

    const probe = createProbeInWindow(win, doc, { showOverlays: true, viewportMode: 'mobile_360' });
    const snapOpen = probe.runProbe();

    const bgSmallId = bgSmall.getAttribute('data-bz-id')!;
    const bgClippedId = bgClipped.getAttribute('data-bz-id')!;
    const modalId = modal.getAttribute('data-bz-id')!;
    const modalCloseId = modalClose.getAttribute('data-bz-id')!;

    // Underlying snapshot.defects counting STILL includes background defects + modal defects
    expect(snapOpen.defects.some((d) => d.node_id === bgSmallId && d.kind === 'small_touch_target')).toBe(true);
    expect(snapOpen.defects.some((d) => d.node_id === bgClippedId && d.kind === 'clipped_content')).toBe(true);
    expect(snapOpen.defects.some((d) => d.node_id === modalId && d.kind === 'focus_trap')).toBe(true);
    expect(snapOpen.defects.some((d) => d.node_id === modalCloseId && d.kind === 'unlabeled_control')).toBe(true);

    // Visual defect overlay boxes MUST be scoped strictly to the open modal and its descendants
    const overlayRoot = doc.getElementById('bz-overlay-root')!;
    const openDefectTargets = Array.from(
      overlayRoot.querySelectorAll('[data-bz-overlay="defect-box"]')
    ).map((el) => el.getAttribute('data-target-node-id'));

    expect(openDefectTargets).toContain(modalId);
    expect(openDefectTargets).toContain(modalCloseId);
    expect(openDefectTargets).not.toContain(bgSmallId);
    expect(openDefectTargets).not.toContain(bgClippedId);

    // Once modal closes, background defect overlays render normally again
    modal.style.display = 'none';
    probe.runProbe();
    const closedDefectTargets = Array.from(
      overlayRoot.querySelectorAll('[data-bz-overlay="defect-box"]')
    ).map((el) => el.getAttribute('data-target-node-id'));
    expect(closedDefectTargets).toContain(bgSmallId);
    expect(closedDefectTargets).toContain(bgClippedId);

    probe.destroy();
  });

  it('expands i18n text using English UI words at word boundaries while skipping pure numeric/counter nodes', () => {
    const html = `<!doctype html><html><body>
      <nav class="roster-nav">
        <button id="tab-schedule" class="nav-tab" type="button">My Shift Schedule</button>
        <button id="tab-swaps" class="nav-tab" type="button">Swap Marketplace</button>
      </nav>
      <ol>
        <li id="step-1">1</li>
        <li id="step-2">2</li>
        <li id="step-3">3</li>
      </ol>
      <main>
        <h1 id="page-title">Shift Swap &amp; Coverage Board</h1>
        <label id="pref-label">Weekend swap availability</label>
        <strong id="hours-counter">32h / 40h</strong>
        <strong id="euro-amount">€180</strong>
      </main>
    </body></html>`;

    const dom = new JSDOM(html, { pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    const probe = createProbeInWindow(win, doc, { viewportMode: 'desktop' });

    const origTitle = doc.getElementById('page-title')!.textContent!;
    const origLabel = doc.getElementById('pref-label')!.textContent!;
    const origTab = doc.getElementById('tab-schedule')!.textContent!;

    probe.applyViewportMode('i18n_expand_35');

    const expTitle = doc.getElementById('page-title')!.textContent!;
    const expLabel = doc.getElementById('pref-label')!.textContent!;
    const expTab = doc.getElementById('tab-schedule')!.textContent!;
    const allExpanded = `${expTitle} ${expLabel} ${expTab}`;

    // Must never contain Dutch expansion words or truncated 1-letter fragments
    for (const dutch of ['beschikbaarheid', 'bevestiging', 'aanvraag', 'instelling', 'overzicht']) {
      expect(allExpanded.toLowerCase()).not.toContain(dutch);
    }
    expect(expTitle).not.toMatch(/·\s+[a-z]{1,2}$/i);
    expect(expLabel).not.toMatch(/·\s+[a-z]{1,2}$/i);
    expect(expTab).not.toMatch(/·\s+[a-z]{1,2}$/i);

    // Must expand headings, labels, and nav tabs cleanly by >= 25-35% with whole English UI words
    const englishTokens = /\b(confirmation|preferences|availability|overview|schedule)\b/;
    expect(expTitle.length).toBeGreaterThanOrEqual(Math.ceil(origTitle.length * 1.35));
    expect(expLabel.length).toBeGreaterThanOrEqual(Math.ceil(origLabel.length * 1.35));
    expect(expTab.length).toBeGreaterThanOrEqual(Math.ceil(origTab.length * 1.35));
    expect(expTitle).toMatch(englishTokens);
    expect(expLabel).toMatch(englishTokens);
    expect(expTab).toMatch(englishTokens);

    // Pure numeric, step, counter, and currency nodes must never be corrupted
    expect(doc.getElementById('step-1')!.textContent).toBe('1');
    expect(doc.getElementById('step-2')!.textContent).toBe('2');
    expect(doc.getElementById('step-3')!.textContent).toBe('3');
    expect(doc.getElementById('hours-counter')!.textContent).toBe('32h / 40h');
    expect(doc.getElementById('euro-amount')!.textContent).toBe('€180');

    // Switching back to desktop restores exact original strings
    probe.applyViewportMode('desktop');
    expect(doc.getElementById('page-title')!.textContent).toBe(origTitle);
    expect(doc.getElementById('pref-label')!.textContent).toBe(origLabel);
    expect(doc.getElementById('tab-schedule')!.textContent).toBe(origTab);

    probe.destroy();
  });

  it('flips focus-pill and cognitive-tag below controls when rect.y < 28 and places cognitive-banner at bottom-left', () => {
    const html = `<!doctype html><html><body style="background:#ffffff;color:#0f172a;">
      <header>
        <button id="top-nav-btn" type="button" style="white-space:nowrap;overflow:hidden;background:#1d4ed8;color:#ffffff;">Coverage Policy Overflow</button>
      </header>
      <main>
        <p id="lower-jargon" style="background:#ffffff;color:#0f172a;">
          Pursuant to Ordinance 44-B, provisional disbursement requires antecedent solvency attestation.
        </p>
        <button id="lower-submit" type="button" style="background:#1d4ed8;color:#ffffff;">Submit Request</button>
      </main>
    </body></html>`;

    const dom = new JSDOM(html, { pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 360, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 600, configurable: true });

    const topNav = doc.getElementById('top-nav-btn') as HTMLButtonElement;
    const lowerJargon = doc.getElementById('lower-jargon')!;
    const lowerSubmit = doc.getElementById('lower-submit') as HTMLButtonElement;

    mockRect(topNav, { left: 240, top: 8, width: 160, height: 34 }); // y=8 (<28) and clipped_x
    mockRect(lowerJargon, { left: 16, top: 120, width: 328, height: 56 }); // y=120 (>=28)
    mockRect(lowerSubmit, { left: 16, top: 220, width: 180, height: 48 }); // y=220 (>=28)

    const probe = createProbeInWindow(win, doc, {
      showOverlays: true,
      empathyLens: 'cognitive_friction',
    });

    // Focus top bar control (y=8 < 28) -> focus-pill and top cognitive-tag flip below
    topNav.focus();
    probe.runProbe();

    const styleEl = doc.querySelector('style[data-bz-overlay="styles"]')!;
    expect(styleEl.textContent).toContain('[data-bz-overlay="cognitive-banner"]{position:fixed;bottom:10px;left:10px;');
    expect(styleEl.textContent).toContain(
      '[data-bz-overlay="cognitive-box"][data-friction-kind="jargon"] [data-bz-overlay="cognitive-tag"]{bottom:-15px;right:6px;top:auto;left:auto;}'
    );

    const overlayRoot = doc.getElementById('bz-overlay-root')!;
    const focusPillTop = overlayRoot.querySelector<HTMLElement>('[data-bz-overlay="focus-pill"]')!;
    expect(focusPillTop.getAttribute('data-edge-flip')).toBe('below');
    expect(focusPillTop.style.top).toBe('calc(100% + 4px)');

    const cogTags = Array.from(
      overlayRoot.querySelectorAll<HTMLElement>('[data-bz-overlay="cognitive-tag"]')
    );
    const clippedTag = cogTags.find((el) => el.textContent === 'CLIPPED OVERFLOW')!;
    const jargonTag = cogTags.find((el) => el.textContent === 'BUREAUCRATIC JARGON')!;
    expect(clippedTag.getAttribute('data-edge-flip')).toBe('below');
    expect(clippedTag.style.top).toBe('calc(100% + 4px)');
    expect(jargonTag.hasAttribute('data-edge-flip')).toBe(false);
    expect(jargonTag.style.top).toBe('');

    // Move focus to lower control (y=220 >= 28) -> reused focus-pill resets back above the ring
    lowerSubmit.focus();
    probe.runProbe();
    const focusPillLower = overlayRoot.querySelector<HTMLElement>('[data-bz-overlay="focus-pill"]')!;
    expect(focusPillLower.hasAttribute('data-edge-flip')).toBe(false);
    expect(focusPillLower.style.top).toBe('');

    probe.destroy();
  });

  it('dynamically docks blind-speech-box to bottom when focused node is in top 145px and uses compact max-width', () => {
    const html = `<!doctype html><html><body style="background:#ffffff;color:#0f172a;">
      <header>
        <button id="btn-ordinance" type="button" style="background:#1e3a5f;color:#ffffff;">Ordinance §44-B</button>
      </header>
      <main>
        <button id="submit-relief-btn" type="button" style="background:#1d4ed8;color:#ffffff;">Submit Application</button>
      </main>
    </body></html>`;

    const dom = new JSDOM(html, { pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 600, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 540, configurable: true });

    const ordinanceBtn = doc.getElementById('btn-ordinance') as HTMLButtonElement;
    const submitBtn = doc.getElementById('submit-relief-btn') as HTMLButtonElement;
    mockRect(ordinanceBtn, { left: 360, top: 10, width: 120, height: 32 }); // y=10 < 145
    mockRect(submitBtn, { left: 20, top: 260, width: 180, height: 46 }); // y=260 >= 145

    const probe = createProbeInWindow(win, doc, {
      showOverlays: false,
      empathyLens: 'blind_curtain',
    });

    // Idle (no focused node) -> docked at top: 12px with compact max-width CSS
    probe.runProbe();
    const styleEl = doc.querySelector('style[data-bz-overlay="styles"]')!;
    expect(styleEl.textContent).toContain('max-width:min(370px,calc(100% - 24px))');

    const overlayRoot = doc.getElementById('bz-overlay-root')!;
    const idleBox = overlayRoot.querySelector<HTMLElement>('[data-bz-overlay="blind-speech-box"]')!;
    expect(idleBox.getAttribute('data-dock')).toBe('top');
    expect(idleBox.style.top).toBe('12px');

    // Focus top-header button (y=10 < 145) -> docks at bottom: 64px; top: auto
    ordinanceBtn.focus();
    probe.runProbe();
    const bottomDockedBox = overlayRoot.querySelector<HTMLElement>(
      '[data-bz-overlay="blind-speech-box"]'
    )!;
    expect(bottomDockedBox.getAttribute('data-dock')).toBe('bottom');
    expect(bottomDockedBox.style.bottom).toBe('64px');
    expect(bottomDockedBox.style.top).toBe('auto');

    // Focus lower button (y=260 >= 145) -> returns to top: 12px
    submitBtn.focus();
    probe.runProbe();
    const topDockedBox = overlayRoot.querySelector<HTMLElement>(
      '[data-bz-overlay="blind-speech-box"]'
    )!;
    expect(topDockedBox.getAttribute('data-dock')).toBe('top');
    expect(topDockedBox.style.top).toBe('12px');

    probe.destroy();
  });

  it('requires at least 2 distinct jargon terms for BUREAUCRATIC JARGON and skips date/time/counter/ward & duplicate words in i18n expansion', () => {
    const html = `<!doctype html><html><body style="background:#ffffff;color:#0f172a;">
      <main>
        <p id="dense-jargon" style="background:#ffffff;color:#0f172a;">
          Contingent SLA-Tier-2 coverage reassignments require bilateral shift-swap concurrence and remunerated differential ratification prior to roster lock-in.
        </p>
        <p id="sidebar-note" style="background:#ffffff;color:#0f172a;">
          Approved swaps update both staff schedules and payroll differentials automatically once confirmed by dispatch.
        </p>
        <span id="step-availability">Availability</span>
        <span id="step-confirm">Confirm Swap</span>
        <strong id="cutoff-time">Friday 18:00</strong>
        <strong id="ward-counter">1 (Ward B)</strong>
        <strong id="hours-cap">48h weekly max</strong>
        <strong id="hours-ratio">32h / 40h</strong>
        <strong id="shift-slot">Sat 14:00–22:00</strong>
      </main>
    </body></html>`;

    const dom = new JSDOM(html, { pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 640, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 600, configurable: true });

    const denseJargon = doc.getElementById('dense-jargon')!;
    const sidebarNote = doc.getElementById('sidebar-note')!;
    mockRect(denseJargon, { left: 16, top: 60, width: 380, height: 64 });
    mockRect(sidebarNote, { left: 410, top: 60, width: 210, height: 64 });

    const probe = createProbeInWindow(win, doc, {
      viewportMode: 'i18n_expand_35',
      showOverlays: false,
      empathyLens: 'cognitive_friction',
    });
    probe.runProbe();

    // Date/time/counter/ward strings are left untouched in +35% i18n mode
    expect(doc.getElementById('cutoff-time')!.textContent).toBe('Friday 18:00');
    expect(doc.getElementById('ward-counter')!.textContent).toBe('1 (Ward B)');
    expect(doc.getElementById('hours-cap')!.textContent).toBe('48h weekly max');
    expect(doc.getElementById('hours-ratio')!.textContent).toBe('32h / 40h');
    expect(doc.getElementById('shift-slot')!.textContent).toBe('Sat 14:00–22:00');

    // Never appends a word already present in the text (no "Availability · availability")
    const expandedAvail = doc.getElementById('step-availability')!.textContent!;
    expect(expandedAvail.toLowerCase()).not.toContain('availability · availability');
    expect(expandedAvail.match(/availability/gi)?.length).toBe(1);
    expect(expandedAvail.length).toBeGreaterThanOrEqual(Math.ceil('Availability'.length * 1.35));

    const expandedConfirm = doc.getElementById('step-confirm')!.textContent!;
    expect(expandedConfirm.toLowerCase()).not.toContain('confirmation');

    // Only the dense bureaucratic jargon paragraph (>= 2 distinct jargon terms) gets flagged,
    // NOT the sidebar helper note containing only "differentials" (even after +35% i18n expansion)
    const overlayRoot = doc.getElementById('bz-overlay-root')!;
    const jargonBoxes = Array.from(
      overlayRoot.querySelectorAll('[data-bz-overlay="cognitive-box"]')
    ).filter((el) => el.getAttribute('data-friction-kind') === 'jargon');
    expect(jargonBoxes).toHaveLength(1);
    expect(jargonBoxes[0].getAttribute('style')).toContain('left: 13px'); // denseJargon (x=16 -> 16-3=13)

    probe.destroy();
  });

  it('intercepts external links, #section links with <base href>, and form submissions while preserving onclick handlers and cleaning up on destroy()', () => {
    const html = `<!doctype html><html>
      <head>
        <base href="https://news.ycombinator.com/" />
      </head>
      <body style="background:#ffffff;color:#0f172a;">
        <nav>
          <a id="ext-link" href="https://example.org" onclick="window.__extClicked = (window.__extClicked || 0) + 1">External Story</a>
          <a id="rel-link" href="/newest">Relative Link</a>
          <a id="hash-link" href="#section" onclick="window.__hashClicked = true">Jump to Section</a>
          <button id="normal-btn" type="button" onclick="window.__btnClicked = true">Regular Button</button>
        </nav>
        <form id="raw-form" action="/submit" method="post">
          <input id="q-input" type="text" name="q" value="accessibility" />
          <button id="raw-submit" type="submit">Submit Raw Form</button>
        </form>
        <form id="handled-form" action="/custom" onsubmit="event.preventDefault(); window.__customSubmit = true;">
          <button id="handled-submit" type="submit">Submit Handled Form</button>
        </form>
        <section id="section">
          <h2>Target Section</h2>
        </section>
      </body>
    </html>`;

    const dom = new JSDOM(html, {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
    });
    const win = dom.window as unknown as Window & {
      __extClicked?: number;
      __hashClicked?: boolean;
      __btnClicked?: boolean;
      __customSubmit?: boolean;
    };
    const doc = dom.window.document;

    const sectionEl = doc.getElementById('section')!;
    let scrolledToSection = false;
    sectionEl.scrollIntoView = () => {
      scrolledToSection = true;
    };

    const probe = createProbeInWindow(win, doc, { viewportMode: 'desktop' });
    probe.runProbe();

    // 1. Direct click event on external <a href="https://example.org"> calls preventDefault() & preserves onclick
    const extLink = doc.getElementById('ext-link') as HTMLAnchorElement;
    const extClickEvt = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    extLink.dispatchEvent(extClickEvt);
    expect(extClickEvt.defaultPrevented).toBe(true);
    expect(win.__extClicked).toBe(1);

    // 2. executeAction CLICK_ID and ENTER on external/relative links report intercepted navigation cleanly
    const extId = extLink.getAttribute('data-bz-id')!;
    const clickExtRes = probe.executeAction('CLICK_ID', extId);
    expect(clickExtRes.ok).toBe(true);
    expect(clickExtRes.effect).toContain(extId);
    expect(clickExtRes.effect.toLowerCase()).toContain('external navigation intercepted');
    expect(win.__extClicked).toBe(2);

    const relLink = doc.getElementById('rel-link') as HTMLAnchorElement;
    relLink.focus();
    const enterRelRes = probe.executeAction('ENTER');
    expect(enterRelRes.ok).toBe(true);
    expect(enterRelRes.effect.toLowerCase()).toContain('external navigation intercepted');

    // 3. Clicking #section link with <base href> calls preventDefault(), preserves onclick, scrolls & focuses #section
    const hashLink = doc.getElementById('hash-link') as HTMLAnchorElement;
    const hashClickEvt = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    hashLink.dispatchEvent(hashClickEvt);
    expect(hashClickEvt.defaultPrevented).toBe(true);
    expect(win.__hashClicked).toBe(true);
    expect(scrolledToSection).toBe(true);
    expect(doc.activeElement).toBe(sectionEl);

    // 4. Submitting <form action="/submit"> calls preventDefault() without navigating away
    const rawForm = doc.getElementById('raw-form') as HTMLFormElement;
    const submitEvt = new dom.window.Event('submit', { bubbles: true, cancelable: true });
    rawForm.dispatchEvent(submitEvt);
    expect(submitEvt.defaultPrevented).toBe(true);

    const rawSubmitBtn = doc.getElementById('raw-submit') as HTMLButtonElement;
    const rawSubmitId = rawSubmitBtn.getAttribute('data-bz-id')!;
    const clickSubmitRes = probe.executeAction('CLICK_ID', rawSubmitId);
    expect(clickSubmitRes.ok).toBe(true);
    expect(clickSubmitRes.effect.toLowerCase()).toContain('external navigation intercepted');

    // 5. Normal buttons and page-handled forms preserve their JS handlers unaffected
    const normalBtn = doc.getElementById('normal-btn') as HTMLButtonElement;
    const btnEvt = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    normalBtn.dispatchEvent(btnEvt);
    expect(btnEvt.defaultPrevented).toBe(false);
    expect(win.__btnClicked).toBe(true);

    const handledSubmitBtn = doc.getElementById('handled-submit') as HTMLButtonElement;
    const handledSubmitId = handledSubmitBtn.getAttribute('data-bz-id')!;
    const handledRes = probe.executeAction('CLICK_ID', handledSubmitId);
    expect(handledRes.ok).toBe(true);
    expect(win.__customSubmit).toBe(true);
    expect(handledRes.effect.toLowerCase()).not.toContain('external navigation intercepted');

    // 6. destroy() cleanly removes click and submit listeners
    probe.destroy();
    let clickUnpreventedAfterDestroy = false;
    let submitUnpreventedAfterDestroy = false;
    win.addEventListener('click', (e) => {
      clickUnpreventedAfterDestroy = !e.defaultPrevented;
      e.preventDefault(); // avoid noisy jsdom "Not implemented: navigation" stderr after test assertion
    });
    win.addEventListener('submit', (e) => {
      submitUnpreventedAfterDestroy = !e.defaultPrevented;
      e.preventDefault();
    });

    const afterDestroyClick = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    extLink.dispatchEvent(afterDestroyClick);
    expect(clickUnpreventedAfterDestroy).toBe(true);

    const afterDestroySubmit = new dom.window.Event('submit', { bubbles: true, cancelable: true });
    rawForm.dispatchEvent(afterDestroySubmit);
    expect(submitUnpreventedAfterDestroy).toBe(true);
  });

  it('clamps left-edge and bottom-edge defect tags and avoids overlapping lower-priority tags', () => {
    const html = `<!doctype html><html><body style="background:#ffffff;color:#0f172a;">
      <button id="left-upvote" type="button" style="background:#1d4ed8;color:#ffffff;">▲</button>
      <div id="critical-card" onclick="window.__hit=1" style="background:#ffffff;color:#0f172a;">Critical Card</div>
      <button id="adjacent-small" type="button" style="background:#1d4ed8;color:#ffffff;">Info</button>
      <button id="bottom-small" type="button" style="background:#1d4ed8;color:#ffffff;">Footer</button>
    </body></html>`;

    const dom = new JSDOM(html, { pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 640, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 600, configurable: true });

    const leftUpvote = doc.getElementById('left-upvote')!;
    const criticalCard = doc.getElementById('critical-card')!;
    const adjacentSmall = doc.getElementById('adjacent-small')!;
    const bottomSmall = doc.getElementById('bottom-small')!;

    // Left-edge narrow control: x + width = 8 + 16 = 24 < 76 -> left: 0; right: auto
    mockRect(leftUpvote, { left: 8, top: 20, width: 16, height: 16 });
    // Two overlapping controls: criticalCard (critical) vs adjacentSmall (medium) at the same right/bottom area
    mockRect(criticalCard, { left: 260, top: 180, width: 90, height: 32 });
    mockRect(adjacentSmall, { left: 315, top: 182, width: 34, height: 30 });
    // Bottom-edge control: y + height + 18 = 582 + 24 + 18 = 624 > 600 -> top: -16px; bottom: auto
    mockRect(bottomSmall, { left: 300, top: 582, width: 34, height: 24 });

    const probe = createProbeInWindow(win, doc, { showOverlays: true, viewportMode: 'desktop' });
    probe.runProbe();

    const overlayRoot = doc.getElementById('bz-overlay-root')!;
    const leftId = leftUpvote.getAttribute('data-bz-id')!;
    const criticalId = criticalCard.getAttribute('data-bz-id')!;
    const adjacentId = adjacentSmall.getAttribute('data-bz-id')!;
    const bottomId = bottomSmall.getAttribute('data-bz-id')!;

    // Left-edge tag anchored left: 0; right: auto
    const leftBox = overlayRoot.querySelector<HTMLElement>(
      `[data-bz-overlay="defect-box"][data-target-node-id="${leftId}"]`
    )!;
    const leftTag = leftBox.querySelector<HTMLElement>('[data-bz-overlay="defect-tag"]')!;
    expect(leftTag).not.toBeNull();
    expect(leftTag.style.left === '0px' || leftTag.style.left === '0').toBe(true);
    expect(leftTag.style.right).toBe('auto');

    // Bottom-edge tag flipped above box: top: -16px; bottom: auto
    const bottomBox = overlayRoot.querySelector<HTMLElement>(
      `[data-bz-overlay="defect-box"][data-target-node-id="${bottomId}"]`
    )!;
    const bottomTag = bottomBox.querySelector<HTMLElement>('[data-bz-overlay="defect-tag"]')!;
    expect(bottomTag).not.toBeNull();
    expect(bottomTag.style.top).toBe('-16px');
    expect(bottomTag.style.bottom).toBe('auto');

    // Overlapping pair: BOTH dashed boxes remain visible, but higher-severity criticalCard wins the tag
    const criticalBox = overlayRoot.querySelector<HTMLElement>(
      `[data-bz-overlay="defect-box"][data-target-node-id="${criticalId}"]`
    )!;
    const adjacentBox = overlayRoot.querySelector<HTMLElement>(
      `[data-bz-overlay="defect-box"][data-target-node-id="${adjacentId}"]`
    )!;
    expect(criticalBox).not.toBeNull();
    expect(adjacentBox).not.toBeNull();
    expect(criticalBox.querySelector('[data-bz-overlay="defect-tag"]')).not.toBeNull();
    expect(adjacentBox.querySelector('[data-bz-overlay="defect-tag"]')).toBeNull();

    // Non-dense page (<= 24 defect nodes) must NOT show overflow pill
    expect(overlayRoot.querySelector('[data-bz-overlay="defect-overflow-pill"]')).toBeNull();

    probe.destroy();
  });

  it('caps defect-tag pills to 18 highest-priority non-overlapping items on dense pages (>24 defect nodes) and shows overflow pill', () => {
    const controls: string[] = [];
    // 26 medium-severity small buttons placed first in DOM
    for (let i = 0; i < 26; i += 1) {
      controls.push(
        `<button id="med-${i}" type="button" style="background:#1d4ed8;color:#ffffff;">Item ${i}</button>`
      );
    }
    // 4 critical/high-severity controls placed last in DOM to verify severity-first prioritization
    for (let i = 0; i < 4; i += 1) {
      controls.push(
        `<div id="crit-${i}" onclick="window.__c=${i}" style="background:#ffffff;color:#0f172a;">Action ${i}</div>`
      );
    }
    const html = `<!doctype html><html><body style="background:#ffffff;color:#0f172a;">${controls.join('')}</body></html>`;

    const dom = new JSDOM(html, { pretendToBeVisual: true });
    const win = dom.window as unknown as Window;
    const doc = dom.window.document;
    Object.defineProperty(win, 'innerWidth', { value: 1200, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 900, configurable: true });

    // Place all 30 controls on a spacious grid so none collide with each other
    for (let i = 0; i < 26; i += 1) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      mockRect(doc.getElementById(`med-${i}`)!, {
        left: 90 + col * 200,
        top: 20 + row * 90,
        width: 34,
        height: 28,
      });
    }
    for (let i = 0; i < 4; i += 1) {
      mockRect(doc.getElementById(`crit-${i}`)!, {
        left: 90 + i * 220,
        top: 620,
        width: 110,
        height: 36,
      });
    }

    const probe = createProbeInWindow(win, doc, { showOverlays: true, viewportMode: 'desktop' });
    const snap = probe.runProbe();
    expect(snap.defects.length).toBeGreaterThanOrEqual(30);

    const overlayRoot = doc.getElementById('bz-overlay-root')!;
    const defectBoxes = overlayRoot.querySelectorAll('[data-bz-overlay="defect-box"]');
    const defectTags = overlayRoot.querySelectorAll('[data-bz-overlay="defect-tag"]');
    expect(defectBoxes).toHaveLength(30);
    expect(defectTags).toHaveLength(18);

    // Every critical control placed at the bottom of the DOM MUST still receive a defect-tag
    for (let i = 0; i < 4; i += 1) {
      const critId = doc.getElementById(`crit-${i}`)!.getAttribute('data-bz-id')!;
      const critBox = overlayRoot.querySelector(
        `[data-bz-overlay="defect-box"][data-target-node-id="${critId}"]`
      )!;
      expect(critBox.querySelector('[data-bz-overlay="defect-tag"]')).not.toBeNull();
    }

    // Overflow pill shows exact count of remaining barriers (30 - 18 = 12)
    const overflowPill = overlayRoot.querySelector('[data-bz-overlay="defect-overflow-pill"]');
    expect(overflowPill).not.toBeNull();
    expect(overflowPill?.textContent).toBe('+12 more barriers in inspector');

    probe.destroy();
  });
});
