import { DEFAULT_AFTER_HTML, DEFAULT_BEFORE_HTML } from '../fixtures/sandboxPreview';
import { SandboxedStageBridge } from '../probe/stageBridge';
import type {
  ActionExecutionResult,
  HealthResponse,
  ProbeActionType,
  ProbeDefect,
  ProbeSnapshot,
  StageSlot,
  StudioActionLogEntry,
  ViewportMode,
} from '../types/contracts';

type InspectorTab = 'defects' | 'a11y' | 'log' | 'json';

const VIEWPORT_MODES: ReadonlyArray<{ mode: ViewportMode; label: string; title: string }> = [
  { mode: 'desktop', label: 'Desktop', title: 'Standard desktop viewport' },
  { mode: 'mobile_360', label: 'Mobile 360dp', title: 'Compact 360dp mobile viewport' },
  { mode: 'zoom_200', label: '200% Zoom', title: 'WCAG 1.4.10 200% zoom reflow simulation' },
  { mode: 'i18n_expand_35', label: '+35% i18n', title: 'Simulated +35% German/Dutch text expansion' },
];

const KEY_ACTIONS: ReadonlyArray<{ action: ProbeActionType; label: string }> = [
  { action: 'TAB', label: 'Tab' },
  { action: 'SHIFT_TAB', label: 'Shift+Tab' },
  { action: 'ENTER', label: 'Enter' },
  { action: 'SPACE', label: 'Space' },
  { action: 'ESCAPE', label: 'Escape' },
];

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function nowStamp(): string {
  return new Date().toTimeString().slice(0, 8);
}

/**
 * BarrierZero Split-Stage Studio Controller.
 * Owns the side-by-side Before/After sandboxed iframes, viewport mode controls,
 * postMessage DOM physics probe bridges, live action executor, and inspector dock.
 */
export class StudioApp {
  private readonly root: HTMLElement;
  private viewportMode: ViewportMode = 'desktop';
  private showOverlays = true;
  private activeTab: InspectorTab = 'defects';
  private inspectorSlot: StageSlot = 'before';
  private actionLog: StudioActionLogEntry[] = [];
  private logSeq = 0;

  private beforeBridge!: SandboxedStageBridge;
  private afterBridge!: SandboxedStageBridge;
  private beforeFrame!: HTMLElement;
  private afterFrame!: HTMLElement;
  private statusAnnouncer!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async init(): Promise<void> {
    this.renderShell();
    this.wireControls();
    void this.refreshHealth();

    await Promise.allSettled([
      this.loadBeforeHtml(DEFAULT_BEFORE_HTML),
      this.loadAfterHtml(DEFAULT_AFTER_HTML),
    ]);
  }

  async loadBeforeHtml(html: string): Promise<ProbeSnapshot> {
    const snap = await this.beforeBridge.mountHtml(html, this.viewportMode, this.showOverlays);
    this.pushLog('before', 'PROBE', `Mounted Before stage (${snap.defects.length} defects detected)`, null, snap.active_node_id, snap.modal_trap_detected, snap.defects.length);
    this.renderStageTelemetry('before', snap);
    this.renderInspector();
    return snap;
  }

  async loadAfterHtml(html: string): Promise<ProbeSnapshot> {
    const snap = await this.afterBridge.mountHtml(html, this.viewportMode, this.showOverlays);
    this.pushLog('after', 'PROBE', `Mounted After stage (${snap.defects.length} defects detected)`, null, snap.active_node_id, snap.modal_trap_detected, snap.defects.length);
    this.renderStageTelemetry('after', snap);
    this.renderInspector();
    return snap;
  }

  getSnapshot(slot: StageSlot): ProbeSnapshot | null {
    return slot === 'before' ? this.beforeBridge.snapshot : this.afterBridge.snapshot;
  }

  async setViewportMode(mode: ViewportMode): Promise<void> {
    this.viewportMode = mode;
    this.beforeFrame.dataset.mode = mode;
    this.afterFrame.dataset.mode = mode;

    this.root.querySelectorAll<HTMLButtonElement>('[data-vp-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.vpMode === mode));
    });

    // Wait one animation frame so iframe container dimensions settle before probing
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    const [beforeSnap, afterSnap] = await Promise.all([
      this.beforeBridge.setViewportMode(mode).catch(() => null),
      this.afterBridge.setViewportMode(mode).catch(() => null),
    ]);

    if (beforeSnap) {
      this.renderStageTelemetry('before', beforeSnap);
      this.pushLog(
        'before',
        'VIEWPORT',
        `Switched viewport to ${mode} (${beforeSnap.viewport_width}x${beforeSnap.viewport_height})`,
        beforeSnap.active_node_id,
        beforeSnap.active_node_id,
        beforeSnap.modal_trap_detected,
        beforeSnap.defects.length
      );
    }
    if (afterSnap) {
      this.renderStageTelemetry('after', afterSnap);
    }
    this.renderInspector();
    this.announce(`Viewport switched to ${mode}`);
  }

  async executeAction(
    slot: StageSlot,
    action: ProbeActionType,
    targetNodeId?: string | null
  ): Promise<ActionExecutionResult> {
    const bridge = slot === 'before' ? this.beforeBridge : this.afterBridge;
    const result = await bridge.executeAction(action, targetNodeId ?? null);
    this.renderStageTelemetry(slot, result.snapshot);
    this.pushLog(
      slot,
      action,
      result.effect,
      result.previous_node_id,
      result.active_node_id,
      result.modal_trap_detected,
      result.snapshot.defects.length
    );
    this.renderInspector();
    this.announce(`${slot} stage: ${result.effect}`);
    return result;
  }

  async reprobeBoth(): Promise<void> {
    const [b, a] = await Promise.all([
      this.beforeBridge.runProbe().catch(() => null),
      this.afterBridge.runProbe().catch(() => null),
    ]);
    if (b) this.renderStageTelemetry('before', b);
    if (a) this.renderStageTelemetry('after', a);
    this.renderInspector();
    this.announce('Re-probed Before and After stages');
  }

  setOverlays(enabled: boolean): void {
    this.showOverlays = enabled;
    const btn = this.root.querySelector<HTMLButtonElement>('#toggle-overlays-btn');
    if (btn) {
      btn.setAttribute('aria-pressed', String(enabled));
      btn.textContent = enabled ? 'Overlays: On' : 'Overlays: Off';
    }
    this.beforeBridge.setOverlays(enabled);
    this.afterBridge.setOverlays(enabled);
  }

  destroy(): void {
    this.beforeBridge.destroy();
    this.afterBridge.destroy();
  }

  private renderShell(): void {
    const vpButtons = VIEWPORT_MODES.map(
      (item) => `
        <button
          type="button"
          class="seg-btn"
          data-vp-mode="${item.mode}"
          aria-pressed="${item.mode === this.viewportMode}"
          title="${escapeHtml(item.title)}"
        >${escapeHtml(item.label)}</button>`
    ).join('');

    this.root.innerHTML = `
      <div class="studio-shell">
        <header class="studio-topbar">
          <div class="brand-cluster">
            <div class="brand-logo" aria-hidden="true">B0</div>
            <div>
              <h1 class="brand-title">BarrierZero Studio</h1>
              <div class="brand-subtitle">Split-Stage DOM Physics, Accessibility &amp; Remediation Workbench</div>
            </div>
          </div>

          <div class="topbar-controls">
            <div class="segmented-control" role="group" aria-label="Viewport simulation mode">
              ${vpButtons}
            </div>
            <button type="button" id="toggle-overlays-btn" class="btn" aria-pressed="true">Overlays: On</button>
            <button type="button" id="reprobe-btn" class="btn btn-accent">Re-Probe Both</button>
            <div class="health-pill" id="health-pill" title="Backend runtime status">
              <span class="health-dot" id="health-dot"></span>
              <span id="health-text">Checking API…</span>
            </div>
          </div>
        </header>

        <div id="pipeline-slot-top" class="pipeline-slot" aria-label="Autonomous pipeline controls"></div>

        <main class="studio-main">
          <section class="split-stage-grid" aria-label="Before and After live sandboxed viewports">
            ${this.renderStageCard('before', 'Before · Target App')}
            ${this.renderStageCard('after', 'After · Remediated')}
          </section>

          <section class="inspector-dock" aria-label="Deterministic DOM Physics and Accessibility Inspector">
            <div class="inspector-header">
              <div class="inspector-tabs" role="tablist" aria-label="Inspector views">
                <button type="button" class="tab-btn" role="tab" data-tab="defects" aria-selected="true">Defects &amp; Delta</button>
                <button type="button" class="tab-btn" role="tab" data-tab="a11y" aria-selected="false">Accessibility Tree</button>
                <button type="button" class="tab-btn" role="tab" data-tab="log" aria-selected="false">Action Timeline</button>
                <button type="button" class="tab-btn" role="tab" data-tab="json" aria-selected="false">ProbeSnapshot JSON</button>
              </div>
              <div class="topbar-controls">
                <div class="segmented-control" role="group" aria-label="Inspector stage focus">
                  <button type="button" class="seg-btn" data-inspector-slot="before" aria-pressed="true">Inspect Before</button>
                  <button type="button" class="seg-btn" data-inspector-slot="after" aria-pressed="false">Inspect After</button>
                </div>
                <button type="button" class="btn btn-sm" id="copy-json-btn">Copy Snapshot JSON</button>
              </div>
            </div>
            <div class="inspector-body" id="inspector-body"></div>
          </section>
        </main>

        <div id="studio-announcer" class="sr-only" role="status" aria-live="polite"></div>
      </div>
    `;

    this.beforeFrame = this.mustQuery<HTMLElement>('#frame-before');
    this.afterFrame = this.mustQuery<HTMLElement>('#frame-after');
    this.statusAnnouncer = this.mustQuery<HTMLElement>('#studio-announcer');

    const beforeIframe = this.mustQuery<HTMLIFrameElement>('#iframe-before');
    const afterIframe = this.mustQuery<HTMLIFrameElement>('#iframe-after');

    this.beforeBridge = new SandboxedStageBridge('before', beforeIframe, {
      onSnapshot: (slot, snap) => {
        this.renderStageTelemetry(slot, snap);
        this.renderInspector();
      },
      onError: (slot, err) => this.announce(`${slot} probe error: ${err}`),
    });

    this.afterBridge = new SandboxedStageBridge('after', afterIframe, {
      onSnapshot: (slot, snap) => {
        this.renderStageTelemetry(slot, snap);
        this.renderInspector();
      },
      onError: (slot, err) => this.announce(`${slot} probe error: ${err}`),
    });
  }

  private renderStageCard(slot: StageSlot, heading: string): string {
    const keyButtons = KEY_ACTIONS.map(
      (k) =>
        `<button type="button" class="key-btn" data-stage-action="${k.action}" data-slot="${slot}">${escapeHtml(k.label)}</button>`
    ).join('');

    return `
      <article class="stage-card ${slot}-card" data-stage-card="${slot}">
        <div class="stage-header">
          <div class="stage-title-row">
            <span class="slot-badge ${slot}">${escapeHtml(heading)}</span>
          </div>
          <div class="stage-meta-pills" id="meta-${slot}">
            <span class="metric-pill">Booting probe…</span>
          </div>
        </div>

        <div class="viewport-stage-well">
          <div class="viewport-frame" id="frame-${slot}" data-mode="${this.viewportMode}">
            <iframe
              id="iframe-${slot}"
              class="stage-iframe"
              sandbox="allow-scripts"
              title="${escapeHtml(heading)} sandboxed viewport"
            ></iframe>
          </div>
        </div>

        <div class="stage-action-bar" aria-label="Live actions for ${slot} stage">
          <div class="action-key-group">
            ${keyButtons}
          </div>
          <div class="click-target-group">
            <select id="node-select-${slot}" class="node-select" aria-label="Target node for click in ${slot} stage">
              <option value="">Select node…</option>
            </select>
            <button type="button" class="key-btn" data-click-selected="${slot}">Click ID</button>
          </div>
        </div>
      </article>
    `;
  }

  private wireControls(): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-vp-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.vpMode as ViewportMode | undefined;
        if (mode) {
          void this.setViewportMode(mode);
        }
      });
    });

    this.mustQuery<HTMLButtonElement>('#toggle-overlays-btn').addEventListener('click', () => {
      this.setOverlays(!this.showOverlays);
    });

    this.mustQuery<HTMLButtonElement>('#reprobe-btn').addEventListener('click', () => {
      void this.reprobeBoth();
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-stage-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.slot as StageSlot;
        const action = btn.dataset.stageAction as ProbeActionType;
        void this.executeAction(slot, action);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-click-selected]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.clickSelected as StageSlot;
        const select = this.mustQuery<HTMLSelectElement>(`#node-select-${slot}`);
        if (select.value) {
          void this.executeAction(slot, 'CLICK_ID', select.value);
        }
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as InspectorTab;
        this.activeTab = tab;
        this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((t) => {
          t.setAttribute('aria-selected', String(t.dataset.tab === tab));
        });
        this.renderInspector();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-inspector-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.inspectorSlot as StageSlot;
        this.inspectorSlot = slot;
        this.root.querySelectorAll<HTMLButtonElement>('[data-inspector-slot]').forEach((b) => {
          b.setAttribute('aria-pressed', String(b.dataset.inspectorSlot === slot));
        });
        this.renderInspector();
      });
    });

    this.mustQuery<HTMLButtonElement>('#copy-json-btn').addEventListener('click', async () => {
      const snap = this.getSnapshot(this.inspectorSlot);
      if (!snap) return;
      try {
        await navigator.clipboard.writeText(JSON.stringify(snap, null, 2));
        this.announce(`Copied ${this.inspectorSlot} ProbeSnapshot JSON to clipboard`);
      } catch {
        this.announce('Clipboard copy unavailable in this browser context');
      }
    });
  }

  private async refreshHealth(): Promise<void> {
    const dot = this.mustQuery<HTMLElement>('#health-dot');
    const text = this.mustQuery<HTMLElement>('#health-text');
    try {
      const resp = await fetch('/api/health');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as HealthResponse;
      dot.className = data.gemini_key_configured ? 'health-dot ok' : 'health-dot warn';
      text.textContent = `${data.models.reasoning} · ${data.models.decision}`;
      const pill = this.mustQuery<HTMLElement>('#health-pill');
      pill.title = `v${data.version} | reasoning=${data.models.reasoning} | escalation=${data.models.escalation} | decision=${data.models.decision} | tts=${data.models.tts}`;
    } catch {
      dot.className = 'health-dot warn';
      text.textContent = 'Local Probe Mode';
    }
  }

  private renderStageTelemetry(slot: StageSlot, snap: ProbeSnapshot): void {
    const metaEl = this.mustQuery<HTMLElement>(`#meta-${slot}`);
    const critCount = snap.defects.filter((d) => d.severity === 'critical' || d.severity === 'high').length;
    const totalDefects = snap.defects.length;

    const defectClass = totalDefects === 0 ? 'clean' : critCount > 0 ? 'critical' : 'warn';
    const trapPill = snap.modal_trap_detected
      ? `<span class="metric-pill critical">FOCUS TRAP</span>`
      : '';
    const focusPill = snap.active_node_id
      ? `<span class="metric-pill focus">Focus: ${escapeHtml(snap.active_node_id)}</span>`
      : `<span class="metric-pill">Focus: none</span>`;

    metaEl.innerHTML = `
      <span class="metric-pill">${snap.viewport_width}×${snap.viewport_height}</span>
      <span class="metric-pill ${defectClass}">${totalDefects} ${totalDefects === 1 ? 'defect' : 'defects'}</span>
      ${trapPill}
      ${focusPill}
    `;

    // Populate CLICK_ID dropdown with probed nodes
    const select = this.mustQuery<HTMLSelectElement>(`#node-select-${slot}`);
    const prevValue = select.value;
    const clickableNodes = snap.nodes.filter(
      (n) =>
        n.focusable ||
        ['button', 'link', 'textbox', 'checkbox', 'radio', 'switch', 'combobox', 'generic'].includes(
          n.role
        )
    );
    const optionsHtml = clickableNodes
      .slice(0, 45)
      .map((n) => {
        const label = n.accessible_name || n.visible_text || '(unlabeled)';
        return `<option value="${escapeHtml(n.node_id)}">${escapeHtml(n.node_id)} · ${escapeHtml(n.tag)} "${escapeHtml(label.slice(0, 26))}"</option>`;
      })
      .join('');
    select.innerHTML = `<option value="">Select node…</option>${optionsHtml}`;
    if (prevValue && clickableNodes.some((n) => n.node_id === prevValue)) {
      select.value = prevValue;
    }
  }

  private renderInspector(): void {
    const body = this.mustQuery<HTMLElement>('#inspector-body');
    const beforeSnap = this.beforeBridge.snapshot;
    const afterSnap = this.afterBridge.snapshot;

    if (this.activeTab === 'defects') {
      body.innerHTML = `
        <div class="defects-split">
          <div>
            <h2 class="defect-column-title">
              <span>Before Stage Defects</span>
              <span>${beforeSnap ? beforeSnap.defects.length : 0} found</span>
            </h2>
            ${this.renderDefectList('before', beforeSnap?.defects ?? [])}
          </div>
          <div>
            <h2 class="defect-column-title">
              <span>After Stage Defects</span>
              <span>${afterSnap ? afterSnap.defects.length : 0} found</span>
            </h2>
            ${this.renderDefectList('after', afterSnap?.defects ?? [])}
          </div>
        </div>
      `;
      body.querySelectorAll<HTMLButtonElement>('[data-highlight-slot]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const slot = btn.dataset.highlightSlot as StageSlot;
          const nodeId = btn.dataset.highlightNode || null;
          const bridge = slot === 'before' ? this.beforeBridge : this.afterBridge;
          bridge.highlightNode(nodeId);
        });
      });
      return;
    }

    if (this.activeTab === 'a11y') {
      const snap = this.getSnapshot(this.inspectorSlot);
      if (!snap) {
        body.innerHTML = `<div class="empty-state">Waiting for ${this.inspectorSlot} stage probe…</div>`;
        return;
      }
      const rows = snap.nodes
        .map((n) => {
          const flags: string[] = [];
          if (n.clipped_x) flags.push('<span class="flag-chip">CLIP-X</span>');
          if (n.clipped_y) flags.push('<span class="flag-chip">CLIP-Y</span>');
          if (n.occluded) flags.push('<span class="flag-chip">OCCLUDED</span>');
          if (n.small_touch_target) flags.push('<span class="flag-chip">&lt;44px</span>');
          if (flags.length === 0) flags.push('<span class="flag-chip ok">OK</span>');
          const contrastStr = n.contrast_ratio !== null ? `${n.contrast_ratio.toFixed(2)}:1` : '—';
          const nameDisplay = n.accessible_name
            ? escapeHtml(n.accessible_name.slice(0, 42))
            : '<span class="flag-chip">UNLABELED</span>';
          return `
            <tr>
              <td class="mono">${escapeHtml(n.node_id)}</td>
              <td class="mono">&lt;${escapeHtml(n.tag)}&gt; / ${escapeHtml(n.role)}</td>
              <td>${nameDisplay}</td>
              <td class="mono">${n.focusable ? `tab=${n.tab_index}` : 'no'}</td>
              <td class="mono">${contrastStr}</td>
              <td>${flags.join('')}</td>
              <td>
                <button type="button" class="key-btn" data-row-hl="${escapeHtml(n.node_id)}">Ping</button>
                <button type="button" class="key-btn" data-row-click="${escapeHtml(n.node_id)}">Click</button>
              </td>
            </tr>
          `;
        })
        .join('');

      body.innerHTML = `
        <table class="a11y-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Tag / Role</th>
              <th>Accessible Name</th>
              <th>Focus</th>
              <th>Contrast</th>
              <th>Physics</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `;

      body.querySelectorAll<HTMLButtonElement>('[data-row-hl]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const bridge = this.inspectorSlot === 'before' ? this.beforeBridge : this.afterBridge;
          bridge.highlightNode(btn.dataset.rowHl || null);
        });
      });
      body.querySelectorAll<HTMLButtonElement>('[data-row-click]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.rowClick;
          if (id) void this.executeAction(this.inspectorSlot, 'CLICK_ID', id);
        });
      });
      return;
    }

    if (this.activeTab === 'log') {
      if (this.actionLog.length === 0) {
        body.innerHTML = `<div class="empty-state">Execute Tab, Enter, Space, Escape, or Click ID to inspect live DOM transitions.</div>`;
        return;
      }
      const items = this.actionLog
        .slice(0, 40)
        .map(
          (entry) => `
            <div class="log-row">
              <span class="mono" style="color:var(--text-muted)">${escapeHtml(entry.timestamp)}</span>
              <span class="slot-badge ${entry.slot}">${entry.slot}</span>
              <span class="mono" style="color:#7dd3fc">${escapeHtml(entry.action)}</span>
              <span>${escapeHtml(entry.effect)}</span>
              <span class="mono" style="color:var(--text-secondary)">${entry.active_node_id ? `→ ${escapeHtml(entry.active_node_id)}` : ''}</span>
            </div>
          `
        )
        .join('');
      body.innerHTML = `<div class="log-list">${items}</div>`;
      return;
    }

    const jsonSnap = this.getSnapshot(this.inspectorSlot);
    body.innerHTML = `<pre class="snapshot-pre">${escapeHtml(
      JSON.stringify(jsonSnap, null, 2)
    )}</pre>`;
  }

  private renderDefectList(slot: StageSlot, defects: ProbeDefect[]): string {
    if (defects.length === 0) {
      return `<div class="empty-state">Zero deterministic DOM physics or accessibility barriers detected in ${escapeHtml(this.viewportMode)} mode.</div>`;
    }
    const items = defects
      .map(
        (d) => `
          <button
            type="button"
            class="defect-item ${escapeHtml(d.severity)}"
            data-highlight-slot="${slot}"
            data-highlight-node="${escapeHtml(d.node_id ?? '')}"
          >
            <div class="defect-top">
              <span class="sev-tag ${escapeHtml(d.severity)}">${escapeHtml(d.severity)}</span>
              <span>${escapeHtml(d.kind)}</span>
              <span style="color:var(--text-muted)">${d.node_id ? escapeHtml(d.node_id) : 'document'}</span>
            </div>
            <div class="defect-detail">${escapeHtml(d.detail)}</div>
          </button>
        `
      )
      .join('');
    return `<div class="defect-list">${items}</div>`;
  }

  private pushLog(
    slot: StageSlot,
    action: StudioActionLogEntry['action'],
    effect: string,
    previousNodeId: string | null,
    activeNodeId: string | null,
    modalTrapDetected: boolean,
    defectCount: number
  ): void {
    this.logSeq += 1;
    this.actionLog.unshift({
      id: `log-${this.logSeq}`,
      timestamp: nowStamp(),
      slot,
      action,
      effect,
      previous_node_id: previousNodeId,
      active_node_id: activeNodeId,
      modal_trap_detected: modalTrapDetected,
      defect_count: defectCount,
    });
    if (this.actionLog.length > 80) {
      this.actionLog.length = 80;
    }
  }

  private announce(message: string): void {
    this.statusAnnouncer.textContent = message;
  }

  private mustQuery<T extends HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`Missing required studio element: ${selector}`);
    }
    return el;
  }
}
