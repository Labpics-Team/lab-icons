import { compileDesignSymbol } from '@labpics/icons/authoring';

export function beaconMaster({ variant, weight, opsz }, corner = 1) {
  const small = Math.max(0, (24 - opsz) / 8);
  const large = Math.max(0, (opsz - 24) / 24);
  const emphasis = (weight - 400) / 100;
  const ink = 0.055 + 0.040 * small - 0.008 * large + 0.009 * emphasis;
  const dot = (id, center, radius, role) => ({
    id, role, geometry: { kind: 'circle', center, radius }, paint: { kind: 'fill' },
  });
  const shell = (id, radius, role) => corner === 1 ? dot(id, 'center', radius, role) : ({
    id, role, geometry: { kind: 'rect', center: 'center', width: 2 * radius,
      height: 2 * radius, cornerRadius: radius * corner }, paint: { kind: 'fill' },
  });
  const filled = variant === 'filled';
  const rim = filled ? 0.255 - 0.010 * small + 0.008 * large
    : 0.210 - 0.012 * small + 0.012 * large;
  const signalRadius = 0.045 + 0.010 * small + 0.006 * emphasis;
  const signal = { ...dot('signal', 'signal', signalRadius, 'decorator'), anchor: 'center' };
  const outer = rim * (corner + Math.SQRT2 * (1 - corner)) + (filled ? 0 : ink / 2);
  // Считаем от самого дальнего угла. Точка не прилипает к рамке на обороте.
  const orbit = Math.max(0.32, outer + signalRadius + 0.036 + 0.008 * small);
  const parts = filled ? [
    shell('body', rim, 'body'),
    shell('window', 0.160 + 0.011 * small - 0.010 * emphasis, 'decorator'),
    signal,
  ] : [
    { ...shell('body', rim, 'body'), paint: { kind: 'stroke', width: ink } },
    dot('focus', 'center', 0.055 + 0.013 * small + 0.004 * emphasis, 'content'),
    signal,
  ];
  return {
    version: 1,
    anchors: [
      { id: 'center', kind: 'canvas', at: 'center' },
      { id: 'signal', kind: 'polar', from: 'center', angle: -45, distance: orbit },
    ],
    parts,
    composition: filled
      ? { kind: 'mask-subtract', subtractPartIds: ['window'] }
      : { kind: 'layers' },
    decorators: filled
      ? [{ id: 'window', kind: 'knockout', partId: 'window', targetPartIds: ['body'] }]
      : [{ id: 'signal-overlay', kind: 'overlay', partId: 'signal', targetPartIds: ['body'] }],
    negativeSpace: [{
      id: 'canvas-margin', kind: 'exterior-margin', minimum: 0.14,
      participants: parts.map(part => part.id),
    }],
  };
}

export function createBeacon({ corner = 1 } = {}) {
  return compileDesignSymbol({
    icon: 'focus-beacon',
    master: at => beaconMaster(at, corner),
    gestures: {
      scan: {
        duration: 720,
        tracks: [{ partId: 'signal', property: 'rotate',
          stops: [[0, 0], [0.12, 12], [0.82, 330], [1, 360]] }],
      },
    },
  });
}
export const beacon = createBeacon();
