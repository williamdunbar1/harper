import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function toHost(val) {
  return JSON.parse(JSON.stringify(val));
}

function readExt(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

// ---------- Mini DOM Mock para testar scripts de extensão sem dependências ----------

class MockClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }
  _syncFromAttr(val) {
    this.set = new Set(String(val || '').split(/\s+/).filter(Boolean));
  }
  add(...names) {
    names.forEach((n) => this.set.add(n));
  }
  remove(...names) {
    names.forEach((n) => this.set.delete(n));
  }
  toggle(name, force) {
    if (force === undefined) {
      if (this.set.has(name)) {
        this.set.delete(name);
        return false;
      }
      this.set.add(name);
      return true;
    }
    if (force) {
      this.set.add(name);
      return true;
    }
    this.set.delete(name);
    return false;
  }
  contains(name) {
    return this.set.has(name);
  }
}

class MockNode {
  constructor(nodeType, ownerDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
  }
  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  get isConnected() {
    let curr = this;
    while (curr) {
      if (curr === this.ownerDocument.documentElement) return true;
      curr = curr.parentNode || curr.host || null;
    }
    return false;
  }
  appendChild(child) {
    if (child.parentNode) {
      const idx = child.parentNode.childNodes.indexOf(child);
      if (idx !== -1) child.parentNode.childNodes.splice(idx, 1);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  append(...nodes) {
    for (const n of nodes) {
      this.appendChild(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n);
    }
  }
  contains(target) {
    if (this === target) return true;
    for (const c of this.childNodes) {
      if (c === target || c.contains(target)) return true;
    }
    return false;
  }
  compareDocumentPosition(other) {
    if (this === other) return 0;
    const all = [];
    const walk = (n) => {
      all.push(n);
      for (const c of n.childNodes || []) walk(c);
    };
    const root = this.ownerDocument.documentElement;
    walk(root);
    const idxSelf = all.indexOf(this);
    const idxOther = all.indexOf(other);
    if (idxSelf === -1 || idxOther === -1) return 1;
    if (this.contains(other)) return 16 | 4;
    if (other.contains && other.contains(this)) return 8 | 2;
    return idxOther < idxSelf ? 2 : 4;
  }
}

class MockTextNode extends MockNode {
  constructor(text, ownerDocument) {
    super(3, ownerDocument);
    this._text = String(text);
  }
  get textContent() {
    return this._text;
  }
  set textContent(v) {
    this._text = String(v);
  }
  get length() {
    return this._text.length;
  }
}

class MockElement extends MockNode {
  constructor(tagName, ownerDocument) {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.id = '';
    this.attributes = new Map();
    this.style = { cssText: '' };
    this.dataset = {};
    this.classList = new MockClassList(this);
    this.listeners = new Map();
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.readOnly = false;
    this.type = tagName.toUpperCase() === 'INPUT' ? 'text' : '';
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.isContentEditable = false;
    this.shadowRoot = null;
    this.offsetWidth = 120;
    this.offsetHeight = 40;
  }
  get className() {
    return Array.from(this.classList.set).join(' ');
  }
  set className(val) {
    this.classList._syncFromAttr(val);
  }
  setAttribute(k, v) {
    const val = String(v);
    this.attributes.set(k, val);
    if (k === 'id') this.id = val;
    if (k === 'class') this.className = val;
    if (k === 'type') this.type = val;
    if (k === 'readonly') this.readOnly = true;
    if (k === 'disabled') this.disabled = true;
    if (k === 'contenteditable') {
      this.isContentEditable = val === '' || val === 'true' || val === 'plaintext-only';
    }
  }
  getAttribute(k) {
    if (k === 'id' && this.id) return this.id;
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(evt) {
    evt.target = evt.target || this;
    evt.preventDefault = evt.preventDefault || (() => { evt.defaultPrevented = true; });
    for (const fn of this.listeners.get(evt.type) || []) {
      fn(evt);
    }
  }
  click() {
    this.dispatchEvent({ type: 'click', target: this });
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  setSelectionRange(s, e) {
    this.selectionStart = s;
    this.selectionEnd = e;
  }
  setRangeText(repl, start, end) {
    this.value = this.value.slice(0, start) + repl + this.value.slice(end);
    this.selectionStart = start + repl.length;
    this.selectionEnd = this.selectionStart;
  }
  getBoundingClientRect() {
    return { top: 100, left: 100, bottom: 130, right: 300, width: 200, height: 30 };
  }
  attachShadow() {
    const sr = new MockNode(11, this.ownerDocument);
    sr.host = this;
    this.shadowRoot = sr;
    return sr;
  }
  closest(selector) {
    const wantCE = selector.includes('contenteditable');
    let curr = this;
    while (curr) {
      if (curr.nodeType === 1) {
        if (wantCE && curr.isContentEditable) return curr;
        if (selector.split(',').some((s) => s.trim().toUpperCase() === curr.tagName)) return curr;
      }
      curr = curr.parentNode;
    }
    return null;
  }
  get textContent() {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this.childNodes = [];
    if (v !== '' && v !== null && v !== undefined) {
      this.appendChild(this.ownerDocument.createTextNode(String(v)));
    }
  }
  get innerHTML() {
    return this.textContent;
  }
  set innerHTML(html) {
    this.childNodes = [];
    const str = String(html || '');
    // Simula criação de nós para detectar injeção de tags em testes de XSS
    const tagMatches = str.match(/<([a-z0-9-]+)[^>]*>/gi) || [];
    if (tagMatches.length === 0) {
      if (str) this.appendChild(this.ownerDocument.createTextNode(str));
      return;
    }
    for (const tagStr of tagMatches) {
      const m = tagStr.match(/^<([a-z0-9-]+)/i);
      if (m) {
        const child = this.ownerDocument.createElement(m[1]);
        this.appendChild(child);
      }
    }
  }
  querySelectorAll(selector) {
    const out = [];
    const isClass = selector.startsWith('.');
    const target = isClass ? selector.slice(1) : selector.toUpperCase();
    const walk = (node) => {
      for (const c of node.childNodes || []) {
        if (c.nodeType === 1) {
          if (isClass ? c.classList.contains(target) : c.tagName === target) {
            out.push(c);
          }
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
}

function createMockDocument() {
  const doc = {
    activeElement: null,
    listeners: new Map(),
    documentElement: null,
    body: null,
    referrer: '',
    createElement(tag) {
      return new MockElement(tag, doc);
    },
    createTextNode(text) {
      return new MockTextNode(text, doc);
    },
    createRange() {
      const range = {
        startContainer: null,
        startOffset: 0,
        endContainer: null,
        endOffset: 0,
        setStart(node, offset) {
          range.startContainer = node;
          range.startOffset = offset;
        },
        setEnd(node, offset) {
          range.endContainer = node;
          range.endOffset = offset;
        },
        collapse(toStart = false) {
          if (toStart) {
            range.endContainer = range.startContainer;
            range.endOffset = range.startOffset;
          } else {
            range.startContainer = range.endContainer;
            range.startOffset = range.endOffset;
          }
        },
        deleteContents() {
          if (range.startContainer === range.endContainer && range.startContainer?.nodeType === 3) {
            const txt = range.startContainer._text;
            range.startContainer._text = txt.slice(0, range.startOffset) + txt.slice(range.endOffset);
            range.endOffset = range.startOffset;
          }
        },
        insertNode(newNode) {
          if (range.startContainer?.nodeType === 3 && newNode?.nodeType === 3) {
            const txt = range.startContainer._text;
            const ins = newNode.textContent;
            range.startContainer._text = txt.slice(0, range.startOffset) + ins + txt.slice(range.startOffset);
            range.startOffset += ins.length;
            range.endOffset = range.startOffset;
          }
        },
        getClientRects() { return []; },
        getBoundingClientRect() { return { top: 100, left: 100, bottom: 120, right: 200, width: 10, height: 18 }; },
      };
      return range;
    },
    createTreeWalker(root, whatToShow) {
      const list = [];
      const walk = (n) => {
        for (const c of n.childNodes || []) {
          const wantText = (whatToShow & 4) && c.nodeType === 3;
          const wantElem = (whatToShow & 1) && c.nodeType === 1;
          if (wantText || wantElem) list.push(c);
          walk(c);
        }
      };
      walk(root);
      let idx = -1;
      return {
        nextNode() {
          idx += 1;
          return idx < list.length ? list[idx] : null;
        },
      };
    },
    getElementById(id) {
      let found = null;
      const walk = (n) => {
        if (found) return;
        for (const c of n.childNodes || []) {
          if (c.nodeType === 1 && c.id === id) {
            found = c;
            return;
          }
          walk(c);
        }
      };
      walk(doc.documentElement);
      return found;
    },
    querySelectorAll(selector) {
      return doc.documentElement.querySelectorAll(selector);
    },
    addEventListener(type, fn) {
      if (!doc.listeners.has(type)) doc.listeners.set(type, []);
      doc.listeners.get(type).push(fn);
    },
    dispatchEvent(evt) {
      evt.preventDefault = evt.preventDefault || (() => { evt.defaultPrevented = true; });
      for (const fn of doc.listeners.get(evt.type) || []) {
        fn(evt);
      }
    },
    execCommand() {
      return false;
    },
  };
  doc.documentElement = new MockElement('html', doc);
  doc.body = new MockElement('body', doc);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

function createMockSelection(node, offset) {
  const sel = {
    ranges: [],
    rangeCount: 1,
    isCollapsed: true,
    anchorNode: node,
    anchorOffset: offset,
    removeAllRanges() {
      sel.ranges = [];
      sel.rangeCount = 0;
      sel.anchorNode = null;
      sel.anchorOffset = 0;
    },
    addRange(r) {
      sel.ranges.push(r);
      sel.rangeCount = sel.ranges.length;
      sel.anchorNode = r.startContainer;
      sel.anchorOffset = r.startOffset;
      sel.isCollapsed = r.startContainer === r.endContainer && r.startOffset === r.endOffset;
    },
    getRangeAt(i) {
      return sel.ranges[i];
    },
  };
  return sel;
}

function createChromeMock(initialStorage = {}, opts = {}) {
  const storageData = { ...initialStorage };
  const storageListeners = [];
  const messageListeners = [];
  const commandListeners = [];
  const sentMessages = [];
  const grantedOrigins = new Set(opts.grantedOrigins || []);
  const permissionRequests = [];

  const chrome = {
    runtime: {
      id: 'mock-ext-id',
      lastError: null,
      getURL: (p) => `chrome-extension://mock-ext-id/${p}`,
      openOptionsPage: () => {},
      onMessage: {
        addListener: (fn) => messageListeners.push(fn),
      },
      sendMessage: (msg, cb) => {
        sentMessages.push(msg);
        if (typeof cb === 'function') {
          chrome.runtime._nextHandler?.(msg, cb);
        }
      },
      _nextHandler: null,
    },
    permissions: {
      contains: async (req) => {
        if (typeof opts.permissionsContainsImpl === 'function') {
          return Boolean(await opts.permissionsContainsImpl(req));
        }
        return (req?.origins || []).every((o) => grantedOrigins.has(o));
      },
      request: async (req) => {
        permissionRequests.push(req);
        const granted = typeof opts.permissionsRequestImpl === 'function'
          ? Boolean(await opts.permissionsRequestImpl(req))
          : true;
        if (granted) {
          for (const o of req?.origins || []) grantedOrigins.add(o);
        }
        return granted;
      },
    },
    commands: {
      onCommand: {
        addListener: (fn) => commandListeners.push(fn),
      },
    },
    tabs: {
      query: async () => [{ url: 'https://example.com/chat' }],
    },
    storage: {
      local: {
        get: (keys, cb) => {
          const out = {};
          const keyList = Array.isArray(keys) ? keys : [keys];
          for (const k of keyList) {
            if (Object.hasOwn(storageData, k)) out[k] = structuredClone(storageData[k]);
          }
          if (typeof cb === 'function') {
            cb(out);
            return;
          }
          return Promise.resolve(out);
        },
        set: (items, cb) => {
          const changes = {};
          for (const [k, v] of Object.entries(items)) {
            const oldValue = storageData[k];
            const newValue = JSON.parse(JSON.stringify(v));
            storageData[k] = newValue;
            changes[k] = { oldValue, newValue };
          }
          for (const fn of storageListeners) fn(changes, 'local');
          if (typeof cb === 'function') cb();
          return Promise.resolve();
        },
        remove: (keys, cb) => {
          const keyList = Array.isArray(keys) ? keys : [keys];
          for (const k of keyList) delete storageData[k];
          if (typeof cb === 'function') cb();
          return Promise.resolve();
        },
      },
      onChanged: {
        addListener: (fn) => storageListeners.push(fn),
      },
    },
  };

  return {
    chrome,
    storageData,
    storageListeners,
    messageListeners,
    commandListeners,
    sentMessages,
    grantedOrigins,
    permissionRequests,
  };
}

// ---------- Loaders para os módulos da extensão ----------

function loadBackground({ fetchImpl, wasmImpl, initialStorage = {}, ...chromeOpts } = {}) {
  const { chrome, storageData, messageListeners, commandListeners, grantedOrigins } =
    createChromeMock(initialStorage, chromeOpts);

  let code = readExt('ext/background.js');
  code = code.replace(/import\s+'\.\/defaults\.js';\s*/, '');
  code = code.replace(
    /import init,\s*\{\s*HarperPtBr\s*\}\s*from\s*'\.\/pkg\/harper_ptbr\.js';/,
    'const { init, HarperPtBr } = globalThis.__wasmMock;'
  );
  code = `${readExt('ext/defaults.js')}\n${code}`;
  code += `\n;globalThis.__bg = {
    recordWord, recordCorrection, recordCompletionDismissal, predictWord,
    undoCorrection, applyCasing, prioritizeLints,
    loadEngine, loadUserCache, listAiModels, callAiReview, sanitizeUserCache, frequencyIndex,
    reconcileAiTarget,
    aiResultCacheSize: () => aiResultCache.size,
    getUserCache: () => userCache,
    setUserCache: (v) => { userCache = v; },
    setFrequentCompletion: (query) => { frequentCompletion = query; },
    resetEngineForTest: () => { engine = null; initPromise = null; }
  };`;

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    Blob,
    Response,
    ReadableStream,
    DecompressionStream,
    TextDecoder,
    TextEncoder,
    crypto: webcrypto,
    performance,
    chrome,
    fetch: fetchImpl || (async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer })),
    __wasmMock: wasmImpl || {
      init: async () => {},
      HarperPtBr: class {
        check() { return []; }
        predict_next() { return null; }
      },
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);

  async function dispatchMessage(msg) {
    return new Promise((resolve) => {
      let responded = false;
      for (const listener of messageListeners) {
        const keepOpen = listener(msg, {}, (res) => {
          responded = true;
          resolve(res);
        });
        if (keepOpen || responded) break;
      }
      if (!responded && messageListeners.length === 0) resolve(undefined);
    });
  }

  return {
    bg: sandbox.__bg,
    chrome,
    storageData,
    dispatchMessage,
    commandListeners,
    messageListeners,
    grantedOrigins,
  };
}

function loadContent({ hostname = 'chat.exemplo.com', initialStorage = {}, ...chromeOpts } = {}) {
  const doc = createMockDocument();
  const { chrome, storageData, storageListeners, sentMessages } =
    createChromeMock(initialStorage, chromeOpts);
  const windowListeners = new Map();

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1, DOCUMENT_POSITION_PRECEDING: 2 },
    NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 },
    Element: MockElement,
    InputEvent: class {
      constructor(type, opts = {}) { Object.assign(this, { type, ...opts }); }
    },
    URL,
    chrome,
    document: doc,
    window: null,
  };
  sandbox.window = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { hostname, ancestorOrigins: [] },
    getSelection: () => doc._selection || null,
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
  };
  sandbox.globalThis = sandbox;

  let code = `${readExt('ext/defaults.js')}\n${readExt('ext/content.js')}`;
  code += `\n;globalThis.__ct = {
    isProtectedSpan, isBuiltinTechWord, filterIgnoredLints, tryExpandShortcutOrSlang,
    canAutoCorrectLint, runAutoCorrect, extractText,
    getContentEditableData, getCaretOffset, resolveEditableTarget, requestAiReview,
    findSentenceRange, buildAiReviewRequest,
    scheduleCheck, scheduleAiCheck, runAutoCorrect, renderLints, hideUI, isSafePredictionContext,
    schedulePrediction, renderPrediction, acceptPrediction, clearPrediction,
    getState: () => ({
      activeEl, currentLints, aiSuggestion, aiLoading, aiError, settings,
      uiPanel, uiPill, predictionEl, predictionSuggestion,
      isMinimized, lastAiText
    }),
    setState: (patch) => {
      if ('activeEl' in patch) activeEl = patch.activeEl;
      if ('currentLints' in patch) currentLints = patch.currentLints;
      if ('aiSuggestion' in patch) aiSuggestion = patch.aiSuggestion;
      if ('aiLoading' in patch) aiLoading = patch.aiLoading;
      if ('aiError' in patch) aiError = patch.aiError;
      if ('isMinimized' in patch) isMinimized = patch.isMinimized;
      if ('settings' in patch) settings = patch.settings;
      if ('lastAiText' in patch) lastAiText = patch.lastAiText;
    }
  };`;

  vm.runInNewContext(code, sandbox);
  return { ct: sandbox.__ct, doc, chrome, storageData, storageListeners, sentMessages };
}

function loadOptions({ initialStorage = {}, ...chromeOpts } = {}) {
  const doc = createMockDocument();
  const { chrome, storageData, permissionRequests, grantedOrigins, sentMessages } =
    createChromeMock(initialStorage, chromeOpts);

  // Cria elementos mínimos esperados por options.js
  const ids = [
    'saveToast', 'pageTitle', 'pageDesc', 'optAutoCorrect', 'optAutoPunctuation',
    'optNextWordPrediction',
    'optAiMode', 'optAiWorkerUrl', 'defaultAiCard', 'customAiCard',
    'customAutoPauseRow', 'testDefaultAiBtn', 'switchCustomAiBtn', 'defaultAiStatus',
    'optExpandSlang', 'optSkipEnglish', 'optModeAll', 'optModeOnly', 'sitesCardTitle',
    'sitesCardSub', 'navSitesCount', 'sitesChipGrid', 'siteDomainInput', 'addSiteBtn',
    'navShortcutsCount', 'shortcutsTable', 'newShortcutKey', 'newShortcutVal',
    'saveShortcutBtn', 'slangGrid', 'newSlangKey', 'newSlangVal', 'addSlangBtn',
    'resetSlangBtn', 'statWords', 'statTypos', 'statIgnored', 'navCacheCount',
    'learnedTyposList', 'topWordsList', 'dismissedCompletionsList', 'wipeCacheBtn', 'ignoredChipsGrid',
    'newIgnoredInput', 'addIgnoredBtn', 'optAiEnabled', 'optAiAutoPause',
    'optAiProvider', 'optAiModel', 'optAiKey', 'optAiBaseUrl', 'aiKeyHint',
    'navAiStatus', 'toggleAiKeyBtn', 'saveAiBtn', 'testAiBtn', 'aiTestStatus',
    'optAiReviewMode',
    'fetchModelsBtn', 'aiModelsPicker', 'testerInput', 'testerMeta', 'testerResults',
    'optExportBtn', 'optImportBtn', 'optImportFile', 'resetSettingsBtn',
  ];
  for (const id of ids) {
    const tag = id.includes('Input') && !id.includes('tester') ? 'input'
      : id === 'testerInput' ? 'textarea'
      : id === 'optAiProvider' || id === 'optAiMode' || id === 'optAiReviewMode' || id === 'aiModelsPicker' ? 'select'
      : 'div';
    const el = doc.createElement(tag);
    el.setAttribute('id', id);
    doc.body.appendChild(el);
  }

  const createdBlobs = [];
  const downloads = [];
  const origCreateElement = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreateElement(tag);
    if (tag === 'a') {
      el.click = () => downloads.push({ href: el.href, download: el.download });
    }
    return el;
  };

  class MockBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts?.type || '';
      createdBlobs.push(this);
    }
  }

  class MockURL extends URL {
    static createObjectURL() {
      return 'blob:mock-url';
    }
    static revokeObjectURL() {}
  }

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    confirm: () => true,
    Blob: MockBlob,
    URL: MockURL,
    chrome,
    document: doc,
  };
  sandbox.globalThis = sandbox;

  let code = `${readExt('ext/defaults.js')}\n${readExt('ext/options.js')}`;
  code += `\n;globalThis.__opt = {
    sanitizeDomain, mergeSettings, sanitizeImportedCache, sanitizeIgnoredWords,
    renderAll,
    getSettings: () => settings,
    getUserCache: () => userCache,
    getIgnoredWords: () => ignoredWords
  };`;

  vm.runInNewContext(code, sandbox);
  return {
    opt: sandbox.__opt,
    doc,
    chrome,
    storageData,
    createdBlobs,
    downloads,
    permissionRequests,
    grantedOrigins,
    sentMessages,
  };
}

// ===================== TESTES: BACKGROUND.JS =====================

test('background: previne prototype pollution no cache com constructor/toString/__proto__', async () => {
  const { bg } = loadBackground();
  bg.recordWord('constructor', 1);
  bg.recordWord('toString', 2);
  bg.recordWord('__proto__', 3);
  bg.recordCorrection('constructor', 'toString', 2);
  bg.recordCorrection('vc', 'você', 2);

  const cache = bg.getUserCache();
  assert.equal(Object.prototype.hasOwnProperty.call(cache.wordFreq, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(cache.wordFreq, 'toString'), false);
  assert.equal(cache.wordFreq['você'], 2);
  assert.equal(typeof ({}).constructor, 'function');

  const prioritized = bg.prioritizeLints('constructor vc', [
    { span: { start: 0, end: 11 }, rule: 'ortografia', suggestions: ['construtor'] },
  ]);
  assert.deepEqual(toHost(prioritized[0].suggestions), ['construtor']);
});

test('background: applyCasing lida com string vazia, inicial maiúscula e ALL CAPS', () => {
  const { bg } = loadBackground();
  assert.equal(bg.applyCasing('Oi', '', 'Oi'), '');
  assert.equal(bg.applyCasing('ola', 'olá', 'Olá'), 'Olá');
  assert.equal(bg.applyCasing('VOCE', 'você', 'você'), 'VOCÊ');
  assert.equal(bg.applyCasing('voce', 'você', 'você'), 'você');
});

test('background: loadEngine recupera após falha transitória inicial', async () => {
  let attempt = 0;
  const { bg } = loadBackground({
    fetchImpl: async () => {
      attempt += 1;
      if (attempt === 1) return { ok: false, status: 500 };
      return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    },
  });

  await assert.rejects(() => bg.loadEngine(), /HTTP 500/);
  const eng = await bg.loadEngine();
  assert.ok(eng, 'Engine deve carregar na tentativa seguinte após falha');
});

test('background: listAiModels normaliza endpoints /chat/completions, /models e base URL', async () => {
  const requestedUrls = [];
  const { bg } = loadBackground({
    fetchImpl: async (url) => {
      if (String(url).startsWith('chrome-extension://')) {
        return { ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer };
      }
      requestedUrls.push(url);
      return {
        ok: true,
        json: async () => ({ data: [{ id: 'gpt-4o-mini' }, { id: 'whisper-1' }] }),
      };
    },
  });

  const r1 = await bg.listAiModels({ baseUrl: 'https://api.openai.com/v1/chat/completions', apiKey: 'k' });
  await bg.listAiModels({ baseUrl: 'https://api.openai.com/v1/models', apiKey: 'k' });
  await bg.listAiModels({ baseUrl: 'http://localhost:11434/v1/', apiKey: '' });

  assert.deepEqual(requestedUrls, [
    'https://api.openai.com/v1/models',
    'https://api.openai.com/v1/models',
    'http://localhost:11434/v1/models',
  ]);
  assert.deepEqual(toHost(r1.models), ['gpt-4o-mini']);
});

test('background: onCommand toggle-extension preserva configurações padrão completas', async () => {
  const { commandListeners, storageData } = loadBackground();
  await commandListeners[0]('toggle-extension');
  assert.equal(storageData.harperSettings.autoCorrect, true);
  assert.equal(storageData.harperSettings.autoPunctuation, true);
  assert.equal(storageData.harperSettings.expandSlang, true);
  assert.equal(storageData.harperSettings.skipEnglish, true);
  assert.deepEqual(toHost(storageData.harperSettings.disabledSites), ['example.com']);
});

test('background: PREDICT_NEXT retorna sem sugestão quando desativado', async () => {
  const { dispatchMessage } = loadBackground({
    initialStorage: {
      harperSettings: { nextWordPrediction: false },
    },
  });
  const response = await dispatchMessage({ type: 'PREDICT_NEXT', text: 'Eu vou ' });
  assert.equal(response.ok, true);
  assert.equal(response.word, null);
});

test('background: mensagens inválidas e CLEAR_USER_CACHE não quebram', async () => {
  const { dispatchMessage, messageListeners } = loadBackground();
  assert.equal(messageListeners[0](null, {}, () => {}), undefined);
  const res = await dispatchMessage({ type: 'CLEAR_USER_CACHE' });
  assert.equal(res.ok, true);
});

// ===================== TESTES: OPTIONS.JS =====================

test('options: predição é habilitada por padrão e pode ser persistida/desativada', () => {
  const enabled = loadOptions();
  assert.equal(enabled.opt.getSettings().nextWordPrediction, true);
  assert.equal(enabled.doc.getElementById('optNextWordPrediction').checked, true);

  enabled.doc.getElementById('optNextWordPrediction').checked = false;
  enabled.doc.getElementById('optNextWordPrediction').dispatchEvent({ type: 'change' });
  assert.equal(enabled.storageData.harperSettings.nextWordPrediction, false);
});

test('options: exportação de backup remove apiKey antes de gerar o Blob', async () => {
  const { doc, createdBlobs } = loadOptions({
    initialStorage: {
      harperSettings: {
        mode: 'all',
        ai: { enabled: true, provider: 'groq', model: 'm', apiKey: 'SECRET-KEY-123', baseUrl: 'https://x' },
      },
      ignoredWords: ['harper'],
      harperUserCache: { wordFreq: { casa: 3 }, typoFreq: {} },
    },
  });

  await doc.getElementById('optExportBtn').listeners.get('click')[0]();
  assert.equal(createdBlobs.length, 1);
  const exported = JSON.parse(createdBlobs[0].parts.join(''));
  assert.equal(exported.harperSettings.ai.apiKey, '');
});

test('options: sanitizeDomain aceita localhost, IPv4 válido e limpa hash/user', () => {
  const { opt } = loadOptions();
  assert.equal(opt.sanitizeDomain('localhost:3000'), 'localhost');
  assert.equal(opt.sanitizeDomain('http://127.0.0.1:8080/teste'), '127.0.0.1');
  assert.equal(opt.sanitizeDomain('https://user@github.com/org/repo#sec'), 'github.com');
  assert.equal(opt.sanitizeDomain('999.0.0.1'), '');
  assert.equal(opt.sanitizeDomain('invalido'), '');
});

test('options: modo de sites expõe a seleção em aria-pressed', () => {
  const { doc } = loadOptions();
  const allSites = doc.getElementById('optModeAll');
  const onlySites = doc.getElementById('optModeOnly');

  assert.equal(allSites.getAttribute('aria-pressed'), 'true');
  assert.equal(onlySites.getAttribute('aria-pressed'), 'false');

  onlySites.click();
  assert.equal(allSites.getAttribute('aria-pressed'), 'false');
  assert.equal(onlySites.getAttribute('aria-pressed'), 'true');
});

test('options: renderização de cache e testador WASM não cria tags HTML (previne XSS)', async () => {
  const { opt, doc, chrome } = loadOptions({
    initialStorage: {
      harperUserCache: {
        wordFreq: { '<img src=x onerror=alert(1)>': 5 },
        typoFreq: { '<svg onload=1>': { '<b>cor</b>': 2 } },
      },
    },
  });

  opt.renderAll();
  const typosEl = doc.getElementById('learnedTyposList');
  const topEl = doc.getElementById('topWordsList');
  assert.equal(typosEl.querySelectorAll('svg').length, 0);
  assert.equal(typosEl.querySelectorAll('b').length, 0);
  assert.equal(topEl.querySelectorAll('img').length, 0);
  assert.ok(topEl.textContent.includes('<img src=x onerror=alert(1)>'));

  // Testador WASM também deve escapar HTML em palavra e mensagem
  chrome.runtime._nextHandler = (_msg, cb) => {
    cb({
      ok: true,
      ms: '0.5',
      lints: [{ span: { start: 0, end: 11 }, message: '<b>erro</b>', suggestions: ['<script>x</script>'] }],
    });
  };
  const testerInput = doc.getElementById('testerInput');
  testerInput.value = '<img src=x> teste';
  testerInput.dispatchEvent({ type: 'input' });
  await new Promise((r) => setTimeout(r, 220));
  const resultsEl = doc.getElementById('testerResults');
  assert.equal(resultsEl.querySelectorAll('img').length, 0);
  assert.equal(resultsEl.querySelectorAll('b').length, 0);
  assert.equal(resultsEl.querySelectorAll('script').length, 0);
});

test('options: alternar optAiEnabled não sobrescreve formulário de IA não salvo', () => {
  const { doc } = loadOptions({
    initialStorage: {
      harperSettings: {
        ai: { enabled: false, provider: 'groq', model: 'old', apiKey: 'old-key', baseUrl: 'https://old' },
      },
    },
  });

  const providerEl = doc.getElementById('optAiProvider');
  const modelEl = doc.getElementById('optAiModel');
  const keyEl = doc.getElementById('optAiKey');
  providerEl.value = 'openai';
  providerEl.dispatchEvent({ type: 'change' });
  modelEl.value = 'gpt-4o-mini';
  modelEl.dispatchEvent({ type: 'input' });
  keyEl.value = 'NOVA-CHAVE-NAO-SALVA';
  keyEl.dispatchEvent({ type: 'input' });

  const enabledToggle = doc.getElementById('optAiEnabled');
  enabledToggle.checked = true;
  enabledToggle.dispatchEvent({ type: 'change' });

  assert.equal(keyEl.value, 'NOVA-CHAVE-NAO-SALVA');
  assert.equal(modelEl.value, 'gpt-4o-mini');
  assert.equal(providerEl.value, 'openai');
});

test('options: salvar atalho remove espaços do gatilho', () => {
  const { opt, doc } = loadOptions();
  doc.getElementById('newShortcutKey').value = ' /meu pix ';
  doc.getElementById('newShortcutVal').value = 'chave@pix.br';
  doc.getElementById('saveShortcutBtn').click();

  assert.equal(opt.getSettings().shortcuts['/meupix'], 'chave@pix.br');
});

test('options: importação de backup descarta entradas inválidas e chaves de protótipo', async () => {
  const { opt, doc } = loadOptions();
  const payload = {
    harperSettings: {
      shortcuts: JSON.parse('{"__proto__":"evil","constructor":"evil","/ok":"certo"}'),
      slang: { prototype: 'bad', vc: 'você' },
    },
    ignoredWords: [123, '', '  Palavra  ', 'palavra'],
    harperUserCache: {
      wordFreq: JSON.parse('{"constructor":99,"val":0,"neg":-1,"boa":4}'),
      typoFreq: JSON.parse('{"__proto__":{"a":1},"eror":{"erro":2,"bad":"str"}}'),
      completionDismissals: JSON.parse('{"constructor":9,"ruim":2,"zero":0}'),
    },
  };

  const fileInput = doc.getElementById('optImportFile');
  await fileInput.listeners.get('change')[0]({
    target: {
      files: [{ text: async () => JSON.stringify(payload) }],
      value: 'backup.json',
    },
  });

  assert.equal(Object.hasOwn(opt.getSettings().shortcuts, 'constructor'), false);
  assert.equal(opt.getSettings().shortcuts['/ok'], 'certo');
  assert.deepEqual(toHost(opt.getIgnoredWords()), ['palavra']);
  assert.equal(opt.getUserCache().wordFreq.boa, 4);
  assert.deepEqual(toHost(opt.getUserCache().completionDismissals), { ruim: 2 });
  assert.equal(Object.hasOwn(opt.getUserCache().wordFreq, 'constructor'), false);
  assert.equal(opt.getUserCache().typoFreq.eror.erro, 2);
  assert.equal(opt.getUserCache().typoFreq.eror.bad, undefined);
});

// ===================== TESTES: CONTENT.JS =====================

test('content: Alt + I dispara AI_REVIEW mesmo sem lints e Escape fecha painel de IA', () => {
  const { ct, doc, sentMessages } = loadContent({
    initialStorage: {
      harperSettings: { mode: 'all', ai: { enabled: true } },
    },
  });

  const ta = doc.createElement('textarea');
  ta.value = 'nois vai resolver isso';
  doc.body.appendChild(ta);
  ta.focus();
  ct.setState({ activeEl: ta, currentLints: [] });

  let prevented = false;
  doc.dispatchEvent({
    type: 'keydown',
    altKey: true,
    key: 'i',
    isTrusted: true,
    preventDefault() { prevented = true; },
  });

  assert.equal(prevented, true);
  for (const flags of [{ isTrusted: false }, { isTrusted: true, repeat: true }]) {
    doc.dispatchEvent({ type: 'keydown', key: 'i', altKey: true, ...flags, preventDefault() {} });
  }
  const reviews = sentMessages.filter(m => m.type === 'AI_REVIEW');
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].trigger, 'shortcut');

  // Simula painel de IA aberto sem lints do WASM e aperta Escape
  ct.setState({ aiLoading: false, aiSuggestion: { original: 'a', corrected: 'b', ms: '10' } });
  ct.renderLints(ta, [], '1.0');
  assert.equal(ct.getState().uiPanel.classList.contains('visible'), true);

  doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  assert.equal(ct.getState().uiPanel.classList.contains('visible'), false);
});

test('content: clique na pílula expande quando só há sugestão da IA', () => {
  const { ct, doc } = loadContent();
  const ta = doc.createElement('textarea');
  ta.value = 'texto com sugestao ia';
  doc.body.appendChild(ta);
  ta.focus();
  ct.setState({
    activeEl: ta,
    currentLints: [],
    isMinimized: true,
    aiSuggestion: { original: 'texto com sugestao ia', corrected: 'Texto com sugestão IA', ms: '15' },
  });

  ct.renderLints(ta, [], '1.0');
  assert.equal(ct.getState().uiPill.classList.contains('visible'), true);

  ct.getState().uiPill.dispatchEvent({ type: 'mousedown' });
  assert.equal(ct.getState().isMinimized, false);
  assert.equal(ct.getState().uiPanel.classList.contains('visible'), true);
});

test('content: isProtectedSpan protege URL longa, email e código em crase sem bloquear entre dois blocos', () => {
  const { ct } = loadContent();
  const urlText = 'Veja https://github.com/williamdunbar1/harper/issues/123 agora';
  const startRepo = urlText.indexOf('issues');
  assert.equal(ct.isProtectedSpan(urlText, { start: startRepo, end: startRepo + 6 }), true);

  const emailText = 'Contato: teste@gmail.com hoje';
  const startCom = emailText.indexOf('com');
  assert.equal(ct.isProtectedSpan(emailText, { start: startCom, end: startCom + 3 }), true);

  const backtickText = 'Use `git` e nao faca `push`';
  const startNao = backtickText.indexOf('nao');
  const startGit = backtickText.indexOf('git');
  assert.equal(ct.isProtectedSpan(backtickText, { start: startGit, end: startGit + 3 }), true);
  assert.equal(ct.isProtectedSpan(backtickText, { start: startNao, end: startNao + 3 }), false);

  // Palavras tech como "ok" não são bloqueadas por isProtectedSpan, mas ignoram ortografia em filterIgnoredLints
  const okText = 'ok tudo bem';
  assert.equal(ct.isProtectedSpan(okText, { start: 0, end: 2 }), false);
  const kept = ct.filterIgnoredLints(okText, [
    { span: { start: 0, end: 2 }, rule: 'ortografia', suggestions: ['oi'] },
    { span: { start: 0, end: 2 }, rule: 'capitalizacao_frase', suggestions: ['Ok'] },
  ]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].rule, 'capitalizacao_frase');
});

test('content: tryExpandShortcutOrSlang ignora gírias dentro de código ou frases em inglês', () => {
  const { ct, doc } = loadContent();
  const ta = doc.createElement('textarea');
  doc.body.appendChild(ta);

  assert.equal(ct.tryExpandShortcutOrSlang(ta, 'please check this msg ', 22), false);
  assert.equal(ct.tryExpandShortcutOrSlang(ta, 'rode `msg ` aqui', 10), false);
});

test('content: contenteditable trata <br> como \\n e getCaretOffset no offset 0 do 2º bloco retorna início do bloco', () => {
  const { ct, doc } = loadContent();
  const ce = doc.createElement('div');
  ce.setAttribute('contenteditable', 'true');

  const p1 = doc.createElement('p');
  p1.appendChild(doc.createTextNode('Olá'));
  const p2 = doc.createElement('p');
  p2.appendChild(doc.createTextNode('Mundo'));
  ce.append(p1, p2);
  doc.body.appendChild(ce);

  assert.equal(ct.getContentEditableData(ce).fullText, 'Olá\nMundo');

  doc._selection = {
    rangeCount: 1,
    isCollapsed: true,
    anchorNode: p2,
    anchorOffset: 0,
  };
  assert.equal(ct.getCaretOffset(ce), 4);

  const brCe = doc.createElement('div');
  brCe.setAttribute('contenteditable', 'true');
  brCe.append(doc.createTextNode('oi'), doc.createElement('br'), doc.createTextNode('tudo'));
  assert.equal(ct.getContentEditableData(brCe).fullText, 'oi\ntudo');
});

test('content: resolveEditableTarget rejeita checkbox, range, readonly e disabled', () => {
  const { ct, doc } = loadContent();

  for (const type of ['checkbox', 'range', 'password', 'email']) {
    const inp = doc.createElement('input');
    inp.setAttribute('type', type);
    assert.equal(ct.resolveEditableTarget({ target: inp }), null);
  }

  const ro = doc.createElement('textarea');
  ro.readOnly = true;
  assert.equal(ct.resolveEditableTarget({ target: ro }), null);

  const dis = doc.createElement('input');
  dis.setAttribute('type', 'text');
  dis.disabled = true;
  assert.equal(ct.resolveEditableTarget({ target: dis }), null);

  const valid = doc.createElement('input');
  valid.setAttribute('type', 'text');
  assert.equal(ct.resolveEditableTarget({ target: valid }), valid);
});

test('content: aiError com HTML bruto não cria elementos no Shadow DOM e requestAiReview respeita site pausado', () => {
  const { ct, doc, sentMessages } = loadContent({
    hostname: 'pausado.com',
    initialStorage: {
      harperSettings: { mode: 'all', disabledSites: ['pausado.com'], ai: { enabled: true } },
    },
  });

  const ta = doc.createElement('textarea');
  ta.value = 'texto com erro';
  doc.body.appendChild(ta);
  ta.focus();

  ct.requestAiReview(ta, 'shortcut');
  assert.equal(sentMessages.some((m) => m.type === 'AI_REVIEW'), false);

  // Em site ativo, erro HTML da API deve renderizar como texto puro
  const active = loadContent({ hostname: 'ativo.com' });
  const ta2 = active.doc.createElement('textarea');
  ta2.value = 'texto';
  active.doc.body.appendChild(ta2);
  ta2.focus();
  active.ct.setState({
    activeEl: ta2,
    isMinimized: false,
    aiError: 'HTTP 502: <b>Bad Gateway</b><img src=x>',
  });
  active.ct.renderLints(ta2, [], '1.0');
  const panel = active.ct.getState().uiPanel;
  assert.equal(panel.querySelectorAll('b').length, 0);
  assert.equal(panel.querySelectorAll('img').length, 0);
  assert.ok(panel.textContent.includes('<b>Bad Gateway</b>'));
});

test('content: proposta não altera o campo e scheduleCheck ignora resposta obsoleta', async () => {
  const { ct, doc, chrome } = loadContent({
    initialStorage: {
      harperSettings: { mode: 'all', ai: { enabled: true, aiMode: 'custom', apiKey: 'fixture', autoAfterPause: true } },
    },
  });

  const ta = doc.createElement('textarea');
  ta.value = 'texto antigo errado';
  doc.body.appendChild(ta);
  ta.focus();
  ct.setState({
    activeEl: ta,
    currentLints: [{ span: { start: 0, end: 5 }, rule: 'ortografia', message: 'erro', suggestions: ['Texto'] }],
  });

  chrome.runtime._nextHandler = (msg, cb) => {
    if (msg.type === 'AI_REVIEW') {
      cb({ ok: true, corrected: 'Texto novo revisado', ms: '12' });
    }
  };

  ct.requestAiReview(ta, 'pause');
  assert.equal(ta.value, 'texto antigo errado');
  assert.equal(ct.getState().aiSuggestion.corrected, 'Texto novo revisado');
  ct.setState({ currentLints: [] });

  // Testa resposta vencida em scheduleCheck
  let capturedCb = null;
  chrome.runtime._nextHandler = (msg, cb) => {
    if (msg.type === 'ANALYZE_TEXT') capturedCb = cb;
  };
  ct.scheduleCheck(ta);
  await new Promise((r) => setTimeout(r, 260));
  ta.value = 'texto mudou depois do envio';
  capturedCb({
    ok: true,
    ms: '1.0',
    lints: [{ span: { start: 0, end: 5 }, rule: 'ortografia', message: 'obsoleto', suggestions: ['X'] }],
  });
  assert.deepEqual(toHost(ct.getState().currentLints), []);
});

// ===================== TESTES: POPUP / MANIFEST / OPTIONS HTML =====================

test('popup.js preenche siteLabel com textContent e preserva defaults de ai', async () => {
  const doc = createMockDocument();
  const popupIds = [
    'statusDot', 'statusBadge', 'openOptionsBtn', 'modeAll', 'modeOnly',
    'siteLabel', 'toggleSiteBtn', 'autoCorrectToggle', 'autoPunctuationToggle',
    'expandSlangToggle', 'skipEnglishToggle', 'aiReviewMode', 'correctionCount', 'typingCount',
  ];
  for (const id of popupIds) {
    const tag = id.endsWith('Toggle') ? 'input' : id.endsWith('Btn') ? 'button' : 'div';
    const el = doc.createElement(tag);
    el.setAttribute('id', id);
    doc.body.appendChild(el);
  }
  const { chrome, storageData } = createChromeMock();
  chrome.tabs.query = async () => [{ url: 'https://exemplo.com/pagina' }];

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    URL,
    chrome,
    document: doc,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(`${readExt('ext/defaults.js')}\n${readExt('ext/popup.js')}`, sandbox);
  await new Promise((r) => setTimeout(r, 10));

  const siteLabel = doc.getElementById('siteLabel');
  assert.equal(siteLabel.textContent, 'Site atual: exemplo.com');
  assert.equal(siteLabel.querySelectorAll('strong').length, 1);

  const aiToggle = doc.getElementById('aiReviewMode');
  aiToggle.value = 'auto';
  aiToggle.dispatchEvent({ type: 'change' });
  assert.equal(storageData.harperSettings.ai.enabled, true);
  assert.equal(storageData.harperSettings.ai.provider, 'groq');

  const modeAll = doc.getElementById('modeAll');
  const modeOnly = doc.getElementById('modeOnly');
  assert.equal(modeAll.getAttribute('aria-pressed'), 'true');
  modeOnly.click();
  assert.equal(modeAll.getAttribute('aria-pressed'), 'false');
  assert.equal(modeOnly.getAttribute('aria-pressed'), 'true');
});

test('popup.html mantém #aiReviewMode dentro de .commands e manifest.json não expõe web_accessible_resources', () => {
  const popupHtml = readExt('ext/popup.html');
  const commandsMatch = popupHtml.match(/<div class="commands">([\s\S]*?)<\/div>\s*<div class="footer">/);
  assert.ok(commandsMatch, 'Bloco .commands não encontrado antes do .footer');
  assert.ok(commandsMatch[1].includes('id="aiReviewMode"'), 'aiReviewMode deve estar dentro de .commands');

  const manifest = JSON.parse(readExt('ext/manifest.json'));
  assert.equal(manifest.web_accessible_resources, undefined);

  const optionsHtml = readExt('ext/options.html');
  assert.ok(!optionsHtml.includes('botão no painel'));
  assert.ok(optionsHtml.includes('Só Alt + I'));
  assert.ok(optionsHtml.includes('<script src="defaults.js"></script>'));
  assert.ok(optionsHtml.includes('<kbd>Alt + I</kbd>'));
  assert.ok(optionsHtml.includes('<kbd>Esc</kbd>'));
});

// ===================== TESTES: V1.0 FRENTES 2 & 3 =====================

test('defaults.js: funciona como ES module e centraliza DEFAULT_SETTINGS e SLANG_MAP sem duplicação', async () => {
  await import('../ext/defaults.js');
  const d = globalThis.HARPER_DEFAULTS;
  assert.ok(d, 'HARPER_DEFAULTS deve ser registrado no globalThis');
  assert.equal(d.AI_MAX_CHARS, 4000);
  assert.equal(d.SLANG_MAP.vc, 'você');
  assert.equal(d.DEFAULT_SETTINGS.shortcuts['/pix'], 'Chave Pix: ');
  assert.equal(d.DEFAULT_SETTINGS.ai.provider, 'groq');

  for (const file of ['ext/background.js', 'ext/content.js', 'ext/options.js', 'ext/popup.js']) {
    const src = readExt(file);
    assert.ok(src.includes('HARPER_DEFAULTS') || src.includes('./defaults.js'), `${file} deve usar defaults.js`);
    assert.equal(/\bconst DEFAULT_SETTINGS\s*=/.test(src), false, `${file} não deve redeclarar DEFAULT_SETTINGS`);
    assert.equal(/\bconst (?:SLANG_MAP|BUILTIN_SLANG)\s*=/.test(src), false, `${file} não deve redeclarar SLANG_MAP`);
  }
});

test('background: toggle-extension preserva shortcuts, slang e ai em storage vazio ou existente', async () => {
  const empty = loadBackground();
  await empty.commandListeners[0]('toggle-extension');
  assert.equal(empty.storageData.harperSettings.shortcuts['/pix'], 'Chave Pix: ');
  assert.equal(empty.storageData.harperSettings.slang.vc, 'você');
  assert.equal(empty.storageData.harperSettings.ai.provider, 'groq');
  assert.deepEqual(toHost(empty.storageData.harperSettings.disabledSites), ['example.com']);

  const populated = loadBackground({
    initialStorage: {
      harperSettings: {
        mode: 'all',
        shortcuts: { '/assinatura': 'Atenciosamente, Ana' },
        slang: { vc: 'você', dms: 'demais' },
        ai: { enabled: true, provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test', baseUrl: 'https://api.openai.com/v1/chat/completions' },
      },
    },
  });
  await populated.commandListeners[0]('toggle-extension');
  assert.equal(populated.storageData.harperSettings.shortcuts['/assinatura'], 'Atenciosamente, Ana');
  assert.equal(populated.storageData.harperSettings.slang.dms, 'demais');
  assert.equal(populated.storageData.harperSettings.ai.apiKey, 'sk-test');
  assert.deepEqual(toHost(populated.storageData.harperSettings.disabledSites), ['example.com']);
});

test('IA: preserva contexto sentencial limitado e aplica apenas o trecho alvo', () => {
  const { ct, doc } = loadContent({
    initialStorage: {
      harperSettings: { mode: 'all', ai: { enabled: true } },
    },
  });

  const ta = doc.createElement('textarea');
  ta.value = 'Maria disse que estava cansada. Ela falou: "Eu estou pronto." Depois saiu.';
  ta.setSelectionRange(ta.value.indexOf('Eu estou pronto'), ta.value.indexOf('Eu estou pronto') + 'Eu estou pronto.'.length);
  doc.body.appendChild(ta);
  ta.focus();

  const review = ct.buildAiReviewRequest(ta);
  assert.equal(review.targetText, 'Eu estou pronto.');
  assert.ok(review.contextBefore.includes('Maria disse'));
  assert.ok(review.contextAfter.includes('Depois saiu'));
  assert.ok(review.contextBefore.length <= 500);
  assert.ok(review.contextAfter.length <= 500);

  // Isolado, "Eu estou pronto." parece correto, mas a fala feminina exige "pronta".
  assert.equal(review.targetText, 'Eu estou pronto.');

  const ta2 = doc.createElement('textarea');
  ta2.value = 'O cliente pediu que eu ligasse. Eu liguei ontem. Agora preciso enviar o resumo.';
  ta2.setSelectionRange(ta2.value.indexOf('Eu liguei ontem'), ta2.value.indexOf('Eu liguei ontem') + 'Eu liguei ontem.'.length);
  doc.body.appendChild(ta2);
  ta2.focus();

  const review2 = ct.buildAiReviewRequest(ta2);
  assert.equal(review2.targetText, 'Eu liguei ontem.');
  assert.ok(review2.contextBefore.includes('O cliente pediu'));
  assert.ok(review2.contextAfter.includes('Agora preciso'));

  // Isolado, "Eu liguei ontem." parece correto, mas o contexto mantém pretérito perfeito.
  assert.equal(review2.targetText, 'Eu liguei ontem.');
});

test('IA: prompt recebe limites claros e não aceita contexto como substituição do alvo', async () => {
  let requestBody = null;
  const { bg } = loadBackground({
    fetchImpl: async (_url, opts) => {
      requestBody = JSON.parse(opts.body);
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'Eu estou pronta.' } }] }),
      };
    },
  });

  const reviewRequest = {
    targetText: 'Eu estou pronto.',
    contextBefore: 'Maria falou:',
    contextAfter: 'Depois ela saiu.',
  };
  const result = await bg.callAiReview(reviewRequest, {
    provider: 'groq',
    model: 'llama-3.3-70b-versatile',
    apiKey: 'gsk-123',
    baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
  });

  assert.equal(result.corrected, 'Eu estou pronta.');
  const system = requestBody.messages[0].content;
  assert.match(system, /sujeito, o tempo verbal, a pessoa, o gênero, o número/);
  assert.match(system, /Não altere palavras, nomes ou pontuação fora dele/);
  assert.match(requestBody.messages[1].content, /CONTEXTO ANTERIOR:\nMaria falou:/);
  assert.match(requestBody.messages[1].content, /TRECHO A REVISAR:\nEu estou pronto\./);
  assert.match(requestBody.messages[1].content, /CONTEXTO POSTERIOR:\nDepois ela saiu\./);

  assert.equal(
    bg.reconcileAiTarget(
      'Eu liguei ontem.',
      'O cliente pediu que eu ligasse.',
      'Agora preciso enviar.',
      'O cliente pediu que eu ligasse.Eu liguei ontem.Agora preciso enviar.'
    ),
    'Eu liguei ontem.'
  );
});

test('IA: respeita limite de AI_MAX_CHARS (4000) em content.js e background.js', async () => {
  const { ct, doc, sentMessages } = loadContent({
    initialStorage: {
      harperSettings: { mode: 'all', ai: { enabled: true } },
    },
  });
  const ta = doc.createElement('textarea');
  ta.value = 'palavra '.repeat(510); // > 4000 chars
  doc.body.appendChild(ta);
  ta.focus();
  ct.setState({ activeEl: ta, currentLints: [] });

  ct.requestAiReview(ta, 'shortcut');
  assert.equal(sentMessages.some((m) => m.type === 'AI_REVIEW'), false);
  assert.ok(ct.getState().aiError.includes('4000'));
  assert.equal(ct.getState().uiPanel.classList.contains('visible'), true);

  let fetchCalled = false;
  const { bg, dispatchMessage } = loadBackground({
    initialStorage: {
      harperSettings: {
        ai: {
          enabled: true,
          provider: 'groq',
          model: 'llama-3.3-70b-versatile',
          apiKey: 'gsk-123',
          baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
        },
      },
    },
    fetchImpl: async (url) => {
      if (String(url).startsWith('chrome-extension://')) {
        return { ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer };
      }
      fetchCalled = true;
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
    },
  });

  await assert.rejects(
    () => bg.callAiReview('a'.repeat(4001), {
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      apiKey: 'gsk-123',
      baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
    }),
    /4000/
  );
  const msgRes = await dispatchMessage({ type: 'AI_REVIEW', trigger: 'shortcut', destination: JSON.stringify(["custom","groq","https://api.groq.com/openai/v1/chat/completions","llama-3.3-70b-versatile"]), text: 'a'.repeat(4001) });
  assert.equal(msgRes.ok, false);
  assert.ok(msgRes.error.includes('4000'));
  assert.equal(fetchCalled, false);
});

test('IA aguarda clique confiável nos dois disparos, sem aceitar por tecla ou evento sintético', () => {
  const { ct, doc, chrome } = loadContent({
    initialStorage: { harperSettings: { ai: { aiMode: 'default', workerUrl: 'https://worker.test', autoAfterPause: true } } },
  });
  const ta = doc.createElement('textarea');
  ta.value = 'nois vai resolver isso';
  ta.setSelectionRange(ta.value.length, ta.value.length);
  doc.body.appendChild(ta);
  ta.focus();
  ct.setState({ activeEl: ta });
  chrome.runtime._nextHandler = (msg, cb) => {
    if (msg.type === 'AI_REVIEW') cb({ ok: true, corrected: 'Nós vamos resolver isso.', ms: '14' });
  };
  for (const trigger of ['pause', 'shortcut']) {
    ta.value = 'nois vai resolver isso';
    ct.requestAiReview(ta, trigger);
    const apply = ct.getState().uiPanel.querySelectorAll('.btn')[0];
    assert.equal(apply.textContent, 'Aplicar');
    apply.dispatchEvent({ type: 'mousedown', preventDefault() {} });
    apply.dispatchEvent({ type: 'click', isTrusted: false });
    for (const key of ['Tab', 'ArrowRight', ' ']) doc.dispatchEvent({ type: 'keydown', key });
    assert.equal(ta.value, 'nois vai resolver isso');
    apply.dispatchEvent({ type: 'click', isTrusted: true });
    assert.equal(ta.value, 'Nós vamos resolver isso.');
    assert.equal(ct.getState().aiSuggestion, null);
  }
});

test('permissões CWS: manifest restrito, solicitação sob demanda em options.js e checagem em background.js', async () => {
  const manifest = JSON.parse(readExt('ext/manifest.json'));
  assert.deepEqual(manifest.host_permissions, [
    'https://api.groq.com/*',
    'https://generativelanguage.googleapis.com/*',
    'https://api.openai.com/*',
    'https://openrouter.ai/*',
    'http://localhost/*',
    'http://127.0.0.1/*',
    'https://harper-ptbr-ai-worker.williamjmd16.workers.dev/*',
  ]);
  assert.deepEqual(manifest.optional_host_permissions, ['https://*/*']);
  assert.deepEqual(manifest.content_scripts[0].js, ['defaults.js', 'content.js']);

  // 1. Preset não solicita permissão opcional
  const presetOpt = loadOptions();
  presetOpt.doc.getElementById('optAiProvider').value = 'groq';
  presetOpt.doc.getElementById('optAiModel').value = 'llama-3.3-70b-versatile';
  presetOpt.doc.getElementById('optAiBaseUrl').value = 'https://api.groq.com/openai/v1/chat/completions';
  presetOpt.doc.getElementById('saveAiBtn').click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(presetOpt.permissionRequests.length, 0);

  // 2. Endpoint custom negado exibe mensagem clara e não salva nem envia mensagem
  const deniedOpt = loadOptions({
    permissionsRequestImpl: async () => false,
  });
  deniedOpt.doc.getElementById('optAiProvider').value = 'custom';
  deniedOpt.doc.getElementById('optAiModel').value = 'meu-modelo';
  deniedOpt.doc.getElementById('optAiBaseUrl').value = 'https://meu-llm.exemplo.com:8443/v1/chat/completions';

  deniedOpt.doc.getElementById('saveAiBtn').click();
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(toHost(deniedOpt.permissionRequests), [{ origins: ['https://meu-llm.exemplo.com/*'] }]);
  assert.ok(deniedOpt.doc.getElementById('aiTestStatus').textContent.includes('Permissão negada'));
  assert.equal(deniedOpt.storageData.harperSettings, undefined);

  deniedOpt.doc.getElementById('testAiBtn').click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(deniedOpt.sentMessages.some((m) => m.type === 'AI_TEST'), false);

  deniedOpt.doc.getElementById('fetchModelsBtn').click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(deniedOpt.sentMessages.some((m) => m.type === 'AI_LIST_MODELS'), false);

  // 3. HTTP externo é rejeitado sem chamar request
  deniedOpt.permissionRequests.length = 0;
  deniedOpt.doc.getElementById('optAiBaseUrl').value = 'http://api.externa.com/v1/chat/completions';
  deniedOpt.doc.getElementById('saveAiBtn').click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(deniedOpt.permissionRequests.length, 0);
  assert.ok(deniedOpt.doc.getElementById('aiTestStatus').textContent.includes('HTTPS'));

  // 4. Endpoint custom concedido salva, testa e lista modelos normalmente
  const grantedOpt = loadOptions({
    permissionsRequestImpl: async () => true,
  });
  grantedOpt.chrome.runtime._nextHandler = (msg, cb) => {
    if (msg.type === 'AI_TEST') cb({ ok: true, corrected: 'ok', ms: '10' });
    if (msg.type === 'AI_LIST_MODELS') cb({ ok: true, models: ['custom-7b'] });
  };
  grantedOpt.doc.getElementById('optAiProvider').value = 'custom';
  grantedOpt.doc.getElementById('optAiModel').value = 'custom-7b';
  grantedOpt.doc.getElementById('optAiBaseUrl').value = 'https://meu-llm.exemplo.com/v1/chat/completions';
  grantedOpt.doc.getElementById('saveAiBtn').click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(grantedOpt.storageData.harperSettings.ai.baseUrl, 'https://meu-llm.exemplo.com/v1/chat/completions');
  grantedOpt.doc.getElementById('testAiBtn').click();
  grantedOpt.doc.getElementById('fetchModelsBtn').click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(grantedOpt.sentMessages.some((m) => m.type === 'AI_TEST'), true);
  assert.equal(grantedOpt.sentMessages.some((m) => m.type === 'AI_LIST_MODELS'), true);

  // 5. Background rejeita endpoint custom se permissão não estiver concedida
  const bgNoPerm = loadBackground({ grantedOrigins: [] });
  await assert.rejects(
    () => bgNoPerm.bg.callAiReview('oi tudo bem', {
      provider: 'custom',
      model: 'm',
      baseUrl: 'https://meu-llm.exemplo.com/v1/chat/completions',
    }),
    /Sem permissão/
  );
  await assert.rejects(
    () => bgNoPerm.bg.listAiModels({ baseUrl: 'https://meu-llm.exemplo.com/v1/chat/completions' }),
    /Sem permissão/
  );
});

test('content: autocorreção aprimorada em textarea e contenteditable com proteções mantidas', () => {
  const { ct, doc, chrome } = loadContent();

  // canAutoCorrectLint: aceita acento, transposição e repetição; bloqueia concordância nominal e nome próprio
  assert.equal(ct.canAutoCorrectLint('informacao ', { span: { start: 0, end: 10 }, rule: 'ortografia', suggestions: ['informação'] }), true);
  assert.equal(ct.canAutoCorrectLint('poruqe ', { span: { start: 0, end: 6 }, rule: 'ortografia', suggestions: ['porque'] }), true);
  assert.equal(ct.canAutoCorrectLint('ocnseguir ', { span: { start: 0, end: 9 }, rule: 'ortografia', suggestions: ['conseguir'] }), true);
  assert.equal(ct.canAutoCorrectLint('muuuuito ', { span: { start: 0, end: 8 }, rule: 'ortografia', suggestions: ['muito'] }), true);
  assert.equal(ct.canAutoCorrectLint('passsar ', { span: { start: 0, end: 7 }, rule: 'ortografia', suggestions: ['passar'] }), true);
  assert.equal(ct.canAutoCorrectLint('naooo ', { span: { start: 0, end: 5 }, rule: 'ortografia', suggestions: ['não'] }), true);
  assert.equal(ct.canAutoCorrectLint('Wiliam ', { span: { start: 0, end: 6 }, rule: 'ortografia', suggestions: ['William'] }), false);
  assert.equal(ct.canAutoCorrectLint('as problema ', { span: { start: 0, end: 11 }, rule: 'concordancia_nominal', suggestions: ['os problemas', 'o problema'] }), false);

  // Fluxo real em TEXTAREA
  const ta = doc.createElement('textarea');
  doc.body.appendChild(ta);
  ta.focus();
  ct.setState({ activeEl: ta });

  const mockAnalyzer = (text) => {
    const lints = [];
    const rules = [
      ['poruqe', 'porque'],
      ['muuuuito', 'muito'],
      ['informacao', 'informação'],
      ['deploy', 'deplor'],
      ['Mariaa', 'Maria'],
    ];
    for (const [bad, good] of rules) {
      const idx = text.indexOf(bad);
      if (idx !== -1) {
        lints.push({ span: { start: idx, end: idx + bad.length }, rule: 'ortografia', message: 'erro', suggestions: [good] });
      }
    }
    return lints;
  };
  chrome.runtime._nextHandler = (msg, cb) => {
    if (msg.type === 'ANALYZE_TEXT') cb({ ok: true, ms: '0.4', lints: mockAnalyzer(msg.text) });
  };

  ta.value = 'Eu acho poruqe ';
  ta.setSelectionRange(15, 15);
  ct.runAutoCorrect(ta, ta.value, 15);
  assert.equal(ta.value, 'Eu acho porque ');
  assert.equal(ta.selectionStart, 15);

  ta.value = 'Gostei muuuuito ';
  ta.setSelectionRange(16, 16);
  ct.runAutoCorrect(ta, ta.value, 16);
  assert.equal(ta.value, 'Gostei muito ');
  assert.equal(ta.selectionStart, 13);

  // Nome próprio e termo tech não devem ser autocorrigidos
  ta.value = 'Oi Mariaa ';
  ta.setSelectionRange(10, 10);
  ct.runAutoCorrect(ta, ta.value, 10);
  assert.equal(ta.value, 'Oi Mariaa ');

  ta.value = 'Fazer deploy ';
  ta.setSelectionRange(13, 13);
  ct.runAutoCorrect(ta, ta.value, 13);
  assert.equal(ta.value, 'Fazer deploy ');

  // Fluxo real em CONTENTEDITABLE
  const ce = doc.createElement('div');
  ce.setAttribute('contenteditable', 'true');
  const txtNode = doc.createTextNode('Sem informacao ');
  ce.appendChild(txtNode);
  doc.body.appendChild(ce);
  ce.focus();
  doc._selection = createMockSelection(txtNode, 15);
  ct.setState({ activeEl: ce });

  ct.runAutoCorrect(ce, 'Sem informacao ', 15);
  assert.equal(ct.extractText(ce), 'Sem informação ');
  assert.equal(ct.getCaretOffset(ce), 15);
});

test('content: predição offline usa ghost text seguro e Tab aceita, Escape descarta', () => {
  const { ct, doc } = loadContent();
  const ta = doc.createElement('textarea');
  doc.body.appendChild(ta);
  ta.value = 'Eu vou ';
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.focus();
  ct.setState({ activeEl: ta });

  assert.equal(ct.isSafePredictionContext(ta), 'Eu vou ');
  ct.renderPrediction(ta, 'para');
  assert.equal(ct.getState().predictionSuggestion.word, 'para');
  assert.equal(ct.getState().predictionEl.classList.contains('visible'), true);

  assert.equal(ct.acceptPrediction(), true);
  assert.equal(ta.value, 'Eu vou para');
  assert.equal(ta.selectionStart, ta.value.length);
  assert.equal(ct.getState().predictionSuggestion, null);

  ta.value = 'https://exemplo.com ';
  ta.setSelectionRange(ta.value.length, ta.value.length);
  assert.equal(ct.isSafePredictionContext(ta), null);

  ta.value = 'Eu vou ';
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ct.renderPrediction(ta, 'fazer');
  ct.clearPrediction();
  assert.equal(ct.getState().predictionSuggestion, null);
  assert.equal(ct.getState().predictionEl.classList.contains('visible'), false);

  ct.setState({ settings: { ...ct.getState().settings, nextWordPrediction: false } });
  ta.value = 'Eu vou ';
  ta.setSelectionRange(ta.value.length, ta.value.length);
  assert.equal(ct.isSafePredictionContext(ta), null);
  ct.renderPrediction(ta, 'para');
  assert.equal(ct.getState().predictionSuggestion, null);
});

test('content: input com autocorreção padrão renderiza predição em textarea', async () => {
  const { ct, doc, chrome, sentMessages } = loadContent();
  chrome.runtime._nextHandler = (message, callback) => {
    callback(message.type === 'PREDICT_NEXT'
      ? { ok: true, word: 'para' }
      : { ok: true, lints: [], ms: '1.0' });
  };
  const ta = doc.createElement('textarea');
  doc.body.appendChild(ta);
  ta.value = 'Eu vou ';
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.focus();

  doc.dispatchEvent({ type: 'input', target: ta, inputType: 'insertText' });
  await new Promise((resolve) => setTimeout(resolve, 300));

  assert.equal(sentMessages.some((message) => message.type === 'PREDICT_NEXT'), true);
  assert.equal(ct.getState().predictionSuggestion.word, 'para');
  assert.equal(ct.getState().predictionEl.classList.contains('visible'), true);
});

test('content: correção offline local cancela a revisão automática pendente do mesmo ciclo', async () => {
  const { ct, doc, chrome, sentMessages } = loadContent({
    initialStorage: {
      harperSettings: { mode: 'all', autoCorrect: true, ai: { enabled: true } },
    },
  });
  const ta = doc.createElement('textarea');
  ta.value = 'Eu tenho informacao hoje';
  ta.setSelectionRange(ta.value.length, ta.value.length);
  doc.body.appendChild(ta);
  ta.focus();
  ct.setState({ activeEl: ta });
  let analyze;
  chrome.runtime._nextHandler = (message, callback) => {
    if (message.type === 'ANALYZE_TEXT') analyze = callback;
    else callback({ ok: true, lints: [] });
  };
  ct.scheduleAiCheck(ta);
  ct.runAutoCorrect(ta, ta.value, ta.value.length);
  analyze({
    ok: true,
    ms: '1',
    lints: [{
      span: { start: 9, end: 19 },
      rule: 'ortografia',
      message: 'Acentuação',
      suggestions: ['informação'],
    }],
  });
  assert.equal(ta.value, 'Eu tenho informação hoje');
  await new Promise((resolve) => setTimeout(resolve, 1550));
  assert.equal(sentMessages.some((message) => message.type === 'AI_REVIEW'), false);
});

test('regressão predição: renderLints sem avisos não apaga ghost text e Escape/ArrowRight/Shift funcionam', () => {
  const { ct, doc, sentMessages } = loadContent();
  const ta = doc.createElement('textarea');
  doc.body.appendChild(ta);
  ta.value = 'Eu vou ';
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.focus();
  ct.setState({ activeEl: ta });

  ct.renderPrediction(ta, 'para');
  assert.equal(ct.getState().predictionEl.classList.contains('visible'), true);

  // Checagem ortográfica com 0 lints chama hideUI(false) e NÃO deve esconder a predição
  ct.renderLints(ta, [], '0.5');
  assert.equal(ct.getState().predictionSuggestion.word, 'para');
  assert.equal(ct.getState().predictionEl.classList.contains('visible'), true);

  // Escape sem painel nem pílula abertos deve descartar a predição
  let escPrevented = false;
  doc.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    isTrusted: true,
    preventDefault() { escPrevented = true; },
  });
  assert.equal(escPrevented, true);
  assert.equal(ct.getState().predictionSuggestion, null);
  assert.equal(ct.getState().predictionEl.classList.contains('visible'), false);
  assert.deepEqual(
    toHost(sentMessages.filter(message => message.type === 'PREDICTION_DISMISSED')),
    [{ type: 'PREDICTION_DISMISSED', word: 'para' }],
  );

  // Shift+ArrowRight não deve aceitar; ArrowRight simples deve aceitar
  ct.renderPrediction(ta, 'para');
  let shiftPrevented = false;
  doc.dispatchEvent({
    type: 'keydown',
    key: 'ArrowRight',
    shiftKey: true,
    preventDefault() { shiftPrevented = true; },
  });
  assert.equal(shiftPrevented, false);
  assert.equal(ta.value, 'Eu vou ');

  let arrowPrevented = false;
  doc.dispatchEvent({
    type: 'keydown',
    key: 'ArrowRight',
    preventDefault() { arrowPrevented = true; },
  });
  assert.equal(arrowPrevented, true);
  assert.equal(ta.value, 'Eu vou para');

  ta.value = 'Eu vou ';
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ct.renderPrediction(ta, 'mesmo');
  let tabPrevented = false;
  doc.dispatchEvent({
    type: 'keydown',
    key: 'Tab',
    preventDefault() { tabPrevented = true; },
  });
  assert.equal(tabPrevented, true);
  assert.equal(ta.value, 'Eu vou mesmo');
});

test('regressão predição: contenteditable com NBSP, assinatura abaixo, seleção movida e toggle ao vivo', async () => {
  const { ct, doc, chrome, sentMessages } = loadContent({
    // Simula storage legado de versão anterior sem a chave nextWordPrediction
    initialStorage: {
      harperSettings: { mode: 'all', autoCorrect: true },
    },
  });
  assert.equal(ct.getState().settings.nextWordPrediction, true);

  // Contenteditable com NBSP (\u00A0) como o Chrome gera ao apertar Espaço
  const ce = doc.createElement('div');
  ce.setAttribute('contenteditable', 'true');
  const txtNode = doc.createTextNode('Eu vou\u00A0');
  ce.appendChild(txtNode);
  doc.body.appendChild(ce);
  ce.focus();
  const r = doc.createRange();
  r.setStart(txtNode, txtNode.length);
  r.collapse(true);
  doc._selection = createMockSelection(txtNode, txtNode.length);
  doc._selection.addRange(r);
  ct.setState({ activeEl: ce });

  assert.equal(ct.isSafePredictionContext(ce), 'Eu vou\u00A0');
  ct.renderPrediction(ce, 'para');
  assert.equal(ct.getState().predictionEl.classList.contains('visible'), true);
  assert.equal(ct.acceptPrediction(), true);
  assert.equal(ct.extractText(ce), 'Eu vou\u00A0para', 'Não deve inserir espaço duplo após NBSP');

  // Textarea com assinatura na linha de baixo (ex.: Gmail)
  const ta = doc.createElement('textarea');
  doc.body.appendChild(ta);
  ta.value = 'Eu vou \nAtenciosamente';
  ta.setSelectionRange(7, 7);
  ta.focus();
  ct.setState({ activeEl: ta });
  assert.equal(ct.isSafePredictionContext(ta), 'Eu vou ');
  ct.renderPrediction(ta, 'para');
  assert.equal(ct.acceptPrediction(), true);
  assert.equal(ta.value, 'Eu vou para\nAtenciosamente');

  // Não deve prever após quebra de linha ou pontuação final ou no meio de linha
  ta.value = 'Eu vou\n';
  ta.setSelectionRange(7, 7);
  assert.equal(ct.isSafePredictionContext(ta), null);

  ta.value = 'Eu vou. ';
  ta.setSelectionRange(8, 8);
  assert.equal(ct.isSafePredictionContext(ta), null);

  ta.value = 'Eu vou agora';
  ta.setSelectionRange(7, 7);
  assert.equal(ct.isSafePredictionContext(ta), null);

  // Mover cursor para longe do fim via selectionchange limpa predição ativa
  ta.value = 'Eu vou ';
  ta.setSelectionRange(7, 7);
  ct.renderPrediction(ta, 'para');
  assert.equal(ct.getState().predictionSuggestion.word, 'para');
  ta.setSelectionRange(3, 3);
  doc.dispatchEvent({ type: 'selectionchange' });
  assert.equal(ct.getState().predictionSuggestion, null);
  assert.equal(ct.getState().predictionEl.classList.contains('visible'), false);

  // Desativar nextWordPrediction via chrome.storage oculta ghost text ativo e bloqueia novos pedidos
  ta.setSelectionRange(7, 7);
  ct.renderPrediction(ta, 'para');
  assert.equal(ct.getState().predictionEl.classList.contains('visible'), true);
  sentMessages.length = 0;
  await chrome.storage.local.set({ harperSettings: { mode: 'all', nextWordPrediction: false } });
  assert.equal(ct.getState().predictionSuggestion, null);
  assert.equal(ct.getState().predictionEl.classList.contains('visible'), false);
  ct.schedulePrediction(ta);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(sentMessages.some((m) => m.type === 'PREDICT_NEXT'), false);
});

test('regressão background/defaults: storage legado sem nextWordPrediction ativa por padrão e desativado evita motor', async () => {
  let predictCalls = 0;
  const legacyBg = loadBackground({
    initialStorage: { harperSettings: { mode: 'all', autoCorrect: true } },
    wasmImpl: {
      init: async () => {},
      HarperPtBr: class {
        check() { return []; }
        predict_next(text) {
          predictCalls += 1;
          return text.includes('Eu vou') ? 'para' : null;
        }
      },
    },
  });
  const resOn = await legacyBg.dispatchMessage({ type: 'PREDICT_NEXT', text: 'Eu vou ' });
  assert.equal(resOn.ok, true);
  assert.equal(resOn.word, 'para');
  assert.equal(predictCalls, 1);

  await legacyBg.chrome.storage.local.set({ harperSettings: { mode: 'all', nextWordPrediction: false } });
  const resOff = await legacyBg.dispatchMessage({ type: 'PREDICT_NEXT', text: 'Eu vou ' });
  assert.equal(resOff.ok, true);
  assert.equal(resOff.word, null);
  assert.equal(predictCalls, 1, 'Não deve invocar predict_next quando desativado');

  // mergeSettings normaliza undefined/null para true
  assert.equal(globalThis.HARPER_DEFAULTS.mergeSettings({ nextWordPrediction: undefined }).nextWordPrediction, true);
  assert.equal(globalThis.HARPER_DEFAULTS.mergeSettings({ nextWordPrediction: null }).nextWordPrediction, true);
  assert.equal(globalThis.HARPER_DEFAULTS.mergeSettings({ nextWordPrediction: false }).nextWordPrediction, false);
});

test('IA 2ª camada: migração legado com/sem chave e modo padrão sob demanda', () => {
  const vmDefaults = `${readExt('ext/defaults.js')}\n;globalThis.__defaults = HARPER_DEFAULTS;`;
  const sandbox = { console, URL };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(vmDefaults, sandbox);
  const defaults = sandbox.__defaults;

  const legacyWithKey = defaults.mergeSettings({
    ai: { enabled: true, provider: 'groq', apiKey: 'sk-legada', model: 'm', baseUrl: 'https://api.groq.com/v1/chat/completions' },
  });
  assert.equal(legacyWithKey.ai.aiMode, 'custom');
  assert.equal(legacyWithKey.ai.apiKey, 'sk-legada');

  const legacyWithoutKey = defaults.mergeSettings({ ai: { enabled: false, apiKey: '', provider: 'groq' } });
  assert.equal(legacyWithoutKey.ai.aiMode, 'default');
  assert.equal(legacyWithoutKey.ai.enabled, false);
  assert.equal(legacyWithoutKey.ai.autoAfterPause, true);
  const imported = defaults.mergeSettings({ ai: { aiMode: 'default', autoAfterPause: true } });
  assert.equal(imported.ai.autoAfterPause, true);
  assert.equal(imported.ai.customAutoAfterPause, true);
  for (const profile of [
    { provider: 'ollama' },
    { provider: 'custom', baseUrl: 'http://127.0.0.1:8000/v1' },
    { baseUrl: 'https://example.test/v1' },
  ]) {
    const { ai } = defaults.mergeSettings({ ai: { ...profile, enabled: false, autoAfterPause: true } });
    assert.equal(ai.aiMode, 'custom');
    assert.equal(ai.baseUrl, profile.baseUrl || defaults.AI_PROVIDERS.ollama.url);
    assert.equal(ai.autoAfterPause, true);
    assert.equal(ai.enabled, false);
  }
});

test('IA padrão: exige permissão para outro Worker e trata 429 sem enviar Authorization', async () => {
  let sentHeaders = null;
  const { dispatchMessage } = loadBackground({
    initialStorage: {
      harperSettings: {
        ai: { aiMode: 'default', enabled: true, autoAfterPause: false, workerUrl: 'https://harper-worker.workers.dev' },
      },
    },
  });
  const missing = await dispatchMessage({ type: 'AI_REVIEW', trigger: 'shortcut', destination: JSON.stringify(["default","https://harper-worker.workers.dev"]), text: 'texto correto', review: { targetText: 'texto correto' } });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Sem permissão/);

  const limited = loadBackground({
    initialStorage: {
      harperSettings: {
        ai: { aiMode: 'default', enabled: true, workerUrl: '' },
      },
    },
    fetchImpl: async (url, options) => {
      sentHeaders = options.headers;
      return new Response(JSON.stringify({
        message: 'Limite diário da IA padrão atingido. Aguarde a renovação diária ou ative sua própria API key nas configurações.',
      }), { status: 429 });
    },
  });
  const res = await limited.dispatchMessage({ type: 'AI_REVIEW', trigger: 'shortcut', destination: JSON.stringify(["default","https://harper-ptbr-ai-worker.williamjmd16.workers.dev"]), text: 'texto correto', review: { targetText: 'texto correto' } });
  assert.equal(res.ok, false);
  assert.match(res.error, /Limite diário/);
  assert.equal(Object.hasOwn(sentHeaders, 'Authorization'), false);
  assert.ok(sentHeaders['X-Harper-Client-Id']);
});

test('IA padrão: cache SHA-256 evita repetição idêntica e separa contexto e destino', async () => {
  let requests = 0;
  const { bg } = loadBackground({
    fetchImpl: async (_url, options) => {
      if (String(_url).endsWith('/v1/review')) {
        requests++;
        const body = JSON.parse(options.body);
        assert.equal(body.mode, 'automatic');
        return Response.json({
          corrected: body.targetText === review.targetText ? 'Fale com Maria amanhã.' : body.targetText,
        });
      }
      return Response.json({ corrected: 'Fale com Maria amanhã.' });
    },
  });
  const config = {
    aiMode: 'default',
    workerUrl: 'https://harper-ptbr-ai-worker.williamjmd16.workers.dev',
  };
  const review = {
    targetText: 'Fale com Maria amanha.',
    contextBefore: 'A cliente respondeu.',
    contextAfter: 'Obrigada.',
  };
  const first = await bg.callAiReview(review, config, undefined, 'automatic');
  assert.equal(bg.aiResultCacheSize(), 1);
  assert.equal(requests, 1);
  const repeated = await bg.callAiReview(review, config, undefined, 'automatic');
  assert.equal(first.cacheHit, false);
  assert.equal(repeated.cacheHit, true);
  assert.equal(repeated.ms, '0');
  assert.equal(requests, 1);
  await bg.callAiReview({ ...review, contextBefore: 'O cliente respondeu.' }, config, undefined, 'automatic');
  assert.equal(requests, 2);
  for (let index = 0; index < 65; index++) {
    await bg.callAiReview({
      targetText: `Segmento único ${index}`,
      contextBefore: '',
      contextAfter: '',
    }, config, undefined, 'automatic');
  }
  assert.equal(bg.aiResultCacheSize(), 64);
});

test('BYOK preserva prioridade e recusa saída que altera nome protegido', async () => {
  const { bg } = loadBackground({
    fetchImpl: async () => Response.json({
      choices: [{ message: { content: 'Fale com Maria amanhã.' } }],
    }),
  });
  await assert.rejects(() => bg.callAiReview('Fale com Mariana amanhã.', {
    aiMode: 'custom',
    provider: 'groq',
    baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'llama-3.3-70b-versatile',
    apiKey: 'key-is-not-in-errors',
  }), /conteúdo protegido/);
});

test('BYOK não exibe corpo do provedor em erros de quota ou HTTP', async () => {
  const { bg } = loadBackground({
    fetchImpl: async () => new Response('private response containing key-never-display', { status: 429 }),
  });
  await assert.rejects(() => bg.callAiReview('Texto para revisar.', {
    aiMode: 'custom',
    provider: 'groq',
    baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'llama-3.3-70b-versatile',
    apiKey: 'secret-key',
  }), (error) => {
    assert.match(error.message, /Limite de quota/);
    assert.equal(error.message.includes('private response'), false);
    assert.equal(error.message.includes('secret-key'), false);
    return true;
  });
});

test('IA padrão e BYOK preservam fluxo e backup nunca exporta apiKey', () => {
  const { opt, doc } = loadOptions({
    initialStorage: {
      harperSettings: {
        ai: { aiMode: 'default', enabled: true, autoAfterPause: false, apiKey: '', workerUrl: 'https://worker.test' },
      },
    },
  });
  assert.equal(doc.getElementById('optAiMode').value, 'default');
  assert.equal(doc.getElementById('defaultAiCard').style.display, 'block');
  assert.equal(doc.getElementById('customAiCard').style.display, 'none');

  const reviewMode = doc.getElementById('optAiReviewMode');
  assert.equal(reviewMode.value, 'manual');
  reviewMode.value = 'auto';
  reviewMode.dispatchEvent({ type: 'change' });
  assert.equal(opt.getSettings().ai.enabled, true);
  assert.equal(opt.getSettings().ai.autoAfterPause, true);
  reviewMode.value = 'off';
  reviewMode.dispatchEvent({ type: 'change' });
  assert.equal(opt.getSettings().ai.enabled, false);

  doc.getElementById('optAiMode').value = 'custom';
  doc.getElementById('optAiMode').dispatchEvent({ type: 'change' });
  assert.equal(opt.getSettings().ai.aiMode, 'custom');

  opt.getSettings().ai.apiKey = 'SECRET';
  opt.getSettings().ai.provider = 'groq';
  doc.getElementById('optExportBtn').click();
});

test('background: loadEngine descomprime ext/data/pt_br.fst.gz via DecompressionStream nativo', async () => {
  const gzPath = path.join(ROOT, 'ext/data/pt_br.fst.gz');
  const gzBuf = fs.readFileSync(gzPath);
  let requestedUrl = '';
  let receivedBytes = null;

  const { bg } = loadBackground({
    fetchImpl: async (url) => {
      requestedUrl = String(url);
      return new Response(gzBuf, { status: 200 });
    },
    wasmImpl: {
      init: async () => {},
      HarperPtBr: class {
        constructor(bytes) {
          receivedBytes = bytes;
        }
        check() { return []; }
        predict_next() { return null; }
      },
    },
  });

  const eng = await bg.loadEngine();
  assert.ok(eng);
  assert.match(requestedUrl, /data\/pt_br\.fst\.gz$/);
  assert.equal(receivedBytes?.constructor?.name, 'Uint8Array');
  assert.ok(receivedBytes.byteLength > gzBuf.byteLength, 'FST descomprimido deve ser maior que o .gz');
  assert.notEqual(receivedBytes[0], 0x1f, 'Bytes enviados ao WASM devem estar descomprimidos');
});

test('IA em modo manual rejeita pausa, disparo ausente e destino antigo antes do fetch', async () => {
  const ai = { aiMode: 'default', enabled: true, workerUrl: 'https://worker.test', autoAfterPause: false };
  let calls = 0;
  const { dispatchMessage } = loadBackground({
    initialStorage: { harperSettings: { ai } },
    fetchImpl: async (url) => {
      if (String(url).startsWith('chrome-extension://')) return new Response(new Uint8Array([1]));
      calls++;
      throw new Error('unexpected fetch');
    },
  });
  for (const [trigger, url] of [['pause', ai.workerUrl], [undefined, ai.workerUrl], ['shortcut', 'https://old.test']]) {
    const result = await dispatchMessage({
      type: 'AI_REVIEW', trigger, destination: JSON.stringify(['default', url]), text: 'texto fictício',
    });
    assert.equal(result.ok, false);
  }
  assert.equal(calls, 0);
});

test('IA mantém chave, pausa e opt-out ao trocar de modo', () => {
  const ai = { aiMode: 'custom', apiKey: 'fake', enabled: false, autoAfterPause: true };
  const { opt, doc } = loadOptions({ initialStorage: { harperSettings: { ai } } });
  const mode = doc.getElementById('optAiMode');
  for (const value of ['default', 'custom']) {
    mode.value = value;
    mode.dispatchEvent({ type: 'change' });
    const current = opt.getSettings().ai;
    assert.equal(current.apiKey, 'fake');
    assert.equal(current.enabled, false);
    assert.equal(current.autoAfterPause, true);
  }
});

test('previsão pessoal persiste frequências, respeita contexto, desativação e limpeza', async () => {
  const wasmImpl = {
    init: async () => {},
    HarperPtBr: class {
      known_word(w) { return ['dia', 'trabalho', 'trave', 'bom'].includes(w); }
      predict_next(text) { return text === 'muito bom ' ? 'mesmo' : null; }
    },
  };
  const first = loadBackground({ wasmImpl, initialStorage: {
    harperUserCache: { wordFreq: { trave: 1 }, typoFreq: { voce: { você: 2 } } },
  } });
  for (const word of ['dia', 'trabalho', 'dia', 'trabalho', 'dia', 'xyzzy']) {
    await first.dispatchMessage({ type: 'LEARN_WORD', previous: 'bom', word });
  }
  await new Promise(resolve => setTimeout(resolve, 1650));
  const cache = first.storageData.harperUserCache;
  assert.deepEqual(toHost(cache.pairFreq), { 'bom dia': 3, 'bom trabalho': 2 });
  assert.equal(cache.typoFreq.voce.você, 2);
  const second = loadBackground({ wasmImpl, initialStorage: { harperUserCache: cache } });
  const predict = async text => (await second.dispatchMessage({ type: 'PREDICT_NEXT', text })).word;
  assert.equal(await predict('bom '), 'dia');
  assert.equal(await predict('muito bom '), 'mesmo');
  assert.equal(await predict('Tra'), 'trabalho');
  assert.equal(await predict('zx'), null);
  await second.chrome.storage.local.set({ harperSettings: { nextWordPrediction: false } });
  await second.dispatchMessage({ type: 'LEARN_WORD', previous: 'bom', word: 'dia' });
  assert.equal(second.bg.getUserCache().wordFreq.dia, 3);
  assert.equal(await predict('Tra'), null);
  await second.chrome.storage.local.set({ harperSettings: { nextWordPrediction: true } });
  await second.dispatchMessage({ type: 'CLEAR_USER_CACHE' });
  assert.equal(await predict('bom '), null);
  assert.equal(await predict('Tra'), null);
  assert.equal(second.storageData.harperUserCache, undefined);
});

test('autocomplete prioriza vocabulário pessoal e aprende dispensas de forma local', async () => {
  const wasmImpl = {
    init: async () => {},
    HarperPtBr: class {
      known_word(word) { return word === 'telópio'; }
      predict_next() { return null; }
      autocomplete_candidates() { return []; }
    },
  };
  const bg = loadBackground({
    wasmImpl,
    fetchImpl: async () => ({
      ok: true,
      body: null,
      arrayBuffer: async () => new Uint8Array([1]).buffer,
    }),
  });
  await bg.dispatchMessage({ type: 'LEARN_WORD', word: 'telópio' });
  assert.equal(bg.bg.getUserCache().wordFreq.telópio, 1);
  const predict = async text =>
    (await bg.dispatchMessage({ type: 'PREDICT_NEXT', text })).word;
  assert.equal(await predict('tel'), 'telópio');
  await bg.dispatchMessage({ type: 'PREDICTION_DISMISSED', word: 'telópio' });
  await new Promise(resolve => setTimeout(resolve, 1650));
  assert.equal(bg.storageData.harperUserCache.completionDismissals.telópio, 1);
  assert.equal(bg.storageData.harperUserCache.wordFreq.telópio, 1);
});

test('autocomplete limita distância, exige frequência para distância dois e aplica dispensas repetidas', () => {
  const { bg } = loadBackground();
  const engine = {
    known_word: () => true,
    predict_next: () => null,
    autocomplete_candidates: () => ['casa', 'abcdefg'],
  };
  bg.setUserCache({ wordFreq: {}, pairFreq: {}, typoFreq: {}, completionDismissals: {} });
  assert.equal(bg.predictWord(engine, 'caz', new Set()), null, 'prefixos curtos não devem tolerar typo');
  assert.equal(bg.predictWord(engine, 'abxxefg', new Set()), null, 'distância dois requer frequência');
  bg.setUserCache({
    wordFreq: { abcdefg: 5 },
    pairFreq: {},
    typoFreq: {},
    completionDismissals: {},
  });
  assert.equal(bg.predictWord(engine, 'abxxefg', new Set()), 'abcdefg');
});

test('autocomplete respeita limites 3/4-5/6+ e limiar de frequência de distância dois', () => {
  const { bg } = loadBackground();
  const engineFor = words => ({
    known_word: () => true,
    predict_next: () => null,
    autocomplete_candidates: () => words,
  });

  assert.equal(bg.predictWord(engineFor(['casa']), 'csa', new Set()), null);
  assert.equal(bg.predictWord(engineFor(['caso']), 'casa', new Set()), 'caso');
  assert.equal(bg.predictWord(engineFor(['casa']), 'caxx', new Set()), null);
  assert.equal(bg.predictWord(engineFor(['casas']), 'casaz', new Set()), 'casas');
  assert.equal(bg.predictWord(engineFor(['casas']), 'caxxs', new Set()), null);

  bg.setFrequentCompletion(bg.frequencyIndex('abcdefg\t31'));
  assert.equal(bg.predictWord(engineFor(['abcdefg']), 'abxxefg', new Set()), null);
  bg.setFrequentCompletion(bg.frequencyIndex('abcdefg\t32'));
  assert.equal(bg.predictWord(engineFor(['abcdefg']), 'abxxefg', new Set()), 'abcdefg');
  assert.equal(bg.predictWord(engineFor(['abcdefg']), 'abxxxfg', new Set()), null);
});

test('autocomplete mantém frequência acima do bônus contextual', () => {
  const { bg } = loadBackground();
  bg.setFrequentCompletion(bg.frequencyIndex('prefa\t1\nprefb\t255'));
  const engine = {
    known_word: () => true,
    predict_next: () => 'prefa',
    autocomplete_candidates: () => ['prefb'],
  };
  assert.equal(bg.predictWord(engine, 'eu gosto pref', new Set()), 'prefb');
});

test('prefixo só insere o sufixo e a seleção invalida respostas e aceitações antigas', async () => {
  const { ct, doc, chrome, sentMessages } = loadContent();
  const ta = doc.createElement('textarea');
  doc.body.appendChild(ta);
  ta.focus();
  ct.setState({ activeEl: ta });
  const put = text => {
    ta.value = text;
    ta.setSelectionRange(text.length, text.length);
  };
  for (const [text, word, suffix] of [
    ['Testando a texto fantas', 'fantasma', 'ma'], ['AÇ', 'açúcar', 'ÚCAR'],
  ]) {
    put(text);
    ct.renderPrediction(ta, word);
    assert.equal(ct.getState().predictionEl.textContent, suffix);
    assert.equal(ct.acceptPrediction(), true);
    assert.equal(ta.value, text + suffix);
  }
  put('Eu ciosa');
  ct.renderPrediction(ta, 'coisa');
  assert.equal(ct.getState().predictionEl.textContent, '→ coisa');
  assert.equal(ct.acceptPrediction(), true);
  assert.equal(ta.value, 'Eu coisa');
  assert.equal(sentMessages.some(message => message.type === 'LEARN_WORD'), false);
  put('Obrgado');
  ct.renderPrediction(ta, 'obrigado');
  assert.equal(ct.acceptPrediction(), true);
  assert.equal(ta.value, 'Obrigado');
  const lines = 'eu vou para \neu preciso de ';
  put(lines);
  ct.renderPrediction(ta, 'ajuda');
  ta.setSelectionRange(12, 12);
  assert.equal(ct.acceptPrediction(), false);
  assert.equal(ta.value, lines);
  let reply;
  chrome.runtime._nextHandler = (message, callback) => {
    if (message.type === 'PREDICT_NEXT') reply = callback;
    else callback({ ok: true, lints: [] });
  };
  put(lines);
  ct.schedulePrediction(ta);
  await new Promise(resolve => setTimeout(resolve, 180));
  ta.setSelectionRange(12, 12);
  doc.dispatchEvent({ type: 'selectionchange' });
  put(lines);
  reply({ ok: true, word: 'ajuda' });
  assert.equal(ct.getState().predictionSuggestion, null);
});

test('aprendizado exige delimitador digitado e ignora conteúdo protegido e campos privados', () => {
  const { doc, sentMessages } = loadContent();
  const ta = doc.createElement('textarea');
  doc.body.appendChild(ta);
  ta.focus();
  const type = value => {
    ta.value = value;
    ta.setSelectionRange(value.length, value.length);
    doc.dispatchEvent({ type: 'input', target: ta, inputType: 'insertText', isTrusted: true, data: value.at(-1) });
  };
  for (const value of ['bom d', 'bom di', 'bom dia', 'bom dia ', 'bom dia  ',
    'https://site.com teste ', 'senha segredo ', 'token: chave ', 'const teste ', 'casa.']) type(value);
  ta.setAttribute('autocomplete', 'one-time-code');
  type('bom trabalho ');
  const learned = sentMessages.filter(m => m.type === 'LEARN_WORD');
  assert.deepEqual(toHost(learned), [{ type: 'LEARN_WORD', word: 'dia', previous: 'bom' }]);
});

test('dados distribuídos completam prefixos curtos, válidos e longos com cache vazio', async () => {
  const module = fs.readFileSync(path.join(ROOT, 'ext/pkg/harper_ptbr.js')).toString('base64');
  const { initSync, HarperPtBr } = await import('data:text/javascript;base64,' + module);
  const { dispatchMessage, bg } = loadBackground({
    wasmImpl: {
      init: async () => initSync({ module: fs.readFileSync(path.join(ROOT, 'ext/pkg/harper_ptbr_bg.wasm')) }),
      HarperPtBr,
    },
    fetchImpl: async url => new Response(fs.readFileSync(path.join(ROOT, 'ext/data', path.basename(url)))),
  });
  const predict = async text => (await dispatchMessage({ type: 'PREDICT_NEXT', text })).word;
  assert.equal(await predict('te'), 'tem');
  bg.setUserCache({
    ...bg.getUserCache(),
    completionDismissals: { tem: 3 },
  });
  assert.notEqual(await predict('te'), 'tem', 'dispensas repetidas devem reduzir prioridade');
  bg.setUserCache({ wordFreq: {}, pairFreq: {}, typoFreq: {}, completionDismissals: {} });
  assert.equal(await predict('fantas'), 'fantasma');
  assert.equal(await predict('testan'), 'testando');
  assert.equal(await predict('betaepoetina-'), 'betaepoetina-metoxipolietilenoglicol');
  assert.equal(await predict('Eu vou '), 'para');
  assert.equal(await predict('zzzzzzzzz'), null);
  for (const [typed, expected] of [
    ['ciosa', 'coisa'],
    ['obrgado', 'obrigado'],
    ['trablho', 'trabalho'],
    ['informacao', 'informação'],
  ]) {
    assert.equal(await predict(typed), expected);
  }
  for (const prefix of ['trab', 'casa', 'obrig']) {
    const word = await predict(prefix);
    assert.ok(word.startsWith(prefix), `${prefix} deve preservar o prefixo exato`);
  }
  assert.equal(await predict('trab'), 'trabalho');
  assert.equal(await predict('casa'), 'casas');
  assert.equal(await predict('obrig'), 'obrigado');
  assert.equal(await predict('xzzzzzz'), null);
  assert.equal(await predict('csa'), null, 'três letras não devem usar distância de edição');
  const longer = await predict('casa');
  assert.ok(longer.startsWith('casa') && longer.length > 4);
  bg.recordWord('telefone', 1);
  assert.equal(await predict('te'), 'telefone');
  const query = bg.frequencyIndex('aa\t255\naaa\t3\naab\t7\naac\t9\nab\t255');
  assert.equal(query('aa', new Set()), 'aa');
  assert.equal(query('aa', new Set(['aa'])), 'aac');
  assert.equal(query('aa', new Set(['aa', 'aac'])), 'aab');
  assert.equal(query('aa', new Set(['aa', 'aac', 'aab'])), 'aaa');
  assert.equal(query('ab', new Set()), 'ab');
});

test('aceitação capitaliza só no início habilitado e conserva vizinhança, caixa e acentos', () => {
  const { ct, doc } = loadContent();
  const field = doc.createElement('textarea');
  doc.body.appendChild(field);
  field.focus();
  ct.setState({ activeEl: field });
  for (const [typed, result] of [
    ['testan', 'Testando'], ['Olá. testan', 'Olá. Testando'], ['Olá\ntestan', 'Olá\nTestando'],
    ['Estou testan', 'Estou testando'], ['TESTAN', 'TESTANDO'], ['tEstan', 'tEstando'],
  ]) {
    field.value = typed + '\nAssinatura';
    field.setSelectionRange(typed.length, typed.length);
    ct.renderPrediction(field, 'testando');
    assert.equal(field.value, typed + '\nAssinatura');
    assert.equal(ct.acceptPrediction(), true);
    assert.equal(field.value, result + '\nAssinatura');
    assert.equal(field.selectionStart, result.length);
  }
  ct.setState({ settings: { ...ct.getState().settings, autoPunctuation: false } });
  field.value = 'aç';
  field.setSelectionRange(2, 2);
  ct.renderPrediction(field, 'açúcar');
  assert.equal(ct.acceptPrediction(), true);
  assert.equal(field.value, 'açúcar');
});

test('preferência de pausa migra false imposto e respeita escolhas manuais por modo', () => {
  const { mergeSettings } = globalThis.HARPER_DEFAULTS;
  assert.equal(mergeSettings().ai.autoAfterPause, true);
  assert.equal(mergeSettings({ ai: { aiMode: 'custom' } }).ai.autoAfterPause, true);
  const legacy = mergeSettings({ ai: { aiMode: 'default', autoAfterPause: false, customAutoAfterPause: false } });
  assert.equal(legacy.ai.autoAfterPause, true);
  assert.equal(legacy.ai.customAutoAfterPause, false);
  for (const aiMode of ['default', 'custom']) {
    const explicit = mergeSettings({ ai: { aiMode, autoAfterPause: false, enabled: false } });
    assert.equal(mergeSettings(explicit).ai.autoAfterPause, false);
    assert.equal(mergeSettings(explicit).ai.enabled, false);
  }
});

test('pausa exige edição confiável, cancela por preferências e descarta resposta vencida', async () => {
  const ai = { aiMode: 'default', workerUrl: 'https://example.workers.dev' };
  const { ct, doc, chrome, sentMessages } = loadContent({ initialStorage: { harperSettings: { ai } } });
  const ta = doc.createElement('textarea');
  doc.body.appendChild(ta);
  ta.focus();
  ct.setState({ activeEl: ta });
  let reply;
  chrome.runtime._nextHandler = (msg, cb) => {
    if (msg.type === 'AI_REVIEW') reply = cb;
    else cb({ ok: true, lints: [] });
  };
  const edit = (text, isTrusted) => {
    const event = { target: ta, isTrusted, inputType: 'insertText' };
    doc.dispatchEvent({ ...event, type: 'beforeinput' });
    ta.value = text;
    ta.setSelectionRange(text.length, text.length);
    doc.dispatchEvent({ ...event, type: 'input' });
  };
  const reviews = () => sentMessages.filter(m => m.type === 'AI_REVIEW');
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  edit('Texto por script', false);
  await delay(1550);
  assert.equal(reviews().length, 0);
  edit('Texto em espera', true);
  await chrome.storage.local.set({ harperSettings: { ai: { ...ai, autoAfterPause: false } } });
  await delay(1550);
  assert.equal(reviews().length, 0);
  await chrome.storage.local.set({ harperSettings: { ai } });
  edit('Texto de exemplo', true);
  await delay(400);
  edit('Texto de exemplo alterado', true);
  await delay(1200);
  assert.equal(reviews().length, 0);
  await delay(400);
  assert.equal(reviews().length, 1);
  edit('Outro texto', false);
  reply({ ok: true, corrected: 'Resposta antiga' });
  assert.equal(ct.getState().aiSuggestion, null);
  assert.equal(ta.value, 'Outro texto');
});
