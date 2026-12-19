import { describe, expect, it } from 'vitest';
import {
  compileDesignSpec,
  compileDesignSymbol,
  DesignSpecError,
  lowerDesignSpec,
  renderGlyphSvg,
  type DesignSpec,
  type DesignGeometry,
  type DesignSpecErrorCode,
} from '../src/authoring/index.js';
import type { GlyphIR } from '../src/ir/compiler.js';
import { renderIcon } from '../src/render/index.js';

function beacon(): DesignSpec {
  return {
    version: 1,
    anchors: [
      { id: 'center', kind: 'canvas', at: 'center' },
      { id: 'signal', kind: 'polar', from: 'center', angle: -45, distance: 0.32 },
    ],
    parts: [
      { id: 'body', role: 'body', geometry: { kind: 'circle', center: 'center', radius: 0.21 }, paint: { kind: 'stroke', width: 0.055 }, morphGroup: 'beacon-body' },
      { id: 'focus', role: 'content', geometry: { kind: 'circle', center: 'center', radius: 0.055 }, paint: { kind: 'fill' } },
      { id: 'signal', role: 'decorator', geometry: { kind: 'circle', center: 'signal', radius: 0.045 }, paint: { kind: 'fill' } },
    ],
    composition: { kind: 'layers' },
    decorators: [{ id: 'signal-overlay', kind: 'overlay', partId: 'signal', targetPartIds: ['body'] }],
    negativeSpace: [{ id: 'canvas-margin', kind: 'exterior-margin', minimum: 0.2, participants: ['body', 'focus', 'signal'], measurement: 'ink-bounds-to-canvas' }],
  };
}

function ring(kind: 'compound' | 'mask-subtract'): DesignSpec {
  return {
    version: 1,
    anchors: [{ id: 'center', kind: 'canvas', at: 'center' }],
    parts: [
      { id: 'body', role: 'body', geometry: { kind: 'circle', center: 'center', radius: 0.3 }, paint: { kind: 'fill' } },
      { id: 'hole', role: kind === 'mask-subtract' ? 'decorator' : 'counter', geometry: { kind: 'circle', center: 'center', radius: 0.16 }, paint: { kind: 'fill' } },
    ],
    composition: kind === 'compound'
      ? { kind, fillRule: 'evenodd' }
      : { kind, basePartIds: ['body'], subtractPartIds: ['hole'] },
    decorators: kind === 'mask-subtract'
      ? [{ id: 'hole-knockout', kind: 'knockout', partId: 'hole', targetPartIds: ['body'] }]
      : [],
    negativeSpace: [],
  };
}

function expectRefusal(action: () => unknown, code: DesignSpecErrorCode, at?: string): void {
  expect(action).toThrowError(DesignSpecError);
  try {
    action();
  } catch (error) {
    expect((error as DesignSpecError).code).toBe(code);
    if (at) expect((error as DesignSpecError).at).toBe(at);
  }
}

function pivotSpec(geometry: DesignGeometry): DesignSpec {
  return {
    version: 1,
    anchors: [
      { id: 'center', kind: 'canvas', at: 'center' },
      { id: 'tip', kind: 'polar', from: 'center', angle: -90, distance: 0.2 },
    ],
    parts: [{ id: 'hand', role: 'control', geometry, paint: { kind: 'stroke', width: 0.02 } }],
    composition: { kind: 'layers' },
    decorators: [],
    negativeSpace: [],
  };
}

describe('именованный pivot публичного DesignSpec', () => {
  it.each([
    { kind: 'line', from: 'center', to: 'tip' },
    { kind: 'capsule', from: 'center', to: 'tip', radius: 0.02 },
    { kind: 'arc', center: 'center', radius: 0.2, startAngle: 0, endAngle: 90, direction: 'cw' },
  ] satisfies DesignGeometry[])('сохраняет declared pivot %j без изменения контура', geometry => {
    const spec = pivotSpec(geometry);
    const previous = compileDesignSpec(spec, { icon: 'pivot-study' });
    const declared = { ...spec, parts: [{ ...spec.parts[0]!, anchor: 'center' }] };
    const glyph = compileDesignSpec(declared, { icon: 'pivot-study' });
    expect(glyph.parts[0]?.anchor).toEqual([0.5, 0.5]);
    expect(glyph.parts[0]?.anchorSource).toBe('declared');
    expect(previous.parts[0]?.anchorSource).toBe('geometry-bbox-center');
    expect(previous.parts[0]?.anchor).not.toEqual(glyph.parts[0]?.anchor);
    expect(glyph.svg).toBe(previous.svg);
    expect(glyph.d).toBe(previous.d);
    expect(glyph.parts[0]?.topologySignature).toBe(previous.parts[0]?.topologySignature);
    expect(glyph.designSpec.topologyKey).toBe(previous.designSpec.topologyKey);
    expect(glyph.provenance.specSha256).not.toBe(previous.provenance.specSha256);
    expect(Object.isFrozen(glyph.parts[0]?.anchor)).toBe(true);
  });

  it('сохраняет именованную связь при lowering и смене size/variant', () => {
    const spec = pivotSpec({ kind: 'line', from: 'center', to: 'tip' });
    const declared = { ...spec, parts: [{ ...spec.parts[0]!, anchor: 'tip', morphGroup: 'hand-turn' }] };
    const lowered = lowerDesignSpec(declared);
    expect(lowered.parts[0]?.anchor).toBe('tip');
    for (const variant of ['outline', 'filled'] as const) {
      for (const size of [16, 24, 48]) {
        const glyph = compileDesignSpec(declared, { icon: 'pivot-study', variant, size });
        expect(glyph.parts[0]?.anchor).toEqual([lowered.anchors.tip!.x, lowered.anchors.tip!.y]);
        expect(glyph.parts[0]?.morphGroup).toBe('hand-turn');
      }
    }
  });

  it('отказывает неизвестной ссылке без подмены bbox pivot', () => {
    const spec = pivotSpec({ kind: 'line', from: 'center', to: 'tip' });
    expectRefusal(() => compileDesignSpec({ ...spec, parts: [{ ...spec.parts[0]!, anchor: 'missing' }] }, { icon: 'pivot-study' }), 'UNKNOWN_REFERENCE', 'parts.hand.anchor');
  });

  it.each([null, [0.5, 0.5], { x: 0.5, y: 0.5 }, '', 'Center'].map(anchor => ({ anchor })))('отказывает недопустимому anchor $anchor', ({ anchor }) => {
    const spec = pivotSpec({ kind: 'line', from: 'center', to: 'tip' });
    expectRefusal(() => compileDesignSpec({ ...spec, parts: [{ ...spec.parts[0]!, anchor }] }, { icon: 'pivot-study' }), 'INVALID_VALUE', 'parts[0].anchor');
  });
});

describe('публичный DesignSpec → GlyphIR → SVG', () => {
  it('строит новый layers-знак с независимой семантической анатомией и реальным paint', () => {
    const spec = beacon();
    const glyph = compileDesignSpec(spec, { icon: 'focus-beacon' });
    const consumer: GlyphIR<'focus-beacon'> = glyph;
    expect(consumer.icon).toBe('focus-beacon');
    expect(glyph.viewBox).toEqual([0, 0, 1, 1]);
    expect(glyph.svg).toContain('width="24" height="24"');
    expect(glyph.svg).toContain('data-part="body" data-role="body" fill="none" stroke="currentColor" stroke-width="0.055"');
    expect(glyph.svg).toContain('data-part="focus" data-role="content" fill="currentColor"');
    expect(glyph.parts.map(({ id, role, zIndex }) => [id, role, zIndex])).toEqual([
      ['body', 'body', 0], ['focus', 'content', 1], ['signal', 'decorator', 2],
    ]);
    expect(glyph.parts[0]?.d).toBe('M0.71 0.5A0.21 0.21 0 1 0 0.29 0.5A0.21 0.21 0 1 0 0.71 0.5Z');
    expect(glyph.parts[0]?.anchor).toEqual([0.5, 0.5]);
    expect(glyph.parts.every(({ anchorSource }) => anchorSource === 'geometry-bbox-center')).toBe(true);
    expect(glyph.parts[0]?.morphGroup).toBe('beacon-body');
    expect(glyph.parts[1]?.morphGroup).toBeNull();
    expect(glyph.parts[0]?.provenance).toEqual({ kind: 'recipe', identity: 'declared', recipe: 'design-spec/1' });
    expect(glyph.designSpec.anchors.signal?.x).toBeCloseTo(0.5 + Math.SQRT1_2 * 0.32, 6);
    expect(glyph.designSpec.anchors.signal?.y).toBeCloseTo(0.5 - Math.SQRT1_2 * 0.32, 6);
    expect(glyph.designSpec.decorators).toEqual(spec.decorators);
    expect(glyph.designSpec.negativeSpace.constraints[0]?.measured).toBeGreaterThanOrEqual(0.2);
    expect(glyph.provenance).toMatchObject({ kind: 'design-spec', specVersion: 1, state: 'candidate' });
    expect(glyph.provenance.specSha256).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(Object.isFrozen(glyph.designSpec.anchors.signal)).toBe(true);
    expect(Object.isFrozen(glyph.parts[0]?.provenance)).toBe(true);
  });

  it('compound сохраняет общую evenodd-семантику countershape, не рисует части отдельными fills', () => {
    const glyph = compileDesignSpec(ring('compound'), { icon: 'focus-ring', variant: 'filled' });
    expect(glyph.variant).toBe('filled');
    expect(glyph.svg.match(/<path /g)).toHaveLength(1);
    expect(glyph.svg).toContain('data-parts="body hole" data-roles="body counter" fill="currentColor" fill-rule="evenodd"');
    expect(glyph.parts.map(({ fillRule }) => fillRule)).toEqual([null, null]);
    expect(glyph.svg).toContain(`d="${glyph.parts[0]?.d}${glyph.parts[1]?.d}"`);
  });

  it('mask-subtract красит покрытие один раз и изолирует ресурсы двух экземпляров', () => {
    const glyph = compileDesignSpec(ring('mask-subtract'), { icon: 'focus-cutout' });
    expect(glyph.svg).toContain('maskUnits="userSpaceOnUse" x="0" y="0" width="1" height="1" mask-type="luminance"');
    expect(glyph.svg).toContain('data-part="body" data-role="body" fill="#fff"');
    expect(glyph.svg).toContain('data-part="hole" data-role="decorator" fill="#000"');
    const visible = glyph.svg.split('</defs>')[1];
    expect(visible).toMatch(/^<rect [^>]*mask="url\(#lab-icons-design-[a-f0-9]{64}\)"\/><\/svg>$/);
    const first = renderGlyphSvg(glyph, { instanceId: 'first' });
    const second = renderGlyphSvg(glyph, { instanceId: 'second' });
    const firstId = /<mask id="([^"]+)"/.exec(first)?.[1];
    const secondId = /<mask id="([^"]+)"/.exec(second)?.[1];
    expect(firstId).toMatch(/^lab-symbol-first-/);
    expect(secondId).toMatch(/^lab-symbol-second-/);
    expect(firstId).not.toBe(secondId);
    expect(first).toContain(`mask="url(#${firstId})"`);
    expect(glyph.designSpec.decorators[0]?.kind).toBe('knockout');
  });

  it('keeps partially overlapping neutral paint independent unless the author selects coverage', () => {
    const source = ring('mask-subtract');
    const master: DesignSpec = { ...source,
      anchors: [...source.anchors, { id: 'side', kind: 'polar', from: 'center', angle: 0, distance: 0.34 }],
      parts: [...source.parts, { id: 'side', role: 'body', geometry: { kind: 'circle', center: 'side', radius: 0.15 }, paint: { kind: 'fill' } }],
      composition: { kind: 'mask-subtract', basePartIds: ['body', 'side'], subtractPartIds: ['hole'] },
    };
    const icon = 'overlapping-paint', options = { variant: 'filled', size: 24 } as const;
    const render = (spec: DesignSpec) => renderIcon(compileDesignSymbol({ icon, master: () => spec }), options);
    expect(render(master)).toContain('<mask ');
    const layers = render({ ...master, composition: { kind: 'layers' }, decorators: [] });
    expect(layers).not.toContain('<mask ');
    expect([...layers.matchAll(/<path data-part="([^"]+)"[^>]* fill="currentColor"/g)].map(([, id]) => id)).toEqual(['body', 'hole', 'side']);
    for (const fillRule of ['evenodd', 'nonzero'] as const) {
      const compound = render({ ...master, composition: { kind: 'compound', fillRule }, decorators: [] });
      expect(compound.match(/<path /g)).toHaveLength(1);
      expect(compound).toContain(`fill-rule="${fillRule}"`);
      expect(compound).not.toContain('<mask ');
    }
    const parts = master.parts.map(part => part.id === 'side' ? { ...part, paint: { ...part.paint, opacity: 0.5 } } : part);
    expectRefusal(() => compileDesignSpec({ ...master, parts }, { icon, ...options }), 'UNKNOWN_FIELD', 'parts[2].paint');
  });

  it('16/24/48 меняют только intrinsic size: canonical contours, paint и digest остаются теми же', () => {
    const glyphs = [16, 24, 48].map(size => compileDesignSpec(beacon(), { icon: 'focus-beacon', size }));
    for (const [index, size] of [16, 24, 48].entries()) {
      const glyph = glyphs[index]!;
      expect(glyph.svg).toContain(`width="${size}" height="${size}"`);
      expect(glyph.parts).toEqual(glyphs[0]!.parts);
      expect(glyph.provenance).toEqual(glyphs[0]!.provenance);
    }
  });

  it('digest связан с нормализованной spec, а не порядком JSON keys или caller label', () => {
    const spec = beacon();
    const first = compileDesignSpec(spec, { icon: 'focus-beacon' });
    const reordered = JSON.parse(JSON.stringify(spec, (key, value) => (
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse())
        : value
    )));
    const second = compileDesignSpec(reordered, { icon: 'other-beacon', variant: 'filled', size: 16 });
    expect(second.designSpec.specSha256).toBe(first.provenance.specSha256);
    const explicitDefaults = { ...spec, parts: spec.parts.map(part => part.paint.kind === 'stroke'
      ? { ...part, paint: { ...part.paint, linecap: 'round' } }
      : part) };
    expect(compileDesignSpec(explicitDefaults, { icon: 'focus-beacon' }).provenance.specSha256).toBe(first.provenance.specSha256);
    const changed = { ...spec, parts: spec.parts.map(part => part.id === 'focus'
      ? { ...part, geometry: { kind: 'circle', center: 'center', radius: 0.06 } }
      : part) };
    expect(compileDesignSpec(changed, { icon: 'focus-beacon' }).provenance.specSha256).not.toBe(first.provenance.specSha256);
  });

  it('refuses неподдержанный compound stroke до SVG assembler и разрешает тот же stroke в layers', () => {
    const spec = { ...beacon(), composition: { kind: 'compound', fillRule: 'nonzero' } };
    expectRefusal(() => compileDesignSpec(spec, { icon: 'beacon' }), 'UNSUPPORTED_COMPOSITION', 'composition');
    expectRefusal(() => lowerDesignSpec(spec), 'UNSUPPORTED_COMPOSITION', 'composition');
    expect(compileDesignSpec(beacon(), { icon: 'beacon' }).svg).toContain('stroke-width="0.055"');
  });

  it('refuses residual, который сериализация превратила в точку, и сохраняет достижимый bounded residual', () => {
    const spec = {
      version: 1,
      anchors: [{ id: 'center', kind: 'canvas', at: 'center' }],
      parts: [{ id: 'body', role: 'body', geometry: { kind: 'residual', recipe: 'superellipse', center: 'center', rx: 0.00001, ry: 0.00001, exponent: 3 }, paint: { kind: 'fill' } }],
      composition: { kind: 'layers' }, decorators: [], negativeSpace: [],
    };
    expectRefusal(() => compileDesignSpec(spec, { icon: 'beacon' }), 'INVALID_VALUE', 'parts.body.geometry');
    const healthy = { ...spec, parts: [{ ...spec.parts[0]!, geometry: { ...spec.parts[0]!.geometry, rx: 0.12, ry: 0.08 } }] };
    expect(compileDesignSpec(healthy, { icon: 'beacon' }).parts[0]?.d).toContain('C');
  });

  it('refuses capsule с нулевыми сериализованными радиусами даже при ненулевых bbox по обеим осям', () => {
    const spec = {
      ...beacon(), decorators: [], negativeSpace: [],
      parts: [{ id: 'body', role: 'body', geometry: { kind: 'capsule', from: 'center', to: 'signal', radius: 0.0000000001 }, paint: { kind: 'fill' } }],
    };
    expectRefusal(() => compileDesignSpec(spec, { icon: 'beacon' }), 'INVALID_VALUE', 'parts.body.geometry');
    const healthy = { ...spec, parts: [{ ...spec.parts[0]!, geometry: { ...spec.parts[0]!.geometry, radius: 0.02 } }] };
    expect(compileDesignSpec(healthy, { icon: 'beacon' }).parts[0]?.d).toContain('A0.02 0.02');
  });

  it.each([
    [{ icon: 'beacon', axes: { weight: 2 } }, 'UNKNOWN_FIELD'],
    [{ icon: 'beacon', d: 'M0 0' }, 'RAW_PATH_FORBIDDEN'],
    [{ icon: 'beacon', size: 0 }, 'INVALID_VALUE'],
    [{ icon: 'beacon', size: -1 }, 'INVALID_VALUE'],
    [{ icon: 'beacon', size: Infinity }, 'INVALID_VALUE'],
    [{ icon: 'beacon', size: NaN }, 'INVALID_VALUE'],
    [{ icon: 'beacon', size: '24' }, 'INVALID_VALUE'],
    [{ icon: 'beacon', variant: 'auto' }, 'INVALID_VALUE'],
    [{ icon: 'beacon', variant: null }, 'INVALID_VALUE'],
    [{ icon: '../beacon' }, 'INVALID_VALUE'],
    [{ icon: '<svg>' }, 'INVALID_VALUE'],
    [{ icon: '' }, 'INVALID_VALUE'],
    [null, 'INVALID_VALUE'],
  ] as const)('closed options refuse %j', (options, code) => {
    expectRefusal(() => compileDesignSpec(beacon(), options as never), code);
  });

  it('публичный мост сохраняет отказы parser и painted containment', () => {
    expectRefusal(() => compileDesignSpec({ ...beacon(), svg: '<svg/>' }, { icon: 'beacon' }), 'RAW_PATH_FORBIDDEN');
    expectRefusal(() => compileDesignSpec({ ...beacon(), version: 2 }, { icon: 'beacon' }), 'UNSUPPORTED_VERSION');
    const outside = { ...beacon(), negativeSpace: [], decorators: [], parts: [{ ...beacon().parts[0]!, geometry: { kind: 'circle', center: 'center', radius: 0.49 } }] };
    expectRefusal(() => compileDesignSpec(outside, { icon: 'beacon' }), 'CONSTRAINT_VIOLATION');
  });

  it.each(['anchors', 'parts', 'decorators', 'negativeSpace'] as const)('refuses sparse %s через DesignSpecError', collection => {
    const bad = { ...beacon(), [collection]: new Array(1) };
    expectRefusal(() => compileDesignSpec(bad, { icon: 'beacon' }), 'INVALID_VALUE', `${collection}[0]`);
    expect(compileDesignSpec(beacon(), { icon: 'beacon' }).svg).toContain('<svg');
  });

  it('refuses скрытый payload массива и sparse nested reference list', () => {
    const withPayload = { ...beacon(), anchors: Object.assign([...beacon().anchors], { svg: '<svg/>' }) };
    expectRefusal(() => compileDesignSpec(withPayload, { icon: 'beacon' }), 'RAW_PATH_FORBIDDEN', 'anchors');
    const sparseTargets = { ...beacon(), decorators: [{ ...beacon().decorators[0]!, targetPartIds: new Array(1) }] };
    expectRefusal(() => compileDesignSpec(sparseTargets, { icon: 'beacon' }), 'INVALID_VALUE');
  });

  it.each([
    [{ kind: 'ellipse', center: 'center', rx: 0.2, ry: 0.1, rotation: null }, { kind: 'ellipse', center: 'center', rx: 0.2, ry: 0.1 }, 'INVALID_VALUE'],
    [{ kind: 'rect', center: 'center', width: 0.4, height: 0.3, cornerRadius: null }, { kind: 'rect', center: 'center', width: 0.4, height: 0.3 }, 'INVALID_VALUE'],
    [{ kind: 'residual', recipe: 'superellipse', center: 'center', rx: 0.2, ry: 0.1, exponent: 3, rotation: null }, { kind: 'residual', recipe: 'superellipse', center: 'center', rx: 0.2, ry: 0.1, exponent: 3 }, 'UNBOUNDED_RESIDUAL'],
  ] as const)('null не обозначает default geometry: %j', (invalid, healthy, code) => {
    const spec = (geometry: unknown) => ({ ...beacon(), decorators: [], negativeSpace: [], parts: [{ id: 'body', role: 'body', geometry, paint: { kind: 'fill' } }] });
    expectRefusal(() => compileDesignSpec(spec(invalid), { icon: 'beacon' }), code);
    expect(compileDesignSpec(spec(healthy), { icon: 'beacon' }).svg).toContain('<svg');
  });

  it('null linecap получает typed refusal; отсутствие поля сохраняет round default', () => {
    const spec = { ...beacon(), decorators: [], negativeSpace: [], parts: [{ ...beacon().parts[0]!, paint: { kind: 'stroke', width: 0.055, linecap: null } }] };
    expectRefusal(() => compileDesignSpec(spec, { icon: 'beacon' }), 'INVALID_VALUE');
    expect(compileDesignSpec(beacon(), { icon: 'beacon' }).parts[0]?.paint).toMatchObject({ linecap: 'round' });
  });
});
