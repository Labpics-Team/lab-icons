import { createHash } from 'node:crypto';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const sha256 = value => createHash('sha256').update(value).digest('hex');

/** Строка literal принадлежит тому же installed artifact, что named export. */
export function staticAdapterSource(variant, svg, root = false) {
  if (!['outline', 'filled'].includes(variant)) throw new TypeError('benchmark: неизвестный static variant');
  if (svg === undefined) {
    const name = root ? (variant === 'outline' ? 'accessibilityOutline' : 'accessibilityFilled') : variant;
    const source = root ? '@labpics/icons' : '@labpics/icons/symbols/accessibility';
    return `export { ${name} as svg } from '${source}';\n`;
  }
  if (typeof svg !== 'string' || !svg.startsWith('<svg') || !svg.includes('</svg>')) throw new TypeError('benchmark: literal обязан содержать actual SVG');
  return `export const svg = ${JSON.stringify(svg)};\n`;
}

/** Parsed inputs не выдаются за retained runtime; компрессоры совпадают у всех lanes. */
export function bundleMeasurements(bytes, metafile) {
  const retained = new Map();
  for (const output of Object.values(metafile.outputs)) for (const [file, input] of Object.entries(output.inputs)) {
    if (input.bytesInOutput > 0) retained.set(file, (retained.get(file) ?? 0) + input.bytesInOutput);
  }
  return { rawBytes: bytes.length, gzipBytes: gzipSync(bytes, { level: 9 }).length,
    brotliBytes: brotliCompressSync(bytes).length, sha256: sha256(bytes),
    inputs: Object.entries(metafile.inputs).map(([file, input]) => ({ file, bytes: input.bytes })),
    retainedInputs: [...retained].map(([file, bytesInOutput]) => ({ file, bytesInOutput })),
    compressors: { gzip: 'node:zlib level 9', brotli: 'node:zlib defaults' } };
}

/** Один owner static graph contract используется driver и сохранённым анализом. */
export function inspectStaticRuntime(retainedInputs) {
  if (!Array.isArray(retainedInputs)) return { verdict: 'INCOMPLETE', reason: 'MISSING_RETAINED_GRAPH' };
  if (Array.from(retainedInputs).some(row => !row || typeof row.file !== 'string' || !row.file.length ||
      !Number.isSafeInteger(row.bytesInOutput) || row.bytesInOutput <= 0)) return { verdict: 'INCOMPLETE', reason: 'INVALID_RETAINED_GRAPH' };
  const forbidden = retainedInputs.filter(row => /\/(?:dist\/(?:ir|motion|authoring)\/|(?:catalog\.json|anatomy(?:\.runtime)?\.json)$)/.test(row.file.replaceAll('\\', '/')));
  return { verdict: forbidden.length ? 'FAIL' : 'PASS', forbidden };
}

export async function makeStaticPair(prepared, variant, outdir) {
  const installed = await import(pathToFileURL(join(prepared.packageRoot, 'dist/symbols/accessibility.js')).href);
  const svg = installed[variant];
  if (typeof svg !== 'string') throw new Error(`benchmark: installed static ${variant} отсутствует`);
  const pair = { icon: 'accessibility', variant, artifact: prepared.tarballSha256, svgSha256: sha256(svg),
    svgBytes: Buffer.byteLength(svg), completedBytes: svg.length, count: 1,
    comparison: 'same installed SVG string; imported adapter versus literal; no historical geometry comparison', bundles: [], browser: [] };
  for (const label of ['imported', 'root', 'literal']) {
    const entry = join(prepared.consumer, `static-${variant}-${label}.mjs`);
    writeFileSync(entry, staticAdapterSource(variant, label === 'literal' ? svg : undefined, label === 'root'));
    const file = join(outdir, `${prepared.label}-static-accessibility-${variant}-${label}.js`);
    const result = await build({ entryPoints: [entry], outfile: file, bundle: true, format: 'esm', platform: 'browser',
      target: 'es2022', minify: true, metafile: true, logLevel: 'silent' });
    const bytes = readFileSync(file);
    if (label === 'root') {
      const bundled = await import(`data:text/javascript;base64,${bytes.toString('base64')}`);
      if (bundled.svg !== svg || Object.keys(bundled).length !== 1) {
        throw new Error(`benchmark: installed root ${variant} differs from the per-symbol SVG`);
      }
    }
    const facts = bundleMeasurements(bytes, result.metafile);
    if (inspectStaticRuntime(facts.retainedInputs).verdict !== 'PASS') {
      throw new Error(`benchmark: ${label}/${variant} retained catalog/authoring/motion/IR runtime`);
    }
    pair.bundles.push({ label, file, ...facts });
  }
  return pair;
}
