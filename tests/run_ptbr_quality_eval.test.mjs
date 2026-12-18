import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REPORT_PATH,
  EVALUATION_MODELS,
  MAX_REQUESTS_PER_MODEL,
  MAX_TOTAL_REQUESTS,
  parseEvaluationArgs,
  runEvaluation,
} from './run_ptbr_quality_eval.mjs';
import { QUALITY_CASES } from './ptbr_quality_harness.mjs';

test('CLI argument parser requires explicit live opt-in and accepts output override', () => {
  assert.deepEqual(parseEvaluationArgs(['--live']), { live: true, output: undefined });
  assert.deepEqual(parseEvaluationArgs(['--output', '.\\report.json', '--live']), {
    live: true,
    output: '.\\report.json',
  });
  assert.deepEqual(parseEvaluationArgs([]), { live: false, output: undefined });
  assert.throws(() => parseEvaluationArgs(['--output']), /Informe um caminho/);
  assert.throws(() => parseEvaluationArgs(['--live', '--live']), /duplicado/);
  assert.throws(() => parseEvaluationArgs(['--output', 'one', '--output', 'two']), /duplicado/);
});

test('missing environment key rejects before network and before report writing', async () => {
  let requests = 0;
  let writes = 0;
  await assert.rejects(() => runEvaluation({
    args: ['--live'],
    env: {},
    fetchImpl: async () => { requests++; },
    writeReport: async () => { writes++; },
  }), /GROQ_API_KEY não está configurada/);
  assert.equal(requests, 0);
  assert.equal(writes, 0);
});

test('missing --live rejects before network or report writing', async () => {
  let requests = 0;
  let writes = 0;
  await assert.rejects(() => runEvaluation({
    args: [],
    env: { GROQ_API_KEY: 'test-key-not-a-real-credential' },
    fetchImpl: async () => { requests++; },
    writeReport: async () => { writes++; },
  }), /argumento explícito --live/);
  assert.equal(requests, 0);
  assert.equal(writes, 0);
});

test('live evaluation makes exactly one sequential request per case/model in fixed order', async () => {
  const calls = [];
  let clock = 0;
  const { report, reportPath } = await runEvaluation({
    args: ['--live'],
    env: { GROQ_API_KEY: 'test-key-not-a-real-credential' },
    now: () => clock++,
    fetchImpl: async (url, options) => {
      const request = JSON.parse(options.body);
      calls.push({ url, model: request.model, text: request.messages[1].content });
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.Authorization, 'Bearer test-key-not-a-real-credential');
      const input = request.messages[1].content
        .split('TRECHO A REVISAR:\n')[1]
        .split('\n\nCONTEXTO POSTERIOR:')[0];
      return Response.json({
        choices: [{ message: { content: input } }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      });
    },
    writeReport: async (path, value) => {
      assert.equal(path, DEFAULT_REPORT_PATH);
      assert.equal(value.cases.length, MAX_TOTAL_REQUESTS);
    },
  });

  assert.equal(calls.length, 148);
  assert.equal(report.attemptedRequests, 148);
  assert.equal(report.plannedMaximumRequestsPerModel, 74);
  assert.equal(report.plannedMaximumTotalRequests, 148);
  assert.equal(reportPath, DEFAULT_REPORT_PATH);
  assert.deepEqual(report.models, [...EVALUATION_MODELS]);
  assert.deepEqual(calls.slice(0, 74).map((call) => call.model), Array(74).fill(EVALUATION_MODELS[0]));
  assert.deepEqual(calls.slice(74).map((call) => call.model), Array(74).fill(EVALUATION_MODELS[1]));
  const promptInputs = QUALITY_CASES.map((item) =>
    `CONTEXTO ANTERIOR:\n(nenhum)\n\nTRECHO A REVISAR:\n${item.input}\n\nCONTEXTO POSTERIOR:\n(nenhum)`
  );
  assert.deepEqual(calls.slice(0, 74).map((call) => call.text), promptInputs);
  assert.deepEqual(calls.slice(74).map((call) => call.text), promptInputs);
  assert.equal(report.cases.length, 148);
  assert.equal(report.aggregate[EVALUATION_MODELS[0]].cases, MAX_REQUESTS_PER_MODEL);
  assert.equal(report.aggregate[EVALUATION_MODELS[1]].cases, MAX_REQUESTS_PER_MODEL);
  assert.equal(report.aggregate[EVALUATION_MODELS[0]].exactMatches,
    QUALITY_CASES.filter((item) => item.input === item.expected).length);
  assert.equal(report.cases[0].prompt_tokens, 11);
  assert.equal(report.cases[0].completion_tokens, 7);
  assert.equal(report.cases[0].total_tokens, 18);
  assert.equal(report.cases[0].httpStatus, undefined);
  assert.equal(report.cases[0].status, 200);
  assert.equal(typeof report.cases[0].elapsedMs, 'number');
  assert.equal(report.cases[0].category, QUALITY_CASES[0].category);
  assert.equal(report.cases[0].input, QUALITY_CASES[0].input);
  assert.equal(report.cases[0].output, QUALITY_CASES[0].input);
  assert.equal(report.cases[0].expected, QUALITY_CASES[0].expected);
  assert.equal(report.cases[0].exactMatch, report.cases[0].input === report.cases[0].expected);
  assert.equal(report.cases[0].correctCaseChangedUnnecessarily, false);
  assert.equal(report.cases[0].protectedContentChanged, false);
  assert.equal(report.cases[0].numericChanged, false);
  assert.equal(report.cases[0].properNameChanged, false);
  assert.equal(report.cases[0].linkChanged, false);
  assert.equal(report.cases[0].quotedSpanChanged, false);
  assert.equal(report.aggregate[EVALUATION_MODELS[0]].passed, false);
  assert.ok(report.aggregate[EVALUATION_MODELS[0]].categoryExactMatchRates.concordancia < 1);
});

test('attempt failures are counted and provider text/key/headers never enter report', async () => {
  let call = 0;
  let reportText;
  const secret = 'never-persist-this-test-key';
  const { report } = await runEvaluation({
    args: ['--live', '--output', '.\\custom-report.json'],
    env: { GROQ_API_KEY: secret },
    fetchImpl: async (_url, options) => {
      call++;
      if (call === 1) throw new Error(`bad authorization Bearer ${secret}`);
      if (call === 2) {
        return new Response(`provider body contains ${secret}`, {
          status: 429,
          headers: { 'x-private-debug': secret },
        });
      }
      if (call === 3) return Response.json({ choices: [], usage: { prompt_tokens: 4 } });
      if (call === 4) {
        return Response.json({
          choices: [{ message: { content: `provider echoed ${secret}` } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      }
      const request = JSON.parse(options.body);
      const input = request.messages[1].content
        .split('TRECHO A REVISAR:\n')[1]
        .split('\n\nCONTEXTO POSTERIOR:')[0];
      return Response.json({
        choices: [{ message: { content: input } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    },
    writeReport: async (_path, value) => {
      reportText = JSON.stringify(value);
    },
  });

  assert.equal(call, 148);
  assert.equal(report.attemptedRequests, 148);
  assert.equal(report.failedAttempts, 4);
  assert.equal(report.cases[0].outcome, 'network_error');
  assert.equal(report.cases[0].status, null);
  assert.equal(report.cases[0].output, null);
  assert.equal(report.cases[0].prompt_tokens, null);
  assert.equal(report.cases[1].outcome, 'http_error');
  assert.equal(report.cases[1].status, 429);
  assert.equal(report.cases[1].output, null);
  assert.equal(report.cases[2].outcome, 'missing_output');
  assert.equal(report.cases[2].prompt_tokens, 4);
  assert.equal(report.cases[2].completion_tokens, null);
  assert.equal(report.cases[2].total_tokens, null);
  assert.equal(report.cases[3].outcome, 'sensitive_output');
  assert.equal(report.cases[3].output.includes(secret), false);
  assert.equal(reportText.includes(secret), false);
  assert.equal(reportText.includes('provider body contains'), false);
  assert.equal(reportText.includes('bad authorization'), false);
  assert.equal(reportText.includes('x-private-debug'), false);
});

test('default output path is a deterministic ignored workspace artifact', () => {
  assert.match(DEFAULT_REPORT_PATH, /artifacts[\\/]ptbr-quality-evaluation\.json$/);
  assert.equal(MAX_REQUESTS_PER_MODEL, QUALITY_CASES.length);
  assert.equal(MAX_TOTAL_REQUESTS, 148);
});
