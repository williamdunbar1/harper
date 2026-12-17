(function (root) {
  'use strict';

  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const AI_MAX_CHARS = 4000;
  const AI_CONTEXT_BEFORE_CHARS = 500;
  const AI_CONTEXT_AFTER_CHARS = 500;
  const DEFAULT_AI_WORKER_URL = 'https://harper-ptbr-ai-worker.williamjmd16.workers.dev';

  const SLANG_MAP = Object.freeze({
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
  });

  const AI_PROVIDERS = Object.freeze({
    groq: Object.freeze({
      url: 'https://api.groq.com/openai/v1/chat/completions',
      model: 'llama-3.3-70b-versatile',
      needsKey: true,
    }),
    gemini: Object.freeze({
      url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      model: 'gemini-2.5-flash',
      needsKey: true,
    }),
    openai: Object.freeze({
      url: 'https://api.openai.com/v1/chat/completions',
      model: 'gpt-4o-mini',
      needsKey: true,
    }),
    openrouter: Object.freeze({
      url: 'https://openrouter.ai/api/v1/chat/completions',
      model: 'google/gemini-2.5-flash',
      needsKey: true,
    }),
    ollama: Object.freeze({
      url: 'http://localhost:11434/v1/chat/completions',
      model: 'qwen2.5:7b',
      needsKey: false,
    }),
    custom: Object.freeze({
      url: '',
      model: '',
      needsKey: false,
    }),
  });

  const PRESET_HTTPS_HOSTS = new Set([
    DEFAULT_AI_WORKER_URL.slice("https://".length),
    'api.groq.com',
    'generativelanguage.googleapis.com',
    'api.openai.com',
    'openrouter.ai',
  ]);
  const PRESET_HTTP_HOSTS = new Set(['localhost', '127.0.0.1']);

  const DEFAULT_SETTINGS = Object.freeze({
    mode: 'all',
    autoCorrect: true,
    autoPunctuation: true,
    nextWordPrediction: true,
    expandSlang: true,
    skipEnglish: true,
    disabledSites: Object.freeze([]),
    enabledSites: Object.freeze([]),
    shortcuts: Object.freeze({
      '/pix': 'Chave Pix: ',
    }),
    slang: SLANG_MAP,
    ai: Object.freeze({
      aiMode: 'default',
      enabled: true,
      autoAfterPause: true,
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      apiKey: '',
      baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
      workerUrl: DEFAULT_AI_WORKER_URL,
    }),
  });

  function sanitizeStringMap(raw, fallback) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ...fallback };
    }
    const out = {};
    for (const key of Object.keys(raw)) {
      if (!FORBIDDEN_KEYS.has(key) && typeof raw[key] === 'string') {
        out[key] = raw[key];
      }
    }
    return out;
  }

  function mergeSettings(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const rawAi = src.ai && typeof src.ai === 'object' && !Array.isArray(src.ai) ? src.ai : {};
    const hasLegacyKey = typeof rawAi.apiKey === 'string' && rawAi.apiKey.trim().length > 0;
    const otherUrl = rawAi.baseUrl && rawAi.baseUrl !== DEFAULT_SETTINGS.ai.baseUrl;
    const legacyCustom = hasLegacyKey || rawAi.autoAfterPause === true ||
      (rawAi.provider && rawAi.provider !== 'groq') || otherUrl;
    const aiMode = ['custom', 'default'].includes(rawAi.aiMode)
      ? rawAi.aiMode : legacyCustom ? 'custom' : 'default';
    const ai = { ...DEFAULT_SETTINGS.ai, ...rawAi, aiMode };
    if (!String(ai.workerUrl || "").trim()) ai.workerUrl = DEFAULT_AI_WORKER_URL;
    ai.enabled = !Object.hasOwn(rawAi, 'enabled') || rawAi.enabled === true;
    // O modo padrão antigo sempre gravava false junto de customAutoAfterPause.
    // Um false isolado ou uma preferência nova explícita continua manual.
    const forcedOff = rawAi.aiMode === 'default' && rawAi.autoAfterPause === false &&
      Object.hasOwn(rawAi, 'customAutoAfterPause') && !Object.hasOwn(rawAi, 'defaultAutoAfterPause');
    ai.defaultAutoAfterPause = aiMode === 'default' && !forcedOff
      ? (rawAi.autoAfterPause ?? rawAi.defaultAutoAfterPause ?? true) === true
      : (rawAi.defaultAutoAfterPause ?? true) === true;
    ai.customAutoAfterPause = aiMode === 'custom'
      ? (rawAi.autoAfterPause ?? rawAi.customAutoAfterPause ?? true) === true
      : (rawAi.customAutoAfterPause ?? true) === true;
    ai.autoAfterPause = aiMode === 'custom' ? ai.customAutoAfterPause : ai.defaultAutoAfterPause;
    if (aiMode === 'custom') {
      if (!rawAi.provider && otherUrl) ai.provider = 'custom';
      const preset = AI_PROVIDERS[ai.provider];
      if (!rawAi.baseUrl) ai.baseUrl = preset?.url || '';
      if (!rawAi.model) ai.model = preset?.model || '';
    }
    return {
      ...DEFAULT_SETTINGS,
      ...src,
      nextWordPrediction:
        typeof src.nextWordPrediction === 'boolean'
          ? src.nextWordPrediction
          : DEFAULT_SETTINGS.nextWordPrediction,
      disabledSites: Array.isArray(src.disabledSites)
        ? src.disabledSites.filter((s) => typeof s === 'string')
        : [],
      enabledSites: Array.isArray(src.enabledSites)
        ? src.enabledSites.filter((s) => typeof s === 'string')
        : [],
      shortcuts: sanitizeStringMap(src.shortcuts, DEFAULT_SETTINGS.shortcuts),
      slang: sanitizeStringMap(src.slang, SLANG_MAP),
      ai,
    };
  }

  function getOriginPermissionInfo(rawUrl) {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) {
      return {
        valid: false,
        isPreset: false,
        hostname: '',
        originPattern: '',
        error: 'Informe o endpoint primeiro.',
      };
    }

    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_) {
      return {
        valid: false,
        isPreset: false,
        hostname: '',
        originPattern: '',
        error: 'URL do endpoint inválida.',
      };
    }

    const hostname = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'https:') {
      return {
        valid: true,
        isPreset: PRESET_HTTPS_HOSTS.has(hostname),
        hostname,
        originPattern: `https://${hostname}/*`,
        error: '',
      };
    }
    if (parsed.protocol === 'http:' && PRESET_HTTP_HOSTS.has(hostname)) {
      return {
        valid: true,
        isPreset: true,
        hostname,
        originPattern: `http://${hostname}/*`,
        error: '',
      };
    }

    return {
      valid: false,
      isPreset: false,
      hostname,
      originPattern: '',
      error: 'Use HTTPS para endpoints externos (HTTP permitido apenas para localhost/127.0.0.1).',
    };
  }

  function reviewDestination(ai) {
    return JSON.stringify(ai.aiMode === 'default'
      ? ['default', ai.workerUrl]
      : ['custom', ai.provider, ai.baseUrl, ai.model]);
  }

  function permitsReview(ai, trigger, destination) {
    return ai.enabled === true && destination === reviewDestination(ai) &&
      (trigger === 'shortcut' || (trigger === 'pause' && ai.autoAfterPause === true));
  }

  function sanitizePairs(raw) {
    const pairs = Object.create(null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return pairs;
    let size = 0;
    for (const [key, count] of Object.entries(raw)) {
      if (!/^[a-zà-öø-ÿ]{2,32} [a-zà-öø-ÿ]{2,32}$/u.test(key) ||
          !Number.isSafeInteger(count) || count < 1) continue;
      pairs[key] = count;
      if (++size === 2500) break;
    }
    return pairs;
  }

  root.HARPER_DEFAULTS = Object.freeze({
    sanitizePairs,
    FORBIDDEN_KEYS,
    AI_MAX_CHARS,
    AI_CONTEXT_BEFORE_CHARS,
    AI_CONTEXT_AFTER_CHARS,
    DEFAULT_AI_WORKER_URL,
    SLANG_MAP,
    AI_PROVIDERS,
    DEFAULT_SETTINGS,
    sanitizeStringMap,
    mergeSettings,
    reviewDestination, permitsReview,
    getOriginPermissionInfo,
  });
})(globalThis);
