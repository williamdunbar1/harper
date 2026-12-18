const {
  AI_MAX_CHARS,
  AI_CONTEXT_BEFORE_CHARS,
  AI_CONTEXT_AFTER_CHARS,
  SLANG_MAP,
  DEFAULT_SETTINGS,
  mergeSettings, permitsReview, reviewDestination,
} = globalThis.HARPER_DEFAULTS;
const ALLOWED_INPUT_TYPES = new Set(['', 'text', 'search']);
const WORD_DELIMITERS = /[\s\u00A0.,!?;:]/;
const DEBOUNCE_MS = 220;
const PREDICT_DEBOUNCE_MS = 140;

const EN_COMMON_WORDS = new Set([
  'the', 'and', 'you', 'your', 'for', 'with', 'this', 'that', 'have', 'from',
  'what', 'when', 'where', 'why', 'how', 'can', 'could', 'would', 'should',
  'just', 'like', 'know', 'think', 'want', 'need', 'please', 'thanks', 'thank',
  'hello', 'here', 'there', 'they', 'them', 'their', 'some', 'about', 'into',
]);

const PROPER_NOUN_TRIGGERS = new Set([
  'oi', 'olá', 'ola', 'fala', 'salve', 'eai', 'obg', 'obrigado', 'obrigada', 'valeu',
  'sr', 'sra', 'dr', 'dra', 'prof', 'profa', 'dona', 'seu', 'tio', 'tia',
  'chamo', 'chama', 'chamado', 'chamada', 'nome', 'apelido', 'sobrenome',
  'cidade', 'município', 'municipio', 'bairro', 'rua', 'avenida', 'av', 'praia', 'estado',
  'empresa', 'loja', 'banco', 'agência', 'agencia', 'faculdade', 'universidade',
  'escola', 'clínica', 'clinica', 'hospital', 'farmácia', 'farmacia', 'restaurante',
  'mercado', 'supermercado', 'site', 'app', 'aplicativo', 'sistema', 'marca',
  'equipe', 'time', 'cliente', 'fornecedor', 'amigo', 'amiga', 'professor', 'professora',
]);

const PROPER_NOUN_PHRASES = [
  /\b(?:falei|falar|conversei|conversar|fui|estou|tô|to|saí|sai)\s+com\s+(?:o|a)?\s*$/i,
  /\b(?:mandei|mandar|enviei|enviar|perguntei|perguntar|liguei|ligar)\s+(?:pro|pra|para\s+o|para\s+a)\s*$/i,
  /\b(?:moro|morar|mora|morava|fica|ficou|estou|tô|to|aqui|lá|la)\s+em\s*$/i,
  /\b(?:vou|ir|fui|indo|volto|voltar)\s+(?:pra|para)\s*$/i,
  /\b(?:vim|sou|somos|saiu|saí|sai)\s+(?:de|do|da)\s*$/i,
  /\b(?:meu|minha)\s+nome\s+(?:é|e)\s*$/i,
  /\b(?:comprei|compro|trabalho|trabalha|estudo|estuda)\s+(?:na|no)\s*$/i,
];

const PROPER_NOUN_PATTERN = /(?:[kwy]|th|ph|ck|sh|gh|tz|sz|\d)|[a-zà-ý](?:ll|tt|nn|zz)[a-zà-ý]/i;

const INTRO_COMMA_PHRASES = new Set([
  'olá', 'oi', 'opa', 'bom dia', 'boa tarde', 'boa noite',
  'aliás', 'inclusive', 'enfim', 'resumindo', 'portanto',
  'entretanto', 'todavia', 'contudo', 'além disso', 'na verdade',
  'por exemplo', 'ou seja', 'isto é', 'por enquanto', 'sinceramente',
  'infelizmente', 'felizmente', 'atenciosamente', 'abraços',
]);

const BUILTIN_TECH_WORDS = new Set([
  // TI, redes, suporte e dev
  'log', 'bug', 'debug', 'deploy', 'commit', 'push', 'pull', 'merge', 'branch',
  'clone', 'fork', 'repo', 'build', 'lint', 'wasm', 'api', 'sdk', 'cli', 'url',
  'dns', 'vpn', 'ssh', 'ssl', 'tls', 'tcp', 'udp', 'http', 'https', 'json',
  'html', 'css', 'xml', 'yaml', 'sql', 'csv', 'pdf', 'png', 'jpg', 'svg',
  'zip', 'rar', 'exe', 'apk', 'cache', 'cookie', 'token', 'auth', 'login',
  'logout', 'signin', 'signup', 'admin', 'root', 'sudo', 'host', 'server',
  'client', 'cloud', 'docker', 'proxy', 'ping', 'router', 'modem', 'switch',
  'hub', 'wifi', 'lan', 'wan', 'imei', 'chip', 'gps', 'gsm', 'lte', 'apn',
  'ota', 'firmware', 'software', 'hardware', 'driver', 'drive', 'backup',
  'restore', 'reset', 'reboot', 'boot', 'crash', 'freeze', 'lag', 'delay',
  'timeout', 'offline', 'online', 'status', 'uptime', 'downtime', 'error',
  'warning', 'trace', 'stack', 'heap', 'thread', 'async', 'sync', 'hook',
  'webhook', 'endpoint', 'payload', 'header', 'body', 'query', 'param',
  'schema', 'script', 'snippet', 'patch', 'fix', 'hotfix', 'release', 'update',
  'upgrade', 'downgrade', 'upload', 'download', 'setup', 'config', 'env',
  'plugin', 'addon', 'widget', 'layout', 'design', 'grid', 'flex', 'hover',
  'click', 'scroll', 'modal', 'popup', 'toast', 'badge', 'tooltip', 'navbar',
  'sidebar', 'footer', 'input', 'output', 'toggle', 'dropdown', 'slider',
  'tab', 'tag', 'flag', 'hash', 'key', 'secret', 'prompt', 'model', 'llm',
  'bot', 'chat', 'agent', 'stream', 'batch', 'queue', 'worker', 'cron',
  'job', 'task', 'pipeline', 'mock', 'stub', 'diff', 'cors', 'jwt', 'oauth',
  'rest', 'crud', 'dom', 'npm', 'npx', 'yarn', 'pnpm', 'pip', 'git', 'bash',
  'curl', 'grep', 'ftp', 'smtp', 'imap', 'dhcp', 'vlan', 'ssid', 'led',
  'logar', 'bugar', 'printar', 'resetar', 'parear',

  // Atendimento, trabalho e internet no PT-BR
  'print', 'screen', 'screenshot', 'ticket', 'call', 'meeting', 'meet',
  'zoom', 'teams', 'slack', 'discord', 'whatsapp', 'email', 'mail', 'inbox',
  'spam', 'link', 'site', 'web', 'app', 'mobile', 'desktop', 'notebook',
  'laptop', 'tablet', 'mouse', 'keyboard', 'monitor', 'headset', 'webcam',
  'bluetooth', 'usb', 'hdmi', 'ssd', 'hdd', 'ram', 'cpu', 'gpu', 'feedback',
  'briefing', 'deadline', 'sprint', 'daily', 'review', 'board', 'card',
  'checklist', 'roadmap', 'milestone', 'feature', 'issue', 'lead', 'kpi',
  'roi', 'crm', 'erp', 'saas', 'pitch', 'deck', 'slide', 'doc', 'sheet',
  'trial', 'premium', 'vip', 'voucher', 'checkout', 'billing', 'invoice',
  'refund', 'delivery', 'tracking', 'track', 'home', 'office', 'freelance',
  'freela', 'budget', 'staff', 'team', 'manager', 'owner', 'user', 'guest',
  'dev', 'tech', 'start', 'stop', 'pause', 'play', 'next', 'back', 'skip',
  'save', 'load', 'open', 'close', 'copy', 'paste', 'undo', 'redo', 'edit',
  'delete', 'remove', 'clear', 'clean', 'refresh', 'reload', 'search',
  'filter', 'export', 'import', 'share', 'send', 'reply', 'forward', 'mute',
  'pin', 'block', 'ban', 'live', 'post', 'story', 'stories', 'reel', 'reels',
  'feed', 'bio', 'follow', 'like', 'view', 'trend', 'viral', 'hype', 'fake',
  'spoiler', 'meme', 'troll', 'scam', 'phishing', 'gamer', 'game', 'rank',
  'ranked', 'skin', 'drop', 'loot', 'buff', 'nerf', 'clutch', 'afk', 'brb',
  'fps', 'ok', 'okay', 'top', 'show', 'nice', 'cool', 'sorry', 'thanks',
]);

function isBuiltinTechWord(rawWord) {
  const w = String(rawWord || '').trim().toLowerCase();
  if (!w) return false;
  if (BUILTIN_TECH_WORDS.has(w)) return true;
  // Cobre plurais em inglês (ex.: logs, bugs, prints, tickets, configs, endpoints)
  if (w.length >= 4 && w.endsWith('s') && BUILTIN_TECH_WORDS.has(w.slice(0, -1))) return true;
  if (w.length >= 5 && w.endsWith('es') && BUILTIN_TECH_WORDS.has(w.slice(0, -2))) return true;
  return false;
}

let settings = mergeSettings();
let activeEl = null;
let debounceTimer = null;
let uiHost = null;
let uiPanel = null;
let uiPill = null;
let underlineLayer = null;
let currentLints = [];
let lastMs = '0.0';
let isMinimized = true;
let ignoredWords = new Set();
let sessionIgnored = new Set();
let isComposing = false;
let isAutoApplying = false;
let lastAutoFix = null;
let aiEdit = null;
let pendingAi = null;
let aiTimer = null;
let aiSuggestion = null;
let aiLoading = false;
let aiError = '';
let lastAiText = '';
let aiRequestSeq = 0;
let repositionRaf = null;
let predictionEl = null;
let predictionMirror = null;
let predictionSuggestion = null;
let pendingPrediction = null;
let predictionTimer = null;
let predictionRequestSeq = 0;

function getEffectiveHostname() {
  try {
    if (window.location.ancestorOrigins && window.location.ancestorOrigins.length > 0) {
      const topOrigin = window.location.ancestorOrigins[window.location.ancestorOrigins.length - 1];
      const topHost = new URL(topOrigin).hostname.toLowerCase();
      if (topHost) return topHost;
    }
  } catch (_) {}
  if (window.location.hostname) return window.location.hostname.toLowerCase();
  try {
    if (document.referrer) return new URL(document.referrer).hostname.toLowerCase();
  } catch (_) {}
  return '';
}

const SITE_HOST = getEffectiveHostname();

function isExtensionEnabledHere() {
  if (!SITE_HOST) return settings.mode === 'all';
  if (settings.mode === 'only') return settings.enabledSites.includes(SITE_HOST);
  return !settings.disabledSites.includes(SITE_HOST);
}

try {
  if (chrome.storage?.local) {
    chrome.storage.local.get(['ignoredWords', 'harperSettings'], (res) => {
      if (Array.isArray(res?.ignoredWords)) ignoredWords = new Set(res.ignoredWords);
      if (res?.harperSettings) settings = mergeSettings(res.harperSettings);
      if (!isExtensionEnabledHere()) hideUI(true);
      else if (settings.nextWordPrediction !== true) clearPrediction();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.harperSettings) {
        cancelReview();
        lastAiText = '';
        settings = mergeSettings(changes.harperSettings.newValue);
        if (!isExtensionEnabledHere()) {
          clearTimeout(debounceTimer);
          hideUI(true);
        } else if (settings.nextWordPrediction !== true) {
          clearPrediction();
        }
        if (activeEl && isExtensionEnabledHere()) renderLints(activeEl, currentLints, lastMs);
      }
      if (changes.ignoredWords || (changes.harperUserCache && !changes.harperUserCache.newValue)) clearPrediction();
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
  if (!chrome.runtime?.id || rule !== 'ortografia' || !activeEl || privateField(activeEl) ||
      unsafeLine(extractText(activeEl)) || settings.learning === false) return;
  chrome.runtime.sendMessage(
    { type: 'LEARN_CORRECTION', original, correction, rule, weight },
    () => void chrome.runtime.lastError
  );
}

function foldDiacritics(str) {
  return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function isAccentOnlyFix(original, suggestions) {
  if (!Array.isArray(suggestions) || suggestions.length === 0) return false;
  const origFolded = foldDiacritics(original);
  return suggestions.some((s) => foldDiacritics(s) === origFolded);
}

function simpleEditDistance(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 3;
  const dp = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = temp;
    }
  }
  return dp[n];
}

function isAtSentenceStart(text, startIdx) {
  const before = text.slice(0, startIdx).trimEnd();
  if (!before) return true;
  return /[.!?…\n]$/.test(before);
}

function isLikelyProperNoun(text, span, suggestions) {
  const original = text.slice(span.start, span.end).trim();
  if (!original) return false;
  if (isAccentOnlyFix(original, suggestions)) return false;

  const startsUpper = /^[A-ZÀ-Ý]/.test(original);
  const hasInnerUpper = /^.[a-zà-ý]*[A-ZÀ-Ý]/.test(original);
  const isAllCaps =
    original.length >= 2 &&
    original === original.toUpperCase() &&
    original !== original.toLowerCase();

  if (isAllCaps || hasInnerUpper) return true;
  if (startsUpper && !isAtSentenceStart(text, span.start)) return true;
  if (PROPER_NOUN_PATTERN.test(original)) return true;

  const beforeWindow = text.slice(Math.max(0, span.start - 40), span.start);
  if (PROPER_NOUN_PHRASES.some((re) => re.test(beforeWindow))) return true;

  const prevWords = beforeWindow
    .replace(/[,:;()[\]"'«»]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const prev1 = (prevWords[prevWords.length - 1] || '').toLowerCase();
  const prev2 = (prevWords[prevWords.length - 2] || '').toLowerCase();

  if (PROPER_NOUN_TRIGGERS.has(prev1)) return true;
  if (['o', 'a', 'os', 'as', 'do', 'da', 'no', 'na'].includes(prev1) && PROPER_NOUN_TRIGGERS.has(prev2)) {
    return true;
  }
  return false;
}

const VERB_CONJUGATION_GROUPS = [
  {
    orig: ['amos', 'ando', 'aram', 'avam', 'ávamos', 'arei', 'ará', 'arão', 'aremos', 'aria', 'ariam', 'aríamos', 'asse', 'assem', 'ássemos', 'armos', 'arem', 'ado', 'ada', 'ados', 'adas', 'ei', 'ou', 'ar'],
    sugg: ['ar', 'a', 'as', 'am', 'amos', 'ando', 'ado', 'ada', 'ados', 'adas', 'ei', 'ou', 'aram', 'ava', 'avas', 'avam', 'ávamos', 'arei', 'ará', 'arão', 'aremos', 'aria', 'ariam', 'aríamos', 'e', 'es', 'em', 'emos', 'asse', 'asses', 'assem', 'ássemos', 'armos', 'arem', 'o'],
  },
  {
    orig: ['emos', 'endo', 'eram', 'iam', 'íamos', 'erei', 'erá', 'erão', 'eremos', 'eria', 'eriam', 'eríamos', 'esse', 'essem', 'êssemos', 'ermos', 'erem', 'ido', 'ida', 'idos', 'idas', 'eu', 'er'],
    sugg: ['er', 'e', 'es', 'em', 'emos', 'endo', 'ido', 'ida', 'idos', 'idas', 'i', 'eu', 'eram', 'ia', 'ias', 'iam', 'íamos', 'erei', 'erá', 'erão', 'eremos', 'eria', 'eriam', 'eríamos', 'a', 'as', 'am', 'amos', 'esse', 'esses', 'essem', 'êssemos', 'ermos', 'erem', 'o'],
  },
  {
    orig: ['imos', 'indo', 'iram', 'iam', 'íamos', 'irei', 'irá', 'irão', 'iremos', 'iria', 'iriam', 'iríamos', 'isse', 'issem', 'íssemos', 'irmos', 'irem', 'ido', 'ida', 'idos', 'idas', 'iu', 'ir'],
    sugg: ['ir', 'e', 'es', 'em', 'imos', 'indo', 'ido', 'ida', 'idos', 'idas', 'i', 'iu', 'iram', 'ia', 'ias', 'iam', 'íamos', 'irei', 'irá', 'irão', 'iremos', 'iria', 'iriam', 'iríamos', 'a', 'as', 'am', 'amos', 'isse', 'isses', 'issem', 'íssemos', 'irmos', 'irem', 'o'],
  },
];

function isValidVerbInflection(original, suggestions) {
  if (!original || !Array.isArray(suggestions) || suggestions.length === 0) return false;
  if (isAccentOnlyFix(original, suggestions)) return false;

  const lower = original.toLowerCase();
  for (const group of VERB_CONJUGATION_GROUPS) {
    for (const origSuf of group.orig) {
      if (!lower.endsWith(origSuf)) continue;
      const stem = lower.slice(0, lower.length - origSuf.length);
      if (stem.length < 4) continue;

      const matchesFamily = suggestions.some((s) => {
        const sLower = String(s || '').toLowerCase();
        if (!sLower.startsWith(stem)) return false;
        const suggSuf = sLower.slice(stem.length);
        return group.sugg.includes(suggSuf);
      });
      if (matchesFamily) return true;
    }
  }
  return false;
}

function isSingleAdjacentTransposition(a, b) {
  if (!a || !b || a.length !== b.length || a.length < 3) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (i >= a.length - 1) return false;
  if (a[i] !== b[i + 1] || a[i + 1] !== b[i]) return false;
  return a.slice(i + 2) === b.slice(i + 2);
}

function isRepeatedCharCollapse(origFolded, replFolded) {
  if (!origFolded || !replFolded || origFolded.length <= replFolded.length) return false;
  if (origFolded[0] !== replFolded[0]) return false;
  let i = 0;
  let j = 0;
  let collapsed = 0;
  while (i < origFolded.length && j < replFolded.length) {
    if (origFolded[i] === replFolded[j]) {
      i++;
      j++;
    } else if (i > 0 && origFolded[i] === origFolded[i - 1]) {
      i++;
      collapsed++;
    } else {
      return false;
    }
  }
  while (i < origFolded.length && i > 0 && origFolded[i] === origFolded[i - 1]) {
    i++;
    collapsed++;
  }
  return i === origFolded.length && j === replFolded.length && collapsed > 0;
}

function canAutoCorrectLint(text, lint) {
  if (!lint.suggestions?.length) return false;
  if (lint.rule === 'capitalizacao_frase' && !settings.autoPunctuation) return false;
  if (lint.rule === 'concordancia_nominal') return false;
  if (lint.rule !== 'ortografia') return true;

  const original = text.slice(lint.span.start, lint.span.end).trim();
  const replacement = lint.suggestions[0];
  if (!original || !replacement) return false;

  if (isAccentOnlyFix(original, [replacement])) return true;
  if (/^[A-ZÀ-Ý]/.test(original)) return false;

  const origFolded = foldDiacritics(original);
  const replFolded = foldDiacritics(replacement);
  if (isSingleAdjacentTransposition(origFolded, replFolded)) return true;
  if (isRepeatedCharCollapse(origFolded, replFolded)) return true;

  if (origFolded[0] !== replFolded[0]) return false;
  if (simpleEditDistance(origFolded, replFolded) > 1) return false;

  if (origFolded.length >= 6 && origFolded.length === replFolded.length) {
    const prefixLen = origFolded.length - 4;
    if (origFolded.slice(0, prefixLen) === replFolded.slice(0, prefixLen)) {
      return false;
    }
  }

  return true;
}

function isLikelyEnglish(text) {
  if (!settings.skipEnglish) return false;
  const words = text.toLowerCase().match(/[a-z]{2,}/g) || [];
  if (words.length < 3) return false;
  const matches = words.filter((w) => EN_COMMON_WORDS.has(w)).length;
  return matches / words.length >= 0.35;
}

function isProtectedSpan(text, span) {
  let tokStart = span.start;
  while (tokStart > 0 && !/\s/.test(text[tokStart - 1])) tokStart--;
  let tokEnd = span.end;
  while (tokEnd < text.length && !/\s/.test(text[tokEnd])) tokEnd++;
  const fullToken = text.slice(tokStart, tokEnd).replace(/^[("'[«]+|[)"'».,!?;:]+$/g, '');

  if (/^(?:https?:\/\/|www\.)/i.test(fullToken)) return true;
  if (/^[@#]/.test(fullToken)) return true;
  if (/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(fullToken)) return true;
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(fullToken)) return true;

  const lineStart = span.start > 0 ? text.lastIndexOf('\n', span.start - 1) + 1 : 0;
  let lineEnd = text.indexOf('\n', span.end);
  if (lineEnd === -1) lineEnd = text.length;

  const beforeOnLine = text.slice(lineStart, span.start);
  const afterOnLine = text.slice(span.end, lineEnd);
  const backticksBefore = (beforeOnLine.match(/`/g) || []).length;
  if (backticksBefore % 2 === 1 && afterOnLine.includes('`')) return true;

  const fullWindow = text.slice(Math.max(0, span.start - 20), Math.min(text.length, span.end + 20));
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
  return { raw, start: caret - 1 - raw.length, end: caret - 1 };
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
    setCaretOffset(el, caret + replacement.length - (tok.end - tok.start));
    hideUI();
    return true;
  }

  const slangMap = settings.slang || SLANG_MAP;
  if (
    settings.expandSlang &&
    Object.prototype.hasOwnProperty.call(slangMap, lower) &&
    !isLikelyEnglish(text) &&
    !isProtectedSpan(text, { start: tok.start, end: tok.end })
  ) {
    const replacement = matchCasing(tok.raw, slangMap[lower]);
    applySingleSpan(el, { start: tok.start, end: tok.end }, replacement);
    setCaretOffset(el, caret + replacement.length - (tok.end - tok.start));
    hideUI();
    return true;
  }

  return false;
}

function tryDoubleSpacePeriod(el, text, caret) {
  if (!settings.autoPunctuation || caret === null || caret < 3) return false;
  if (isLikelyEnglish(text)) return false;

  const last1 = text[caret - 1];
  const last2 = text[caret - 2];
  const prevChar = text[caret - 3];

  if (!/[ \u00A0]/.test(last1) || !/[ \u00A0]/.test(last2)) return false;
  if (!/[\p{L}\p{N})"'»]/u.test(prevChar)) return false;
  if (isProtectedSpan(text, { start: Math.max(0, caret - 6), end: caret - 2 })) return false;

  applySingleSpan(el, { start: caret - 2, end: caret }, '. ');
  setCaretOffset(el, caret);
  hideUI();
  return true;
}

function capitalizeInitial(word) {
  return /^\p{Ll}/u.test(word) && !/\p{Lu}/u.test(word)
    ? word[0].toUpperCase() + word.slice(1) : word;
}

function applyAutoPunctuation(el, text, caret) {
  if (!settings.autoPunctuation || caret === null || caret < 2) return false;
  if (!WORD_DELIMITERS.test(text[caret - 1])) return false;
  if (isLikelyEnglish(text)) return false;

  const isSpace = /[ \u00A0]/.test(text[caret - 1]);
  let curText = text;
  const curCaret = caret;
  let changed = false;

  const beforeDelimiter = curText.slice(0, curCaret - 1);
  if (!beforeDelimiter || /[.,!?;:\-–—(\[\s\u00A0]$/.test(beforeDelimiter)) return false;
  if (isProtectedSpan(curText, { start: Math.max(0, curCaret - 6), end: curCaret - 1 })) return false;

  const clauseStart = Math.max(
    beforeDelimiter.lastIndexOf('.'),
    beforeDelimiter.lastIndexOf('!'),
    beforeDelimiter.lastIndexOf('?'),
    beforeDelimiter.lastIndexOf('\n')
  ) + 1;

  const rawClause = beforeDelimiter.slice(clauseStart);
  const leadingMatch = rawClause.match(/^[\s\u00A0\u200B-\u200D\uFEFF]*/);
  const leadingSpaces = leadingMatch ? leadingMatch[0].length : 0;
  let clause = rawClause.slice(leadingSpaces);
  const clauseTextStart = clauseStart + leadingSpaces;

  const prevPunct = clauseStart > 0 ? beforeDelimiter[clauseStart - 1] : '';
  const isSentenceStart = clauseStart === 0 || ['.', '!', '?', '\n'].includes(prevPunct);
  const isSpecialToken = /^(?:https?:\/\/|www\.|[@#/])/i.test(clause) || /^[a-zà-ý][A-ZÀ-Ý]/.test(clause);

  // 1. Maiúscula automática no início da mensagem, nova linha ou após . ! ?
  if (isSentenceStart && !isSpecialToken && /^\p{Ll}/u.test(clause) && !/\s/.test(clause)) {
    const cap = capitalizeInitial(clause);
    if (cap === clause) return false;
    applySingleSpan(el, { start: clauseTextStart, end: curCaret - 1 }, cap);
    setCaretOffset(el, curCaret);
    curText = extractText(el);
    clause = cap;
    changed = true;
  }

  if (!isSpace) return changed;

  // 2. Vírgula após saudações e conectivos no início da frase
  if (INTRO_COMMA_PHRASES.has(clause.toLowerCase())) {
    applySingleSpan(el, { start: curCaret - 1, end: curCaret }, ', ');
    setCaretOffset(el, curCaret + 1);
    return true;
  }

  // 3. Vírgula antes e depois de expressões explicativas no meio da frase
  const midBoth = clause.match(/^(.+[\p{L}\p{N}])(\s+)(ou seja|por exemplo|isto é|além disso|no entanto)$/iu);
  if (midBoth) {
    const exprStart = clauseTextStart + midBoth[1].length;
    const replacement = `, ${midBoth[3]}, `;
    applySingleSpan(el, { start: exprStart, end: curCaret }, replacement);
    setCaretOffset(el, curCaret + replacement.length - (curCaret - exprStart));
    return true;
  }

  // 4. Vírgula antes de conjunções adversativas no meio da frase
  const advMatch = clause.match(/^(.+[\p{L}\p{N}])(\s+)(mas|porém|contudo|todavia|entretanto)$/iu);
  if (advMatch) {
    const wordCount = (advMatch[1].match(/[\p{L}\p{N}]+/gu) || []).length;
    if (wordCount >= 2 && !/\b(?:não\s+só|nao\s+so|nem|ou)$/iu.test(advMatch[1])) {
      const gapStart = clauseTextStart + advMatch[1].length;
      const gapEnd = gapStart + advMatch[2].length;
      applySingleSpan(el, { start: gapStart, end: gapEnd }, ', ');
      setCaretOffset(el, curCaret + (2 - advMatch[2].length));
      return true;
    }
  }

  return changed;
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
  if (root && typeof root.getSelection === 'function') return root.getSelection();
  return window.getSelection();
}

function resolveEditableTarget(event) {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
  for (const node of path) {
    if (!(node instanceof Element)) continue;
    if (node.tagName === 'TEXTAREA') {
      if (node.readOnly || node.disabled) return null;
      return node;
    }
    if (node.tagName === 'INPUT') {
      const type = (node.getAttribute('type') || node.type || 'text').toLowerCase();
      if (!ALLOWED_INPUT_TYPES.has(type) || node.readOnly || node.disabled) return null;
      return node;
    }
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
  let pendingBreak = false;

  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let node;
  while ((node = walker.nextNode())) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.tagName === 'BR') pendingBreak = true;
      continue;
    }

    const block = node.parentElement?.closest('div, p, li, blockquote, h1, h2, h3, h4, h5, h6');
    if (
      (pendingBreak || (lastBlock && block && block !== lastBlock)) &&
      fullText.length > 0 &&
      !fullText.endsWith('\n')
    ) {
      fullText += '\n';
    }
    pendingBreak = false;
    lastBlock = block;

    const start = fullText.length;
    const text = node.textContent || '';
    fullText += text;
    segments.push({ node, start, end: fullText.length });
  }
  return { fullText, segments };
}

function extractText(el) {
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return el.value;
  return getContentEditableData(el).fullText;
}

function findSentenceRange(text, caretOffset) {
  const textStr = String(text || '');
  if (!textStr) return { start: 0, end: 0 };

  let caret = Math.max(0, Math.min(textStr.length, caretOffset ?? textStr.length));
  // Após o ponto e espaços finais, o alvo ainda é a frase recém-terminada.
  const tail = textStr.slice(0, caret).match(/[.!?][ \u00a0]*$/);
  if (tail) caret -= tail[0].length;
  const punctuation = /[.!?\n]/;
  let start = 0;
  for (let i = caret - 1; i >= 0; i--) {
    if (punctuation.test(textStr[i])) {
      start = i + 1;
      break;
    }
  }
  while (start < textStr.length && /\s/.test(textStr[start])) start++;

  let end = textStr.length;
  for (let i = caret; i < textStr.length; i++) {
    if (punctuation.test(textStr[i])) {
      end = i + 1;
      break;
    }
  }
  while (end > start && /\s/.test(textStr[end - 1])) end--;

  if (end <= start) {
    start = 0;
    end = textStr.length;
  }
  return { start, end };
}

function buildAiReviewRequest(el) {
  const fullText = extractText(el);
  let targetStart = 0;
  let targetEnd = fullText.length;

  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    const start = Number.isInteger(el.selectionStart) ? el.selectionStart : 0;
    const end = Number.isInteger(el.selectionEnd) ? el.selectionEnd : start;
    if (end > start) {
      targetStart = Math.max(0, Math.min(fullText.length, start));
      targetEnd = Math.max(targetStart, Math.min(fullText.length, end));
    } else {
      const sentence = findSentenceRange(fullText, start);
      targetStart = sentence.start;
      targetEnd = sentence.end;
    }
  } else {
    try {
      const sel = getSelectionFor(el);
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
        const { segments } = getContentEditableData(el);
        const startNode = sel.anchorNode;
        const endNode = sel.focusNode;
        const startSegment = segments.find((s) => s.node === startNode);
        const endSegment = segments.find((s) => s.node === endNode);
        if (startSegment && endSegment) {
          targetStart = startSegment.start + Math.max(0, sel.anchorOffset);
          targetEnd = endSegment.start + Math.max(0, sel.focusOffset);
          if (targetEnd < targetStart) {
            [targetStart, targetEnd] = [targetEnd, targetStart];
          }
        }
      } else {
        const caret = getCaretOffset(el);
        const sentence = findSentenceRange(fullText, caret ?? fullText.length);
        targetStart = sentence.start;
        targetEnd = sentence.end;
      }
    } catch (_) {
      const caret = getCaretOffset(el);
      const sentence = findSentenceRange(fullText, caret ?? fullText.length);
      targetStart = sentence.start;
      targetEnd = sentence.end;
    }
  }

  const contextStart = Math.max(0, targetStart - AI_CONTEXT_BEFORE_CHARS);
  const contextEnd = Math.min(fullText.length, targetEnd + AI_CONTEXT_AFTER_CHARS);
  return {
    targetText: fullText.slice(targetStart, targetEnd),
    contextBefore: fullText.slice(contextStart, targetStart),
    contextAfter: fullText.slice(targetEnd, contextEnd),
    targetStart,
    targetEnd,
  };
}

function findLastPrecedingSegmentEnd(node, segments) {
  if (typeof node.compareDocumentPosition === 'function') {
    const precedingFlag = typeof Node !== 'undefined' ? Node.DOCUMENT_POSITION_PRECEDING : 2;
    for (let i = segments.length - 1; i >= 0; i--) {
      if (node.compareDocumentPosition(segments[i].node) & precedingFlag) {
        return segments[i].end;
      }
    }
  }
  return 0;
}

function getCaretOffset(el) {
  try {
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      return el.selectionStart === el.selectionEnd ? el.selectionStart : null;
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
        if (offset === 0) {
          const firstInside = segments.find((s) => node === s.node || node.contains(s.node));
          if (firstInside) return firstInside.start;
          return findLastPrecedingSegmentEnd(node, segments);
        }
        const nextChild = node.childNodes[offset];
        if (offset > 0 && node.childNodes[offset - 1]?.tagName === 'BR' && nextChild) {
          const nextInside = segments.find((s) => nextChild === s.node || nextChild.contains(s.node));
          if (nextInside) return nextInside.start;
        }
        for (let k = Math.min(offset - 1, node.childNodes.length - 1); k >= 0; k--) {
          const prevChild = node.childNodes[k];
          if (!prevChild) continue;
          const inside = segments.filter((s) => prevChild === s.node || prevChild.contains(s.node));
          if (inside.length > 0) return inside[inside.length - 1].end;
        }
        return findLastPrecedingSegmentEnd(node, segments);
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
          new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: replacement })
        );
      }
      return true;
    }

    if (el.isContentEditable) {
      const { segments } = getContentEditableData(el);
      const startSeg =
        segments.find((s) => span.start >= s.start && span.start < s.end) ||
        segments.find((s) => span.start === s.end);
      const endSeg =
        segments.find((s) => span.end > s.start && span.end <= s.end) ||
        segments.find((s) => span.end === s.start);

      if (!startSeg || !endSeg) return false;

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
          new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: replacement })
        );
      }
      return true;
    }
    return false;
  } finally {
    isAutoApplying = false;
  }
}

function applySuggestion(el, span, replacement, rule = '') {
  const original = extractText(el).slice(span.start, span.end).trim();
  applySingleSpan(el, span, replacement);
  if (original) sendLearnCorrection(original, replacement, rule, 2);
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
    if (original) sendLearnCorrection(original, replacement, lint.rule, 2);
  }
  scheduleCheck(el);
}

function filterIgnoredLints(text, lints) {
  return (lints || []).filter((lint) => {
    if (isProtectedSpan(text, lint.span)) return false;
    const rawWord = text.slice(lint.span.start, lint.span.end).trim();
    const lowerWord = rawWord.toLowerCase();
    if (sessionIgnored.has(lowerWord)) return false;
    if (lint.rule === 'ortografia') {
      if (isBuiltinTechWord(rawWord)) return false;
      if (ignoredWords.has(lowerWord)) return false;
      if (isLikelyProperNoun(text, lint.span, lint.suggestions)) return false;
      if (isValidVerbInflection(rawWord, lint.suggestions)) return false;
    }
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

      for (const r of range.getClientRects()) {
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

  chrome.runtime.sendMessage(
    { type: 'ANALYZE_TEXT', text: sentText },
    (response) => {
      if (chrome.runtime.lastError || !response?.ok) return;
      if (!isExtensionEnabledHere() || !isElementFocused(el)) return;
      if (extractText(el) !== sentText || getCaretOffset(el) !== origCaret || isComposing) return;

      const filtered = filterIgnoredLints(sentText, response.lints);
      const readyToFix = filtered.filter((lint) => {
        if (!canAutoCorrectLint(sentText, lint)) return false;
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
          if (applySingleSpan(el, lint.span, replacement)) {
            if (origLower) {
              fixedOriginals.push(origLower);
              fixes.push({ original: origLower, correction: replacement, rule: lint.rule });
            }
            totalDelta += replacement.length - (lint.span.end - lint.span.start);
          }
        }

        if (fixes.length > 0 || totalDelta !== 0) {
          const newCaret = origCaret + totalDelta;
          setCaretOffset(el, newCaret);
          lastAutoFix = { el, words: fixedOriginals, fixes, time: Date.now() };
          applyAutoPunctuation(el, extractText(el), newCaret);
          if (pendingAi?.el === el) {
            clearTimeout(aiTimer);
            pendingAi = null;
          }
        }
        if (filtered.length > ordered.length) {
          scheduleCheck(el);
        } else {
          hideUI();
        }
        syncLocalEdit(el, sentText);
        return;
      }

      if (applyAutoPunctuation(el, sentText, origCaret)) {
        if (filtered.length > 0) scheduleCheck(el);
        else hideUI();
        syncLocalEdit(el, sentText);
        return;
      }

      renderLints(el, filtered, response.ms);
    }
  );
}

function canReviewField(el, allowControl = false) {
  const ownsFocus = isElementFocused(el) || (allowControl && document.activeElement === uiHost);
  return el && el.isConnected && el === activeEl && ownsFocus && !privateField(el) &&
    !document.hidden && !isComposing && isExtensionEnabledHere();
}

function pauseConfigured(ai) {
  return ai.aiMode === 'default' ? Boolean(ai.workerUrl?.trim()) :
    Boolean(ai.baseUrl?.trim() && ai.model?.trim() &&
      (ai.apiKey?.trim() || ['custom', 'ollama'].includes(ai.provider)));
}

function sensitiveReview(text) {
  return /\b(?:senha|password|secret|bearer|token|api[ _-]?key|segredo|otp|pin|cpf|cvv|chave|c[oó]digo)\b|(?:\d[ .-]?){6,}|\S+@\S+|https?:\/\/|www\.|[A-Za-z0-9_-]{32,}/iu.test(text);
}

function reviewCurrent(el, snapshot) {
  if (!canReviewField(el, snapshot === aiSuggestion) || extractText(el) !== snapshot.sentText) return false;
  if (snapshot === aiSuggestion && document.activeElement === uiHost) return true;
  const current = buildAiReviewRequest(el);
  return current.targetStart === snapshot.targetStart && current.targetEnd === snapshot.targetEnd;
}

function cancelReview() {
  aiEdit = null;
  clearTimeout(aiTimer);
  pendingAi = null;
  aiRequestSeq++;
  aiLoading = false;
  aiSuggestion = null;
  aiError = '';
}

function requestAiReview(el, trigger, destination = reviewDestination(settings.ai)) {
  const pause = trigger === 'pause';
  const forceExpand = trigger === 'shortcut';
  if (!permitsReview(settings.ai, trigger, destination) || !isExtensionEnabledHere() ||
      !chrome.runtime?.id || !canReviewField(el)) return;
  clearTimeout(aiTimer);
  pendingAi = null;

  const sentText = extractText(el);
  const review = buildAiReviewRequest(el);
  if (pause && (!pauseConfigured(settings.ai) || sensitiveReview(sentText) || unsafeLine(sentText))) return;
  if (
    review.contextBefore.length + review.targetText.length + review.contextAfter.length > AI_MAX_CHARS
  ) {
    if (pause) return;
    clearTimeout(aiTimer);
    aiRequestSeq++;
    aiLoading = false;
    aiSuggestion = null;
    aiError = `Texto muito longo para revisão por IA (limite de ${AI_MAX_CHARS} caracteres).`;
    if (forceExpand) isMinimized = false;
    renderLints(el, currentLints, lastMs);
    return;
  }

  if (pause && settings.ai.aiMode === 'default' &&
      review.contextBefore.length + review.targetText.length + review.contextAfter.length > 2500) return;
  const trimmed = sentText.trim();
  const targetTrimmed = review.targetText.trim();
  if (!targetTrimmed) return;
  const wordCount = (targetTrimmed.match(/[\p{L}\p{N}]+/gu) || []).length;
  if (trimmed.length < 6 || wordCount < 2 || isLikelyEnglish(trimmed)) return;
  const reviewKey = JSON.stringify([review.targetStart, targetTrimmed]);
  if (pause && reviewKey === lastAiText) return;
  lastAiText = reviewKey;

  const reqId = ++aiRequestSeq;
  aiLoading = !pause;
  aiError = '';
  aiSuggestion = null;
  if (forceExpand) isMinimized = false;
  renderLints(el, currentLints, lastMs);

  chrome.runtime.sendMessage(
    { type: 'AI_REVIEW', trigger, destination, text: review.targetText, review },
    (res) => {
    if (reqId !== aiRequestSeq || !permitsReview(settings.ai, trigger, destination)) return;
    aiLoading = false;
    if (!reviewCurrent(el, { ...review, sentText })) {
      cancelReview();
      if (isElementFocused(el)) renderLints(el, currentLints, lastMs);
      return;
    }

    if (chrome.runtime.lastError || !res?.ok) {
      aiError = res?.error || 'Falha ao consultar IA.';
      renderLints(el, currentLints, lastMs);
      return;
    }

    const corrected = String(res.corrected || '').trim();
    if (!corrected || corrected === targetTrimmed) {
      if (forceExpand) {
        aiError = `IA: texto correto (${res.ms} ms)`;
        renderLints(el, currentLints, lastMs);
        setTimeout(() => {
          if (aiError.startsWith('IA: texto correto')) {
            aiError = '';
            renderLints(el, currentLints, lastMs);
          }
        }, 1600);
      } else {
        renderLints(el, currentLints, lastMs);
      }
      return;
    }

    aiSuggestion = {
      el, sentText, destination, reqId, trigger,
      original: review.targetText,
      corrected,
      ms: res.ms,
      targetStart: review.targetStart,
      targetEnd: review.targetEnd,
    };
    isMinimized = false;
    renderLints(el, currentLints, lastMs);
  });
}

function scheduleAiCheck(el) {
  clearTimeout(aiTimer);
  const destination = reviewDestination(settings.ai);
  if (!canReviewField(el) || !pauseConfigured(settings.ai) ||
      !permitsReview(settings.ai, 'pause', destination)) return;
  const snapshot = { el, sentText: extractText(el), ...buildAiReviewRequest(el) };
  pendingAi = snapshot;
  aiTimer = setTimeout(() => {
    if (pendingAi !== snapshot) return;
    pendingAi = null;
    if (reviewCurrent(el, snapshot)) requestAiReview(el, 'pause', destination);
  }, 1500);
}

// Uma correção local da mesma edição não reinicia o prazo de 1,5 s.
function syncLocalEdit(el, original) {
  if (pendingAi?.el === el && pendingAi.sentText === original) {
    Object.assign(pendingAi, { sentText: extractText(el) }, buildAiReviewRequest(el));
  }
  schedulePrediction(el);
}

function ensureUI() {
  if (uiHost) {
    if (!uiHost.isConnected && document.documentElement) {
      document.documentElement.appendChild(uiHost);
    }
    return;
  }

  uiHost = document.createElement('div');
  uiHost.style.cssText = 'all:initial;position:fixed;z-index:2147483647;pointer-events:none;top:0;left:0;width:0;height:0;overflow:visible;';
  const shadow = uiHost.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    .underline-layer { position: fixed; top: 0; left: 0; pointer-events: none; }
    .underline-mark { position: fixed; height: 2px; border-radius: 2px; background: rgba(251, 191, 36, 0.72); pointer-events: none; }
    .panel {
      position: fixed; pointer-events: auto; min-width: 230px; max-width: 320px;
      background: rgba(24, 24, 27, 0.94); backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
      color: #f4f4f5; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px;
      padding: 8px 11px; font: 12px/1.45 system-ui, -apple-system, sans-serif;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
      opacity: 0; transform: translateY(4px) scale(0.98);
      transition: opacity 140ms ease, transform 140ms ease; display: none;
    }
    .panel.visible { display: block; opacity: 1; transform: translateY(0) scale(1); }
    .header { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 10.5px; color: #a1a1aa; margin-bottom: 6px; }
    .header-left, .header-right { display: flex; align-items: center; gap: 6px; }
    .dot { width: 6px; height: 6px; border-radius: 50%; background: #4ade80; flex-shrink: 0; }
    .fix-all {
      background: rgba(22, 101, 52, 0.45); color: #86efac; border: 1px solid rgba(74, 222, 128, 0.25);
      border-radius: 999px; padding: 1px 8px; font: 10.5px/1.4 system-ui, -apple-system, sans-serif;
      cursor: pointer; white-space: nowrap;
    }
    .fix-all:hover { background: rgba(22, 101, 52, 0.75); }
    .toggle-btn {
      display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px;
      border-radius: 6px; background: transparent; color: #a1a1aa; border: 1px solid transparent; cursor: pointer; padding: 0;
    }
    .toggle-btn:hover { background: rgba(255, 255, 255, 0.08); color: #f4f4f5; }
    .item { padding: 6px 0; border-top: 1px solid rgba(255, 255, 255, 0.06); }
    .item:first-of-type { border-top: none; padding-top: 2px; }
    .msg { color: #e4e4e7; margin-bottom: 5px; }
    .actions { display: flex; flex-wrap: wrap; gap: 5px; }
    .btn {
      background: rgba(255, 255, 255, 0.06); color: #4ade80; border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 999px; padding: 2px 9px; font: 11.5px/1.4 system-ui, -apple-system, sans-serif; cursor: pointer;
    }
    .btn:hover { background: rgba(74, 222, 128, 0.14); border-color: rgba(74, 222, 128, 0.35); }
    .btn-ignore {
      background: transparent; color: #71717a; border: 1px solid rgba(255, 255, 255, 0.07);
      border-radius: 999px; padding: 2px 8px; font: 11px/1.4 system-ui, -apple-system, sans-serif; cursor: pointer;
    }
    .btn-ignore:hover { color: #e4e4e7; background: rgba(255, 255, 255, 0.06); }
    .review-actions button { min-height: 44px; font-size: 13px; border-radius: 8px; padding-inline: 12px; }
    .review-actions .btn-ignore { color: #c4c4cc; }
    .review-actions button:focus-visible { outline: 2px solid #4ade80; outline-offset: 1px; }
    .panel { max-height: calc(100vh - 36px); overflow-y: auto; overflow-wrap: anywhere; }
    .pill {
      position: fixed; pointer-events: auto; display: none; align-items: center; gap: 5px;
      height: 24px; padding: 0 8px 0 7px; border-radius: 999px;
      background: rgba(24, 24, 27, 0.92); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
      color: #e4e4e7; border: 1px solid rgba(255, 255, 255, 0.1); box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
      font: 11px/1 system-ui, -apple-system, sans-serif; cursor: pointer;
      opacity: 0; transform: scale(0.92); transition: opacity 140ms ease, transform 140ms ease, background 120ms ease;
    }
    .pill.visible { display: inline-flex; opacity: 1; transform: scale(1); }
    .pill:hover { background: rgba(39, 39, 42, 0.98); border-color: rgba(74, 222, 128, 0.4); }
    .pill-count { color: #4ade80; font-weight: 600; }
    .chevron { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .prediction {
      position: fixed;
      pointer-events: none;
      user-select: none;
      -webkit-user-select: none;
      display: none;
      align-items: center;
      margin: 0;
      padding: 0;
      border: 0;
      background: transparent;
      color: rgba(113, 113, 122, 0.72);
      font: 14px/1.4 system-ui, -apple-system, sans-serif;
      white-space: pre;
      overflow: hidden;
      text-overflow: clip;
      box-sizing: border-box;
    }
    .prediction.visible { display: inline-flex; }
    .prediction-mirror {
      position: fixed;
      top: -9999px;
      left: -9999px;
      visibility: hidden;
      pointer-events: none;
      margin: 0;
      padding: 0;
      border: 0;
      box-sizing: content-box;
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
    if (activeEl && (currentLints.length > 0 || aiSuggestion || aiLoading || aiError)) {
      renderLints(activeEl, currentLints, lastMs);
    }
  });

  predictionEl = document.createElement('div');
  predictionEl.className = 'prediction';
  predictionEl.setAttribute('aria-hidden', 'true');

  predictionMirror = document.createElement('div');
  predictionMirror.className = 'prediction-mirror';
  predictionMirror.setAttribute('aria-hidden', 'true');

  shadow.append(style, underlineLayer, uiPanel, uiPill, predictionEl, predictionMirror);
  document.documentElement.appendChild(uiHost);
}

function hideUI(cancelAi = false) {
  if (cancelAi) {
    cancelReview();
    clearPrediction();
  }
  currentLints = [];
  aiSuggestion = null;
  aiLoading = false;
  aiError = '';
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
      if (caretRect.width > 0 || caretRect.height > 0) return caretRect;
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
    hideUI(true);
    return;
  }

  const text = extractText(el);
  const filtered = filterIgnoredLints(text, lints);
  currentLints = filtered;
  lastMs = ms;

  const hasAiState = Boolean(aiSuggestion || aiLoading || aiError);
  if (filtered.length === 0 && !hasAiState) {
    hideUI();
    return;
}

  ensureUI();
  renderUnderlines(el, filtered);

  if (isMinimized) {
    uiPanel.classList.remove('visible');
    uiPill.innerHTML = `<span class="dot"></span><span class="pill-count">${filtered.length + (aiSuggestion ? 1 : 0)}</span><svg class="chevron" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg>`;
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

  if (aiLoading || aiError || aiSuggestion) {
    const aiBox = document.createElement('div');
    aiBox.className = 'item';

    if (aiLoading) {
      const msg = document.createElement('div');
      msg.className = 'msg';
      msg.style.color = '#a1a1aa';
      msg.textContent = '✨ Revisando com IA...';
      aiBox.appendChild(msg);
    } else if (aiError) {
      const okColor = aiError.startsWith('IA: texto correto') ? '#4ade80' : '#fda4af';
      const msg = document.createElement('div');
      msg.className = 'msg';
      msg.style.color = okColor;
      msg.textContent = aiError;
      aiBox.appendChild(msg);
    } else if (aiSuggestion) {
      const msg = document.createElement('div');
      msg.className = 'msg';
      const badge = document.createElement('span');
      badge.style.color = '#4ade80';
      badge.style.fontWeight = '600';
      badge.textContent = `IA (${aiSuggestion.ms} ms): `;
      msg.append(badge, document.createTextNode(aiSuggestion.corrected));

      const actions = document.createElement('div');
      actions.className = 'actions review-actions';
      msg.setAttribute('role', 'status');

      const applyBtn = document.createElement('button');
      applyBtn.className = 'btn';
      applyBtn.type = 'button';
      applyBtn.textContent = 'Aplicar';
      const suggestion = aiSuggestion;
      applyBtn.addEventListener('mousedown', e => e.preventDefault());
      applyBtn.addEventListener('click', e => {
        if (!e.isTrusted || suggestion !== aiSuggestion || suggestion.reqId !== aiRequestSeq ||
            suggestion.el !== el || !permitsReview(settings.ai, suggestion.trigger, suggestion.destination) ||
            !reviewCurrent(el, suggestion)) return;
        const { targetStart: start, targetEnd: end, corrected } = suggestion;
        hideUI(true);
        if (!applySingleSpan(el, { start, end }, corrected)) return;
        setCaretOffset(el, start + corrected.length);
        scheduleCheck(el);
      });

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'btn-ignore';
      dismissBtn.textContent = 'Dispensar';
      dismissBtn.addEventListener('mousedown', e => e.preventDefault());
      dismissBtn.addEventListener('click', e => {
        if (!e.isTrusted || suggestion !== aiSuggestion) return;
        cancelReview();
        renderLints(el, currentLints, lastMs);
      });

      actions.append(applyBtn, dismissBtn);
      aiBox.append(msg, actions);
    }

    uiPanel.appendChild(aiBox);
  }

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

function clearPrediction() {
  pendingPrediction = null;
  clearTimeout(predictionTimer);
  predictionRequestSeq++;
  predictionSuggestion = null;
  if (predictionEl) {
    predictionEl.classList.remove('visible');
    predictionEl.textContent = '';
  }
}

function parseCssPx(value) {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function getGhostColor(styleEl) {
  if (typeof window.getComputedStyle !== 'function' || !styleEl) {
    return 'rgba(113, 113, 122, 0.72)';
  }
  try {
    const color = window.getComputedStyle(styleEl).color || '';
    const match = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (match) {
      const r = Number(match[1]);
      const g = Number(match[2]);
      const b = Number(match[3]);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      return lum >= 140 ? 'rgba(212, 212, 224, 0.52)' : 'rgba(90, 90, 102, 0.56)';
    }
  } catch (_) {}
  return 'rgba(113, 113, 122, 0.72)';
}

function getVisibleClipRect(el, cs) {
  const elRect = el.getBoundingClientRect();
  let left = elRect.left + parseCssPx(cs?.borderLeftWidth) + parseCssPx(cs?.paddingLeft);
  let right = elRect.right - parseCssPx(cs?.borderRightWidth) - parseCssPx(cs?.paddingRight);
  let top = elRect.top + parseCssPx(cs?.borderTopWidth);
  let bottom = elRect.bottom - parseCssPx(cs?.borderBottomWidth);

  if (typeof window.getComputedStyle === 'function') {
    let curr = el.parentElement || el.getRootNode?.()?.host || null;
    let depth = 0;
    while (curr && curr instanceof Element && curr !== document.documentElement && depth < 32) {
      try {
        const ccs = window.getComputedStyle(curr);
        const clipX = /^(?:hidden|scroll|auto|clip)$/.test(ccs.overflowX || '');
        const clipY = /^(?:hidden|scroll|auto|clip)$/.test(ccs.overflowY || '');
        if (clipX || clipY) {
          const r = curr.getBoundingClientRect();
          if (clipX) {
            left = Math.max(left, r.left);
            right = Math.min(right, r.right);
          }
          if (clipY) {
            top = Math.max(top, r.top);
            bottom = Math.min(bottom, r.bottom);
          }
        }
      } catch (_) {}
      curr = curr.parentElement || curr.getRootNode?.()?.host || null;
      depth++;
    }
  }

  left = Math.max(0, left);
  right = Math.min(window.innerWidth, right);
  top = Math.max(0, top);
  bottom = Math.min(window.innerHeight, bottom);
  return { left, right, top, bottom };
}

function measureInputCaretRect(el, caret) {
  const elRect = el.getBoundingClientRect();
  const text = extractText(el);
  const before = Number.isInteger(caret) ? text.slice(0, caret) : text;

  if (typeof window.getComputedStyle !== 'function' || !predictionMirror) {
    const lastLine = before.slice(Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) + 1);
    const estimatedWidth = Math.min(Math.max(0, elRect.width - 16), lastLine.length * 7.2);
    return {
      left: Math.min(elRect.right - 16, elRect.left + estimatedWidth + 8),
      top: elRect.top + Math.max(4, (elRect.height - 20) / 2),
      height: 20,
      needsLeadingSpace: false,
      styleEl: el,
      cs: null,
    };
  }

  const cs = window.getComputedStyle(el);
  const borderLeft = parseCssPx(cs.borderLeftWidth);
  const borderRight = parseCssPx(cs.borderRightWidth);
  const borderTop = parseCssPx(cs.borderTopWidth);
  const borderBottom = parseCssPx(cs.borderBottomWidth);
  const padLeft = parseCssPx(cs.paddingLeft);
  const padRight = parseCssPx(cs.paddingRight);
  const padTop = parseCssPx(cs.paddingTop);
  const padBottom = parseCssPx(cs.paddingBottom);
  const isTextarea = el.tagName === 'TEXTAREA';

  const clientW = el.clientWidth > 0 ? el.clientWidth : Math.max(0, elRect.width - borderLeft - borderRight);
  const innerWidth = Math.max(1, clientW - padLeft - padRight);

  const ms = predictionMirror.style;
  ms.width = `${innerWidth}px`;
  ms.fontFamily = cs.fontFamily;
  ms.fontSize = cs.fontSize;
  ms.fontWeight = cs.fontWeight;
  ms.fontStyle = cs.fontStyle;
  ms.fontVariant = cs.fontVariant;
  ms.letterSpacing = cs.letterSpacing;
  ms.wordSpacing = cs.wordSpacing;
  ms.textTransform = cs.textTransform;
  ms.textIndent = cs.textIndent;
  ms.lineHeight = cs.lineHeight;
  ms.tabSize = cs.tabSize || '4';
  ms.direction = cs.direction || 'ltr';
  ms.textAlign = cs.textAlign || 'start';
  ms.whiteSpace = isTextarea ? 'pre-wrap' : 'pre';
  ms.overflowWrap = isTextarea ? 'break-word' : 'normal';
  ms.wordBreak = isTextarea ? (cs.wordBreak || 'normal') : 'normal';
  ms.overflow = isTextarea ? 'hidden' : 'visible';

  predictionMirror.textContent = '';
  predictionMirror.appendChild(document.createTextNode(before));
  const marker = document.createElement('span');
  marker.style.cssText = 'display:inline;padding:0;margin:0;border:0;';
  marker.textContent = '\u200B';
  predictionMirror.appendChild(marker);

  const mirrorRect = predictionMirror.getBoundingClientRect();
  const markerRect = marker.getBoundingClientRect();
  predictionMirror.textContent = '';

  const fontSizePx = parseCssPx(cs.fontSize) || 14;
  const parsedLineHeight = parseCssPx(cs.lineHeight);
  const lineHeight = markerRect.height > 1 ? markerRect.height : (parsedLineHeight || Math.round(fontSizePx * 1.25));
  const offsetX = markerRect.left - mirrorRect.left;
  const offsetY = markerRect.top - mirrorRect.top;

  const left = elRect.left + borderLeft + padLeft + offsetX - (el.scrollLeft || 0);
  let top;
  if (isTextarea) {
    top = elRect.top + borderTop + padTop + offsetY - (el.scrollTop || 0);
  } else {
    const contentTop = elRect.top + borderTop + padTop;
    const contentHeight = Math.max(lineHeight, elRect.height - borderTop - borderBottom - padTop - padBottom);
    top = contentTop + (contentHeight - lineHeight) / 2;
  }

  return { left, top, height: lineHeight, needsLeadingSpace: false, styleEl: el, cs };
}

function measureContentEditableCaretRect(el, caret) {
  const sel = getSelectionFor(el);
  if (!sel || sel.rangeCount === 0) return null;

  const range = sel.getRangeAt(0);
  let textNode = null;
  let localOffset = 0;

  if (range.startContainer?.nodeType === Node.TEXT_NODE && range.startOffset > 0) {
    textNode = range.startContainer;
    localOffset = range.startOffset;
  } else if (Number.isInteger(caret) && caret > 0) {
    const { segments } = getContentEditableData(el);
    const seg = segments.find((s) => caret > s.start && caret <= s.end);
    if (seg) {
      textNode = seg.node;
      localOffset = caret - seg.start;
    }
  }

  const styleEl =
    textNode?.parentElement ||
    (range.startContainer?.nodeType === Node.ELEMENT_NODE ? range.startContainer : el) ||
    el;
  const cs = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(styleEl) : null;

  if (textNode && localOffset > 0) {
    try {
      const charRange = document.createRange();
      charRange.setStart(textNode, localOffset - 1);
      charRange.setEnd(textNode, localOffset);
      const charRect = charRange.getBoundingClientRect();
      if (charRect && charRect.width > 0.5 && charRect.height > 1) {
        return {
          left: charRect.right,
          top: charRect.top,
          height: charRect.height,
          needsLeadingSpace: false,
          styleEl,
          cs,
        };
      }

      if (localOffset >= 2) {
        const prevRange = document.createRange();
        prevRange.setStart(textNode, localOffset - 2);
        prevRange.setEnd(textNode, localOffset - 1);
        const prevRect = prevRange.getBoundingClientRect();
        if (prevRect && prevRect.height > 1) {
          const collapsedRect = range.getBoundingClientRect();
          if (collapsedRect && collapsedRect.height > 1 && collapsedRect.left > prevRect.right + 0.5) {
            return {
              left: collapsedRect.left,
              top: collapsedRect.top,
              height: collapsedRect.height,
              needsLeadingSpace: false,
              styleEl,
              cs,
            };
          }
          return {
            left: prevRect.right,
            top: prevRect.top,
            height: prevRect.height,
            needsLeadingSpace: true,
            styleEl,
            cs,
          };
        }
      }
    } catch (_) {}
  }

  try {
    const collapsedRect = range.getBoundingClientRect();
    if (collapsedRect && (collapsedRect.width > 0 || collapsedRect.height > 0)) {
      return {
        left: collapsedRect.right || collapsedRect.left,
        top: collapsedRect.top,
        height: collapsedRect.height || 18,
        needsLeadingSpace: false,
        styleEl,
        cs,
      };
    }
  } catch (_) {}

  const elRect = el.getBoundingClientRect();
  return {
    left: elRect.left + parseCssPx(cs?.paddingLeft),
    top: elRect.top + parseCssPx(cs?.paddingTop),
    height: parseCssPx(cs?.lineHeight) || parseCssPx(cs?.fontSize) || 18,
    needsLeadingSpace: false,
    styleEl,
    cs,
  };
}

function positionPrediction(el, word) {
  if (!predictionEl || !el || !word) return false;

  const caret = getCaretOffset(el);
  const measured =
    el.tagName === 'TEXTAREA' || el.tagName === 'INPUT'
      ? measureInputCaretRect(el, caret)
      : measureContentEditableCaretRect(el, caret);

  if (!measured) {
    predictionEl.classList.remove('visible');
    return false;
  }

  const elCs = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(el) : null;
  const clip = getVisibleClipRect(el, elCs);
  const midY = measured.top + measured.height / 2;
  const availableWidth = clip.right - measured.left;

  if (
    typeof window.getComputedStyle === 'function' &&
    (midY < clip.top - 2 || midY > clip.bottom + 2 || measured.left < clip.left - 4 || availableWidth < 12)
  ) {
    predictionEl.classList.remove('visible');
    return false;
  }

  const ps = predictionEl.style;
  if (measured.cs) {
    ps.fontFamily = measured.cs.fontFamily;
    ps.fontSize = measured.cs.fontSize;
    ps.fontWeight = measured.cs.fontWeight;
    ps.fontStyle = measured.cs.fontStyle;
    ps.fontVariant = measured.cs.fontVariant;
    ps.letterSpacing = measured.cs.letterSpacing;
    ps.wordSpacing = measured.cs.wordSpacing;
    ps.textTransform = measured.cs.textTransform;
    ps.color = getGhostColor(measured.styleEl);
  }

  predictionEl.textContent = measured.needsLeadingSpace ? ` ${word}` : word;
  ps.top = `${Math.round(measured.top)}px`;
  ps.left = `${Math.round(measured.left)}px`;
  ps.height = `${Math.round(measured.height)}px`;
  ps.lineHeight = `${Math.round(measured.height)}px`;
  if (typeof window.getComputedStyle === 'function') {
    ps.maxWidth = `${Math.max(0, Math.floor(availableWidth))}px`;
  }
  predictionEl.classList.add('visible');
  ps.visibility = 'visible';
  return true;
}

function privateField(el) {
  const attrs = ['autocomplete', 'name', 'id', 'placeholder', 'aria-label', 'type']
    .map(key => el.getAttribute?.(key)).join(' ');
  return /password|senha|passcode|secret|token|otp|one-time|credit|cc-|cvv|pin\b|cpf|c[oó]digo|code|api.?key|email|url/i.test(attrs)
    || el.closest?.('pre, code, .monaco-editor, .CodeMirror, .cm-editor')
    || el.disabled || el.readOnly || (el.tagName === 'INPUT' && !ALLOWED_INPUT_TYPES.has(el.type || 'text'));
}

function unsafeLine(line) {
  return /[\/@_=<>{}$\x60]|\w\.\w|\b(?:senha|token|secret|password|bearer|chave|otp|pin|c[oó]digo|code|const|let|var|function|return|import|export|class|async|await|select|from|where)\b/i.test(line);
}

function learnCompletedWord(el, text, caret, event) {
  if (!event.isTrusted || event.inputType !== 'insertText' || !/^\s$/u.test(event.data) ||
      !settings.nextWordPrediction || settings.learning === false || privateField(el) ||
      !chrome.runtime?.id || !isElementFocused(el)) return;
  const line = text.slice(text.lastIndexOf('\n', caret - 1) + 1, caret - 1);
  if (unsafeLine(line) || isLikelyEnglish(line) || /[0-9]/.test(line) ||
      isProtectedSpan(text, { start: caret - 2, end: caret - 1 })) return;
  const match = line.match(/(?:^|\s)(?:(\p{L}{2,32})[ \u00a0]+)?(\p{L}{2,32})$/u);
  if (!match || /\p{Ll}\p{Lu}/u.test(match[0])) return;
  const word = match[2].toLowerCase();
  const previous = match[1]?.toLowerCase();
  if (ignoredWords.has(word) || sessionIgnored.has(word)) return;
  chrome.runtime.sendMessage({
    type: 'LEARN_WORD', word, previous: sessionIgnored.has(previous) ? undefined : previous,
  }, () => void chrome.runtime.lastError);
}

function isSafePredictionContext(el) {
  if (!el || privateField(el) || !isExtensionEnabledHere() || settings.nextWordPrediction !== true || isComposing || !isElementFocused(el)) {
    return null;
  }

  const text = extractText(el);
  const caret = getCaretOffset(el);
  if (!Number.isInteger(caret) || caret < 2 || caret > text.length) return null;

  // Permite texto em linhas abaixo (ex.: assinatura no Gmail), mas exige fim da linha atual
  const afterCaret = text.slice(caret);
  const nextNewline = afterCaret.search(/[\r\n]/);
  const restOfLine = nextNewline === -1 ? afterCaret : afterCaret.slice(0, nextNewline);
  if (/[^\u200B-\u200D\uFEFF]/.test(restOfLine)) return null;

  const before = text.slice(0, caret);
  if (!/(?:[ \u00a0]|(?:^|\s)\p{L}[\p{L}-]+)$/u.test(before)) return null;
  const lineStart = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r'));
  const line = before.slice(lineStart + 1);
  const trimmedLine = line.replace(/[\s\u00A0\u200B-\u200D\uFEFF]+$/, '');
  if (!trimmedLine || /[.!?;:…]$/.test(trimmedLine)) return null;

  const clauseStart = Math.max(
    trimmedLine.lastIndexOf('.'),
    trimmedLine.lastIndexOf('!'),
    trimmedLine.lastIndexOf('?'),
    trimmedLine.lastIndexOf(';'),
    trimmedLine.lastIndexOf(':')
  );
  const clause = clauseStart >= 0 ? trimmedLine.slice(clauseStart + 1) : trimmedLine;
  const words = clause.match(/[\p{L}]+(?:[-’'][\p{L}]+)*|[\p{N}]+/gu) || [];
  if (unsafeLine(line) || words.length < 1 || words.length > 500) return null;
  if (isLikelyEnglish(clause)) return null;

  return before;
}

function predictionSnapshot(el, context) {
  const selection = el.isContentEditable ? getSelectionFor(el) : null;
  return { el, context, text: extractText(el), node: selection?.anchorNode, offset: selection?.anchorOffset };
}

function stillCurrent(snapshot) {
  const { el, context, text, node, offset } = snapshot;
  const selection = el.isContentEditable ? getSelectionFor(el) : null;
  return isSafePredictionContext(el) === context && extractText(el) === text &&
    selection?.anchorNode === node && selection?.anchorOffset === offset;
}

function renderPrediction(el, word) {
  if (!word || !isSafePredictionContext(el)) {
    clearPrediction();
    return;
  }

  ensureUI();
  const context = isSafePredictionContext(el);
  const prefix = context.match(/[\p{L}-]+$/u)?.[0] || '';
  if (!/^\p{L}+(?:-\p{L}+)*$/u.test(word) ||
      word.toLowerCase() === prefix.toLowerCase() ||
      ignoredWords.has(word.toLowerCase())) return clearPrediction();
  const exactPrefix = !prefix || word.toLowerCase().startsWith(prefix.toLowerCase());
  const fullWord = prefix ? matchCasing(prefix, word) : word;
  const suffix = exactPrefix && prefix ? fullWord.slice(prefix.length) : fullWord;
  const display = exactPrefix || !prefix ? suffix : `→ ${fullWord}`;
  predictionSuggestion = {
    ...predictionSnapshot(el, context),
    prefix,
    word: fullWord,
    suffix,
    exactPrefix,
  };
  if (!positionPrediction(el, display)) {
    predictionSuggestion = null;
  }
}

function acceptPrediction() {
  if (!predictionSuggestion) return false;
  const { el, word } = predictionSuggestion;
  if (!stillCurrent(predictionSuggestion)) {
    clearPrediction();
    return false;
  }

  const caret = getCaretOffset(el);
  if (!Number.isInteger(caret)) {
    clearPrediction();
    return false;
  }

  const { context, prefix, exactPrefix } = predictionSuggestion;
  const start = caret - prefix.length;
  const sentenceStart = /(?:^|[.!?\n])[\s\u200B-\u200D\uFEFF]*$/u.test(context.slice(0, start));
  const full = exactPrefix && prefix ? prefix + predictionSuggestion.suffix : word;
  const replacement = settings.autoPunctuation && sentenceStart ? capitalizeInitial(full) : full;
  let capitalize = exactPrefix && replacement !== full && prefix.length > 0;
  if (capitalize && el.isContentEditable) {
    const { segments } = getContentEditableData(el);
    if (!segments.some(seg => seg.start <= start && seg.end >= caret)) {
      // Não apague os elementos de formatação que dividem o prefixo.
      if (!applySingleSpan(el, { start, end: start + 1 }, replacement[0])) return false;
      capitalize = false;
    }
  }
  const span = exactPrefix
    ? { start: capitalize ? start : caret, end: caret }
    : { start, end: caret };
  const inserted = exactPrefix
    ? (capitalize || !prefix ? replacement : predictionSuggestion.suffix)
    : replacement;
  if (!applySingleSpan(el, span, inserted)) {
    clearPrediction();
    return false;
  }
  setCaretOffset(el, start + replacement.length);
  hideUI(true);
  scheduleCheck(el);
  return true;
}

function schedulePrediction(el) {
  clearPrediction();
  if (!chrome.runtime?.id) return;

  const context = isSafePredictionContext(el);
  if (!context) {
    return;
  }

  const seq = predictionRequestSeq;
  pendingPrediction = predictionSnapshot(el, context);
  const snippet = context.split(/[\r\n]/).pop().slice(-Math.max(240, context.match(/[\p{L}-]+$/u)?.[0].length || 0));
  predictionTimer = setTimeout(() => {
    if (seq !== predictionRequestSeq) return;
    if (!stillCurrent(pendingPrediction)) return clearPrediction();
    chrome.runtime.sendMessage(
      { type: 'PREDICT_NEXT', text: snippet },
      (response) => {
        if (seq !== predictionRequestSeq) return;
        const snapshot = pendingPrediction;
        pendingPrediction = null;
        if (chrome.runtime.lastError || !response?.ok || !stillCurrent(snapshot)) return;
        renderPrediction(el, response.word);
      }
    );
  }, PREDICT_DEBOUNCE_MS);
}

function scheduleCheck(el) {
  clearTimeout(debounceTimer);
  if (!isExtensionEnabledHere()) {
    hideUI(true);
    return;
  }

  debounceTimer = setTimeout(() => {
    if (!isExtensionEnabledHere() || !chrome.runtime?.id || !isElementFocused(el)) return;

    const text = extractText(el);
    if (!text.trim() || isLikelyEnglish(text)) {
      hideUI();
      return;
    }

    chrome.runtime.sendMessage({ type: 'ANALYZE_TEXT', text }, (response) => {
      if (chrome.runtime.lastError || !response?.ok) return;
      if (!isExtensionEnabledHere() || !isElementFocused(el) || extractText(el) !== text) return;
      const caret = getCaretOffset(el);
      const typing = settings.nextWordPrediction && caret && /\p{L}$/u.test(text.slice(0, caret));
      const visible = typing ? response.lints.filter(lint =>
        lint.span.start >= caret || lint.span.end < caret) : response.lints;
      renderLints(el, visible, response.ms);
    });
  }, DEBOUNCE_MS);
}

function scheduleReposition() {
  if (repositionRaf !== null) return;
  const panelOpen = uiPanel?.classList.contains('visible');
  const pillOpen = uiPill?.classList.contains('visible');
  const predOpen = Boolean(predictionSuggestion);
  if (!panelOpen && !pillOpen && !predOpen) return;

  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
  repositionRaf = raf(() => {
    repositionRaf = null;
    if (!activeEl || !isElementFocused(activeEl)) {
      hideUI(true);
      return;
    }
    const rect = activeEl.getBoundingClientRect();
    const offscreen =
      rect.bottom < 0 ||
      rect.top > window.innerHeight ||
      rect.right < 0 ||
      rect.left > window.innerWidth;
    if (offscreen) {
      if (underlineLayer) underlineLayer.textContent = '';
    } else {
      renderUnderlines(activeEl, currentLints);
    }
    if (uiPanel?.classList.contains('visible')) positionTarget(activeEl, uiPanel);
    if (uiPill?.classList.contains('visible')) positionTarget(activeEl, uiPill);
    if (predictionSuggestion && predictionSuggestion.el === activeEl) {
      if (!stillCurrent(predictionSuggestion)) {
        clearPrediction();
      } else {
        positionPrediction(activeEl, predictionSuggestion.word);
      }
    }
  });
}

function syncPredictionWithSelection() {
  const snapshot = predictionSuggestion || pendingPrediction;
  if (!snapshot || isAutoApplying) return;
  if (!stillCurrent(snapshot)) {
    clearPrediction();
  }
}

window.addEventListener('scroll', scheduleReposition, { capture: true, passive: true });
window.addEventListener('resize', scheduleReposition, { passive: true });
document.addEventListener('selectionchange', syncPredictionWithSelection, true);
document.addEventListener('mouseup', syncPredictionWithSelection, true);
document.addEventListener('keyup', (event) => {
  if (
    predictionSuggestion &&
    ['ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)
  ) {
    syncPredictionWithSelection();
  }
}, true);

document.addEventListener('beforeinput', event => {
  const el = resolveEditableTarget(event);
  aiEdit = event.isTrusted && !isAutoApplying && canReviewField(el) && !event.isComposing &&
    settings.ai?.enabled && settings.ai.autoAfterPause && pauseConfigured(settings.ai)
    ? { el, text: extractText(el) } : null;
}, true);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) hideUI(true);
});
window.addEventListener('blur', () => hideUI(true));

document.addEventListener('compositionstart', () => {
  hideUI(true);
  isComposing = true;
  clearPrediction();
}, true);
document.addEventListener('compositionend', () => { isComposing = false; }, true);

document.addEventListener(
  'keydown',
  (event) => {
    if (!isExtensionEnabledHere() || !activeEl) return;
    if (event.isComposing || isComposing) return clearPrediction();
    if (event.isTrusted && !event.repeat && event.altKey && !event.ctrlKey && !event.metaKey &&
        !event.shiftKey && event.key?.toLowerCase() === 'i' && settings.ai?.enabled) {
      event.preventDefault();
      requestAiReview(activeEl, 'shortcut');
      return;
    }
    if (
      (event.key === 'Tab' || event.key === 'ArrowRight') &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      predictionSuggestion
    ) {
      if (acceptPrediction()) {
        event.preventDefault();
        event.stopPropagation?.();
        return;
      }
    }

    const panelOpen = uiPanel?.classList.contains('visible');
    const pillOpen = uiPill?.classList.contains('visible');
    const hasPrediction = Boolean(pendingPrediction || predictionSuggestion || predictionEl?.classList.contains('visible'));

    if (event.key === 'Escape' && (panelOpen || pillOpen || hasPrediction)) {
      event.preventDefault();
      if (event.isTrusted && predictionSuggestion && stillCurrent(predictionSuggestion)) {
        chrome.runtime.sendMessage(
          { type: 'PREDICTION_DISMISSED', word: predictionSuggestion.word.toLowerCase() },
          () => void chrome.runtime.lastError
        );
      }
      if (panelOpen || pillOpen) {
        hideUI(true);
      } else {
        clearPrediction();
      }
      return;
    }

    if (!panelOpen && !pillOpen) return;

    if (currentLints.length === 0) return;

    if (event.altKey && event.key === 'Enter') {
      const actionable = getActionableLints(currentLints);
      if (actionable.length === 0) return;
      event.preventDefault();
      if (actionable.length >= 2) {
        applyAllSuggestions(activeEl, currentLints);
      } else {
        applySuggestion(activeEl, actionable[0].span, actionable[0].suggestions[0], actionable[0].rule);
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
        lastAiText = '';
        isMinimized = true;
        hideUI(true);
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
  event => {
    clearPrediction();
    if (aiSuggestion && event.relatedTarget === uiHost && uiHost) return;
    cancelReview();
    setTimeout(() => {
      if (!activeEl || (!isElementFocused(activeEl) && document.activeElement !== uiHost)) hideUI(true);
    }, 120);
  },
  true
);

document.addEventListener(
  'input',
  (event) => {
    if (!isExtensionEnabledHere()) return;
    clearPrediction();
    if (isAutoApplying || isComposing || event.isComposing) return;

    const target = resolveEditableTarget(event);
    if (!target) return;
    if (activeEl !== target) lastAutoFix = null;
    activeEl = target;

    if (event.inputType === 'historyUndo') {
      if (lastAutoFix && lastAutoFix.el === target && Date.now() - lastAutoFix.time < 8000) {
        for (const w of lastAutoFix.words) sessionIgnored.add(w);
        if (chrome.runtime?.id && lastAutoFix.fixes?.length) {
          chrome.runtime.sendMessage(
            { type: 'UNDO_CORRECTION', fixes: lastAutoFix.fixes },
            () => void chrome.runtime.lastError
          );
        }
        lastAutoFix = null;
      }
      hideUI(true);
      return;
    }

    const edit = aiEdit;
    const hadReview = aiSuggestion || aiLoading || aiError;
    cancelReview();
    if (hadReview) renderLints(target, currentLints, lastMs);
    schedulePrediction(target);
    if (event.isTrusted && edit?.el === target && edit.text !== extractText(target) &&
        event.inputType !== 'historyRedo') scheduleAiCheck(target);

    const isInsertion = !event.inputType || event.inputType.startsWith('insert');
    if (isInsertion) {
      const text = extractText(target);
      const caret = getCaretOffset(target);
      if (caret !== null && caret > 0 && WORD_DELIMITERS.test(text[caret - 1])) {
        if (tryDoubleSpacePeriod(target, text, caret)) {
          syncLocalEdit(target, text);
          return;
        }
        if (tryExpandShortcutOrSlang(target, text, caret)) {
          syncLocalEdit(target, text);
          return;
        }
        learnCompletedWord(target, text, caret, event);
        if (settings.autoCorrect) {
          runAutoCorrect(target, text, caret);
          return;
        }
        if (applyAutoPunctuation(target, text, caret)) {
          syncLocalEdit(target, text);
          return;
        }
      }
    }

    scheduleCheck(target);
  },
  true
);