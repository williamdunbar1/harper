const REVIEW_PROMPT = `Você é um revisor de português brasileiro para mensagens de chat e atendimento.
Corrija somente o trecho marcado, preservando sentido, tom, contexto, nomes, números, links e quebras de linha.
Corrija ortografia, acentuação, pontuação, crase, regência e concordância sem reescrever texto correto.
Responda apenas com o trecho final corrigido, sem aspas, contexto, explicações ou markdown.
Preserve termos técnicos, siglas e palavras em inglês comuns no português brasileiro.`;

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

function dayKey() {
  return new Date().toISOString().slice(0, 10);
}

function secondsUntilTomorrow() {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  tomorrow.setUTCHours(0, 0, 0, 0);
  return Math.max(1, Math.ceil((tomorrow.getTime() - now.getTime()) / 1000));
}

function getAllowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = getAllowedOrigins(env);
  const isChromeExtension = /^chrome-extension:\/\/[a-z0-9-]+$/i.test(origin);
  let allowOrigin = '';
  if (!origin) allowOrigin = '*';
  else if (allowed.length === 0 && isChromeExtension) allowOrigin = origin;
  else if (allowed.includes(origin)) allowOrigin = origin;
  else if (allowed.includes('*')) allowOrigin = '*';

  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Harper-Client-Id',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Expose-Headers': 'X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After, X-Upstream-Retry-After, X-Groq-RateLimit-Limit-Requests, X-Groq-RateLimit-Remaining-Requests, X-Groq-RateLimit-Limit-Tokens, X-Groq-RateLimit-Remaining-Tokens',
  };
  if (allowOrigin) headers['Access-Control-Allow-Origin'] = allowOrigin;
  return { headers, allowed: !origin || Boolean(allowOrigin) };
}

const UPSTREAM_RATE_HEADERS = Object.freeze({
  'x-ratelimit-limit-requests': 'X-Groq-RateLimit-Limit-Requests',
  'x-ratelimit-remaining-requests': 'X-Groq-RateLimit-Remaining-Requests',
  'x-ratelimit-limit-tokens': 'X-Groq-RateLimit-Limit-Tokens',
  'x-ratelimit-remaining-tokens': 'X-Groq-RateLimit-Remaining-Tokens',
});

function safeRateLimitValue(value) {
  const clean = String(value || '').trim();
  return /^\d{1,12}$/.test(clean) ? clean : '';
}

function upstreamRateHeaders(response) {
  const headers = {};
  for (const [source, destination] of Object.entries(UPSTREAM_RATE_HEADERS)) {
    const value = safeRateLimitValue(response.headers.get(source));
    if (value) headers[destination] = value;
  }
  const retryAfter = String(response.headers.get('retry-after') || '').trim();
  if (/^\d{1,6}$/.test(retryAfter) ||
      /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(retryAfter)) {
    headers['X-Upstream-Retry-After'] = retryAfter;
  }
  return headers;
}

function logAttempt({ model, mode, outcome, status, usage, rateHeaders }) {
  console.info(JSON.stringify({
    event: 'ai_attempt',
    model,
    input_tokens: Number.isSafeInteger(usage?.prompt_tokens) ? usage.prompt_tokens : null,
    output_tokens: Number.isSafeInteger(usage?.completion_tokens) ? usage.completion_tokens : null,
    mode,
    outcome,
    status,
    rate_limits: rateHeaders,
  }));
}

function protectedLiterals(text) {
  const literals = [];
  const addMatches = (pattern) => {
    for (const match of String(text).matchAll(pattern)) literals.push(match[0]);
  };
  addMatches(/https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/giu);
  addMatches(/"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|«[^»]*»/gu);
  addMatches(/(?<!\w)\d+(?:[.,:/-]\d+)*(?!\w)/gu);
  for (const match of String(text).matchAll(/\b[\p{Lu}][\p{L}'’-]*(?:\s+[\p{Lu}][\p{L}'’-]*)*/gu)) {
    const previous = String(text).slice(0, match.index).trimEnd();
    const atSentenceStart = !previous || /[!?]\s*$/.test(previous) ||
      (/\.\s*$/.test(previous) && !/\b(?:Dr|Dra|Sr|Sra|Prof)\.\s*$/i.test(previous));
    if (!atSentenceStart) literals.push(match[0]);
  }
  return literals;
}

function safeCorrection(targetText, corrected) {
  if (!corrected || corrected.length > Math.min(2500, targetText.length * 4 + 80)) return false;
  return protectedLiterals(targetText).every((literal) => {
    const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(corrected);
  });
}

// A single SQLite-backed Durable Object reserves all three budgets together.
export class DailyQuota {
  constructor(state, env) {
    this.storage = state.storage;
    this.env = env;
    this.storage.sql.exec('CREATE TABLE IF NOT EXISTS counts (identity TEXT PRIMARY KEY, day TEXT, n INTEGER NOT NULL)');
  }

  async fetch(request) {
    const { ip, client } = await request.json();
    const limit = Number(this.env.DAILY_LIMIT);
    const total = Number(this.env.GLOBAL_DAILY_LIMIT);
    if (![limit, total].every(n => Number.isSafeInteger(n) && n > 0)) {
      return jsonResponse({ error: 'Configuração de cota inválida.' }, 503);
    }
    const result = this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      const today = dayKey();
      const keys = ['global', 'ip:' + ip, 'client:' + client];
      const rows = sql.exec('SELECT identity, day, n FROM counts WHERE identity IN (?, ?, ?)', ...keys).toArray();
      const global = rows.find(row => row.identity === 'global');
      if (global && global.day !== today) sql.exec('DELETE FROM counts');
      const available = keys.map((key, i) => {
        const row = rows.find(r => r.identity === key && r.day === today);
        return (i === 0 ? total : limit) - (row?.n ?? 0);
      });
      const remaining = Math.min(...available);
      const limitingIndex = available.indexOf(remaining);
      const applicableLimit = limitingIndex === 0 ? total : limit;
      if (remaining <= 0) return { allowed: false, limit: applicableLimit, remaining: 0 };
      for (const key of keys) {
        sql.exec('INSERT INTO counts VALUES (?, ?, 1) ON CONFLICT(identity) DO UPDATE SET n = n + 1', key, today);
      }
      return { allowed: true, limit: applicableLimit, remaining: remaining - 1 };
    });
    return jsonResponse(result);
  }
}

export async function handler(request, env, ctx) {
  const cors = corsHeaders(request, env);
  if (request.method === 'OPTIONS') {
    if (!cors.allowed) return jsonResponse({ error: 'Origem não autorizada.' }, 403, cors.headers);
    return new Response(null, { status: 204, headers: cors.headers });
  }
  if (!cors.allowed) return jsonResponse({ error: 'Origem não autorizada.' }, 403, cors.headers);

  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/health') {
    return jsonResponse({ ok: true, service: 'harper-ai-worker' }, 200, cors.headers);
  }
  if (request.method !== 'POST' || url.pathname !== '/v1/review') {
    return jsonResponse({ error: 'Rota não encontrada.' }, 404, cors.headers);
  }

  if (!env.AI_API_KEY) {
    return jsonResponse({ error: 'O Worker não possui uma chave de IA configurada.' }, 503, cors.headers);
  }

  let payload;
  try {
    payload = await request.json();
  } catch (_) {
    return jsonResponse({ error: 'Corpo JSON inválido.' }, 400, cors.headers);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return jsonResponse({ error: 'Formato do pedido inválido.' }, 400, cors.headers);
  }

  const targetText = typeof payload.targetText === 'string' ? payload.targetText.trim() : '';
  if ((payload.contextBefore !== undefined && typeof payload.contextBefore !== 'string') ||
      (payload.contextAfter !== undefined && typeof payload.contextAfter !== 'string')) {
    return jsonResponse({ error: 'Formato do contexto inválido.' }, 400, cors.headers);
  }
  const contextBefore = payload.contextBefore || '';
  const contextAfter = payload.contextAfter || '';
  const mode = payload.mode === undefined ? 'manual' : payload.mode;
  if (!['automatic', 'manual'].includes(mode)) {
    return jsonResponse({ error: 'Modo de revisão inválido.' }, 400, cors.headers);
  }
  const combinedLength = targetText.length + contextBefore.length + contextAfter.length;
  if (!targetText || targetText.length > 2500 || combinedLength > 2500) {
    return jsonResponse({
      error: 'Envie um trecho válido de até 2.500 caracteres.',
    }, 400, cors.headers);
  }

  const ip = request.headers.get('CF-Connecting-IP');
  const client = request.headers.get('X-Harper-Client-Id')?.trim();
  if (!client || client.length > 80) return jsonResponse({ error: 'Cliente inválido.' }, 400, cors.headers);
  let quota;
  try {
    if (!ip) throw new Error();
    const stub = env.QUOTA.get(env.QUOTA.idFromName('daily'));
    const response = await stub.fetch('https://quota.internal/reserve', {
      method: 'POST', body: JSON.stringify({ ip, client }),
    });
    if (!response.ok) throw new Error();
    quota = await response.json();
    if (typeof quota.allowed !== 'boolean' || !Number.isSafeInteger(quota.limit) ||
        !Number.isSafeInteger(quota.remaining) || quota.remaining < 0 || quota.remaining >= quota.limit) throw new Error();
  } catch {
    return jsonResponse({ error: 'Cota indisponível. Tente novamente mais tarde.' }, 503, cors.headers);
  }
  const { limit, remaining } = quota;
  const retryAfter = String(secondsUntilTomorrow());
  const rateHeaders = {
    ...cors.headers,
    'X-RateLimit-Limit': String(limit),
    'X-RateLimit-Remaining': String(remaining),
    'Retry-After': retryAfter,
  };
  if (!quota.allowed) {
    return jsonResponse({
      error: 'Limite diário atingido',
      message: 'Limite diário da IA padrão atingido. Aguarde a renovação diária ou ative sua própria API key nas configurações do Harper.',
    }, 429, rateHeaders);
  }

  const baseUrl = String(env.AI_BASE_URL || 'https://api.groq.com/openai/v1/chat/completions');
  const model = String(env.AI_MODEL || 'openai/gpt-oss-120b');
  const isGroq = (() => {
    try {
      const parsed = new URL(baseUrl);
      return parsed.protocol === 'https:' && parsed.hostname === 'api.groq.com';
    } catch {
      return false;
    }
  })();
  const fallbackModels = isGroq
    ? String(env.AI_FALLBACK_MODELS || '').split(',').map((value) => value.trim())
      .filter((value, index, list) => value && value !== model && list.indexOf(value) === index)
    : [];
  const models = [model, ...fallbackModels];
  const userContent = [
    'CONTEXTO ANTERIOR:',
    contextBefore.slice(-500) || '(nenhum)',
    '',
    'TRECHO A REVISAR:',
    targetText,
    '',
    'CONTEXTO POSTERIOR:',
    contextAfter.slice(0, 500) || '(nenhum)',
  ].join('\n');

  const outputLimit = Math.min(300, Math.max(32, Math.ceil(targetText.length * 0.75)));
  for (let index = 0; index < models.length; index++) {
    const attemptModel = models[index];
    let upstream;
    try {
      upstream = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.AI_API_KEY}`,
        },
        body: JSON.stringify({
          model: attemptModel,
          temperature: 0.1,
          max_tokens: outputLimit,
          ...(attemptModel === 'openai/gpt-oss-120b' ? { reasoning_effort: 'low' } : {}),
          messages: [
            { role: 'system', content: REVIEW_PROMPT },
            { role: 'user', content: userContent },
          ],
        }),
      });
    } catch (_) {
      logAttempt({ model: attemptModel, mode, outcome: 'network_error', status: 0, rateHeaders: {} });
      return jsonResponse({ error: 'O provedor de IA está indisponível no momento.' }, 502, rateHeaders);
    }

    const providerRateHeaders = upstreamRateHeaders(upstream);
    if (upstream.status === 429) {
      logAttempt({
        model: attemptModel, mode, outcome: 'rate_limited', status: 429, rateHeaders: providerRateHeaders,
      });
      if (index + 1 < models.length) continue;
      return jsonResponse({
        error: 'O provedor de IA atingiu um limite temporário. Tente novamente mais tarde.',
      }, 503, { ...rateHeaders, ...providerRateHeaders });
    }
    if (!upstream.ok) {
      logAttempt({ model: attemptModel, mode, outcome: 'upstream_error', status: upstream.status, rateHeaders: providerRateHeaders });
      console.warn('AI upstream HTTP', upstream.status);
      return jsonResponse({ error: 'Não foi possível concluir a revisão agora.' }, 502, rateHeaders);
    }

    let data;
    try {
      data = await upstream.json();
    } catch (_) {
      logAttempt({ model: attemptModel, mode, outcome: 'invalid_response', status: upstream.status, rateHeaders: providerRateHeaders });
      return jsonResponse({ error: 'O provedor respondeu em formato inválido.' }, 502, rateHeaders);
    }
    const corrected = typeof data?.choices?.[0]?.message?.content === 'string'
      ? data.choices[0].message.content.trim()
      : '';
    if (!safeCorrection(targetText, corrected)) {
      logAttempt({ model: attemptModel, mode, outcome: 'unsafe_or_empty_response', status: upstream.status, usage: data?.usage, rateHeaders: providerRateHeaders });
      return jsonResponse({ error: 'A resposta da IA não preservou o conteúdo protegido. Revise o texto original.' }, 502, rateHeaders);
    }
    logAttempt({ model: attemptModel, mode, outcome: 'success', status: upstream.status, usage: data?.usage, rateHeaders: providerRateHeaders });
    return jsonResponse({ ok: true, corrected }, 200, { ...rateHeaders, ...providerRateHeaders });
  }
  return jsonResponse({ error: 'Não foi possível concluir a revisão agora.' }, 502, rateHeaders);
}

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
};
