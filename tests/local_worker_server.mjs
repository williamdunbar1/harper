import { quotaMock } from './quota_mock.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let source = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
source = source.replace('export async function handler', 'async function handler');
source = source.replace('export default {', 'const workerDefault = {');
source += '\nexport { handler };\nexport default workerDefault;\n';
const { handler, DailyQuota } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

const env = {
  AI_API_KEY: 'MOCK-KEY-LOCAL',
  AI_BASE_URL: 'https://api.groq.test/openai/v1/chat/completions',
  AI_MODEL: 'openai/gpt-oss-120b',
  AI_FALLBACK_MODELS: 'llama-3.1-8b-instant',
  DAILY_LIMIT: '40',
  ALLOWED_ORIGINS: '',
};

env.GLOBAL_DAILY_LIMIT = '500';
env.QUOTA = quotaMock(DailyQuota, env);
const posts = [];
globalThis.fetch = async (url, options) => {
  if (String(url).includes('api.groq.test')) {
    const body = JSON.parse(options.body);
    const target = body.messages?.find((m) => m.role === 'user')?.content || '';
    const match = target.match(/TRECHO A REVISAR:\s*\n([\s\S]*?)\n\nCONTEXTO POSTERIOR:/);
    const text = match?.[1]?.trim() || 'Texto revisado.';
    return new Response(JSON.stringify({
      choices: [{ message: { content: text === 'nois vai resolver isso hj' ? 'Nós vamos resolver isso hoje.' : text } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  throw new Error('External fetch blocked');
};

const server = http.createServer(async (req, res) => {
  if (req.url === '/posts') return res.end(JSON.stringify(posts));
  if (req.method === 'GET' && req.url === '/test.html') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><html><body><textarea id="text" style="width:600px;height:200px">nois vai resolver isso hj</textarea></body></html>');
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
  headers['CF-Connecting-IP'] = '127.0.0.1';
  if (req.method === 'POST') posts.push({ path: req.url, payload: JSON.parse(body) });
  if (req.url === '/custom') {
    await new Promise(resolve => setTimeout(resolve, 800));
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ choices: [{ message: { content: 'Texto corrigido.' } }] }));
  }
  const request = new Request(`http://127.0.0.1:${PORT}${req.url}`, {
    method: req.method,
    headers,
    body: body || undefined,
  });
  const response = await handler(request, env, {});
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  res.end(Buffer.from(await response.arrayBuffer()));
});

const PORT = Number(process.env.PORT || 8787);
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Worker local mock: http://127.0.0.1:${PORT}`);
});
