import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import { strFromU8, unzipSync } from 'fflate';
import { parseDocumentation } from '../lib/docs-markdown.js';
import { assertRemoteBenchmark } from './measurement.js';
import { authoringComposeSource, readAuthoringExample, authoringTutorialSource } from '../lib/authoring-tutorial.js';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/** Независимые circle measurements из входа tutorial, без чтения compiled d. */
export function tutorialCircleExpectations(spec) {
  const anchors = new Map();
  for (const anchor of spec.anchors) {
    if (anchor.kind === 'canvas' && anchor.at === 'center') anchors.set(anchor.id, { x: 0.5, y: 0.5 });
    else if (anchor.kind === 'polar' && anchors.has(anchor.from)) {
      const base = anchors.get(anchor.from), angle = anchor.angle * Math.PI / 180;
      anchors.set(anchor.id, { x: base.x + Math.cos(angle) * anchor.distance, y: base.y + Math.sin(angle) * anchor.distance });
    } else throw new Error('authoring tutorial oracle: неподдержанный якорь');
  }
  return spec.parts.map(part => {
    assert.equal(part.geometry.kind, 'circle', 'authoring tutorial oracle: нужен круговой пример');
    const center = anchors.get(part.geometry.center);
    assert(center, 'authoring tutorial oracle: неизвестный центр');
    return { id: part.id, center, radius: part.geometry.radius, paint: part.paint };
  });
}

/** SVG shape API даёт другое наблюдение, чем metadata из compiler. */
export function assertAuthoringRender(observed, expected) {
  const near = (actual, wanted, tolerance, label) => {
    assert(Number.isFinite(actual) && Math.abs(actual - wanted) <= tolerance, `${label}: ${actual} != ${wanted}`);
  };
  for (const row of observed) {
    assert.equal(row.width, row.size); assert.equal(row.height, row.size);
    assert.equal(row.viewBox, '0 0 1 1'); assert(row.staticMatches);
    assert.deepEqual(row.parts, expected.map(part => part.id));
    assert.equal(row.paths.length, expected.length);
    for (const [index, path] of row.paths.entries()) {
      const part = expected[index], radius = part.radius;
      assert(path.d.trim() && path.length > 0, `${part.id}: пустой контур`);
      near(path.length, 2 * Math.PI * radius, radius * 0.01, `${part.id}: длина окружности`);
      near(path.bounds.x, part.center.x - radius, 0.0002, `${part.id}: x`);
      near(path.bounds.y, part.center.y - radius, 0.0002, `${part.id}: y`);
      near(path.bounds.width, radius * 2, 0.0002, `${part.id}: ширина`);
      near(path.bounds.height, radius * 2, 0.0002, `${part.id}: высота`);
      assert.equal(path.opacity, 1); assert.equal(path.visibility, 'visible'); assert.notEqual(path.display, 'none');
      if (part.paint.kind === 'stroke') {
        assert.equal(path.fill, 'none'); assert.notEqual(path.stroke, 'none');
        near(path.strokeWidth, part.paint.width, 0.00001, `${part.id}: штрих`);
      } else assert.notEqual(path.fill, 'none');
    }
  }
}

/** Types проверяются в consumer без source aliases; каждый запрет имеет свой diagnostic. */
export function authoringTypeConsumer() {
  return `import { compileDesignSpec, compileDesignSymbol } from '@labpics/icons/authoring';
import { exportCompose } from '@labpics/icons/authoring/compose';
import type { CompileDesignSpecOptions, DesignSpec, DesignSpecGlyph, DesignGeometry } from '@labpics/icons/authoring';
import type { IconSymbol } from '@labpics/icons/render';
declare const spec: DesignSpec;
const symbol: IconSymbol = compileDesignSymbol({ icon: 'focus-beacon', master: () => spec, gestures: {
  scan: { duration: 720, tracks: [{ partId: 'signal', property: 'rotate', stops: [[0, 0], [1, 360]] }] },
} });
const kotlin: string = exportCompose(symbol, { packageName: 'my.app.icons' }).source;
void kotlin;
// @ts-expect-error — в Compose переносится символ с опорами, не необработанный рецепт.
exportCompose(spec, { packageName: 'my.app.icons' });
const options: CompileDesignSpecOptions = { icon: 'focus-beacon', variant: 'filled', size: 16 };
const typedGlyph: DesignSpecGlyph = compileDesignSpec(spec, options);
const shape: DesignGeometry = { kind: 'circle', center: 'center', radius: 0.2 };
void typedGlyph; void shape;
// @ts-expect-error — оптические оси здесь не принимаются.
compileDesignSpec(spec, { icon: 'invalid', axes: { weight: 1 } });
// @ts-expect-error — variant является закрытым контрактом.
compileDesignSpec(spec, { icon: 'invalid', variant: 'bold' });
// @ts-expect-error — произвольный path не входит в геометрическую грамматику.
const rawShape: DesignGeometry = { kind: 'path', d: 'M0 0L1 1' };
// @ts-expect-error — внутренний модуль не является public subpath.
import { parseDesignSpec as privateParser } from '@labpics/icons/authoring/design-spec';
void rawShape; void privateParser;
`;
}

/** Server markup must keep the same masks and paint when the client renders it. */
export async function verifyInlineSvg(page, { symbol, samples }) {
  const visible = page.locator('#inline-icon');
  for (const { options, ids, standalone, copies } of samples) {
    await page.evaluate(svg => {
      document.body.innerHTML = '<div id="inline-first" hidden></div><div id="inline-icon" style="display:inline-flex;color:#236653"></div>';
      document.querySelector('#inline-icon').innerHTML = svg;
    }, standalone);
    const reference = await visible.screenshot();
    const client = await page.evaluate(async ({ symbol, options, ids, copies }) => {
      const first = document.querySelector('#inline-first'), second = document.querySelector('#inline-icon');
      first.innerHTML = copies[0]; second.innerHTML = copies[1];
      const { renderIcon } = await import('/bundles/authoring-inline.js');
      return ids.map(id => renderIcon(symbol, options, id));
    }, { symbol, options, ids, copies });
    assert((await visible.screenshot()).equals(reference), `hidden copy changed visible SVG at ${options.size}px`);
    assert.notEqual(copies[0], copies[1], 'distinct host IDs collapsed');
    assert.deepEqual(client, copies, 'client SVG differs from the server markup');
  }
}

async function verifyFileHandoff(page, consumer, document, example) {
  const script = parseDocumentation(document).examples.find(block => block.includes("from './beacon.mjs'") && block.includes('packDotLottie('));
  assert(script, 'The guide must include the executable file export');
  const folder = mkdtempSync(join(consumer, 'file-handoff-'));
  writeFileSync(join(folder, 'beacon.mjs'), example);
  writeFileSync(join(folder, 'export-beacon.mjs'), script);
  execFileSync(process.execPath, ['export-beacon.mjs'], { cwd: folder, stdio: 'inherit', windowsHide: true });

  const archive = unzipSync(readFileSync(join(folder, 'beacon.lottie')));
  const { animations: [entry] } = JSON.parse(strFromU8(archive['manifest.json']));
  const clip = JSON.parse(strFromU8(archive[`a/${entry.id}.json`]));
  const ink = clip.slots.ink.p.k.map(channel => Math.round(channel * 255)).join(',');
  const painted = await page.evaluate(async svg => {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 96;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, 96, 96);
      const { data } = ctx.getImageData(0, 0, 96, 96);
      const colors = new Set();
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 255) colors.add(data.subarray(i, i + 3).join(','));
      }
      return [...colors];
    } finally { URL.revokeObjectURL(url); }
  }, readFileSync(join(folder, 'beacon.svg'), 'utf8'));
  assert.deepEqual(painted, [ink], 'The exported SVG must keep the Lottie color when used as an image');
}

/** Проверка actual tarball после замеров; компилятор не попадает в готовый SVG consumer. */
export async function verifyAuthoringConsumer({ browser, prepared, origin, outdir, output }) {
  assertRemoteBenchmark();
  const document = readFileSync(join(prepared.source, 'docs/authoring.md'), 'utf8');
  const example = readAuthoringExample(prepared.source);
  const typeSource = join(prepared.consumer, 'authoring-types.ts');
  writeFileSync(typeSource, authoringTypeConsumer());
  const requireSource = createRequire(join(prepared.source, 'package.json'));
  const typescriptPackagePath = requireSource.resolve('typescript/package.json');
  const typescriptPackage = JSON.parse(readFileSync(typescriptPackagePath, 'utf8'));
  const typescript = join(dirname(typescriptPackagePath), typescriptPackage.bin.tsc);
  const typescriptVersion = typescriptPackage.version;
  execFileSync(process.execPath, [typescript, '--noEmit', '--strict', '--module', 'nodenext',
    '--target', 'es2022', '--lib', 'es2022,dom', typeSource],
  { cwd: prepared.consumer, stdio: 'inherit', windowsHide: true });
  const source = join(prepared.consumer, 'authoring-tutorial.ts');
  const program = `${authoringComposeSource(authoringTutorialSource(example))}
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { DesignSpecError, renderGlyphSvg } from '@labpics/icons/authoring';
import { renderIcon } from '@labpics/icons/render';
function refuses(action, code) {
  assert.throws(action, error => error instanceof DesignSpecError && error.code === code);
}
refuses(() => compileDesignSpec({ ...spec, d: 'M0 0L1 1' }, { icon: 'unsafe' }), 'RAW_PATH_FORBIDDEN');
refuses(() => compileDesignSpec(spec, { icon: 'unsafe', axes: { weight: 1 } }), 'UNKNOWN_FIELD');
refuses(() => compileDesignSpec({ ...spec, composition: { kind: 'compound', fillRule: 'evenodd' } }, { icon: 'unsafe' }), 'UNSUPPORTED_COMPOSITION');
const repeat = compileDesignSpec(spec, { icon: beacon.id, size: axes.opsz[1] });
assert.deepEqual(repeat, glyph);
assert.equal(glyph.svg, beacon.outline);
assert.equal(glyph.provenance.kind, 'design-spec');
assert.equal(glyph.provenance.state, 'candidate');
assert.equal(glyph.parts.length, spec.parts.length);
for (const [index, part] of glyph.parts.entries()) {
  assert.equal(part.id, spec.parts[index].id);
  assert.equal(part.role, spec.parts[index].role);
  assert.equal(part.zIndex, index);
}
const renderings = [16,24,48].map(size => ({ size, svg: renderGlyphSvg(
  compileDesignSpec(spec, { icon: beacon.id, size }), { instanceId: 'docs-' + size }),
}));
writeFileSync(process.argv[2], JSON.stringify({ glyph, spec, renderings, compose: kotlin, refusals: 3 }));
// A normalization that drops punctuation or folds Unicode merges these roots.
const ids = ['panel:é', 'panel:é'];
const samples = [16, 24].map(size => {
  const options = { variant: 'filled', size };
  return { options, ids, standalone: renderIcon(beacon, options), copies: ids.map(id => renderIcon(beacon, options, id)) };
});
writeFileSync(process.argv[3], JSON.stringify({ symbol: beacon, samples }));
`;
  writeFileSync(source, program);
  const executable = join(prepared.consumer, 'authoring-tutorial.mjs');
  const compiled = await build({ entryPoints: [source], outfile: executable, bundle: true, platform: 'node',
    format: 'esm', target: 'es2022', metafile: true, logLevel: 'silent' });
  const inputs = Object.keys(compiled.metafile.inputs).map(path => path.replaceAll('\\', '/'));
  assert(inputs.some(path => path.endsWith('/dist/authoring/index.js')), 'tutorial не импортировал installed authoring entrypoint');
  assert(inputs.some(path => path.endsWith('/dist/authoring/compose.js')), 'sample не импортировал installed Compose exporter');
  assert(!inputs.some(path => /catalog\.json|anatomy\.json|\/dist\/(?:motion|lottie)\//.test(path)), 'authoring импортировал чужой каталог или motion');
  const material = join(output, 'authoring-material.json');
  const inlineMaterial = join(prepared.consumer, 'authoring-inline.json');
  execFileSync(process.execPath, [executable, material, inlineMaterial], { cwd: prepared.consumer, stdio: 'inherit', windowsHide: true });
  const result = JSON.parse(readFileSync(material, 'utf8'));
  const expected = tutorialCircleExpectations(result.spec);
  const exportedSvg = result.renderings.find(row => row.size === 24).svg;

  const staticSource = join(prepared.consumer, 'authoring-static.mjs');
  writeFileSync(staticSource, `export const svg = ${JSON.stringify(exportedSvg)};\n`);
  const staticBundle = await build({ entryPoints: [staticSource], outfile: join(outdir, 'authoring-static.js'),
    bundle: true, format: 'esm', platform: 'browser', minify: true, metafile: true, logLevel: 'silent' });
  assert.equal(Object.keys(staticBundle.metafile.inputs).length, 1, 'готовый SVG импортирует authoring runtime');
  await build({ stdin: { contents: "export { renderIcon } from '@labpics/icons/render';", resolveDir: prepared.consumer },
    outfile: join(outdir, 'authoring-inline.js'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'silent' });
  const page = await browser.newPage({ viewport: { width: 560, height: 180 }, deviceScaleFactor: 1 });
  try {
    await page.goto(origin);
    const observed = await page.evaluate(async renderings => {
      const { svg } = await import('/bundles/authoring-static.js');
      document.head.querySelectorAll('style').forEach(style => style.remove());
      document.body.innerHTML = '<main aria-label="Авторский символ"><div id="sizes"></div></main>';
      const host = document.querySelector('#sizes');
      Object.assign(host.style, { display: 'flex', gap: '48px', padding: '32px', color: '#202124' });
      return renderings.map(({ size, svg: instance }) => {
        const container = document.createElement('span');
        container.innerHTML = size === 24 ? svg : instance;
        host.append(container);
        const element = container.querySelector('svg');
        element.setAttribute('role', 'img'); element.setAttribute('aria-label', 'Фокус активен');
        const bounds = element.getBoundingClientRect();
        return { size, width: bounds.width, height: bounds.height,
          parts: [...element.querySelectorAll('[data-part]')].map(part => part.dataset.part),
          paths: [...element.querySelectorAll('path')].map(path => {
            const bounds = path.getBBox(), style = getComputedStyle(path);
            return { d: path.getAttribute('d'), length: path.getTotalLength(),
              bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
              fill: style.fill, stroke: style.stroke, strokeWidth: parseFloat(style.strokeWidth),
              opacity: parseFloat(style.opacity), visibility: style.visibility, display: style.display };
          }),
          viewBox: element.getAttribute('viewBox'), staticMatches: svg === renderings.find(row => row.size === 24).svg };
      });
    }, result.renderings);
    assertAuthoringRender(observed, expected);
    assert.equal(await page.getByRole('img', { name: 'Фокус активен' }).count(), 3);
    await page.screenshot({ path: join(output, 'authoring-consumer.png') });
    await verifyInlineSvg(page, JSON.parse(readFileSync(inlineMaterial, 'utf8')));
    await verifyFileHandoff(page, prepared.consumer, document, example);
    const report = { sourceSha: prepared.revision, tarballSha256: prepared.tarballSha256,
      tutorialSha256: sha256(document), exampleSha256: sha256(example), browser: browser.version(),
      types: { version: typescriptVersion, resolution: 'nodenext', strict: true, negativeControls: 4, consumerSha256: sha256(readFileSync(typeSource)) },
      authoringInputs: inputs, staticInputs: Object.keys(staticBundle.metafile.inputs),
      glyphDigest: result.glyph.provenance.specSha256, refusals: result.refusals, observed,
      scope: 'installed public tutorial -> compile -> exported static SVG; no optical-axis or performance claim', complete: true };
    writeFileSync(join(output, 'authoring-consumer.json'), JSON.stringify(report, null, 2));
    return { report, compose: result.compose };
  } finally { await page.close(); }
}
