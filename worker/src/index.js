const REVIEW_PROMPT = `Você é um revisor de português brasileiro para mensagens de chat e atendimento.
Corrija ortografia, acentuação, pontuação, crase, regência e concordância.
Regras obrigatórias:
- Preserve o sentido, o tom original, nomes próprios, números, links e quebras de linha.
- Use o contexto antes e depois apenas para interpretar o trecho.
- Preserve sujeito, tempo verbal, pessoa, gênero, número, pontuação e intenção.
- Substitua apenas o trecho marcado como TRECHO A REVISAR.
- Não reescreva frases já corretas nem deixe o texto artificial.
- Responda APENAS com o texto final do trecho revisado, sem contexto, aspas, explicações ou markdown.
- Preserve termos técnicos, siglas e palavras em inglês usadas no cotidiano.`;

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
  };
  if (allowOrigin) headers['Access-Control-Allow-Origin'] = allowOrigin;
  return { headers, allowed: !origin || Boolean(allowOrigin) };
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
      if (remaining <= 0) return { allowed: false, limit, remaining: 0 };
      for (const key of keys) {
        sql.exec('INSERT INTO counts VALUES (?, ?, 1) ON CONFLICT(identity) DO UPDATE SET n = n + 1', key, today);
      }
      return { allowed: true, limit, remaining: remaining - 1 };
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
  const contextBefore = typeof payload.contextBefore === 'string' ? payload.contextBefore : '';
  const contextAfter = typeof payload.contextAfter === 'string' ? payload.contextAfter : '';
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

  let upstream;
  try {
    upstream = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.AI_API_KEY}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: 300,
        ...(model === 'openai/gpt-oss-120b' ? { reasoning_effort: 'low' } : {}),
        messages: [
          { role: 'system', content: REVIEW_PROMPT },
          { role: 'user', content: userContent },
        ],
      }),
    });
  } catch (_) {
    return jsonResponse({ error: 'O provedor de IA está indisponível no momento.' }, 502, rateHeaders);
  }

  if (!upstream.ok) {
    console.warn('AI upstream HTTP', upstream.status);
    return jsonResponse({ error: 'Não foi possível concluir a revisão agora.' }, 502, rateHeaders);
  }

  let data;
  try {
    data = await upstream.json();
  } catch (_) {
    return jsonResponse({ error: 'O provedor respondeu em formato inválido.' }, 502, rateHeaders);
  }
  const corrected = String(data?.choices?.[0]?.message?.content || '').trim();
  if (!corrected) {
    return jsonResponse({ error: 'O provedor não retornou uma revisão.' }, 502, rateHeaders);
  }
  return jsonResponse({ ok: true, corrected }, 200, rateHeaders);
}

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
};
