import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { authoringTutorialExample } from '../../../scripts/lib/authoring-tutorial.js';

// The standalone Gradle app loads the installed Maven SDK. Reuse the public
// tutorial's recipe, not generated Kotlin data or a second authoring fixture.
const root = fileURLToPath(new URL('../../../', import.meta.url));
if (!process.argv[2]) throw new Error('Expected the Gradle generated source directory');
const out = resolve(process.argv[2]);
const example = authoringTutorialExample(readFileSync(join(root, 'docs/authoring.md'), 'utf8'));
const result = await build({
  absWorkingDir: root,
  stdin: { contents: `${example}
import { exportCompose } from '@labpics/icons/authoring/compose';
const packageName = 'client.icons';
export const kotlin = [exportCompose(beacon, { packageName, name: 'focus-beacon' }),
  exportCompose(createBeacon({ corner: .55 }), { packageName, name: 'client-beacon-2' })];`, resolveDir: root },
  alias: { '@labpics/icons/authoring': './src/authoring/index.ts',
    '@labpics/icons/authoring/compose': './src/authoring/compose.ts' },
  bundle: true, write: false, format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent',
});
const { kotlin } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
mkdirSync(out, { recursive: true });
for (const { file, source } of kotlin) writeFileSync(join(out, file), source, 'utf8');
