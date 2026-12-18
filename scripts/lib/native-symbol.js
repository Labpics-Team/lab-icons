import { createHash } from 'node:crypto';
import { nativeSymbolSource as generated, propertyName } from '../../src/core/compose-symbol.js';

export function nativeSymbolSource(symbol, anatomy, options) {
  const { file, source, bytes } = generated(symbol, anatomy, options);
  return { file, source, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

/** Cross-language fixtures follow the web sampler, not the native implementation. */
export function nativeSymbolTests(corpus, { opticalPosition, sampleOpticalPath, sampleOpticalScalar }) {
  const calls = [];
  const double = value => Number.isInteger(value) ? `${value}.0` : String(value);
  for (const id of ['plus-circle', 'cog', 'earth', 'star', 'download', 'layers']) {
    const symbol = corpus.symbols[id];
    for (const variant of ['outline', 'filled']) for (const [weight, opsz] of [[300, 48], [350, 20], [400, 24], [500, 36], [600, 16]]) {
      for (const [pathIndex, path] of symbol.data.variants[variant].paths.entries()) {
        const values = sampleOpticalPath(path, opticalPosition(corpus.axes, weight, opsz));
        const count = Math.min(16, values.length);
        const indices = Array.from({ length: count }, (_, index) => Math.round(index * (values.length - 1) / (count - 1)));
        calls.push(`        assertWebSample(\`${propertyName(id)}\`, IconVariant.${variant === 'outline' ? 'Outline' : 'Filled'}, ${weight}f, ${opsz}f, ${pathIndex},\n            intArrayOf(${indices.join(',')}), doubleArrayOf(${indices.map(index => double(values[index])).join(',')}))`);
      }
    }
  }
  const calendarCalls = [];
  const calendar = corpus.symbols['calendar-number'].semantics.calendar;
  const calendarPositions = [300, 400, 600].flatMap(weight => [16, 24, 48].map(opsz => [weight, opsz])).concat([[350, 20], [450, 32]]);
  for (const [weight, opsz] of calendarPositions) for (const [digit, path] of calendar.digits.entries()) {
    const at = opticalPosition(corpus.axes, weight, opsz), values = sampleOpticalPath(path, at);
    const indices = Array.from({ length: Math.min(8, values.length) }, (_, i) => Math.floor(i * (values.length - 1) / (Math.min(8, values.length) - 1)));
    calendarCalls.push(`        assertCalendarSample(calendarNumber, ${weight}f, ${opsz}f, ${digit}, ${double(sampleOpticalScalar(calendar.spacing, at))}, ${double(sampleOpticalScalar(path.stroke.width, at))}, intArrayOf(${indices.join(',')}), doubleArrayOf(${indices.map(i => double(values[i])).join(',')}))`);
  }
  return `// Generated independently from the web optical sampler. Do not edit.\npackage pics.lab.icons\n\nimport pics.lab.icons.symbols.*\nimport kotlin.math.abs\nimport kotlin.test.*\n\nclass NativeCorpusTest {\n    @Test fun wholeCorpusDecodesAndPreservesCenter() {\n        val corpus = listOf(${Object.keys(corpus.symbols).map(id => `\`${propertyName(id)}\``).join(',')})\n        assertEquals(${Object.keys(corpus.symbols).length}, corpus.size)\n        for (symbol in corpus) for (variant in symbol.variants) for (path in variant.paths) {\n            val buffer = FloatArray(path.coordinates.size)\n            path.sample(1, 1f, 0, 1f, buffer)\n            path.sample(1, 0f, 1, 0f, buffer)\n            assertContentEquals(path.coordinates, buffer, symbol.id)\n        }\n        assertSame(cog, cog)\n    }\n\n    @Test fun floatSamplingMatchesWebGeometry() {\n${calls.join('\n')}\n    }\n\n    @Test fun calendarCoordinatesStrokeAndSpacingMatchWeb() {\n${calendarCalls.join('\n')}\n    }\n}\n\nprivate fun assertWebSample(symbol: SymbolData, variant: IconVariant, weight: Float, opsz: Float, pathIndex: Int, indices: IntArray, expected: DoubleArray) {\n    val path = symbol.variants[variant.ordinal].paths[pathIndex]\n    val target = FloatArray(path.coordinates.size)\n    val weightAxis = symbol.axes.weight\n    val opticalAxis = symbol.axes.opsz\n    path.sample(if (weight < weightAxis.default) 0 else 1, weightAxis.position(weight), if (opsz < opticalAxis.default) 0 else 1, opticalAxis.position(opsz), target)\n    for (index in indices.indices) {\n        // At 48 logical units this is less than one 1/1024-pixel coordinate step.\n        assertTrue(abs(target[indices[index]].toDouble() - expected[index]) < 1.0 / 2048.0, "Web/native geometry differs: \${symbol.id}/$variant/$weight/$opsz/$pathIndex/\${indices[index]}")\n    }\n}\n\nprivate fun assertCalendarSample(symbol: SymbolData, weight: Float, optical: Float, digit: Int, spacing: Double, width: Double, indices: IntArray, values: DoubleArray) {\n    val calendar = symbol.calendar!!\n    val path = calendar.digits[digit]\n    val ws = if (weight < symbol.axes.weight.default) 0 else 1\n    val os = if (optical < symbol.axes.opsz.default) 0 else 1\n    val wp = symbol.axes.weight.position(weight)\n    val op = symbol.axes.opsz.position(optical)\n    assertEquals(spacing, calendar.spacing.sample(ws, wp, os, op).toDouble(), 0.00001)\n    assertEquals(width, path.strokeWidth!!.sample(ws, wp, os, op).toDouble(), 0.00001)\n    val target = FloatArray(path.coordinates.size)\n    path.sample(ws, wp, os, op, target)\n    for (i in indices.indices) assertEquals(values[i], target[indices[i]].toDouble(), 1.0 / 2048.0)\n}\n`;
}
