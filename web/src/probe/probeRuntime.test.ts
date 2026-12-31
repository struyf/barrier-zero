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
});
