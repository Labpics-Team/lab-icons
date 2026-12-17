import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { rollup } from 'rollup';

const consumer = '\0lab-icons-consumer';
const packageName = '@labpics/icons';
const icon = 'accessibilityOutline';

export async function checkTreeShaking(rootUrl, symbolUrl) {
  const root = fileURLToPath(rootUrl);
  const [{ [icon]: svg }, { outline }] = await Promise.all([import(rootUrl), import(symbolUrl)]);
  assert(typeof outline === 'string' && outline.length > 0, 'Installed per-symbol outline is missing');
  assert(svg === outline, 'Root ESM export differs from the per-symbol outline');
  const bundle = await rollup({
    input: consumer,
    plugins: [{
      name: 'icon-consumer',
      resolveId(source) {
        if (source === consumer) return consumer;
        if (source === packageName) return root;
        return null;
      },
      load(id) {
        return id === consumer ? `export { ${icon} } from '${packageName}';` : null;
      },
    }],
  });
  try {
    const { output } = await bundle.generate({ format: 'esm' });
    assert.equal(output.length, 1, 'Expected one icon bundle');
    const [chunk] = output;
    assert.deepEqual(chunk.modules[root]?.renderedExports, [icon], 'Bundle retained unused root icons');
    const code = Buffer.from(chunk.code);
    const used = await import(`data:text/javascript;base64,${code.toString('base64')}`);
    assert.deepEqual(Object.keys(used), [icon]);
    assert(used[icon] === outline, 'Bundled root export differs from the per-symbol outline');
    console.log(`check-treeshake: ${icon} from one icon bundle (${code.length} B)`);
  } finally {
    await bundle.close();
  }
}

