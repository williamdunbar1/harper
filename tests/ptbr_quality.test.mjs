import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QUALITY_CASES,
  QUALITY_PASS_CRITERIA,
  evaluateQualityCorpus,
  extractProtectedLiterals,
} from './ptbr_quality_harness.mjs';

test('corpus PT-BR cobre requisitos e tem pelo menos 50 casos únicos', () => {
  assert.ok(QUALITY_CASES.length >= 50);
  assert.equal(new Set(QUALITY_CASES.map((item) => item.id)).size, QUALITY_CASES.length);
  for (const category of ['concordancia', 'regencia', 'crase', 'pontuacao', 'acentuacao', 'preservacao', 'protegido', 'sentido']) {
    assert.ok(QUALITY_CASES.some((item) => item.category === category), `categoria ausente: ${category}`);
  }
  for (const item of QUALITY_CASES) {
    assert.equal(typeof item.input, 'string', `${item.id} input`);
    assert.equal(typeof item.expected, 'string', `${item.id} expected`);
    assert.deepEqual(
      extractProtectedLiterals(item.input).filter((literal) => !item.expected.includes(literal)),
      [],
      `${item.id} expected must preserve protected content`
    );
  }
});

test('harness aplica os critérios objetivos sem chamar rede ou provedor', async () => {
  const report = await evaluateQualityCorpus(async (item) => item.expected);
  assert.equal(report.total, QUALITY_CASES.length);
  assert.equal(report.passed, true);
  assert.equal(report.exactMatchRate, 1);
  assert.equal(report.protectedContentRate, 1);
  assert.equal(report.unchangedAndMeaningRate, 1);
  assert.equal(QUALITY_PASS_CRITERIA.exactMatchRate, 0.9);
});

test('harness reprova saída que altera URL/número ou excede os limites de qualidade', async () => {
  const report = await evaluateQualityCorpus(async (item) => (
    item.id === 'protected-06' ? item.expected.replace('id=42', 'id=24') : item.expected
  ));
  assert.equal(report.passed, false);
  assert.ok(report.failures.some((entry) => entry.id === 'protected-06' && !entry.protectedContentPreserved));
});
