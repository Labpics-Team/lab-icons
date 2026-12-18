import { expect, it } from 'vitest';
import { compileDesignSpec, compileDesignSymbol, type DesignSpec, type DesignSymbolOptions } from '../src/authoring/index.js';
import { exportLottie, packDotLottie } from '../src/lottie/index.js';
import { renderIcon } from '../src/render/index.js';
import { resolveSymbolPose } from '../src/render/pose.js';

type Position = Parameters<DesignSymbolOptions['master']>[0];
const center = { id: 'center', kind: 'canvas', at: 'center' } as const;

function line({ weight, opsz }: Position): DesignSpec {
  return {
    version: 1,
    anchors: [center, { id: 'pivot', kind: 'polar', from: 'center', angle: 0, distance: 0.05 + (opsz - 16) / 400 },
      { id: 'end', kind: 'polar', from: 'center', angle: -90, distance: 0.26 }],
    parts: [{ id: 'arm', role: 'body', anchor: 'pivot', geometry: { kind: 'line', from: 'center', to: 'end' },
      paint: { kind: 'stroke', width: 0.09 + (weight - 400) / 5000 - (opsz - 16) / 800, linecap: 'butt' } }],
    composition: { kind: 'layers' }, decorators: [], negativeSpace: [],
  };
}

it('keeps the exact authored center, samples physical width and pivot, and exports the same named part', () => {
  const turn = { duration: 300, tracks: [{ partId: 'arm', property: 'rotate', stops: [[0, 0], [1, 90]] }] } as const;
  const symbol = compileDesignSymbol({ icon: 'client-arm', master: line, gestures: { turn } });
  const centerSvg = compileDesignSpec(line({ variant: 'outline', weight: 400, opsz: 24 }), { icon: 'client-arm' }).svg;
  expect(renderIcon(symbol)).toBe(centerSvg);
  const position = { size: 16, weight: 500, opsz: 20 };
  const expectedWidth = 24 * (0.09 + 100 / 5000 - 4 / 800);
  const expectedPivot = 24 * (0.5 + 0.05 + 4 / 400);
  const numeric = resolveSymbolPose(symbol, position).paints[0]!;
  expect(numeric.strokeWidth).toBeCloseTo(expectedWidth, 10);
  expect(numeric.anchor[0]).toBeCloseTo(expectedPivot, 10);
  expect(renderIcon(symbol, position)).toContain('stroke-linecap="butt"');
  expect(renderIcon(symbol, { size: 16 })).not.toBe(renderIcon(symbol, { size: 16, opsz: 24 }));
  expect(() => renderIcon(symbol, { size: 16, opsz: 11 })).toThrow(RangeError);

  const encoded = exportLottie(symbol, { ...position, gesture: 'turn', color: '#236653' });
  if (!encoded.ok) throw new Error(encoded.reason.message);
  expect(encoded.animation.meta.labIcons.durationMs).toBe(300);
  const layers = encoded.animation.layers as { nm: string; shapes: { ty: string; w: { k: number }; lc: number }[];
    ks: { a: { k: number[] }; r: { k: { s: number[] }[] } } }[];
  const forearm = layers.find(layer => layer.nm === 'arm')!;
  expect(forearm.ks.a.k[0]).toBeCloseTo(expectedPivot, 10);
  const stroke = forearm.shapes.find(shape => shape.ty === 'st')!;
  expect(stroke.lc).toBe(1);
  expect(stroke.w.k).toBeCloseTo(expectedWidth, 10);
  expect(forearm.ks.r.k.map(key => key.s[0])).toEqual([0, 90]);
  expect(packDotLottie(encoded.animation).length).toBeGreaterThan(100);
});

function ring(radius = 0.24): DesignSpec {
  return {
    version: 1, anchors: [center],
    parts: [{ id: 'shell', role: 'body', geometry: { kind: 'circle', center: 'center', radius }, paint: { kind: 'fill' } },
      { id: 'window', role: 'decorator', geometry: { kind: 'circle', center: 'center', radius: 0.1 }, paint: { kind: 'fill' } }],
    composition: { kind: 'mask-subtract', basePartIds: ['shell'], subtractPartIds: ['window'] },
    decorators: [{ id: 'negative', kind: 'knockout', partId: 'window', targetPartIds: ['shell'] }], negativeSpace: [],
  };
}
it('keeps negative paint isolated, and distinct client drawings of the same symbol do not collide', () => {
  const icon = 'client-ring';
  const first = compileDesignSymbol({ icon, master: () => ring() });
  const second = compileDesignSymbol({ icon, master: () => ring(0.25) });
  const a = renderIcon(first, { size: 32 }), b = renderIcon(second, { size: 32 });
  const mask = (svg: string) => {
    const id = svg.match(/<mask id="([^"]+)"/)![1]!;
    expect(svg).toContain(`url(#${id})`);
    return id;
  };
  expect(mask(a)).not.toBe(mask(b));
  const parts = resolveSymbolPose(first, { size: 32 }).paints;
  expect(parts.map(part => [part.part.id, part.part.negative])).toEqual([['shell', false], ['window', true]]);
  expect(parts[0]!.part.layer).toBe(parts[1]!.part.layer);
  expect(exportLottie(first, { size: 32 }).ok).toBe(true);
});

function pair({ weight }: Position): DesignSpec {
  const swap = weight < 400;
  return {
    version: 1,
    anchors: [center,
      { id: 'a', kind: 'polar', from: 'center', angle: swap ? 180 : 0, distance: 0.22 },
      { id: 'b', kind: 'polar', from: 'center', angle: swap ? 0 : 180, distance: 0.22 }],
    parts: ['a', 'b'].map(id => ({ id, role: 'ink', geometry: { kind: 'circle', center: id, radius: 0.05 }, paint: { kind: 'fill' } })),
    composition: { kind: 'layers' }, decorators: [],
    negativeSpace: [{ id: 'clear', kind: 'gap', minimum: 0.1, participants: ['a', 'b'], measurement: 'axis-aligned-group-bounds-separation' }],
  };
}
it('rejects a gap lost only between apparently healthy supports', () => {
  for (const weight of [300, 400, 600]) {
    const point = { variant: 'outline', weight, opsz: 24 } as const;
    expect(compileDesignSpec(pair(point), { icon: 'pair' }).designSpec.negativeSpace.constraints[0]!.measured).toBeGreaterThan(0.3);
  }
  expect(() => compileDesignSymbol({ icon: 'pair', master: pair })).toThrow(/negativeSpace/);
  const symbol = compileDesignSymbol({ icon: 'pair', master: point => pair({ ...point, weight: 400 }) });
  expect(renderIcon(symbol, { weight: 350, opsz: 20 })).toContain('<path');
});
it('does not silently invent motion for disjoint parts or hide a missing axis support', () => {
  expect(() => compileDesignSymbol({ icon: 'pair', master: line,
    gestures: { turn: { duration: 200, tracks: [{ partId: 'missing', property: 'rotate', stops: [[0, 0], [1, 90]] }] } } })).toThrow(/missing\/rotate/);
  expect(() => compileDesignSymbol({ icon: 'pair', master: point => point.opsz === 16 ? ring() : line(point) })).toThrow(/части, порядок/);
  expect(() => compileDesignSymbol({ icon: 'pair', master: point => ({ ...line(point),
    parts: [{ ...line(point).parts[0]!, paint: { kind: 'stroke', width: 0.08, linecap: point.opsz === 16 ? 'butt' : 'round' } }] }) })).toThrow(/correspondence or paint/);
  const symbol = compileDesignSymbol({ icon: 'pair', master: line, axes: { weight: [250, 400, 650], opsz: [16, 20, 32] } });
  expect(renderIcon(symbol)).toBe(compileDesignSpec(line({ variant: 'outline', weight: 400, opsz: 20 }), { icon: 'pair', size: 20 }).svg);
});

function compactTile({ opsz }: Position): DesignSpec {
  const tile = ring();
  return { ...tile, parts: [{ ...tile.parts[0]!, geometry: { kind: 'rect', center: 'center',
    width: .56, height: .32, cornerRadius: opsz === 24 ? 0 : .16 } }, tile.parts[1]!] };
}

it('keeps an exact sharp neutral frame while sharing optical corners with a fully rounded frame', () => {
  const icon = 'compact-tile';
  const compound = (at: Position): DesignSpec => ({ ...compactTile(at),
    composition: { kind: 'compound', fillRule: 'evenodd' }, decorators: [] });
  const tile = compileDesignSymbol({ icon, master: compound });
  const neutral = compileDesignSpec(compound({ variant: 'filled', weight: 400, opsz: 24 }), { icon, variant: 'filled' });
  expect(renderIcon(tile, { variant: 'filled' })).toBe(neutral.svg);
  expect(exportLottie(tile, { variant: 'filled', transition: { from: { opsz: 24 }, to: { opsz: 48 } } }).ok).toBe(true);
  expect(() => compileDesignSymbol({ icon, master: at => at.opsz === 48
    ? { ...compound(at), parts: ring().parts } : compound(at) })).toThrow(/correspondence or paint/);
});
