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

/** The regular tutorial symbol changes only its signal, not the frame masking it. */
export function authoringTransitionSource(example) {
  return `${example}
const signalled = compileDesignSymbol({ icon: 'focus-beacon-attention', master(at) {
  const spec = beaconMaster(at);
  return { ...spec, parts: [...spec.parts].reverse(),
    anchors: spec.anchors.map(anchor => anchor.id === 'signal' ? { ...anchor, angle: 45, distance: .10 } : anchor) };
} });
const beaconStates = { ...beacon, states: { idle: beacon, active: signalled } };
const beaconTransition = { size: 16, weight: 500, opsz: 16, duration: 600,
  transition: { from: { state: 'idle' }, to: { state: 'active' } } };
function verifyBeaconInk(alpha, variant, progress, reference) {
  const frame = alpha(7.25, 12), expected = reference(7.25, 12);
  if (!(expected > 0 && Math.abs(frame - expected) <= 1)) {
    throw new Error('Stationary frame flashed during state change: ' + variant + ' at ' + progress + ' has ' + frame + ', expected ' + expected);
  }
  if (variant === 'filled' && alpha(13.7, 13.7) !== 0) throw new Error('New signal painted over the cutout');
  const signal = reference(17.43, 6.57);
  if (progress === 0 && !(signal > 0 && Math.abs(alpha(17.43, 6.57) - signal) <= 1) ||
      progress === 1 && alpha(17.43, 6.57) !== 0) throw new Error('Signal did not change state');
}
`;
}
