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

/** Neutral master for the installed SVG smoke. */
export function authoringTutorialSource(example) {
  return `${example}
import { compileDesignSpec } from '@labpics/icons/authoring';
const { axes } = beacon.data;
const spec = beaconMaster({ variant: 'outline', weight: axes.weight[1], opsz: axes.opsz[1] });
const glyph = compileDesignSpec(spec, { icon: beacon.id, size: axes.opsz[1] });`;
}

export function authoringComposeSource(example) {
  return `${example}
import { exportCompose } from '@labpics/icons/authoring/compose';
const packageName = 'client.icons';
const client = createBeacon({ corner: .55 });
const family = { ...beacon, states: { idle: beacon, active: client } };
export const kotlin = [exportCompose(family, { packageName, name: 'focus-beacon' }),
  exportCompose(client, { packageName, name: 'client-beacon-2' })];`;
}
