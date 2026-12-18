import { quotaMock } from './quota_mock.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadWorker() {
  let source = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
  source = source.replace('export async function handler', 'async function handler');
  source = source.replace('export default {', 'const workerDefault = {');
  source += '\nexport { handler };\nexport default workerDefault;\n';
  const url = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  return import(url);
}

function request(url, options = {}) {
  return new Request(url, options);
}

test('worker: health, CORS e OPTIONS', async () => {
  const { handler } = await loadWorker();
  const health = await handler(request('https://worker.test/health'), {}, {});
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const origin = 'chrome-extension://abcdefghijklmnop';
  const preflight = await handler(request('https://worker.test/v1/review', {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
  }), {}, {});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
});

test('worker: retorna 503 sem AI_API_KEY e bloqueia payload inválido/gigante', async () => {
  const { handler } = await loadWorker();
  const noKey = await handler(request('https://worker.test/v1/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Harper-Client-Id': 'cliente' },
    body: JSON.stringify({ targetText: 'texto correto' }),
  }), {}, {});
  assert.equal(noKey.status, 503);

  const env = { AI_API_KEY: 'segredo-no-servidor' };
  const invalid = await handler(request('https://worker.test/v1/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }), env, {});
  assert.equal(invalid.status, 400);

  const giant = await handler(request('https://worker.test/v1/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetText: 'a'.repeat(2501) }),
  }), env, {});
  assert.equal(giant.status, 400);

  const invalidContext = await handler(request('https://worker.test/v1/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetText: 'válido', contextBefore: 42 }),
  }), env, {});
  assert.equal(invalidContext.status, 400);
  const invalidMode = await handler(request('https://worker.test/v1/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetText: 'válido', mode: 'auto' }),
  }), env, {});
  assert.equal(invalidMode.status, 400);
});

test('worker: encaminha revisão mockada ao Groq sem vazamento do segredo', async () => {
  const { handler, DailyQuota } = await loadWorker();
  const originalFetch = globalThis.fetch;
  let upstreamBody;
  let upstreamAuthorization;
  const logs = [];
  const originalInfo = console.info;
  console.info = (line) => logs.push(String(line));
  globalThis.fetch = async (url, options) => {
    upstreamBody = JSON.parse(options.body);
    upstreamAuthorization = options.headers.Authorization;
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'Nós vamos resolver isso hoje.' } }],
      usage: { prompt_tokens: 123, completion_tokens: 14 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const env = {
      AI_API_KEY: 'SK-NUNCA-DEVOLVE',
      AI_MODEL: 'openai/gpt-oss-120b',
      DAILY_LIMIT: '40',
    };
    env.GLOBAL_DAILY_LIMIT = '500';
    env.QUOTA = quotaMock(DailyQuota, env);
    const res = await handler(request('https://worker.test/v1/review', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Harper-Client-Id': 'cliente-seguro',
        'CF-Connecting-IP': '203.0.113.10',
      },
      body: JSON.stringify({ targetText: 'nois vamos resolver isso hj', contextBefore: '', contextAfter: '', mode: 'automatic' }),
    }), env, {});
    assert.equal(res.status, 200);
    assert.equal(upstreamAuthorization, 'Bearer SK-NUNCA-DEVOLVE');
    assert.equal(upstreamBody.model, 'openai/gpt-oss-120b');
    assert.equal(upstreamBody.temperature, 0.1);
    assert.equal(upstreamBody.max_tokens, 32);
    assert.equal(upstreamBody.reasoning_effort, 'low');
    assert.match(upstreamBody.messages[0].content, /Responda apenas com o trecho final corrigido/);
    const data = await res.json();
    assert.equal(data.corrected, 'Nós vamos resolver isso hoje.');
    assert.equal(JSON.stringify(data).includes('SK-NUNCA-DEVOLVE'), false);
    const telemetry = JSON.parse(logs[0]);
    assert.deepEqual({
      model: telemetry.model,
      input_tokens: telemetry.input_tokens,
      output_tokens: telemetry.output_tokens,
      mode: telemetry.mode,
      outcome: telemetry.outcome,
    }, {
      model: 'openai/gpt-oss-120b',
      input_tokens: 123,
      output_tokens: 14,
      mode: 'automatic',
      outcome: 'success',
    });
    assert.equal(logs.join('').includes('nois vamos resolver isso hj'), false);
    assert.equal(logs.join('').includes('SK-NUNCA-DEVOLVE'), false);
  } finally {
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
  }
});

test('worker: fallback Groq segue ordem uma vez e registra uso e limites sem corpo do provedor', async () => {
  const { handler, DailyQuota } = await loadWorker();
  const env = {
    AI_API_KEY: 'SECRET-NOT-LOGGED',
    AI_MODEL: 'openai/gpt-oss-120b',
    AI_FALLBACK_MODELS: 'llama-3.1-8b-instant,llama-3.1-8b-instant',
    DAILY_LIMIT: '40',
    GLOBAL_DAILY_LIMIT: '500',
  };
  env.QUOTA = quotaMock(DailyQuota, env);
  const models = [];
  const logs = [];
  const originalFetch = globalThis.fetch;
  const originalInfo = console.info;
  console.info = (line) => logs.push(JSON.parse(String(line)));
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    models.push(body.model);
    if (models.length === 1) {
      return new Response('private provider details must not escape', {
        status: 429,
        headers: {
          'Retry-After': '12',
          'x-ratelimit-limit-requests': '100',
          'x-ratelimit-remaining-requests': '0',
          'x-ratelimit-limit-tokens': '6000',
          'x-ratelimit-remaining-tokens': '0',
        },
      });
    }
    return Response.json({
      choices: [{ message: { content: 'Fale com Maria amanhã.' } }],
      usage: { prompt_tokens: 90, completion_tokens: 8 },
    });
  };
  try {
    const response = await handler(request('https://worker.test/v1/review', {
      method: 'POST',
      headers: {
        'X-Harper-Client-Id': 'fallback-client',
        'CF-Connecting-IP': '203.0.113.11',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ targetText: 'Fale com Maria amanha.', mode: 'manual' }),
    }), env, {});
    assert.equal(response.status, 200);
    assert.deepEqual(models, ['openai/gpt-oss-120b', 'llama-3.1-8b-instant']);
    assert.equal(response.headers.get('X-Groq-RateLimit-Remaining-Requests'), null);
    assert.deepEqual(logs.map((line) => [line.model, line.mode, line.outcome]), [
      ['openai/gpt-oss-120b', 'manual', 'rate_limited'],
      ['llama-3.1-8b-instant', 'manual', 'success'],
    ]);
    assert.equal(logs[1].input_tokens, 90);
    assert.equal(logs[1].output_tokens, 8);
    assert.equal(JSON.stringify(logs).includes('private provider details'), false);
    assert.equal(JSON.stringify(logs).includes('SECRET-NOT-LOGGED'), false);
  } finally {
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
  }
});

test('worker: 429 final do provedor preserva somente headers seguros e não vira cota Harper', async () => {
  const { handler, DailyQuota } = await loadWorker();
  const env = {
    AI_API_KEY: 'secret',
    AI_MODEL: 'openai/gpt-oss-120b',
    AI_FALLBACK_MODELS: 'llama-3.1-8b-instant',
    DAILY_LIMIT: '40',
    GLOBAL_DAILY_LIMIT: '500',
  };
  env.QUOTA = quotaMock(DailyQuota, env);
  const originalFetch = globalThis.fetch;
  const originalInfo = console.info;
  console.info = () => {};
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response('do not return this body', {
      status: 429,
      headers: {
        'Retry-After': '15',
        'x-ratelimit-limit-tokens': '6000',
        'x-ratelimit-remaining-requests': 'provider-secret',
      },
    });
  };
  try {
    const response = await handler(request('https://worker.test/v1/review', {
      method: 'POST',
      headers: { 'X-Harper-Client-Id': 'provider-limited', 'CF-Connecting-IP': '203.0.113.12' },
      body: JSON.stringify({ targetText: 'Texto correto', mode: 'automatic' }),
    }), env, {});
    assert.equal(response.status, 503);
    assert.equal(calls, 2);
    assert.equal(response.headers.get('X-Upstream-Retry-After'), '15');
    assert.equal(response.headers.get('X-Groq-RateLimit-Limit-Tokens'), '6000');
    assert.equal(response.headers.get('X-Groq-RateLimit-Remaining-Requests'), null);
    const body = await response.json();
    assert.match(body.error, /limite temporário/);
    assert.equal(JSON.stringify(body).includes('do not return this body'), false);
  } finally {
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
  }
});

test('worker: não usa fallback para endpoint não Groq, erro diferente de 429 ou resposta insegura', async () => {
  const { handler, DailyQuota } = await loadWorker();
  const env = {
    AI_API_KEY: 'secret',
    AI_BASE_URL: 'https://provider.example/v1/chat/completions',
    AI_MODEL: 'primary',
    AI_FALLBACK_MODELS: 'fallback',
    DAILY_LIMIT: '40',
    GLOBAL_DAILY_LIMIT: '500',
  };
  env.QUOTA = quotaMock(DailyQuota, env);
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response('secret provider response', { status: 429 });
  };
  try {
    const limited = await handler(request('https://worker.test/v1/review', {
      method: 'POST',
      headers: { 'X-Harper-Client-Id': 'not-groq', 'CF-Connecting-IP': '203.0.113.13' },
      body: JSON.stringify({ targetText: 'Texto correto' }),
    }), env, {});
    assert.equal(limited.status, 503);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }

  const errorEnv = { ...env, AI_BASE_URL: 'https://provider.example/v1/chat/completions' };
  errorEnv.QUOTA = quotaMock(DailyQuota, errorEnv);
  globalThis.fetch = async () => {
    calls++;
    return new Response('private failure details', { status: 500 });
  };
  try {
    const failed = await handler(request('https://worker.test/v1/review', {
      method: 'POST',
      headers: { 'X-Harper-Client-Id': 'provider-error', 'CF-Connecting-IP': '203.0.113.15' },
      body: JSON.stringify({ targetText: 'Texto correto' }),
    }), errorEnv, {});
    assert.equal(failed.status, 502);
    assert.equal(calls, 2);
    assert.equal((await failed.json()).error.includes('private failure details'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }

  const safeEnv = {
    AI_API_KEY: 'secret',
    DAILY_LIMIT: '40',
    GLOBAL_DAILY_LIMIT: '500',
  };
  safeEnv.QUOTA = quotaMock(DailyQuota, safeEnv);
  try {
    globalThis.fetch = async () => Response.json({
      choices: [{ message: { content: 'Fale com Dra. Helena sobre o pedido 123.' } }],
    });
    const unsafe = await handler(request('https://worker.test/v1/review', {
      method: 'POST',
      headers: { 'X-Harper-Client-Id': 'unsafe', 'CF-Connecting-IP': '203.0.113.14' },
      body: JSON.stringify({ targetText: 'Fale com Dra. Heloísa sobre o pedido 123.' }),
    }), safeEnv, {});
    assert.equal(unsafe.status, 502);
    assert.match((await unsafe.json()).error, /conteúdo protegido/);
    globalThis.fetch = async () => Response.json({
      choices: [{ message: { content: 'Texto de resposta excessivamente longa '.repeat(30) } }],
    });
    const excessive = await handler(request('https://worker.test/v1/review', {
      method: 'POST',
      headers: { 'X-Harper-Client-Id': 'excessive', 'CF-Connecting-IP': '203.0.113.16' },
      body: JSON.stringify({ targetText: 'Texto curto.' }),
    }), safeEnv, {});
    assert.equal(excessive.status, 502);
    assert.match((await excessive.json()).error, /conteúdo protegido/);

    const protectedCases = [
      ['O pedido 84721 foi aprovado.', 'O pedido 84712 foi aprovado.'],
      ['Fale com Maria sobre a entrega.', 'Fale com Mariana sobre a entrega.'],
      ['Acesse https://harper.example/ajuda?id=42 agora.', 'Acesse https://harper.example/ajuda?id=24 agora.'],
      ['Ela disse: “envie agora” ontem.', 'Ela disse: “envie depois” ontem.'],
    ];
    for (const [index, [targetText, output]] of protectedCases.entries()) {
      globalThis.fetch = async () => Response.json({ choices: [{ message: { content: output } }] });
      const protectedResponse = await handler(request('https://worker.test/v1/review', {
        method: 'POST',
        headers: {
          'X-Harper-Client-Id': `protected-${index}`,
          'CF-Connecting-IP': `203.0.114.${index + 1}`,
        },
        body: JSON.stringify({ targetText }),
      }), safeEnv, {});
      assert.equal(protectedResponse.status, 502, targetText);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('worker: retorna 429 com headers, mensagem PT-BR e não expõe segredo', async () => {
  const { handler, DailyQuota } = await loadWorker();
  const env = {
    AI_API_KEY: 'SEGREDO',
    DAILY_LIMIT: '1',
    AI_FALLBACK_MODELS: 'llama-3.1-8b-instant',
  };
  env.GLOBAL_DAILY_LIMIT = '500';
  env.QUOTA = quotaMock(DailyQuota, env);
  const req = () => request('https://worker.test/v1/review', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Harper-Client-Id': 'mesmo-cliente',
      'CF-Connecting-IP': '198.51.100.2',
    },
    body: JSON.stringify({ targetText: 'texto para revisar' }),
  });
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = async () => {
    providerCalls++;
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'texto revisado' } }],
    }), { status: 200 });
  };
  try {
    await handler(req(), env, {});
    const limited = await handler(req(), env, {});
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('X-RateLimit-Limit'), '1');
    assert.equal(limited.headers.get('X-RateLimit-Remaining'), '0');
    assert.ok(limited.headers.get('Retry-After'));
    assert.equal(providerCalls, 1);
    const data = await limited.json();
    assert.match(data.message, /API key/);
    assert.equal(JSON.stringify(data).includes('SEGREDO'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('cota atômica por IP, cliente e total, UTC e falhas fechadas', async t => {
  const { handler, DailyQuota } = await loadWorker();
  const env = { AI_API_KEY: 'mock', DAILY_LIMIT: '1', GLOBAL_DAILY_LIMIT: '2' };
  const review = (ip, id) => handler(new Request('https://worker.test/v1/review', {
    method: 'POST',
    headers: { 'CF-Connecting-IP': ip, 'X-Harper-Client-Id': id },
    body: JSON.stringify({ targetText: 'texto fictício' }),
  }), env);
  const upstream = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: 'Texto fictício.' } }] }));
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 16, 23, 59, 59) });
  assert.equal((await review('a', '1')).status, 503);
  env.QUOTA = quotaMock(DailyQuota, env);
  const burst = await Promise.all(Array.from({ length: 20 }, () => review('a', '1')));
  assert.equal(burst.filter(r => r.status === 200).length, 1);
  assert.equal(burst.filter(r => r.status === 429).length, 19);
  assert.equal(upstream.mock.callCount(), 1);
  assert.equal((await review('b', '1')).status, 429);
  assert.equal((await review('a', '2')).status, 429);
  assert.equal((await review('b', '2')).status, 200);
  const globalLimited = await review('c', '3');
  assert.equal(globalLimited.status, 429);
  assert.equal(globalLimited.headers.get('X-RateLimit-Limit'), '2');
  t.mock.timers.tick(1000);
  upstream.mock.mockImplementation(async () => { throw new Error('mock'); });
  assert.equal((await review('a', '1')).status, 502);
  assert.equal((await review('a', '1')).status, 429);
  env.QUOTA.db.close();
  assert.equal((await review('b', '2')).status, 503);
  assert.equal(upstream.mock.callCount(), 3);
});
