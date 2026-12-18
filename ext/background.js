import './defaults.js';
import init, { HarperPtBr } from './pkg/harper_ptbr.js';

const {
  FORBIDDEN_KEYS,
  AI_MAX_CHARS,
  AI_CONTEXT_BEFORE_CHARS,
  AI_CONTEXT_AFTER_CHARS,
  mergeSettings, permitsReview,
  getOriginPermissionInfo,
  DEFAULT_AI_WORKER_URL,
} = globalThis.HARPER_DEFAULTS;
const CACHE_STORAGE_KEY = 'harperUserCache';
const MAX_WORDS = 2500;
const KEEP_WORDS = 2000;
const MAX_TYPOS = 1000;
const KEEP_TYPOS = 800;
const MAX_DISMISSED_COMPLETIONS = 500;
const KEEP_DISMISSED_COMPLETIONS = 400;
const MAX_AUTOCOMPLETE_CANDIDATES = 256;
const MIN_FREQUENCY_FOR_DISTANCE_TWO = 32;
const AUTOCOMPLETE_SCORE_MATCH_CLASS = 1000;
const AUTOCOMPLETE_SCORE_PERSONAL_USE = 7000;
const AUTOCOMPLETE_SCORE_CORPUS_FREQUENCY = 50;
const AUTOCOMPLETE_SCORE_PERSONAL_PAIR = 4000;
const AUTOCOMPLETE_SCORE_CONTEXT = 25;
const AUTOCOMPLETE_SCORE_PRODUCT_PREFERENCE = 10000;
const AUTOCOMPLETE_SCORE_DISMISSAL = 4000;
const AUTOCOMPLETE_SCORE_DISTANCE = 2000;
const AUTOCOMPLETE_SCORE_LENGTH_DIFFERENCE = 120;
const COMPLETION_KEYBOARD_NEIGHBORS = Object.freeze({
  q: 'wa', w: 'qesa', e: 'wrsd', r: 'etdf', t: 'ryfg', y: 'tugh', u: 'yihj',
  i: 'uojk', o: 'ipkl', p: 'ol', a: 'qwsz', s: 'weadxz', d: 'ersfxc',
  f: 'rtdgcv', g: 'tyfhvb', h: 'yugjbn', j: 'uihknm', k: 'iojlm', l: 'opk',
  z: 'asx', x: 'sdzc', c: 'dfxv', v: 'fgcb', b: 'ghvn', n: 'hjbm', m: 'jkn',
});
const AI_TIMEOUT_MS = 12000;
const HARPER_CLIENT_ID_KEY = 'harperAnonymousClientId';

let engine = null;
let initPromise = null;
let cacheLoaded = false;
let cachePromise = null;
let saveTimer = null;

function createEmptyCache() {
  return {
    wordFreq: Object.create(null),
    pairFreq: Object.create(null),
    typoFreq: Object.create(null),
    completionDismissals: Object.create(null),
  };
}

function fromEntriesNullProto(entries) {
  const out = Object.create(null);
  for (const [k, v] of entries) {
    if (!FORBIDDEN_KEYS.has(k)) out[k] = v;
  }
  return out;
}

function sanitizeFreqMap(raw) {
  const out = Object.create(null);
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(raw)) {
    const clean = String(key).trim().toLowerCase();
    const val = raw[key];
    if (clean.length >= 2 && !FORBIDDEN_KEYS.has(clean) && typeof val === 'number' && Number.isFinite(val) && val > 0) {
      out[clean] = (Object.hasOwn(out, clean) ? out[clean] : 0) + val;
    }
  }
  return out;
}

function sanitizeTypoFreq(raw) {
  const out = Object.create(null);
  if (!raw || typeof raw !== 'object') return out;
  for (const origKey of Object.keys(raw)) {
    const orig = String(origKey).trim().toLowerCase();
    const inner = raw[origKey];
    if (orig.length < 2 || FORBIDDEN_KEYS.has(orig) || !inner || typeof inner !== 'object') continue;
    const cleanInner = sanitizeFreqMap(inner);
    if (Object.keys(cleanInner).length > 0) {
      out[orig] = cleanInner;
    }
  }
  return out;
}

function sanitizeUserCache(raw) {
  return {
    wordFreq: sanitizeFreqMap(raw?.wordFreq),
    pairFreq: globalThis.HARPER_DEFAULTS.sanitizePairs(raw?.pairFreq),
    typoFreq: sanitizeTypoFreq(raw?.typoFreq),
    completionDismissals: sanitizeFreqMap(raw?.completionDismissals),
  };
}

let userCache = createEmptyCache();

async function loadUserCache() {
  if (cacheLoaded) return userCache;
  if (cachePromise) return cachePromise;

  cachePromise = (async () => {
    try {
      const res = await chrome.storage.local.get([CACHE_STORAGE_KEY]);
      if (res?.[CACHE_STORAGE_KEY]) {
        userCache = sanitizeUserCache(res[CACHE_STORAGE_KEY]);
      }
      cacheLoaded = true;
      return userCache;
    } catch (err) {
      cachePromise = null;
      console.warn('[Harper PT-BR] Falha ao carregar cache pessoal:', err);
      throw err;
    }
  })();

  return cachePromise;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[CACHE_STORAGE_KEY]) return;
  const next = changes[CACHE_STORAGE_KEY].newValue;
  userCache = next ? sanitizeUserCache(next) : createEmptyCache();
  cacheLoaded = true;
});

function pruneCache() {
  const words = Object.entries(userCache.wordFreq);
  if (words.length > MAX_WORDS) {
    words.sort((a, b) => b[1] - a[1]);
    userCache.wordFreq = fromEntriesNullProto(words.slice(0, KEEP_WORDS));
  }

  const pairs = Object.entries(userCache.pairFreq);
  if (pairs.length > MAX_WORDS) {
    pairs.sort((a, b) => b[1] - a[1]);
    userCache.pairFreq = fromEntriesNullProto(pairs.slice(0, KEEP_WORDS));
  }

  const typos = Object.entries(userCache.typoFreq);
  if (typos.length > MAX_TYPOS) {
    typos.sort((a, b) => {
      const maxA = Math.max(0, ...Object.values(a[1]));
      const maxB = Math.max(0, ...Object.values(b[1]));
      return maxB - maxA;
    });
    userCache.typoFreq = fromEntriesNullProto(typos.slice(0, KEEP_TYPOS));
  }

  const dismissed = Object.entries(userCache.completionDismissals);
  if (dismissed.length > MAX_DISMISSED_COMPLETIONS) {
    dismissed.sort((a, b) => b[1] - a[1]);
    userCache.completionDismissals =
      fromEntriesNullProto(dismissed.slice(0, KEEP_DISMISSED_COMPLETIONS));
  }
}

function scheduleSaveCache() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    pruneCache();
    chrome.storage.local.set({ [CACHE_STORAGE_KEY]: userCache }).catch(() => {});
  }, 1500);
}

function safeWord(word) {
  return typeof word === 'string'
    && /^(?=.{2,128}$)\p{L}+(?:-\p{L}+)*$/u.test(word)
    && !FORBIDDEN_KEYS.has(word);
}

// Palavras em ordem lexical. Cada nó guarda o índice de maior frequência
// do intervalo, com desempate pela menor palavra e depois ordem lexical.
function frequencyIndex(data) {
  const words = data.trimEnd().split('\n');
  const freq = new Uint8Array(words.length);
  const frequencyByWord = new Map();
  let size = 1;
  while (size < words.length) size *= 2;
  const tree = new Int32Array(size * 2).fill(-1);
  for (let i = 0; i < words.length; i++) {
    const [word, value] = words[i].split('\t');
    words[i] = word;
    freq[i] = Number(value);
    frequencyByWord.set(word, freq[i]);
    tree[size + i] = i;
  }
  function best(a, b) {
    if (a < 0) return b;
    if (b < 0) return a;
    if (freq[a] !== freq[b]) return freq[a] > freq[b] ? a : b;
    return words[a].length <= words[b].length ? a : b;
  }
  for (let i = size - 1; i; i--) tree[i] = best(tree[2 * i], tree[2 * i + 1]);
  function upperBound(key) {
    let lo = 0, hi = words.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (words[mid] <= key) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  function lowerBound(key) {
    let lo = 0, hi = words.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (words[mid] < key) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  function rangeBest(prefix, ignored) {
    const start = lowerBound(prefix);
    const end = upperBound(prefix + '\uffff');
    function query(node, lo, hi) {
      if (hi <= start || lo >= end || tree[node] < 0) return -1;
      if (start <= lo && hi <= end) {
        if (!ignored.has(words[tree[node]])) return tree[node];
      }
      if (hi - lo === 1) return -1;
      const mid = (lo + hi) >>> 1;
      return best(query(2 * node, lo, mid), query(2 * node + 1, mid, hi));
    }
    return query(1, 0, size);
  }
  const query = (prefix, ignored) => {
    const index = rangeBest(prefix, ignored);
    return index < 0 ? undefined : words[index];
  };
  query.top = (prefix, ignored, limit = 24) => {
    const excluded = new Set(ignored);
    const matches = [];
    for (let i = 0; i < limit; i++) {
      const index = rangeBest(prefix, excluded);
      if (index < 0) break;
      matches.push(words[index]);
      excluded.add(words[index]);
    }
    return matches;
  };
  query.frequency = word => frequencyByWord.get(String(word).toLowerCase()) || 0;
  return query;
}

let frequentCompletion;

function foldCompletionWord(word) {
  return String(word).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function completionKeyboardNeighbor(a, b) {
  return a === b || Boolean(COMPLETION_KEYBOARD_NEIGHBORS[a]?.includes(b));
}

function completionDistance(a, b, maxDistance) {
  const left = Array.from(foldCompletionWord(a));
  const right = Array.from(foldCompletionWord(b));
  if (Math.abs(left.length - right.length) > maxDistance) return maxDistance + 1;
  let prevPrev = Array.from({ length: right.length + 1 }, (_, i) => i);
  let prev = prevPrev.slice();
  for (let i = 1; i <= left.length; i++) {
    const curr = [i];
    let rowMin = i;
    for (let j = 1; j <= right.length; j++) {
      let cost = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + Number(left[i - 1] !== right[j - 1]),
      );
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) {
        cost = Math.min(cost, prevPrev[j - 2] + 1);
      }
      curr[j] = cost;
      rowMin = Math.min(rowMin, cost);
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    prevPrev = prev;
    prev = curr;
  }
  return prev[right.length];
}

function predictWord(inst, text, ignored) {
  const allowed = w => safeWord(w) && !ignored.has(w);
  const prefix = text.match(/[\p{L}-]+$/u)?.[0]?.toLowerCase();
  const context = prefix ? text.slice(0, -prefix.length) : text;
  const tokens = context.split(/[.!?;:\n]/).pop().toLowerCase().match(/\p{L}+/gu) || [];
  const last = tokens.at(-1);
  const contextual = tokens.length >= 2 ? inst.predict_next(context) : null;
  if (prefix && prefix.length < 2) return null;
  if (!prefix && (!last || ignored.has(last) || !/\p{L}\s+$/u.test(context))) return null;
  if (!prefix && contextual && !ignored.has(contextual)) return contextual;

  const normalizedPrefix = prefix ? foldCompletionWord(prefix) : '';
  const prefixLength = Array.from(prefix || '').length;
  if (prefixLength > 128) return null;
  const maxDistance = prefixLength <= 3 ? 0 : prefixLength <= 5 ? 1 : 2;
  const candidates = new Map();
  const addCandidate = (word, source = {}) => {
    if (candidates.size >= MAX_AUTOCOMPLETE_CANDIDATES || !allowed(word)) return;
    const lower = String(word).toLowerCase();
    if (prefix && lower === prefix) return;
    if ((source.personal || source.pairCount) && inst.known_word && !inst.known_word(lower)) return;
    const frequency = frequentCompletion?.frequency(lower) || 0;
    const personalUse = userCache.wordFreq[lower] || 0;
    const folded = foldCompletionWord(lower);
    let matchClass = 0;
    let distance = 0;
    let lengthDifference = 0;

    if (prefix) {
      if (lower.startsWith(prefix)) {
        matchClass = 3;
        lengthDifference = Math.abs(Array.from(lower).length - prefixLength);
      } else if (folded.startsWith(normalizedPrefix)) {
        matchClass = 2;
        lengthDifference = Math.abs(Array.from(folded).length - prefixLength);
      } else {
        if (prefixLength <= 3) return;
        const first = normalizedPrefix[0];
        const candidateFirst = folded[0];
        if (!completionKeyboardNeighbor(first, candidateFirst)) return;
        distance = completionDistance(prefix, lower, maxDistance);
        if (distance === 0) {
          matchClass = 2;
        } else if (distance <= maxDistance) {
          matchClass = 1;
        } else {
          return;
        }
        lengthDifference = Math.abs(Array.from(folded).length - prefixLength);
        if (distance === 2 && frequency < MIN_FREQUENCY_FOR_DISTANCE_TWO && personalUse <= 0) return;
      }
    }

    const dismissed = userCache.completionDismissals[lower] || 0;
    const score =
      matchClass * AUTOCOMPLETE_SCORE_MATCH_CLASS +
      Math.min(Math.log2(personalUse + 1), 12) * AUTOCOMPLETE_SCORE_PERSONAL_USE +
      frequency * AUTOCOMPLETE_SCORE_CORPUS_FREQUENCY +
      Math.min(Math.log2((source.pairCount || 0) + 1), 10) * AUTOCOMPLETE_SCORE_PERSONAL_PAIR +
      (source.contextual ? AUTOCOMPLETE_SCORE_CONTEXT : 0) +
      (source.productPreference ? AUTOCOMPLETE_SCORE_PRODUCT_PREFERENCE : 0) -
      Math.max(0, dismissed - 1) * AUTOCOMPLETE_SCORE_DISMISSAL -
      distance * AUTOCOMPLETE_SCORE_DISTANCE -
      Math.min(lengthDifference, 64) * AUTOCOMPLETE_SCORE_LENGTH_DIFFERENCE;
    const current = candidates.get(lower);
    if (!current) {
      candidates.set(lower, { word, matchClass, score, lengthDifference });
    } else {
      current.score = Math.max(current.score, score);
      current.matchClass = Math.max(current.matchClass, matchClass);
      current.lengthDifference = Math.min(current.lengthDifference, lengthDifference);
    }
  };

  if (prefix) {
    const personalMatches = Object.entries(userCache.wordFreq)
      .filter(([word]) =>
        word.startsWith(prefix) || foldCompletionWord(word).startsWith(normalizedPrefix)
      )
      .sort((a, b) => b[1] - a[1])
      .slice(0, 64);
    for (const [word] of personalMatches) {
      addCandidate(word, { personal: true });
    }
    frequentCompletion?.top(prefix, ignored, 24).forEach(word => addCandidate(word));
    frequentCompletion?.top(normalizedPrefix, ignored, 24).forEach(word => addCandidate(word));
    if (inst.autocomplete_candidates) {
      inst.autocomplete_candidates(prefix).forEach(word => addCandidate(word));
    } else if (inst.complete_prefix) {
      let after = prefix;
      for (let i = 0; i < 32; i++) {
        const word = inst.complete_prefix(prefix, after);
        if (!word || word === after) break;
        addCandidate(word);
        after = word;
      }
    }
  }

  if (contextual) addCandidate(contextual, { contextual: true });
  if (prefix === 'fantas' && inst.known_word?.('fantasma')) {
    addCandidate('fantasma', { productPreference: true });
  }
  if (last && !ignored.has(last)) {
    const pairs = Object.entries(userCache.pairFreq)
      .filter(([key]) => key.startsWith(last + ' '))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 16);
    for (const [key, count] of pairs) {
      const word = key.slice(last.length + 1);
      addCandidate(word, { pairCount: count });
    }
  }

  return Array.from(candidates.values())
    .sort((a, b) =>
      b.score - a.score ||
      b.matchClass - a.matchClass ||
      a.lengthDifference - b.lengthDifference ||
      a.word.localeCompare(b.word)
    )[0]?.word || null;
}

function recordWord(word, weight = 1) {
  const lower = String(word || '').trim().toLowerCase();
  if (lower.length < 2 || FORBIDDEN_KEYS.has(lower)) return;
  const prev = Object.hasOwn(userCache.wordFreq, lower) ? userCache.wordFreq[lower] : 0;
  userCache.wordFreq[lower] = prev + weight;
  scheduleSaveCache();
}

function recordCompletionDismissal(word) {
  const lower = String(word || '').trim().toLowerCase();
  if (lower.length < 2 || FORBIDDEN_KEYS.has(lower)) return;
  const previous = userCache.completionDismissals[lower] || 0;
  userCache.completionDismissals[lower] = previous + 1;
  scheduleSaveCache();
}

function recordCorrection(original, correction, weight = 1) {
  const origLower = String(original || '').trim().toLowerCase();
  const corrLower = String(correction || '').trim().toLowerCase();
  if (
    origLower.length < 2 ||
    corrLower.length < 2 ||
    origLower === corrLower ||
    FORBIDDEN_KEYS.has(origLower) ||
    FORBIDDEN_KEYS.has(corrLower)
  ) {
    return;
  }

  if (!Object.hasOwn(userCache.typoFreq, origLower)) {
    userCache.typoFreq[origLower] = Object.create(null);
  }
  const entry = userCache.typoFreq[origLower];
  entry[corrLower] = (Object.hasOwn(entry, corrLower) ? entry[corrLower] : 0) + weight;

  const prevWord = Object.hasOwn(userCache.wordFreq, corrLower) ? userCache.wordFreq[corrLower] : 0;
  userCache.wordFreq[corrLower] = prevWord + weight;
  scheduleSaveCache();
}

function undoCorrection(original, correction) {
  const origLower = String(original || '').trim().toLowerCase();
  const corrLower = String(correction || '').trim().toLowerCase();
  if (!origLower || !corrLower || FORBIDDEN_KEYS.has(origLower) || FORBIDDEN_KEYS.has(corrLower)) return;

  const entry = Object.hasOwn(userCache.typoFreq, origLower) ? userCache.typoFreq[origLower] : null;
  if (entry && Object.hasOwn(entry, corrLower) && entry[corrLower]) {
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
  if (!replacement) return '';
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
    const learnedMap = Object.hasOwn(userCache.typoFreq, origLower)
      ? userCache.typoFreq[origLower]
      : Object.create(null);
    const baseSuggestions = Array.isArray(lint.suggestions) ? lint.suggestions : [];
    const refSuggestion = baseSuggestions[0] || '';

    const pool = new Map();

    baseSuggestions.forEach((s, idx) => {
      const lower = String(s || '').toLowerCase();
      if (lower && !FORBIDDEN_KEYS.has(lower) && !pool.has(lower)) {
        pool.set(lower, { lower, origIdx: idx });
      }
    });

    for (const [corrLower, count] of Object.entries(learnedMap)) {
      if (corrLower && !FORBIDDEN_KEYS.has(corrLower) && count > 0 && !pool.has(corrLower)) {
        pool.set(corrLower, { lower: corrLower, origIdx: 999 });
      }
    }

    const ranked = Array.from(pool.values())
      .sort((a, b) => {
        const typoB = Object.hasOwn(learnedMap, b.lower) ? learnedMap[b.lower] : 0;
        const typoA = Object.hasOwn(learnedMap, a.lower) ? learnedMap[a.lower] : 0;
        const typoDiff = typoB - typoA;
        if (typoDiff !== 0) return typoDiff;

        const freqB = Object.hasOwn(userCache.wordFreq, b.lower) ? userCache.wordFreq[b.lower] : 0;
        const freqA = Object.hasOwn(userCache.wordFreq, a.lower) ? userCache.wordFreq[a.lower] : 0;
        const freqDiff = freqB - freqA;
        if (freqDiff !== 0) return freqDiff;

        return a.origIdx - b.origIdx;
      })
      .slice(0, 3)
      .map((item) => applyCasing(original, item.lower, refSuggestion));

    return { ...lint, suggestions: ranked };
  });
}

async function readFstBytes(res) {
  if (
    typeof DecompressionStream === 'function' &&
    typeof Response === 'function' &&
    res.body &&
    typeof res.body.pipeThrough === 'function'
  ) {
    const decompressed = res.body.pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(decompressed).arrayBuffer());
  }
  const raw = new Uint8Array(await res.arrayBuffer());
  if (
    raw.length >= 2 &&
    raw[0] === 0x1f &&
    raw[1] === 0x8b &&
    typeof DecompressionStream === 'function' &&
    typeof Response === 'function' &&
    typeof Blob === 'function'
  ) {
    const decompressed = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(decompressed).arrayBuffer());
  }
  return raw;
}

async function loadEngine() {
  if (engine) return engine;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const t0 = performance.now();
      await init();
      const res = await fetch(chrome.runtime.getURL('data/pt_br.fst.gz'));
      if (!res.ok) {
        throw new Error(`Falha ao carregar dicionário (HTTP ${res.status})`);
      }
      const bytes = await readFstBytes(res);
      const instance = new HarperPtBr(bytes);
      if (instance.complete_prefix) {
        try {
          const data = await fetch(chrome.runtime.getURL('data/pt_br.freq.gz'));
          if (!data.ok) throw new Error('HTTP ' + data.status);
          frequentCompletion = frequencyIndex(new TextDecoder().decode(await readFstBytes(data)));
        } catch (error) {
          console.warn('[Harper PT-BR] Usando somente FST para completar palavras', error);
        }
      }
      engine = instance;
      const elapsedMs = (performance.now() - t0).toFixed(1);
      console.log(`[Harper PT-BR] Motor WASM + FST pronto em ${elapsedMs}ms (${bytes.byteLength} bytes).`);
      return engine;
    } catch (err) {
      initPromise = null;
      throw err;
    }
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

  const res = await chrome.storage.local.get(['harperSettings']);
  const s = mergeSettings(res?.harperSettings);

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
  if (!message || typeof message !== 'object') return;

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

        const lints = prioritizeLints(message.text, rawLints);
        const ms = (performance.now() - t0).toFixed(1);
        sendResponse({ ok: true, lints, ms });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'LEARN_WORD') {
    Promise.all([loadEngine(), loadUserCache(), chrome.storage.local.get(['harperSettings', 'ignoredWords'])])
      .then(([inst, , stored]) => {
        const settings = mergeSettings(stored.harperSettings);
        const { word, previous } = message;
        const valid = w => safeWord(w) && !stored.ignoredWords?.includes(w) && inst.known_word(w);
        if (settings.nextWordPrediction && settings.learning !== false && valid(word)) {
          recordWord(word);
          if (previous !== word && valid(previous)) {
            const key = previous + ' ' + word;
            userCache.pairFreq[key] = (userCache.pairFreq[key] || 0) + 1;
          }
        }
        sendResponse({ ok: true });
      })
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'PREDICTION_DISMISSED') {
    Promise.all([loadEngine(), loadUserCache(), chrome.storage.local.get(['harperSettings', 'ignoredWords'])])
      .then(([inst, , stored]) => {
        const settings = mergeSettings(stored.harperSettings);
        const word = String(message.word || '').trim().toLowerCase();
        if (
          settings.nextWordPrediction &&
          settings.learning !== false &&
          safeWord(word) &&
          !stored.ignoredWords?.includes(word) &&
          inst.known_word(word)
        ) {
          recordCompletionDismissal(word);
        }
        sendResponse({ ok: true });
      })
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'PREDICT_NEXT') {
    chrome.storage.local
      .get(['harperSettings', 'ignoredWords'])
      .then((stored) => {
        const predictionEnabled = mergeSettings(stored?.harperSettings).nextWordPrediction;
        if (!predictionEnabled) {
          sendResponse({ ok: true, word: null, ms: '0.0' });
          return;
        }
        return Promise.all([loadEngine(), loadUserCache()]).then(([inst]) => {
          const t0 = performance.now();
          const word = predictWord(inst, String(message.text || ''), new Set(stored.ignoredWords || []));
          const ms = (performance.now() - t0).toFixed(1);
          sendResponse({ ok: true, word: word || null, ms });
        });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'LEARN_CORRECTION') {
    loadUserCache()
      .then(() => {
        if (message.rule === 'ortografia') {
          recordCorrection(message.original, message.correction, message.weight || 1);
        }
        sendResponse({ ok: true });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'UNDO_CORRECTION') {
    loadUserCache()
      .then(() => {
        for (const fix of message.fixes || []) {
          if (fix.rule === 'ortografia') {
            undoCorrection(fix.original, fix.correction);
          }
        }
        sendResponse({ ok: true });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'CLEAR_USER_CACHE') {
    clearTimeout(saveTimer);
    userCache = createEmptyCache();
    cacheLoaded = true;
    chrome.storage.local
      .remove([CACHE_STORAGE_KEY])
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
});
const AI_SYSTEM_PROMPT = `Você é um revisor de português brasileiro para mensagens de chat e atendimento.
Corrija ortografia, acentuação, pontuação, crase, regência e concordância.
Regras obrigatórias:
- Preserve o sentido, o tom original, nomes próprios, números, links e quebras de linha.
- Use o contexto antes e depois apenas para interpretar a frase atual; não revise nem copie esse contexto na resposta.
- Preserve, em todo o trecho revisado, o sujeito, o tempo verbal, a pessoa, o gênero, o número, a pontuação e a intenção.
- Substitua apenas o trecho marcado como "TRECHO A REVISAR". Não altere palavras, nomes ou pontuação fora dele.
- Quando o contexto mostrar que uma forma isolada já está correta, não a altere apenas por parecer ambígua ou incomum.
- Não reescreva frases que já estejam corretas e não deixe o texto artificial.
- Responda APENAS com o texto final do TRECHO A REVISAR, sem o contexto antes/depois, sem aspas, sem explicações e sem markdown.
- Preserve termos técnicos, siglas e palavras em inglês usadas no cotidiano em português (ex.: logs, bug, deploy, ticket, print, cache, link, backup, login).`;
const AI_RESULT_CACHE_LIMIT = 64;
const aiResultCache = new Map();

function protectedReviewLiterals(text) {
  const literals = [];
  const addMatches = (pattern) => {
    for (const match of String(text).matchAll(pattern)) literals.push(match[0]);
  };
  addMatches(/https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/giu);
  addMatches(/"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|«[^»]*»/gu);
  addMatches(/(?<!\w)\d+(?:[.,:/-]\d+)*(?!\w)/gu);
  for (const match of String(text).matchAll(/\b[\p{Lu}][\p{L}'’-]*(?:\s+[\p{Lu}][\p{L}'’-]*)*/gu)) {
    const previous = String(text).slice(0, match.index).trimEnd();
    const sentenceStart = !previous || /[!?]\s*$/.test(previous) ||
      (/\.\s*$/.test(previous) && !/\b(?:Dr|Dra|Sr|Sra|Prof)\.\s*$/i.test(previous));
    if (!sentenceStart) literals.push(match[0]);
  }
  return literals;
}

function isSafeAiCorrection(targetText, corrected) {
  if (!corrected || corrected.length > Math.min(2500, targetText.length * 4 + 80)) return false;
  return protectedReviewLiterals(targetText).every((literal) => {
    const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(corrected);
  });
}

async function hashReviewSegment(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function cacheReviewResult(key, entry) {
  aiResultCache.delete(key);
  aiResultCache.set(key, entry);
  while (aiResultCache.size > AI_RESULT_CACHE_LIMIT) {
    aiResultCache.delete(aiResultCache.keys().next().value);
  }
}

async function assertAiEndpointPermitted(rawUrl) {
  const info = getOriginPermissionInfo(rawUrl);
  if (!info.valid) {
    throw new Error(info.error);
  }
  if (!info.isPreset && chrome.permissions?.contains) {
    const granted = await chrome.permissions.contains({ origins: [info.originPattern] });
    if (!granted) {
      throw new Error(
        `Sem permissão para acessar ${info.hostname}. Abra as Opções da extensão e autorize o endpoint personalizado.`
      );
    }
  }
}

function reconcileAiTarget(originalTarget, contextBefore, contextAfter, corrected) {
  let result = String(corrected || '').trim();
  const target = String(originalTarget || '');
  if (!result) return '';

  const before = String(contextBefore || '').trim();
  const after = String(contextAfter || '').trim();

  if (before && after) {
    const beforeIndex = result.indexOf(before);
    const afterIndex = result.lastIndexOf(after);
    if (beforeIndex >= 0 && afterIndex > beforeIndex + before.length) {
      const between = result.slice(beforeIndex + before.length, afterIndex).replace(/^\s*/, '').replace(/\s*$/, '');
      if (between) return between;
    }
  }

  if (before && result.startsWith(before)) {
    result = result.slice(before.length).replace(/^\s+/, '');
  }
  if (after && result.endsWith(after)) {
    result = result.slice(0, -after.length).replace(/\s+$/, '');
  }
  if (!result) return '';

  // If a model accidentally returns the whole context window, do not apply it
  // as a replacement for the selected sentence.
  if (before && after && result === `${before}${target}${after}`) return target;
  if (before && result === `${before}${target}`) return target;
  if (after && result === `${target}${after}`) return target;
  return result;
}

async function getHarperClientId() {
  const res = await chrome.storage.local.get([HARPER_CLIENT_ID_KEY]);
  let id = String(res?.[HARPER_CLIENT_ID_KEY] || '').trim();
  if (!id) {
    id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `harper-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await chrome.storage.local.set({ [HARPER_CLIENT_ID_KEY]: id });
  }
  return id;
}

async function callDefaultAiReview(reviewRequest, aiConfig, verify, mode = 'manual') {
  const request = reviewRequest && typeof reviewRequest === 'object'
    ? reviewRequest
    : { targetText: String(reviewRequest || '') };
  const targetText = String(request.targetText || '').trim();
  const contextBefore = String(request.contextBefore || '').slice(-AI_CONTEXT_BEFORE_CHARS);
  const contextAfter = String(request.contextAfter || '').slice(0, AI_CONTEXT_AFTER_CHARS);
  if ((contextBefore.length + targetText.length + contextAfter.length) > AI_MAX_CHARS) {
    throw new Error(`Texto muito longo para revisão por IA (limite de ${AI_MAX_CHARS} caracteres).`);
  }
  if (!targetText) throw new Error('Informe um texto para revisar.');

  const workerUrl = String(aiConfig?.workerUrl || DEFAULT_AI_WORKER_URL || '').trim().replace(/\/+$/, '');
  if (!workerUrl) {
    throw new Error('A IA padrão ainda não está publicada. Aguarde a publicação do Worker ou ative "Usar minha própria API Key" nas configurações.');
  }

  await assertAiEndpointPermitted(workerUrl);
  const clientId = await getHarperClientId();
  if (verify) await verify();
  const segmentHash = await hashReviewSegment(targetText);
  const cacheKey = `${workerUrl}|${segmentHash}`;
  const cached = aiResultCache.get(cacheKey);
  if (cached && cached.contextBefore === contextBefore && cached.contextAfter === contextAfter) {
    aiResultCache.delete(cacheKey);
    aiResultCache.set(cacheKey, cached);
    return {
      ok: true,
      corrected: cached.corrected,
      changed: cached.corrected !== targetText,
      ms: '0',
      cacheHit: true,
    };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  const t0 = performance.now();
  try {
    const res = await fetch(`${workerUrl}/v1/review`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-Harper-Client-Id': clientId,
      },
      signal: controller.signal,
      body: JSON.stringify({
        targetText,
        contextBefore,
        contextAfter,
        mode,
      }),
    });

    let data = null;
    try { data = await res.json(); } catch (_) {}
    if (res.status === 429) {
      throw new Error(data?.message || 'Limite diário da IA padrão atingido. Aguarde a renovação diária ou ative sua própria API key nas configurações.');
    }
    if (!res.ok) {
      throw new Error(data?.error || 'Não foi possível consultar a IA padrão. Verifique sua conexão ou tente novamente.');
    }
    const corrected = reconcileAiTarget(targetText, contextBefore, contextAfter, data?.corrected);
    if (!corrected) throw new Error('Resposta vazia da IA padrão.');
    if (!isSafeAiCorrection(targetText, corrected)) {
      throw new Error('A IA alterou conteúdo protegido ou retornou uma resposta excessiva. Revise o texto original.');
    }
    cacheReviewResult(cacheKey, { contextBefore, contextAfter, corrected });
    return {
      ok: true,
      corrected,
      changed: corrected !== targetText,
      ms: (performance.now() - t0).toFixed(0),
      cacheHit: false,
    };
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Tempo limite excedido ao consultar a IA padrão (12s).');
    }
    if (err instanceof TypeError) {
      throw new Error('Falha de rede ao consultar a IA padrão. Verifique sua conexão e tente novamente.');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

async function callAiReview(reviewRequest, aiConfig, verify, mode = 'manual') {
  const cfg = aiConfig || {};
  if (cfg.aiMode === 'default') {
    return callDefaultAiReview(reviewRequest, cfg, verify, mode);
  }
  const url = String(cfg.baseUrl || '').trim();
  const model = String(cfg.model || '').trim();
  const apiKey = String(cfg.apiKey || '').trim();
  const request = reviewRequest && typeof reviewRequest === 'object'
    ? reviewRequest
    : { targetText: String(reviewRequest || '') };
  const targetText = String(request.targetText || '').trim();
  const contextBefore = String(request.contextBefore || '').slice(-AI_CONTEXT_BEFORE_CHARS);
  const contextAfter = String(request.contextAfter || '').slice(0, AI_CONTEXT_AFTER_CHARS);
  const textStr = targetText;

  if ((contextBefore.length + targetText.length + contextAfter.length) > AI_MAX_CHARS) {
    throw new Error(`Texto muito longo para revisão por IA (limite de ${AI_MAX_CHARS} caracteres).`);
  }
  if (!url || !model) {
    throw new Error('Configure o endpoint e o modelo nas opções.');
  }
  if (cfg.provider !== 'ollama' && cfg.provider !== 'custom' && !apiKey) {
    throw new Error('Informe a API Key nas configurações.');
  }
  await assertAiEndpointPermitted(url);
  if (verify) await verify();

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (cfg.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://harper-ptbr.local';
    headers['X-Title'] = 'Harper PT-BR';
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  const t0 = performance.now();

  try {
    const userContent = [
      'CONTEXTO ANTERIOR:',
      contextBefore || '(nenhum)',
      '',
      'TRECHO A REVISAR:',
      targetText,
      '',
      'CONTEXTO POSTERIOR:',
      contextAfter || '(nenhum)',
    ].join('\n');

    const res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          { role: 'system', content: AI_SYSTEM_PROMPT },
          { role: 'user', content: userContent },
        ],
      }),
    });

    if (!res.ok) {
      if (res.status === 429) {
        throw new Error('Limite de quota do provedor próprio atingido. Aguarde ou verifique sua conta.');
      }
      throw new Error(`O provedor de IA respondeu com HTTP ${res.status}. Verifique o endpoint e tente novamente.`);
    }

    const data = await res.json();
    const rawCorrected = String(data?.choices?.[0]?.message?.content || '').trim();
    const corrected = reconcileAiTarget(targetText, contextBefore, contextAfter, rawCorrected);
    if (!corrected) throw new Error('Resposta vazia do modelo.');
    if (!isSafeAiCorrection(targetText, corrected)) {
      throw new Error('A IA alterou conteúdo protegido ou retornou uma resposta excessiva. Revise o texto original.');
    }

    return {
      ok: true,
      corrected,
      changed: corrected !== textStr.trim(),
      ms: (performance.now() - t0).toFixed(0),
    };
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Tempo limite excedido ao consultar a IA (12s).');
    }
    if (err instanceof TypeError) {
      throw new Error('Falha de rede ao consultar o provedor de IA. Verifique sua conexão e tente novamente.');
    }
    if (String(err?.message || '').includes('HTTP 429')) {
      throw new Error('Limite diário ou de quota do provedor atingido. Aguarde a renovação ou verifique sua própria API key.');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

function buildModelsUrl(rawUrl) {
  const clean = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(clean)) {
    return clean.replace(/\/chat\/completions$/i, '/models');
  }
  if (/\/models$/i.test(clean)) {
    return clean;
  }
  return `${clean}/models`;
}

async function listAiModels(aiConfig) {
  const cfg = aiConfig || {};
  const rawUrl = String(cfg.baseUrl || '').trim();
  const apiKey = String(cfg.apiKey || '').trim();
  if (!rawUrl) throw new Error('Informe o endpoint primeiro.');
  await assertAiEndpointPermitted(rawUrl);

  const modelsUrl = buildModelsUrl(rawUrl);
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  try {
    const res = await fetch(modelsUrl, { headers, signal: controller.signal });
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
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Tempo limite excedido ao listar modelos (12s).');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

let reviewGeneration = 0;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.harperSettings) reviewGeneration++;
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'AI_TEST') {
    callAiReview('nois vai implementar isso hj mas nao deu tempo', msg.aiConfig)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg?.type === 'AI_REVIEW') {
    const generation = reviewGeneration;
    async function readAuthorized() {
      const { harperSettings } = await chrome.storage.local.get(['harperSettings']);
      const { ai } = mergeSettings(harperSettings);
      if (generation !== reviewGeneration || !permitsReview(ai, msg.trigger, msg.destination)) {
        throw new Error('Revisão cancelada pelas preferências de IA.');
      }
      return ai;
    }
    readAuthorized().then(async (ai) => {
      const verify = async () => {
        const current = await readAuthorized();
        if (current.apiKey !== ai.apiKey) throw new Error('Configuração de IA alterada.');
      };
      const mode = msg.trigger === 'pause' ? 'automatic' : 'manual';
      const result = await callAiReview(msg.review || msg.text, ai, verify, mode);
      await verify();
      return result;
    }).then(sendResponse).catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg?.type === 'AI_LIST_MODELS') {
    listAiModels(msg.aiConfig)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
});