import type { IconSymbol, SymbolData, SymbolPart, SymbolSemantics } from '../render/index.js';
import { nativeSymbolSource } from '../core/compose-symbol.js';

export interface ComposeSymbolOptions {
  /** Package of the generated Kotlin file, e.g. "my.app.icons". */
  readonly packageName: string;
  /** Optional Kotlin binding ID (e.g. "client-beacon"), not a change to the symbol identity. */
  readonly name?: string;
}

// Limits of the installed Compose v5 reader. Optics and paint still come from the compiled symbol.
function checkNative(data: SymbolData | undefined, semantics: SymbolSemantics | undefined, name: string) {
  if (data?.version !== 1 || !semantics) throw new TypeError(`${name}: Compose requires a compiled symbol with semantic parts`);
  for (const axis of Object.values(data.axes)) {
    const [min, mid, max] = axis.map(Math.fround);
    if (!(min! < mid! && mid! < max! && Number.isFinite(max))) throw new RangeError(`${name}: Compose requires distinct Float optical supports`);
  }
  function checkPart(part: SymbolPart | undefined, track: string) {
    if (part?.opticalAnchor?.some(axis => axis.terms.length) && !part.pivot) {
      throw new TypeError(`${track}: Compose requires a fixed rotation anchor or a pivot defined by the contour`);
    }
  }
  for (const variant of ['outline', 'filled'] as const) {
    const variants = semantics.variants[variant];
    const label = `${name}/${variant}`;
    // A cap only paints an endpoint, so a fully closed path needs no cap translation.
    if (data.variants[variant].paths.some(path => path.stroke?.linecap === 'butt' && /M[^MZ]*(?:M|$)/.test(path.commands))) {
      throw new TypeError(`${label}: Compose v5 does not support flat stroke caps; use a round stroke or a filled contour`);
    }
    for (const [effect, { duration, tracks }] of Object.entries(variants.effects)) {
      if (!Number.isInteger(duration) || Math.fround(duration) !== duration || duration >= 2 ** 31) {
        throw new RangeError(`${label}/${effect}: Compose requires an exactly representable whole duration in milliseconds`);
      }
      for (const { partId, property, stops } of tracks) {
        const track = `${label}/${effect}/${partId}`;
        if (property === 'rotate' && stops.some(([, angle]) => angle !== 0)) checkPart(variants.parts.find(part => part.id === partId), track);
        if (stops.some(([phase], i) => i > 0 && Math.fround(phase) <= Math.fround(stops[i - 1]![0]))) {
          throw new RangeError(`${track}: Compose requires distinct Float stop times`);
        }
      }
    }
  }
  for (const state of Object.values(semantics.states ?? {})) {
    if (state.data) checkNative(state.data, state.semantics, state.id);
  }
}

/** Generate one Kotlin source file for the existing Compose renderer; no SVG or JS at runtime. */
export function exportCompose(symbol: IconSymbol, { packageName, name }: ComposeSymbolOptions): Readonly<{ file: string; source: string }> {
  if (!packageName) throw new TypeError('Give the Kotlin package name for this symbol');
  checkNative(symbol.data, symbol.semantics, symbol.id);
  const { file, source } = nativeSymbolSource(symbol, undefined, { packageName, exportId: name });
  return { file, source };
}
