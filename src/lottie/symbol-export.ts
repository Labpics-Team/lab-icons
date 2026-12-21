import type { IconSymbol, IconVariant, RenderIconOptions, SymbolGesture } from '../render/index.js';
import { resolveSymbolPose, symbolGeometryTransition, type PreparedSymbolPart } from '../render/pose.js';
import { sampleSymbolTrack, symbolCoverageAlpha,
  symbolPoseChannels, symbolRest, type SymbolPaintPose } from '../motion/symbol-sampler.js';
import { numericLottieContours } from './numeric-path.js';
import type { LottieAnimation, LottieCapabilities, LottieExportRequest, LottieExportResult, LottieRefusalCode } from './types.js';

const profile = 'lottie-web-svg-5.13' as const;
const renderKeys = ['variant', 'size', 'weight', 'opsz', 'state', 'date', 'timeZone'] as const;
const requestKeys = new Set<string>([...renderKeys, 'gesture', 'duration', 'from', 'to', 'reducedMotion', 'color', 'frameRate', 'transition']);
const fixed = (k: unknown) => ({ a: 0, k });
const identity = () => ({ o: fixed(100), r: fixed(0), p: fixed([0, 0, 0]), a: fixed([0, 0, 0]), s: fixed([100, 100, 100]) });
const scalarFrame = (t: number, values: number[]) => ({ t, s: values,
  i: { x: values.map(() => 1), y: values.map(() => 1) }, o: { x: values.map(() => 0), y: values.map(() => 0) } });
const renderOptions = (request: RenderIconOptions): RenderIconOptions => Object.fromEntries(renderKeys
  .filter(key => request[key] !== undefined).map(key => [key, request[key]]));
class ExportRefusal extends Error { constructor(readonly code: LottieRefusalCode, message: string) { super(message); } }
const fail = (code: LottieRefusalCode, message: string): never => { throw new ExportRefusal(code, message); };
const reason = (error: unknown) => ({ code: error instanceof ExportRefusal ? error.code : 'INVALID_REQUEST' as const,
  message: error instanceof Error ? error.message : String(error) });
function contoursOf(prepared: Pick<PreparedSymbolPart, 'commands' | 'coordinates' | 'contours'>) {
  try { return numericLottieContours(prepared.commands, prepared.coordinates, prepared.contours); }
  catch (error) { return fail('PATH_INVALID', error instanceof Error ? error.message : String(error)); }
}
function validateGesture(gesture: SymbolGesture, parts: readonly PreparedSymbolPart[]) {
  if (!gesture || gesture.parameter !== undefined && gesture.parameter !== 'elapsed-hours' || !Array.isArray(gesture.tracks) ||
      !gesture.tracks.length || !Number.isFinite(gesture.duration) || gesture.duration < 0) fail('MOTION_UNSUPPORTED', 'The gesture needs a supported parameter, tracks and duration');
  for (const track of gesture.tracks) {
    const part = parts.find(item => item.part.id === track.partId);
    if (!part || !symbolPoseChannels.includes(track.property) || !Array.isArray(track.stops) || !track.stops.length ||
        track.stops.some((stop, index) => !Array.isArray(stop) || stop.length !== 2 || !stop.every(Number.isFinite) ||
          stop[0] < 0 || stop[0] > 1 || index > 0 && stop[0] <= track.stops[index - 1]![0] ||
          (track.property === 'opacity' || track.property === 'draw') && (stop[1] < 0 || stop[1] > 1)) ||
        track.property === 'draw' && !part.part.draw) fail('MOTION_UNSUPPORTED', 'A gesture track needs a supported channel, part and ordered finite stops');
  }
}
type Binding = { prepared: PreparedSymbolPart; start: PreparedSymbolPart; fade?: 'in' | 'out' };
type Timeline = ReturnType<typeof makeTimeline>;

function makeTimeline(symbol: IconSymbol, request: LottieExportRequest) {
  if (!symbol || symbol.data?.version !== 1) fail('SYMBOL_DATA_REQUIRED', 'Lottie requires a compiled IconSymbol');
  const common = renderOptions(request), transition = request.transition;
  if (transition !== undefined && (!transition || typeof transition !== 'object' || Array.isArray(transition))) throw new TypeError('Invalid transition');
  if (transition && (request.gesture !== undefined || request.from !== undefined || request.to !== undefined)) {
    throw new TypeError('A Lottie request selects a gesture or a state transition');
  }
  if (transition && ([transition.from, transition.to].some(endpoint => !endpoint || typeof endpoint !== 'object' || Array.isArray(endpoint)) || Object.keys(transition).some(key => key !== 'from' && key !== 'to'))) {
    throw new TypeError('A transition requires from and to icon options');
  }
  if (transition && [transition.from, transition.to].some(endpoint => Object.keys(endpoint).some(key => !(renderKeys as readonly string[]).includes(key)))) throw new TypeError('Unknown transition icon options');
  const first = resolveSymbolPose(symbol, transition ? { ...common, ...transition.from } : common);
  const last = transition ? resolveSymbolPose(symbol, { ...common, ...transition.to }) : first;
  let gestureName = request.gesture;
  let gesture: SymbolGesture | undefined;
  if (gestureName !== undefined) {
    const prefix = `${first.selected.id}.`;
    if (gestureName.startsWith(prefix)) gestureName = gestureName.slice(prefix.length);
    const { effects } = first.semantic;
    if (Object.hasOwn(effects, gestureName)) gesture = effects[gestureName];
    if (!gesture) fail('MOTION_UNAVAILABLE', `Symbol ${first.selected.id} has no gesture ${gestureName}`);
    validateGesture(gesture!, first.paints);
  }
  const linear = gesture?.parameter === 'elapsed-hours';
  // An endpoint-only request starts at the authored rest; a whole clip starts at zero.
  const { from = request.to !== undefined && !linear ? gesture?.rest ?? 0 : 0, to = 1 } = request;
  if (![from, to].every(Number.isFinite) || !linear && (from < 0 || from > 1 || to < 0 || to > 1)) throw new RangeError('Invalid gesture interval');
  if (!gesture && !transition && ['from', 'to', 'duration', 'reducedMotion'].some(key => Object.hasOwn(request, key))) {
    throw new TypeError('Motion options require a gesture or transition');
  }
  const { duration: requestedDuration = gesture?.duration ?? (transition ? 180 : 0) } = request;
  if (!Number.isFinite(requestedDuration) || requestedDuration < 0) throw new RangeError('Lottie duration must be finite and nonnegative');
  const duration = request.reducedMotion || gesture && from === to ? 0 : requestedDuration;
  const target = new Map(last.paints.map(paint => [paint.part.key, paint]));
  const bindings: Binding[] = first.paints.map(start => {
    const prepared = target.get(start.part.key);
    target.delete(start.part.key);
    return { prepared: prepared ?? start, start, fade: prepared ? undefined : 'out' };
  });
  for (const prepared of target.values()) bindings.push({ prepared, start: prepared, fade: 'in' });
  const geometry = bindings.map(binding => {
    try { return symbolGeometryTransition(binding.start, binding.prepared); }
    catch (error) { return fail('TOPOLOGY_UNSUPPORTED', error instanceof Error ? error.message : String(error)); }
  });
  const geometryAt = (index: number, progress: number) => geometry[index]?.sample(duration ? progress : 1) ?? bindings[index]!.prepared;
  const stops = new Set([0, 1]);
  if (transition) stops.add(.5);
  if (gesture && !linear && from !== to) for (const track of gesture.tracks) for (const [phase] of track.stops) {
    const progress = (phase - from) / (to - from); if (progress > 0 && progress < 1) stops.add(progress);
  }
  const cache = new Map<number, SymbolPaintPose[]>();
  const sample = (progress: number) => {
    const p = duration ? progress : 1;
    let poses = cache.get(p);
    if (!poses) {
      poses = bindings.map(binding => {
        // A file starts at an authored endpoint, not an interrupted live alpha.
        const pose = { ...symbolRest, alpha: binding.fade === 'in' ? p : binding.fade === 'out' ? 1 - p : 1 };
        if (gesture) for (const track of gesture.tracks) if (track.partId === binding.prepared.part.id) {
          // A file has no previous live pose to reconcile.
          pose[track.property] = sampleSymbolTrack(track, from + (to - from) * p, linear);
          if (!Number.isFinite(pose[track.property])) throw new RangeError('Gesture exceeds finite coordinates');
        }
        return pose;
      });
      cache.set(p, poses);
    }
    return poses;
  };
  return { last, bindings, geometry, geometryAt, sample, stops: [...stops].sort((a, b) => a - b), duration, from, to, gestureName, gesture };
}

const constantProperty = (value: number[]) => fixed(value.length === 1 ? value[0] : value);

/** Linear tracks stay exact; normalized crossfade coverage is adaptively baked. */
function property(timeline: Timeline, terminalFrame: number, sample: (progress: number) => number[]) {
  if (!terminalFrame) return constantProperty(sample(1));
  const initial = sample(0);
  const entries: [number, number[]][] = [[0, initial]];
  const append = (left: number, a: number[], right: number, b: number[], depth: number) => {
    if (depth < 12) {
      const middle = (left + right) / 2, m = sample(middle);
      if (m.some((value, index) => Math.abs(value - (a[index]! + b[index]!) / 2) > .0001)) {
        append(left, a, middle, m, depth + 1);
        append(middle, m, right, b, depth + 1);
        return;
      }
    }
    entries.push([right, b]);
  };
  for (const right of timeline.stops.slice(1)) {
    const [left, a] = entries.at(-1)!;
    append(left, a, right, sample(right), 0);
  }
  if (entries.every(([, value]) => value.every((component, index) => component === initial[index]))) {
    return constantProperty(initial);
  }
  return { a: 1, k: entries.map(([progress, value]) => scalarFrame(progress * terminalFrame, value)) };
}

function rotationRadius({ commands, coordinates, anchor: [x, y] }: PreparedSymbolPart) {
  let index = 0, edge = 0, handle = 0;
  const radius = () => Math.hypot(coordinates[index++]! - x, coordinates[index++]! - y);
  for (const command of commands) {
    if (command === 'C') handle = Math.max(handle, radius(), radius());
    if (command !== 'Z') edge = Math.max(edge, radius());
  }
  // The two cubic controls have at most 3t(1-t) <= 3/4 of the weight.
  return edge + .75 * Math.max(0, handle - edge);
}

function canvasBounds(timeline: Timeline) {
  let minX = 0, minY = 0, maxX = 24, maxY = 24;
  const stops = timeline.duration ? timeline.stops : [1];
  for (const [index, { start, prepared }] of timeline.bindings.entries()) {
    // Cutouts can remove ink, never extend the painted bounds.
    if (prepared.part.negative) continue;
    const poses = stops.map(progress => timeline.sample(progress)[index]!);
    const first = poses[0]!;
    if (!timeline.duration && (!first.alpha || !first.opacity)) continue;
    const rotation = first.rotate, turning = poses.some(pose => pose.rotate !== rotation);
    const angle = (rotation % 360) * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const xs = poses.map(pose => pose.x), ys = poses.map(pose => pose.y);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    for (const path of timeline.duration ? [start, prepared] : [prepared]) {
      const { anchor: [ax, ay], offsetX, strokeWidth, part } = path;
      const radius = (strokeWidth ?? 0) / 2 + (turning ? rotationRadius(path) : 0);
      const flat = !turning && part.flatStroke;
      const c = Math.abs(cos), s = Math.abs(sin);
      const padX = flat ? Math.min(1, flat[0] * c + flat[1] * s) : 1;
      const padY = flat ? Math.min(1, flat[1] * c + flat[0] * s) : 1;
      const points = turning ? path.anchor : path.coordinates;
      for (let point = 0; point < points.length; point += 2) {
        let x = points[point]!, y = points[point + 1]!;
        if (angle) {
          const dx = x - ax, dy = y - ay;
          x = ax + dx * cos - dy * sin;
          y = ay + dx * sin + dy * cos;
        }
        minX = Math.min(minX, x - radius * padX + offsetX + left);
        maxX = Math.max(maxX, x + radius * padX + offsetX + right);
        minY = Math.min(minY, y - radius * padY + top);
        maxY = Math.max(maxY, y + radius * padY + bottom);
      }
    }
  }
  const origin = [Math.floor(minX), Math.floor(minY)];
  const width = Math.ceil(maxX) - origin[0]!, height = Math.ceil(maxY) - origin[1]!;
  // The bounds already contain the whole authoring viewBox.
  if (![width, height, ...origin].every(Number.isSafeInteger)) fail('CANVAS_UNSUPPORTED', 'Lottie canvas is not representable');
  return { width, height, offset: [-origin[0]!, -origin[1]!] };
}

/** Exports the same numeric symbol and semantic pose used by mounted SVG motion. */
export function exportSymbolLottie(symbol: IconSymbol, request: LottieExportRequest = {}): LottieExportResult {
  try {
    if (request && typeof request === 'object' && Object.hasOwn(request, 'variation')) fail('VARIATION_UNSUPPORTED', 'Use the symbol weight and opsz axes; legacy variation operands are not exported');
    if (!request || typeof request !== 'object' || Array.isArray(request) || Object.keys(request).some(key => !requestKeys.has(key))) throw new TypeError('Unknown Lottie request options');
    if (request.reducedMotion !== undefined && typeof request.reducedMotion !== 'boolean') throw new TypeError('reducedMotion must be boolean');
    if (request.gesture !== undefined && typeof request.gesture !== 'string') throw new TypeError('gesture must be a string');
    const color = request.color === undefined ? '#000000' : request.color, rate = request.frameRate === undefined ? 60 : request.frameRate;
    if (typeof color !== 'string' || !/^#[\da-f]{6}([\da-f]{2})?$/i.test(color) || !Number.isSafeInteger(rate) || rate <= 0) throw new TypeError('Lottie needs an RGB/RGBA hex color and positive integer frame rate');
    const timeline = makeTimeline(symbol, request), terminalFrame = timeline.duration * rate / 1000, op = Math.ceil(terminalFrame) + 1;
    if (!Number.isFinite(op) || op >= Number.MAX_SAFE_INTEGER) throw new RangeError('Lottie duration exceeds its frame range');
    const { width, height, offset } = canvasBounds(timeline);
    const rgb = [1, 3, 5].map(index => Number.parseInt(color.slice(index, index + 2), 16) / 255);
    const colorAlpha = color.length === 9 ? Number.parseInt(color.slice(7, 9), 16) / 255 * 100 : 100;
    // Theme only the real ink. Mask whites and blacks encode coverage, never color.
    const tintColor = () => ({ ...fixed(rgb), sid: 'ink' });
    const scopes = new Map<string, number[]>();
    timeline.bindings.forEach(({ prepared }, index) => {
      const key = prepared.part.layer ? `layer:${prepared.part.layer}` : `part:${prepared.part.key}`;
      let indices = scopes.get(key);
      if (!indices) scopes.set(key, indices = []);
      // Lottie lists frontmost first: subtractive layers are always on top.
      indices[prepared.part.negative ? 'unshift' : 'push'](index);
    });
    const assets: { id: string; w: number; h: number; layers: Record<string, unknown>[] }[] = [];
    const layers: Record<string, unknown>[] = [];
    let layerId = 0;
    const layer = (name: string, extra: Record<string, unknown> = {}) => ({ ddd: 0, ind: ++layerId, ty: 4, nm: name, sr: 1, ip: 0, op, st: 0, bm: 0, ks: identity(), ...extra });
    const prop = (sample: (progress: number) => number[]) => property(timeline, terminalFrame, sample);
    for (const indices of scopes.values()) {
      const isolated = timeline.bindings[indices[0]!]!.prepared.part.layer !== undefined;
      const groupAlpha = (p: number) => Math.max(...indices.map(index => timeline.sample(p)[index]!.alpha));
      const ordered: Record<string, unknown>[] = [];
      for (const index of indices) {
        const prepared = timeline.bindings[index]!.prepared, { part } = prepared;
        if (part.negative && !isolated) fail('COMPOSITION_UNSUPPORTED', 'Subtraction requires an explicit coverage layer');
        if (!['evenodd', 'nonzero'].includes(prepared.path.fillRule) || prepared.strokeWidth !== undefined && (!Number.isFinite(prepared.strokeWidth) || prepared.strokeWidth <= 0)) fail('PAINT_UNSUPPORTED', 'Lottie needs an explicit fill rule or positive rounded stroke');
        const geometry = (p: number) => timeline.geometryAt(index, p);
        const pose = (p: number) => timeline.sample(p)[index]!;
        const ks = { ...identity(), a: prop(p => [...geometry(p).anchor, 0]),
          p: prop(p => { const { anchor, offsetX } = geometry(p); return [anchor[0] + offset[0]! + offsetX + pose(p).x, anchor[1] + offset[1]! + pose(p).y, 0]; }),
          r: prop(p => [pose(p).rotate]),
          o: prop(p => [(isolated ? symbolCoverageAlpha(pose(p).alpha, groupAlpha(p)) : pose(p).alpha) * pose(p).opacity * 100]) };
        const contours = contoursOf(prepared);
        const start = timeline.bindings[index]!.start;
        const startContours = timeline.geometry[index] && terminalFrame ? contoursOf(start) : contours;
        if (contours.length !== startContours.length || contours.some((contour, i) => contour.v.length !== startContours[i]!.v.length)) fail('TOPOLOGY_UNSUPPORTED', 'Lottie transition requires corresponding contour vertices');
        if (prepared.strokeWidth === undefined && contours.some(contour => !contour.c)) fail('OPEN_CONTOUR_UNSUPPORTED', 'An open path requires an explicit stroke');
        const c = isolated ? fixed(part.negative ? [0, 0, 0] : [1, 1, 1]) : tintColor();
        const o = fixed(isolated ? 100 : colorAlpha);
        const paint = prepared.strokeWidth === undefined ? { ty: 'fl', c, o, r: prepared.path.fillRule === 'evenodd' ? 2 : 1 }
          : { ty: 'st', c, o, w: prop(p => [geometry(p).strokeWidth!]), lc: prepared.path.stroke?.linecap === 'butt' ? 1 : 2, lj: 2 };
        const shape = layer(part.id, { ks, shapes: [...contours.map((contour, i) => ({ ty: 'sh', nm: part.id,
          ks: startContours === contours ? fixed(contour) : { a: 1, k: [
            { t: 0, s: [startContours[i]], e: [structuredClone(contour)], i: { x: 1, y: 1 }, o: { x: 0, y: 0 } }, { t: terminalFrame, s: [contour] }] } })), paint] });
        const drawn = part.draw && timeline.stops.some(p => pose(p).draw < 1);
        if (drawn) {
          const guide = part.draw!, guideContours = contoursOf({ ...guide.path, coordinates: Float64Array.from(guide.path.coordinates), contours: undefined });
          if (!Number.isFinite(guide.width) || guide.width <= 0) fail('PAINT_UNSUPPORTED', 'A draw guide needs a finite positive width');
          const mask = layer(`${part.id}.guide`, { td: 1, ks: { ...ks, o: prop(p => [pose(p).draw <= 0 ? 0 : 100]) }, shapes: [
            ...guideContours.map(contour => ({ ty: 'sh', ks: fixed(contour) })),
            { ty: 'st', c: fixed([1, 1, 1]), o: fixed(100), w: fixed(guide.width), lc: 2, lj: 2 },
            { ty: 'tm', s: fixed(0), e: prop(p => [pose(p).draw * 100]), o: fixed(0), m: 1 }] });
          ordered.push(mask, { ...shape, tt: 1 });
        } else ordered.push(shape);
      }
      if (isolated) {
        const id = `coverage-${assets.length}`;
        assets.push({ id, w: width, h: height, layers: ordered });
        const matte = layer(id, { ty: 0, td: 1, refId: id, w: width, h: height });
        const tint = layer(`${id}.ink`, { tt: 3, shapes: [
          { ty: 'rc', p: fixed([width / 2, height / 2]), s: fixed([width, height]), r: fixed(0) }, { ty: 'fl', c: tintColor(), o: fixed(colorAlpha), r: 1 }] });
        // SVG applies group alpha after its coverage mask. Applying it inside
        // the matte changes 8-bit compositing (e.g. alpha 70 becomes 71 at .75).
        const painted = `${id}.painted`;
        assets.push({ id: painted, w: width, h: height, layers: [matte, tint] });
        layers.unshift(layer(painted, { ty: 0, refId: painted, w: width, h: height,
          ks: { ...identity(), o: prop(p => [groupAlpha(p) * 100]) } }));
      } else layers.unshift(...ordered);
    }
    const animation: LottieAnimation & { slots: { ink: { p: ReturnType<typeof fixed> } } } =
      { v: '5.13.0', fr: rate, ip: 0, op, w: width, h: height,
      nm: `${timeline.last.selected.id}/${timeline.last.variant}`, ddd: 0, assets, layers, slots: { ink: { p: fixed(rgb) } },
      meta: { labIcons: { profile, icon: timeline.last.selected.id, variant: timeline.last.variant, logicalViewBox: [0, 0, 24, 24], offset,
        durationMs: timeline.duration, terminalFrame, terminalHoldFrames: op - terminalFrame, gesture: timeline.gestureName ?? null,
        from: timeline.gesture ? timeline.from : 0, to: timeline.gesture ? timeline.to : 0 } } };
    return { ok: true, animation };
  } catch (error) {
    return { ok: false, reason: reason(error) };
  }
}

export function symbolLottieCapabilities(symbol: IconSymbol, options: IconVariant | RenderIconOptions = 'outline'): LottieCapabilities {
  try {
    const result = exportSymbolLottie(symbol, typeof options === 'string' ? { variant: options } : options);
    if (!result.ok) return { profile, static: false, gestures: [], reason: result.reason };
    const pose = resolveSymbolPose(symbol, typeof options === 'string' ? { variant: options } : options);
    return { profile, static: true, gestures: Object.entries(pose.semantic.effects).filter(([, gesture]) => {
      try { validateGesture(gesture, pose.paints); return true; } catch { return false; }
    }).map(([name]) => name) };
  } catch (error) {
    return { profile, static: false, gestures: [], reason: reason(error) };
  }
}
