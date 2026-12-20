import {
  type NegativeSpaceConstraint,
  type NormalizedPoint,
  type RecipeFillPaint,
  type RecipePart,
  type RecipeResult,
  type RecipeStrokePaint,
} from '../ir/recipes.js';
import type { DesignSpecGlyphProvenance, GlyphComposition, GlyphIR, GlyphPart } from '../ir/glyph-types.js';
import { assembleGlyphCompound, assembleGlyphFrame, assembleGlyphLayers } from '../ir/svg-assembly.js';
import { sha256Hex } from '../ir/sha256.js';
// @ts-ignore — существующий zero-IO geometry owner пока JS-only.
import { _canonicalPoint, _deepFreeze, _negativeSpaceConstraint, buildConstructivePrimitive } from '../core/glyph-operators.js';
// @ts-expect-error — существующий zero-IO geometry owner пока JS-only.
import { genSuperellipse, topologySignature as computeTopologySignature } from '../core/anatomy-gen.js';
// @ts-expect-error — существующий exact geometry utility пока JS-only.
import { parsePathData, pathBBox, straightPathDirection } from '../core/path-data.js';
import { padStroke, strokeProjection } from '../core/stroke-bounds.js';

export type DesignSpecErrorCode =
  | 'UNSUPPORTED_VERSION'
  | 'UNKNOWN_FIELD'
  | 'RAW_PATH_FORBIDDEN'
  | 'ARBITRARY_POINTS_FORBIDDEN'
  | 'ANONYMOUS_TRANSFORM_FORBIDDEN'
  | 'DUPLICATE_ID'
  | 'UNKNOWN_REFERENCE'
  | 'ANCHOR_CYCLE'
  | 'INVALID_VALUE'
  | 'UNDERDEFINED_CONSTRAINT'
  | 'CONTRADICTORY_CONSTRAINT'
  | 'UNBOUNDED_RESIDUAL'
  | 'UNSUPPORTED_COMPOSITION'
  | 'CONSTRAINT_VIOLATION';

export class DesignSpecError extends Error {
  readonly code: DesignSpecErrorCode;
  readonly at: string;

  constructor(code: DesignSpecErrorCode, at: string, message: string) {
    super(`DesignSpec ${at}: ${message}`);
    this.name = 'DesignSpecError';
    this.code = code;
    this.at = at;
  }
}

const STABLE_ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const PART_ROLES = [
  'body', 'content', 'ink', 'counter', 'container', 'control', 'detail', 'decorator',
] as const;
const CANVAS_ANCHORS = Object.freeze({
  center: Object.freeze({ x: 0.5, y: 0.5 }),
  north: Object.freeze({ x: 0.5, y: 0 }),
  'north-east': Object.freeze({ x: 1, y: 0 }),
  east: Object.freeze({ x: 1, y: 0.5 }),
  'south-east': Object.freeze({ x: 1, y: 1 }),
  south: Object.freeze({ x: 0.5, y: 1 }),
  'south-west': Object.freeze({ x: 0, y: 1 }),
  west: Object.freeze({ x: 0, y: 0.5 }),
  'north-west': Object.freeze({ x: 0, y: 0 }),
} as const);
const PRIMITIVE_KINDS = ['circle', 'ellipse', 'line', 'arc', 'capsule', 'rect'] as const;
const ANCHOR_KINDS = ['canvas', 'midpoint', 'polar', 'project'] as const;
const COMPOSITION_KINDS = ['layers', 'compound', 'mask-subtract'] as const;
const DECORATOR_KINDS = ['overlay', 'knockout', 'enclosure'] as const;
const NEGATIVE_SPACE_KINDS = ['exterior-margin', 'gap'] as const;
const NEGATIVE_SPACE_MEASUREMENT = {
  'exterior-margin': 'ink-bounds-to-canvas',
  gap: 'axis-aligned-group-bounds-separation',
} as const satisfies Record<(typeof NEGATIVE_SPACE_KINDS)[number], string>;
const NEGATIVE_SPACE_MEASUREMENTS = [
  NEGATIVE_SPACE_MEASUREMENT['exterior-margin'], NEGATIVE_SPACE_MEASUREMENT.gap,
] as const;

/** @internal */
export const deepFreeze = _deepFreeze as <T>(value: T) => T;

export const designSpecContract = deepFreeze({
  schema: 'labpics.design-spec/1',
  version: 1,
  canvas: {
    unit: 'normalized-canvas',
    paintedInkContainment: 'required',
  },
  primitiveKinds: PRIMITIVE_KINDS,
  anchorKinds: ANCHOR_KINDS,
  canvasAnchors: Object.keys(CANVAS_ANCHORS),
  partRoles: PART_ROLES,
  compositionKinds: COMPOSITION_KINDS,
  decoratorKinds: DECORATOR_KINDS,
  negativeSpaceKinds: NEGATIVE_SPACE_KINDS,
  negativeSpaceMeasurements: NEGATIVE_SPACE_MEASUREMENTS,
  residualRecipes: {
    superellipse: {
      continuity: 'C1',
      tangency: 'central-difference-hermite',
      domain: {
        rx: { minExclusive: 0, max: 0.5 },
        ry: { minExclusive: 0, max: 0.5 },
        exponent: { min: 2, max: 8 },
        rotation: { min: -180, max: 180 },
      },
    },
  },
  forbidden: {
    rawPath: ['d', 'path', 'svg', 'pathData'],
    arbitraryPoints: ['points', 'controls', 'controlPoints', 'beziers'],
    anonymousTransforms: [
      'transform', 'transforms', 'offset', 'offsets', 'dx', 'dy', 'translate', 'scale', 'matrix',
    ],
  },
});

type CanvasAnchorName = keyof typeof CANVAS_ANCHORS;
type PartRole = (typeof PART_ROLES)[number];
type DesignNegativeSpaceKind = (typeof NEGATIVE_SPACE_KINDS)[number];

export type DesignAnchor =
  | Readonly<{ id: string; kind: 'canvas'; at: CanvasAnchorName }>
  | Readonly<{ id: string; kind: 'midpoint'; between: readonly [string, string] }>
  | Readonly<{ id: string; kind: 'polar'; from: string; angle: number; distance: number }>
  | Readonly<{ id: string; kind: 'project'; xFrom: string; yFrom: string }>;

export type DesignGeometry =
  | Readonly<{ kind: 'circle'; center: string; radius: number }>
  | Readonly<{ kind: 'ellipse'; center: string; rx: number; ry: number; rotation?: number }>
  | Readonly<{ kind: 'line'; from: string; to: string }>
  | Readonly<{ kind: 'arc'; center: string; radius: number; startAngle: number; endAngle: number; direction: 'cw' | 'ccw' }>
  | Readonly<{ kind: 'capsule'; from: string; to: string; radius: number }>
  | Readonly<{ kind: 'rect'; center: string; width: number; height: number; cornerRadius?: number }>
  | Readonly<{ kind: 'residual'; recipe: 'superellipse'; center: string; rx: number; ry: number; exponent: number; rotation?: number }>;

export type DesignPaint =
  | Readonly<{ kind: 'fill' }>
  | Readonly<{ kind: 'stroke'; width: number; linecap?: 'round' | 'butt' }>;

export interface DesignPart {
  readonly id: string;
  readonly role: PartRole;
  readonly geometry: DesignGeometry;
  readonly paint: DesignPaint;
  /** ID опоры в anchors. */
  readonly anchor?: string;
  readonly morphGroup?: string;
}

export type DesignComposition = GlyphComposition;

export interface DesignDecorator {
  readonly id: string;
  readonly kind: 'overlay' | 'knockout' | 'enclosure';
  readonly partId: string;
  readonly targetPartIds: readonly string[];
}

export interface DesignNegativeSpace {
  readonly id: string;
  readonly kind: DesignNegativeSpaceKind;
  readonly minimum: number;
  readonly participants: readonly string[];
  readonly measurement?: (typeof NEGATIVE_SPACE_MEASUREMENTS)[number];
}

export interface DesignSpec {
  readonly version: 1;
  readonly anchors: readonly DesignAnchor[];
  readonly parts: readonly DesignPart[];
  readonly composition: DesignComposition | Readonly<{
    kind: 'mask-subtract'; subtractPartIds: readonly string[]; basePartIds?: undefined;
  }>;
  readonly decorators: readonly DesignDecorator[];
  readonly negativeSpace: readonly DesignNegativeSpace[];
}

interface ParsedDesignSpec extends DesignSpec {
  readonly composition: DesignComposition;
  readonly negativeSpace: readonly Required<DesignNegativeSpace>[];
}

export interface LoweredDesignSpec extends RecipeResult {
  readonly kind: 'design-spec';
  readonly parts: readonly LoweredDesignPart[];
  readonly composition: DesignComposition;
  readonly decorators: readonly DesignDecorator[];
  readonly anchors: Readonly<Record<string, NormalizedPoint>>;
  readonly specVersion: 1;
}

export interface LoweredDesignPart extends RecipePart {
  readonly anchor?: string;
  readonly morphGroup: string | null;
}

export interface CompileDesignSpecOptions<TIcon extends string = string> {
  readonly icon: TIcon;
  readonly variant?: 'outline' | 'filled';
  /** Размер SVG в px. */
  readonly size?: number;
}

export interface DesignSpecGlyph<TIcon extends string = string> extends GlyphIR<TIcon> {
  readonly provenance: DesignSpecGlyphProvenance;
  readonly designSpec: Readonly<{
    specVersion: 1;
    specSha256: `sha256:${string}`;
    anchors: LoweredDesignSpec['anchors'];
    decorators: LoweredDesignSpec['decorators'];
    negativeSpace: LoweredDesignSpec['negativeSpace'];
    topologyKey: string;
  }>;
}

function fail(code: DesignSpecErrorCode, at: string, message: string): never {
  throw new DesignSpecError(code, at, message);
}

function record(value: unknown, at: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('INVALID_VALUE', at, 'ожидается объект');
  }
  return value as Record<string, unknown>;
}

function classifyUnknownField(key: string, at: string): never {
  if ((designSpecContract.forbidden.rawPath as readonly string[]).includes(key)) {
    fail('RAW_PATH_FORBIDDEN', at, `поле ${key} передаёт raw path`);
  }
  if ((designSpecContract.forbidden.arbitraryPoints as readonly string[]).includes(key)) {
    fail('ARBITRARY_POINTS_FORBIDDEN', at, `поле ${key} передаёт arbitrary point/control payload`);
  }
  if ((designSpecContract.forbidden.anonymousTransforms as readonly string[]).includes(key)) {
    fail('ANONYMOUS_TRANSFORM_FORBIDDEN', at, `поле ${key} передаёт anonymous transform/offset`);
  }
  fail('UNKNOWN_FIELD', at, `неизвестное поле ${key}`);
}

function exact(
  value: unknown,
  at: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  const source = record(value, at);
  const allowed = new Set([...required, ...optional]);
  for (const key of Reflect.ownKeys(source)) {
    if (typeof key !== 'string' || !allowed.has(key)) classifyUnknownField(String(key), at);
  }
  for (const key of required) {
    if (!Object.hasOwn(source, key)) fail('INVALID_VALUE', at, `нет обязательного поля ${key}`);
  }
  return source;
}

function finite(value: unknown, at: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail('INVALID_VALUE', at, 'ожидается конечное число');
  }
  if (value < min || value > max) fail('INVALID_VALUE', at, `значение вне ${min}..${max}`);
  return value;
}

function positive(value: unknown, at: string, max: number): number {
  const parsed = finite(value, at, 0, max);
  if (parsed <= 0) fail('INVALID_VALUE', at, 'значение должно быть > 0');
  return parsed;
}

function stableId(value: unknown, at: string): string {
  if (typeof value !== 'string' || !STABLE_ID.test(value)) fail('INVALID_VALUE', at, 'ожидается stable id');
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], at: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    fail('INVALID_VALUE', at, `ожидается ${allowed.join('|')}`);
  }
  return value as T;
}

function idList(value: unknown, at: string, minimum = 1): string[] {
  const ids = denseList(value, at, minimum).map((item, index) => stableId(item, `${at}[${index}]`));
  if (new Set(ids).size !== ids.length) fail('INVALID_VALUE', at, 'дубликаты id запрещены');
  return ids;
}

function denseList(value: unknown, at: string, minimum = 0): unknown[] {
  if (!Array.isArray(value) || value.length < minimum) {
    fail('INVALID_VALUE', at, `нужен массив минимум из ${minimum} элементов`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (key === 'length') continue;
    const index = typeof key === 'string' ? Number(key) : NaN;
    if (!Number.isInteger(index) || index < 0 || index >= value.length || String(index) !== key) {
      classifyUnknownField(String(key), at);
    }
  }
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) fail('INVALID_VALUE', `${at}[${index}]`, 'разреженный массив запрещён');
  }
  return value;
}

function parseAnchor(value: unknown, index: number): DesignAnchor {
  const at = `anchors[${index}]`;
  const base = record(value, at);
  const id = stableId(base.id, `${at}.id`);
  const kind = oneOf(base.kind, ANCHOR_KINDS, `${at}.kind`);
  if (kind === 'canvas') {
    const source = exact(value, at, ['id', 'kind', 'at']);
    return { id, kind, at: oneOf(source.at, Object.keys(CANVAS_ANCHORS) as CanvasAnchorName[], `${at}.at`) };
  }
  if (kind === 'midpoint') {
    const source = exact(value, at, ['id', 'kind', 'between']);
    const between = denseList(source.between, `${at}.between`, 2);
    if (between.length !== 2) {
      fail('INVALID_VALUE', `${at}.between`, 'нужны ровно два named anchors');
    }
    return {
      id,
      kind,
      between: [
        stableId(between[0], `${at}.between[0]`),
        stableId(between[1], `${at}.between[1]`),
      ],
    };
  }
  if (kind === 'polar') {
    const source = exact(value, at, ['id', 'kind', 'from', 'angle', 'distance']);
    return {
      id,
      kind,
      from: stableId(source.from, `${at}.from`),
      angle: finite(source.angle, `${at}.angle`, -360, 360),
      distance: positive(source.distance, `${at}.distance`, 1),
    };
  }
  const source = exact(value, at, ['id', 'kind', 'xFrom', 'yFrom']);
  return {
    id,
    kind,
    xFrom: stableId(source.xFrom, `${at}.xFrom`),
    yFrom: stableId(source.yFrom, `${at}.yFrom`),
  };
}

function anchorDependencies(anchor: DesignAnchor): readonly string[] {
  if (anchor.kind === 'canvas') return [];
  if (anchor.kind === 'midpoint') return anchor.between;
  if (anchor.kind === 'polar') return [anchor.from];
  return [anchor.xFrom, anchor.yFrom];
}

function validateAnchorGraph(anchors: readonly DesignAnchor[]): void {
  const byId = new Map(anchors.map((anchor) => [anchor.id, anchor]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) fail('ANCHOR_CYCLE', `anchors.${id}`, 'циклическая relation');
    const anchor = byId.get(id);
    if (!anchor) fail('UNKNOWN_REFERENCE', `anchors.${id}`, `неизвестный anchor ${id}`);
    visiting.add(id);
    for (const dependency of anchorDependencies(anchor)) {
      if (!byId.has(dependency)) fail('UNKNOWN_REFERENCE', `anchors.${id}`, `неизвестный anchor ${dependency}`);
      visit(dependency);
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const anchor of anchors) visit(anchor.id);
}

function parseGeometry(value: unknown, at: string): DesignGeometry {
  const base = record(value, at);
  for (const key of Object.keys(base)) {
    const forbidden = [
      ...designSpecContract.forbidden.rawPath,
      ...designSpecContract.forbidden.arbitraryPoints,
      ...designSpecContract.forbidden.anonymousTransforms,
    ];
    if ((forbidden as readonly string[]).includes(key)) classifyUnknownField(key, at);
  }
  const kind = oneOf(base.kind, [...PRIMITIVE_KINDS, 'residual'] as const, `${at}.kind`);
  if (kind === 'circle') {
    const source = exact(value, at, ['kind', 'center', 'radius']);
    return {
      kind,
      center: stableId(source.center, `${at}.center`),
      radius: positive(source.radius, `${at}.radius`, 0.5),
    };
  }
  if (kind === 'ellipse') {
    const source = exact(value, at, ['kind', 'center', 'rx', 'ry'], ['rotation']);
    return {
      kind,
      center: stableId(source.center, `${at}.center`),
      rx: positive(source.rx, `${at}.rx`, 0.5),
      ry: positive(source.ry, `${at}.ry`, 0.5),
      rotation: finite(source.rotation === undefined ? 0 : source.rotation, `${at}.rotation`, -180, 180),
    };
  }
  if (kind === 'line') {
    const source = exact(value, at, ['kind', 'from', 'to']);
    return {
      kind,
      from: stableId(source.from, `${at}.from`),
      to: stableId(source.to, `${at}.to`),
    };
  }
  if (kind === 'arc') {
    const source = exact(value, at, [
      'kind', 'center', 'radius', 'startAngle', 'endAngle', 'direction',
    ]);
    return {
      kind,
      center: stableId(source.center, `${at}.center`),
      radius: positive(source.radius, `${at}.radius`, 0.5),
      startAngle: finite(source.startAngle, `${at}.startAngle`, -360, 360),
      endAngle: finite(source.endAngle, `${at}.endAngle`, -360, 360),
      direction: oneOf(source.direction, ['cw', 'ccw'] as const, `${at}.direction`),
    };
  }
  return parseGeometryTail(kind, value, at);
}

function parseGeometryTail(
  kind: 'capsule' | 'rect' | 'residual',
  value: unknown,
  at: string,
): DesignGeometry {
  if (kind === 'capsule') {
    const source = exact(value, at, ['kind', 'from', 'to', 'radius']);
    return {
      kind,
      from: stableId(source.from, `${at}.from`),
      to: stableId(source.to, `${at}.to`),
      radius: positive(source.radius, `${at}.radius`, 0.5),
    };
  }
  if (kind === 'rect') {
    const source = exact(value, at, ['kind', 'center', 'width', 'height'], ['cornerRadius']);
    const width = positive(source.width, `${at}.width`, 1);
    const height = positive(source.height, `${at}.height`, 1);
    return {
      kind,
      center: stableId(source.center, `${at}.center`),
      width,
      height,
      cornerRadius: finite(
        source.cornerRadius === undefined ? 0 : source.cornerRadius,
        `${at}.cornerRadius`,
        0,
        Math.min(width, height) / 2,
      ),
    };
  }

  const source = exact(
    value,
    at,
    ['kind', 'recipe', 'center', 'rx', 'ry', 'exponent'],
    ['rotation'],
  );
  if (source.recipe !== 'superellipse') {
    fail('UNBOUNDED_RESIDUAL', `${at}.recipe`, 'residual recipe не зарегистрирован');
  }
  const domain = designSpecContract.residualRecipes.superellipse.domain;
  const bounded = (raw: unknown, name: string, min: number, max: number, exclusiveMin = false) => {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      fail('UNBOUNDED_RESIDUAL', name, 'residual parameter обязан быть конечным числом');
    }
    if (raw < min || raw > max || (exclusiveMin && raw === min)) {
      fail('UNBOUNDED_RESIDUAL', name, `residual parameter вне ${exclusiveMin ? '(' : '['}${min},${max}]`);
    }
    return raw;
  };
  return {
    kind,
    recipe: 'superellipse',
    center: stableId(source.center, `${at}.center`),
    rx: bounded(source.rx, `${at}.rx`, 0, domain.rx.max, true),
    ry: bounded(source.ry, `${at}.ry`, 0, domain.ry.max, true),
    exponent: bounded(source.exponent, `${at}.exponent`, domain.exponent.min, domain.exponent.max),
    rotation: bounded(source.rotation === undefined ? 0 : source.rotation, `${at}.rotation`, domain.rotation.min, domain.rotation.max),
  };
}

function parsePaint(value: unknown, at: string): DesignPaint {
  const base = record(value, at);
  const kind = oneOf(base.kind, ['fill', 'stroke'] as const, `${at}.kind`);
  if (kind === 'fill') {
    exact(value, at, ['kind']);
    return { kind };
  }
  const source = exact(value, at, ['kind', 'width'], ['linecap']);
  return {
    kind,
    width: positive(source.width, `${at}.width`, 0.5),
    linecap: oneOf(source.linecap === undefined ? 'round' : source.linecap, ['round', 'butt'] as const, `${at}.linecap`),
  };
}

function geometryAnchorReferences(geometry: DesignGeometry): readonly string[] {
  if (geometry.kind === 'line' || geometry.kind === 'capsule') return [geometry.from, geometry.to];
  return [geometry.center];
}

function parsePart(value: unknown, index: number): DesignPart {
  const at = `parts[${index}]`;
  const source = exact(value, at, ['id', 'role', 'geometry', 'paint'], ['morphGroup', 'anchor']);
  const geometry = parseGeometry(source.geometry, `${at}.geometry`);
  const paint = parsePaint(source.paint, `${at}.paint`);
  if ((geometry.kind === 'line' || geometry.kind === 'arc') && paint.kind !== 'stroke') {
    fail('INVALID_VALUE', `${at}.paint`, `${geometry.kind} допускает только stroke`);
  }
  const parsed: DesignPart = {
    id: stableId(source.id, `${at}.id`),
    role: oneOf(source.role, PART_ROLES, `${at}.role`),
    geometry,
    paint,
    ...(source.anchor === undefined ? {} : { anchor: stableId(source.anchor, `${at}.anchor`) }),
  };
  if (source.morphGroup !== undefined) {
    return { ...parsed, morphGroup: stableId(source.morphGroup, `${at}.morphGroup`) };
  }
  return parsed;
}

function parseComposition(value: unknown, parts: readonly DesignPart[]): DesignComposition {
  const base = record(value, 'composition');
  const kind = oneOf(base.kind, COMPOSITION_KINDS, 'composition.kind');
  if (kind === 'layers') {
    exact(value, 'composition', ['kind']);
    return { kind };
  }
  if (kind === 'compound') {
    const source = exact(value, 'composition', ['kind', 'fillRule']);
    return {
      kind,
      fillRule: oneOf(source.fillRule, ['nonzero', 'evenodd'] as const, 'composition.fillRule'),
    };
  }
  const source = exact(value, 'composition', ['kind', 'subtractPartIds'], ['basePartIds']);
  const subtractPartIds = idList(source.subtractPartIds, 'composition.subtractPartIds');
  const declaredBase = Object.hasOwn(source, 'basePartIds') ? source.basePartIds : undefined;
  return {
    kind,
    basePartIds: declaredBase === undefined
      ? parts.filter(({ id }) => !subtractPartIds.includes(id)).map(({ id }) => id)
      : idList(declaredBase, 'composition.basePartIds'),
    subtractPartIds,
  };
}

function parseDecorator(value: unknown, index: number): DesignDecorator {
  const at = `decorators[${index}]`;
  const source = exact(value, at, ['id', 'kind', 'partId', 'targetPartIds']);
  return {
    id: stableId(source.id, `${at}.id`),
    kind: oneOf(source.kind, DECORATOR_KINDS, `${at}.kind`),
    partId: stableId(source.partId, `${at}.partId`),
    targetPartIds: idList(source.targetPartIds, `${at}.targetPartIds`),
  };
}

function parseNegativeSpace(value: unknown, index: number): Required<DesignNegativeSpace> {
  const at = `negativeSpace[${index}]`;
  const source = exact(value, at, ['id', 'kind', 'minimum', 'participants'], ['measurement']);
  const kind = oneOf(source.kind, NEGATIVE_SPACE_KINDS, `${at}.kind`);
  const measurement = NEGATIVE_SPACE_MEASUREMENT[kind];
  const declared = Object.hasOwn(source, 'measurement') ? source.measurement : undefined;
  if (declared !== undefined && oneOf(declared, NEGATIVE_SPACE_MEASUREMENTS, `${at}.measurement`) !== measurement) {
    fail(
      'CONTRADICTORY_CONSTRAINT',
      `${at}.measurement`,
      `kind=${kind} требует measurement=${measurement}`,
    );
  }
  const participants = idList(source.participants, `${at}.participants`);
  if (kind === 'gap' && participants.length !== 2) {
    fail('UNDERDEFINED_CONSTRAINT', `${at}.participants`, 'bbox separation требует ровно двух participants');
  }
  return {
    id: stableId(source.id, `${at}.id`),
    kind,
    minimum: finite(source.minimum, `${at}.minimum`, 0, 0.5),
    participants,
    measurement,
  };
}

function assertUniqueIds(values: readonly { id: string }[], at: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value.id)) fail('DUPLICATE_ID', at, `повторяется id ${value.id}`);
    seen.add(value.id);
  }
}

function assertConstraintUniqueness(constraints: readonly DesignNegativeSpace[]): void {
  const seen = new Map<string, string>();
  for (const constraint of constraints) {
    const key = `${constraint.kind}|${[...constraint.participants].sort().join(',')}`;
    const previous = seen.get(key);
    if (previous) {
      fail(
        'CONTRADICTORY_CONSTRAINT',
        `negativeSpace.${constraint.id}`,
        `constraint дублирует ${previous} для тех же participants`,
      );
    }
    seen.set(key, constraint.id);
  }
}

function assertReferences(spec: Omit<ParsedDesignSpec, 'version'>): void {
  const anchorIds = new Set(spec.anchors.map(({ id }) => id));
  const partIds = new Set(spec.parts.map(({ id }) => id));
  const partsById = new Map(spec.parts.map((part) => [part.id, part]));
  for (const part of spec.parts) {
    if (part.anchor !== undefined && !anchorIds.has(part.anchor)) {
      fail('UNKNOWN_REFERENCE', `parts.${part.id}.anchor`, `неизвестный anchor ${part.anchor}`);
    }
    for (const anchorId of geometryAnchorReferences(part.geometry)) {
      if (!anchorIds.has(anchorId)) {
        fail('UNKNOWN_REFERENCE', `parts.${part.id}.geometry`, `неизвестный anchor ${anchorId}`);
      }
    }
  }
  const requirePart = (id: string, at: string) => {
    if (!partIds.has(id)) fail('UNKNOWN_REFERENCE', at, `неизвестный part ${id}`);
  };
  const mask = spec.composition.kind === 'mask-subtract' ? spec.composition : undefined;
  const base = mask && new Set(mask.basePartIds), subtract = mask && new Set(mask.subtractPartIds);
  if (base && subtract) {
    for (const id of base) {
      requirePart(id, 'composition.basePartIds');
      if (subtract.has(id)) fail('CONTRADICTORY_CONSTRAINT', 'composition', `part одновременно base и subtract: ${id}`);
    }
    for (const id of subtract) requirePart(id, 'composition.subtractPartIds');
    if (!base.size) fail('INVALID_VALUE', 'composition.basePartIds', 'маске нужна хотя бы одна видимая часть');
    for (const id of partIds) {
      if (!base.has(id) && !subtract.has(id) &&
          !spec.decorators.some(decorator => decorator.kind === 'overlay' && decorator.partId === id)) {
        fail('UNDERDEFINED_CONSTRAINT', 'composition', `часть ${id} должна входить в маску или быть явным overlay`);
      }
    }
  }
  for (const decorator of spec.decorators) {
    requirePart(decorator.partId, `decorators.${decorator.id}.partId`);
    for (const id of decorator.targetPartIds) requirePart(id, `decorators.${decorator.id}.targetPartIds`);
    if (decorator.targetPartIds.includes(decorator.partId)) {
      fail(
        'CONTRADICTORY_CONSTRAINT',
        `decorators.${decorator.id}`,
        'decorator не может одновременно быть собственной целью',
      );
    }
    if (decorator.kind !== 'overlay' && partsById.get(decorator.partId)?.role !== 'decorator') {
      fail(
        'CONTRADICTORY_CONSTRAINT',
        `decorators.${decorator.id}.partId`,
        'knockout и enclosure требуют semantic role=decorator',
      );
    }
    if (base && subtract) {
      const partIsSubtract = subtract.has(decorator.partId);
      if (decorator.kind === 'knockout' ? !partIsSubtract :
          partIsSubtract || decorator.kind !== 'overlay' && !base.has(decorator.partId)) {
        fail(
          'CONTRADICTORY_CONSTRAINT',
          `decorators.${decorator.id}`,
          `${decorator.kind} противоречит mask-subtract classification`,
        );
      }
      const invalidTargets = decorator.targetPartIds.filter((id) => !base.has(id));
      if (invalidTargets.length > 0) {
        fail(
          'CONTRADICTORY_CONSTRAINT',
          `decorators.${decorator.id}.targetPartIds`,
          `decorator target обязан быть положительной base-частью: ${invalidTargets.join(',')}`,
        );
      }
    } else if (decorator.kind === 'knockout') {
      fail(
        'CONTRADICTORY_CONSTRAINT',
        `decorators.${decorator.id}`,
        'knockout требует явной mask-subtract composition',
      );
    }
  }
  for (const constraint of spec.negativeSpace) {
    for (const id of constraint.participants) requirePart(id, `negativeSpace.${constraint.id}.participants`);
  }
}

export function parseDesignSpec(value: unknown): ParsedDesignSpec {
  const root = exact(value, 'root', [
    'version', 'anchors', 'parts', 'composition', 'decorators', 'negativeSpace',
  ]);
  if (root.version !== 1) fail('UNSUPPORTED_VERSION', 'version', 'поддерживается только version=1');
  const anchors = denseList(root.anchors, 'anchors', 1).map(parseAnchor);
  const parts = denseList(root.parts, 'parts', 1).map(parsePart);
  const composition = parseComposition(root.composition, parts);
  const decorators = denseList(root.decorators, 'decorators').map(parseDecorator);
  const negativeSpace = denseList(root.negativeSpace, 'negativeSpace').map(parseNegativeSpace);
  assertUniqueIds(anchors, 'anchors');
  assertUniqueIds(parts, 'parts');
  assertUniqueIds(decorators, 'decorators');
  assertUniqueIds(negativeSpace, 'negativeSpace');
  validateAnchorGraph(anchors);
  const parsed = { anchors, parts, composition, decorators, negativeSpace };
  assertReferences(parsed);
  assertConstraintUniqueness(negativeSpace);
  return deepFreeze({ version: 1, ...parsed });
}

function resolveAnchors(anchors: readonly DesignAnchor[]): Readonly<Record<string, NormalizedPoint>> {
  const byId = new Map(anchors.map((anchor) => [anchor.id, anchor]));
  const resolved = new Map<string, NormalizedPoint>();
  const resolveAnchor = (id: string): NormalizedPoint => {
    const cached = resolved.get(id);
    if (cached) return cached;
    const anchor = byId.get(id);
    if (!anchor) fail('UNKNOWN_REFERENCE', `anchors.${id}`, `неизвестный anchor ${id}`);
    let point: NormalizedPoint;
    if (anchor.kind === 'canvas') {
      point = { ...CANVAS_ANCHORS[anchor.at] };
    } else if (anchor.kind === 'midpoint') {
      const first = resolveAnchor(anchor.between[0]);
      const second = resolveAnchor(anchor.between[1]);
      point = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
    } else if (anchor.kind === 'polar') {
      const origin = resolveAnchor(anchor.from);
      const radians = anchor.angle * Math.PI / 180;
      point = {
        x: origin.x + Math.cos(radians) * anchor.distance,
        y: origin.y + Math.sin(radians) * anchor.distance,
      };
    } else {
      point = { x: resolveAnchor(anchor.xFrom).x, y: resolveAnchor(anchor.yFrom).y };
    }
    if (
      !Number.isFinite(point.x) || !Number.isFinite(point.y)
      || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1
    ) {
      fail('INVALID_VALUE', `anchors.${id}`, 'relation вывела anchor за normalized canvas');
    }
    const canonical = Object.freeze(_canonicalPoint(point) as NormalizedPoint);
    resolved.set(id, canonical);
    return canonical;
  };
  for (const anchor of anchors) resolveAnchor(anchor.id);
  return deepFreeze(Object.fromEntries(anchors.map(({ id }) => [id, resolved.get(id)!])));
}

function lowerGeometry(
  geometry: DesignGeometry,
  anchors: Readonly<Record<string, NormalizedPoint>>,
) {
  const anchor = (id: string): NormalizedPoint => {
    const value = anchors[id];
    if (!value) fail('UNKNOWN_REFERENCE', `anchors.${id}`, `неизвестный anchor ${id}`);
    return value;
  };
  if (geometry.kind === 'residual') {
    const center = anchor(geometry.center);
    const d = genSuperellipse(
      center.x,
      center.y,
      geometry.rx,
      geometry.ry,
      geometry.exponent,
      geometry.rotation,
      false,
    );
    return {
      recipe: 'superellipse' as const,
      geometry: { kind: 'path' as const, d },
      bbox: pathBBox(d) as RecipePart['bbox'],
      topologySignature: computeTopologySignature(d) as string,
    };
  }
  if (geometry.kind === 'line' || geometry.kind === 'capsule') {
    return buildConstructivePrimitive({
      ...geometry,
      from: anchor(geometry.from),
      to: anchor(geometry.to),
    });
  }
  return buildConstructivePrimitive({ ...geometry, center: anchor(geometry.center) });
}

function lowerPaint(paint: DesignPaint): RecipeFillPaint | RecipeStrokePaint {
  if (paint.kind === 'fill') return Object.freeze({ kind: 'fill', fill: 'currentColor' });
  return Object.freeze({
    kind: 'stroke',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: paint.width,
    linecap: paint.linecap ?? 'round',
    linejoin: 'round',
  });
}

function assertPaintedInkInsideCanvas(bbox: RecipePart['bbox'], partId: string): void {
  const measured = Math.min(bbox.minX, bbox.minY, 1 - bbox.maxX, 1 - bbox.maxY);
  try {
    _negativeSpaceConstraint({
      kind: 'exterior-margin',
      requiredMinimum: 0,
      measured,
      measurementMethod: NEGATIVE_SPACE_MEASUREMENT['exterior-margin'],
      participants: [partId, 'canvas'],
      name: `${partId}.canvas-containment`,
    });
  } catch (error) {
    fail('CONSTRAINT_VIOLATION', `parts.${partId}.paint`, String(error));
  }
}

function unionBounds(bounds: readonly RecipePart['bbox'][]): RecipePart['bbox'] {
  return {
    minX: Math.min(...bounds.map(({ minX }) => minX)),
    minY: Math.min(...bounds.map(({ minY }) => minY)),
    maxX: Math.max(...bounds.map(({ maxX }) => maxX)),
    maxY: Math.max(...bounds.map(({ maxY }) => maxY)),
  };
}

function boundsSeparation(first: RecipePart['bbox'], second: RecipePart['bbox']): number {
  const dx = Math.max(0, first.minX - second.maxX, second.minX - first.maxX);
  const dy = Math.max(0, first.minY - second.maxY, second.minY - first.maxY);
  return Math.hypot(dx, dy);
}

function lowerNegativeSpace(
  constraint: Required<DesignNegativeSpace>,
  parts: ReadonlyMap<string, RecipePart>,
): NegativeSpaceConstraint {
  const participantBounds = constraint.participants.map((id) => {
    const part = parts.get(id);
    if (!part) fail('UNKNOWN_REFERENCE', `negativeSpace.${constraint.id}`, `неизвестный part ${id}`);
    return part.bbox;
  });
  const exterior = constraint.kind === 'exterior-margin';
  let measured: number;
  if (exterior) {
    const bounds = unionBounds(participantBounds);
    measured = Math.min(bounds.minX, bounds.minY, 1 - bounds.maxX, 1 - bounds.maxY);
  } else {
    const first = participantBounds[0];
    const second = participantBounds[1];
    if (!first || !second) {
      fail('UNDERDEFINED_CONSTRAINT', `negativeSpace.${constraint.id}`, 'gap требует два bounds');
    }
    measured = boundsSeparation(first, second);
  }
  try {
    const proofParticipants = exterior ? [...constraint.participants, 'canvas'] : [...constraint.participants];
    return deepFreeze(_negativeSpaceConstraint({
      kind: constraint.kind,
      requiredMinimum: constraint.minimum,
      measured,
      measurementMethod: constraint.measurement,
      participants: proofParticipants,
      name: constraint.id,
    }));
  } catch (error) {
    if (error instanceof DesignSpecError) throw error;
    fail('CONSTRAINT_VIOLATION', `negativeSpace.${constraint.id}`, String(error));
  }
}

export function lowerDesignSpec(value: unknown): LoweredDesignSpec {
  return lowerParsedDesignSpec(parseDesignSpec(value));
}

function lowerParsedDesignSpec(spec: ParsedDesignSpec): LoweredDesignSpec {
  const brush = spec.parts[0]!.paint;
  if (spec.composition.kind === 'compound' && spec.parts.some(({ paint }) => brush.kind === 'fill'
    ? paint.kind !== 'fill'
    : paint.kind !== 'stroke' || paint.width !== brush.width || paint.linecap !== 'round')) {
    fail('UNSUPPORTED_COMPOSITION', 'composition', 'compound требует одну заливку или одинаковые круглые штрихи');
  }
  const anchors = resolveAnchors(spec.anchors);
  const parts = spec.parts.map((part): LoweredDesignPart => {
    let lowered: ReturnType<typeof lowerGeometry>;
    try {
      lowered = lowerGeometry(part.geometry, anchors);
    } catch (error) {
      if (error instanceof DesignSpecError) throw error;
      fail('INVALID_VALUE', `parts.${part.id}.geometry`, String(error));
    }
    // Проверяем реальный сериализованный контур: положительный residual radius
    // может округлиться до точки и больше не выражать объявленную фигуру.
    const serializedBounds = pathBBox(lowered.geometry.d) as RecipePart['bbox'];
    const width = serializedBounds.maxX - serializedBounds.minX;
    const height = serializedBounds.maxY - serializedBounds.minY;
    const open = part.geometry.kind === 'line' || part.geometry.kind === 'arc';
    const segments = parsePathData(lowered.geometry.d) as { cmd: string; rx?: number; ry?: number }[];
    const zeroArc = segments.some(({ cmd, rx, ry }) => cmd === 'A' && (rx === 0 || ry === 0));
    if (!Number.isFinite(width) || !Number.isFinite(height)
      || zeroArc || (open ? width <= 0 && height <= 0 : width <= 0 || height <= 0)) {
      fail('INVALID_VALUE', `parts.${part.id}.geometry`, 'сериализация выродила объявленную геометрию');
    }
    const paint = lowerPaint(part.paint);
    const direction = paint.kind === 'stroke' && paint.linecap === 'butt' ? straightPathDirection(segments) : undefined;
    const bbox = paint.kind === 'stroke'
      ? padStroke(lowered.bbox, paint.strokeWidth / 2, strokeProjection([direction])) : lowered.bbox;
    assertPaintedInkInsideCanvas(bbox, part.id);
    return deepFreeze({
      id: part.id,
      role: part.role,
      geometry: lowered.geometry,
      paint,
      bbox,
      topologySignature: lowered.topologySignature,
      morphGroup: part.morphGroup ?? null,
      ...(part.anchor === undefined ? {} : { anchor: part.anchor }),
    });
  });
  const byId = new Map(parts.map((part) => [part.id, part]));
  const negativeSpace = Object.freeze({
    constraints: Object.freeze(
      spec.negativeSpace.map((constraint) => lowerNegativeSpace(constraint, byId)),
    ),
  });
  return deepFreeze({
    kind: 'design-spec',
    canvas: { x: 0, y: 0, width: 1, height: 1 },
    parts,
    negativeSpace,
    topologyKey: `design-spec:${parts.map(({ id, topologySignature }) => `${id}:${topologySignature}`).join('|')}`,
    composition: spec.composition,
    decorators: spec.decorators,
    anchors,
    specVersion: 1,
  });
}

function canonicalSpecJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalSpecJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    return `{${Object.keys(source).sort().map((key) => (
      `${JSON.stringify(key)}:${canonicalSpecJson(source[key])}`
    )).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** @internal The symbol and SVG projections use the same coverage split. */
export function designMaskIncludes(composition: DesignComposition, id: string): boolean {
  return composition.kind === 'mask-subtract' &&
    (composition.basePartIds.includes(id) || composition.subtractPartIds.includes(id));
}

/** A DesignSpec owns the coverage of its unit canvas, not two copies of its paint. */
function assembleDesignSpecSvg(parts: readonly GlyphPart[], composition: GlyphComposition, size: number, digest: string): string {
  const [opening, closing] = assembleGlyphFrame([0, 0, 1, 1], [size, size]);
  if (composition.kind === 'layers') return opening + assembleGlyphLayers(parts) + closing;
  if (composition.kind === 'compound') {
    const first = parts[0]!;
    return opening + (first.paint.kind === 'stroke'
      ? assembleGlyphLayers([{ ...first, id: 'shape', d: parts.map(({ d }) => d).join(''), fillRule: composition.fillRule }])
      : assembleGlyphCompound(parts, composition.fillRule)) + closing;
  }
  const byId = new Map(parts.map(part => [part.id, part]));
  const paint = (ids: readonly string[], color: string) =>
    assembleGlyphLayers(ids.map(id => byId.get(id)!)).replaceAll('currentColor', color);
  const frame = 'x="0" y="0" width="1" height="1"', mask = `lab-icons-design-${digest.slice(7)}`;
  return `${opening}<defs><mask id="${mask}" maskUnits="userSpaceOnUse" ${frame} mask-type="luminance">` +
    `<rect ${frame} fill="#000"/>${paint(composition.basePartIds, '#fff')}${paint(composition.subtractPartIds, '#000')}` +
    `</mask></defs><rect ${frame} mask="url(#${mask})"/>` +
    assembleGlyphLayers(parts.filter(({ id }) => !designMaskIncludes(composition, id))) + closing;
}


/** DesignSpec → GlyphIR. */
export function compileDesignSpec<TIcon extends string>(
  value: unknown,
  options: CompileDesignSpecOptions<TIcon>,
): DesignSpecGlyph<TIcon> {
  const source = exact(options, 'options', ['icon'], ['variant', 'size']);
  const icon = stableId(source.icon, 'options.icon') as TIcon;
  const variant = !Object.hasOwn(source, 'variant') || source.variant === undefined
    ? 'outline'
    : oneOf(source.variant, ['outline', 'filled'] as const, 'options.variant');
  const size = !Object.hasOwn(source, 'size') || source.size === undefined
    ? 24
    : positive(source.size, 'options.size', Number.MAX_VALUE);
  const spec = parseDesignSpec(value);
  const lowered = lowerParsedDesignSpec(spec);
  const specSha256 = `sha256:${sha256Hex(canonicalSpecJson(spec))}` as const;
  const parts: readonly GlyphPart[] = Object.freeze(lowered.parts.map((part, zIndex): GlyphPart => {
    const declaredAnchor = part.anchor === undefined ? undefined : lowered.anchors[part.anchor]!;
    const bbox = declaredAnchor ? undefined : pathBBox(part.geometry.d) as RecipePart['bbox'];
    return deepFreeze({
      id: part.id,
      role: spec.parts[zIndex]!.role,
      zIndex,
      d: part.geometry.d,
      fillRule: lowered.composition.kind === 'compound' ? null : 'nonzero',
      paint: part.paint,
      anchor: declaredAnchor
        ? [declaredAnchor.x, declaredAnchor.y] as const
        : [(bbox!.minX + bbox!.maxX) / 2, (bbox!.minY + bbox!.maxY) / 2] as const,
      anchorSource: declaredAnchor ? 'declared' : 'geometry-bbox-center',
      topologySignature: part.topologySignature,
      morphGroup: part.morphGroup,
      provenance: { kind: 'recipe', identity: 'declared', recipe: 'design-spec/1' },
    });
  }));
  const viewBox = [0, 0, 1, 1] as const;
  return deepFreeze({
    icon,
    variant,
    viewBox,
    parts,
    d: parts.map(({ d }) => d).join(''),
    svg: assembleDesignSpecSvg(parts, lowered.composition, size, specSha256),
    composition: lowered.composition,
    provenance: { kind: 'design-spec', specVersion: 1, specSha256, state: 'candidate' },
    designSpec: {
      specVersion: 1,
      specSha256,
      anchors: lowered.anchors,
      decorators: lowered.decorators,
      negativeSpace: lowered.negativeSpace,
      topologyKey: lowered.topologyKey!,
    },
  });
}
