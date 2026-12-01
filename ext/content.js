const IGNORED_INPUT_TYPES = new Set(['password', 'email', 'url', 'number', 'hidden', 'date']);
const WORD_DELIMITERS = /[\s\u00A0.,!?;:]/;
const DEBOUNCE_MS = 220;

const SLANG_MAP = {
  vc: 'você',
  vcs: 'vocês',
  tb: 'também',
  tbm: 'também',
  fds: 'fim de semana',
  qnd: 'quando',
  pq: 'porque',
  blz: 'beleza',
  msg: 'mensagem',
  flw: 'falou',
  vlw: 'valeu',
  pfv: 'por favor',
  cmg: 'comigo',
  ctg: 'contigo',
  obg: 'obrigado',
  hj: 'hoje',
  td: 'tudo',
  mto: 'muito',
  mts: 'muitos',
  mtas: 'muitas',
};

const EN_COMMON_WORDS = new Set([
  'the', 'and', 'you', 'your', 'for', 'with', 'this', 'that', 'have', 'from',
  'what', 'when', 'where', 'why', 'how', 'can', 'could', 'would', 'should',
  'just', 'like', 'know', 'think', 'want', 'need', 'please', 'thanks', 'thank',
  'hello', 'here', 'there', 'they', 'them', 'their', 'some', 'about', 'into',
]);

const DEFAULT_SETTINGS = {
  mode: 'all',
  autoCorrect: true,
  expandSlang: true,
  skipEnglish: true,
  disabledSites: [],
  enabledSites: [],
  shortcuts: {},
};

let settings = { ...DEFAULT_SETTINGS };
let activeEl = null;
let debounceTimer = null;
let uiHost = null;
let uiPanel = null;
let uiPill = null;
let underlineLayer = null;
let currentLints = [];
let lastMs = '0.0';
let isMinimized = false;
let ignoredWords = new Set();
let sessionIgnored = new Set();
let isComposing = false;
let isAutoApplying = false;
let lastAutoFix = null;

function getEffectiveHostname() {
  try {
    if (window.location.ancestorOrigins && window.location.ancestorOrigins.length > 0) {
      const topOrigin = window.location.ancestorOrigins[window.location.ancestorOrigins.length - 1];
      const topHost = new URL(topOrigin).hostname.toLowerCase();
      if (topHost) return topHost;
    }
  } catch (_) {}
  if (window.location.hostname) {
    return window.location.hostname.toLowerCase();
  }
  try {
    if (document.referrer) {
      return new URL(document.referrer).hostname.toLowerCase();
    }
  } catch (_) {}
  return '';
}

const SITE_HOST = getEffectiveHostname();

function isExtensionEnabledHere() {
  if (!SITE_HOST) return settings.mode === 'all';
  if (settings.mode === 'only') {
    return settings.enabledSites.includes(SITE_HOST);
  }
  return !settings.disabledSites.includes(SITE_HOST);
}

try {
  if (chrome.storage?.local) {
    chrome.storage.local.get(['ignoredWords', 'harperSettings'], (res) => {
      if (Array.isArray(res?.ignoredWords)) {
        ignoredWords = new Set(res.ignoredWords);
      }
      if (res?.harperSettings) {
        settings = { ...DEFAULT_SETTINGS, ...res.harperSettings };
      }
      if (!isExtensionEnabledHere()) {
        hideUI();
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.harperSettings?.newValue) {
        settings = { ...DEFAULT_SETTINGS, ...changes.harperSettings.newValue };
        if (!isExtensionEnabledHere()) {
          clearTimeout(debounceTimer);
          hideUI();
        }
      }
      if (Array.isArray(changes.ignoredWords?.newValue)) {
        ignoredWords = new Set(changes.ignoredWords.newValue);
      }
    });
  }
} catch (_) {}

function saveIgnoredWord(word) {
  const lower = word.trim().toLowerCase();
  if (!lower) return;
  ignoredWords.add(lower);
  try {
    if (chrome.storage?.local) {
      chrome.storage.local.set({ ignoredWords: Array.from(ignoredWords) });
    }
  } catch (_) {}
}

function sendLearnCorrection(original, correction, rule, weight = 1) {
  if (!chrome.runtime?.id || rule !== 'ortografia') return;
  chrome.runtime.sendMessage(
    { type: 'LEARN_CORRECTION', original, correction, rule, weight },
    () => void chrome.runtime.lastError
  );
}

function isLikelyEnglish(text) {
  if (!settings.skipEnglish) return false;
  const words = text.toLowerCase().match(/[a-z]{2,}/g) || [];
  if (words.length < 3) return false;
  const matches = words.filter((w) => EN_COMMON_WORDS.has(w)).length;
  return matches / words.length >= 0.35;
}

function isProtectedSpan(text, span) {
  const prefix = text.slice(Math.max(0, span.start - 12), span.start);
  const fullWindow = text.slice(Math.max(0, span.start - 20), Math.min(text.length, span.end + 20));
  if (/https?:\/\/\S*$/i.test(prefix) || /www\.\S*$/i.test(prefix)) return true;
  if (/[@#][\p{L}\p{N}_-]*$/u.test(prefix)) return true;
  if (/`[^`]*$/.test(prefix) && /[^`]*`/.test(text.slice(span.end))) return true;
  if (/\b(?:const|let|var|function|return|import|export|class|async|await|SELECT|FROM|WHERE)\b/.test(fullWindow)) {
    return true;
  }
  return false;
}

function getCompletedToken(text, caret) {
  if (caret === null || caret < 2) return null;
  const beforeDelimiter = text.slice(0, caret - 1);
  const match = beforeDelimiter.match(/(\S+)$/);
  if (!match) return null;
  const raw = match[1];
  const start = caret - 1 - raw.length;
  const end = caret - 1;
  return { raw, start, end };
}

function matchCasing(original, replacement) {
  if (original.length > 1 && original === original.toUpperCase() && original !== original.toLowerCase()) {
    return replacement.toUpperCase();
  }
  if (original.length > 0 && original[0] === original[0].toUpperCase() && original[0] !== original[0].toLowerCase()) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

function tryExpandShortcutOrSlang(el, text, caret) {
  const tok = getCompletedToken(text, caret);
  if (!tok) return false;

  const lower = tok.raw.toLowerCase();
  const customShortcuts = settings.shortcuts || {};

  if (Object.prototype.hasOwnProperty.call(customShortcuts, lower)) {
    const replacement = customShortcuts[lower];
    applySingleSpan(el, { start: tok.start, end: tok.end }, replacement);
    const delta = replacement.length - (tok.end - tok.start);
    setCaretOffset(el, caret + delta);
    hideUI();
    return true;
  }

  if (settings.expandSlang && Object.prototype.hasOwnProperty.call(SLANG_MAP, lower)) {
    const replacement = matchCasing(tok.raw, SLANG_MAP[lower]);
    applySingleSpan(el, { start: tok.start, end: tok.end }, replacement);
    const delta = replacement.length - (tok.end - tok.start);
    setCaretOffset(el, caret + delta);
    hideUI();
    return true;
  }

  return false;
}

function getDeepActiveElement() {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) {
    el = el.shadowRoot.activeElement;
  }
  return el;
}

function getSelectionFor(el) {
  const root = el?.getRootNode?.();
  if (root && typeof root.getSelection === 'function') {
    return root.getSelection();
  }
  return window.getSelection();
}

function resolveEditableTarget(event) {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
  for (const node of path) {
    if (!(node instanceof Element)) continue;
    if (node.tagName === 'TEXTAREA') return node;
    if (node.tagName === 'INPUT' && !IGNORED_INPUT_TYPES.has(node.type)) return node;
    if (node.isContentEditable) {
      return (
        node.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]') ||
        node
      );
    }
  }
  return null;
}

function isElementFocused(el) {
  if (!el || !el.isConnected) return false;
  const active = getDeepActiveElement();
  if (!active) return false;
  if (active === el) return true;
  try {
    if (el.contains(active)) return true;
  } catch (_) {}
  let curr = active;
  while (curr) {
    if (curr === el) return true;
    curr = curr.parentNode || curr.host || null;
  }
  return false;
}

function getContentEditableData(el) {
  const segments = [];
  let fullText = '';
  let lastBlock = null;

  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const block = node.parentElement?.closest('div, p, li, blockquote, h1, h2, h3, h4, h5, h6');
    if (lastBlock && block && block !== lastBlock && fullText.length > 0 && !fullText.endsWith('\n')) {
      fullText += '\n';
    }
    lastBlock = block;

    const start = fullText.length;
    const text = node.textContent || '';
    fullText += text;
    segments.push({ node, start, end: fullText.length });
  }

  return { fullText, segments };
}

function extractText(el) {
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    return el.value;
  }
  return getContentEditableData(el).fullText;
}

function getCaretOffset(el) {
  try {
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      if (el.selectionStart !== el.selectionEnd) return null;
      return el.selectionStart;
    }

    if (el.isContentEditable) {
      const sel = getSelectionFor(el);
      if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
      const { segments } = getContentEditableData(el);
      const node = sel.anchorNode;
      const offset = sel.anchorOffset;
      if (!node) return null;

      if (node.nodeType === Node.TEXT_NODE) {
        const seg = segments.find((s) => s.node === node);
        return seg ? seg.start + offset : null;
      }

      if (node.nodeType === Node.ELEMENT_NODE && segments.length > 0) {
        if (offset === 0) return 0;
        const prevChild = node.childNodes[offset - 1];
        if (prevChild) {
          const inside = segments.filter((s) => prevChild === s.node || prevChild.contains(s.node));
          if (inside.length > 0) {
            return inside[inside.length - 1].end;
          }
        }
      }
    }
  } catch (_) {}
  return null;
}

function setCaretOffset(el, targetOffset) {
  const safeOffset = Math.max(0, targetOffset);

  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    const clamped = Math.min(el.value.length, safeOffset);
    el.setSelectionRange(clamped, clamped);
    return;
  }

  if (el.isContentEditable) {
    const { segments } = getContentEditableData(el);
    if (segments.length === 0) return;

    const seg =
      segments.find((s) => safeOffset >= s.start && safeOffset <= s.end) ||
      segments[segments.length - 1];
    const localOffset = Math.min(seg.node.length, Math.max(0, safeOffset - seg.start));

    const range = document.createRange();
    range.setStart(seg.node, localOffset);
    range.collapse(true);

    const sel = getSelectionFor(el);
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

function applySingleSpan(el, span, replacement) {
  isAutoApplying = true;
  try {
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      el.focus();
      el.setSelectionRange(span.start, span.end);
      const inserted = document.execCommand('insertText', false, replacement);
      if (!inserted) {
        el.setRangeText(replacement, span.start, span.end, 'end');
        el.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            inputType: 'insertReplacementText',
            data: replacement,
          })
        );
      }
      return;
    }

    if (el.isContentEditable) {
      const { segments } = getContentEditableData(el);
      const startSeg =
        segments.find((s) => span.start >= s.start && span.start < s.end) ||
        segments.find((s) => span.start === s.end);
      const endSeg =
        segments.find((s) => span.end > s.start && span.end <= s.end) ||
        segments.find((s) => span.end === s.start);

      if (!startSeg || !endSeg) return;

      el.focus();
      const range = document.createRange();
      range.setStart(startSeg.node, span.start - startSeg.start);
      range.setEnd(endSeg.node, span.end - endSeg.start);

      const sel = getSelectionFor(el);
      sel.removeAllRanges();
      sel.addRange(range);

      const inserted = document.execCommand('insertText', false, replacement);
      if (!inserted) {
        range.deleteContents();
        range.insertNode(document.createTextNode(replacement));
        el.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            inputType: 'insertReplacementText',
            data: replacement,
          })
        );
      }
    }
  } finally {
    isAutoApplying = false;
  }
}

function applySuggestion(el, span, replacement, rule = '') {
  const original = extractText(el).slice(span.start, span.end).trim();
  applySingleSpan(el, span, replacement);
  if (original) {
    sendLearnCorrection(original, replacement, rule, 2);
  }
  scheduleCheck(el);
}

function getActionableLints(lints) {
  const candidates = lints
    .filter((l) => l.suggestions?.length > 0)
    .sort((a, b) => b.span.start - a.span.start);

  const nonOverlapping = [];
  let minAppliedStart = Infinity;

  for (const lint of candidates) {
    if (lint.span.end <= minAppliedStart) {
      nonOverlapping.push(lint);
      minAppliedStart = lint.span.start;
    }
  }
  return nonOverlapping;
}

function applyAllSuggestions(el, lints) {
  const ordered = getActionableLints(lints);
  if (ordered.length === 0) return;

  const baseText = extractText(el);
  for (const lint of ordered) {
    const original = baseText.slice(lint.span.start, lint.span.end).trim();
    const replacement = lint.suggestions[0];
    applySingleSpan(el, lint.span, replacement);
    if (original) {
      sendLearnCorrection(original, replacement, lint.rule, 2);
    }
  }
  scheduleCheck(el);
}

function filterIgnoredLints(text, lints) {
  return (lints || []).filter((lint) => {
    if (isProtectedSpan(text, lint.span)) return false;
    const rawWord = text.slice(lint.span.start, lint.span.end).trim().toLowerCase();
    if (sessionIgnored.has(rawWord)) return false;
    if (lint.rule === 'ortografia' && ignoredWords.has(rawWord)) return false;
    return true;
  });
}

function renderUnderlines(el, lints) {
  if (!underlineLayer) return;
  underlineLayer.textContent = '';

  if (!el || !el.isContentEditable || !el.isConnected || !lints.length) return;
  const { segments } = getContentEditableData(el);
  if (!segments.length) return;

  for (const lint of lints.slice(0, 6)) {
    const startSeg = segments.find((s) => lint.span.start >= s.start && lint.span.start <= s.end);
    const endSeg = segments.find((s) => lint.span.end >= s.start && lint.span.end <= s.end);
    if (!startSeg || !endSeg) continue;

    try {
      const range = document.createRange();
      range.setStart(startSeg.node, Math.min(startSeg.node.length, Math.max(0, lint.span.start - startSeg.start)));
      range.setEnd(endSeg.node, Math.min(endSeg.node.length, Math.max(0, lint.span.end - endSeg.start)));

      const rects = range.getClientRects();
      for (const r of rects) {
        if (r.width < 2 || r.height < 2) continue;
        const mark = document.createElement('div');
        mark.className = 'underline-mark';
        mark.style.top = `${Math.round(r.bottom)}px`;
        mark.style.left = `${Math.round(r.left)}px`;
        mark.style.width = `${Math.round(r.width)}px`;
        underlineLayer.appendChild(mark);
      }
    } catch (_) {}
  }
}

function runAutoCorrect(el, sentText, origCaret) {
  clearTimeout(debounceTimer);
  if (!isExtensionEnabledHere() || !chrome.runtime?.id || !isElementFocused(el)) return;
  if (!sentText.trim() || isLikelyEnglish(sentText)) {
    hideUI();
    return;
  }

  const completed = getCompletedToken(sentText, origCaret);
  const completedWord = completed && /^[-\p{L}]+$/u.test(completed.raw) ? completed.raw : '';

  chrome.runtime.sendMessage(
    { type: 'ANALYZE_TEXT', text: sentText, completedWord },
    (response) => {
      if (chrome.runtime.lastError || !response?.ok) return;
      if (!isExtensionEnabledHere() || !isElementFocused(el)) return;
      if (extractText(el) !== sentText) return;

      const filtered = filterIgnoredLints(sentText, response.lints);
      const readyToFix = filtered.filter((lint) => {
        if (!lint.suggestions?.length) return false;
        if (lint.rule === 'pontuacao') return lint.span.end <= origCaret;
        return lint.span.end < origCaret;
      });

      const ordered = getActionableLints(readyToFix);

      if (ordered.length > 0) {
        let totalDelta = 0;
        const fixedOriginals = [];
        const fixes = [];

        for (const lint of ordered) {
          const original = sentText.slice(lint.span.start, lint.span.end).trim();
          const origLower = original.toLowerCase();
          const replacement = lint.suggestions[0];
          if (origLower) {
            fixedOriginals.push(origLower);
            fixes.push({ original: origLower, correction: replacement, rule: lint.rule });
          }

          applySingleSpan(el, lint.span, replacement);
          totalDelta += replacement.length - (lint.span.end - lint.span.start);
        }

        setCaretOffset(el, origCaret + totalDelta);
        lastAutoFix = { el, words: fixedOriginals, fixes, time: Date.now() };
        hideUI();
        return;
      }

      renderLints(el, filtered, response.ms);
    }
  );
}

function ensureUI() {
  if (uiHost) return;

  uiHost = document.createElement('div');
  uiHost.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;top:0;left:0;';
  const shadow = uiHost.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    .underline-layer {
      position: fixed;
      top: 0;
      left: 0;
      pointer-events: none;
    }
    .underline-mark {
      position: fixed;
      height: 2px;
      border-radius: 2px;
      background: rgba(251, 191, 36, 0.72);
      pointer-events: none;
    }
    .panel {
      position: fixed;
      pointer-events: auto;
      min-width: 230px;
      max-width: 320px;
      background: rgba(24, 24, 27, 0.94);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      color: #f4f4f5;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 12px;
      padding: 8px 11px;
      font: 12px/1.45 system-ui, -apple-system, sans-serif;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
      opacity: 0;
      transform: translateY(4px) scale(0.98);
      transition: opacity 140ms ease, transform 140ms ease;
      display: none;
    }
    .panel.visible {
      display: block;
      opacity: 1;
      transform: translateY(0) scale(1);
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      font-size: 10.5px;
      color: #a1a1aa;
      margin-bottom: 6px;
    }
    .header-left {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #4ade80;
      flex-shrink: 0;
    }
    .header-right {
      display: flex;
      align-items: center;
      gap: 5px;
    }
    .fix-all {
      background: rgba(22, 101, 52, 0.45);
      color: #86efac;
      border: 1px solid rgba(74, 222, 128, 0.25);
      border-radius: 999px;
      padding: 1px 8px;
      font: 10.5px/1.4 system-ui, -apple-system, sans-serif;
      cursor: pointer;
      white-space: nowrap;
    }
    .fix-all:hover {
      background: rgba(22, 101, 52, 0.75);
    }
    .toggle-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      border-radius: 6px;
      background: transparent;
      color: #a1a1aa;
      border: 1px solid transparent;
      cursor: pointer;
      padding: 0;
    }
    .toggle-btn:hover {
      background: rgba(255, 255, 255, 0.08);
      color: #f4f4f5;
    }
    .item {
      padding: 6px 0;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
    }
    .item:first-of-type {
      border-top: none;
      padding-top: 2px;
    }
    .msg {
      color: #e4e4e7;
      margin-bottom: 5px;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .btn {
      background: rgba(255, 255, 255, 0.06);
      color: #4ade80;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 999px;
      padding: 2px 9px;
      font: 11.5px/1.4 system-ui, -apple-system, sans-serif;
      cursor: pointer;
    }
    .btn:hover {
      background: rgba(74, 222, 128, 0.14);
      border-color: rgba(74, 222, 128, 0.35);
    }
    .btn-ignore {
      background: transparent;
      color: #71717a;
      border: 1px solid rgba(255, 255, 255, 0.07);
      border-radius: 999px;
      padding: 2px 8px;
      font: 11px/1.4 system-ui, -apple-system, sans-serif;
      cursor: pointer;
    }
    .btn-ignore:hover {
      color: #e4e4e7;
      background: rgba(255, 255, 255, 0.06);
    }
    .pill {
      position: fixed;
      pointer-events: auto;
      display: none;
      align-items: center;
      gap: 5px;
      height: 24px;
      padding: 0 8px 0 7px;
      border-radius: 999px;
      background: rgba(24, 24, 27, 0.92);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      color: #e4e4e7;
      border: 1px solid rgba(255, 255, 255, 0.1);
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
      font: 11px/1 system-ui, -apple-system, sans-serif;
      cursor: pointer;
      opacity: 0;
      transform: scale(0.92);
      transition: opacity 140ms ease, transform 140ms ease, background 120ms ease;
    }
    .pill.visible {
      display: inline-flex;
      opacity: 1;
      transform: scale(1);
    }
    .pill:hover {
      background: rgba(39, 39, 42, 0.98);
      border-color: rgba(74, 222, 128, 0.4);
    }
    .pill-count {
      color: #4ade80;
      font-weight: 600;
    }
    .chevron {
      width: 12px;
      height: 12px;
      stroke: currentColor;
      fill: none;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
  `;

  underlineLayer = document.createElement('div');
  underlineLayer.className = 'underline-layer';

  uiPanel = document.createElement('div');
  uiPanel.className = 'panel';

  uiPill = document.createElement('button');
  uiPill.className = 'pill';
  uiPill.type = 'button';
  uiPill.title = 'Expandir correções (Harper PT-BR)';
  uiPill.addEventListener('mousedown', (e) => {
    e.preventDefault();
    isMinimized = false;
    if (activeEl && currentLints.length > 0) {
      renderLints(activeEl, currentLints, lastMs);
    }
  });

  shadow.append(style, underlineLayer, uiPanel, uiPill);
  document.documentElement.appendChild(uiHost);
}

function hideUI() {
  currentLints = [];
  if (underlineLayer) underlineLayer.textContent = '';
  if (uiPanel) uiPanel.classList.remove('visible');
  if (uiPill) uiPill.classList.remove('visible');
}

function getAnchorRect(el) {
  const rect = el.getBoundingClientRect();
  if (el.isContentEditable) {
    const sel = getSelectionFor(el);
    if (sel && sel.rangeCount > 0) {
      const caretRect = sel.getRangeAt(0).getBoundingClientRect();
      if (caretRect.width > 0 || caretRect.height > 0) {
        return caretRect;
      }
    }
  }
  return rect;
}

function positionTarget(el, targetEl) {
  const rect = getAnchorRect(el);
  const elWidth = targetEl.offsetWidth || (targetEl === uiPill ? 48 : 260);
  const elHeight = targetEl.offsetHeight || (targetEl === uiPill ? 24 : 100);
  const gap = 8;

  const hasDropdownOpen =
    el.getAttribute('aria-expanded') === 'true' ||
    el.getAttribute('role') === 'combobox';

  const spaceBelow = window.innerHeight - rect.bottom;
  const spaceAbove = rect.top;

  let top;
  if ((hasDropdownOpen || spaceBelow < elHeight + gap) && spaceAbove >= elHeight + gap) {
    top = rect.top - elHeight - gap;
  } else if (spaceBelow >= elHeight + gap) {
    top = rect.bottom + gap;
  } else {
    top = Math.max(gap, window.innerHeight - elHeight - gap);
  }

  let left = rect.left;
  if (hasDropdownOpen && rect.width > elWidth + 40) {
    left = rect.right - elWidth;
  }
  left = Math.min(window.innerWidth - elWidth - gap, Math.max(gap, left));

  targetEl.style.top = `${Math.round(top)}px`;
  targetEl.style.left = `${Math.round(left)}px`;
}

function renderLints(el, lints, ms) {
  if (!isExtensionEnabledHere()) {
    hideUI();
    return;
  }

  const text = extractText(el);
  const filtered = filterIgnoredLints(text, lints);

  currentLints = filtered;
  lastMs = ms;

  if (filtered.length === 0) {
    hideUI();
    return;
  }

  ensureUI();
  renderUnderlines(el, filtered);

  if (isMinimized) {
    uiPanel.classList.remove('visible');
    uiPill.innerHTML = `<span class="dot"></span><span class="pill-count">${filtered.length}</span><svg class="chevron" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg>`;
    uiPill.style.visibility = 'hidden';
    uiPill.classList.add('visible');
    positionTarget(el, uiPill);
    uiPill.style.visibility = 'visible';
    return;
  }

  uiPill.classList.remove('visible');
  uiPanel.textContent = '';

  const header = document.createElement('div');
  header.className = 'header';

  const headerLeft = document.createElement('div');
  headerLeft.className = 'header-left';
  headerLeft.innerHTML = `<span class="dot"></span><span>${filtered.length} ${filtered.length === 1 ? 'aviso' : 'avisos'} · ${ms} ms</span>`;
  header.appendChild(headerLeft);

  const headerRight = document.createElement('div');
  headerRight.className = 'header-right';

  const actionable = getActionableLints(filtered);
  if (actionable.length >= 2) {
    const fixAllBtn = document.createElement('button');
    fixAllBtn.className = 'fix-all';
    fixAllBtn.textContent = 'Corrigir tudo';
    fixAllBtn.title = 'Atalho: Alt + Enter';
    fixAllBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      applyAllSuggestions(el, filtered);
    });
    headerRight.appendChild(fixAllBtn);
  }

  const minBtn = document.createElement('button');
  minBtn.className = 'toggle-btn';
  minBtn.type = 'button';
  minBtn.title = 'Minimizar';
  minBtn.innerHTML = `<svg class="chevron" viewBox="0 0 24 24"><polyline points="18 15 12 9 6 15"></polyline></svg>`;
  minBtn.addEventListener('mousedown', (e) => {
    e.preventDefault();
    isMinimized = true;
    renderLints(el, filtered, ms);
  });
  headerRight.appendChild(minBtn);

  header.appendChild(headerRight);
  uiPanel.appendChild(header);

  for (const lint of filtered.slice(0, 4)) {
    const item = document.createElement('div');
    item.className = 'item';

    const msg = document.createElement('div');
    msg.className = 'msg';
    msg.textContent = lint.message;
    item.appendChild(msg);

    const hasSuggestions = Boolean(lint.suggestions?.length);
    const isSpelling = lint.rule === 'ortografia';

    if (hasSuggestions || isSpelling) {
      const actions = document.createElement('div');
      actions.className = 'actions';

      for (const suggestion of lint.suggestions || []) {
        const btn = document.createElement('button');
        btn.className = 'btn';
        btn.textContent = suggestion;
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          applySuggestion(el, lint.span, suggestion, lint.rule);
        });
        actions.appendChild(btn);
      }

      if (isSpelling) {
        const rawWord = text.slice(lint.span.start, lint.span.end);
        const ignoreBtn = document.createElement('button');
        ignoreBtn.className = 'btn-ignore';
        ignoreBtn.textContent = 'Ignorar';
        ignoreBtn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          saveIgnoredWord(rawWord);
          renderLints(el, filtered, ms);
        });
        actions.appendChild(ignoreBtn);
      }

      item.appendChild(actions);
    }

    uiPanel.appendChild(item);
  }

  uiPanel.style.visibility = 'hidden';
  uiPanel.classList.add('visible');
  positionTarget(el, uiPanel);
  uiPanel.style.visibility = 'visible';
}

function scheduleCheck(el) {
  clearTimeout(debounceTimer);
  if (!isExtensionEnabledHere()) {
    hideUI();
    return;
  }

  debounceTimer = setTimeout(() => {
    if (!isExtensionEnabledHere() || !chrome.runtime?.id || !isElementFocused(el)) {
      return;
    }

    const text = extractText(el);
    if (!text.trim() || isLikelyEnglish(text)) {
      hideUI();
      return;
    }

    chrome.runtime.sendMessage({ type: 'ANALYZE_TEXT', text }, (response) => {
      if (chrome.runtime.lastError || !response?.ok) return;
      renderLints(el, response.lints, response.ms);
    });
  }, DEBOUNCE_MS);
}

document.addEventListener('compositionstart', () => { isComposing = true; }, true);
document.addEventListener('compositionend', () => { isComposing = false; }, true);

document.addEventListener(
  'keydown',
  (event) => {
    if (!isExtensionEnabledHere()) return;
    if (!activeEl || currentLints.length === 0) return;

    const panelOpen = uiPanel?.classList.contains('visible');
    const pillOpen = uiPill?.classList.contains('visible');
    if (!panelOpen && !pillOpen) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      hideUI();
      return;
    }

    if (event.altKey && event.key === 'Enter') {
      const actionable = getActionableLints(currentLints);
      if (actionable.length === 0) return;
      event.preventDefault();
      if (actionable.length >= 2) {
        applyAllSuggestions(activeEl, currentLints);
      } else {
        applySuggestion(
          activeEl,
          actionable[0].span,
          actionable[0].suggestions[0],
          actionable[0].rule
        );
      }
    }
  },
  true
);

document.addEventListener(
  'focusin',
  (event) => {
    if (!isExtensionEnabledHere()) return;
    const target = resolveEditableTarget(event);
    if (target) {
      if (activeEl !== target) {
        lastAutoFix = null;
        hideUI();
      }
      activeEl = target;
      if (chrome.runtime?.id) {
        chrome.runtime.sendMessage({ type: 'WARMUP' }, () => void chrome.runtime.lastError);
      }
    }
  },
  true
);

document.addEventListener(
  'focusout',
  () => {
    setTimeout(() => {
      if (!activeEl || !isElementFocused(activeEl)) {
        hideUI();
      }
    }, 120);
  },
  true
);

document.addEventListener(
  'input',
  (event) => {
    if (!isExtensionEnabledHere()) return;
    if (isAutoApplying || isComposing || event.isComposing) return;

    const target = resolveEditableTarget(event);
    if (!target) return;
    if (activeEl !== target) {
      lastAutoFix = null;
    }
    activeEl = target;

    if (event.inputType === 'historyUndo') {
      if (lastAutoFix && lastAutoFix.el === target && Date.now() - lastAutoFix.time < 8000) {
        for (const w of lastAutoFix.words) {
          sessionIgnored.add(w);
        }
        if (chrome.runtime?.id && lastAutoFix.fixes?.length) {
          chrome.runtime.sendMessage(
            { type: 'UNDO_CORRECTION', fixes: lastAutoFix.fixes },
            () => void chrome.runtime.lastError
          );
        }
        lastAutoFix = null;
      }
      hideUI();
      return;
    }

    const isInsertion = !event.inputType || event.inputType.startsWith('insert');
    if (isInsertion) {
      const text = extractText(target);
      const caret = getCaretOffset(target);
      if (caret !== null && caret > 0 && WORD_DELIMITERS.test(text[caret - 1])) {
        if (tryExpandShortcutOrSlang(target, text, caret)) {
          return;
        }
        if (settings.autoCorrect) {
          runAutoCorrect(target, text, caret);
          return;
        }
      }
    }

    scheduleCheck(target);
  },
  true
);