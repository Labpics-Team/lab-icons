import { buildSync } from 'esbuild';
import { dirname } from 'node:path';
import { runInNewContext } from 'node:vm';
import { parseDocumentation } from './docs-markdown.js';

/** Исполняется первый самостоятельный пример из публичного tutorial. */
export function authoringTutorialExample(document) {
  const [code] = parseDocumentation(document).examples;
  if (!code || !code.includes("from '@labpics/icons/authoring'") ||
      !/\bexport\s+function\s+beaconMaster\(/.test(code) || !/\bcompileDesignSymbol\(/.test(code)) {
    throw new Error('authoring consumer: tutorial не содержит самостоятельного public compile примера');
  }
  return code;
}

/** The static playground begins with the same neutral master as the public symbol. */
export function authoringTutorialSource(example) {
  return `${example}
import { compileDesignSpec } from '@labpics/icons/authoring';
const { axes } = beacon.data;
const spec = beaconMaster({ variant: 'outline', weight: axes.weight[1], opsz: axes.opsz[1] });
const glyph = compileDesignSpec(spec, { icon: beacon.id, size: axes.opsz[1] });`;
}

/** Доверенный tutorial исполняется при сборке; браузеру передаются только данные. */
export function authoringTutorialMaterial(document, authoringEntry) {
  const bundle = buildSync({
    stdin: { contents: `${authoringTutorialSource(authoringTutorialExample(document))}\nexport { spec, glyph };`,
      resolveDir: dirname(authoringEntry), loader: 'ts', sourcefile: 'authoring-tutorial.ts' },
    alias: { '@labpics/icons/authoring': authoringEntry },
    bundle: true, format: 'iife', globalName: 'tutorial', platform: 'browser',
    target: 'es2022', write: false, logLevel: 'silent',
  });
  const context = { TextEncoder };
  runInNewContext(bundle.outputFiles[0].text, context);
  return JSON.parse(JSON.stringify(context.tutorial));
}
