import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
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
      return {
        setStart() {},
        setEnd() {},
        collapse() {},
        deleteContents() {},
        insertNode() {},
        getClientRects() { return []; },
        getBoundingClientRect() { return { top: 100, left: 100, bottom: 120, right: 200, width: 10, height: 18 }; },
      };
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

function createChromeMock(initialStorage = {}) {
  const storageData = { ...initialStorage };
  const storageListeners = [];
  const messageListeners = [];
  const commandListeners = [];
  const sentMessages = [];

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

  return { chrome, storageData, storageListeners, messageListeners, commandListeners, sentMessages };
}

// ---------- Loaders para os módulos da extensão ----------

function loadBackground({ fetchImpl, wasmImpl, initialStorage = {} } = {}) {
  const { chrome, storageData, messageListeners, commandListeners } = createChromeMock(initialStorage);

  let code = readExt('ext/background.js');
  code = code.replace(/import\s+'\.\/defaults\.js';\s*/, '');
  code = code.replace(
    /import init,\s*\{\s*HarperPtBr\s*\}\s*from\s*'\.\/pkg\/harper_ptbr\.js';/,
    'const { init, HarperPtBr } = globalThis.__wasmMock;'
  );
  code = `${readExt('ext/defaults.js')}\n${code}`;
  code += `\n;globalThis.__bg = {
    recordWord, recordCorrection, undoCorrection, applyCasing, prioritizeLints,
    loadEngine, loadUserCache, listAiModels, callAiReview, sanitizeUserCache,
    getUserCache: () => userCache,
    setUserCache: (v) => { userCache = v; },
    resetEngineForTest: () => { engine = null; initPromise = null; }
  };`;

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    performance,
    chrome,
    fetch: fetchImpl || (async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer })),
    __wasmMock: wasmImpl || {
      init: async () => {},
      HarperPtBr: class {
        check() { return []; }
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

  return { bg: sandbox.__bg, chrome, storageData, dispatchMessage, commandListeners, messageListeners };
}

function loadContent({ hostname = 'chat.exemplo.com', initialStorage = {} } = {}) {
  const doc = createMockDocument();
  const { chrome, storageData, storageListeners, sentMessages } = createChromeMock(initialStorage);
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
    getContentEditableData, getCaretOffset, resolveEditableTarget, requestAiReview,
    scheduleCheck, renderLints, hideUI,
    getState: () => ({
      activeEl, currentLints, aiSuggestion, aiLoading, aiError, settings,
      uiPanel, uiPill, isMinimized
    }),
    setState: (patch) => {
      if ('activeEl' in patch) activeEl = patch.activeEl;
      if ('currentLints' in patch) currentLints = patch.currentLints;
      if ('aiSuggestion' in patch) aiSuggestion = patch.aiSuggestion;
      if ('aiLoading' in patch) aiLoading = patch.aiLoading;
      if ('aiError' in patch) aiError = patch.aiError;
      if ('isMinimized' in patch) isMinimized = patch.isMinimized;
      if ('settings' in patch) settings = patch.settings;
    }
  };`;

  vm.runInNewContext(code, sandbox);
  return { ct: sandbox.__ct, doc, chrome, storageData, storageListeners, sentMessages };
}

function loadOptions({ initialStorage = {} } = {}) {
  const doc = createMockDocument();
  const { chrome, storageData } = createChromeMock(initialStorage);

  // Cria elementos mínimos esperados por options.js
  const ids = [
    'saveToast', 'pageTitle', 'pageDesc', 'optAutoCorrect', 'optAutoPunctuation',
    'optExpandSlang', 'optSkipEnglish', 'optModeAll', 'optModeOnly', 'sitesCardTitle',
    'sitesCardSub', 'navSitesCount', 'sitesChipGrid', 'siteDomainInput', 'addSiteBtn',
    'navShortcutsCount', 'shortcutsTable', 'newShortcutKey', 'newShortcutVal',
    'saveShortcutBtn', 'slangGrid', 'newSlangKey', 'newSlangVal', 'addSlangBtn',
    'resetSlangBtn', 'statWords', 'statTypos', 'statIgnored', 'navCacheCount',
    'learnedTyposList', 'topWordsList', 'wipeCacheBtn', 'ignoredChipsGrid',
    'newIgnoredInput', 'addIgnoredBtn', 'optAiEnabled', 'optAiAutoPause',
    'optAiProvider', 'optAiModel', 'optAiKey', 'optAiBaseUrl', 'aiKeyHint',
    'navAiStatus', 'toggleAiKeyBtn', 'saveAiBtn', 'testAiBtn', 'aiTestStatus',
    'fetchModelsBtn', 'aiModelsPicker', 'testerInput', 'testerMeta', 'testerResults',
    'optExportBtn', 'optImportBtn', 'optImportFile', 'resetSettingsBtn',
  ];
  for (const id of ids) {
    const tag = id.includes('Input') && !id.includes('tester') ? 'input'
      : id === 'testerInput' ? 'textarea'
      : id === 'optAiProvider' || id === 'aiModelsPicker' ? 'select'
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

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    confirm: () => true,
    Blob: MockBlob,
    URL: {
      createObjectURL: () => 'blob:mock-url',
      revokeObjectURL: () => {},
    },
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
  return { opt: sandbox.__opt, doc, chrome, storageData, createdBlobs, downloads };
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

test('background: mensagens inválidas e CLEAR_USER_CACHE não quebram', async () => {
  const { dispatchMessage, messageListeners } = loadBackground();
  assert.equal(messageListeners[0](null, {}, () => {}), undefined);
  const res = await dispatchMessage({ type: 'CLEAR_USER_CACHE' });
  assert.equal(res.ok, true);
});

// ===================== TESTES: OPTIONS.JS =====================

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
    preventDefault() { prevented = true; },
  });

  assert.equal(prevented, true);
  assert.ok(sentMessages.some((m) => m.type === 'AI_REVIEW'));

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

  ct.requestAiReview(ta, { forceExpand: true });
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

test('content: autoApply limpa lints antigos e scheduleCheck ignora resposta obsoleta', async () => {
  const { ct, doc, chrome } = loadContent({
    initialStorage: {
      harperSettings: { mode: 'all', ai: { enabled: true } },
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

  ct.requestAiReview(ta, { autoApply: true });
  assert.equal(ta.value, 'Texto novo revisado');
  assert.deepEqual(toHost(ct.getState().currentLints), []);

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
    'expandSlangToggle', 'skipEnglishToggle', 'aiEnabledToggle',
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

  const aiToggle = doc.getElementById('aiEnabledToggle');
  aiToggle.checked = true;
  aiToggle.dispatchEvent({ type: 'change' });
  assert.equal(storageData.harperSettings.ai.enabled, true);
  assert.equal(storageData.harperSettings.ai.provider, 'groq');
});

test('popup.html mantém #aiEnabledToggle dentro de .commands e manifest.json não expõe web_accessible_resources', () => {
  const popupHtml = readExt('ext/popup.html');
  const commandsMatch = popupHtml.match(/<div class="commands">([\s\S]*?)<\/div>\s*<div class="footer">/);
  assert.ok(commandsMatch, 'Bloco .commands não encontrado antes do .footer');
  assert.ok(commandsMatch[1].includes('id="aiEnabledToggle"'), 'aiEnabledToggle deve estar dentro de .commands');

  const manifest = JSON.parse(readExt('ext/manifest.json'));
  assert.equal(manifest.web_accessible_resources, undefined);

  const optionsHtml = readExt('ext/options.html');
  assert.ok(!optionsHtml.includes('botão no painel'));
  assert.ok(optionsHtml.includes('2+ palavras'));
});
