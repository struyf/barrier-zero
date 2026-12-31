import probeRuntimeSource from './probeRuntime.js?raw';
import type {
  ActionExecutionResult,
  ProbeActionType,
  ProbeSnapshot,
  ViewportMode,
} from '../types/contracts';

export interface ProbeInstance {
  runProbe: () => ProbeSnapshot;
  executeAction: (
    action: ProbeActionType,
    targetNodeId?: string | null
  ) => ActionExecutionResult;
  applyViewportMode: (mode: ViewportMode) => void;
  setOverlays: (enabled: boolean) => ProbeSnapshot;
  highlightNode: (nodeId: string | null) => ProbeSnapshot;
  announceReady: () => ProbeSnapshot;
  destroy: () => void;
}

type InstallProbeFn = (
  win: Window,
  doc: Document,
  options?: {
    channelId?: string;
    viewportMode?: ViewportMode;
    showOverlays?: boolean;
    listenMessages?: boolean;
  }
) => ProbeInstance;

/**
 * Evaluates the exact same `probeRuntime.js` source that runs inside sandboxed iframes
 * against a target Window/Document (used by deterministic Vitest tests).
 */
export function createProbeInWindow(
  win: Window,
  doc: Document,
  options?: {
    channelId?: string;
    viewportMode?: ViewportMode;
    showOverlays?: boolean;
    listenMessages?: boolean;
  }
): ProbeInstance {
  const hostScope = win as unknown as { __BZ_INSTALL_PROBE__?: InstallProbeFn };
  if (typeof hostScope.__BZ_INSTALL_PROBE__ !== 'function') {
    const loader = new Function('window', 'globalThis', probeRuntimeSource);
    loader(win, win);
  }
  const installer = hostScope.__BZ_INSTALL_PROBE__;
  if (typeof installer !== 'function') {
    throw new Error('Failed to load BarrierZero probe runtime');
  }
  return installer(win, doc, {
    channelId: options?.channelId ?? 'bz-test',
    viewportMode: options?.viewportMode ?? 'desktop',
    showOverlays: options?.showOverlays ?? true,
    listenMessages: options?.listenMessages ?? false,
  });
}
