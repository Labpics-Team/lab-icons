import { expect, it } from 'vitest';
import { compileDesignSpec, compileDesignSymbol, type DesignSpec, type DesignSymbolOptions } from '../src/authoring/index.js';
import { exportLottie, packDotLottie } from '../src/lottie/index.js';
import { renderIcon } from '../src/render/index.js';
import { exportCompose } from '../src/authoring/compose.js';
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

it('moves from the authored rest for a destination and preserves explicit clips', () => {
  const neutral = .5;
  const symbol = compileDesignSymbol({ icon: 'client-arm', master: line, gestures: {
    level: { rest: neutral, duration: 400, tracks: [
      { partId: 'arm', property: 'rotate', stops: [[0, -50], [neutral, 0], [1, 50]] },
    ] },
  } });
  const exportClip = (interval: { from?: number; to?: number } = {}) => {
    const result = exportLottie(symbol, { size: 16, weight: 520, gesture: 'level', ...interval });
    if (!result.ok) throw new Error(result.reason.message);
    return result.animation;
  };
  expect(exportClip({ to: .25 })).toEqual(exportClip({ from: neutral, to: .25 }));
  expect(exportClip({ from: 0, to: .25 }).meta.labIcons).toMatchObject({ from: 0, to: .25 });
  expect(exportClip()).toEqual(exportClip({ from: 0, to: 1 }));
});

// A supported renderer must never quietly change an open stroke or the pivot of a gesture.
it('keeps the Compose artifact drawable by the published numeric renderer', () => {
  const turn = { duration: 300, tracks: [{ partId: 'arm', property: 'rotate', stops: [[0, 0], [1, 90]] }] } as const;
  const variant = (point: Position, cap: 'round' | 'butt' = 'round', movePivot = false): DesignSpec => {
    const source = line(point), part = source.parts[0]!;
    return { ...source, parts: [{ ...part, anchor: movePivot ? 'pivot' : 'center',
      paint: { kind: 'stroke', width: 0.06 + (point.weight - 400) / 10000, linecap: cap } }] };
  };
  const authored = (master: DesignSymbolOptions['master'], duration = 300) =>
    compileDesignSymbol({ icon: 'client.arm', master, gestures: { turn: { ...turn, duration } } });
  const convert = (symbol: ReturnType<typeof authored>) => exportCompose(symbol, { packageName: 'client.icons' });
  const result = convert(authored(point => variant(point)));
  expect(result.file).toBe('ClientArmSymbol.kt');
  const another = exportCompose(authored(point => variant(point)), { packageName: 'client.icons', name: 'client-arm-2' });
  expect(another.file).toBe('ClientArm2Symbol.kt');
  expect(another.source).toContain('val `clientArm2`');
  expect(another.source).toContain('decodeSymbolData("client.arm"');
  // The actual Maven decoder accepts this established packet version; the public result is one Kotlin file.
  const chunks = [...result.source.matchAll(/^        "([A-Za-z0-9+/=]+)",?$/gm)].map(([, chunk]) => chunk).join('');
  expect(atob(chunks).slice(0, 5)).toBe('LICN\x05');
  expect(() => convert(authored(point => variant(point, 'butt')))).toThrow(/flat stroke caps/);
  const closed = authored(point => {
    const source = variant(point, 'butt');
    return { ...source, parts: [{ ...source.parts[0]!, geometry: { kind: 'circle', center: 'center', radius: 0.2 } }] };
  });
  expect(() => convert(closed)).not.toThrow();
  expect(() => convert(authored(point => variant(point, 'round', true)))).toThrow(/fixed rotation anchor/);
  expect(() => convert(authored(point => variant(point), 300.5))).toThrow(/whole duration/);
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
it('paints meaningful content outside the compass cutout without changing the default mask', () => {
  const shell = ring(.42);
  const pin = { id: 'pin', role: 'content', geometry: { kind: 'circle', center: 'center', radius: .06 },
    paint: { kind: 'fill' } } as const;
  const parts: DesignSpec['parts'] = [pin, shell.parts[0]!, { ...shell.parts[1]!, anchor: 'center',
    geometry: { kind: 'ellipse', center: 'center', rx: .22, ry: .12, rotation: -45 } }];
  const composition = { kind: 'mask-subtract', subtractPartIds: ['window'] } as const;
  const decorators: DesignSpec['decorators'] = [...shell.decorators,
    { id: 'pivot', kind: 'overlay', partId: 'pin', targetPartIds: ['shell'] }];
  const build = (base: DesignSpec['composition'], relations = decorators) => compileDesignSymbol({
    icon: 'client-compass', master: () => ({ ...shell, parts, composition: base, decorators: relations }),
    gestures: { orient: { duration: 480, tracks: [{
      partId: 'window', property: 'rotate', stops: [[0, 0], [1, 69]],
    }] } },
  });
  const explicit = { ...composition, basePartIds: ['shell'] };
  const compass = build(explicit);
  const authored = compileDesignSpec({ ...shell, parts, composition: explicit, decorators }, { icon: 'client-compass' });
  expect(authored.parts.find(part => part.id === 'pin')?.role).toBe('content');
  const source = build(composition);
  expect(source).toEqual(build({ ...composition, basePartIds: ['pin', 'shell'] }));
  expect(() => build(explicit, shell.decorators)).toThrow(expect.objectContaining({ code: 'UNDERDEFINED_CONSTRAINT' }));
  const [frame, cutout, pivot] = resolveSymbolPose(compass, { variant: 'filled', size: 16, weight: 520 }).paints;
  expect([frame?.part.id, cutout?.part.id, pivot?.part.id]).toEqual(['shell', 'window', 'pin']);
  expect(cutout?.part).toMatchObject({ negative: true, layer: frame?.part.layer });
  expect(pivot?.part.layer).toBeUndefined();
  expect(resolveSymbolPose(source, { variant: 'filled' }).paints[0]?.part.layer).toBeDefined();
  const paint = exportLottie(compass, { variant: 'filled', size: 16, weight: 520, gesture: 'orient' });
  if (!paint.ok) throw new Error(paint.reason.message);
  expect(paint.animation.layers[0]).toMatchObject({ nm: 'pin', ks: { r: { a: 0, k: 0 } } });
  expect(paint.animation.assets).toContainEqual(expect.objectContaining({ layers: expect.arrayContaining([
    expect.objectContaining({ nm: 'window', ks: expect.objectContaining({ r: expect.objectContaining({ a: 1 }) }) }),
  ]) }));
  expect(exportCompose(compass, { packageName: 'client.icons' }).file).toBe('ClientCompassSymbol.kt');
});

it('exports the same named states that web consumers see', () => {
  const idle = compileDesignSymbol({ icon: 'client-ring', master: () => ring() });
  const active = compileDesignSymbol({ icon: 'client-active', master: () => ring(0.3) });
  const semantics = { ...idle.semantics!, states: { active, idle: { id: idle.id } } };
  const expected = { ...idle, semantics };
  const family = { ...idle, states: { idle, active }, semantics: { ...semantics, states: { active: { id: idle.id } } } };
  const options = { packageName: 'client.icons' };
  const svg = (symbol: typeof idle, state: string) => renderIcon(symbol, { size: 20, state });
  expect(svg(family, 'active')).toBe(svg(expected, 'active'));
  expect(svg(family, 'active')).not.toBe(svg(family, 'idle'));
  expect(exportCompose(family, options)).toEqual(exportCompose(expected, options));

  const embedded = { ...active, semantics: { ...active.semantics!, states: { absent: idle } } };
  expect(exportCompose({ ...family, states: { ...family.states, active: embedded } }, options)).toEqual(exportCompose(expected, options));
  expect(() => exportCompose({ ...idle, states: { selected: active } }, options)).toThrow(/reserves "selected"/);
  const missing = { id: 'missing' } as unknown as typeof active;
  expect(() => exportCompose({ ...idle, states: { active: missing } }, options)).toThrow(/active.*compiled artwork/);
  const different = compileDesignSymbol({ icon: 'client-narrow', master: () => ring(), axes: { weight: [350, 400, 600], opsz: [16, 24, 48] } });
  expect(() => exportCompose({ ...idle, states: { active: different } }, options)).toThrow(/active.*optical axes/);
});

it('keeps negative paint isolated, and distinct client drawings of the same symbol do not collide', () => {
  const icon = 'client-ring';
  const first = compileDesignSymbol({ icon, master: () => ring() });
  const second = compileDesignSymbol({ icon, master: ({ opsz }) => ring(opsz === 16 ? 0.25 : undefined) });
  expect(renderIcon(first)).toBe(renderIcon(second));
  const a = renderIcon(first, { size: 16 }), b = renderIcon(second, { size: 16 });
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

it('keeps the original sharp rectangle while sharing its corners with optical supports', () => {
  const icon = 'compact-tile';
  const tile = ({ opsz }: Position): DesignSpec => {
    const source = ring();
    return { ...source, parts: [{ ...source.parts[0]!, geometry: { kind: 'rect', center: 'center',
      width: .56, height: .32, cornerRadius: opsz === 24 ? 0 : .16 } }, source.parts[1]!],
    composition: { kind: 'compound', fillRule: 'evenodd' }, decorators: [] };
  };
  const symbol = compileDesignSymbol({ icon, master: tile });
  const master = compileDesignSpec(tile({ variant: 'filled', weight: 400, opsz: 24 }), { icon, variant: 'filled' });
  expect(master.parts[0]!.d).toBe('M0.22 0.34H0.78V0.66H0.22Z');
  expect(renderIcon(symbol, { variant: 'filled' })).toBe(master.svg);
  expect(exportLottie(symbol, { variant: 'filled', transition: { from: { opsz: 24 }, to: { opsz: 48 } } }).ok).toBe(true);
  expect(() => compileDesignSymbol({ icon, master: at => at.opsz === 48
    ? { ...tile(at), parts: ring().parts } : tile(at) })).toThrow(/correspondence or paint/);
});

it('uses a fixed shared pivot and keeps legacy SVG, Lottie and Compose for moving or split pivots', () => {
  const turn = { duration: 300, tracks: [{ partId: 'shape', property: 'rotate', stops: [[0, 0], [1, 90]] }] } as const;
  const build = (pivot: 'fixed' | 'moving' | 'split' | 'default') => compileDesignSymbol({ icon: 'client-turn', gestures: { turn }, master: at => {
    const source = line(at);
    const anchors = pivot === 'moving' ? source.anchors : line({ ...at, opsz: 24 }).anchors;
    return { ...source, anchors, composition: { kind: 'compound', fillRule: 'nonzero' }, parts: [
      { id: 'stem', role: 'body', ...(pivot !== 'default' && { anchor: 'pivot' }),
        geometry: { kind: 'capsule', from: 'center', to: 'end', radius: .04 }, paint: { kind: 'fill' } },
      { id: 'tip', role: 'content', ...(pivot !== 'default' && { anchor: pivot === 'split' && at.opsz === 48 ? 'center' : 'pivot' }),
        geometry: { kind: 'circle', center: 'end', radius: .055 }, paint: { kind: 'fill' } },
    ] };
  } });
  const shared = build('fixed'), defaultPivot = build('default');
  const position = { size: 16, opsz: 20, weight: 500 };
  const options = { ...position, gesture: 'turn' };
  const compose = { packageName: 'client.icons' };
  const oldSvg = renderIcon(defaultPivot, position);
  const oldClip = exportLottie(defaultPivot, options);
  if (!oldClip.ok) throw new Error(oldClip.reason.message);
  const oldNative = exportCompose(defaultPivot, compose);
  for (const fallback of [build('moving'), build('split')]) {
    expect(resolveSymbolPose(fallback, position).paints[0]?.anchor).toEqual([12, 12]);
    expect(renderIcon(fallback, position)).toBe(oldSvg);
    expect(exportLottie(fallback, options)).toEqual(oldClip);
    expect(exportCompose(fallback, compose)).toEqual(oldNative);
  }

  const x = 24 * (.55 + 8 / 400);
  expect(resolveSymbolPose(shared, position).paints[0]?.anchor).toEqual([expect.closeTo(x, 9), 12]);
  expect(renderIcon(shared, position)).toBe(oldSvg);
  const result = exportLottie(shared, options);
  if (!result.ok) throw new Error(result.reason.message);
  expect(result.animation.layers.find(layer => layer.nm === 'shape')?.ks).toMatchObject({
    a: { k: [expect.closeTo(x, 9), 12, 0] },
  });
  const native = exportCompose(shared, compose);
  expect(native.file).toBe(oldNative.file);
  expect(native.source).not.toBe(oldNative.source);
});

it('paints and moves a compound of equal rounded strokes as one shape', () => {
  const master = ({ weight, opsz }: Position, mixed = false): DesignSpec => {
    const source = line({ variant: 'outline', weight, opsz });
    const width = .06 + (weight - 400) / 10000;
    return { ...source, composition: { kind: 'compound', fillRule: 'nonzero' }, parts: [
      { id: 'shaft', role: 'control', anchor: 'center', geometry: { kind: 'arc', center: 'center',
        radius: .26, startAngle: 30, endAngle: 270, direction: 'cw' }, paint: { kind: 'stroke', width } },
      { id: 'tip', role: 'control', anchor: 'center', geometry: { kind: 'line', from: 'center', to: 'end' },
        paint: { kind: 'stroke', width: mixed ? width + .01 : width } },
    ] };
  };
  const make = (duration: number) => compileDesignSymbol({ icon: 'client-cycle', master: at => master(at),
    gestures: { cycle: { duration, tracks: [{ partId: 'shape', property: 'rotate', stops: [[0, 0], [1, 360]] }] } } });
  const first = make(900), edit = make(620);
  const position = { size: 16, weight: 500, opsz: 20 };
  const svg = renderIcon(first, position);
  expect(svg.match(/<path /g)).toHaveLength(1);
  expect(renderIcon(edit, position)).toBe(svg);
  expect(edit.data).toEqual(first.data);
  const [ink] = resolveSymbolPose(edit, position).paints;
  expect(ink).toMatchObject({ part: { id: 'shape' }, strokeWidth: expect.closeTo(1.68, 9) });
  const clip = exportLottie(edit, { ...position, gesture: 'cycle', color: '#12121380' });
  if (!clip.ok) throw new Error(clip.reason.message);
  expect(clip.animation.meta.labIcons.durationMs).toBe(620);
  expect(clip.animation.layers).toHaveLength(1);
  expect(exportCompose(edit, { packageName: 'client.icons' }).file).toBe('ClientCycleSymbol.kt');
  expect(() => compileDesignSymbol({ icon: 'client-cycle', master: at => master(at, true) }))
    .toThrow(expect.objectContaining({ code: 'UNSUPPORTED_COMPOSITION' }));
});

function opticalBar(
  { weight }: Pick<Position, 'weight'>,
  linecap: 'round' | 'butt' = 'butt',
  end: readonly [number, number] = [.95, .5],
  width = .04 + (weight - 300) * .0003,
): DesignSpec {
  const x = end[0] - .5, y = end[1] - .5;
  return {
    version: 1,
    anchors: [center, { id: 'left', kind: 'polar', from: 'center', angle: 180, distance: .45 },
      { id: 'right', kind: 'polar', from: 'center', angle: Math.atan2(y, x) * 180 / Math.PI, distance: Math.hypot(x, y) }],
    parts: [{ id: 'bar', role: 'ink', geometry: { kind: 'line', from: 'left', to: 'right' },
      paint: { kind: 'stroke', width, linecap } }],
    composition: { kind: 'layers' }, decorators: [], negativeSpace: [],
  };
}

it('keeps straight stroke ends when the optical width grows, including the exported canvas', () => {
  const icon = 'optical-bar';
  const heavy = compileDesignSpec(opticalBar({ weight: 600 }), { icon });
  expect(heavy.parts[0]!.d).toBe('M0.05 0.5L0.95 0.5');
  expect(() => compileDesignSpec(opticalBar({ weight: 600 }, 'round'), { icon })).toThrow(/canvas-containment/);
  const symbol = compileDesignSymbol({
    icon, master: at => {
      const master = opticalBar(at);
      return { ...master, parts: [{ ...master.parts[0]!, anchor: 'center' }] };
    },
    gestures: { 'half-turn': { duration: 300, tracks: [{ partId: 'bar', property: 'rotate', stops: [[0, 0], [1, 180]] }] } },
  });
  for (const weight of [300, 500, 600]) {
    const position = { size: 16, weight, opsz: 32 };
    const [bar] = resolveSymbolPose(symbol, position).paints;
    expect(Array.from(bar!.coordinates)).toEqual([expect.closeTo(1.2, 9), 12, expect.closeTo(22.8, 9), 12]);
    expect(bar!.strokeWidth).toBeCloseTo(24 * (.04 + (weight - 300) * .0003), 9);
    expect(renderIcon(symbol, position)).toContain('stroke-linecap="butt"');
  }
  for (const options of [
    { weight: 600 },
    { transition: { from: { weight: 300 }, to: { weight: 600 } } },
    { weight: 600, gesture: 'half-turn', reducedMotion: true },
  ]) {
    const lottie = exportLottie(symbol, options);
    expect(lottie.ok).toBe(true);
    if (!lottie.ok) throw new Error(lottie.reason.message);
    expect(lottie.animation).toMatchObject({ w: 24, h: 24 });
    expect(lottie.animation.meta.labIcons!.offset.every(value => value === 0)).toBe(true);
  }
});

it('does not certify axes from endpoint ink boxes when the stroke turns in between', () => {
  const icon = 'turning-bar';
  const master = ({ weight }: Position) =>
    opticalBar({ weight }, 'butt', weight === 300 ? [.03, .5015] : [.45, .6], .12);
  for (const weight of [300, 400, 600]) {
    expect(compileDesignSpec(master({ weight, variant: 'outline', opsz: 16 }), { icon }).parts).toHaveLength(1);
  }
  // With the endpoints interpolated, dx crosses zero, and the .06 half-width
  // extends past the left edge from the fixed x=.05 endpoint.
  expect(() => compileDesignSymbol({ icon, master })).toThrow(/canvas/);
});
