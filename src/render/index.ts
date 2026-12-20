import { opticalPathData, sampleOpticalPath,
  type OpticalAxes, type OpticalPath, type OpticalScalar } from './optical-grid.js';
import { resolveIconRequest } from './request.js';
import { renderSymbolParts } from './parts.js';

export type IconVariant = 'outline' | 'filled';
export interface SymbolData {
  readonly version: 1;
  readonly axes: OpticalAxes;
  readonly variants: Readonly<Record<IconVariant, { readonly paths: readonly OpticalPath[] }>>;
}
export interface IconSymbol {
  readonly id: string;
  readonly outline: string;
  readonly filled: string;
  readonly data: SymbolData;
  readonly states?: Readonly<Record<string, IconSymbol>>;
  /** Build-time semantic parts and effects; importing an SVG does not retain these data. */
  readonly semantics?: SymbolSemantics;
}
export interface SymbolPart {
  readonly id: string;
  /** Equal keys prove equal geometry at every optical support. */
  readonly key: string;
  readonly pathIndex: number;
  /** Whole contours of the shared numeric path; omitted means the complete path. */
  readonly contourIndices?: readonly number[];
  readonly geometry?: SymbolPathView;
  readonly pivot?: SymbolPointProjection;
  readonly offsetX?: OpticalScalar;
  readonly anchor: readonly [number, number];
  readonly opticalAnchor?: readonly [OpticalScalar, OpticalScalar];
  readonly draw?: Readonly<{ path: SymbolNumericPath; width: number }>;
  /** Parts whose coverage is painted once share an isolated layer, optionally with subtraction. */
  readonly layer?: string;
  readonly negative?: boolean;
  /** @internal Certified axis padding fractions for an authored flat stroke before rotation. */
  readonly flatStroke?: readonly [number, number];
}
export interface SymbolPointProjection {
  readonly basis: readonly [number, number, number];
  readonly weights: readonly [number, number, number];
}
export interface SymbolNumericPath {
  readonly commands: string;
  readonly coordinates: readonly number[];
}
/** Direct source-point indices or convex combinations; no second optical coordinate table. */
export interface SymbolPathView {
  readonly commands: string;
  readonly basis: readonly [number, number, number];
  readonly points: readonly (number | readonly [number, number, number])[];
}
export interface SymbolTrack {
  readonly partId: string;
  readonly property: 'opacity' | 'x' | 'y' | 'rotate' | 'draw';
  readonly stops: readonly (readonly [number, number])[];
}
export interface SymbolGesture {
  readonly duration: number;
  readonly rest: number;
  readonly parameter?: 'elapsed-hours';
  readonly tracks: readonly SymbolTrack[];
}
export interface SymbolVariantSemantics {
  /** These parts also own the at-rest paint, including strokes and subtractive masks. */
  readonly paintAtRest?: true;
  readonly parts: readonly SymbolPart[];
  readonly effects: Readonly<Record<string, SymbolGesture>>;
}
export interface SymbolSemantics {
  readonly variants: Readonly<Record<IconVariant, SymbolVariantSemantics>>;
  readonly calendar?: CalendarSymbolData;
  /** A state without data refers to the family's own artwork. */
  readonly states?: Readonly<Record<string, Readonly<{ id: string; data?: SymbolData; semantics?: SymbolSemantics }>>>;
}
export interface CalendarSymbolData {
  readonly key: string;
  readonly digits: readonly OpticalPath[];
  readonly spacing: OpticalScalar;
  readonly shells: Readonly<Record<IconVariant, readonly SymbolPart[]>>;
}
export interface RenderIconOptions {
  readonly variant?: IconVariant;
  /** CSS px on web; native receives the already scaled logical size. */
  readonly size?: number;
  readonly weight?: number;
  readonly opsz?: number | 'auto';
  readonly state?: string;
  /** Explicit instant and named IANA zone. Both are required for a dynamic calendar day. */
  readonly date?: Date;
  readonly timeZone?: string;
}

function renderSvg(symbol: IconSymbol, options: RenderIconOptions): string {
  const { selected, data, variant, size, weight, opsz, position, parts } = resolveIconRequest(symbol, options);
  // The source support at its source size returns the existing SVG literal.
  if (selected[variant] && weight === data.axes.weight[1] && opsz === data.axes.opsz[1] && size === data.axes.opsz[1]) return selected[variant];
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor">`;
  const semantic = selected.semantics?.variants[variant];
  const paints = parts ?? (semantic?.paintAtRest ? semantic.parts : undefined);
  if (paints) return `${svg}${renderSymbolParts(data, variant, paints, position)}</svg>`;
  for (const path of data.variants[variant].paths) {
    svg += `<path d="${opticalPathData(path, sampleOpticalPath(path, position))}" fill-rule="${path.fillRule}"/>`;
  }
  return `${svg}</svg>`;
}

/** Pure SVG. Scope masks for inline reuse. */
export function renderIcon(symbol: IconSymbol, options: RenderIconOptions = {}, instanceId?: string): string {
  const svg = renderSvg(symbol, options);
  if (instanceId === undefined) return svg;
  if (typeof instanceId !== 'string' || !instanceId) throw new TypeError('Invalid inline SVG instance ID');
  const scope = Array.from(instanceId, char => char.codePointAt(0)!.toString(16)).join('.');
  // Match only the library's own definitions and references, including source SVGs.
  return svg.replace(/(<mask id="| mask="url\(#)(lab-icons?-)/g, `$1lab-inline-${scope}-$2`);
}
