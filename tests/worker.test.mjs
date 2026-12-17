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
});

test('worker: encaminha revisão mockada ao Groq sem vazamento do segredo', async () => {
  const { handler, DailyQuota } = await loadWorker();
  const originalFetch = globalThis.fetch;
  let upstreamBody;
  let upstreamAuthorization;
  globalThis.fetch = async (url, options) => {
    upstreamBody = JSON.parse(options.body);
    upstreamAuthorization = options.headers.Authorization;
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'Nós vamos resolver isso hoje.' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const env = {
      AI_API_KEY: 'SK-NUNCA-DEVOLVE',
      AI_MODEL: 'llama-3.3-70b-versatile',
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
      body: JSON.stringify({ targetText: 'nois vamos resolver isso hj', contextBefore: '', contextAfter: '' }),
    }), env, {});
    assert.equal(res.status, 200);
    assert.equal(upstreamAuthorization, 'Bearer SK-NUNCA-DEVOLVE');
    assert.equal(upstreamBody.max_tokens, 300);
    const data = await res.json();
    assert.equal(data.corrected, 'Nós vamos resolver isso hoje.');
    assert.equal(JSON.stringify(data).includes('SK-NUNCA-DEVOLVE'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('worker: retorna 429 com headers, mensagem PT-BR e não expõe segredo', async () => {
  const { handler, DailyQuota } = await loadWorker();
  const env = {
    AI_API_KEY: 'SEGREDO',
    DAILY_LIMIT: '1',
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
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{ message: { content: 'texto revisado' } }],
  }), { status: 200 });
  try {
    await handler(req(), env, {});
    const limited = await handler(req(), env, {});
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('X-RateLimit-Limit'), '1');
    assert.equal(limited.headers.get('X-RateLimit-Remaining'), '0');
    assert.ok(limited.headers.get('Retry-After'));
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
  assert.equal((await review('c', '3')).status, 429);
  t.mock.timers.tick(1000);
  upstream.mock.mockImplementation(async () => { throw new Error('mock'); });
  assert.equal((await review('a', '1')).status, 502);
  assert.equal((await review('a', '1')).status, 429);
  env.QUOTA.db.close();
  assert.equal((await review('b', '2')).status, 503);
  assert.equal(upstream.mock.callCount(), 3);
});
