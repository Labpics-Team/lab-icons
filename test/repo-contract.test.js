import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import {
  hasCanonicalVerify,
  pushTokenLinesFromRunSteps,
  releaseWorkflowErrors,
  validateRepoContract,
  workflowJobBlocks,
  selfHostedWorkflowErrors,
  PUBLIC_VERIFY_RUNNER,
} from '../scripts/check-repo-contract.js';

const PACKAGE_MANAGER = 'pnpm@11.13.1';
const readSource = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const packageWorkflow = readSource('.github/workflows/release-packages.yml');
const PNPM_ACTION_SHA = '0ebf47130e4866e96fce0953f49152a61190b271';
const CHECKOUT_ACTION_SHA = '9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0';
const PNPM_WORKSPACE = `minimumReleaseAge: 1440
minimumReleaseAgeStrict: true
minimumReleaseAgeIgnoreMissingTime: false
trustLockfile: false
trustPolicy: no-downgrade
blockExoticSubdeps: true
verifyDepsBeforeRun: error
strictDepBuilds: true
nodeVersion: 22.14.0
engineStrict: true
allowBuilds:
  esbuild: true
`;
const RELEASE_CONTRACT = JSON.parse(
  readFileSync(new URL('../release/contract.json', import.meta.url), 'utf8'),
);

function verifyStep(mode) {
  if (mode === 'logged-windows') {
    return `      - name: Verify
        shell: pwsh
        run: |
          pnpm verify 2>&1 | Tee-Object -FilePath verify-windows.log
          $verifyExit = $LASTEXITCODE
          if ($verifyExit -ne 0) { exit $verifyExit }
`;
  }
  if (mode === 'logged-linux') {
    return `      - name: Verify
        shell: bash
        run: |
          set -o pipefail
          pnpm verify 2>&1 | tee verify-linux.log
`;
  }
  return `      - name: Verify
        run: ${mode === 'direct' ? 'pnpm verify' : 'pnpm build'}
`;
}

function job({
  id = 'verify',
  setupInputs = '',
  actionRef = PNPM_ACTION_SHA,
  install = true,
  verify = 'direct',
  runner = 'ubuntu-latest',
  tail = '',
} = {}) {
  return `  ${id}:
    runs-on: ${runner}
    steps:
      - name: Checkout
        uses: actions/checkout@${CHECKOUT_ACTION_SHA}
        with:
          fetch-depth: 0
      - name: Setup pnpm
        uses: pnpm/action-setup@${actionRef}
${setupInputs}      - name: Install
        run: ${install ? 'pnpm install --frozen-lockfile' : 'pnpm install'}
${verifyStep(verify)}${tail}`;
}

function workflow({ jobs = [job()] } = {}) {
  return `
name: Verify
jobs:
${jobs.join('\n')}
`;
}

function releaseWorkflow() {
  const provenance = `      - name: Validate source
        env:
          RELEASE_TAG: \${{ inputs.tag || github.ref_name }}
        run: node scripts/check-release-ref.js source "$RELEASE_TAG"
      - name: Publish
        env:
          RELEASE_TAG: \${{ inputs.tag || github.ref_name }}
        run: |
          git fetch --no-tags origin "refs/tags/\${DIST_TAG}:refs/tags/\${DIST_TAG}"
          node scripts/check-release-ref.js dist "$TAG"
          node scripts/stage-release-dist.js
          node scripts/check-release-ref.js dist "$TAG"
          git push origin "refs/tags/\${DIST_TAG}"
`;
  return `concurrency:
  group: release-dist-\${{ inputs.tag || github.ref_name }}
  cancel-in-progress: false
on:
  workflow_dispatch:
    inputs:
      tag:
        description: 'Существующий source tag; branch/SHA запрещены'
${workflow({ jobs: [job({ id: 'release-dist', tail: provenance })] })}`.replace(
    '          fetch-depth: 0',
    `          fetch-depth: 0
          ref: \${{ inputs.tag && format('refs/tags/{0}', inputs.tag) || github.ref }}`,
  );
}

function fixture({ packagePatch = {}, filesPatch = {}, existingPatch = {} } = {}) {
  const pkg = {
    name: RELEASE_CONTRACT.packageName,
    version: '0.2.0',
    private: false,
    main: RELEASE_CONTRACT.exports['.'].import,
    module: RELEASE_CONTRACT.exports['.'].import,
    types: RELEASE_CONTRACT.exports['.'].types,
    publishConfig: { access: RELEASE_CONTRACT.primary.access },
    files: RELEASE_CONTRACT.files,
    exports: RELEASE_CONTRACT.exports,
    packageManager: PACKAGE_MANAGER,
    engines: { node: '>=22.14.0', pnpm: '>=11.13.1' },
    scripts: {
      build: 'pnpm build:static && pnpm build:catalog && pnpm build:ir',
      'build:static': 'pnpm generate:source && node scripts/build.js && node scripts/build-anatomy.js',
      'build:catalog': 'node scripts/build-catalog.mjs',
      'build:ir': 'node scripts/build-ir.mjs',
      'check:repo-contract': 'node scripts/check-repo-contract.js',
      prepack: 'pnpm build',
      verify: 'node scripts/check-repo-contract.js && node scripts/check-catalog.js && pnpm verify:package',
      'verify:package': 'node scripts/check-package-artifact.js --keep-build',
    },
    ...packagePatch,
  };
  const files = {
    'package.json': JSON.stringify(pkg),
    'release/contract.json': JSON.stringify(RELEASE_CONTRACT),
    'pnpm-workspace.yaml': PNPM_WORKSPACE,
    '.github/workflows/ci.yml': workflow(),
    '.github/workflows/consumers.yml': workflow(),
    '.github/workflows/release-dist.yml': releaseWorkflow(),
    '.github/workflows/release-packages.yml': packageWorkflow,
    ...filesPatch,
  };
  const existing = {
    'pnpm-lock.yaml': true,
    ...existingPatch,
  };

  return validateRepoContract({
    root: '/virtual',
    readText(relativePath) {
      if (!(relativePath in files)) throw new Error('ENOENT');
      return files[relativePath];
    },
    fileExists(relativePath) {
      return existing[relativePath] === true;
    },
  });
}

describe('check-repo-contract', () => {
  it('сериализует push и manual публикацию одного source tag без отмены', () => {
    const source = readFileSync(new URL('../.github/workflows/release-dist.yml', import.meta.url), 'utf8');
    expect(source).toMatch(/^concurrency:\n  group: release-dist-\$\{\{ inputs\.tag \|\| github\.ref_name \}\}\n  cancel-in-progress: false$/m);
    expect(releaseWorkflowErrors(source)).toEqual([]);
  });

  it.each([
    ['отсутствующий lock', (text) => text.replace(/concurrency:[\s\S]*?(?=on:)/, '')],
    ['разные группы событий', (text) => text.replace('inputs.tag || github.ref_name', 'github.ref')],
    ['уникальная группа запуска', (text) => text.replace('inputs.tag || github.ref_name', 'github.run_id')],
    ['отмена активной публикации', (text) => text.replace('cancel-in-progress: false', 'cancel-in-progress: true')],
  ])('отвергает гонку публикации: %s', (_, mutate) => {
    expect(releaseWorkflowErrors(mutate(releaseWorkflow()))).toContain(
      '.github/workflows/release-dist.yml: публикации одного source tag должны иметь общий concurrency без отмены',
    );
  });

  it('принимает один pnpm, один lockfile и единый verify-вход', () => {
    expect(fixture()).toEqual([]);
  });

  it('кусается, если npm projection расходится с release SSOT', () => {
    expect(fixture({ packagePatch: { files: ['dist/index.js'] } })).toContain(
      'package.json#files дрейфует от release contract',
    );
  });

  it('принимает независимые Linux и Windows job с полным контрактом в каждом', () => {
    const ci = workflow({
      jobs: [
        job({ id: 'linux', runner: 'ubuntu-latest', verify: 'logged-linux' }),
        job({ id: 'windows', runner: 'windows-latest', verify: 'logged-windows' }),
      ],
    });
    expect(fixture({ filesPatch: { '.github/workflows/ci.yml': ci } })).toEqual([]);
  });

  it('не путает nested keys с отдельными job', () => {
    const text = `
name: Verify
jobs:
  matrix:
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
    runs-on: \${{ matrix.os }}
    steps:
      - uses: pnpm/action-setup@${PNPM_ACTION_SHA}
      - run: pnpm install --frozen-lockfile
      - run: pnpm verify
`;
    expect(workflowJobBlocks(text).map((entry) => entry.id)).toEqual(['matrix']);
  });

  it('принимает только Windows wrapper с обязательным пробросом exit code', () => {
    const valid = verifyStep('logged-windows');
    const masked = valid.replace(
      'if ($verifyExit -ne 0) { exit $verifyExit }',
      'if ($verifyExit -ne 0) { Write-Host masked }',
    );
    expect(hasCanonicalVerify(valid)).toBe(true);
    expect(hasCanonicalVerify(masked)).toBe(false);
    expect(hasCanonicalVerify('run: pnpm verify || true')).toBe(false);
  });

  it('принимает Linux wrapper только с pipefail', () => {
    const valid = verifyStep('logged-linux');
    const masked = valid.replace('set -o pipefail\n', '');
    expect(hasCanonicalVerify(valid)).toBe(true);
    expect(hasCanonicalVerify(masked)).toBe(false);
  });

  it('кусается, если второй runner не выполняет собственный verify', () => {
    const ci = workflow({
      jobs: [
        job({ id: 'linux' }),
        job({ id: 'windows', runner: 'windows-latest', verify: 'bypass' }),
      ],
    });
    const errors = fixture({ filesPatch: { '.github/workflows/ci.yml': ci } });
    expect(errors.some((error) => error.includes('job windows') && error.includes('pnpm verify'))).toBe(true);
    expect(errors.some((error) => error.includes('job windows') && error.includes('второй список истины'))).toBe(true);
  });

  it('кусается на pnpm verify без setup в том же job', () => {
    const orphan = `  orphan:
    runs-on: windows-latest
    steps:
      - run: pnpm verify
`;
    const ci = workflow({ jobs: [job({ id: 'linux' }), orphan] });
    const errors = fixture({ filesPatch: { '.github/workflows/ci.yml': ci } });
    expect(
      errors.some(
        (error) => error.includes('job orphan') && error.includes('pnpm/action-setup находится не в этом job'),
      ),
    ).toBe(true);
  });

  it('принимает обновление pnpm только в packageManager без переписывания CI и выпуска', () => {
    const pkg = JSON.parse(readSource('package.json'));
    const updated = JSON.stringify({ ...pkg, packageManager: pkg.packageManager.replace(/\d+$/, n => Number(n) + 1) });
    expect(validateRepoContract({
      readText: path => path === 'package.json' ? updated : readSource(path),
    })).toEqual([]);
  });

  it('не даёт devEngines подменить версию pnpm из packageManager', () => {
    const devEngines = { packageManager: { name: 'pnpm', version: '11.x' } };
    expect(fixture({ packagePatch: { devEngines } })).toContainEqual(expect.stringContaining('devEngines.packageManager'));
  });

  it('запрещает плавающий packageManager', () => {
    expect(fixture({ packagePatch: { packageManager: 'pnpm@latest' } })).toContain(
      'package.json: packageManager обязан быть точной версией вида pnpm@X.Y.Z; найдено pnpm@latest',
    );
  });

  it('кусается на втором lockfile', () => {
    expect(fixture({ existingPatch: { 'package-lock.json': true } })).toContain(
      'package-lock.json: второй lockfile запрещён; SSOT зависимостей — pnpm-lock.yaml',
    );
  });

  it.each(['version: 11.13.1', 'version: 9.15.0', 'package_json_file: other.json'])(
    'отвергает второй источник pnpm в workflow: %s', input => {
      const ci = workflow({ jobs: [job({ setupInputs: `        with: { ${input} }\n` })] });
      expect(fixture({ filesPatch: { '.github/workflows/ci.yml': ci } }))
        .toContainEqual(expect.stringContaining('package.json#packageManager'));
    },
  );

  it('не использует манифест с текущей ветки вместо выбранного выпуска', () => {
    const path = '.github/workflows/release-packages.yml';
    const release = parse(packageWorkflow);
    release.jobs['verify-public'].steps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref = 'main';
    expect(fixture({ filesPatch: { [path]: stringify(release) } })).toContainEqual(expect.stringContaining('verify-public'));
  });

  it.each([
    [0, 'сначала получите package.json'],
    [2, 'установите pnpm до установки зависимостей'],
  ])('отвергает setup вне промежутка между checkout и установкой (%i)', (index, error) => {
    const ci = parse(workflow());
    const steps = ci.jobs.verify.steps;
    [steps[index], steps[1]] = [steps[1], steps[index]];
    expect(fixture({ filesPatch: { '.github/workflows/ci.yml': stringify(ci) } }))
      .toContainEqual(expect.stringContaining(error));
  });

  it('игнорирует version inputs чужих actions', () => {
    const tail = `      - name: Unrelated action
        uses: example/action@0123456789012345678901234567890123456789
        with:
          version: 7
`;
    const ci = workflow({ jobs: [job({ tail })] });
    expect(fixture({ filesPatch: { '.github/workflows/ci.yml': ci } })).toEqual([]);
  });

  it('требует полный SHA у pnpm/action-setup', () => {
    const errors = fixture({
      filesPatch: {
        '.github/workflows/ci.yml': workflow({ jobs: [job({ actionRef: 'v4' })] }),
      },
    });
    expect(errors.some((error) => error.includes('40-символьным SHA'))).toBe(true);
  });

  it('требует полный commit SHA у любого внешнего action', () => {
    const tail = `      - name: Floating external action
        uses: actions/setup-node@v7
`;
    const ci = workflow({ jobs: [job({ tail })] });
    expect(fixture({ filesPatch: { '.github/workflows/ci.yml': ci } })).toContain(
      '.github/workflows/ci.yml: actions/setup-node@v7 обязан быть запинен полным commit SHA',
    );
  });

  it('запрещает необъявленный persistent self-hosted runner', () => {
    const ci = workflow({ jobs: [job({ runner: '[self-hosted, linux]' })] });
    expect(fixture({ filesPatch: { '.github/workflows/ci.yml': ci } })).toContain(
      '.github/workflows/ci.yml: persistent self-hosted runner запрещён для repository code',
    );
  });

  it('публичные проверки используют hosted isolation при сохранённой native matrix', () => {
    const source = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
    expect(selfHostedWorkflowErrors('.github/workflows/ci.yml', source)).toEqual([]);
    expect(source).toContain(`runs-on: ${PUBLIC_VERIFY_RUNNER}`);
    expect(source).toContain('os: windows-latest');
    expect(source).toContain('os: macos-latest');
    expect(source).toContain('run: pnpm verify');
  });

  it('запрещает pull_request_target независимо от выбора runner', () => {
    const source = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const target = source.replace('  pull_request:', '  pull_request_target:')
      .replace(/^(\s*)runs-on:[^\r\n]*$/gm, '$1runs-on: ubuntu-latest');
    const error = '.github/workflows/ci.yml: pull_request_target запрещён для проверки repository code';
    expect(selfHostedWorkflowErrors('.github/workflows/ci.yml', target)).toContain(error);
    expect(fixture({ filesPatch: { '.github/workflows/ci.yml': target } })).toContain(error);
    expect(selfHostedWorkflowErrors('.github/workflows/ci.yml', source
      .replace(/^(\s*)runs-on:[^\r\n]*$/gm, '$1runs-on: ubuntu-latest'))).toEqual([]);
  });

  it.each([
    ['ARC Linux', source => source.replace(`runs-on: ${PUBLIC_VERIFY_RUNNER}`, 'runs-on: [self-hosted, Linux, X64]')],
    ['pull_request_target', source => source.replace('  pull_request:', '  pull_request_target:')],
    ['generic self-hosted pool', source => source.replace(`runs-on: ${PUBLIC_VERIFY_RUNNER}`, 'runs-on: self-hosted')],
    ['self-hosted native Windows', source => source.replace(`runs-on: ${PUBLIC_VERIFY_RUNNER}`, 'runs-on: [self-hosted, Windows, X64]')],
  ])('routing guard отвергает %s', (_, mutate) => {
    const source = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
    expect(selfHostedWorkflowErrors('.github/workflows/ci.yml', mutate(source))).not.toEqual([]);
  });

  it.each(['self-hosted', '[self-hosted, Linux, X64]'])(
    'не допускает contents:write publisher в общий persistent pool: %s', (runner) => {
      const source = readFileSync(new URL('../.github/workflows/release-dist.yml', import.meta.url), 'utf8');
      expect(source).toMatch(/^    runs-on: ubuntu-latest$/m);
      expect(source).toMatch(/^  contents: write$/m);
      expect(fixture({ filesPatch: { '.github/workflows/release-dist.yml': source } })).toEqual([]);
      const unsafe = source.replace(/^    runs-on: .*$/m, `    runs-on: ${runner}`);
      expect(fixture({ filesPatch: { '.github/workflows/release-dist.yml': unsafe } })).toContain(
        '.github/workflows/release-dist.yml: persistent self-hosted runner запрещён для repository code',
      );
    },
  );

  it.each([
    ['minimumReleaseAge', '1440', '0'],
    ['minimumReleaseAgeStrict', 'true', 'false'],
    ['minimumReleaseAgeIgnoreMissingTime', 'false', 'true'],
    ['trustLockfile', 'false', 'true'],
    ['trustPolicy', 'no-downgrade', 'off'],
    ['blockExoticSubdeps', 'true', 'false'],
    ['verifyDepsBeforeRun', 'error', 'install'],
    ['strictDepBuilds', 'true', 'false'],
    ['nodeVersion', '22.14.0', '24.0.0'],
    ['engineStrict', 'true', 'false'],
  ])('кусается на drift pnpm policy %s', (key, expected, drifted) => {
    const policy = PNPM_WORKSPACE.replace(`${key}: ${expected}`, `${key}: ${drifted}`);
    expect(fixture({ filesPatch: { 'pnpm-workspace.yaml': policy } })).toContain(
      `pnpm-workspace.yaml: ${key} обязан быть ${expected}; найдено ${drifted}`,
    );
  });

  it('кусается на ослаблении allowBuilds.esbuild', () => {
    const policy = PNPM_WORKSPACE.replace('  esbuild: true', '  esbuild: false');
    expect(fixture({ filesPatch: { 'pnpm-workspace.yaml': policy } })).toContain(
      'pnpm-workspace.yaml: allowBuilds.esbuild обязан быть ровно true',
    );
  });


  it('запрещает legacy package.json#pnpm', () => {
    expect(fixture({ packagePatch: { pnpm: { overrides: { hostile: '1.0.0' } } } })).toContain(
      'package.json#pnpm запрещён: pnpm 11 читает project settings из pnpm-workspace.yaml',
    );
  });

  it('требует frozen install в каждом pnpm job', () => {
    const errors = fixture({
      filesPatch: {
        '.github/workflows/ci.yml': workflow({ jobs: [job({ install: false })] }),
      },
    });
    expect(errors.some((error) => error.includes('pnpm install --frozen-lockfile'))).toBe(true);
  });

  it('требует полную history в каждом verify job', () => {
    const shallow = workflow({ jobs: [job().replace('fetch-depth: 0', 'fetch-depth: 1')] });
    const errors = fixture({ filesPatch: { '.github/workflows/ci.yml': shallow } });
    expect(errors.some((error) => error.includes('fetch-depth: 0'))).toBe(true);
  });

  it('кусается на manual branch/SHA и blind exit существующего -dist', () => {
    const bad = releaseWorkflow()
      .replace("format('refs/tags/{0}', inputs.tag)", 'inputs.tag')
      .replace('branch/SHA запрещены', 'разрешён любой ref')
      .replace('git fetch --no-tags origin "refs/tags/${DIST_TAG}:refs/tags/${DIST_TAG}"', 'echo skip-fetch')
      .replace('node scripts/check-release-ref.js dist "$TAG"', 'echo blind-exit')
      .replace('run: node scripts/check-release-ref.js source "$RELEASE_TAG"', 'run: node scripts/check-release-ref.js source "${{ inputs.tag }}"');
    const errors = releaseWorkflowErrors(bad);
    expect(errors.some((error) => error.includes('refs/tags'))).toBe(true);
    expect(errors.some((error) => error.includes('branch/SHA'))).toBe(true);
    expect(errors.some((error) => error.includes('existing sibling'))).toBe(true);
    expect(errors.some((error) => error.includes('existing и new tag'))).toBe(true);
    expect(errors.some((error) => error.includes('прямо в shell'))).toBe(true);
  });

  it('кусается на rogue second job под workflow-level contents:write', () => {
    const rogue = `${releaseWorkflow()}  retag-anything:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${CHECKOUT_ACTION_SHA}
      - run: git tag hostile && git push origin hostile
`;
    const errors = fixture({ filesPatch: { '.github/workflows/release-dist.yml': rogue } });
    expect(errors.some((error) => error.includes('ровно одному job release-dist'))).toBe(true);
  });

  it('кусается на второй либо force/branch push внутри owner job', () => {
    const rogue = releaseWorkflow().replace(
      'git push origin "refs/tags/${DIST_TAG}"',
      'git push origin "refs/tags/${DIST_TAG}"\n          git push --force origin HEAD:refs/heads/master',
    );
    const errors = fixture({ filesPatch: { '.github/workflows/release-dist.yml': rogue } });
    expect(errors.some((error) => error.includes('remote mutation surface'))).toBe(true);
  });

  it.each([
    'command git push --force origin HEAD:refs/heads/master',
    'env git push --force origin HEAD:refs/heads/master',
    'git -c push.default=current push --force origin HEAD:refs/heads/master',
  ])('кусается на prefixed/global-option remote mutation: %s', (roguePush) => {
    const rogue = releaseWorkflow().replace(
      'git push origin "refs/tags/${DIST_TAG}"',
      `git push origin "refs/tags/\${DIST_TAG}"\n          ${roguePush}`,
    );
    expect(pushTokenLinesFromRunSteps(rogue)).toContain(roguePush);
    const errors = fixture({ filesPatch: { '.github/workflows/release-dist.yml': rogue } });
    expect(errors.some((error) => error.includes('remote mutation surface'))).toBe(true);
  });

  it('кусается, если workflow обходит pnpm verify', () => {
    const errors = fixture({
      filesPatch: {
        '.github/workflows/ci.yml': workflow({ jobs: [job({ verify: 'bypass' })] }),
      },
    });
    expect(errors.some((error) => error.includes('канонической командой «pnpm verify»'))).toBe(true);
    expect(errors.some((error) => error.includes('второй список истины'))).toBe(true);
  });

  it('кусается, если сам гейт исключён из начала verify', () => {
    const errors = fixture({
      packagePatch: {
        scripts: {
          build: 'pnpm build:static && pnpm build:catalog && pnpm build:ir',
          'build:static': 'pnpm generate:source && node scripts/build.js && node scripts/build-anatomy.js',
          'build:catalog': 'node scripts/build-catalog.mjs',
          'build:ir': 'node scripts/build-ir.mjs',
          'check:repo-contract': 'node scripts/check-repo-contract.js',
          prepack: 'pnpm build',
          verify: 'node scripts/build.js',
        },
      },
    });
    expect(errors).toContain(
      'package.json: verify обязан начинаться с check-repo-contract, чтобы дрейф кусался до сборки',
    );
  });

  it('кусается, если build или prepack не строит весь release surface', () => {
    const errors = fixture({
      packagePatch: {
        scripts: {
          build: 'node scripts/build.js',
          'build:static': 'pnpm generate:source && node scripts/build.js && node scripts/build-anatomy.js',
          'build:catalog': 'node scripts/build-catalog.mjs',
          'build:ir': 'node scripts/build-ir.mjs',
          'check:repo-contract': 'node scripts/check-repo-contract.js',
          prepack: 'node scripts/build.js',
          verify: 'node scripts/check-repo-contract.js && node scripts/build.js',
        },
      },
    });
    expect(errors.some((error) => error.includes('build обязан'))).toBe(true);
    expect(errors.some((error) => error.includes('prepack обязан'))).toBe(true);
    expect(errors).toContain('package.json: verify использует один clean package build для installed и source проверок');
    expect(errors).toContain('package.json: verify повторно или отдельно строит dist через «node scripts/build.js»');
  });

  it('отклоняет старый второй pnpm build, даже если clean package smoke остаётся', () => {
    const pkg = JSON.parse(readSource('package.json'));
    pkg.scripts.verify = pkg.scripts.verify.replace('pnpm verify:package', 'pnpm build && pnpm verify:package');
    expect(fixture({ packagePatch: { scripts: pkg.scripts } })).toContain(
      'package.json: verify повторно или отдельно строит dist через «pnpm build»',
    );
  });

  it('кусается, если build успевает перезаписать stale catalog до drift-check', () => {
    const errors = fixture({
      packagePatch: {
        scripts: {
          build: 'pnpm build:static && pnpm build:catalog && pnpm build:ir',
          'build:static': 'pnpm generate:source && node scripts/build.js && node scripts/build-anatomy.js',
          'build:catalog': 'node -e "process.exit(0)"',
          'build:ir': 'node scripts/build-ir.mjs',
          'check:repo-contract': 'node scripts/check-repo-contract.js',
          prepack: 'pnpm build',
          verify: 'node scripts/check-repo-contract.js && pnpm verify:package && node scripts/check-catalog.js',
          'verify:package': 'node scripts/check-package-artifact.js --keep-build',
        },
      },
    });
    expect(errors).toContain(
      'package.json: verify обязан проверять catalog drift до typecheck/build, иначе build скроет stale projection',
    );
    expect(errors.some((error) => error.includes('build:catalog обязан'))).toBe(true);
  });
});
