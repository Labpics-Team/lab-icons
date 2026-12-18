import { describe, expect, it } from 'vitest';
import { analyzeConsumerReport } from '../scripts/bench/report-analysis.js';

const bundle = (label, size) => ({ label, rawBytes: size, gzipBytes: size, brotliBytes: size, retainedInputs: [{ file: '/installed/dist/symbols/accessibility.js', bytesInOutput: size }] });
const rows = label => [1, 4].map(slowdown => ({ label, count: 1, slowdown, observations: Array(3).fill({ coldImportToUsefulRenderMs: label === 'literal' ? 10 : 1 }) }));
const pair = variant => ({ icon: 'accessibility', variant, artifact: 'a'.repeat(64), svgSha256: 'b'.repeat(64),
  bundles: [bundle('literal', 100), bundle('imported', 100), bundle('root', 100)], browser: [...rows('literal'), ...rows('imported')] });

describe('наблюдения не подменяют BENCH qualification', () => {
  it('одного запуска достаточно для контроля размера, но недостаточно для оценки скорости', () => {
    const source = pair('outline');
    for (const row of source.browser) row.observations = row.observations.slice(0, 1);
    const result = analyzeConsumerReport({ staticPairs: [source] });
    expect(result.staticPairs[0].byteOverhead.verdict).toBe('PASS');
    expect(result.staticPairs[0].conditionalColdRatio.every(row => row.verdict === 'INCOMPLETE')).toBe(true);
    source.bundles[1] = bundle('imported', 106);
    expect(analyzeConsumerReport({ staticPairs: [source] }).benchmarkVerdict).toBe('FAIL');
  });
  it('matched static bytes могут пройти, но три cold repeats не закрывают fullBENCH', () => {
    const result = analyzeConsumerReport({ staticPairs: [pair('outline'), pair('filled')], cases: [] });
    expect(result.benchmarkVerdict).toBe('INCOMPLETE');
    expect(result.staticPairs.map(row => row.byteOverhead.verdict)).toEqual(['PASS', 'PASS']);
    expect(result.staticPairs[0].conditionalColdRatio.every(row => row.upper === null)).toBe(true);
    expect(result.openObligations.length).toBeGreaterThan(0);
  });
  it('не заменяет +6% bytes меньшим cold time и не прячет retained runtime', () => {
    const source = pair('outline');
    source.bundles[1] = bundle('imported', 106);
    expect(analyzeConsumerReport({ staticPairs: [source] }).benchmarkVerdict).toBe('FAIL');
    source.bundles[1] = bundle('imported', 100);
    source.bundles[1].retainedInputs.push({ file: '/installed/dist/ir/symbol-runtime.js', bytesInOutput: 1 });
    expect(analyzeConsumerReport({ staticPairs: [source] }).staticPairs[0].staticRuntime.verdict).toBe('FAIL');
    source.bundles[1].retainedInputs = [{ file: '/installed/dist/ir/index.js', bytesInOutput: 1 }];
    expect(analyzeConsumerReport({ staticPairs: [source] }).staticPairs[0].staticRuntime.verdict).toBe('FAIL');
  });
  it('uses the same budget for the installed root even when the per-symbol route stays small', () => {
    const source = pair('outline');
    source.bundles[2] = bundle('root', 105);
    const healthy = analyzeConsumerReport({ staticPairs: [source] });
    expect(healthy.staticPairs[0].rootImport.byteOverhead.verdict).toBe('PASS');
    source.bundles[2] = bundle('root', 106);
    const heavy = analyzeConsumerReport({ staticPairs: [source] });
    expect(heavy.staticPairs[0].byteOverhead.verdict).toBe('PASS');
    expect(heavy.staticPairs[0].rootImport.byteOverhead.verdict).toBe('FAIL');
    expect(heavy.benchmarkVerdict).toBe('FAIL');
    source.bundles.pop();
    const missing = analyzeConsumerReport({ staticPairs: [source] });
    expect(missing.staticPairs[0].rootImport.byteOverhead.verdict).toBe('INCOMPLETE');
    expect(missing.benchmarkVerdict).toBe('FAIL');
  });
  it('не сравнивает geometry-confounded lane как cold speedup', () => {
    const changed = { id: 'current-author-time', lane: 'current-author', kind: 'glyph', comparison: { sameGeometryComparison: false, attribution: 'geometry-and-representation-confounded' },
      bundles: [bundle('baseline', 10000), bundle('candidate', 100)], browser: [...rows('baseline'), ...rows('candidate')] };
    const result = analyzeConsumerReport({ cases: [changed] });
    expect(result.defaultGlyphBytes[0].bytes.verdict).toBe('PASS');
    expect(result.comparableCold).toEqual([]);
  });
  it('checks the size of a single icon against its own full import', () => {
    const retained = { id: 'retained-model-time', lane: 'retained-identical-output', icon: 'time', kind: 'glyph', bundles: [bundle('baseline', 10000)] };
    const changed = { id: 'current-author-time', lane: 'current-author', icon: 'time', kind: 'glyph', baselineReference: retained.id,
      bundles: [bundle('candidate', 500)], browser: rows('candidate') };
    const analyze = ref => analyzeConsumerReport({ cases: ref ? [ref, changed] : [changed] });
    expect(analyze(retained).defaultGlyphBytes[0].bytes.verdict).toBe('PASS');
    changed.bundles[0] = bundle('candidate', 501);
    expect(analyze(retained).benchmarkVerdict).toBe('FAIL');
    for (const reference of [undefined, { ...retained, icon: 'alert' }, { ...retained, axes: { opsz: 32 } }]) {
      expect(() => analyze(reference)).toThrow('нет полного импорта time');
    }
  });
  it('пустой partial report и missing bundle не становятся PASS', () => {
    expect(analyzeConsumerReport({}).benchmarkVerdict).toBe('INCOMPLETE');
    const source = pair('outline');
    source.bundles = [];
    expect(analyzeConsumerReport({ staticPairs: [source] }).staticPairs[0].byteOverhead.verdict).toBe('INCOMPLETE');
    expect(analyzeConsumerReport({ failure: { message: 'consumer incomplete' } }).benchmarkVerdict).toBe('FAIL');
  });
});
