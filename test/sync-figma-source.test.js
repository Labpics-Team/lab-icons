import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { runProcessTree } from './helpers/run-process-tree.js';
import { createCleanPackSource, cleanPackEnvironment } from '../scripts/check-package-artifact.js';
import { bundle, createAuthorSourceProjection } from '../scripts/build-ir.mjs';
import { authorStateLawNames, compileAuthorStateGroups, renderStateGroupModule, stateRuntimeTargets } from '../scripts/lib/author-state-groups.js';
import { createGlyphCompiler } from '../src/ir/compiler.js';
import * as assembly from '../src/ir/svg-assembly.js';
import { authorMasterVersion, authorPathFingerprint, loadAuthorBaseline } from '../scripts/lib/author-baseline.js';
import { loadSymbolSource, projectAuthorBaseline } from '../scripts/lib/symbol-source.js';
import { stateArtifactConsumerSource, statePackageExpectations } from '../scripts/lib/state-artifact-consumer.js';
import { normalizeFigmaSvg } from '../scripts/lib/figma-import.js';
import { syncFigmaSource } from '../scripts/lib/sync-figma-source.js';
const repository = fileURLToPath(new URL('..', import.meta.url));
const temporary = [];
const sha = value => createHash('sha256').update(value).digest('hex');
const write = (root, path, bytes) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), bytes); };
function writeCapture(root, receipt, svg) {
  const normalized = normalizeFigmaSvg(svg);
  receipt.sha256 = sha(svg); receipt.bytes = Buffer.byteLength(svg);
  receipt.normalizedSource = { ...receipt.normalizedSource, sha256: sha(normalized), pathFingerprintSha256: authorPathFingerprint(normalized) };
  write(root, receipt.master, svg);
}
afterEach(async () => {
  for (const path of temporary.splice(0)) {
    if (dirname(path) !== tmpdir() || !path.includes('lab-icons-sync-')) throw new Error('unexpected cleanup path');
    await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
// Removing the full snapshot and its build output can exceed the default hook limit on Windows CI.
}, 60_000);
function fixture({ sameVersion = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lab-icons-sync-')); temporary.push(root);
  const captureRoot = join(root, 'capture');
  const source = loadSymbolSource(repository);
  source.symbols = { accessibility: source.symbols.accessibility };
  delete source.symbols.accessibility.compatibilityStatic;
  delete source.symbols.accessibility.opticalMaster;
  source.components = {}; source.compatibility.stateGroups.groups = {};
  source.symbols.accessibility.variants.outline.anatomy.classification = 'semantic';
  source.symbols.accessibility.variants.outline.anatomy.parts[0].id = 'authored-body';
  write(root, 'symbols/source.json', JSON.stringify(source));
  const manifest = projectAuthorBaseline(source);
  manifest.source.version = sameVersion
    ? authorMasterVersion(source.symbols.accessibility.variants.outline.provenance, source.capture.source)
    : (BigInt(source.capture.source.version) + 1n).toString();
  for (const variant of ['outline', 'filled']) {
    const old = source.symbols.accessibility.variants[variant].provenance;
    const bytes = readFileSync(join(repository, old.master));
    write(root, old.master, bytes);
    const receipt = manifest.icons.accessibility[variant];
    delete receipt.version;
    receipt.master = `masters/figma/${manifest.source.version}/${old.style}/accessibility.svg`;
    const svg = variant === 'outline' ? bytes.toString().replace(/\bd="M(-?[\d.]+)/, (_, number) => `d="M${Number(number) + 0.01}`) : bytes.toString();
    writeCapture(captureRoot, receipt, svg);
  }
  return { root, captureRoot, source, manifest };
}
it('writes only a changed master, preserves old capture references and drops stale semantic parts', () => {
  const input = fixture();
  const result = syncFigmaSource({ ...input, write: true });
  expect(result.changed.map(({ id, variant }) => `${id}/${variant}`)).toEqual(['accessibility/outline']);
  expect(result.unchanged).toBe(1);
  const next = loadSymbolSource(input.root);
  expect(next.symbols.accessibility.variants.outline.anatomy.classification).toBe('unclassified');
  expect(next.symbols.accessibility.variants.outline.anatomy.parts[0].id).not.toBe('authored-body');
  expect(next.symbols.accessibility.variants.filled.provenance.master).toBe(input.source.symbols.accessibility.variants.filled.provenance.master);
  expect(existsSync(join(input.root, input.manifest.icons.accessibility.filled.master))).toBe(false);
  expect(loadAuthorBaseline(input.root).icons.accessibility.outline.author.version).toBe(input.manifest.source.version);
  expect(loadAuthorBaseline(input.root).icons.accessibility.filled.author.version)
    .toBe(authorMasterVersion(input.source.symbols.accessibility.variants.filled.provenance, input.source.capture.source));
});
it('refuses to replace an immutable master before changing the active source', () => {
  const input = fixture({ sameVersion: true });
  const original = readFileSync(join(input.root, 'symbols/source.json'), 'utf8');
  expect(() => syncFigmaSource({ ...input, write: true })).toThrow('immutable master would be overwritten');
  expect(readFileSync(join(input.root, 'symbols/source.json'), 'utf8')).toBe(original);
});

it('an incoming receipt cannot overwrite the trusted Outline/Filled style', () => {
  const input = fixture();
  input.manifest.icons.accessibility.outline.style = 'Filled';
  syncFigmaSource({ ...input, write: true });
  expect(loadSymbolSource(input.root).symbols.accessibility.variants.outline.provenance.style).toBe('Outline');
  expect(() => loadAuthorBaseline(input.root)).not.toThrow();
});

it('retains the reviewed master when only SVG path separator spelling changes', () => {
  const input = fixture();
  const symbol = input.source.symbols.accessibility;
  symbol.opticalMaster = 'symbols/optics/accessibility.json';
  write(input.root, 'symbols/source.json', JSON.stringify(input.source));
  const previous = symbol.variants.outline;
  const svg = readFileSync(join(input.root, previous.provenance.master), 'utf8');
  const reexport = svg.replace(/(\bd="M-?[\d.]+)\s+(?=-?[\d.])/, '$1,');
  expect(reexport).not.toBe(svg);
  const incoming = input.manifest.icons.accessibility.outline;
  writeCapture(input.captureRoot, incoming, reexport);
  expect(incoming.normalizedSource.pathFingerprintSha256).not.toBe(previous.provenance.normalizedSource.pathFingerprintSha256);

  expect(syncFigmaSource({ ...input, write: true })).toMatchObject({ changed: [], unchanged: 2 });
  const retained = loadSymbolSource(input.root).symbols.accessibility.variants.outline;
  expect(retained).toEqual({ ...previous, provenance: { ...previous.provenance,
    version: authorMasterVersion(previous.provenance, input.source.capture.source) } });
  expect(existsSync(join(input.root, incoming.master))).toBe(false);
});

it('does not confuse separators with exponents, signs, fraction boundaries or compact arc flags', () => {
  const input = fixture();
  const symbol = input.source.symbols.accessibility;
  symbol.opticalMaster = 'symbols/optics/accessibility.json';
  const retained = symbol.variants.outline.provenance;
  const incoming = input.manifest.icons.accessibility.outline;
  const source = readFileSync(join(input.root, retained.master), 'utf8');
  const withPath = d => source.replace(/\bd="[^"]+"/, `d="${d}"`);
  const original = 'M8 +8c1e+0 -.5 1.2 13.4 3 0a2 2 0 01+4-.5Z';
  writeCapture(input.root, retained, withPath(original));
  write(input.root, 'symbols/source.json', JSON.stringify(input.source));

  const same = 'M8,+8c1e+0,-.5 1.2,13.4 3,0a2,2,0,01+4-.5Z';
  writeCapture(input.captureRoot, incoming, withPath(same));
  expect(syncFigmaSource({ ...input, write: true })).toMatchObject({ changed: [], unchanged: 2 });
  const retainedSource = readFileSync(join(input.root, 'symbols/source.json'), 'utf8');
  for (const [before, after] of [['1e+0', '1e-1'], ['-.5', '+.5'], ['1.2 13.4', '1.21 3.4'], ['01+4', '10+4']]) {
    const different = original.replace(before, after);
    expect(different).not.toBe(original);
    writeCapture(input.captureRoot, incoming, withPath(different));
    expect(() => syncFigmaSource({ ...input, write: true })).toThrow('requires review of its optical masters');
    expect(readFileSync(join(input.root, 'symbols/source.json'), 'utf8')).toBe(retainedSource);
    expect(existsSync(join(input.root, incoming.master))).toBe(false);
  }
});

it('does not reuse optical bindings for coordinate, order, fill rule or transform changes', () => {
  const input = fixture();
  input.source.symbols.accessibility.opticalMaster = 'symbols/optics/accessibility.json';
  const original = JSON.stringify(input.source);
  write(input.root, 'symbols/source.json', original);
  const incoming = input.manifest.icons.accessibility.outline;
  const assertUnchanged = (reason = 'requires review of its optical masters') => {
    expect(() => syncFigmaSource({ ...input, write: true })).toThrow(reason);
    expect(readFileSync(join(input.root, 'symbols/source.json'), 'utf8')).toBe(original);
    expect(existsSync(join(input.root, incoming.master))).toBe(false);
  };
  assertUnchanged();
  const master = input.source.symbols.accessibility.variants.outline.provenance;
  const svg = readFileSync(join(input.root, master.master), 'utf8');
  const reversed = (svg.match(/<path\b[^>]*\/>/g) ?? []).reverse();
  expect(reversed).toHaveLength(2);
  writeCapture(input.captureRoot, incoming, svg.replace(/<path\b[^>]*\/>/g, () => reversed.shift()));
  expect(incoming.normalizedSource.pathFingerprintSha256).not.toBe(master.normalizedSource.pathFingerprintSha256);
  assertUnchanged();

  const repainted = svg.replace('fill-rule="evenodd"', 'fill-rule="nonzero"');
  expect(repainted).not.toBe(svg);
  writeCapture(input.captureRoot, incoming, repainted);
  assertUnchanged();

  const transformed = svg.replace(/<g\b/, '<g transform="translate(.01 0)"');
  expect(transformed).not.toBe(svg);
  incoming.sha256 = sha(transformed);
  incoming.bytes = Buffer.byteLength(transformed);
  write(input.captureRoot, incoming.master, transformed);
  assertUnchanged(expect.objectContaining({ code: 'MASTER_UNSUPPORTED' }));
});

it('A re-export keeps the original optical artwork, gesture and state transitions', async () => {
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'lab-icons-sync-')); temporary.push(temporaryRoot);
  const root = createCleanPackSource(repository, join(temporaryRoot, 'repository'));
  const captureRoot = join(temporaryRoot, 'capture');
  const source = loadSymbolSource(root), manifest = projectAuthorBaseline(source);
  const before = loadAuthorBaseline(root, { manifest });
  const read = path => JSON.parse(readFileSync(join(root, path), 'utf8'));
  const anatomy = read('semantics/anatomy.json'), grid = read('semantics/grid.json');
  manifest.source.version = (BigInt(manifest.source.version) + 1n).toString();
  const states = source.compatibility.stateGroups;
  const expected = { ...states, source: { ...states.source, version: manifest.source.version } };
  for (const [id, variants] of Object.entries(manifest.icons)) for (const [variant, receipt] of Object.entries(variants)) {
    const bytes = readFileSync(join(root, receipt.master));
    delete receipt.version;
    receipt.master = `masters/figma/${manifest.source.version}/${variant === 'outline' ? 'Outline' : 'Filled'}/${id}.svg`;
    if (variant === 'outline' && ['cloud-download', 'eye'].includes(id)) {
      const original = before.icons[id][variant];
      let reexport = bytes.toString().replace('<svg width="24" height="24"', '<svg height="24" width="24"');
      if (id === 'eye') {
        reexport = reexport.replace(/^(<svg[^>]*>)([\s\S]*)(<\/svg>\s*)$/, '$1<g id="visibility-menu">$2</g>$3');
        expect(reexport).toContain('<g id="visibility-menu">');
        receipt.nodeSha256 = sha(reexport);
      }
      writeCapture(captureRoot, receipt, reexport);
      expect(receipt.sha256).not.toBe(original.sha256);
      expect(receipt.normalizedSource.sha256).not.toBe(original.normalizedSource.sha256);
      expect(receipt.normalizedSource.pathFingerprintSha256).toBe(original.normalizedSource.pathFingerprintSha256);
    } else write(captureRoot, receipt.master, bytes);
  }
  write(captureRoot, 'receipt.json', JSON.stringify(manifest));
  const run = async (file, args, signal = AbortSignal.timeout(30_000)) => {
    const result = await runProcessTree(file, args, { cwd: root, env: cleanPackEnvironment(), signal });
    expect(result.error, `${result.stdout}\n${result.stderr}`).toBeUndefined();
    expect(result.status, `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`).toBe(0);
    return result.stdout;
  };
  const synced = JSON.parse(await run(process.execPath, ['scripts/sync-figma-source.mjs', '--capture', captureRoot,
    '--manifest', join(captureRoot, 'receipt.json'), '--write']));
  expect(synced).toMatchObject({ changed: [], unchanged: manifest.counts.variants });
  const next = loadAuthorBaseline(root);
  expect(next.source.version).toBe(manifest.source.version);
  expect(existsSync(join(root, 'masters/figma', manifest.source.version))).toBe(false);
  expect(Object.keys(next.icons)).toEqual(Object.keys(before.icons));
  for (const [id, variants] of Object.entries(before.icons)) for (const [variant, original] of Object.entries(variants)) {
    const receipt = next.icons[id][variant];
    expect(receipt.master).toBe(original.master);
    expect(receipt.author, `${id}/${variant}`).toEqual(original.author);
  }
  expect(read('semantics/author-state-groups.json')).toEqual(expected);
  // The checked-in legacy catalog is independent of the capture version. Its anatomy must not move.
  expect(read('semantics/anatomy.json')).toEqual(anatomy);
  // This capture changes only the state source receipt. The ordinary package
  // verifier already builds and installs the complete artifact.
  const stateSpec = read('semantics/author-state-groups.json');
  const authorSpec = read('semantics/author-anatomy.json');
  const catalog = read('semantics/catalog.json');
  const { compiler } = createAuthorSourceProjection({ author: next, authorSpec, catalog, grid, createGlyphCompiler });
  const payloads = compileAuthorStateGroups(next, stateSpec, { compiler, grid, ...assembly });
  const dist = join(root, 'dist');
  for (const area of ['ir', 'motion']) mkdirSync(join(dist, area), { recursive: true });
  for (const target of stateRuntimeTargets(authorStateLawNames(stateSpec))) {
    await bundle(root, dist, target.entry, `ir/${target.runtime}`);
  }
  await bundle(root, dist, 'src/ir/contour-runtime.ts', 'ir/contour-runtime.js');
  await bundle(root, dist, 'src/motion/index.ts', 'motion/index.js', ['../ir/contour-runtime.js']);
  for (const [name, payload] of Object.entries(payloads))
    write(root, `dist/states/${name}.js`, renderStateGroupModule(payload));
  write(root, 'state-expected.json', JSON.stringify(statePackageExpectations(before, expected, grid)));
  write(root, 'state-consumer.mjs', "import { readFileSync } from 'node:fs';\n" + stateArtifactConsumerSource());
  await run(process.execPath, ['state-consumer.mjs']);
  // The installed API must distinguish a new receipt from the same old drawing.
  write(root, 'state-expected.json', JSON.stringify(statePackageExpectations(before, states, grid)));
  const stale = await runProcessTree(process.execPath, ['state-consumer.mjs'], {
    cwd: root, env: cleanPackEnvironment(), signal: AbortSignal.timeout(30_000),
  });
  expect(stale.error).toBeUndefined();
  expect(stale.status).toBe(1);
  expect(stale.stderr).toMatch(/state artifact: .*spec\/source.*provenance/);
}, 330_000);
