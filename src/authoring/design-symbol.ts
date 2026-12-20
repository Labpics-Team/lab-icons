import { compileDesignSpec, deepFreeze, designMaskIncludes, DesignSpecError, type DesignSpec, type DesignSpecGlyph } from './design-spec.js';
import { sha256Hex } from '../ir/sha256.js';
import { compileOpticalGrid, opticalScalar, type OpticalSourcePath } from '../core/optical-compile.js';
// @ts-expect-error The same exact geometry utilities are used by DesignSpec and offline compilation.
import { cubicPathData, parsePathData, pathBBox, straightPathDirection } from '../core/path-data.js';
import { padStroke, strokeProjection, type InkBounds, type LineDirection } from '../core/stroke-bounds.js';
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
type Ink = { box: InkBounds; half: number; direction?: LineDirection };
type Master = { weight: number; opsz: number; glyph: DesignSpecGlyph; paths: OpticalSourcePath[]; ink: Map<string, Ink> };

function check(condition: unknown, at: string, message: string): asserts condition {
  if (!condition) throw new DesignSpecError('INVALID_VALUE', at, message);
}

function axis(value: OpticalAxis, at: string): OpticalAxis {
  check(Array.isArray(value) && value.length === 3 && value.every(n => Number.isFinite(n) && n > 0) &&
    value[0] < value[1] && value[1] < value[2], at, 'нужны три возрастающие положительные опоры');
  return [value[0], value[1], value[2]];
}

function masterAt(options: DesignSymbolOptions, variant: IconVariant, weight: number, opsz: number, sourceSize: number): Master {
  const at = `${variant} ${weight}/${opsz}`;
  try {
    const glyph = compileDesignSpec(options.master(Object.freeze({ variant, weight, opsz })), { icon: options.icon, variant, size: sourceSize });
    const ink = new Map<string, Ink>();
    const individual = glyph.parts.map(part => {
      const d = cubicPathData(part.d, span) as string;
      const strokeWidth = part.paint.kind === 'stroke' ? part.paint.strokeWidth * span : undefined;
      const direction = part.paint.kind === 'stroke' && part.paint.linecap === 'butt' ? straightPathDirection(parsePathData(d)) : undefined;
      ink.set(part.id, { box: pathBBox(d) as InkBounds, half: (strokeWidth ?? 0) / 2, direction });
      return { d, fillRule: part.fillRule ?? undefined, strokeWidth, strokeLinecap: part.paint.kind === 'stroke' ? part.paint.linecap : undefined };
    });
    return { weight, opsz, glyph, paths: individual, ink };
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
 * Control points and stroke width interpolate together. Each cell needs one
 * bound on the stroke projection, not four unrelated flat-cap boxes.
 */
function checkInk(grid: readonly Master[], variant: IconVariant): void {
  const margin = (boxes: Iterable<InkBounds>) => {
    let result = Infinity;
    for (const box of boxes) result = Math.min(result, box.minX, box.minY, span - box.maxX, span - box.maxY);
    return result;
  };
  const require = (actual: number, minimum: number, at: string) => {
    if (!Number.isFinite(actual) || actual + 1e-8 < minimum) {
      throw new DesignSpecError('CONSTRAINT_VIOLATION', at, `оптический просвет ${actual.toFixed(5)} < ${minimum.toFixed(5)}`);
    }
  };
  for (const first of [0, 1, 3, 4]) {
    const cell = [first, first + 1, first + 3, first + 4].map(index => grid[index]!);
    const at = `${variant} ${cell[0]!.weight}/${cell[0]!.opsz}–${cell[3]!.weight}/${cell[3]!.opsz}`;
    const bounds = cell.map(() => new Map<string, InkBounds>());
    for (const id of cell[0]!.ink.keys()) {
      const parts = cell.map(item => item.ink.get(id)!);
      const projection = strokeProjection(parts.map(part => part.direction));
      parts.forEach(({ box, half }, index) => bounds[index]!.set(id, padStroke(box, half, projection)));
    }
    require(Math.min(...bounds.map(box => margin(box.values()))), 0, `${at}.canvas`);
    for (const [index, rule] of cell[0]!.glyph.designSpec.negativeSpace.constraints.entries()) {
      const minimum = span * Math.max(...cell.map(item => item.glyph.designSpec.negativeSpace.constraints[index]!.requiredMinimum));
      if (minimum === 0) continue;
      const where = `${at}.negativeSpace[${index}]`;
      if (rule.kind === 'exterior-margin') {
        require(Math.min(...bounds.map(box => margin(rule.participants.slice(0, -1).map(id => box.get(id)!)))), minimum, where);
      } else {
        const boxes = bounds.map(box => [box.get(rule.participants[0]!)!, box.get(rule.participants[1]!)!] as const);
        const gap = (lo: 'minX' | 'minY', hi: 'maxX' | 'maxY') =>
          Math.max(0, Math.min(...boxes.map(([a, b]) => b[lo] - a[hi])), Math.min(...boxes.map(([a, b]) => a[lo] - b[hi])));
        require(Math.hypot(gap('minX', 'maxX'), gap('minY', 'maxY')), minimum, where);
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
  // Only a rectangle with round supports needs trailing corner segments at zero radius.
  const rounded = source.glyph.parts.map((_, i) => grid.some(item => item.glyph.parts[i]!.topologySignature === 'MLALALALAZ'));
  const masters = grid.map(({ weight, opsz, glyph, paths }) => {
    const parts = paths.map((path, i) => rounded[i] && glyph.parts[i]!.topologySignature === 'MLLLZ'
      ? { ...path, d: cubicPathData(glyph.parts[i]!.d, span, true) as string } : path);
    return { weight, opsz, paths: composition.kind === 'compound'
      ? [{ ...parts[0]!, d: parts.map(part => part.d).join(''), fillRule: composition.fillRule }] : parts };
  });
  let paths: readonly OpticalPath[];
  try { paths = compileOpticalGrid({ axes, source: masters[4]!.paths, masters }).paths; }
  catch (error) { throw new DesignSpecError('INVALID_VALUE', variant, error instanceof Error ? error.message : String(error)); }
  // Cutouts define the shared coverage. Within one polarity there is no paint order.
  // States may have different source names and still share authored paint.
  const identity = (geometry: unknown) => sha256Hex(JSON.stringify([variant, axes, geometry]));
  const authored = source.glyph.parts;
  const cutouts = composition.kind === 'mask-subtract' ? composition.subtractPartIds : undefined;
  const layer = cutouts && identity(cutouts.slice().sort().map(id => [id, paths[authored.findIndex(part => part.id === id)]]));
  const compoundPivot = (): readonly [number, number] => {
    const [x, y] = authored[0]!.anchor;
    return grid.every(({ glyph }) => glyph.parts.every(({ anchor, anchorSource }) =>
      anchorSource === 'declared' && anchor[0] === x && anchor[1] === y))
      ? [x * span, y * span] : [12, 12];
  };
  const parts: readonly SymbolPart[] = composition.kind === 'compound'
    ? [{ id: 'shape', key: identity(paths[0]), pathIndex: 0, anchor: compoundPivot() }]
    : authored.map((part, pathIndex): SymbolPart => {
      const anchor = (dim: 0 | 1) => opticalScalar(part.anchor[dim] * span, (w, o) => grid[w * 3 + o]!.glyph.parts[pathIndex]!.anchor[dim] * span);
      const opticalAnchor = [anchor(0), anchor(1)] as const;
      const flatStroke = strokeProjection(grid.map(item => item.ink.get(part.id)!.direction));
      const coverage = designMaskIncludes(composition, part.id) ? layer : undefined;
      return { id: part.id, key: identity([coverage, part.id, paths[pathIndex]]), pathIndex, anchor: [opticalAnchor[0].base, opticalAnchor[1].base],
        ...(opticalAnchor.some(value => value.terms.length) && { opticalAnchor }),
        ...(flatStroke.some(value => value !== 1) && { flatStroke }),
        ...(coverage && { layer: coverage, negative: cutouts!.includes(part.id) }) };
    // Independent overlays paint after the shared coverage, as in the authored SVG.
    }).sort((a, b) => Number(!!b.layer) - Number(!!a.layer));
  const semantic: SymbolVariantSemantics = { paintAtRest: true, parts, effects: compileGestures(options.gestures, variant, parts) };
  return { svg: source.glyph.svg, paths, semantic };
}

/** Build a new symbol from DesignSpec with the same renderer, motion and Lottie path as the catalog. */
export function compileDesignSymbol(options: DesignSymbolOptions): IconSymbol {
  check(options && typeof options.icon === 'string' && stableId.test(options.icon) &&
    typeof options.master === 'function', 'symbol', 'нужны имя и функция авторского мастера');
  const input = options.axes ?? axesDefault;
  const axes: OpticalAxes = { weight: axis(input.weight, 'weight'), opsz: axis(input.opsz, 'opsz') };
  const outline = compileVariant(options, axes, 'outline'), filled = compileVariant(options, axes, 'filled');
  return deepFreeze<IconSymbol>({ id: options.icon, outline: outline.svg, filled: filled.svg,
    data: { version: 1, axes, variants: { outline: { paths: outline.paths }, filled: { paths: filled.paths } } },
    semantics: { variants: { outline: outline.semantic, filled: filled.semantic } } });
}
