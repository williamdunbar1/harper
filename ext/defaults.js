(function (root) {
  'use strict';

  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const AI_MAX_CHARS = 4000;
  const AI_CONTEXT_BEFORE_CHARS = 500;
  const AI_CONTEXT_AFTER_CHARS = 500;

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
    expandSlang: true,
    skipEnglish: true,
    disabledSites: Object.freeze([]),
    enabledSites: Object.freeze([]),
    shortcuts: Object.freeze({
      '/pix': 'Chave Pix: ',
    }),
    slang: SLANG_MAP,
    ai: Object.freeze({
      enabled: false,
      autoAfterPause: false,
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      apiKey: '',
      baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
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
    return {
      ...DEFAULT_SETTINGS,
      ...src,
      disabledSites: Array.isArray(src.disabledSites)
        ? src.disabledSites.filter((s) => typeof s === 'string')
        : [],
      enabledSites: Array.isArray(src.enabledSites)
        ? src.enabledSites.filter((s) => typeof s === 'string')
        : [],
      shortcuts: sanitizeStringMap(src.shortcuts, DEFAULT_SETTINGS.shortcuts),
      slang: sanitizeStringMap(src.slang, SLANG_MAP),
      ai: { ...DEFAULT_SETTINGS.ai, ...rawAi },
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

  root.HARPER_DEFAULTS = Object.freeze({
    FORBIDDEN_KEYS,
    AI_MAX_CHARS,
    AI_CONTEXT_BEFORE_CHARS,
    AI_CONTEXT_AFTER_CHARS,
    SLANG_MAP,
    AI_PROVIDERS,
    DEFAULT_SETTINGS,
    sanitizeStringMap,
    mergeSettings,
    getOriginPermissionInfo,
  });
})(globalThis);
