import type { IconSymbol, RenderIconOptions, SymbolGesture, SymbolTrack, SymbolVariantSemantics } from '../render/index.js';
import { resolveSymbolPose, symbolGeometryTransition, type PreparedSymbolPart } from '../render/pose.js';
import { opticalPathData } from '../render/optical-grid.js';
import type { SymbolMotionRuntime, SymbolPlayback } from './execution.js';
import { sampleSymbolTrack as sample, sampleSymbolTransition, sampleSymbolEffectValue,
  symbolCoverageAlpha, symbolRest as rest, symbolPoseChannels as poseChannels } from './symbol-sampler.js';

export interface IconTransitionOptions {
  readonly duration?: number;
  readonly reducedMotion?: boolean;
}
export interface IconEffectOptions extends IconTransitionOptions {
  /** Explicit endpoints continue; omission replays a gesture or advances elapsed time by one hour. */
  readonly to?: number;
}
export interface MountedIcon {
  readonly element: SVGSVGElement;
  readonly state: string | undefined;
  set(options: RenderIconOptions, transition?: IconTransitionOptions): SymbolPlayback;
  setState(state: string, transition?: IconTransitionOptions): SymbolPlayback;
  setDate(date: Date, timeZone: string, transition?: IconTransitionOptions): SymbolPlayback;
  effect(name: string, options?: IconEffectOptions): SymbolPlayback;
  /** Stops all controls and removes the mounted SVG. Idempotent. */
  dispose(): void;
}
type Layer = { paint: SVGRectElement; mask: SVGMaskElement; parts: Set<Paint>; alpha: number };
type Paint = { element: SVGPathElement; geometry: PreparedSymbolPart; alpha: number; opacity: number; x: number; y: number; rotate: number; draw: number; layer?: Layer; guide?: SVGPathElement; mask?: SVGMaskElement; reset?: Set<keyof typeof rest> | undefined };
const ns = 'http://www.w3.org/2000/svg';
// Independently bundled clients can mount masks in the same document.
let maskNamespace: string | undefined, nextMask = 0;

function coverageFrame(element: SVGElement) {
  element.setAttribute('x', '-24'); element.setAttribute('y', '-24');
  element.setAttribute('width', '72'); element.setAttribute('height', '72');
}

function coverageMask(document: Document) {
  maskNamespace ??= crypto.getRandomValues(new Uint32Array(2)).join('-');
  const mask = document.createElementNS(ns, 'mask'); mask.id = `lab-icon-${maskNamespace}-${++nextMask}`;
  mask.setAttribute('maskUnits', 'userSpaceOnUse'); coverageFrame(mask);
  return mask;
}

/** No SVG parser, geometry inference, clock or subscriptions on a static mount. */
export function mountSymbol(runtime: SymbolMotionRuntime, root: Element, symbol: IconSymbol,
  initial: RenderIconOptions = {}): MountedIcon {
  const document = root.ownerDocument;
  const element = document.createElementNS(ns, 'svg');
  element.setAttribute('xmlns', ns); element.setAttribute('viewBox', '0 0 24 24');
  element.setAttribute('fill', 'currentColor'); element.setAttribute('aria-hidden', 'true');
  element.style.overflow = 'visible';
  const definitions = document.createElementNS(ns, 'defs'); element.append(definitions);
  const paints = new Map<string, Paint>();
  const layers = new Map<string, Layer>();
  type Channel = 'state' | 'optics' | 'effect';
  const active: Partial<Record<Channel, () => void>> = {};
  const phases = new Map<SymbolGesture, number>();
  let options = initial, disposed = false, epoch = 0;
  let semantics: SymbolVariantSemantics;

  function alive() { if (disposed) throw new Error('Icon is disposed'); }
  function timing(request: IconTransitionOptions, fallback: number) {
    const duration = request.duration ?? fallback;
    if (!Number.isFinite(duration) || duration < 0) throw new RangeError('Icon duration must be finite and nonnegative');
    return request.reducedMotion || root.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : duration;
  }
  function stopAll() { for (const release of Object.values(active)) release(); }
  function play(channel: Channel, duration: number, write: (progress: number) => void, done = () => {}) {
    active[channel]?.();
    if (duration === 0) {
      write(1); done();
      return { state: 'finished' as const, duration: 0, finished: Promise.resolve({ status: 'finished' as const }),
        pause() {}, play() {}, seek() {}, finish() {}, stop() {} };
    }
    // A value already at 0 does not have to emit on subscribe or seek(0).
    // Establish new parts' opacity/transforms before the first clock update.
    write(0);
    const clock = runtime.value(0);
    let released = false;
    const unsubscribe = clock.subscribe(progress => { if (!released && !disposed) write(progress); });
    const release = () => {
      if (released) return;
      released = true; unsubscribe(); clock.dispose();
      if (active[channel] === release) delete active[channel];
    };
    let playback: SymbolPlayback;
    try { playback = clock.animate(1, { duration, ease: 'linear', reducedMotion: 'user' }); }
    catch (error) { release(); throw error; }
    active[channel] = release;
    const finished = playback.finished.then(result => {
      if (!released && !disposed && result.status === 'finished') { write(1); done(); }
      return result;
    }).finally(release);
    // A disposed controller owns the completion even when the caller ignores it.
    void finished.catch(() => {});
    return { get state() { return playback.state; }, duration, finished,
      pause: () => playback.pause(), play: () => playback.play(), seek: (time: number) => playback.seek(time),
      finish: () => playback.finish(), stop: release };
  }
  function writePaint(paint: Paint) {
    const { layer } = paint;
    const coverage = layer ? symbolCoverageAlpha(paint.alpha, layer.alpha) : paint.alpha;
    paint.element.setAttribute('opacity', String(coverage * paint.opacity));
    const { anchor, offsetX } = paint.geometry;
    paint.element.setAttribute('transform', `translate(${paint.x + offsetX} ${paint.y}) rotate(${paint.rotate} ${anchor.join(' ')})`);
    if (paint.guide) {
      // Exactly empty/full endpoints avoid round-cap residue and clipping at any weight.
      paint.element.setAttribute('mask', paint.draw >= 1 ? '' : `url(#${paint.mask!.id})`);
      paint.guide.setAttribute('stroke-dashoffset', String(1 - paint.draw));
      paint.guide.setAttribute('visibility', paint.draw <= 0 ? 'hidden' : 'visible');
      // Chromium can retain the coverage mask while its nested draw mask changes.
      if (layer && paint.draw < 1) layer.mask.setAttribute('width', layer.mask.getAttribute('width')!);
    }
  }
  function addPaint(geometry: PreparedSymbolPart): Paint {
    const part = geometry.part;
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', opticalPathData(geometry, geometry.coordinates, geometry.contours));
    path.setAttribute('fill-rule', geometry.path.fillRule);
    path.setAttribute('data-part', part.id);
    const paint: Paint = { element: path, geometry, alpha: 0, ...rest };
    if (part.draw) {
      const mask = coverageMask(document);
      const guide = document.createElementNS(ns, 'path');
      guide.setAttribute('d', opticalPathData(part.draw.path, part.draw.path.coordinates)); guide.setAttribute('fill', 'none'); guide.setAttribute('stroke', 'white');
      guide.setAttribute('stroke-width', String(part.draw.width)); guide.setAttribute('stroke-linecap', 'round');
      guide.setAttribute('stroke-linejoin', 'round'); guide.setAttribute('pathLength', '1'); guide.setAttribute('stroke-dasharray', '1 1');
      mask.append(guide); definitions.append(mask); paint.guide = guide; paint.mask = mask;
    }
    if (part.layer) {
      let layer = layers.get(part.layer);
      if (!layer) {
        const mask = coverageMask(document);
        const fill = document.createElementNS(ns, 'rect'); coverageFrame(fill);
        fill.setAttribute('mask', `url(#${mask.id})`);
        definitions.append(mask); element.append(fill); layer = { paint: fill, mask, parts: new Set(), alpha: 0 }; layers.set(part.layer, layer);
      }
      // Paint of one polarity is interchangeable; subtract only after all white coverage.
      path.setAttribute('fill', part.negative ? 'black' : 'white');
      layer.mask[part.negative ? 'append' : 'prepend'](path); layer.parts.add(paint); paint.layer = layer;
    } else element.append(path);
    return paint;
  }
  function set(next: RenderIconOptions, transition: IconTransitionOptions = {}) {
    alive();
    const duration = timing(transition, 180), resolved = resolveSymbolPose(symbol, next);
    // Optics reproject an existing normalized gesture; semantic changes reset it.
    const retune = semantics === resolved.semantic && options.state === next.state &&
      (['size', 'weight', 'opsz'] as const).some(key => options[key] !== next[key]) &&
      ![...phases.keys()].some(gesture => gesture.parameter);
    if (!retune) { stopAll(); phases.clear(); epoch++; }
    const generation = epoch;
    options = { ...next, ...(next.date !== undefined && { date: new Date(Date.prototype.getTime.call(next.date)) }) };
    semantics = resolved.semantic;
    element.setAttribute('width', String(resolved.size)); element.setAttribute('height', String(resolved.size));
    const desired = new Set<string>(), starts: [Paint, typeof rest & { alpha: number }, boolean][] = [];
    const geometryTransitions: [Paint, NonNullable<ReturnType<typeof symbolGeometryTransition>>][] = [];
    for (const prepared of resolved.paints) {
      const { part, path, strokeWidth } = prepared;
      const key = part.key; desired.add(key);
      let paint = paints.get(key);
      if (!paint) { paint = addPaint(prepared); paints.set(key, paint); }
      else {
        const geometry = symbolGeometryTransition(paint.geometry, prepared);
        if (geometry) geometryTransitions.push([paint, geometry]);
        paint.geometry = geometry?.value ?? prepared;
        paint.element.setAttribute('data-part', part.id);
      }
      if (strokeWidth !== undefined) {
        paint.element.setAttribute('fill', 'none');
        paint.element.setAttribute('stroke', part.layer ? part.negative ? 'black' : 'white' : 'currentColor');
        paint.element.setAttribute('stroke-width', String(strokeWidth));
        paint.element.setAttribute('stroke-linecap', path.stroke?.linecap ?? 'round'); paint.element.setAttribute('stroke-linejoin', 'round');
      }
    }
    if (!retune) for (const [key, paint] of paints) {
      const { alpha, opacity, x, y, rotate, draw } = paint;
      const present = desired.has(key);
      starts.push([paint, { alpha, opacity, x, y, rotate, draw }, present]);
      paint.reset = present ? new Set(poseChannels) : undefined;
    }
    const write = (progress: number) => {
      for (const [paint, start, present] of starts) {
        sampleSymbolTransition(paint, start, present, progress, paint.reset);
      }
      for (const [paint, geometry] of geometryTransitions) {
        // A later retune can take the path without stopping the semantic fade.
        if (paint.geometry !== geometry.value) continue;
        const value = geometry.sample(progress);
        paint.element.setAttribute('d', opticalPathData(value, value.coordinates, value.contours));
        if (value.strokeWidth !== undefined) paint.element.setAttribute('stroke-width', String(value.strokeWidth));
        if (retune) writePaint(paint);
      }
      if (retune) return;
      // A shared shell stays opaque while old/new contents fade within its coverage.
      // When every part fades together, the full layer (including holes) fades once.
      for (const layer of layers.values()) {
        layer.alpha = 0;
        for (const paint of layer.parts) layer.alpha = Math.max(layer.alpha, paint.alpha);
        layer.paint.setAttribute('opacity', String(layer.alpha));
      }
      for (const [paint] of starts) writePaint(paint);
    };
    const done = () => {
      if (retune || generation !== epoch) return;
      for (const [key, paint] of paints) if (!desired.has(key)) {
        paint.element.remove(); paint.mask?.remove(); paints.delete(key);
        paint.layer?.parts.delete(paint);
      }
      for (const [key, layer] of layers) if (!layer.parts.size) { layer.mask.remove(); layer.paint.remove(); layers.delete(key); }
    };
    return play(retune ? 'optics' : 'state', duration, write, done);
  }
  function effect(name: string, request: IconEffectOptions = {}) {
    alive();
    const gesture: SymbolGesture | undefined = Object.hasOwn(semantics.effects, name) ? semantics.effects[name] : undefined;
    if (!gesture) throw new RangeError(`Symbol ${symbol.id} does not support effect ${name} in this state`);
    const linear = gesture.parameter === 'elapsed-hours';
    // A linear parameter has an unambiguous visible phase, including during a state reset.
    const reference = linear ? gesture.tracks.find(track => track.stops[0]![1] !== track.stops.at(-1)![1]) : undefined;
    const referencePart = reference && semantics.parts.find(part => part.id === reference.partId);
    const referencePaint = referencePart && paints.get(referencePart.key);
    const current = reference && referencePaint
      ? (referencePaint[reference.property] - reference.stops[0]![1]) / (reference.stops.at(-1)![1] - reference.stops[0]![1])
      : phases.get(gesture);
    const duration = timing(request, gesture.duration), to = request.to ?? (linear ? (current ?? gesture.rest) + 1 : 1);
    if (!Number.isFinite(to) || !linear && (to < 0 || to > 1)) throw new RangeError(linear ? 'Elapsed hours must be finite' : 'Icon effect endpoint must be between 0 and 1');
    const replay = !linear && request.to === undefined && (current === undefined || current === 1);
    const from = replay ? 0 : current ?? gesture.rest;
    const bindings = gesture.tracks.map(track => {
      const part = semantics.parts.find(part => part.id === track.partId);
      const paint = part && paints.get(part.key);
      if (!paint) throw new Error(`Missing semantic paint: ${track.partId}`);
      // An effect takes over only its own channels; the state may still finish fading.
      paint.reset?.delete(track.property);
      const base = sample(track, from, linear);
      if (!Number.isFinite(sample(track, to, linear))) throw new RangeError('Icon effect endpoint exceeds its finite coordinates');
      const delta = paint[track.property] - base;
      // Carry completed turns, not a phase offset from a different visible pose.
      const turns = !linear && track.property === 'rotate' && Math.abs(track.stops.at(-1)![1] - track.stops[0]![1]) === 360
        ? 360 * Math.round(delta / 360) : 0;
      return { track, paint, turns, correction: replay ? 0 : delta - turns };
    });
    return play('effect', duration, progress => {
      const phase = from + (to - from) * progress;
      phases.set(gesture, phase);
      for (const { track, paint, turns, correction } of bindings) {
        paint[track.property] = sampleSymbolEffectValue(track, phase, progress, correction, turns, linear);
        writePaint(paint);
      }
    });
  }
  set(initial, { duration: 0 }); root.append(element);
  return { element, get state() { return options.state; }, set,
    setState: (state, transition) => set({ ...options, state }, transition), effect,
    setDate: (date, timeZone, transition) => set({ ...options, date, timeZone }, transition),
    dispose() { if (disposed) return; disposed = true; epoch++; stopAll(); element.remove(); paints.clear(); } };
}
