import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  QUALITY_CASES,
  QUALITY_PASS_CRITERIA,
  protectedContentChanges,
} from './ptbr_quality_harness.mjs';

export const EVALUATION_MODELS = Object.freeze([
  'llama-3.1-8b-instant',
  'openai/gpt-oss-120b',
]);
export const MAX_REQUESTS_PER_MODEL = QUALITY_CASES.length;
export const MAX_TOTAL_REQUESTS = MAX_REQUESTS_PER_MODEL * EVALUATION_MODELS.length;
export const DEFAULT_REPORT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'artifacts',
  'ptbr-quality-evaluation.json'
);

const ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const SYSTEM_PROMPT = `Você é um revisor de português brasileiro para mensagens de chat e atendimento.
Corrija somente o trecho marcado, preservando sentido, tom, contexto, nomes, números, links e quebras de linha.
Corrija ortografia, acentuação, pontuação, crase, regência e concordância sem reescrever texto correto.
Responda apenas com o trecho final corrigido, sem aspas, contexto, explicações ou markdown.
Preserve termos técnicos, siglas e palavras em inglês comuns no português brasileiro.`;

function formatReviewInput(text) {
  return [
    'CONTEXTO ANTERIOR:',
    '(nenhum)',
    '',
    'TRECHO A REVISAR:',
    text,
    '',
    'CONTEXTO POSTERIOR:',
    '(nenhum)',
  ].join('\n');
}

export function parseEvaluationArgs(argv) {
  let live = false;
  let output;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--live') {
      if (live) throw new Error('Argumento --live duplicado.');
      live = true;
    } else if (arg === '--output') {
      if (output !== undefined) throw new Error('Argumento --output duplicado.');
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error('Informe um caminho após --output.');
      output = value;
      index++;
    } else {
      throw new Error('Argumento desconhecido.');
    }
  }
  return { live, output };
}

function extractText(responseBody) {
  const content = responseBody?.choices?.[0]?.message?.content;
  return typeof content === 'string' ? content.trim() : null;
}

function extractUsage(usage) {
  const tokens = (key) => Number.isSafeInteger(usage?.[key]) && usage[key] >= 0
    ? usage[key]
    : null;
  return {
    prompt_tokens: tokens('prompt_tokens'),
    completion_tokens: tokens('completion_tokens'),
    total_tokens: tokens('total_tokens'),
  };
}

function checkCase(item, output) {
  if (output === null) {
    return {
      exactMatch: false,
      correctCaseChangedUnnecessarily: null,
      protectedContentChanged: null,
      numericChanged: null,
      properNameChanged: null,
      linkChanged: null,
      quotedSpanChanged: null,
    };
  }
  const exactMatch = output === item.expected;
  const inputWasCorrect = item.input === item.expected;
  const protectedChanges = output === null
    ? {
      numericChanged: null,
      properNameChanged: null,
      linkChanged: null,
      quotedSpanChanged: null,
    }
    : protectedContentChanges(item.input, output);
  return {
    exactMatch,
    correctCaseChangedUnnecessarily: inputWasCorrect && output !== item.input,
    ...protectedChanges,
    protectedContentChanged: Object.values(protectedChanges).some(Boolean),
  };
}

function summarizeModel(records) {
  const evaluated = records.filter((record) => record.output !== null);
  const correctCases = records.filter((record) => record.input === record.expected);
  const categories = Object.fromEntries([...new Set(records.map((record) => record.category))]
    .map((category) => {
      const entries = records.filter((record) => record.category === category);
      return [category, entries.filter((record) => record.exactMatch).length / entries.length];
    }));
  const unchangedAndMeaning = records.filter((record) =>
    ['preservacao', 'sentido'].includes(record.category)
  );
  const summary = {
    cases: records.length,
    exactMatches: records.filter((record) => record.exactMatch).length,
    exactMatchRate: records.length
      ? records.filter((record) => record.exactMatch).length / records.length
      : 0,
    protectedContentChanges: records.filter((record) => record.protectedContentChanged === true).length,
    numericChanges: records.filter((record) => record.numericChanged === true).length,
    properNameChanges: records.filter((record) => record.properNameChanged === true).length,
    linkChanges: records.filter((record) => record.linkChanged === true).length,
    quotedSpanChanges: records.filter((record) => record.quotedSpanChanged === true).length,
    correctCasesChangedUnnecessarily: records
      .filter((record) => record.correctCaseChangedUnnecessarily === true).length,
    correctCaseUnnecessaryChangeRate: correctCases.length
      ? records.filter((record) => record.correctCaseChangedUnnecessarily === true).length / correctCases.length
      : 0,
    failedAttempts: records.filter((record) => record.outcome !== 'success').length,
    promptTokens: records.reduce((sum, record) => sum + (record.prompt_tokens ?? 0), 0),
    completionTokens: records.reduce((sum, record) => sum + (record.completion_tokens ?? 0), 0),
    totalTokensReported: records.reduce((sum, record) => sum + (record.total_tokens ?? 0), 0),
    responsesWithUsage: records.filter((record) =>
      record.prompt_tokens !== null || record.completion_tokens !== null || record.total_tokens !== null
    ).length,
    evaluatedResponses: evaluated.length,
    categoryExactMatchRates: categories,
    unchangedAndMeaningExactMatchRate: unchangedAndMeaning.length
      ? unchangedAndMeaning.filter((record) => record.exactMatch).length / unchangedAndMeaning.length
      : 0,
  };
  summary.passed = summary.exactMatchRate >= QUALITY_PASS_CRITERIA.exactMatchRate &&
    Object.values(categories).every((rate) => rate >= QUALITY_PASS_CRITERIA.categoryExactMatchRate) &&
    summary.protectedContentChanges === 0 &&
    summary.unchangedAndMeaningExactMatchRate >= QUALITY_PASS_CRITERIA.unchangedAndMeaningRate;
  return summary;
}

export async function runEvaluation({
  args = [],
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => performance.now(),
  writeReport = async (reportPath, report) => {
    await fs.mkdir(path.dirname(reportPath), { recursive: true });
    await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  },
} = {}) {
  const options = parseEvaluationArgs(args);
  if (!options.live) throw new Error('A avaliação ao vivo exige o argumento explícito --live.');
  if (typeof env.GROQ_API_KEY !== 'string' || !env.GROQ_API_KEY.trim()) {
    throw new Error('GROQ_API_KEY não está configurada no ambiente do processo.');
  }
  if (typeof fetchImpl !== 'function') throw new Error('Fetch indisponível neste runtime Node.');

  const apiKey = env.GROQ_API_KEY;
  const reportPath = options.output ? path.resolve(options.output) : DEFAULT_REPORT_PATH;
  const records = [];
  let attemptedRequests = 0;

  for (const model of EVALUATION_MODELS) {
    for (const item of QUALITY_CASES) {
      const started = now();
      let output = null;
      let usage = { prompt_tokens: null, completion_tokens: null, total_tokens: null };
      let status = null;
      let outcome = 'network_error';
      try {
        attemptedRequests++;
        const response = await fetchImpl(ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0.1,
            max_tokens: Math.min(300, Math.max(32, Math.ceil(item.input.length * 0.75))),
            ...(model === 'openai/gpt-oss-120b' ? { reasoning_effort: 'low' } : {}),
            messages: [
              { role: 'system', content: SYSTEM_PROMPT },
              { role: 'user', content: formatReviewInput(item.input) },
            ],
          }),
        });
        status = response.status;
        if (response.ok) {
          let body;
          try {
            body = await response.json();
          } catch {
            outcome = 'invalid_json';
          }
          if (body !== undefined) {
            output = extractText(body);
            usage = extractUsage(body?.usage);
            if (output === null) {
              outcome = 'missing_output';
            } else if (output.includes(apiKey)) {
              output = output.split(apiKey).join('[REDACTED]');
              outcome = 'sensitive_output';
            } else {
              outcome = 'success';
            }
          }
        } else {
          outcome = 'http_error';
        }
      } catch {
        outcome = 'network_error';
      }
      const elapsedMs = Math.max(0, now() - started);
      const checks = checkCase(item, output);
      records.push({
        id: item.id,
        model,
        category: item.category,
        input: item.input,
        output,
        expected: item.expected,
        ...checks,
        ...usage,
        status,
        elapsedMs,
        outcome,
      });
    }
  }

  const report = {
    schemaVersion: 1,
    suiteCases: QUALITY_CASES.length,
    models: [...EVALUATION_MODELS],
    plannedMaximumRequestsPerModel: MAX_REQUESTS_PER_MODEL,
    plannedMaximumTotalRequests: MAX_TOTAL_REQUESTS,
    attemptedRequests,
    failedAttempts: records.filter((record) => record.outcome !== 'success').length,
    requestPolicy: 'Exactly one sequential request per case/model; no retry, fallback, replay, or response cache.',
    tokenPolicy: 'Token use is variable; totals below use only response usage fields and are not estimates.',
    passCriteria: { ...QUALITY_PASS_CRITERIA },
    aggregate: Object.fromEntries(EVALUATION_MODELS.map((model) => [
      model,
      summarizeModel(records.filter((record) => record.model === model)),
    ])),
    cases: records,
  };

  await writeReport(reportPath, report);
  return { report, reportPath };
}

async function main() {
  try {
    const { report, reportPath } = await runEvaluation({ args: process.argv.slice(2) });
    console.log(JSON.stringify({
      reportPath,
      attemptedRequests: report.attemptedRequests,
      failedAttempts: report.failedAttempts,
      aggregate: report.aggregate,
    }, null, 2));
  } catch (error) {
    const safeMessage = error?.message === 'A avaliação ao vivo exige o argumento explícito --live.' ||
      error?.message === 'GROQ_API_KEY não está configurada no ambiente do processo.' ||
      error?.message === 'Fetch indisponível neste runtime Node.'
      ? error.message
      : 'A avaliação foi interrompida por erro de execução; nenhum detalhe potencialmente sensível foi exibido.';
    console.error(safeMessage);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
