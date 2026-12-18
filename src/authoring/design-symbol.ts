import { compileDesignSpec, DesignSpecError, type DesignSpec, type DesignSpecGlyph } from './design-spec.js';
import { sha256Hex } from '../ir/sha256.js';
import { compileOpticalGrid, opticalScalar, type OpticalSourcePath } from '../core/optical-compile.js';
// @ts-expect-error The same exact geometry utilities are used by DesignSpec and offline compilation.
import { cubicPathData, pathBBox } from '../core/path-data.js';
import type { IconSymbol, IconVariant, SymbolPart, SymbolTrack, SymbolGesture, SymbolVariantSemantics } from '../render/index.js';
import type { OpticalAxes, OpticalAxis, OpticalPath } from '../render/optical-grid.js';

type PaintableTrack = Pick<SymbolTrack, 'partId' | 'stops'> & { readonly property: Exclude<SymbolTrack['property'], 'draw'> };

export interface DesignSymbolGesture {
  readonly duration: number;
  readonly rest?: number;
  readonly variants?: readonly IconVariant[];
  /** x/y use fractions of the authoring canvas; rotate uses degrees. */
  readonly tracks: readonly PaintableTrack[];
}

export interface DesignSymbolOptions {
  readonly icon: string;
  readonly axes?: OpticalAxes;
  /** Called once for each optical support of each variant. Keep semantic parts stable. */
  readonly master: (at: Readonly<{ variant: IconVariant; weight: number; opsz: number }>) => DesignSpec;
  readonly gestures?: Readonly<Record<string, DesignSymbolGesture>>;
}

const axesDefault: OpticalAxes = { weight: [300, 400, 600], opsz: [16, 24, 48] };
const variants = ['outline', 'filled'] as const;
const span = 24;
const stableId = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
type Bounds = { minX: number; maxX: number; minY: number; maxY: number };
type Master = { weight: number; opsz: number; glyph: DesignSpecGlyph; paths: OpticalSourcePath[]; bounds: Map<string, Bounds> };

function check(condition: unknown, at: string, message: string): asserts condition {
  if (!condition) throw new DesignSpecError('INVALID_VALUE', at, message);
}

function axis(value: OpticalAxis, at: string): OpticalAxis {
  check(Array.isArray(value) && value.length === 3 && value.every(n => Number.isFinite(n) && n > 0) &&
    value[0] < value[1] && value[1] < value[2], at, 'нужны три возрастающие положительные опоры');
  return [value[0], value[1], value[2]];
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

function masterAt(options: DesignSymbolOptions, variant: IconVariant, weight: number, opsz: number, sourceSize: number): Master {
  const at = `${variant} ${weight}/${opsz}`;
  try {
    const glyph = compileDesignSpec(options.master(Object.freeze({ variant, weight, opsz })), { icon: options.icon, variant, size: sourceSize });
    const bounds = new Map<string, Bounds>();
    const individual = glyph.parts.map(part => {
      const d = cubicPathData(part.d, span) as string;
      const strokeWidth = part.paint.kind === 'stroke' ? part.paint.strokeWidth * span : undefined;
      const box = pathBBox(d) as Bounds, half = (strokeWidth ?? 0) / 2;
      bounds.set(part.id, { minX: box.minX - half, minY: box.minY - half, maxX: box.maxX + half, maxY: box.maxY + half });
      return { d, strokeWidth, strokeLinecap: part.paint.kind === 'stroke' ? part.paint.linecap : undefined };
    });
    return { weight, opsz, glyph, paths: individual, bounds };
  } catch (error) {
    if (error instanceof DesignSpecError) throw new DesignSpecError(error.code, `${at}.${error.at}`, error.message);
    throw new DesignSpecError('INVALID_VALUE', at, error instanceof Error ? error.message : String(error));
  }
}

// Part ordering and paint ownership are authorial, not inferred from visual similarity.
function shapeKey(glyph: DesignSpecGlyph): string {
  return JSON.stringify([glyph.composition, glyph.parts.map(part => [part.id, part.role, part.anchorSource, part.morphGroup]),
    glyph.designSpec.negativeSpace.constraints.map(({ kind, measurementMethod, participants }) => [kind, measurementMethod, participants])]);
}

/**
 * Every point of a sampled cubic is a convex combination of corresponding
 * support points; stroke width is sampled by the same law. Per-support ink
 * boxes therefore bound the whole optical cell. A declared gap also needs a
 * common separating direction: four endpoint distances alone can hide a crossing.
 */
function checkInk(grid: readonly Master[], variant: IconVariant): void {
  const margin = (boxes: Iterable<Bounds>) => {
    let result = Infinity;
    for (const box of boxes) result = Math.min(result, box.minX, box.minY, span - box.maxX, span - box.maxY);
    return result;
  };
  const require = (actual: number, minimum: number, at: string) => {
    if (!Number.isFinite(actual) || actual + 1e-8 < minimum) {
      throw new DesignSpecError('CONSTRAINT_VIOLATION', at, `оптический просвет ${actual.toFixed(5)} < ${minimum.toFixed(5)}`);
    }
  };
  for (const item of grid) require(margin(item.bounds.values()), 0, `${variant} ${item.weight}/${item.opsz}.canvas`);
  for (const first of [0, 1, 3, 4]) {
    const cell = [first, first + 1, first + 3, first + 4].map(index => grid[index]!);
    for (const [index, rule] of cell[0]!.glyph.designSpec.negativeSpace.constraints.entries()) {
      // Validate the interpolated contract, using the largest required margin in this cell.
      const minimum = span * Math.max(...cell.map(item => item.glyph.designSpec.negativeSpace.constraints[index]!.requiredMinimum));
      if (minimum === 0) continue;
      const at = `${variant} ${cell[0]!.weight}/${cell[0]!.opsz}–${cell[3]!.weight}/${cell[3]!.opsz}.negativeSpace[${index}]`;
      if (rule.kind === 'exterior-margin') {
        require(Math.min(...cell.map(item => margin(rule.participants.slice(0, -1).map(id => item.bounds.get(id)!)))), minimum, at);
      } else {
        const boxes = cell.map(item => [item.bounds.get(rule.participants[0]!)!, item.bounds.get(rule.participants[1]!)!] as const);
        const gap = (lo: 'minX' | 'minY', hi: 'maxX' | 'maxY') =>
          Math.max(0, Math.min(...boxes.map(([a, b]) => b[lo] - a[hi])), Math.min(...boxes.map(([a, b]) => a[lo] - b[hi])));
        require(Math.hypot(gap('minX', 'maxX'), gap('minY', 'maxY')), minimum, at);
      }
    }
  }
}

function compileGestures(input: DesignSymbolOptions['gestures'], variant: IconVariant, parts: readonly SymbolPart[]) {
  const effects: Record<string, SymbolGesture> = {};
  for (const [name, gesture] of Object.entries(input ?? {})) {
    const at = `gestures.${name}`;
    check(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name) && gesture && typeof gesture === 'object' && Number.isFinite(gesture.duration) && gesture.duration > 0,
      at, 'нужны имя и положительная длительность');
    const rest = gesture.rest ?? 0;
    check(Number.isFinite(rest) && rest >= 0 && rest <= 1, at, 'rest должен быть фазой 0…1');
    const active = gesture.variants ?? variants;
    check(Array.isArray(active) && active.length && new Set(active).size === active.length &&
      active.every(item => variants.includes(item)), at, 'неизвестное или повторное начертание');
    if (!active.includes(variant)) continue;
    check(Array.isArray(gesture.tracks) && gesture.tracks.length, at, 'нужна хотя бы одна дорожка');
    const seen = new Set<string>();
    const tracks = gesture.tracks.map((track: PaintableTrack): SymbolTrack => {
      check(track && typeof track === 'object', at, 'дорожка должна задавать часть, свойство и фазы');
      const { property, partId, stops } = track, key = `${partId}/${property}`;
      check(!seen.has(key) && parts.some(part => part.id === partId) && ['x', 'y', 'rotate', 'opacity'].includes(property),
        at, `невозможно назначить дорожку ${key}`);
      seen.add(key);
      check(Array.isArray(stops) && stops.length >= 2 && stops[0]?.[0] === 0 && stops.at(-1)?.[0] === 1 &&
        stops.every((stop: readonly number[], index: number) => Array.isArray(stop) && stop.length === 2 &&
          stop.every(Number.isFinite) && (!index || stop[0]! > stops[index - 1]![0]) &&
          (property !== 'opacity' || stop[1]! >= 0 && stop[1]! <= 1)), at, `дорожка ${key} требует упорядоченных фаз 0…1 и конечных значений`);
      const scale = property === 'x' || property === 'y' ? span : 1;
      const compiled = stops.map(([phase, value]) => [phase, value * scale] as const);
      check(compiled.every(stop => Number.isFinite(stop[1])), at, `дорожка ${key} вышла из диапазона`);
      return { partId, property, stops: compiled };
    });
    check(tracks.some(track => track.stops.some((stop, i) => i > 0 && stop[1] !== track.stops[0]![1])), at, 'жест ничего не меняет');
    effects[name] = { duration: gesture.duration, rest, tracks };
  }
  return effects;
}

function compileVariant(options: DesignSymbolOptions, axes: OpticalAxes, variant: IconVariant) {
  const grid = axes.weight.flatMap(weight => axes.opsz.map(opsz => masterAt(options, variant, weight, opsz, axes.opsz[1])));
  const source = grid[4]!, structure = shapeKey(source.glyph), composition = source.glyph.composition;
  for (const master of grid) check(shapeKey(master.glyph) === structure, `${variant} ${master.weight}/${master.opsz}`,
    'части, порядок, композиция и правила просветов не меняются между опорами');
  checkInk(grid, variant);
  // A zero-radius rectangle has the same four corners as its rounded masters.
  // Retain correspondence only for that family; the neutral SVG stays exact.
  const rounded = source.glyph.parts.map((_, i) => grid.some(item => item.glyph.parts[i]!.topologySignature === 'MLALALALAZ'));
  const masters = grid.map(({ weight, opsz, glyph, paths }) => {
    const parts = paths.map((path, i) => rounded[i] && glyph.parts[i]!.topologySignature === 'MLLLZ'
      ? { ...path, d: cubicPathData(glyph.parts[i]!.d, span, true) as string } : path);
    return { weight, opsz, paths: composition.kind === 'compound'
      ? [{ d: parts.map(part => part.d).join(''), fillRule: composition.fillRule }] : parts };
  });
  let paths: readonly OpticalPath[];
  try { paths = compileOpticalGrid({ axes, source: masters[4]!.paths, masters }).paths; }
  catch (error) { throw new DesignSpecError('INVALID_VALUE', variant, error instanceof Error ? error.message : String(error)); }
  // Instances of distinct client drawings of the same symbol must not share SVG mask IDs.
  const key = `${options.icon}/${variant}/${sha256Hex(JSON.stringify([structure, paths]))}`;
  const layer = composition.kind === 'mask-subtract' ? key : undefined;
  const parts: SymbolPart[] = composition.kind === 'compound' ? [{ id: 'shape', key, pathIndex: 0, anchor: [12, 12] }]
    : source.glyph.parts.map((part, pathIndex) => {
      const anchor = (dim: 0 | 1) => opticalScalar(part.anchor[dim] * span, (w, o) => grid[w * 3 + o]!.glyph.parts[pathIndex]!.anchor[dim] * span);
      const opticalAnchor = [anchor(0), anchor(1)] as const;
      return { id: part.id, key: `${key}/${part.id}`, pathIndex, anchor: [opticalAnchor[0].base, opticalAnchor[1].base],
        ...(opticalAnchor.some(value => value.terms.length) && { opticalAnchor }),
        ...(layer && composition.kind === 'mask-subtract' && { layer, negative: composition.subtractPartIds.includes(part.id) }) };
    });
  // A mask's author chooses the base/subtract paint order separately from part declaration.
  const ordered = composition.kind === 'mask-subtract'
    ? [...composition.basePartIds, ...composition.subtractPartIds].map(id => parts.find(part => part.id === id)!) : parts;
  const semantic: SymbolVariantSemantics = { paintAtRest: true, parts: ordered, effects: compileGestures(options.gestures, variant, ordered) };
  return { svg: source.glyph.svg, paths, semantic };
}

/** Build a new symbol from DesignSpec with the same renderer, motion and Lottie path as the catalog. */
export function compileDesignSymbol(options: DesignSymbolOptions): IconSymbol {
  check(options && typeof options.icon === 'string' && stableId.test(options.icon) &&
    typeof options.master === 'function', 'symbol', 'нужны имя и функция авторского мастера');
  const input = options.axes ?? axesDefault;
  const axes: OpticalAxes = { weight: axis(input.weight, 'weight'), opsz: axis(input.opsz, 'opsz') };
  const outline = compileVariant(options, axes, 'outline'), filled = compileVariant(options, axes, 'filled');
  return freeze<IconSymbol>({ id: options.icon, outline: outline.svg, filled: filled.svg,
    data: { version: 1, axes, variants: { outline: { paths: outline.paths }, filled: { paths: filled.paths } } },
    semantics: { variants: { outline: outline.semantic, filled: filled.semantic } } });
}
