(function (globalScope) {
  'use strict';

  function installBarrierZeroProbe(win, doc, options) {
    const opts = options || {};
    const channelId = opts.channelId || 'bz-default';
    let currentViewportMode = opts.viewportMode || 'desktop';
    let overlaysEnabled = opts.showOverlays !== false;
    let empathyLensMode = normalizeEmpathyLens(opts.empathyLens);
    let idCounter = 0;
    let highlightedNodeId = null;
    let lastEscapeFailedModal = null;
    let interceptedNavigation = null;
    let originalTextMap = new WeakMap();
    let expandedTextNodes = [];
    let overlayRoot = null;

    const JARGON_TERM_RE =
      /\b(pursuant|ordinance|domiciliary|antecedent|solvency|corroborated|arrears|instrumentation|provisional|disbursement|adjudication|attestation|dossier|bilateral|concurrence|remunerated|differentials?|ratification|contingent|reassignments|sla-tier|statutory|aforementioned|herein|hereof|forfeiture|indemnify|notwithstanding|affidavit|non-compliance|subparagraph|stipulated)\b/gi;

    function normalizeEmpathyLens(mode) {
      if (
        mode === 'blind_curtain' ||
        mode === 'low_vision' ||
        mode === 'cognitive_friction'
      ) {
        return mode;
      }
      return 'off';
    }

    const NAMED_COLORS = {
      transparent: { r: 0, g: 0, b: 0, a: 0 },
      black: { r: 0, g: 0, b: 0, a: 1 },
      white: { r: 255, g: 255, b: 255, a: 1 },
      red: { r: 255, g: 0, b: 0, a: 1 },
      green: { r: 0, g: 128, b: 0, a: 1 },
      blue: { r: 0, g: 0, b: 255, a: 1 },
      gray: { r: 128, g: 128, b: 128, a: 1 },
      grey: { r: 128, g: 128, b: 128, a: 1 },
      silver: { r: 192, g: 192, b: 192, a: 1 },
      lightgray: { r: 211, g: 211, b: 211, a: 1 },
      lightgrey: { r: 211, g: 211, b: 211, a: 1 },
      darkgray: { r: 169, g: 169, b: 169, a: 1 },
      darkgrey: { r: 169, g: 169, b: 169, a: 1 },
      navy: { r: 0, g: 0, b: 128, a: 1 },
      yellow: { r: 255, g: 255, b: 0, a: 1 },
      orange: { r: 255, g: 165, b: 0, a: 1 },
    };

    function clampByte(n) {
      return Math.max(0, Math.min(255, Math.round(n)));
    }

    function clampAlpha(n) {
      return Math.max(0, Math.min(1, n));
    }

    function parseCssColor(raw) {
      if (!raw) return null;
      const trimmed = String(raw).trim().toLowerCase();
      if (!trimmed) return null;
      if (Object.prototype.hasOwnProperty.call(NAMED_COLORS, trimmed)) {
        const c = NAMED_COLORS[trimmed];
        return { r: c.r, g: c.g, b: c.b, a: c.a };
      }
      if (trimmed.charAt(0) === '#') {
        const hex = trimmed.slice(1);
        if (hex.length === 3 || hex.length === 4) {
          const r = parseInt(hex[0] + hex[0], 16);
          const g = parseInt(hex[1] + hex[1], 16);
          const b = parseInt(hex[2] + hex[2], 16);
          const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
          if ([r, g, b, a].some(Number.isNaN)) return null;
          return { r: r, g: g, b: b, a: a };
        }
        if (hex.length === 6 || hex.length === 8) {
          const r = parseInt(hex.slice(0, 2), 16);
          const g = parseInt(hex.slice(2, 4), 16);
          const b = parseInt(hex.slice(4, 6), 16);
          const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
          if ([r, g, b, a].some(Number.isNaN)) return null;
          return { r: r, g: g, b: b, a: a };
        }
        return null;
      }
      const m = trimmed.match(/^rgba?\(([^)]+)\)$/);
      if (m) {
        const parts = m[1]
          .replace(/\//g, ' ')
          .replace(/,/g, ' ')
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        if (parts.length < 3) return null;
        const ch = function (tok) {
          return tok.endsWith('%') ? (parseFloat(tok) / 100) * 255 : parseFloat(tok);
        };
        const r = ch(parts[0]);
        const g = ch(parts[1]);
        const b = ch(parts[2]);
        let a = 1;
        if (parts.length >= 4) {
          a = parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
        }
        if ([r, g, b, a].some(Number.isNaN)) return null;
        return { r: clampByte(r), g: clampByte(g), b: clampByte(b), a: clampAlpha(a) };
      }
      return null;
    }

    function compositeOver(fg, bg) {
      const outA = fg.a + bg.a * (1 - fg.a);
      if (outA <= 0) return { r: 0, g: 0, b: 0, a: 0 };
      return {
        r: clampByte((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / outA),
        g: clampByte((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / outA),
        b: clampByte((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / outA),
        a: clampAlpha(outA),
      };
    }

    function linearize(c) {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }

    function luminance(c) {
      return 0.2126 * linearize(c.r) + 0.7152 * linearize(c.g) + 0.0722 * linearize(c.b);
    }

    function calcContrastRatio(fg, bg) {
      const resolvedFg = fg.a < 1 ? compositeOver(fg, bg) : fg;
      const l1 = luminance(resolvedFg);
      const l2 = luminance(bg);
      const lighter = Math.max(l1, l2);
      const darker = Math.min(l1, l2);
      return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
    }

    function isOverlayElement(el) {
      if (!el || el.nodeType !== 1) return false;
      return Boolean(
        el.id === 'bz-overlay-root' ||
          el.hasAttribute('data-bz-overlay') ||
          el.hasAttribute('data-bz-probe') ||
          el.hasAttribute('data-bz-mode-style') ||
          (el.closest && el.closest('#bz-overlay-root, [data-bz-overlay]'))
      );
    }

    function getViewportDimensions() {
      const width =
        win.innerWidth ||
        (doc.documentElement && doc.documentElement.clientWidth) ||
        (doc.body && doc.body.clientWidth) ||
        1024;
      const height =
        win.innerHeight ||
        (doc.documentElement && doc.documentElement.clientHeight) ||
        (doc.body && doc.body.clientHeight) ||
        768;
      return { width: Math.round(width), height: Math.round(height) };
    }

    function safeComputedStyle(el) {
      try {
        return win.getComputedStyle(el);
      } catch (_err) {
        return null;
      }
    }

    function isElementVisible(el) {
      if (!el || el.nodeType !== 1 || isOverlayElement(el)) return false;
      if (el.hidden) return false;
      if (el.tagName === 'DIALOG' && !el.hasAttribute('open')) return false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.hidden) return false;
        if (cur.tagName === 'DIALOG' && !cur.hasAttribute('open')) return false;
        const st = safeComputedStyle(cur);
        if (st) {
          if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') {
            return false;
          }
          const opacity = parseFloat(st.opacity);
          if (!Number.isNaN(opacity) && opacity <= 0.01) {
            return false;
          }
        }
        cur = cur.parentElement;
      }
      return true;
    }

    function getElementRect(el) {
      const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!r) {
        return { x: 0, y: 0, width: 0, height: 0 };
      }
      return {
        x: Math.round(r.left * 10) / 10,
        y: Math.round(r.top * 10) / 10,
        width: Math.round(r.width * 10) / 10,
        height: Math.round(r.height * 10) / 10,
      };
    }

    function ensureBzId(el) {
      const existing = el.getAttribute('data-bz-id');
      if (existing) {
        const m = existing.match(/^bz-(\d+)$/);
        if (m) {
          const num = parseInt(m[1], 10);
          if (num > idCounter) idCounter = num;
        }
        return existing;
      }
      idCounter += 1;
      const nextId = 'bz-' + idCounter;
      el.setAttribute('data-bz-id', nextId);
      return nextId;
    }

    function normalizeText(str) {
      return String(str || '')
        .replace(/\s+/g, ' ')
        .trim();
    }

    function extractVisibleText(el) {
      if (!el) return '';
      if (el.nodeType === 3) return el.nodeValue || '';
      if (el.nodeType !== 1) return '';
      if (isOverlayElement(el)) return '';
      const tag = el.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'svg') {
        return '';
      }
      if (el.getAttribute('aria-hidden') === 'true') return '';
      const st = safeComputedStyle(el);
      if (st && (st.display === 'none' || st.visibility === 'hidden')) return '';
      let out = '';
      for (let i = 0; i < el.childNodes.length; i += 1) {
        out += ' ' + extractVisibleText(el.childNodes[i]);
      }
      return normalizeText(out);
    }

    function computeRole(el) {
      const explicit = el.getAttribute('role');
      if (explicit && explicit.trim()) {
        return explicit.trim().toLowerCase().split(/\s+/)[0];
      }
      const tag = el.tagName.toLowerCase();
      if (tag === 'a' && el.hasAttribute('href')) return 'link';
      if (tag === 'button' || tag === 'summary') return 'button';
      if (tag === 'select') return 'combobox';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'dialog') return 'dialog';
      if (tag === 'nav') return 'navigation';
      if (tag === 'main') return 'main';
      if (tag === 'header') return 'banner';
      if (tag === 'footer') return 'contentinfo';
      if (tag === 'form') return 'form';
      if (tag === 'img') return 'img';
      if (/^h[1-6]$/.test(tag)) return 'heading';
      if (tag === 'input') {
        const t = (el.getAttribute('type') || 'text').toLowerCase();
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        if (t === 'submit' || t === 'button' || t === 'reset' || t === 'image') return 'button';
        if (t === 'range') return 'slider';
        if (t === 'search') return 'searchbox';
        return 'textbox';
      }
      return 'generic';
    }

    function computeAccessibleName(el) {
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        const parts = labelledBy
          .trim()
          .split(/\s+/)
          .map(function (refId) {
            const refEl = doc.getElementById(refId);
            return refEl ? extractVisibleText(refEl) : '';
          })
          .filter(Boolean);
        if (parts.length > 0) return normalizeText(parts.join(' '));
      }

      const ariaLabel = el.getAttribute('aria-label');
      if (ariaLabel && ariaLabel.trim()) {
        return normalizeText(ariaLabel);
      }

      const tag = el.tagName.toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') {
        if (el.id) {
          const explicitLabel = doc.querySelector('label[for="' + el.id.replace(/"/g, '\\"') + '"]');
          if (explicitLabel) {
            const txt = extractVisibleText(explicitLabel);
            if (txt) return txt;
          }
        }
        const wrappingLabel = el.closest ? el.closest('label') : null;
        if (wrappingLabel) {
          const txt = extractVisibleText(wrappingLabel);
          if (txt) return txt;
        }
        if (tag === 'input') {
          const t = (el.getAttribute('type') || 'text').toLowerCase();
          if ((t === 'submit' || t === 'button' || t === 'reset') && el.value) {
            return normalizeText(el.value);
          }
          if (t === 'image' && el.getAttribute('alt')) {
            return normalizeText(el.getAttribute('alt'));
          }
        }
        if (el.getAttribute('placeholder')) {
          return normalizeText(el.getAttribute('placeholder'));
        }
      }

      if (tag === 'img') {
        const alt = el.getAttribute('alt');
        if (alt && alt.trim()) return normalizeText(alt);
      }

      const text = extractVisibleText(el);
      if (text) return text;

      const title = el.getAttribute('title');
      if (title && title.trim()) return normalizeText(title);

      const nestedImg = el.querySelector ? el.querySelector('img[alt]') : null;
      if (nestedImg && nestedImg.getAttribute('alt')) {
        return normalizeText(nestedImg.getAttribute('alt'));
      }

      const nestedSvgTitle = el.querySelector ? el.querySelector('svg title') : null;
      if (nestedSvgTitle && nestedSvgTitle.textContent) {
        return normalizeText(nestedSvgTitle.textContent);
      }

      return '';
    }

    function isDisabled(el) {
      if (el.disabled === true) return true;
      if (el.hasAttribute('disabled')) return true;
      if (el.getAttribute('aria-disabled') === 'true') return true;
      if (el.closest && el.closest('[inert], fieldset[disabled]')) return true;
      return false;
    }

    function isNativelyFocusable(el) {
      const tag = el.tagName.toLowerCase();
      if (tag === 'button' || tag === 'select' || tag === 'textarea' || tag === 'summary') {
        return true;
      }
      if (tag === 'input') {
        return (el.getAttribute('type') || 'text').toLowerCase() !== 'hidden';
      }
      if (tag === 'a' || tag === 'area') {
        return el.hasAttribute('href');
      }
      if (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') !== 'false') {
        return true;
      }
      return false;
    }

    function getEffectiveTabIndex(el) {
      if (el.hasAttribute('tabindex')) {
        const parsed = parseInt(el.getAttribute('tabindex') || '', 10);
        if (!Number.isNaN(parsed)) return parsed;
      }
      return isNativelyFocusable(el) ? 0 : -1;
    }

    function isFocusable(el) {
      if (!isElementVisible(el) || isDisabled(el)) return false;
      const tabIdx = getEffectiveTabIndex(el);
      if (tabIdx < 0) return false;
      return true;
    }

    function isClickableNonSemantic(el) {
      if (!el || el.nodeType !== 1 || el.getAttribute('aria-hidden') === 'true') return false;
      const tag = el.tagName.toLowerCase();
      if (isNativelyFocusable(el)) return false;
      if (tag === 'body' || tag === 'html' || tag === 'main' || tag === 'form' || tag === 'label') {
        return false;
      }
      if (el.closest && el.closest('a[href], button, label, select, summary, [role="switch"]')) {
        return false;
      }
      const hasHandler =
        el.hasAttribute('onclick') ||
        typeof el.onclick === 'function' ||
        el.hasAttribute('data-action') ||
        el.hasAttribute('data-clickable') ||
        el.hasAttribute('data-fare') ||
        el.hasAttribute('data-toggle') ||
        el.hasAttribute('data-switch');
      if (hasHandler) return true;
      const st = safeComputedStyle(el);
      if (st && st.cursor === 'pointer') {
        const parent = el.parentElement;
        const parentSt = parent ? safeComputedStyle(parent) : null;
        if (!parentSt || parentSt.cursor !== 'pointer') {
          return true;
        }
      }
      return false;
    }

    function isVisualSwitchMissingAria(el) {
      if (!el || el.nodeType !== 1) return false;
      if (el.getAttribute('aria-hidden') === 'true') return false;
      const role = computeRole(el);
      const tag = el.tagName.toLowerCase();
      const cls = String(el.className || '').toLowerCase();
      const looksLikeSwitch =
        el.hasAttribute('data-switch') ||
        el.hasAttribute('data-toggle-switch') ||
        /\b(toggle-switch|custom-switch|switch-track|switch-control)\b/.test(cls);
      if (!looksLikeSwitch) return false;

      // Native checkbox inputs (with or without role="switch") carry native checked state
      if (tag === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'checkbox') {
        return false;
      }
      // Decorative track inside an already-accessible switch/checkbox control
      if (
        el.parentElement &&
        el.parentElement.closest &&
        el.parentElement.closest(
          '[role="switch"][aria-checked], [role="checkbox"][aria-checked], input[type="checkbox"]'
        )
      ) {
        return false;
      }
      // Wrapper (e.g. <label class="custom-switch">) containing an accessible switch/checkbox
      if (
        el.querySelector &&
        el.querySelector(
          '[role="switch"][aria-checked], [role="checkbox"][aria-checked], input[type="checkbox"]'
        )
      ) {
        return false;
      }
      // Decorative sibling track inside a <label> that wraps an accessible switch/checkbox
      const enclosingLabel = el.closest ? el.closest('label') : null;
      if (
        enclosingLabel &&
        enclosingLabel.querySelector(
          '[role="switch"][aria-checked], [role="checkbox"][aria-checked], input[type="checkbox"]'
        )
      ) {
        return false;
      }

      const hasRoleSwitch = role === 'switch' || role === 'checkbox';
      const hasAriaChecked = el.hasAttribute('aria-checked');
      return !hasRoleSwitch || !hasAriaChecked;
    }

    function getTabOrder() {
      const all = doc.body ? Array.from(doc.body.querySelectorAll('*')) : [];
      const focusables = all.filter(function (el) {
        if (!isFocusable(el)) return false;
        const rect = getElementRect(el);
        if (rect.width === 0 && rect.height === 0 && !el.hasAttribute('data-bz-virtual-rect')) {
          // In jsdom, getBoundingClientRect defaults to 0x0 unless mocked, so allow focusable in jsdom
          const isJsdom = typeof win.navigator !== 'undefined' && /jsdom/i.test(win.navigator.userAgent || '');
          if (!isJsdom) return false;
        }
        return true;
      });
      const indexed = focusables.map(function (el, domIndex) {
        return { el: el, tabIndex: getEffectiveTabIndex(el), domIndex: domIndex };
      });
      indexed.sort(function (a, b) {
        const aPos = a.tabIndex > 0;
        const bPos = b.tabIndex > 0;
        if (aPos && bPos) {
          return a.tabIndex !== b.tabIndex ? a.tabIndex - b.tabIndex : a.domIndex - b.domIndex;
        }
        if (aPos) return -1;
        if (bPos) return 1;
        return a.domIndex - b.domIndex;
      });
      return indexed.map(function (item) {
        return item.el;
      });
    }

    function resolveEffectiveBackground(el) {
      const layers = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const st = safeComputedStyle(cur);
        if (st && st.backgroundColor) {
          const parsed = parseCssColor(st.backgroundColor);
          if (parsed && parsed.a > 0) {
            layers.push(parsed);
            if (parsed.a >= 0.999) break;
          }
        }
        cur = cur.parentElement;
      }
      let bg = { r: 255, g: 255, b: 255, a: 1 };
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        bg = compositeOver(layers[i], bg);
      }
      return bg;
    }

    function computeElementContrast(el) {
      const st = safeComputedStyle(el);
      if (!st || !st.color) return { ratio: null, threshold: 4.5 };
      const fg = parseCssColor(st.color);
      if (!fg) return { ratio: null, threshold: 4.5 };
      const bg = resolveEffectiveBackground(el);
      const ratio = calcContrastRatio(fg, bg);
      const fontSize = parseFloat(st.fontSize || '16') || 16;
      const rawWeight = st.fontWeight || '400';
      const fontWeight = rawWeight === 'bold' ? 700 : parseInt(rawWeight, 10) || 400;
      const large = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      return { ratio: ratio, threshold: large ? 3.0 : 4.5 };
    }

    function checkClipping(el, rect, vp) {
      let clippedX = false;
      let clippedY = false;
      const st = safeComputedStyle(el);

      if (rect.width > 0) {
        if (rect.x + rect.width > vp.width + 1.5 || rect.x < -1.5) {
          clippedX = true;
        }
      }

      if (st) {
        const ox = st.overflowX || st.overflow || '';
        const oy = st.overflowY || st.overflow || '';
        if (
          (ox === 'hidden' || ox === 'clip') &&
          el.clientWidth > 0 &&
          el.scrollWidth > el.clientWidth + 2
        ) {
          clippedX = true;
        }
        if (
          (oy === 'hidden' || oy === 'clip') &&
          el.clientHeight > 0 &&
          el.scrollHeight > el.clientHeight + 2
        ) {
          clippedY = true;
        }
      }

      let anc = el.parentElement;
      while (anc && anc !== doc.body && anc !== doc.documentElement) {
        const ancSt = safeComputedStyle(anc);
        if (ancSt) {
          const aox = ancSt.overflowX || ancSt.overflow || '';
          const aoy = ancSt.overflowY || ancSt.overflow || '';
          if (aox === 'hidden' || aox === 'clip' || aoy === 'hidden' || aoy === 'clip') {
            const ar = getElementRect(anc);
            if (ar.width > 0 && (aox === 'hidden' || aox === 'clip')) {
              if (rect.width > 0 && (rect.x + rect.width > ar.x + ar.width + 1.5 || rect.x < ar.x - 1.5)) {
                clippedX = true;
              }
            }
            if (ar.height > 0 && (aoy === 'hidden' || aoy === 'clip')) {
              if (rect.height > 0 && (rect.y + rect.height > ar.y + ar.height + 1.5 || rect.y < ar.y - 1.5)) {
                clippedY = true;
              }
            }
          }
        }
        anc = anc.parentElement;
      }

      return { clippedX: clippedX, clippedY: clippedY };
    }

    function getFixedOrStickyOccluders() {
      if (!doc.body) return [];
      const result = [];
      const all = doc.body.querySelectorAll('*');
      for (let i = 0; i < all.length; i += 1) {
        const cand = all[i];
        if (isOverlayElement(cand) || !isElementVisible(cand)) continue;
        const st = safeComputedStyle(cand);
        if (!st) continue;
        if (st.position === 'fixed' || st.position === 'sticky') {
          if (st.pointerEvents === 'none') continue;
          const r = getElementRect(cand);
          if (r.width > 0 && r.height > 0) {
            const z = parseInt(st.zIndex || '0', 10);
            result.push({ el: cand, rect: r, zIndex: Number.isNaN(z) ? 0 : z });
          }
        }
      }
      return result;
    }

    function getEffectiveZIndex(el) {
      let best = 0;
      let cur = el;
      while (cur && cur.nodeType === 1 && cur !== doc.documentElement) {
        const st = safeComputedStyle(cur);
        if (st && st.position && st.position !== 'static') {
          const z = parseInt(st.zIndex || '0', 10);
          if (!Number.isNaN(z) && z > best) {
            best = z;
          }
        }
        cur = cur.parentElement;
      }
      return best;
    }

    function checkOcclusion(el, rect, vp, fixedOccluders, activeModal) {
      if (rect.width <= 0 || rect.height <= 0) return { occluded: false, by: null };
      const visLeft = Math.max(0, rect.x);
      const visRight = Math.min(vp.width, rect.x + rect.width);
      const visTop = Math.max(0, rect.y);
      const visBottom = Math.min(vp.height, rect.y + rect.height);
      if (visRight <= visLeft || visBottom <= visTop) {
        return { occluded: false, by: null };
      }

      const cx = visLeft + (visRight - visLeft) / 2;
      const cy = visTop + (visBottom - visTop) / 2;

      if (typeof doc.elementsFromPoint === 'function') {
        const stack = doc.elementsFromPoint(cx, cy).filter(function (hit) {
          return !isOverlayElement(hit);
        });
        if (stack.length > 0) {
          const top = stack[0];
          if (top && top !== el && !el.contains(top) && !top.contains(el)) {
            return { occluded: true, by: top };
          }
        }
      } else if (typeof doc.elementFromPoint === 'function') {
        const top = doc.elementFromPoint(cx, cy);
        if (top && !isOverlayElement(top) && top !== el && !el.contains(top) && !top.contains(el)) {
          return { occluded: true, by: top };
        }
      }

      // Deterministic geometric overlap check against fixed/sticky bars (essential in jsdom & edge cases)
      const elSt = safeComputedStyle(el);
      const elZ = getEffectiveZIndex(el);
      const elPos = elSt ? elSt.position : 'static';
      const modalZ = activeModal ? getEffectiveZIndex(activeModal) : 0;
      const elInModal = Boolean(activeModal && (el === activeModal || activeModal.contains(el)));
      for (let i = 0; i < fixedOccluders.length; i += 1) {
        const occ = fixedOccluders[i];
        if (occ.el === el || el.contains(occ.el) || occ.el.contains(el)) continue;
        if ((elPos === 'fixed' || elZ > 0) && elZ > occ.zIndex) continue;
        if (
          elInModal &&
          !activeModal.contains(occ.el) &&
          !occ.el.contains(activeModal) &&
          modalZ >= occ.zIndex
        ) {
          continue;
        }
        const or = occ.rect;
        const interLeft = Math.max(rect.x, or.x);
        const interRight = Math.min(rect.x + rect.width, or.x + or.width);
        const interTop = Math.max(rect.y, or.y);
        const interBottom = Math.min(rect.y + rect.height, or.y + or.height);
        if (interRight > interLeft && interBottom > interTop) {
          const overlapArea = (interRight - interLeft) * (interBottom - interTop);
          const elArea = rect.width * rect.height;
          const centerCovered =
            cx >= or.x && cx <= or.x + or.width && cy >= or.y && cy <= or.y + or.height;
          if (centerCovered || (elArea > 0 && overlapArea / elArea >= 0.35)) {
            return { occluded: true, by: occ.el };
          }
        }
      }

      return { occluded: false, by: null };
    }

    function findActiveModal() {
      if (!doc.body) return null;
      const candidates = doc.body.querySelectorAll(
        'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [data-modal="true"], .modal.open, .modal-backdrop.open'
      );
      for (let i = candidates.length - 1; i >= 0; i -= 1) {
        const c = candidates[i];
        if (isElementVisible(c)) {
          return c;
        }
      }
      return null;
    }

    function evaluateModalTrap(modalEl) {
      if (!modalEl) {
        lastEscapeFailedModal = null;
        return { trapped: false, reason: null, modalNodeId: null };
      }
      const modalNodeId = ensureBzId(modalEl);
      if (lastEscapeFailedModal === modalEl) {
        return {
          trapped: true,
          reason: 'Modal remained open after Escape key press (keyboard focus trap confirmed).',
          modalNodeId: modalNodeId,
        };
      }
      const explicitTrap =
        modalEl.getAttribute('data-focus-trap') === 'true' ||
        Boolean(modalEl.closest && modalEl.closest('[data-focus-trap="true"]'));
      if (explicitTrap) {
        return {
          trapped: true,
          reason: 'Active modal traps keyboard focus without a working Escape or accessible close exit.',
          modalNodeId: modalNodeId,
        };
      }
      return { trapped: false, reason: null, modalNodeId: modalNodeId };
    }

    function isNumericOrCounterText(trimmed) {
      if (!trimmed || trimmed.length < 3) return true;
      // Skip date/time strings (e.g. "Friday 18:00", "Sat 14:00–22:00", "Mon–Fri 08:30–17:00", "31 March 2027")
      if (
        /^(?:(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day)?(?:\s*[–—-]\s*(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day)?)?\s+)\d{1,2}:\d{2}(?:\s*[–—-]\s*\d{1,2}:\d{2})?$/i.test(
          trimmed
        ) ||
        /^\d{1,2}\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{4}$/i.test(
          trimmed
        )
      ) {
        return true;
      }
      // Skip counter / ward / quota strings (e.g. "1 (Ward B)", "48h weekly max", "32h / 40h")
      if (
        /^\d+\s*\([A-Za-z0-9\s-]{1,18}\)$/.test(trimmed) ||
        /^\d+(?:\.\d+)?\s*(?:h|hr|hrs|m|min|mins|d|days?|w|wk|wks)\b(?:\s+(?:weekly|daily|monthly|max|min|limit|cap|total)){1,3}$/i.test(
          trimmed
        )
      ) {
        return true;
      }
      const withoutNumericTokens = trimmed
        .replace(
          /[#€$£¥%]?\s*\d+(?:[.,:/–—-]\d+)*(?:\s*(?:h|hr|hrs|m|min|s|sec|d|w|wk|px|dp|rem|em|kb|mb|%|€|\$|£|¥))?\b/gi,
          ' '
        )
        .replace(/[\s/·•|:,.;()[\]{}+–—−\-€$£¥%#°]+/g, ' ')
        .trim();
      return (
        withoutNumericTokens.length < 3 ||
        !/[A-Za-z\u00C0-\u024F]{2,}/.test(withoutNumericTokens)
      );
    }

    function isExpansionWordAlreadyPresent(word, trimmedLower, existingWords) {
      if (existingWords.has(word)) return true;
      if (trimmedLower.indexOf(word) !== -1) return true;
      if (word.length >= 6 && trimmedLower.indexOf(word.slice(0, 6)) !== -1) {
        return true;
      }
      return false;
    }

    function expandStringBy35Percent(str) {
      const trimmed = str.trim();
      if (isNumericOrCounterText(trimmed)) return str;
      // Preserve leading/trailing whitespace
      const leadMatch = str.match(/^\s*/);
      const trailMatch = str.match(/\s*$/);
      const lead = leadMatch ? leadMatch[0] : '';
      const trail = trailMatch ? trailMatch[0] : '';
      const targetExtra = Math.max(5, Math.ceil(trimmed.length * 0.35));
      const trimmedLower = trimmed.toLowerCase();
      const existingWords = new Set(trimmedLower.match(/[a-z\u00C0-\u024F]+/g) || []);
      const usedWords = new Set();
      const primaryTokens = [
        'overview',
        'preferences',
        'confirmation',
        'schedule',
        'availability',
      ];
      const secondaryTokens = [
        'details',
        'settings',
        'summary',
        'options',
        'workflow',
        'coverage',
        'updates',
        'status',
        'review',
        'guide',
      ];
      const orderedCandidates = [];
      const startIdx = trimmed.length % primaryTokens.length;
      for (let i = 0; i < primaryTokens.length; i += 1) {
        orderedCandidates.push(primaryTokens[(startIdx + i) % primaryTokens.length]);
      }
      for (let i = 0; i < secondaryTokens.length; i += 1) {
        orderedCandidates.push(secondaryTokens[(startIdx + i) % secondaryTokens.length]);
      }

      let extra = '';
      for (let i = 0; i < orderedCandidates.length && extra.length < targetExtra; i += 1) {
        const word = orderedCandidates[i];
        if (usedWords.has(word) || isExpansionWordAlreadyPresent(word, trimmedLower, existingWords)) {
          continue;
        }
        usedWords.add(word);
        extra += (extra ? ' ' : ' · ') + word;
      }
      if (!extra) return str;
      return lead + trimmed + extra + trail;
    }

    function restoreI18nText() {
      for (let i = 0; i < expandedTextNodes.length; i += 1) {
        const tn = expandedTextNodes[i];
        if (originalTextMap.has(tn)) {
          tn.nodeValue = originalTextMap.get(tn);
        }
      }
      expandedTextNodes = [];
    }

    function applyI18nExpansion() {
      restoreI18nText();
      if (!doc.body) return;
      const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
      let node = walker.nextNode();
      while (node) {
        const parent = node.parentElement;
        if (parent && !isOverlayElement(parent)) {
          const tag = parent.tagName.toLowerCase();
          if (
            tag !== 'script' &&
            tag !== 'style' &&
            tag !== 'noscript' &&
            tag !== 'textarea' &&
            tag !== 'code' &&
            tag !== 'pre' &&
            tag !== 'svg' &&
            isElementVisible(parent)
          ) {
            const raw = node.nodeValue || '';
            if (!isNumericOrCounterText(raw.trim())) {
              if (!originalTextMap.has(node)) {
                originalTextMap.set(node, raw);
              }
              node.nodeValue = expandStringBy35Percent(originalTextMap.get(node));
              expandedTextNodes.push(node);
            }
          }
        }
        node = walker.nextNode();
      }
    }

    function applyViewportMode(mode) {
      currentViewportMode = mode || 'desktop';
      const existingStyle = doc.querySelector('style[data-bz-mode-style]');
      if (existingStyle && existingStyle.parentNode) {
        existingStyle.parentNode.removeChild(existingStyle);
      }
      restoreI18nText();

      if (currentViewportMode === 'zoom_200') {
        const st = doc.createElement('style');
        st.setAttribute('data-bz-mode-style', 'true');
        st.textContent =
          'html { font-size: 200% !important; } ' +
          'body { zoom: 1; } ' +
          'button, input, select, textarea { font-size: 1em; }';
        (doc.head || doc.documentElement).appendChild(st);
      } else if (currentViewportMode === 'i18n_expand_35') {
        applyI18nExpansion();
      }
    }

    function collectCandidateElements() {
      if (!doc.body) return [];
      const seen = new Set();
      const out = [];
      const all = doc.body.querySelectorAll('*');
      for (let i = 0; i < all.length; i += 1) {
        const el = all[i];
        if (seen.has(el) || isOverlayElement(el) || !isElementVisible(el)) continue;
        const tag = el.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'path' || tag === 'br') {
          continue;
        }
        const role = computeRole(el);
        const interactive =
          isNativelyFocusable(el) ||
          el.hasAttribute('tabindex') ||
          isClickableNonSemantic(el) ||
          isVisualSwitchMissingAria(el) ||
          [
            'button',
            'link',
            'textbox',
            'checkbox',
            'radio',
            'combobox',
            'switch',
            'tab',
            'menuitem',
            'dialog',
            'alertdialog',
            'slider',
          ].indexOf(role) !== -1;

        const semantic =
          /^h[1-6]$/.test(tag) ||
          tag === 'dialog' ||
          tag === 'nav' ||
          tag === 'main' ||
          role === 'alert' ||
          role === 'status';

        let directText = '';
        for (let c = 0; c < el.childNodes.length; c += 1) {
          if (el.childNodes[c].nodeType === 3) {
            directText += el.childNodes[c].nodeValue || '';
          }
        }
        const hasDirectText = normalizeText(directText).length >= 2;

        if (interactive || semantic || hasDirectText) {
          seen.add(el);
          out.push(el);
        }
        if (out.length >= 120) break;
      }
      return out;
    }

    function collectVisibleCopySample() {
      if (!doc.body) return '';
      const chunks = [];
      const seen = new Set();
      const selectors =
        'h1, h2, h3, p, label, button, a, [role="dialog"], [role="alert"], [role="status"], [aria-live], .badge, .pill';
      const els = doc.body.querySelectorAll(selectors);
      for (let i = 0; i < els.length; i += 1) {
        const el = els[i];
        if (isOverlayElement(el) || !isElementVisible(el)) continue;
        const txt = extractVisibleText(el);
        if (txt && !seen.has(txt)) {
          seen.add(txt);
          chunks.push(txt);
        }
        if (chunks.join(' | ').length >= 650) break;
      }
      return chunks.join(' | ').slice(0, 650);
    }

    function hasDirectVisibleText(el) {
      if (!el || el.nodeType !== 1) return false;
      for (let c = 0; c < el.childNodes.length; c += 1) {
        if (el.childNodes[c].nodeType === 3 && normalizeText(el.childNodes[c].nodeValue).length > 0) {
          return true;
        }
      }
      return false;
    }

    function runProbe() {
      const vp = getViewportDimensions();
      const fixedOccluders = getFixedOrStickyOccluders();
      const activeModal = findActiveModal();
      const trapCheck = evaluateModalTrap(activeModal);
      const candidates = collectCandidateElements();
      const nodes = [];
      const defects = [];

      if (trapCheck.trapped) {
        defects.push({
          kind: 'focus_trap',
          severity: 'critical',
          node_id: trapCheck.modalNodeId,
          detail: trapCheck.reason || 'Keyboard focus is trapped inside an active modal dialog.',
        });
      }

      const activeEl = doc.activeElement;
      let activeNodeId = null;
      if (activeEl && activeEl !== doc.body && activeEl !== doc.documentElement && !isOverlayElement(activeEl)) {
        activeNodeId = ensureBzId(activeEl);
      }

      for (let i = 0; i < candidates.length; i += 1) {
        const el = candidates[i];
        const nodeId = ensureBzId(el);
        const tag = el.tagName.toLowerCase();
        const role = computeRole(el);
        const accessibleName = computeAccessibleName(el);
        const visibleText = extractVisibleText(el).slice(0, 180);
        const tabIndex = getEffectiveTabIndex(el);
        const focusable = isFocusable(el);
        const disabled = isDisabled(el);
        const rect = getElementRect(el);
        const clip = checkClipping(el, rect, vp);
        const interactive =
          focusable ||
          isClickableNonSemantic(el) ||
          isVisualSwitchMissingAria(el) ||
          ['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'switch', 'tab'].indexOf(role) !== -1;

        const isOutsideActiveModal = Boolean(
          activeModal && el !== activeModal && !activeModal.contains(el)
        );
        const occ =
          interactive && !isOutsideActiveModal
            ? checkOcclusion(el, rect, vp, fixedOccluders, activeModal)
            : { occluded: false, by: null };
        const hasOwnText = hasDirectVisibleText(el);
        const contrastInfo = hasOwnText ? computeElementContrast(el) : { ratio: null, threshold: 4.5 };
        const smallTouchTarget =
          interactive &&
          !disabled &&
          rect.width > 0 &&
          rect.height > 0 &&
          (rect.width < 44 || rect.height < 44);

        const nodeRecord = {
          node_id: nodeId,
          tag: tag,
          role: role,
          accessible_name: accessibleName,
          visible_text: visibleText,
          tab_index: tabIndex,
          focusable: focusable,
          disabled: disabled,
          rect: rect,
          clipped_x: clip.clippedX,
          clipped_y: clip.clippedY,
          occluded: occ.occluded,
          contrast_ratio: contrastInfo.ratio,
          small_touch_target: smallTouchTarget,
        };
        nodes.push(nodeRecord);

        // Defect checks
        const isControl =
          ['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'switch', 'tab', 'slider', 'searchbox'].indexOf(
            role
          ) !== -1 || isNativelyFocusable(el);

        if (isControl && !disabled && !accessibleName) {
          defects.push({
            kind: 'unlabeled_control',
            severity: 'high',
            node_id: nodeId,
            detail: '<' + tag + '> control has no accessible name (missing aria-label, label, or visible text).',
          });
        }

        if (isClickableNonSemantic(el) && !focusable && !disabled) {
          defects.push({
            kind: 'keyboard_unreachable',
            severity: 'critical',
            node_id: nodeId,
            detail:
              'Clickable <' +
              tag +
              '> "' +
              (accessibleName || visibleText || nodeId).slice(0, 48) +
              '" is unreachable via Tab keyboard navigation.',
          });
        }

        if (isVisualSwitchMissingAria(el)) {
          defects.push({
            kind: 'missing_aria_state',
            severity: 'high',
            node_id: nodeId,
            detail:
              'Custom toggle/switch "' +
              (accessibleName || visibleText || nodeId).slice(0, 48) +
              '" lacks role="switch" and aria-checked state.',
          });
        }

        if (occ.occluded) {
          const occName = occ.by
            ? '<' + occ.by.tagName.toLowerCase() + (occ.by.id ? '#' + occ.by.id : '') + '>'
            : 'overlay';
          defects.push({
            kind: 'occluded_control',
            severity: 'critical',
            node_id: nodeId,
            detail:
              'Interactive control "' +
              (accessibleName || visibleText || nodeId).slice(0, 48) +
              '" is occluded by ' +
              occName +
              '.',
          });
        }

        if (clip.clippedX || clip.clippedY) {
          const axis = clip.clippedX && clip.clippedY ? 'horizontally & vertically' : clip.clippedX ? 'horizontally' : 'vertically';
          defects.push({
            kind: 'clipped_content',
            severity: interactive ? 'high' : 'medium',
            node_id: nodeId,
            detail:
              'Element "' +
              (accessibleName || visibleText || tag).slice(0, 48) +
              '" is clipped ' +
              axis +
              ' in ' +
              currentViewportMode +
              ' mode.',
          });
        }

        if (contrastInfo.ratio !== null && contrastInfo.ratio < contrastInfo.threshold) {
          defects.push({
            kind: 'low_contrast',
            severity: contrastInfo.ratio < 3.0 ? 'high' : 'medium',
            node_id: nodeId,
            detail:
              'Text "' +
              visibleText.slice(0, 40) +
              '" has contrast ratio ' +
              contrastInfo.ratio.toFixed(2) +
              ':1 (requires >= ' +
              contrastInfo.threshold.toFixed(1) +
              ':1).',
          });
        }

        if (smallTouchTarget) {
          defects.push({
            kind: 'small_touch_target',
            severity: 'medium',
            node_id: nodeId,
            detail:
              'Touch target "' +
              (accessibleName || visibleText || tag).slice(0, 40) +
              '" is ' +
              Math.round(rect.width) +
              'x' +
              Math.round(rect.height) +
              'px (< 44x44px minimum).',
          });
        }
      }

      const snapshot = {
        viewport_mode: currentViewportMode,
        viewport_width: vp.width,
        viewport_height: vp.height,
        active_node_id: activeNodeId,
        modal_trap_detected: trapCheck.trapped,
        nodes: nodes,
        defects: defects,
        visible_copy_sample: collectVisibleCopySample(),
      };

      renderOverlays(snapshot, null);
      return snapshot;
    }

    function ensureOverlayRoot() {
      if (overlayRoot && overlayRoot.isConnected) return overlayRoot;
      const existingStyle = doc.querySelector('style[data-bz-overlay="styles"]');
      if (!existingStyle) {
        const style = doc.createElement('style');
        style.setAttribute('data-bz-overlay', 'styles');
        style.textContent =
          '#bz-overlay-root,[data-bz-overlay="root"]{position:fixed;inset:0;pointer-events:none;z-index:2147483646;overflow:hidden;}' +
          '[data-bz-overlay="focus-ring"]{position:fixed;border:2.5px solid #38bdf8;border-radius:6px;box-shadow:0 0 0 3px rgba(56,189,248,0.28),0 0 18px rgba(56,189,248,0.45);transition:transform 210ms cubic-bezier(.22,1,.36,1),width 210ms cubic-bezier(.22,1,.36,1),height 210ms cubic-bezier(.22,1,.36,1),opacity 160ms ease;pointer-events:none;box-sizing:border-box;z-index:4;}' +
          '[data-bz-overlay="focus-pill"]{position:absolute;top:-22px;left:0;background:#0c192c;color:#7dd3fc;border:1px solid #38bdf8;border-radius:4px;padding:1px 6px;font:600 10px/15px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.45);}' +
          '[data-bz-overlay="defect-box"]{position:fixed;border:1.5px dashed rgba(251,113,133,0.92);background:rgba(251,113,133,0.08);border-radius:4px;box-sizing:border-box;pointer-events:none;z-index:2;}' +
          '[data-bz-overlay="defect-box"][data-severity="medium"]{border-color:rgba(251,191,36,0.9);background:rgba(251,191,36,0.08);}' +
          '[data-bz-overlay="defect-tag"]{position:absolute;bottom:-16px;right:0;background:#4c0519;color:#fecdd3;border:1px solid rgba(251,113,133,0.7);border-radius:3px;padding:0 4px;font:700 9px/13px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;}' +
          '[data-bz-overlay="defect-box"][data-severity="medium"] [data-bz-overlay="defect-tag"]{background:#451a03;color:#fde68a;border-color:rgba(251,191,36,0.7);}' +
          '[data-bz-overlay="defect-overflow-pill"]{position:fixed;bottom:10px;right:10px;padding:4px 9px;border-radius:999px;background:rgba(17,17,20,0.92);border:1px solid rgba(251,113,133,0.55);color:#fecdd3;font:700 10px/14px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:0.02em;box-shadow:0 6px 18px rgba(0,0,0,0.45);pointer-events:none;z-index:6;white-space:nowrap;}' +
          '[data-bz-overlay="highlight-ring"]{position:fixed;border:2.5px solid #f472b6;border-radius:6px;box-shadow:0 0 0 4px rgba(244,114,182,0.3);pointer-events:none;box-sizing:border-box;z-index:5;animation:bzPulse 1.1s ease-in-out infinite;}' +
          '[data-bz-overlay="ripple"]{position:fixed;border-radius:999px;border:2px solid #38bdf8;pointer-events:none;z-index:5;transform:translate(-50%,-50%) scale(0.4);opacity:0.95;animation:bzRipple 520ms ease-out forwards;}' +
          '[data-bz-overlay="blind-backdrop"]{position:fixed;inset:0;background:rgba(6,6,10,0.94);pointer-events:none;z-index:1;}' +
          '[data-bz-overlay="blind-spotlight"]{position:fixed;border-radius:8px;border:2.5px solid #fafafa;background:transparent;box-shadow:0 0 0 9999px rgba(6,6,10,0.92),0 0 0 4px rgba(250,250,250,0.22),0 0 28px rgba(250,250,250,0.42);transition:left 200ms cubic-bezier(.22,1,.36,1),top 200ms cubic-bezier(.22,1,.36,1),width 200ms cubic-bezier(.22,1,.36,1),height 200ms cubic-bezier(.22,1,.36,1);pointer-events:none;box-sizing:border-box;z-index:1;}' +
          '[data-bz-overlay="blind-speech-box"]{position:fixed;top:12px;left:12px;max-width:min(370px,calc(100% - 24px));padding:11px 14px;border-radius:10px;background:#09090b;border:1.5px solid rgba(250,250,250,0.34);color:#fafafa;box-shadow:0 14px 36px rgba(0,0,0,0.78);pointer-events:none;z-index:6;font-family:Inter,system-ui,-apple-system,sans-serif;}' +
          '[data-bz-overlay="blind-speech-box"][data-dock="bottom"]{top:auto;bottom:64px;}' +
          '[data-bz-overlay="blind-speech-box"][data-unlabeled="true"]{border-color:rgba(244,63,94,0.88);box-shadow:0 14px 36px rgba(244,63,94,0.24);}' +
          '[data-bz-overlay="blind-speech-head"]{display:flex;align-items:center;gap:8px;margin-bottom:4px;font:700 10px/14px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:0.06em;text-transform:uppercase;color:#a1a1aa;}' +
          '[data-bz-overlay="blind-speech-alert"]{padding:1px 6px;border-radius:4px;background:rgba(244,63,94,0.22);border:1px solid rgba(244,63,94,0.65);color:#fecdd3;font-size:9px;}' +
          '[data-bz-overlay="blind-speech-text"]{font:700 15px/1.35 Inter,system-ui,-apple-system,sans-serif;color:#fafafa;word-break:break-word;}' +
          '[data-bz-overlay="blind-speech-box"][data-unlabeled="true"] [data-bz-overlay="blind-speech-text"]{color:#fda4af;}' +
          '[data-bz-overlay="cognitive-banner"]{position:fixed;bottom:10px;left:10px;padding:5px 10px;border-radius:999px;background:rgba(17,17,20,0.94);border:1px solid rgba(245,158,11,0.65);color:#fcd34d;font:700 10px/14px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:0.03em;box-shadow:0 6px 18px rgba(0,0,0,0.45);pointer-events:none;z-index:6;}' +
          '[data-bz-overlay="cognitive-box"]{position:fixed;border:2px solid rgba(245,158,11,0.94);background:rgba(245,158,11,0.14);border-radius:6px;box-sizing:border-box;box-shadow:0 0 0 2px rgba(245,158,11,0.16);pointer-events:none;z-index:3;}' +
          '[data-bz-overlay="cognitive-tag"]{position:absolute;top:-17px;left:0;background:#451a03;color:#fde68a;border:1px solid rgba(245,158,11,0.82);border-radius:4px;padding:1px 6px;font:700 9px/13px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.38);}' +
          '[data-bz-overlay="cognitive-box"][data-friction-kind="jargon"] [data-bz-overlay="cognitive-tag"]{bottom:-15px;right:6px;top:auto;left:auto;}' +
          '[data-bz-overlay="focus-pill"][data-edge-flip="below"],[data-bz-overlay="cognitive-tag"][data-edge-flip="below"]{top:calc(100% + 4px);}' +
          '@keyframes bzPulse{0%,100%{opacity:1;}50%{opacity:0.45;}}' +
          '@keyframes bzRipple{0%{transform:translate(-50%,-50%) scale(0.4);opacity:0.95;}100%{transform:translate(-50%,-50%) scale(2.6);opacity:0;}}';
        (doc.head || doc.documentElement).appendChild(style);
      }

      const root = doc.createElement('div');
      root.id = 'bz-overlay-root';
      root.setAttribute('data-bz-overlay', 'root');
      root.setAttribute('aria-hidden', 'true');
      root.style.pointerEvents = 'none';
      (doc.documentElement || doc.body).appendChild(root);
      overlayRoot = root;
      return root;
    }

    function isBureaucraticJargonNode(node) {
      if (!node || !node.visible_text) return false;
      const tag = String(node.tag || '').toLowerCase();
      if (
        tag === 'main' ||
        tag === 'section' ||
        tag === 'article' ||
        tag === 'form' ||
        tag === 'header' ||
        tag === 'footer' ||
        tag === 'nav' ||
        tag === 'body'
      ) {
        return false;
      }
      const txt = node.visible_text;
      const matches = txt.match(JARGON_TERM_RE);
      if (!matches) return false;
      const distinct = new Set();
      for (let i = 0; i < matches.length; i += 1) {
        const canonical = matches[i].toLowerCase().replace(/s$/, '');
        distinct.add(canonical);
        if (distinct.size >= 2) return true;
      }
      return false;
    }

    function formatScreenReaderAnnouncement(activeNode) {
      if (!activeNode) {
        return {
          text: 'Screen Reader Curtain active — navigating strictly via keyboard focus and spoken ARIA labels',
          unlabeled: false,
        };
      }
      const roleLabel =
        activeNode.role && activeNode.role !== 'generic' ? activeNode.role : activeNode.tag;
      const name = normalizeText(activeNode.accessible_name);
      if (!name) {
        return {
          text: roleLabel + ' — unlabeled',
          unlabeled: true,
        };
      }
      let suffix = '';
      const liveEl = doc.querySelector(
        '[data-bz-id="' + String(activeNode.node_id).replace(/"/g, '\\"') + '"]'
      );
      if (liveEl && liveEl.hasAttribute('aria-checked')) {
        suffix = liveEl.getAttribute('aria-checked') === 'true' ? ', checked' : ', not checked';
      }
      return {
        text: roleLabel + ' — "' + name + '"' + suffix,
        unlabeled: false,
      };
    }

    function severityRank(severity) {
      switch (severity) {
        case 'critical':
          return 4;
        case 'high':
          return 3;
        case 'medium':
          return 2;
        case 'low':
          return 1;
        default:
          return 0;
      }
    }

    function tagRectsCollide(a, b, pad) {
      return (
        a.left < b.right + pad &&
        a.right + pad > b.left &&
        a.top < b.bottom + pad &&
        a.bottom + pad > b.top
      );
    }

    function shortDefectLabel(kind) {
      switch (kind) {
        case 'focus_trap':
          return 'TRAP';
        case 'occluded_control':
          return 'OCCLUDED';
        case 'clipped_content':
          return 'CLIPPED';
        case 'keyboard_unreachable':
          return 'NO TAB';
        case 'unlabeled_control':
          return 'NO LABEL';
        case 'low_contrast':
          return 'CONTRAST';
        case 'small_touch_target':
          return '<44px';
        case 'missing_aria_state':
          return 'ARIA';
        default:
          return 'DEFECT';
      }
    }

    function renderOverlays(snapshot, ripplePoint) {
      const root = ensureOverlayRoot();
      const hasIframeLens =
        empathyLensMode === 'blind_curtain' || empathyLensMode === 'cognitive_friction';
      if (!overlaysEnabled && !hasIframeLens) {
        root.innerHTML = '';
        return;
      }

      // Preserve existing focus ring and blind spotlight elements so CSS transitions animate smoothly
      let focusRing = overlaysEnabled
        ? root.querySelector('[data-bz-overlay="focus-ring"]')
        : null;
      let blindSpotlight =
        empathyLensMode === 'blind_curtain'
          ? root.querySelector('[data-bz-overlay="blind-spotlight"]')
          : null;
      const children = Array.from(root.children);
      for (let i = 0; i < children.length; i += 1) {
        if (children[i] !== focusRing && children[i] !== blindSpotlight) {
          root.removeChild(children[i]);
        }
      }

      const nodeMap = new Map();
      for (let i = 0; i < snapshot.nodes.length; i += 1) {
        nodeMap.set(snapshot.nodes[i].node_id, snapshot.nodes[i]);
      }

      const activeModal = findActiveModal();
      const isNodeInActiveModalScope = function (nodeId) {
        if (!activeModal) return true;
        if (!nodeId) return false;
        const liveEl = doc.querySelector(
          '[data-bz-id="' + String(nodeId).replace(/"/g, '\\"') + '"]'
        );
        if (!liveEl) return false;
        return liveEl === activeModal || activeModal.contains(liveEl);
      };

      const activeNode = snapshot.active_node_id ? nodeMap.get(snapshot.active_node_id) : null;

      // Empathy Lens: Maya (blind_curtain) — single crisp HUD box (no duplicate callout card)
      if (empathyLensMode === 'blind_curtain') {
        if (activeNode && activeNode.rect.width > 0 && activeNode.rect.height > 0) {
          if (!blindSpotlight) {
            blindSpotlight = doc.createElement('div');
            blindSpotlight.setAttribute('data-bz-overlay', 'blind-spotlight');
            root.appendChild(blindSpotlight);
          }
          blindSpotlight.style.left = Math.max(0, activeNode.rect.x - 5) + 'px';
          blindSpotlight.style.top = Math.max(0, activeNode.rect.y - 5) + 'px';
          blindSpotlight.style.width = activeNode.rect.width + 10 + 'px';
          blindSpotlight.style.height = activeNode.rect.height + 10 + 'px';
        } else {
          if (blindSpotlight && blindSpotlight.parentNode === root) {
            root.removeChild(blindSpotlight);
            blindSpotlight = null;
          }
          const backdrop = doc.createElement('div');
          backdrop.setAttribute('data-bz-overlay', 'blind-backdrop');
          root.appendChild(backdrop);
        }

        const speech = formatScreenReaderAnnouncement(activeNode);
        const dockBottom = Boolean(
          activeNode &&
            activeNode.rect.width > 0 &&
            activeNode.rect.height > 0 &&
            activeNode.rect.y < 145
        );
        const speechBox = doc.createElement('div');
        speechBox.setAttribute('data-bz-overlay', 'blind-speech-box');
        speechBox.setAttribute('data-state', activeNode ? 'focused' : 'idle');
        speechBox.setAttribute('data-dock', dockBottom ? 'bottom' : 'top');
        if (dockBottom) {
          speechBox.style.top = 'auto';
          speechBox.style.bottom = '64px';
        } else {
          speechBox.style.top = '12px';
          speechBox.style.bottom = 'auto';
        }
        if (speech.unlabeled) {
          speechBox.setAttribute('data-unlabeled', 'true');
        }
        const speechHead = doc.createElement('div');
        speechHead.setAttribute('data-bz-overlay', 'blind-speech-head');
        const headLabel = doc.createElement('span');
        headLabel.textContent = 'Live Screen Reader · Maya';
        speechHead.appendChild(headLabel);
        if (speech.unlabeled) {
          const alertBadge = doc.createElement('span');
          alertBadge.setAttribute('data-bz-overlay', 'blind-speech-alert');
          alertBadge.textContent = 'MISSING LABEL';
          speechHead.appendChild(alertBadge);
        }
        const speechText = doc.createElement('div');
        speechText.setAttribute('data-bz-overlay', 'blind-speech-text');
        speechText.textContent = speech.text;
        speechBox.appendChild(speechHead);
        speechBox.appendChild(speechText);
        root.appendChild(speechBox);
      }

      // Empathy Lens: Amina (cognitive_friction)
      if (empathyLensMode === 'cognitive_friction') {
        const banner = doc.createElement('div');
        banner.setAttribute('data-bz-overlay', 'cognitive-banner');
        banner.textContent = 'Cognitive Friction · Jargon & Clipped Text';
        root.appendChild(banner);

        for (let i = 0; i < snapshot.nodes.length; i += 1) {
          const node = snapshot.nodes[i];
          if (!isNodeInActiveModalScope(node.node_id)) continue;
          const isClipped = Boolean(node.clipped_x || node.clipped_y);
          const isJargon = isBureaucraticJargonNode(node);
          if (!isClipped && !isJargon) continue;
          if (node.rect.width <= 0 || node.rect.height <= 0) continue;

          const frictionKind = isClipped && isJargon ? 'both' : isClipped ? 'clipped' : 'jargon';
          const box = doc.createElement('div');
          box.setAttribute('data-bz-overlay', 'cognitive-box');
          box.setAttribute('data-friction-kind', frictionKind);
          box.style.left = node.rect.x - 3 + 'px';
          box.style.top = node.rect.y - 3 + 'px';
          box.style.width = node.rect.width + 6 + 'px';
          box.style.height = node.rect.height + 6 + 'px';

          const tag = doc.createElement('span');
          tag.setAttribute('data-bz-overlay', 'cognitive-tag');
          if (frictionKind !== 'jargon' && node.rect.y < 28) {
            tag.setAttribute('data-edge-flip', 'below');
            tag.style.top = 'calc(100% + 4px)';
          }
          tag.textContent =
            isClipped && isJargon
              ? 'JARGON · CLIPPED'
              : isClipped
                ? 'CLIPPED OVERFLOW'
                : 'BUREAUCRATIC JARGON';
          box.appendChild(tag);
          root.appendChild(box);
        }
      }

      if (!overlaysEnabled) {
        return;
      }

      // Defect outlines (group by node_id so badges don't stack messily; scoped to active modal when open)
      const vp = {
        width: snapshot.viewport_width || getViewportDimensions().width,
        height: snapshot.viewport_height || getViewportDimensions().height,
      };
      const defectsByNode = new Map();
      for (let i = 0; i < snapshot.defects.length; i += 1) {
        const d = snapshot.defects[i];
        if (!d.node_id) continue;
        if (!isNodeInActiveModalScope(d.node_id)) continue;
        if (!defectsByNode.has(d.node_id)) {
          defectsByNode.set(d.node_id, []);
        }
        defectsByNode.get(d.node_id).push(d);
      }

      const sortedDefectEntries = [];
      defectsByNode.forEach(function (list, nodeId) {
        const node = nodeMap.get(nodeId);
        if (!node || node.rect.width <= 0 || node.rect.height <= 0) return;
        const prioritizedList = list.slice().sort(function (a, b) {
          return severityRank(b.severity) - severityRank(a.severity);
        });
        const maxRank = prioritizedList.length > 0 ? severityRank(prioritizedList[0].severity) : 0;
        sortedDefectEntries.push({
          nodeId: nodeId,
          node: node,
          list: prioritizedList,
          maxRank: maxRank,
        });
      });

      sortedDefectEntries.sort(function (a, b) {
        if (b.maxRank !== a.maxRank) return b.maxRank - a.maxRank;
        if (a.node.rect.y !== b.node.rect.y) return a.node.rect.y - b.node.rect.y;
        return a.node.rect.x - b.node.rect.x;
      });

      const isDensePage = defectsByNode.size > 24;
      const maxDefectTags = isDensePage ? 18 : Infinity;
      const placedTagRects = [];
      let renderedTagCount = 0;

      for (let i = 0; i < sortedDefectEntries.length; i += 1) {
        const entry = sortedDefectEntries[i];
        const nodeId = entry.nodeId;
        const node = entry.node;
        const list = entry.list;

        const boxLeft = node.rect.x - 2;
        const boxTop = node.rect.y - 2;
        const boxWidth = node.rect.width + 4;
        const boxHeight = node.rect.height + 4;

        const box = doc.createElement('div');
        box.setAttribute('data-bz-overlay', 'defect-box');
        box.setAttribute('data-target-node-id', nodeId);
        const hasSevere = list.some(function (d) {
          return d.severity === 'critical' || d.severity === 'high';
        });
        box.setAttribute('data-severity', hasSevere ? 'high' : 'medium');
        box.style.left = boxLeft + 'px';
        box.style.top = boxTop + 'px';
        box.style.width = boxWidth + 'px';
        box.style.height = boxHeight + 'px';

        const label = list
          .slice(0, 2)
          .map(function (d) {
            return shortDefectLabel(d.kind);
          })
          .join(' · ');

        const anchorLeft = node.rect.x + node.rect.width < 76;
        const flipAbove = node.rect.y + node.rect.height + 18 > vp.height;

        const estWidth = label.length * 6 + 10;
        const estHeight = 15;
        const estLeft = anchorLeft ? boxLeft : boxLeft + boxWidth - estWidth;
        const estTop = flipAbove ? boxTop - 16 : boxTop + boxHeight + 16 - estHeight;
        const candidateTagRect = {
          left: estLeft,
          top: estTop,
          right: estLeft + estWidth,
          bottom: estTop + estHeight,
        };

        const hasRealRect = node.rect.width > 0 && node.rect.height > 0;
        let collides = false;
        if (hasRealRect) {
          for (let j = 0; j < placedTagRects.length; j += 1) {
            if (tagRectsCollide(candidateTagRect, placedTagRects[j], 2)) {
              collides = true;
              break;
            }
          }
        }

        if (renderedTagCount < maxDefectTags && !collides) {
          const tag = doc.createElement('span');
          tag.setAttribute('data-bz-overlay', 'defect-tag');
          if (anchorLeft) {
            tag.style.left = '0';
            tag.style.right = 'auto';
          }
          if (flipAbove) {
            tag.style.top = '-16px';
            tag.style.bottom = 'auto';
          }
          tag.textContent = label;
          box.appendChild(tag);
          if (hasRealRect) {
            placedTagRects.push(candidateTagRect);
          }
          renderedTagCount += 1;
        }

        root.appendChild(box);
      }

      if (isDensePage) {
        const omittedCount = Math.max(0, defectsByNode.size - renderedTagCount);
        if (omittedCount > 0) {
          const overflowPill = doc.createElement('div');
          overflowPill.setAttribute('data-bz-overlay', 'defect-overflow-pill');
          overflowPill.textContent = '+' + omittedCount + ' more barriers in inspector';
          root.appendChild(overflowPill);
        }
      }

      // Highlighted inspector target
      if (highlightedNodeId) {
        const target = nodeMap.get(highlightedNodeId);
        if (target && target.rect.width > 0 && target.rect.height > 0) {
          const hl = doc.createElement('div');
          hl.setAttribute('data-bz-overlay', 'highlight-ring');
          hl.style.left = target.rect.x - 4 + 'px';
          hl.style.top = target.rect.y - 4 + 'px';
          hl.style.width = target.rect.width + 8 + 'px';
          hl.style.height = target.rect.height + 8 + 'px';
          root.appendChild(hl);
        }
      }

      // Animated focus ring
      if (activeNode && activeNode.rect.width > 0 && activeNode.rect.height > 0) {
        if (!focusRing) {
          focusRing = doc.createElement('div');
          focusRing.setAttribute('data-bz-overlay', 'focus-ring');
          const pill = doc.createElement('span');
          pill.setAttribute('data-bz-overlay', 'focus-pill');
          focusRing.appendChild(pill);
          root.appendChild(focusRing);
        }
        focusRing.style.opacity = '1';
        focusRing.style.left = '0px';
        focusRing.style.top = '0px';
        focusRing.style.transform =
          'translate(' + (activeNode.rect.x - 3) + 'px, ' + (activeNode.rect.y - 3) + 'px)';
        focusRing.style.width = activeNode.rect.width + 6 + 'px';
        focusRing.style.height = activeNode.rect.height + 6 + 'px';
        const pillEl = focusRing.querySelector('[data-bz-overlay="focus-pill"]');
        if (pillEl) {
          if (activeNode.rect.y < 28) {
            pillEl.setAttribute('data-edge-flip', 'below');
            pillEl.style.top = 'calc(100% + 4px)';
          } else {
            pillEl.removeAttribute('data-edge-flip');
            pillEl.style.top = '';
          }
          const labelName = activeNode.accessible_name || activeNode.visible_text || '(unlabeled)';
          pillEl.textContent =
            'FOCUS ' +
            activeNode.node_id +
            ' · ' +
            activeNode.role +
            ' "' +
            labelName.slice(0, 24) +
            '"';
        }
      } else if (focusRing) {
        focusRing.style.opacity = '0';
      }

      if (ripplePoint) {
        const rip = doc.createElement('div');
        rip.setAttribute('data-bz-overlay', 'ripple');
        rip.style.left = ripplePoint.x + 'px';
        rip.style.top = ripplePoint.y + 'px';
        rip.style.width = '24px';
        rip.style.height = '24px';
        root.appendChild(rip);
      }
    }

    function dispatchKey(target, key, code, shiftKey) {
      const KeyEvt = win.KeyboardEvent || globalScope.KeyboardEvent;
      const down = new KeyEvt('keydown', {
        key: key,
        code: code,
        shiftKey: Boolean(shiftKey),
        bubbles: true,
        cancelable: true,
      });
      const notPrevented = target.dispatchEvent(down);
      const up = new KeyEvt('keyup', {
        key: key,
        code: code,
        shiftKey: Boolean(shiftKey),
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(up);
      return notPrevented;
    }

    function executeAction(action, targetNodeId) {
      const prevEl = doc.activeElement;
      const prevNodeId =
        prevEl && prevEl !== doc.body && prevEl !== doc.documentElement && !isOverlayElement(prevEl)
          ? ensureBzId(prevEl)
          : null;

      let ok = true;
      let effect = '';
      let ripplePoint = null;

      if (action === 'TAB' || action === 'SHIFT_TAB') {
        const reverse = action === 'SHIFT_TAB';
        const dispatchTarget = prevEl && prevEl !== doc.documentElement ? prevEl : doc.body;
        const activeModalBefore = findActiveModal();
        const notPrevented = dispatchTarget
          ? dispatchKey(dispatchTarget, 'Tab', 'Tab', reverse)
          : true;

        if (!notPrevented) {
          // Page JS handled Tab itself (e.g. custom modal focus trap)
          const nowEl = doc.activeElement;
          const nowId = nowEl && nowEl !== doc.body ? ensureBzId(nowEl) : null;
          if (activeModalBefore && nowEl && activeModalBefore.contains(nowEl)) {
            effect =
              action +
              ' intercepted by page script; focus wrapped inside modal at ' +
              (nowId || 'modal') +
              '.';
          } else {
            effect = action + ' handled by page script; focus now at ' + (nowId || 'none') + '.';
          }
        } else {
          const order = getTabOrder();
          if (order.length === 0) {
            ok = false;
            effect = action + ' found no focusable elements in the document.';
          } else {
            const currentIdx = order.indexOf(prevEl);
            let nextIdx;
            if (currentIdx === -1) {
              nextIdx = reverse ? order.length - 1 : 0;
            } else {
              nextIdx = reverse
                ? (currentIdx - 1 + order.length) % order.length
                : (currentIdx + 1) % order.length;
            }
            const nextEl = order[nextIdx];
            if (typeof nextEl.focus === 'function') {
              nextEl.focus({ preventScroll: false });
            }
            if (typeof nextEl.scrollIntoView === 'function') {
              try {
                nextEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              } catch (_e) {
                // jsdom safe
              }
            }
            const nextId = ensureBzId(nextEl);
            const nextName = computeAccessibleName(nextEl) || '(unlabeled)';
            effect =
              'Moved focus via ' +
              action +
              ' to ' +
              nextId +
              ' (' +
              computeRole(nextEl) +
              ' "' +
              nextName.slice(0, 42) +
              '").';
            const nr = getElementRect(nextEl);
            if (nr.width > 0 && nr.height > 0) {
              ripplePoint = { x: nr.x + nr.width / 2, y: nr.y + nr.height / 2 };
            }
          }
        }
      } else if (action === 'ENTER' || action === 'SPACE') {
        const key = action === 'ENTER' ? 'Enter' : ' ';
        const code = action === 'ENTER' ? 'Enter' : 'Space';
        const target =
          prevEl && prevEl !== doc.body && prevEl !== doc.documentElement ? prevEl : null;
        if (!target) {
          ok = false;
          effect = action + ' ignored because no element currently has keyboard focus.';
        } else {
          interceptedNavigation = null;
          const notPrevented = dispatchKey(target, key, code, false);
          const tag = target.tagName.toLowerCase();
          const role = computeRole(target);
          if (notPrevented) {
            const shouldActivate =
              tag === 'button' ||
              tag === 'summary' ||
              role === 'button' ||
              role === 'switch' ||
              (action === 'ENTER' && (tag === 'a' || role === 'link')) ||
              (action === 'SPACE' && (role === 'checkbox' || role === 'radio'));
            if (shouldActivate && typeof target.click === 'function') {
              target.click();
            } else if (action === 'ENTER' && tag === 'input' && target.form) {
              const EvtCtor = win.Event || globalScope.Event;
              if (typeof EvtCtor === 'function') {
                target.form.dispatchEvent(
                  new EvtCtor('submit', { bubbles: true, cancelable: true })
                );
              }
            }
          }
          const tId = ensureBzId(target);
          const tName = computeAccessibleName(target) || '(unlabeled)';
          if (interceptedNavigation && interceptedNavigation.kind === 'link') {
            effect =
              'Activated ' +
              tId +
              ' (link) — external navigation intercepted to keep sandbox stage intact.';
          } else if (interceptedNavigation && interceptedNavigation.kind === 'form') {
            effect =
              'Activated ' +
              tId +
              ' (form) — external navigation intercepted to keep sandbox stage intact.';
          } else if (interceptedNavigation && interceptedNavigation.kind === 'fragment') {
            effect =
              'Activated ' +
              tId +
              ' (link "' +
              tName.slice(0, 42) +
              '") — scrolled to in-page #' +
              (interceptedNavigation.targetId || '') +
              ' without navigating away.';
          } else {
            effect =
              'Dispatched ' +
              action +
              ' on ' +
              tId +
              ' (' +
              role +
              ' "' +
              tName.slice(0, 42) +
              '").';
          }
          interceptedNavigation = null;
          const tr = getElementRect(target);
          if (tr.width > 0 && tr.height > 0) {
            ripplePoint = { x: tr.x + tr.width / 2, y: tr.y + tr.height / 2 };
          }
        }
      } else if (action === 'ESCAPE') {
        const modalBefore = findActiveModal();
        const prevInsideModal = Boolean(
          modalBefore && prevEl && (prevEl === modalBefore || modalBefore.contains(prevEl))
        );
        const target = modalBefore
          ? prevInsideModal
            ? prevEl
            : modalBefore
          : prevEl && prevEl !== doc.documentElement
            ? prevEl
            : doc.body;
        const notPrevented = target ? dispatchKey(target, 'Escape', 'Escape', false) : true;
        if (notPrevented && modalBefore && modalBefore.tagName === 'DIALOG' && typeof modalBefore.close === 'function') {
          modalBefore.close();
        }
        const modalAfter = findActiveModal();
        if (modalBefore && modalAfter === modalBefore) {
          lastEscapeFailedModal = modalAfter;
          effect = 'Pressed Escape, but active modal remained open (focus trap confirmed).';
        } else if (modalBefore && !modalAfter) {
          lastEscapeFailedModal = null;
          effect = 'Pressed Escape and successfully dismissed the active modal.';
        } else {
          effect = 'Dispatched Escape key event (no active modal open).';
        }
      } else if (action === 'CLICK_ID') {
        const target = targetNodeId
          ? doc.querySelector('[data-bz-id="' + String(targetNodeId).replace(/"/g, '\\"') + '"]')
          : null;
        if (!target) {
          ok = false;
          effect = 'CLICK_ID target "' + String(targetNodeId || '') + '" was not found in DOM.';
        } else {
          const vp = getViewportDimensions();
          const fixedOccluders = getFixedOrStickyOccluders();
          const activeModal = findActiveModal();
          const rect = getElementRect(target);
          const occ = checkOcclusion(target, rect, vp, fixedOccluders, activeModal);
          const tName = computeAccessibleName(target) || extractVisibleText(target) || targetNodeId;
          if (occ.occluded) {
            ok = false;
            const occTag = occ.by ? '<' + occ.by.tagName.toLowerCase() + '>' : 'another element';
            effect =
              'CLICK_ID on ' +
              targetNodeId +
              ' ("' +
              tName.slice(0, 40) +
              '") was blocked because ' +
              occTag +
              ' occludes it.';
          } else {
            interceptedNavigation = null;
            if (isFocusable(target) && typeof target.focus === 'function') {
              target.focus({ preventScroll: false });
            }
            if (typeof target.click === 'function') {
              target.click();
            }
            if (interceptedNavigation && interceptedNavigation.kind === 'link') {
              effect =
                'Activated ' +
                targetNodeId +
                ' (link) — external navigation intercepted to keep sandbox stage intact.';
            } else if (interceptedNavigation && interceptedNavigation.kind === 'form') {
              effect =
                'Activated ' +
                targetNodeId +
                ' (form) — external navigation intercepted to keep sandbox stage intact.';
            } else if (interceptedNavigation && interceptedNavigation.kind === 'fragment') {
              effect =
                'Activated ' +
                targetNodeId +
                ' (link "' +
                tName.slice(0, 42) +
                '") — scrolled to in-page #' +
                (interceptedNavigation.targetId || '') +
                ' without navigating away.';
            } else {
              effect =
                'Clicked ' +
                targetNodeId +
                ' (' +
                computeRole(target) +
                ' "' +
                tName.slice(0, 42) +
                '").';
            }
            interceptedNavigation = null;
            if (rect.width > 0 && rect.height > 0) {
              ripplePoint = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
            }
          }
        }
      } else {
        ok = false;
        effect = 'Unknown action: ' + String(action);
      }

      const snapshot = runProbe();
      renderOverlays(snapshot, ripplePoint);

      return {
        ok: ok,
        action: action,
        effect: effect,
        previous_node_id: prevNodeId,
        active_node_id: snapshot.active_node_id,
        modal_trap_detected: snapshot.modal_trap_detected,
        snapshot: snapshot,
      };
    }

    function handleMessage(event) {
      const msg = event && event.data;
      if (!msg || typeof msg !== 'object' || msg.channel_id !== channelId) return;
      try {
        if (msg.type === 'BZ_RUN_PROBE') {
          if (typeof msg.show_overlays === 'boolean') {
            overlaysEnabled = msg.show_overlays;
          }
          const snapshot = runProbe();
          win.parent.postMessage(
            {
              type: 'BZ_PROBE_RESULT',
              channel_id: channelId,
              request_id: msg.request_id,
              snapshot: snapshot,
            },
            '*'
          );
        } else if (msg.type === 'BZ_EXEC_ACTION') {
          if (typeof msg.show_overlays === 'boolean') {
            overlaysEnabled = msg.show_overlays;
          }
          const result = executeAction(msg.action, msg.target_node_id || null);
          win.parent.postMessage(
            {
              type: 'BZ_ACTION_RESULT',
              channel_id: channelId,
              request_id: msg.request_id,
              result: result,
            },
            '*'
          );
        } else if (msg.type === 'BZ_SET_VIEWPORT_MODE') {
          if (typeof msg.show_overlays === 'boolean') {
            overlaysEnabled = msg.show_overlays;
          }
          applyViewportMode(msg.viewport_mode);
          const snapshot = runProbe();
          win.parent.postMessage(
            {
              type: 'BZ_PROBE_RESULT',
              channel_id: channelId,
              request_id: msg.request_id,
              snapshot: snapshot,
            },
            '*'
          );
        } else if (msg.type === 'BZ_SET_OVERLAYS') {
          overlaysEnabled = Boolean(msg.show_overlays);
          runProbe();
        } else if (msg.type === 'BZ_SET_EMPATHY_LENS') {
          empathyLensMode = normalizeEmpathyLens(msg.lens_mode);
          const snapshot = runProbe();
          if (msg.request_id && win.parent && win.parent !== win) {
            win.parent.postMessage(
              {
                type: 'BZ_PROBE_RESULT',
                channel_id: channelId,
                request_id: msg.request_id,
                snapshot: snapshot,
              },
              '*'
            );
          }
        } else if (msg.type === 'BZ_HIGHLIGHT_NODE') {
          highlightedNodeId = msg.node_id || null;
          runProbe();
        }
      } catch (err) {
        if (win.parent && win.parent !== win) {
          win.parent.postMessage(
            {
              type: 'BZ_PROBE_ERROR',
              channel_id: channelId,
              request_id: msg.request_id,
              error: err && err.message ? err.message : String(err),
            },
            '*'
          );
        }
      }
    }

    function handleResize() {
      if (
        overlaysEnabled ||
        empathyLensMode === 'blind_curtain' ||
        empathyLensMode === 'cognitive_friction'
      ) {
        runProbe();
      }
    }

    function handleFocusChange() {
      if (empathyLensMode === 'blind_curtain') {
        runProbe();
      }
    }

    function handleDocumentClick(event) {
      if (!event || event.defaultPrevented) return;
      const rawTarget = event.target;
      const el =
        rawTarget && rawTarget.nodeType === 1
          ? rawTarget
          : rawTarget && rawTarget.parentElement;
      if (!el || isOverlayElement(el)) return;
      const anchor = el.closest ? el.closest('a[href], area[href]') : null;
      if (!anchor) return;

      event.preventDefault();

      const rawHref = (anchor.getAttribute('href') || '').trim();
      if (rawHref.charAt(0) === '#') {
        const frag = rawHref.slice(1);
        let fragmentTarget = null;
        if (frag) {
          let decoded = frag;
          try {
            decoded = decodeURIComponent(frag);
          } catch (_e) {
            decoded = frag;
          }
          fragmentTarget = doc.getElementById(decoded);
          if (!fragmentTarget) {
            try {
              fragmentTarget = doc.querySelector(
                'a[name="' + decoded.replace(/"/g, '\\"') + '"]'
              );
            } catch (_e) {
              fragmentTarget = null;
            }
          }
        }
        if (fragmentTarget) {
          if (typeof fragmentTarget.scrollIntoView === 'function') {
            try {
              fragmentTarget.scrollIntoView({
                behavior: 'smooth',
                block: 'start',
                inline: 'nearest',
              });
            } catch (_e) {
              try {
                fragmentTarget.scrollIntoView();
              } catch (_e2) {
                // jsdom safe
              }
            }
          }
          if (typeof fragmentTarget.focus === 'function') {
            if (!isNativelyFocusable(fragmentTarget) && !fragmentTarget.hasAttribute('tabindex')) {
              fragmentTarget.setAttribute('tabindex', '-1');
            }
            try {
              fragmentTarget.focus({ preventScroll: true });
            } catch (_e) {
              try {
                fragmentTarget.focus();
              } catch (_e2) {
                // jsdom safe
              }
            }
          }
          interceptedNavigation = {
            kind: 'fragment',
            href: rawHref,
            targetId: fragmentTarget.id || null,
          };
          return;
        }
      }

      interceptedNavigation = {
        kind: 'link',
        href: rawHref,
        targetId: null,
      };
    }

    function handleDocumentSubmit(event) {
      if (!event || event.defaultPrevented) return;
      event.preventDefault();
      const formEl = event.target;
      const actionAttr =
        formEl && typeof formEl.getAttribute === 'function'
          ? (formEl.getAttribute('action') || '').trim()
          : '';
      interceptedNavigation = {
        kind: 'form',
        href: actionAttr,
        targetId: null,
      };
    }

    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('click', handleDocumentClick, false);
      doc.addEventListener('submit', handleDocumentSubmit, false);
    }

    if (opts.listenMessages !== false && typeof win.addEventListener === 'function') {
      win.addEventListener('message', handleMessage);
      win.addEventListener('resize', handleResize);
      if (typeof doc.addEventListener === 'function') {
        doc.addEventListener('focusin', handleFocusChange);
        doc.addEventListener('focusout', handleFocusChange);
      }
    }

    applyViewportMode(currentViewportMode);

    function announceReady() {
      const snapshot = runProbe();
      if (opts.listenMessages !== false && win.parent && win.parent !== win) {
        win.parent.postMessage(
          {
            type: 'BZ_PROBE_READY',
            channel_id: channelId,
            snapshot: snapshot,
          },
          '*'
        );
      }
      return snapshot;
    }

    return {
      runProbe: runProbe,
      executeAction: executeAction,
      applyViewportMode: applyViewportMode,
      setOverlays: function (enabled) {
        overlaysEnabled = Boolean(enabled);
        return runProbe();
      },
      setEmpathyLens: function (mode) {
        empathyLensMode = normalizeEmpathyLens(mode);
        return runProbe();
      },
      highlightNode: function (nodeId) {
        highlightedNodeId = nodeId || null;
        return runProbe();
      },
      announceReady: announceReady,
      destroy: function () {
        if (typeof win.removeEventListener === 'function') {
          win.removeEventListener('message', handleMessage);
          win.removeEventListener('resize', handleResize);
        }
        if (typeof doc.removeEventListener === 'function') {
          doc.removeEventListener('focusin', handleFocusChange);
          doc.removeEventListener('focusout', handleFocusChange);
          doc.removeEventListener('click', handleDocumentClick, false);
          doc.removeEventListener('submit', handleDocumentSubmit, false);
        }
      },
    };
  }

  globalScope.__BZ_INSTALL_PROBE__ = installBarrierZeroProbe;
})(typeof window !== 'undefined' ? window : globalThis);
