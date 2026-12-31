import probeRuntimeSource from './probeRuntime.js?raw';
import type { EmpathyLensMode, ViewportMode } from '../types/contracts';

export interface InjectProbeOptions {
  channelId: string;
  viewportMode: ViewportMode;
  showOverlays: boolean;
  empathyLens?: EmpathyLensMode;
}

/**
 * Escapes closing script tags inside inline probe source so it can be safely embedded
 * inside any HTML document mounted in <iframe sandbox="allow-scripts" srcdoc="...">.
 */
function escapeScriptContent(source: string): string {
  return source.replace(/<\/script/gi, '<\\/script');
}

/**
 * Injects the deterministic BarrierZero DOM physics & A11y probe directly into an HTML
 * document for execution inside a sandboxed iframe communicating strictly via postMessage.
 */
export function buildSandboxedSrcdoc(rawHtml: string, options: InjectProbeOptions): string {
  const bootstrapConfig = JSON.stringify({
    channelId: options.channelId,
    viewportMode: options.viewportMode,
    showOverlays: options.showOverlays,
    empathyLens: options.empathyLens ?? 'off',
  });

  const injectedBlock = `
<script data-bz-probe="runtime">
${escapeScriptContent(probeRuntimeSource)}
(function () {
  var cfg = ${bootstrapConfig};
  function boot() {
    if (typeof window.__BZ_INSTALL_PROBE__ !== 'function') return;
    var probe = window.__BZ_INSTALL_PROBE__(window, document, cfg);
    window.__BZ_ACTIVE_PROBE__ = probe;
    requestAnimationFrame(function () {
      probe.announceReady();
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
</script>`;

  const trimmed = rawHtml.trim();
  const hasHtmlShell = /<html[\s>]/i.test(trimmed);
  const fullHtml = hasHtmlShell
    ? trimmed
    : `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${trimmed}</body></html>`;

  if (/<\/body>/i.test(fullHtml)) {
    return fullHtml.replace(/<\/body>/i, `${injectedBlock}\n</body>`);
  }
  if (/<\/html>/i.test(fullHtml)) {
    return fullHtml.replace(/<\/html>/i, `${injectedBlock}\n</html>`);
  }
  return `${fullHtml}\n${injectedBlock}`;
}
