import init, { HarperPtBr } from './pkg/harper_ptbr.js';

const CACHE_STORAGE_KEY = 'harperUserCache';
const MAX_WORDS = 2500;
const KEEP_WORDS = 2000;
const MAX_TYPOS = 1000;
const KEEP_TYPOS = 800;

let engine = null;
let initPromise = null;
let cacheLoaded = false;
let cachePromise = null;
let saveTimer = null;

let userCache = {
  wordFreq: {},
  typoFreq: {},
};

async function loadUserCache() {
  if (cacheLoaded) return userCache;
  if (cachePromise) return cachePromise;

  cachePromise = (async () => {
    try {
      const res = await chrome.storage.local.get([CACHE_STORAGE_KEY]);
      if (res?.[CACHE_STORAGE_KEY]) {
        userCache = {
          wordFreq: res[CACHE_STORAGE_KEY].wordFreq || {},
          typoFreq: res[CACHE_STORAGE_KEY].typoFreq || {},
        };
      }
    } catch (err) {
      console.warn('[Harper PT-BR] Falha ao carregar cache pessoal:', err);
    }
    cacheLoaded = true;
    return userCache;
  })();

  return cachePromise;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[CACHE_STORAGE_KEY]) return;
  const next = changes[CACHE_STORAGE_KEY].newValue;
  userCache = next
    ? { wordFreq: next.wordFreq || {}, typoFreq: next.typoFreq || {} }
    : { wordFreq: {}, typoFreq: {} };
  cacheLoaded = true;
});

function pruneCache() {
  const words = Object.entries(userCache.wordFreq);
  if (words.length > MAX_WORDS) {
    words.sort((a, b) => b[1] - a[1]);
    userCache.wordFreq = Object.fromEntries(words.slice(0, KEEP_WORDS));
  }

  const typos = Object.entries(userCache.typoFreq);
  if (typos.length > MAX_TYPOS) {
    typos.sort((a, b) => {
      const maxA = Math.max(0, ...Object.values(a[1]));
      const maxB = Math.max(0, ...Object.values(b[1]));
      return maxB - maxA;
    });
    userCache.typoFreq = Object.fromEntries(typos.slice(0, KEEP_TYPOS));
  }
}

function scheduleSaveCache() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    pruneCache();
    chrome.storage.local.set({ [CACHE_STORAGE_KEY]: userCache }).catch(() => {});
  }, 1500);
}

function recordWord(word, weight = 1) {
  const lower = String(word || '').trim().toLowerCase();
  if (lower.length < 2) return;
  userCache.wordFreq[lower] = (userCache.wordFreq[lower] || 0) + weight;
  scheduleSaveCache();
}

function recordCorrection(original, correction, weight = 1) {
  const origLower = String(original || '').trim().toLowerCase();
  const corrLower = String(correction || '').trim().toLowerCase();
  if (origLower.length < 2 || corrLower.length < 2 || origLower === corrLower) return;

  if (!userCache.typoFreq[origLower]) {
    userCache.typoFreq[origLower] = {};
  }
  userCache.typoFreq[origLower][corrLower] =
    (userCache.typoFreq[origLower][corrLower] || 0) + weight;

  userCache.wordFreq[corrLower] = (userCache.wordFreq[corrLower] || 0) + weight;
  scheduleSaveCache();
}

function undoCorrection(original, correction) {
  const origLower = String(original || '').trim().toLowerCase();
  const corrLower = String(correction || '').trim().toLowerCase();
  if (!origLower || !corrLower) return;

  const entry = userCache.typoFreq[origLower];
  if (entry && entry[corrLower]) {
    entry[corrLower] -= 1;
    if (entry[corrLower] <= 0) {
      delete entry[corrLower];
    }
    if (Object.keys(entry).length === 0) {
      delete userCache.typoFreq[origLower];
    }
    scheduleSaveCache();
  }
}

function applyCasing(original, replacement, referenceSuggestion) {
  if (
    original.length > 1 &&
    original === original.toUpperCase() &&
    original !== original.toLowerCase()
  ) {
    return replacement.toUpperCase();
  }
  const origCap =
    original.length > 0 &&
    original[0] === original[0].toUpperCase() &&
    original[0] !== original[0].toLowerCase();
  const refCap =
    referenceSuggestion &&
    referenceSuggestion.length > 0 &&
    referenceSuggestion[0] === referenceSuggestion[0].toUpperCase() &&
    referenceSuggestion[0] !== referenceSuggestion[0].toLowerCase();

  if (origCap || refCap) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

function prioritizeLints(text, lints) {
  if (!Array.isArray(lints) || lints.length === 0) return lints;

  return lints.map((lint) => {
    if (lint.rule !== 'ortografia') return lint;

    const original = text.slice(lint.span.start, lint.span.end);
    const origLower = original.trim().toLowerCase();
    const learnedMap = userCache.typoFreq[origLower] || {};
    const baseSuggestions = Array.isArray(lint.suggestions) ? lint.suggestions : [];
    const refSuggestion = baseSuggestions[0] || '';

    const pool = new Map();

    baseSuggestions.forEach((s, idx) => {
      const lower = s.toLowerCase();
      if (!pool.has(lower)) {
        pool.set(lower, { lower, origIdx: idx });
      }
    });

    for (const [corrLower, count] of Object.entries(learnedMap)) {
      if (count > 0 && !pool.has(corrLower)) {
        pool.set(corrLower, { lower: corrLower, origIdx: 999 });
      }
    }

    const ranked = Array.from(pool.values())
      .sort((a, b) => {
        const typoDiff = (learnedMap[b.lower] || 0) - (learnedMap[a.lower] || 0);
        if (typoDiff !== 0) return typoDiff;

        const freqDiff = (userCache.wordFreq[b.lower] || 0) - (userCache.wordFreq[a.lower] || 0);
        if (freqDiff !== 0) return freqDiff;

        return a.origIdx - b.origIdx;
      })
      .slice(0, 3)
      .map((item) => applyCasing(original, item.lower, refSuggestion));

    return { ...lint, suggestions: ranked };
  });
}

async function loadEngine() {
  if (engine) return engine;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    await init();
    const res = await fetch(chrome.runtime.getURL('data/pt_br.fst'));
    const bytes = new Uint8Array(await res.arrayBuffer());
    engine = new HarperPtBr(bytes);
    console.log('[Harper PT-BR] Motor WASM + FST pronto.');
    return engine;
  })();

  return initPromise;
}

Promise.all([loadEngine(), loadUserCache()]).catch((err) =>
  console.error('[Harper PT-BR]', err)
);

chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== 'toggle-extension') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url) return;

  let host = '';
  try {
    const u = new URL(tab.url);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      host = u.hostname.toLowerCase();
    }
  } catch (_) {}
  if (!host) return;

  const defaults = { mode: 'all', autoCorrect: true, disabledSites: [], enabledSites: [] };
  const res = await chrome.storage.local.get(['harperSettings']);
  const s = { ...defaults, ...(res?.harperSettings || {}) };

  if (s.mode === 'only') {
    s.enabledSites = s.enabledSites.includes(host)
      ? s.enabledSites.filter((h) => h !== host)
      : [...s.enabledSites, host];
  } else {
    s.disabledSites = s.disabledSites.includes(host)
      ? s.disabledSites.filter((h) => h !== host)
      : [...s.disabledSites, host];
  }

  await chrome.storage.local.set({ harperSettings: s });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'WARMUP') {
    Promise.all([loadEngine(), loadUserCache()])
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'ANALYZE_TEXT') {
    Promise.all([loadEngine(), loadUserCache()])
      .then(([inst]) => {
        const t0 = performance.now();
        const rawLints = inst.check(message.text);

        if (message.completedWord) {
          const target = message.completedWord.toLowerCase();
          const isFlagged = rawLints.some((l) => {
            const w = message.text.slice(l.span.start, l.span.end).trim().toLowerCase();
            return w === target;
          });
          if (!isFlagged) {
            recordWord(target, 1);
          }
        }

        const lints = prioritizeLints(message.text, rawLints);
        const ms = (performance.now() - t0).toFixed(1);
        sendResponse({ ok: true, lints, ms });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'LEARN_CORRECTION') {
    loadUserCache().then(() => {
      if (message.rule === 'ortografia') {
        recordCorrection(message.original, message.correction, message.weight || 1);
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.type === 'UNDO_CORRECTION') {
    loadUserCache().then(() => {
      for (const fix of message.fixes || []) {
        if (fix.rule === 'ortografia') {
          undoCorrection(fix.original, fix.correction);
        }
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.type === 'CLEAR_USER_CACHE') {
    clearTimeout(saveTimer);
    userCache = { wordFreq: {}, typoFreq: {} };
    cacheLoaded = true;
    chrome.storage.local.remove([CACHE_STORAGE_KEY]).then(() => sendResponse({ ok: true }));
    return true;
  }
});
const AI_SYSTEM_PROMPT = `Você é um revisor de português brasileiro para mensagens de chat e atendimento.
Corrija ortografia, acentuação, pontuação, crase, regência e concordância.
Regras obrigatórias:
- Preserve o sentido, o tom original, nomes próprios, números, links e quebras de linha.
- Não reescreva frases que já estejam corretas e não deixe o texto artificial.
- Responda APENAS com o texto final revisado, sem aspas, sem explicações e sem markdown.
- Preserve termos técnicos, siglas e palavras em inglês usadas no cotidiano em português (ex.: logs, bug, deploy, ticket, print, cache, link, backup, login).`;

async function callAiReview(text, aiConfig) {
  const cfg = aiConfig || {};
  const url = String(cfg.baseUrl || '').trim();
  const model = String(cfg.model || '').trim();
  const apiKey = String(cfg.apiKey || '').trim();

  if (!url || !model) {
    throw new Error('Configure o endpoint e o modelo nas opções.');
  }
  if (cfg.provider !== 'ollama' && cfg.provider !== 'custom' && !apiKey) {
    throw new Error('Informe a API Key nas configurações.');
  }

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (cfg.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://harper-ptbr.local';
    headers['X-Title'] = 'Harper PT-BR';
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  const t0 = performance.now();

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          { role: 'system', content: AI_SYSTEM_PROMPT },
          { role: 'user', content: text },
        ],
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 160) || res.statusText}`);
    }

    const data = await res.json();
    const corrected = String(data?.choices?.[0]?.message?.content || '').trim();
    if (!corrected) throw new Error('Resposta vazia do modelo.');

    return {
      ok: true,
      corrected,
      changed: corrected !== text.trim(),
      ms: (performance.now() - t0).toFixed(0),
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function listAiModels(aiConfig) {
  const cfg = aiConfig || {};
  const rawUrl = String(cfg.baseUrl || '').trim();
  const apiKey = String(cfg.apiKey || '').trim();
  if (!rawUrl) throw new Error('Informe o endpoint primeiro.');

  const modelsUrl = rawUrl.replace(/\/chat\/completions\/?$/i, '/models');
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const res = await fetch(modelsUrl, { headers });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${errText.slice(0, 140) || res.statusText}`);
  }

  const data = await res.json();
  const list = Array.isArray(data?.data) ? data.data : [];
  const allIds = list
    .filter((m) => m && m.id && m.active !== false)
    .map((m) => String(m.id))
    .sort();

  const chatIds = allIds.filter((id) => !/(whisper|tts|speech|embed|moderation|guard)/i.test(id));
  return { ok: true, models: chatIds.length ? chatIds : allIds };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'AI_TEST') {
    callAiReview('nois vai implementar isso hj mas nao deu tempo', msg.aiConfig)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg?.type === 'AI_REVIEW') {
    chrome.storage.local.get(['harperSettings'], (res) => {
      const ai = res?.harperSettings?.ai;
      if (!ai?.enabled) {
        sendResponse({ ok: false, error: 'Camada de IA desativada.' });
        return;
      }
      callAiReview(msg.text, ai)
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
    });
    return true;
  }

  if (msg?.type === 'AI_LIST_MODELS') {
    listAiModels(msg.aiConfig)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
});