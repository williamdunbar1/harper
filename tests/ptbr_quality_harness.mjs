import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const QUALITY_CASES = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tests/fixtures/ptbr_quality_cases.json'), 'utf8')
);

export const QUALITY_PASS_CRITERIA = Object.freeze({
  exactMatchRate: 0.9,
  categoryExactMatchRate: 0.85,
  protectedContentRate: 1,
  unchangedAndMeaningRate: 1,
});

export function extractProtectedLiterals(text) {
  const literals = [];
  const addMatches = (pattern) => {
    for (const match of String(text).matchAll(pattern)) literals.push(match[0]);
  };
  addMatches(/https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/giu);
  addMatches(/"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|«[^»]*»/gu);
  addMatches(/(?<!\w)\d+(?:[.,:/-]\d+)*(?!\w)/gu);
  for (const match of String(text).matchAll(/\b[\p{Lu}][\p{L}'’-]*(?:\s+[\p{Lu}][\p{L}'’-]*)*/gu)) {
    const previous = String(text).slice(0, match.index).trimEnd();
    const sentenceStart = !previous || /[!?]\s*$/.test(previous) ||
      (/\.\s*$/.test(previous) && !/\b(?:Dr|Dra|Sr|Sra|Prof)\.\s*$/i.test(previous));
    if (!sentenceStart) literals.push(match[0]);
  }
  return literals;
}

export function protectedContentChanges(input, output) {
  const hasAll = (values) => values.every((literal) => {
    const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(output);
  });
  const names = [];
  for (const match of String(input).matchAll(/\b[\p{Lu}][\p{L}'’-]*(?:\s+[\p{Lu}][\p{L}'’-]*)*/gu)) {
    const previous = String(input).slice(0, match.index).trimEnd();
    const sentenceStart = !previous || /[!?]\s*$/.test(previous) ||
      (/\.\s*$/.test(previous) && !/\b(?:Dr|Dra|Sr|Sra|Prof)\.\s*$/i.test(previous));
    if (!sentenceStart) names.push(match[0]);
  }
  const links = [...String(input).matchAll(/https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/giu)]
    .map((match) => match[0]);
  const quoted = [...String(input).matchAll(/"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|«[^»]*»/gu)]
    .map((match) => match[0]);
  const numbers = [...String(input).matchAll(/(?<!\w)\d+(?:[.,:/-]\d+)*(?!\w)/gu)]
    .map((match) => match[0]);
  return {
    numericChanged: !hasAll(numbers),
    properNameChanged: !hasAll(names),
    linkChanged: !hasAll(links),
    quotedSpanChanged: !hasAll(quoted),
  };
}

export function hasProtectedContentChanged(input, output) {
  return Object.values(protectedContentChanges(input, output)).some(Boolean);
}

export async function evaluateQualityCorpus(review) {
  if (typeof review !== 'function') throw new TypeError('review must be a function');
  const outcomes = [];
  for (const item of QUALITY_CASES) {
    const actual = String(await review(item));
    const protectedContentPreserved = !hasProtectedContentChanged(item.input, actual);
    outcomes.push({
      id: item.id,
      category: item.category,
      exactMatch: actual === item.expected,
      protectedContentPreserved,
      actual,
    });
  }
  const categoryRates = Object.fromEntries([...new Set(QUALITY_CASES.map((item) => item.category))]
    .map((category) => {
      const entries = outcomes.filter((entry) => entry.category === category);
      return [category, entries.filter((entry) => entry.exactMatch).length / entries.length];
    }));
  const restrictedCases = outcomes.filter((entry) => ['preservacao', 'sentido'].includes(entry.category));
  const report = {
    total: outcomes.length,
    exactMatchRate: outcomes.filter((entry) => entry.exactMatch).length / outcomes.length,
    categoryRates,
    protectedContentRate: outcomes.filter((entry) => entry.protectedContentPreserved).length / outcomes.length,
    unchangedAndMeaningRate: restrictedCases.filter((entry) => entry.exactMatch).length / restrictedCases.length,
    failures: outcomes.filter((entry) => !entry.exactMatch || !entry.protectedContentPreserved),
  };
  report.passed = report.exactMatchRate >= QUALITY_PASS_CRITERIA.exactMatchRate &&
    Object.values(categoryRates).every((rate) => rate >= QUALITY_PASS_CRITERIA.categoryExactMatchRate) &&
    report.protectedContentRate === QUALITY_PASS_CRITERIA.protectedContentRate &&
    report.unchangedAndMeaningRate === QUALITY_PASS_CRITERIA.unchangedAndMeaningRate;
  return report;
}
