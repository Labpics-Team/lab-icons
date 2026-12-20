import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, win32 } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkPackageArtifact,
  createCleanPackSource,
  localTarballSpecifier,
  mutateExportWithEscapedFillRule,
  mutateExportWithHalfCanvasClip,
  mutateExportWithNestedSvgViewport,
  mutateExportWithoutRootAttribute,
  mutateFirstPathCoordinate,
  pnpmInvocation,
  refusalModuleRunnerSource,
  shouldCopyCleanPackPath,
  validateInstalledPackage,
} from '../scripts/check-package-artifact.js';
import { symbolReleaseProjection } from '../scripts/lib/symbol-modules.js';
import { lottieSymbolDeclaration, renderLottieSymbolModule } from '../scripts/lib/lottie-geometry.js';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

const roots = [];

it('refusal runner сохраняет компактную ошибку большого transitive module и завершает pending output', async () => {
  const { spawnSync } = await vi.importActual('node:child_process');
  const root = mkdtempSync(join(tmpdir(), 'lab-icons-refusal-runner-'));
  roots.push(root);
  const marker = 'installed source svg.fill обязан быть currentColor';
  const encoded = Buffer.from(marker).toString('base64');
  write(root, 'compiler.mjs', 'void 0;'.repeat(10_000) +
    `setImmediate(() => process.stdout.write('refusal-output-drained'));` +
    `throw Object.assign(new TypeError(Buffer.from('${encoded}', 'base64').toString()), { code: 'SOURCE_REFUSAL' });\n`);
  write(root, 'consumer.mjs', `import './compiler.mjs';\n`);
  write(root, 'runner.mjs', refusalModuleRunnerSource());
  const run = args => spawnSync(process.execPath, args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const direct = run([join(root, 'consumer.mjs')]);
  expect(direct.status).toBe(1);
  expect(direct.error).toBeUndefined();
  // В macOS receipt сохранились ровно первые 65536 bytes stderr, до настоящего message.
  // Здесь квалифицируется та же проекция; потеря OS pipe на этой платформе не утверждается.
  expect(Buffer.from(direct.stderr).subarray(0, 65536).toString().includes(marker)).toBe(false);
  expect(() => JSON.parse(direct.stderr)).toThrow();

  const caught = run([join(root, 'runner.mjs'), pathToFileURL(join(root, 'consumer.mjs')).href]);
  expect(caught.status).toBe(1);
  expect(caught.error).toBeUndefined();
  expect(JSON.parse(caught.stderr)).toEqual({ name: 'TypeError', message: marker, code: 'SOURCE_REFUSAL' });
  expect(caught.stdout).toBe('refusal-output-drained');
  expect(Buffer.from(caught.stderr).subarray(0, 65536).toString().includes(marker)).toBe(true);
});

it('refusal runner не принимает успешный consumer или чужую ошибку за ожидаемый source отказ', async () => {
  const { spawnSync } = await vi.importActual('node:child_process');
  const root = mkdtempSync(join(tmpdir(), 'lab-icons-refusal-controls-'));
  roots.push(root);
  const marker = 'fingerprint drift accessibility/outline';
  write(root, 'runner.mjs', refusalModuleRunnerSource());
  const run = source => {
    write(root, 'consumer.mjs', source);
    return spawnSync(process.execPath, [join(root, 'runner.mjs'), pathToFileURL(join(root, 'consumer.mjs')).href], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
  };
  const success = run(`console.log(${JSON.stringify(marker)});\n`);
  expect(success.status).toBe(0);
  expect(success.stderr).toBe('');
  const unrelated = run(`throw new Error('unrelated loader failure');\n`);
  expect(unrelated.status).toBe(1);
  expect(JSON.parse(unrelated.stderr)).toEqual({ name: 'Error', message: 'unrelated loader failure' });
  expect(unrelated.stderr.includes(marker)).toBe(false);
  const refused = run(`throw new Error(${JSON.stringify(marker)});\n`);
  expect(refused.status).toBe(1);
  expect(JSON.parse(refused.stderr).message).toBe(marker);
});

it('installed motion smoke сравнивает значения и порядок стадий независимо от порядка ключей', () => {
  const source = readFileSync(new URL('../scripts/check-package-artifact.js', import.meta.url), 'utf8');
  const line = source.split('\n').find(entry => entry.includes("throw new Error('current declared motion differs:"));
  const assertion = line.match(/` +(if .*?)\\n`/)[1];
  const verify = new Function('effect', 'expectedEffect', 'icon', 'variant', 'isDeepStrictEqual', assertion);
  const target = { partId: 'arrow', property: 'x', from: 0, to: 0, unit: 'viewBox' };
  const stage = { partId: 'arrow', property: 'x', unit: 'viewBox', to: -1, at: 0, duration: 180 };
  const expected = { version: 3, targets: [target], stages: [stage, { ...stage, to: 0, at: 180 }] };
  const actual = { ok: true, effect: {
    version: 3,
    targets: [{ partId: 'arrow', property: 'x', unit: 'viewBox', from: 0, to: 0 }],
    stages: expected.stages.map(entry => Object.fromEntries(Object.entries(entry).reverse())),
  } };
  expect(() => verify(actual, expected, 'arrow-back', 'outline', isDeepStrictEqual)).not.toThrow();
  for (const change of [
    effect => { effect.targets[0].unit = 'px'; },
    effect => { effect.targets[0].from = 1; },
    effect => { effect.stages.reverse(); },
    effect => { effect.stages[0].duration = 179; },
    effect => { effect.stages.pop(); },
  ]) {
    const changed = structuredClone(actual);
    change(changed.effect);
    expect(() => verify(changed, expected, 'arrow-back', 'outline', isDeepStrictEqual)).toThrow(/current declared motion differs/);
  }
  expect(() => verify({ ...actual, ok: false }, expected, 'arrow-back', 'outline', isDeepStrictEqual)).toThrow();
});
const CONTRACT = symbolReleaseProjection(JSON.parse(readFileSync(new URL('../release/contract.json', import.meta.url), 'utf8')), ['fixture']);

function write(root, path, content = '') {
  const absolute = join(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content, 'utf8');
}

function validPackage() {
  const root = mkdtempSync(join(tmpdir(), 'lab-icons-artifact-fixture-'));
  roots.push(root);
  write(
    root,
    'package.json',
    `${JSON.stringify({
      name: '@labpics/icons',
      version: '0.2.0',
      private: false,
      main: './dist/index.js',
      module: './dist/index.js',
      types: './dist/index.d.ts',
      publishConfig: { access: 'public' },
      sideEffects: false,
      files: CONTRACT.files,
      exports: CONTRACT.exports,
    })}\n`,
  );
  write(root, 'README.md', '# fixture\n');
  write(root, 'LICENSE', 'MIT\n');
  write(root, 'dist/index.js', 'export const accessibilityOutline = `<svg/>`;\n');
  write(root, 'dist/index.d.ts', 'export declare const accessibilityOutline: string;\n');
  write(root, 'dist/render/index.js', 'export const renderIcon = () => "<svg/>";\n');
  write(root, 'dist/render/index.d.ts', "import type { OpticalPath } from './optical-grid.js';\nexport declare function renderIcon(path: OpticalPath): string;\n");
  write(root, 'dist/render/optical-grid.d.ts', 'export interface OpticalPath { readonly commands: string }\n');
  write(root, 'dist/legacy-static.js', 'export default {};\n');
  write(root, 'dist/ir/index.js', 'import "./compiler.js"; import "../legacy-static.js"; export const iconIds = []; export const glyph = () => ({});\n');
  write(
    root,
    'dist/ir/index.d.ts',
    `import type { CatalogIconId } from './catalog.generated.js';\n` +
      `export type { GlyphIR } from './compiler.js';\n` +
      'export declare const iconIds: readonly CatalogIconId[]; export declare function glyph(): unknown;\n',
  );
  write(root, 'dist/ir/catalog.generated.d.ts', "export type CatalogIconId = 'fixture';\n");
  write(root, 'dist/ir/author-catalog.generated.d.ts', "export type AuthorIconId = 'fixture';\n");
  write(root, 'dist/ir/author-provenance.d.ts', "export interface AuthorSourceProvenance { readonly kind: 'figma' }\n");
  write(root, 'dist/ir/author-source.d.ts', "import type { AuthorIconId } from './author-catalog.generated.js';\nimport type { GlyphIR } from './compiler.js';\nexport type { AuthorSourceProvenance } from './author-provenance.js';\nexport type AuthorSourceGlyph = GlyphIR & { readonly icon: AuthorIconId };\n");
  write(root, 'dist/ir/recipes.js', 'export const buildDirectionalArrow = () => ({});\n');
  write(root, 'dist/ir/recipes.d.ts', 'export declare function buildDirectionalArrow(): unknown;\n');
  write(root, 'dist/ir/candidates.js', 'export const registerCandidates = () => {};\n');
  write(root, 'dist/ir/candidates.d.ts', 'export declare function registerCandidates(): void;\n');
  write(root, 'dist/ir/compiler.js', 'import "./request.js"; export const fixture = 1;\n');
  write(root, 'dist/ir/compiler.d.ts', "export type { GlyphIR } from './glyph-types.js';\nexport type IconVariant = 'outline' | 'filled';\n");
  write(root, 'dist/ir/glyph-types.d.ts', "import type { GlyphModelErrorCode } from './request.js';\nimport type { AuthorVariationProvenance } from './authored-variation.js';\nimport type { AuthorAnnulusVariationProvenance } from './author-annulus-types.js';\nimport type { AuthorCapsuleVariationProvenance } from './author-capsule-types.js';\nimport type { AuthorContentVariationProvenance } from './author-content-types.js';\nimport type { FillPaint } from './paint-types.js';\nexport interface GlyphIR { readonly code: GlyphModelErrorCode; readonly variation?: AuthorVariationProvenance | AuthorAnnulusVariationProvenance | AuthorCapsuleVariationProvenance | AuthorContentVariationProvenance; readonly paint?: FillPaint }\n");
  write(root, 'dist/ir/author-annulus-types.d.ts', "export interface AuthorAnnulusVariationProvenance { readonly kind: 'authored-variation' }\n");
  write(root, 'dist/ir/author-capsule-types.d.ts', "export interface AuthorCapsuleVariationProvenance { readonly kind: 'authored-variation' }\n");
  write(root, 'dist/ir/author-content-types.d.ts', "export interface AuthorContentVariationProvenance { readonly kind: 'authored-variation' }\n");
  write(root, 'dist/ir/paint-types.d.ts', "export interface FillPaint { readonly kind: 'fill' }\n");
  write(root, 'dist/ir/authored-variation.d.ts', "export interface AuthorVariationProvenance { readonly kind: 'authored-variation' }\n");
  write(root, 'dist/ir/request.js', 'export const fixture = 1;\n');
  write(root, 'dist/ir/request.d.ts', "export type GlyphModelErrorCode = 'CANDIDATES_REQUIRED';\n");
  write(root, 'dist/ir/author-request-runtime.js', 'export const fixture = 1;\n');
  write(root, 'dist/ir/symbol-runtime.js', 'import "./request.js"; import "./author-request-runtime.js"; export const fixture = 1;\n');
  write(root, 'dist/ir/contour-runtime.js', 'export const fixture = 1;\n');
  write(root, 'dist/ir/state-types.d.ts', "export type { StateRefusal } from './state-common-types.js';\n");
  write(root, 'dist/ir/state-common-types.d.ts', 'export interface StateRefusal { readonly ok: false }\n');
  write(root, 'dist/ir/contour-state-types.d.ts', "import type { StateRefusal } from './state-common-types.js';\nexport type PreparedContourStateEffect = StateRefusal | { readonly ok: true };\n");
  write(root, 'dist/ir/render.js', 'export const fixture = 1;\n');
  write(root, 'dist/ir/render.d.ts', "import type { GlyphIR } from './compiler.js';\nexport declare function renderGlyphSvg(glyph: GlyphIR): string;\n");
  write(root, 'dist/authoring/index.js', 'export const compileDesignSpec = () => ({});\n');
  for (const file of ['index.d.ts', 'design-spec.d.ts', 'design-symbol.d.ts', 'symbol-source.d.ts', 'compose.d.ts', 'compose.js']) {
    write(root, `dist/authoring/${file}`, readFileSync(new URL(`../dist/authoring/${file}`, import.meta.url), 'utf8'));
  }
  write(root, 'dist/motion/index.js', 'import "../ir/contour-runtime.js"; export const fixture = 1;\n');
  write(root, 'dist/motion/execution.d.ts', 'export interface SymbolPlayback { stop(): void }\n');
  write(root, 'dist/motion/symbol-state.d.ts', 'export interface SymbolController { dispose(): void }\n');
  write(root, 'dist/motion/index.d.ts', "export type { SymbolController } from './symbol-state.js'; export type { SymbolPlayback } from './execution.js'; import type { StateRefusal } from '../ir/state-types.js'; import type { PreparedContourStateEffect } from '../ir/contour-state-types.js'; export declare const fixture: StateRefusal | PreparedContourStateEffect;\n");
  write(root, 'dist/export/lottie.js', 'export const exportLottie = () => ({}); export const lottieCapabilities = () => ({});\n');
  for (const file of ['index.d.ts', 'types.d.ts', 'symbol-export.d.ts', 'dotlottie.d.ts']) {
    write(root, `dist/export/${file === 'index.d.ts' ? 'lottie.d.ts' : file}`, readFileSync(new URL(`../dist/export/${file === 'index.d.ts' ? 'lottie.d.ts' : file}`, import.meta.url), 'utf8'));
  }
  write(root, 'dist/symbols/fixture.js', 'import "../ir/symbol-runtime.js"; export const glyph = () => ({}); export const glyphCapabilities = () => ({});\n');
  write(root, 'dist/symbols/fixture.d.ts', "import type { AuthorSourceGlyph } from '../ir/author-source.js';\nexport declare function glyph(): AuthorSourceGlyph;\n");
  const unavailableTarget = { ok: false, reason: { code: 'PATH_INVALID', message: 'fixture' } };
  write(root, 'dist/lottie/fixture.js', renderLottieSymbolModule('fixture', { outline: unavailableTarget, filled: unavailableTarget }));
  write(root, 'dist/lottie/fixture.d.ts', lottieSymbolDeclaration());
  return root;
}

afterEach(() => {
  vi.mocked(execFileSync).mockReset();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('check-package-artifact', () => {

  it.each([
    ['linux', 'accepted'],
    ['linux', 'attw'],
    ['linux', 'publint'],
    ['win32', 'accepted'],
    ['win32', 'attw'],
    ['win32', 'publint'],
  ])('проверяет именно packed tarball и сохраняет отказы обоих анализаторов (%s, %s)', (platform, verdict) => {
    const fixture = mkdtempSync(join(tmpdir(), 'lab-icons-type-gate-'));
    roots.push(fixture);
    write(
      fixture,
      'package.json',
      JSON.stringify({
        ...JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')),
        files: CONTRACT.files,
        exports: CONTRACT.exports,
      }),
    );
    write(fixture, 'release/contract.json', JSON.stringify(CONTRACT));
    mkdirSync(join(fixture, 'node_modules'));
    write(fixture, 'dist/index.js', 'previous build');

    const calls = [];
    let tarball;
    let installedTarball;
    const typeFailure = Object.assign(new Error('attw rejected fixture types'), {
      status: 17,
      stdout: Buffer.from('fixture type diagnostic'),
      stderr: Buffer.from('fixture analyzer failure'),
    });
    vi.mocked(execFileSync).mockImplementation((command, args, options) => {
      const argv = platform === 'win32' ? args.slice(4) : args;
      calls.push({ command, args: [...args], argv: [...argv], cwd: options.cwd });
      if (argv[0] === 'pack') {
        const packDir = argv[argv.indexOf('--pack-destination') + 1];
        tarball = join(packDir, 'actual artifact~1.tgz');
        writeFileSync(tarball, 'only archive emitted by this pack');
        write(options.cwd, 'dist/index.js', 'fresh prepack build');
        return '';
      }
      if (argv[0] === 'exec' && argv[1] === 'attw') {
        if (
          argv[2] !== tarball ||
          readFileSync(argv[2], 'utf8') !== 'only archive emitted by this pack'
        ) {
          throw new Error('analyzer received a different artifact');
        }
        if (verdict === 'attw') throw typeFailure;
        return 'fixture types accepted\n';
      }
      if (argv[0] === 'exec' && argv[1] === 'publint') {
        if (argv[2] !== tarball || readFileSync(argv[2], 'utf8') !== 'only archive emitted by this pack') {
          throw new Error('publint received a different artifact');
        }
        if (verdict === 'publint') throw new Error('publint rejected fixture exports');
        return 'fixture exports accepted\n';
      }
      if (argv[0] === 'install') {
        const manifest = JSON.parse(readFileSync(join(options.cwd, 'package.json'), 'utf8'));
        const specifier = manifest.dependencies['@labpics/icons'];
        installedTarball = resolve(options.cwd, specifier.slice('file:'.length));
        // Дошли до следующей границы; реальные install/import проверяет CI smoke.
        throw new Error('consumer boundary reached');
      }
      throw new Error('unexpected package command');
    });

    const result = checkPackageArtifact({
      root: fixture,
      keepBuild: true,
      platform,
      pnpmCommand: platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
      comspec: 'fixture-cmd.exe',
    });
    expect(tarball).toBeDefined();
    expect(calls.map(({ argv }) => argv[0])).toEqual(
      verdict === 'attw' ? ['pack', 'exec']
        : verdict === 'publint' ? ['pack', 'exec', 'exec'] : ['pack', 'exec', 'exec', 'install'],
    );
    expect(calls[1].argv).toEqual([
      'exec', 'attw', tarball,
      '--profile', 'esm-only', '--format', 'table', '--no-emoji', '--no-color',
    ]);
    expect(calls[1].cwd).toBe(fixture);
    if (verdict !== 'attw') {
      expect(calls[2].argv).toEqual(['exec', 'publint', tarball, '--strict']);
      expect(calls[2].cwd).toBe(fixture);
    }
    if (platform === 'win32') {
      expect(calls[1].command).toBe('fixture-cmd.exe');
      expect(calls[1].args.slice(0, 4)).toEqual(['/d', '/s', '/c', 'pnpm.cmd']);
    } else {
      expect(calls[1].command).toBe('pnpm');
    }
    expect(result.files).toEqual([]);
    expect(result.errors).toHaveLength(1);
    if (verdict === 'accepted') {
      expect(installedTarball).toBe(tarball);
      expect(result.errors[0]).toContain('consumer boundary reached');
    } else if (verdict === 'publint') {
      expect(installedTarball).toBeUndefined();
      expect(result.errors[0]).toContain('publint rejected fixture exports');
    } else {
      expect(installedTarball).toBeUndefined();
      expect(result.errors[0]).toContain('attw rejected fixture types');
      expect(result.errors[0]).toContain('fixture type diagnostic');
      expect(result.errors[0]).toContain('fixture analyzer failure');
    }
    expect(readFileSync(join(fixture, 'dist/index.js'), 'utf8')).toBe('previous build');
    expect(existsSync(dirname(dirname(tarball)))).toBe(false);
  });
  it('строит pack из source-only копии и не переносит грязный dist', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'lab-icons-clean-pack-fixture-'));
    roots.push(fixture);
    const source = join(fixture, 'repo');
    const clean = join(fixture, 'clean');
    write(source, 'package.json', '{"name":"fixture"}\n');
    write(source, 'scripts/build.js', 'export {};\n');
    write(source, '.git/config', '[core]\n');
    write(source, 'dist/index.js', 'export const stale = true;\n');
    write(source, 'node_modules/.pnpm/tooling-sentinel', 'installed tooling\n');
    write(source, 'preview/debug.html', '<p>debug</p>\n');
    write(source, 'stale.tgz', 'not a package\n');
    const nativeOutputs = [
      'native/compose/.gradle/9.3.1/executionHistory/executionHistory.lock',
      'native/compose/.kotlin/sessions/state',
      'native/compose/build/classes/stale.class',
      'native/compose/consumer/build/outputs/stale.jar',
      'native/swift/.build/debug/stale',
    ];
    for (const output of nativeOutputs) write(source, output, 'local build output\n');
    write(source, 'native/compose/build.gradle.kts', '// native build source\n');
    write(source, 'native/compose/consumer/src/Main.kt', '// native consumer\n');

    createCleanPackSource(source, clean);

    expect(existsSync(join(clean, 'package.json'))).toBe(true);
    expect(existsSync(join(clean, 'scripts/build.js'))).toBe(true);
    expect(existsSync(join(clean, '.git'))).toBe(false);
    expect(existsSync(join(clean, 'dist'))).toBe(false);
    expect(existsSync(join(clean, 'preview'))).toBe(false);
    expect(existsSync(join(clean, 'stale.tgz'))).toBe(false);
    for (const output of nativeOutputs) expect(existsSync(join(clean, output))).toBe(false);
    expect(existsSync(join(clean, 'native/compose/build.gradle.kts'))).toBe(true);
    expect(existsSync(join(clean, 'native/compose/consumer/src/Main.kt'))).toBe(true);
    expect(lstatSync(join(clean, 'node_modules')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(clean, 'node_modules/.pnpm/tooling-sentinel'), 'utf8')).toBe(
      'installed tooling\n',
    );
  });

  it('отсекает denylist для namespaced Windows paths и fail-closed при смешении namespaces', () => {
    const root = 'D:\\a\\lab-icons\\lab-icons';
    const copyRoot = win32.toNamespacedPath(root);
    const inside = (path) => win32.toNamespacedPath(win32.join(root, path));

    for (const excluded of [
      '.git/config',
      '.treeshake-tmp/probe.js',
      'coverage/index.html',
      'demo/index.html',
      'dist/index.js',
      'node_modules/.pnpm/tool',
      'preview/debug.html',
      'tmp/probe.txt',
      'native/compose/.gradle/9.3.1/state.lock',
      'native/compose/consumer/build/classes/Main.class',
    ]) {
      expect(shouldCopyCleanPackPath(copyRoot, inside(excluded), win32)).toBe(false);
    }
    expect(shouldCopyCleanPackPath(copyRoot, inside('scripts/build.js'), win32)).toBe(true);
    expect(() => shouldCopyCleanPackPath(root, inside('dist/index.js'), win32)).toThrow(
      'путь filter вне clean source root',
    );
  });

  it('принимает минимальный публичный артефакт', () => {
    const result = validateInstalledPackage(validPackage(), CONTRACT);
    expect(result.errors).toEqual([]);
    expect(result.files).toContain('dist/ir/index.js');
  });

  it('кусается, если транзитивная декларация отсутствует физически', () => {
    const root = validPackage();
    rmSync(join(root, 'dist/ir/catalog.generated.d.ts'));
    const errors = validateInstalledPackage(root, CONTRACT).errors;
    expect(errors).toContain('в tarball отсутствует dist/ir/catalog.generated.d.ts');
    expect(
      errors.some((error) =>
        error.includes('dist/ir/catalog.generated.d.ts не читается'),
      ),
    ).toBe(true);
  });

  it('кусается на утечке исходников и производного корпуса', () => {
    const root = validPackage();
    write(root, 'src/private.ts', 'export {};\n');
    write(root, 'dist/svg/Outline/private.svg', '<svg/>\n');
    const errors = validateInstalledPackage(root, CONTRACT).errors;
    expect(errors).toContain('tarball содержит файл вне exact allowlist: src/private.ts');
    expect(errors).toContain('tarball содержит файл вне exact allowlist: dist/svg/Outline/private.svg');
  });

  it('кусается на рассинхроне exports с физическими файлами', () => {
    const root = validPackage();
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    pkg.exports['.'].import = './dist/missing.js';
    write(root, 'package.json', `${JSON.stringify(pkg)}\n`);
    expect(validateInstalledPackage(root, CONTRACT).errors).toContain(
      'package.json#exports дрейфует от release contract',
    );
  });

  it('кусается на любом stale-файле, даже внутри разрешённого dist-каталога', () => {
    const root = validPackage();
    write(root, 'dist/ir/index.js.map', '{}\n');
    expect(validateInstalledPackage(root, CONTRACT).errors).toContain(
      'tarball содержит файл вне exact allowlist: dist/ir/index.js.map',
    );
  });

  it('кусается на встроенной sourcemap metadata без отдельного .map-файла', () => {
    const root = validPackage();
    write(root, 'dist/ir/recipes.js', '//# sourceMappingURL=data:application/json;base64,e30=\n');
    expect(validateInstalledPackage(root, CONTRACT).errors).toContain(
      'dist/ir/recipes.js содержит sourcemap/sourcesContent metadata',
    );
  });

  it('hostile mutation меняет координату, но не command topology', () => {
    const source = 'export const accessibilityOutline = `<svg><path d="M19.85 6.22L2 3Z"/></svg>`;\n';
    const mutated = mutateFirstPathCoordinate(source);
    expect(mutated).toContain('d="M19.851 6.22L2 3Z"');
    expect(mutated.match(/[MLZ]/g)).toEqual(source.match(/[MLZ]/g));
  });

  it('hostile clip меняет отображение, не меняя ни одной d-строки корпуса', () => {
    const source = 'export const accessibilityOutline = `<svg viewBox="0 0 24 24"><path d="M0 0H24V24H0Z"/></svg>`;\n';
    const mutated = mutateExportWithHalfCanvasClip(source);
    expect(mutated).toContain('clip-path="url(#hostile-half)"');
    expect(mutated).toContain('<path d="M0 0H12V24H0Z"/>');
    expect(mutated.match(/M0 0H24V24H0Z/g)).toHaveLength(1);
  });

  it('hostile nested viewport масштабирует те же d-строки', () => {
    const source = 'export const accessibilityOutline = `<svg viewBox="0 0 24 24"><path d="M0 0H24V24H0Z"/></svg>`;\n';
    const mutated = mutateExportWithNestedSvgViewport(source);
    expect(mutated).toContain('<svg viewBox="0 0 48 48" width="24" height="24">');
    expect(mutated.match(/M0 0H24V24H0Z/g)).toHaveLength(1);
    expect(mutated.match(/<svg\b/g)).toHaveLength(2);
  });

  it('hostile CSS escape меняет fill-rule, сохраняя d байт-в-байт', () => {
    const source = 'export const accessibilityOutline = `<svg><path d="M0 0H24V24H0Z"/></svg>`;\n';
    const mutated = mutateExportWithEscapedFillRule(source);
    expect(mutated).toContain('fill-rule="\\\\65 venodd"');
    expect(mutated.match(/M0 0H24V24H0Z/g)).toHaveLength(1);
  });

  it.each([
    ['fill', 'fill="currentColor"'],
    ['width', 'width="24"'],
    ['height', 'height="24"'],
    ['viewBox', 'viewBox="0 0 24 24"'],
  ])('hostile root mutation удаляет только канонический %s', (attribute, literal) => {
    const source =
      'export const accessibilityOutline = `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="currentColor"><path fill="currentColor" d="M0 0H24V24H0Z"/></svg>`;\n';
    const mutated = mutateExportWithoutRootAttribute(source, attribute);
    const rootOpening = mutated.match(/<svg[^>]*>/)?.[0];

    expect(rootOpening).toBeDefined();
    expect(rootOpening).not.toContain(literal);
    expect(mutated).toContain('<path fill="currentColor" d="M0 0H24V24H0Z"/>');
    expect(mutated.match(/M0 0H24V24H0Z/g)).toEqual(source.match(/M0 0H24V24H0Z/g));
  });

  it('не изображает hostile bite, если root literal уже неканоничен', () => {
    const source =
      'export const accessibilityOutline = `<svg viewBox="0 0 24 24" width="23" height="24" fill="currentColor"><path d="M0 0H24V24H0Z"/></svg>`;\n';

    expect(() => mutateExportWithoutRootAttribute(source, 'width')).toThrow(
      'root не содержит literal width="24"',
    );
  });

  it('строит относительный file specifier без URL-кодирования DOS 8.3 пути', () => {
    const specifier = localTarballSpecifier(
      'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\consumer',
      'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\pack\\labpics-icons-0.2.0.tgz',
      () => '..\\pack\\labpics-icons-0.2.0.tgz',
    );

    expect(specifier).toBe('file:../pack/labpics-icons-0.2.0.tgz');
    expect(specifier).not.toContain('%7E');
  });

  it('на POSIX запускает pnpm напрямую без shell', () => {
    expect(
      pnpmInvocation(['pack', '--pack-destination', '/tmp/out'], {
        platform: 'linux',
        command: '/opt/pnpm',
      }),
    ).toEqual({
      file: '/opt/pnpm',
      args: ['pack', '--pack-destination', '/tmp/out'],
    });
  });

  it('на Windows запускает pnpm.cmd через ComSpec, не через shell:true', () => {
    expect(
      pnpmInvocation(['install', '--offline'], {
        platform: 'win32',
        command: 'pnpm.cmd',
        comspec: 'C:\\Windows\\System32\\cmd.exe',
      }),
    ).toEqual({
      file: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', 'pnpm.cmd', 'install', '--offline'],
    });
  });
});
