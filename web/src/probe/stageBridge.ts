import type {
  ActionExecutionResult,
  EmpathyLensMode,
  HostToIframeMessage,
  IframeToHostMessage,
  ProbeActionType,
  ProbeSnapshot,
  StageSlot,
  ViewportMode,
} from '../types/contracts';
import { buildSandboxedSrcdoc } from './iframeInjector';

interface PendingRequest<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: number;
}

export interface StageBridgeCallbacks {
  onSnapshot?: (slot: StageSlot, snapshot: ProbeSnapshot) => void;
  onError?: (slot: StageSlot, error: string) => void;
}

const REQUEST_TIMEOUT_MS = 5000;

/**
 * Manages a single sandboxed <iframe sandbox="allow-scripts"> stage (`before` or `after`),
 * strictly communicating over window.postMessage with per-mount channel isolation.
 */
export class SandboxedStageBridge {
  readonly slot: StageSlot;
  private readonly iframe: HTMLIFrameElement;
  private readonly callbacks: StageBridgeCallbacks;
  private channelId = '';
  private ready = false;
  private readyWaiters: Array<{ resolve: (snap: ProbeSnapshot) => void; reject: (err: Error) => void }> = [];
  private pendingProbes = new Map<string, PendingRequest<ProbeSnapshot>>();
  private pendingActions = new Map<string, PendingRequest<ActionExecutionResult>>();
  private lastSnapshot: ProbeSnapshot | null = null;
  private currentMode: ViewportMode = 'desktop';
  private showOverlays = true;
  private empathyLensMode: EmpathyLensMode = 'off';
  private reqCounter = 0;

  constructor(slot: StageSlot, iframe: HTMLIFrameElement, callbacks: StageBridgeCallbacks = {}) {
    this.slot = slot;
    this.iframe = iframe;
    this.callbacks = callbacks;
    window.addEventListener('message', this.handleWindowMessage);
  }

  get snapshot(): ProbeSnapshot | null {
    return this.lastSnapshot;
  }

  get isReady(): boolean {
    return this.ready;
  }

  mountHtml(html: string, viewportMode: ViewportMode, showOverlays: boolean): Promise<ProbeSnapshot> {
    this.rejectAllPending(new Error('Stage remounted'));
    this.currentMode = viewportMode;
    this.showOverlays = showOverlays;
    this.ready = false;
    this.channelId = `bz-${this.slot}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const readyPromise = new Promise<ProbeSnapshot>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        reject(new Error(`Timed out waiting for ${this.slot} iframe probe readiness`));
      }, REQUEST_TIMEOUT_MS);
      this.readyWaiters.push({
        resolve: (snap) => {
          window.clearTimeout(timer);
          resolve(snap);
        },
        reject: (err) => {
          window.clearTimeout(timer);
          reject(err);
        },
      });
    });

    this.iframe.setAttribute('sandbox', 'allow-scripts');
    this.iframe.srcdoc = buildSandboxedSrcdoc(html, {
      channelId: this.channelId,
      viewportMode,
      showOverlays,
      empathyLens: this.empathyLensMode,
    });

    return readyPromise;
  }

  async runProbe(): Promise<ProbeSnapshot> {
    await this.ensureReady();
    const requestId = this.nextRequestId();
    return new Promise<ProbeSnapshot>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pendingProbes.delete(requestId);
        reject(new Error(`Probe timeout on ${this.slot} stage`));
      }, REQUEST_TIMEOUT_MS);
      this.pendingProbes.set(requestId, { resolve, reject, timer });
      this.postToIframe({
        type: 'BZ_RUN_PROBE',
        channel_id: this.channelId,
        request_id: requestId,
        show_overlays: this.showOverlays,
      });
    });
  }

  async setViewportMode(mode: ViewportMode): Promise<ProbeSnapshot> {
    this.currentMode = mode;
    await this.ensureReady();
    const requestId = this.nextRequestId();
    return new Promise<ProbeSnapshot>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pendingProbes.delete(requestId);
        reject(new Error(`Viewport mode update timeout on ${this.slot} stage`));
      }, REQUEST_TIMEOUT_MS);
      this.pendingProbes.set(requestId, { resolve, reject, timer });
      this.postToIframe({
        type: 'BZ_SET_VIEWPORT_MODE',
        channel_id: this.channelId,
        request_id: requestId,
        viewport_mode: mode,
        show_overlays: this.showOverlays,
      });
    });
  }

  async executeAction(
    action: ProbeActionType,
    targetNodeId?: string | null
  ): Promise<ActionExecutionResult> {
    await this.ensureReady();
    const requestId = this.nextRequestId();
    return new Promise<ActionExecutionResult>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pendingActions.delete(requestId);
        reject(new Error(`Action ${action} timeout on ${this.slot} stage`));
      }, REQUEST_TIMEOUT_MS);
      this.pendingActions.set(requestId, { resolve, reject, timer });
      this.postToIframe({
        type: 'BZ_EXEC_ACTION',
        channel_id: this.channelId,
        request_id: requestId,
        action,
        target_node_id: targetNodeId ?? null,
        show_overlays: this.showOverlays,
      });
    });
  }

  setOverlays(enabled: boolean): void {
    this.showOverlays = enabled;
    if (!this.ready) return;
    this.postToIframe({
      type: 'BZ_SET_OVERLAYS',
      channel_id: this.channelId,
      show_overlays: enabled,
    });
  }

  setEmpathyLens(mode: EmpathyLensMode): void {
    this.empathyLensMode = mode;
    if (!this.ready) return;
    this.postToIframe({
      type: 'BZ_SET_EMPATHY_LENS',
      channel_id: this.channelId,
      lens_mode: mode,
    });
  }

  get empathyLens(): EmpathyLensMode {
    return this.empathyLensMode;
  }

  highlightNode(nodeId: string | null): void {
    if (!this.ready) return;
    this.postToIframe({
      type: 'BZ_HIGHLIGHT_NODE',
      channel_id: this.channelId,
      node_id: nodeId,
    });
  }

  get viewportMode(): ViewportMode {
    return this.currentMode;
  }

  destroy(): void {
    window.removeEventListener('message', this.handleWindowMessage);
    this.rejectAllPending(new Error('Stage bridge destroyed'));
  }

  private async ensureReady(): Promise<void> {
    if (this.ready) return;
    if (this.readyWaiters.length === 0) {
      throw new Error(`${this.slot} stage has no mounted HTML document`);
    }
    await new Promise<void>((resolve, reject) => {
      this.readyWaiters.push({
        resolve: () => resolve(),
        reject,
      });
    });
  }

  private nextRequestId(): string {
    this.reqCounter += 1;
    return `${this.slot}-req-${this.reqCounter}`;
  }

  private postToIframe(message: HostToIframeMessage): void {
    const targetWin = this.iframe.contentWindow;
    if (!targetWin) {
      throw new Error(`${this.slot} iframe contentWindow unavailable`);
    }
    targetWin.postMessage(message, '*');
  }

  private rejectAllPending(err: Error): void {
    for (const waiter of this.readyWaiters) {
      waiter.reject(err);
    }
    this.readyWaiters = [];
    for (const pending of this.pendingProbes.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pendingProbes.clear();
    for (const pending of this.pendingActions.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pendingActions.clear();
  }

  private handleWindowMessage = (event: MessageEvent): void => {
    if (event.source !== this.iframe.contentWindow) return;
    const data = event.data as IframeToHostMessage | null;
    if (!data || typeof data !== 'object' || data.channel_id !== this.channelId) return;

    if (data.type === 'BZ_PROBE_READY') {
      this.ready = true;
      this.lastSnapshot = data.snapshot;
      const waiters = this.readyWaiters.splice(0, this.readyWaiters.length);
      for (const w of waiters) {
        w.resolve(data.snapshot);
      }
      this.callbacks.onSnapshot?.(this.slot, data.snapshot);
      return;
    }

    if (data.type === 'BZ_PROBE_RESULT') {
      this.lastSnapshot = data.snapshot;
      const req = this.pendingProbes.get(data.request_id);
      if (req) {
        window.clearTimeout(req.timer);
        this.pendingProbes.delete(data.request_id);
        req.resolve(data.snapshot);
      }
      this.callbacks.onSnapshot?.(this.slot, data.snapshot);
      return;
    }

    if (data.type === 'BZ_ACTION_RESULT') {
      this.lastSnapshot = data.result.snapshot;
      const req = this.pendingActions.get(data.request_id);
      if (req) {
        window.clearTimeout(req.timer);
        this.pendingActions.delete(data.request_id);
        req.resolve(data.result);
      }
      this.callbacks.onSnapshot?.(this.slot, data.result.snapshot);
      return;
    }

    if (data.type === 'BZ_PROBE_ERROR') {
      if (data.request_id) {
        const pReq = this.pendingProbes.get(data.request_id);
        if (pReq) {
          window.clearTimeout(pReq.timer);
          this.pendingProbes.delete(data.request_id);
          pReq.reject(new Error(data.error));
        }
        const aReq = this.pendingActions.get(data.request_id);
        if (aReq) {
          window.clearTimeout(aReq.timer);
          this.pendingActions.delete(data.request_id);
          aReq.reject(new Error(data.error));
        }
      }
      this.callbacks.onError?.(this.slot, data.error);
    }
  };
}
