#!/usr/bin/env node
/**
 * Записанный IR, текущие авторские символы и motion используют один compiler.
 * Default/source parts, fingerprint, bounds и topology вычисляются при сборке;
 * браузер получает замкнутый символ и не восстанавливает анатомию из path.
 */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateReleaseTypeDependencyGraph, validateReleaseRuntimeDependencyGraph } from './lib/release-contract.js';
import { recoverOwnedDirectory, replaceOwnedDirectory } from './lib/owned-directory.js';
import { renderSymbolModules, symbolExportName, symbolModuleDeclaration, variationModuleDeclaration, variationRuntimeTargets,
  authorContentVariationIconNames, contentVariationModuleDeclaration, contentVariationRuntimeTargets } from './lib/symbol-modules.js';
import { loadAuthorBaseline } from './lib/author-baseline.js';
import { compiledAuthorSymbolPayload } from './lib/authored-symbol-payload.js';
import { sourcePacketRuntimeTargets } from './lib/source-packet.js';
import { compileAuthorAnatomyWithEvidence } from './lib/author-anatomy.js';
import { authorVariationIconNames, authorVariationLawNames } from './lib/author-variation.js';
import { renderLottieSymbolModule, lottieSymbolDeclaration } from './lib/lottie-geometry.js';
import { authorStateLawNames, compileAuthorStateGroups, renderStateGroupModule, stateGroupDeclaration,
  stateRuntimeTargets, stateRuntimeBuildOptions } from './lib/author-state-groups.js';
import { authorStateVariationGroupNames, compileAuthorStateVariations, renderStateVariationModule,
  stateVariationDeclaration } from './lib/author-state-variations.js';
import { authorMotionSymbolNames, compileAuthorMotionSymbols, renderAuthorMotionModule, authorMotionModuleDeclaration } from './lib/author-motion.js';
import { authorMotionTargets } from './lib/author-motion-targets.js';
import { projectAuthorCapsuleMotion, renderAuthorCapsuleMotionModule, authorCapsuleMotionModuleDeclaration } from './lib/author-capsule-motion.js';
import { compileAuthorClockMotionSymbols, renderAuthorClockMotionModule, authorClockMotionModuleDeclaration } from './lib/author-clock-motion.js';
import { compileOpticalCorpus } from './lib/optical-corpus.js';
import { loadSymbolSource } from './lib/symbol-source.js';
import { compileSymbolMotion, compileSymbolFamilies, renderSymbolFamilyModule, symbolFamilyDeclaration } from './lib/symbol-motion.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = ['ir', 'symbols', 'variations', 'content-variations', 'motion', 'lottie', 'export', 'authoring', 'states', 'state-variations', 'gestures', 'render'];
// Motion сохраняет имена публичных exports; capsule задаёт имя glyph на своей границе.
const MINIFIED_ENTRIES = new Set(['src/motion/index.ts', 'src/ir/author-capsule-runtime.ts',
  'src/authoring/index.ts', 'src/authoring/compose.ts', 'src/render/index.ts', 'src/lottie/index.ts']);
const REQUIRED_DECLARATIONS = ['author-capsule-motion-types.d.ts', 'author-annulus-types.d.ts', 'author-content-types.d.ts', 'author-capsule-types.d.ts', 'author-catalog.generated.d.ts', 'author-provenance.d.ts', 'author-source.d.ts', 'authored-variation.d.ts', 'candidates.d.ts', 'catalog.generated.d.ts', 'compiler.d.ts', 'glyph-types.d.ts', 'index.d.ts', 'paint-types.d.ts', 'recipes.d.ts', 'render.d.ts', 'request.d.ts'];
const read = (root, file) => JSON.parse(readFileSync(join(root, file), 'utf8'));

/** Только локальный checkout и его OS namespace: неизвестный или живой PID сохраняется. */
function recoverAbandonedStaging(root) {
  for (const name of readdirSync(root)) {
    const owner = /^\.dist-ir-build-([1-9]\d*)-[A-Za-z0-9]{6}$/.exec(name);
    if (!owner) continue;
    const pid = Number(owner[1]);
    if (!Number.isSafeInteger(pid)) continue;
    const path = join(root, name);
    try {
      if (!lstatSync(path).isDirectory()) continue;
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    try {
      process.kill(pid, 0);
      continue;
    } catch (error) {
      // ESRCH подтверждает отсутствие процесса. EPERM и reuse PID не разрешают GC.
      if (error.code !== 'ESRCH') continue;
    }
    rmSync(path, { recursive: true, force: true });
  }
}

function entryKind(path) {
  const entry = lstatSync(path);
  if (entry.isDirectory()) return 'directory';
  if (entry.isFile()) return 'file';
  throw new Error(`build-ir: symbolic link или специальный файл запрещён: ${path}`);
}

function listFiles(root, directory = root) {
  return readdirSync(directory).sort().flatMap(name => {
    const path = join(directory, name);
    return entryKind(path) === 'directory' ? listFiles(root, path) : [relative(root, path).replaceAll('\\', '/')];
  });
}

function copyStaticEntry(source, target) {
  if (entryKind(source) === 'file') {
    copyFileSync(source, target);
    return;
  }
  mkdirSync(target);
  for (const name of readdirSync(source).sort()) copyStaticEntry(join(source, name), join(target, name));
}

function retainStaticArtifacts(output, staging) {
  if (entryKind(output) !== 'directory') throw new Error('build-ir: dist обязан быть каталогом статической сборки');
  for (const name of readdirSync(output).sort()) {
    // IR, символы и motion пересобираются; скрытые каталоги прежних транзакций не являются
    // статическими артефактами и не переходят в новую опубликованную эпоху.
    if (!TARGETS.includes(name) && !name.startsWith('.')) copyStaticEntry(join(output, name), join(staging, name));
  }
}

function moduleProvenance(root, name) {
  if (!isAbsolute(name) && !name.startsWith('../') && !name.startsWith(`..${sep}`)) return name;
  const tooling = join(root, 'node_modules');
  if (!lstatSync(tooling, { throwIfNoEntry: false })?.isSymbolicLink()) return name;
  // esbuild resolves the clean pack's tooling junction before recording input paths.
  const path = relative(realpathSync(tooling), resolve(root, name));
  if (!path || isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) return name;
  return `node_modules/${path.split(sep).join('/')}`;
}

export async function bundle(root, staging, entry, target, external = []) {
  const source = realpathSync(root);
  const minification = MINIFIED_ENTRIES.has(entry)
    ? { minify: true } : { minify: false, minifyWhitespace: true };
  const compiled = await build({
    absWorkingDir: source,
    entryPoints: [join(source, entry)], outfile: join(staging, target),
    bundle: true, charset: 'utf8', external, format: 'esm', legalComments: 'none',
    logLevel: 'info', ...minification,
    platform: 'browser', sourcemap: false, write: false, metafile: true,
    target: 'es2022', treeShaking: true,
    ...stateRuntimeBuildOptions(entry),
  });
  // В provenance входят модули с оставленным кодом; pure reexport с нулём
  // bytes не становится фиктивным включённым модулем.
  const output = compiled.outputFiles[0];
  const modules = Object.entries(Object.values(compiled.metafile.outputs)[0].inputs)
    .filter(([, input]) => input.bytesInOutput > 0).map(([name]) => moduleProvenance(source, name)).sort();
  const headers = modules.map(name => `// ${name}\n`).join('');
  writeFileSync(output.path, headers + output.text);
}

/** Shared author source projection, independent of optics and distribution layout. */
export function createAuthorSourceProjection({ author, authorSpec, catalog, grid, createGlyphCompiler }) {
  const annotations = compileAuthorAnatomyWithEvidence(author, authorSpec, grid);
  const annotatedSources = annotations.contracts;
  const authorSources = Object.fromEntries(Object.entries(author.icons).map(([icon, variants]) => [icon,
    Object.fromEntries(Object.entries(variants).map(([variant, item]) => [variant, {
      ...item, sourceContract: annotatedSources[`${icon}/${variant}`] ?? item.sourceContract,
    }])),
  ]));
  const names = Object.keys(author.icons).sort();
  const sourceCatalog = {
    canvas: catalog.canvas,
    axes: catalog.axes,
    icons: Object.fromEntries(names.map(icon => [icon, {
      source: Object.fromEntries(['outline', 'filled'].map(variant => [variant, authorSources[icon][variant].sourceContract])),
      model: null,
    }])),
  };
  const staticIcons = Object.fromEntries(names.flatMap(icon =>
    ['outline', 'filled'].map(variant => [symbolExportName(icon, variant), author.icons[icon][variant].artifactSvg])));
  const compiler = createGlyphCompiler({
    catalog: sourceCatalog, anatomy: { version: 1, glyphs: {} }, grid, staticIcons,
  });
  return { annotations, authorSources, compiler, names };
}

async function compileIrTargets({ root, staging, preview = false }) {
  const optics = compileOpticalCorpus(root, { preview });
  execFileSync(process.execPath, [join(root, 'scripts/build-anatomy-projection.mjs')], { cwd: root, stdio: 'inherit' });
  const declarations = mkdtempSync(join(tmpdir(), 'lab-icons-ir-dts-'));
  try {
    const authorSpec = read(root, 'semantics/author-anatomy.json');
    const stateSpec = read(root, 'semantics/author-state-groups.json');
    const stateLaws = authorStateLawNames(stateSpec);
    const stateVariationNames = authorStateVariationGroupNames(stateSpec, authorSpec);
    const contentVariationNames = authorContentVariationIconNames(authorSpec);
    const variationLaws = authorVariationLawNames(authorSpec);
    const motionNames = authorMotionSymbolNames(authorSpec);
    const capsuleMotionNames = authorMotionTargets(authorSpec).capsules;
    const clockMotionNames = authorMotionTargets(authorSpec).clocks;
    for (const name of TARGETS) mkdirSync(join(staging, name));
    mkdirSync(join(staging, 'ir/symbol-data'));
    const bundles = await Promise.allSettled([
      bundle(root, staging, 'src/ir/index.ts', 'ir/index.js', ['../legacy-static.js', './compiler.js']),
      bundle(root, staging, 'src/ir/compiler.ts', 'ir/compiler.js', ['./request.js']),
      bundle(root, staging, 'src/ir/request.ts', 'ir/request.js'),
      bundle(root, staging, 'src/ir/author-request-runtime.ts', 'ir/author-request-runtime.js', ['./request.js']),
      bundle(root, staging, 'src/ir/symbol-runtime.ts', 'ir/symbol-runtime.js', ['./request.js', './author-request-runtime.js']),
      ...variationRuntimeTargets(variationLaws).map(target =>
        bundle(root, staging, target.entry, `ir/${target.runtime}`, ['./request.js', './symbol-runtime.js', './author-request-runtime.js', './annulus-geometry-runtime.js'])),
      ...contentVariationRuntimeTargets(contentVariationNames).map(target =>
        bundle(root, staging, target.entry, `ir/${target.runtime}`, ['./request.js', './symbol-runtime.js', './author-request-runtime.js', './content-geometry-runtime.js', './annulus-geometry-runtime.js'])),
      ...(variationLaws.includes('annulus.counter-scale') || stateVariationNames.length || contentVariationNames.length
        ? [bundle(root, staging, 'src/ir/annulus-geometry-runtime.ts', 'ir/annulus-geometry-runtime.js')] : []),
      ...(stateVariationNames.length
        ? [bundle(root, staging, 'src/states/annulus-runtime.ts', 'ir/state-annulus-runtime.js', ['../ir/annulus-geometry-runtime.js'])] : []),
      bundle(root, staging, 'src/ir/contour-runtime.ts', 'ir/contour-runtime.js'),
      bundle(root, staging, 'src/ir/recipes.ts', 'ir/recipes.js'),
      bundle(root, staging, 'src/ir/render.ts', 'ir/render.js'),
      bundle(root, staging, 'src/render/index.ts', 'render/index.js'),
      bundle(root, staging, 'src/authoring/index.ts', 'authoring/index.js', ['../ir/render.js']),
      bundle(root, staging, 'src/authoring/compose.ts', 'authoring/compose.js'),
      bundle(root, staging, 'src/ir/candidates.ts', 'ir/candidates.js', ['./index.js']),
      bundle(root, staging, 'src/motion/index.ts', 'motion/index.js', ['../ir/contour-runtime.js']),
      ...(motionNames.length ? [bundle(root, staging, 'src/motion/gesture-runtime.ts', 'ir/gesture-runtime.js')] : []),
      ...(capsuleMotionNames.length ? [bundle(root, staging, 'src/ir/author-capsule-motion-runtime.ts', 'ir/capsule-motion-runtime.js')] : []),
      ...(clockMotionNames.length ? [bundle(root, staging, 'src/ir/author-clock-motion-runtime.ts', 'ir/clock-motion-runtime.js')] : []),
      bundle(root, staging, 'src/lottie/index.ts', 'export/lottie.js'),
      ...stateRuntimeTargets(stateLaws).map(target => bundle(root, staging, target.entry, `ir/${target.runtime}`)),
      // Serializer остаётся build-only: runtime групп потребляет проверенные строки.
      bundle(root, declarations, 'src/ir/svg-assembly.ts', 'svg-assembly.mjs'),
    ]);
    // Все операции записи завершаются до удаления staging при ошибке одной
    // сборки: поздняя запись иначе заново создаст уже убранный каталог.
    const failedBundle = bundles.find(result => result.status === 'rejected');
    if (failedBundle) throw failedBundle.reason;
    execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(root, 'tsconfig.build.json'), '--outDir', declarations], { cwd: root, stdio: 'inherit' });
    for (const file of REQUIRED_DECLARATIONS) copyFileSync(join(declarations, 'ir', file), join(staging, 'ir', file));
    copyFileSync(join(declarations, 'render/index.d.ts'), join(staging, 'render/index.d.ts'));
    // The build/runtime sampler is maintained in core; its public declaration
    // stays at the render boundary without exposing a second package path.
    copyFileSync(join(root, 'src/core/optical-sampling.d.ts'), join(staging, 'render/optical-grid.d.ts'));
    copyFileSync(join(declarations, 'motion/symbol-state.d.ts'), join(staging, 'motion/symbol-state.d.ts'));
    if (clockMotionNames.length) copyFileSync(join(declarations, 'ir/author-clock-motion-types.d.ts'), join(staging, 'ir/author-clock-motion-types.d.ts'));
    // Source state-types публикуется под прежним IR specifier того же владельца.
    writeFileSync(join(staging, 'motion/index.d.ts'), readFileSync(join(declarations, 'motion/index.d.ts'), 'utf8')
      .replaceAll('../states/contour-types.js', '../ir/contour-state-types.js'));
    writeFileSync(join(staging, 'motion/execution.d.ts'), readFileSync(join(root, 'src/motion/execution.d.ts'), 'utf8')
      .replaceAll('../states/contour-types.js', '../ir/contour-state-types.js')
      .replaceAll('../states/types.js', '../ir/state-types.js')
      .replaceAll('../states/source-types.js', '../ir/source-state-types.js'));
    for (const file of ['index.d.ts', 'symbol-export.d.ts', 'dotlottie.d.ts', 'types.d.ts']) {
      copyFileSync(join(declarations, 'lottie', file), join(staging, 'export', file === 'index.d.ts' ? 'lottie.d.ts' : file));
    }
    if (motionNames.length) {
      writeFileSync(join(staging, 'ir/gesture-types.d.ts'), readFileSync(join(declarations, 'motion/gesture-types.d.ts'), 'utf8')
        .replaceAll('./index.js', '../motion/index.js').replaceAll('../ir/author-provenance.js', './author-provenance.js'));
    }
    if (stateLaws.includes('source.replace')) {
      writeFileSync(join(staging, 'ir/source-state-types.d.ts'), readFileSync(join(declarations, 'states/source-types.d.ts'), 'utf8')
        .replaceAll('./types.js', './state-types.js'));
    }
    copyFileSync(join(declarations, 'authoring/index.d.ts'), join(staging, 'authoring/index.d.ts'));
    copyFileSync(join(declarations, 'authoring/compose.d.ts'), join(staging, 'authoring/compose.d.ts'));
    copyFileSync(join(declarations, 'authoring/design-spec.d.ts'), join(staging, 'authoring/design-spec.d.ts'));
    copyFileSync(join(declarations, 'authoring/design-symbol.d.ts'), join(staging, 'authoring/design-symbol.d.ts'));
    copyFileSync(join(declarations, 'authoring/symbol-source.d.ts'), join(staging, 'authoring/symbol-source.d.ts'));
    for (const [source, target] of [['types', 'state-types'], ['common-types', 'state-common-types'], ['contour-types', 'contour-state-types']]) {
      writeFileSync(join(staging, 'ir', `${target}.d.ts`), readFileSync(join(declarations, 'states', `${source}.d.ts`), 'utf8')
        .replaceAll('./common-types.js', './state-common-types.js'));
    }
    if (stateVariationNames.length) copyFileSync(join(declarations, 'states/annulus-types.d.ts'), join(staging, 'ir/state-annulus-types.d.ts'));

    const catalog = read(root, 'semantics/catalog.json');
    const grid = read(root, 'semantics/grid.json');
    const author = loadAuthorBaseline(root);
    const variationNames = new Set(authorVariationIconNames(authorSpec));
    const { createGlyphCompiler } = await import(pathToFileURL(join(staging, 'ir/compiler.js')).href);
    const { annotations, authorSources, compiler, names } = createAuthorSourceProjection({
      author, authorSpec, catalog, grid, createGlyphCompiler,
    });
    const compiledModules = [];
    const sourceDocument = loadSymbolSource(root);
    const payloads = Object.fromEntries(names.map(icon => [icon, compiledAuthorSymbolPayload(icon, authorSources[icon], compiler)]));
    const semantics = Object.fromEntries(names.map(icon => [icon,
      compileSymbolMotion(icon, optics.symbols[icon].data, annotations.gesturesByVariant, sourceDocument.symbols[icon], annotations.jointEvidence, sourceDocument.opticalProfiles)]));
    const families = compileSymbolFamilies(semantics, sourceDocument, optics);
    for (const icon of names) {
      const payload = payloads[icon];
      const { variation } = payload;
      if (variationNames.has(icon) !== !!variation) throw new Error(`build-ir: ${icon}: compiled variation не совпадает с author spec`);
      if (contentVariationNames.includes(icon) !== !!payload.contentVariation) throw new Error(`build-ir: ${icon}: compiled content variation не совпадает с author spec`);
      if (!optics.symbols[icon]) throw new Error(`build-ir: optical masters are missing for ${icon}`);
      const modules = renderSymbolModules({ ...payload, opticalData: optics.symbols[icon].data, semantics: semantics[icon] });
      if (capsuleMotionNames.includes(icon)) {
        const motion = projectAuthorCapsuleMotion(payload);
        writeFileSync(join(staging, 'gestures', `${icon}.js`), renderAuthorCapsuleMotionModule(motion));
        writeFileSync(join(staging, 'gestures', `${icon}.d.ts`), authorCapsuleMotionModuleDeclaration(motion));
      }
      compiledModules.push(modules);
      writeFileSync(join(staging, 'symbols', `${icon}.js`), modules.symbol);
      writeFileSync(join(staging, 'symbols', `${icon}.d.ts`), symbolModuleDeclaration(icon, { optical: true }));
      if (modules.variation) {
        writeFileSync(join(staging, 'ir/symbol-data', `${icon}.js`), modules.data);
        writeFileSync(join(staging, 'variations', `${icon}.js`), modules.variation);
        writeFileSync(join(staging, 'variations', `${icon}.d.ts`), variationModuleDeclaration(icon, variation.outline.law,
          ['outline', 'filled'].filter(variant => variation[variant])));
      }
      if (modules.contentVariation) {
        writeFileSync(join(staging, 'content-variations', `${icon}.js`), modules.contentVariation);
        writeFileSync(join(staging, 'content-variations', `${icon}.d.ts`), contentVariationModuleDeclaration(icon));
      }
      writeFileSync(join(staging, 'lottie', `${icon}.js`), renderLottieSymbolModule(icon));
      writeFileSync(join(staging, 'lottie', `${icon}.d.ts`), lottieSymbolDeclaration());
    }
    for (const target of sourcePacketRuntimeTargets(compiledModules)) await bundle(root, staging, target.entry, `ir/${target.runtime}`);
    const { compileSymbolEffect } = await import(pathToFileURL(join(staging, 'motion/index.js')).href);
    const motionSymbols = compileAuthorMotionSymbols(author, authorSpec, { grid, catalog, createGlyphCompiler, compileSymbolEffect });
    for (const [icon, payload] of Object.entries(motionSymbols)) {
      writeFileSync(join(staging, 'gestures', `${icon}.js`), renderAuthorMotionModule(payload));
      writeFileSync(join(staging, 'gestures', `${icon}.d.ts`), authorMotionModuleDeclaration(payload));
    }
    const clockSymbols = compileAuthorClockMotionSymbols(author, authorSpec, { grid, catalog, createGlyphCompiler });
    for (const [icon, payload] of Object.entries(clockSymbols)) {
      writeFileSync(join(staging, 'gestures', `${icon}.js`), renderAuthorClockMotionModule(payload));
      writeFileSync(join(staging, 'gestures', `${icon}.d.ts`), authorClockMotionModuleDeclaration(payload));
    }
    const assembly = await import(pathToFileURL(join(declarations, 'svg-assembly.mjs')).href);
    const stateGroups = compileAuthorStateGroups(author, stateSpec, { compiler, grid, ...assembly });
    for (const [name, payload] of Object.entries(stateGroups)) {
      writeFileSync(join(staging, 'states', `${name}.js`), renderStateGroupModule(payload));
      writeFileSync(join(staging, 'states', `${name}.d.ts`), stateGroupDeclaration(stateSpec, name));
    }
    for (const [name, family] of Object.entries(families)) {
      const legacy = stateGroups[name];
      writeFileSync(join(staging, 'states', `${name}.js`), (legacy ? renderStateGroupModule(legacy) : '') + renderSymbolFamilyModule(family));
      writeFileSync(join(staging, 'states', `${name}.d.ts`), (legacy ? stateGroupDeclaration(stateSpec, name) : '') + symbolFamilyDeclaration());
    }
    const stateVariations = compileAuthorStateVariations(stateGroups, author, stateSpec, authorSpec, annotations, grid);
    if (JSON.stringify(Object.keys(stateVariations).sort()) !== JSON.stringify(stateVariationNames)) {
      throw new Error('build-ir: state variation admission не совпал с author declarations');
    }
    for (const [name, payload] of Object.entries(stateVariations)) {
      writeFileSync(join(staging, 'state-variations', `${name}.js`), renderStateVariationModule(payload));
      writeFileSync(join(staging, 'state-variations', `${name}.d.ts`), stateVariationDeclaration(stateSpec, name));
    }
    return names.length;
  } finally {
    rmSync(declarations, { recursive: true, force: true });
  }
}

function validateStagedSurface(staging, contract) {
  const actual = listFiles(staging).map(file => `dist/${file}`).sort();
  const isTarget = file => TARGETS.includes(file.split('/')[1]);
  const generated = actual.filter(isTarget);
  const expected = contract.files.filter(isTarget).sort();
  const missing = contract.files.filter(file => !actual.includes(file));
  const extra = generated.filter(file => !expected.includes(file));
  if (missing.length || extra.length) {
    throw new Error(`build-ir output surface drift: regenerate release projection from actual catalog; missing=${missing.join(',')}; extra=${extra.join(',')}`);
  }
  const readText = file => readFileSync(join(staging, file.slice(5)), 'utf8');
  const errors = [
    ...validateReleaseTypeDependencyGraph({ contract, readText }),
    ...validateReleaseRuntimeDependencyGraph({ contract, readText }),
  ];
  if (errors.length) throw new Error(`build-ir dependency closure:\n${errors.join('\n')}`);
}

/** Команда сборки и проверки отказов проходят одну границу публикации всей эпохи. */
export async function buildIr({ root = ROOT, compileTargets = compileIrTargets, transactionFs, preview = false } = {}) {
  const output = join(root, 'dist');
  const backup = join(root, '.dist-ir-previous');
  recoverAbandonedStaging(root);
  recoverOwnedDirectory({ output, backup, fs: transactionFs });
  // PID входит в атомарно созданное имя: crash до записи marker не оставляет unknown owner.
  const staging = mkdtempSync(join(root, `.dist-ir-build-${process.pid}-`));
  try {
    retainStaticArtifacts(output, staging);
    const symbolCount = await compileTargets({ root, staging, preview });
    validateStagedSurface(staging, read(root, 'release/contract.json'));
    // Соседний staging остаётся на той же файловой системе. Две rename могут дать
    // временно отсутствующий dist, но не смешанный набор IR/symbols/motion.
    replaceOwnedDirectory({ staging, output, backup, fs: transactionFs });
    return symbolCount;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const symbolCount = await buildIr({ preview: process.argv.includes('--preview') });
  console.log(`build-ir: ${symbolCount} current author symbol modules + recorded IR + isolated motion`);
}
