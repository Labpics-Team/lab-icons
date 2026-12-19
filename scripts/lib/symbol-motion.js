import { createHash } from 'node:crypto';
import { loadSymbolSource, projectAuthorAnatomy, projectAuthorBaseline } from './symbol-source.js';
import { loadAuthorBaseline } from './author-baseline.js';
import { compileAuthorAnatomyWithEvidence } from './author-anatomy.js';
import { compactDataLiteral } from './generated-module.js';
import { compileOpticalClock } from './optical-clock.js';
import { compileCalendarSymbol } from './calendar-symbol.js';
import { opticalPathSource } from '../../src/core/optical-compile.js';
import { opticalPosition, sampleOpticalPath } from '../../src/core/optical-sampling.js';
import { _negativeSpaceConstraint } from '../../src/core/glyph-operators.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
const variants = ['outline', 'filled'];

/** Standalone exporters use the same validated author tracks as the web build. */
export function compileSemanticCorpus(root, corpus) {
  const document = loadSymbolSource(root);
  const author = loadAuthorBaseline(root, { manifest: projectAuthorBaseline(document) });
  const { gesturesByVariant, jointEvidence } = compileAuthorAnatomyWithEvidence(author, projectAuthorAnatomy(document));
  const semantics = Object.fromEntries(Object.keys(corpus.symbols).map(id => [id,
    compileSymbolMotion(id, corpus.symbols[id].data, gesturesByVariant, document.symbols[id], jointEvidence, document.opticalProfiles)]));
  return { semantics, families: compileSymbolFamilies(semantics, document, corpus) };
}

/** Interpolated control points are convex combinations of the adjacent optical supports.
 * Translating that hull stays inside the envelope of the motion's end offsets. */
function verifyNudgeClearance(label, axes, path, partId, track) {
  if (!path || path.stroke || !track || !['x', 'y'].includes(track.property)) {
    throw new TypeError(`${label}: nudge requires its own filled path and translation`);
  }
  const motion = track.stops.map(([, value]) => value);
  const low = Math.min(0, ...motion), high = Math.max(0, ...motion);
  const moving = track.property === 'x' ? 0 : 1;
  let clearance = Infinity;
  for (const weight of axes.weight) for (const opsz of axes.opsz) {
    const points = sampleOpticalPath(path, opticalPosition(axes, weight, opsz));
    for (let index = 0; index < points.length; index++) {
      const delta = index % 2 === moving;
      clearance = Math.min(clearance, points[index] + (delta ? low : 0), 24 - points[index] - (delta ? high : 0));
    }
  }
  _negativeSpaceConstraint({ kind: 'exterior-margin', requiredMinimum: 0, measured: clearance / 24,
    measurementMethod: 'ink-bounds-to-canvas', participants: [partId, 'canvas'], name: label });
}

/** Semantic lowering consumes validated author gesture tracks, never infers intent from names. */
export function compileSymbolMotion(symbol, data, gesturesByVariant, declaration, joints = {}, profiles = {}) {
  const calendar = compileCalendarSymbol(data, declaration, profiles);
  return { ...(calendar && { calendar }), variants: Object.fromEntries(variants.map(variant => {
    const anatomy = declaration.variants[variant].anatomy;
    const sourcePaths = data.variants[variant].paths;
    const subtract = anatomy.parts.some(part => part.role === 'counter' && (calendar || declaration.draw?.[variant]?.[part.id]));
    const layer = subtract || calendar ? hash(sourcePaths) : undefined;
    if (subtract) for (const [pathIndex, path] of sourcePaths.entries()) {
      const parts = anatomy.parts.filter(part => part.pathIndex === pathIndex);
      const count = [...path.commands].filter(command => command === 'M').length;
      const contours = parts.flatMap(part => part.contourIndices ?? Array.from({ length: count }, (_, i) => i));
      if (new Set(contours).size !== count || contours.length !== count || contours.some(index => !Number.isInteger(index) || index < 0 || index >= count)) {
        throw new TypeError(`Subtractive motion must preserve every contour exactly once: ${symbol}/${variant}`);
      }
    }
    const entries = subtract ? anatomy.parts.map(part => ({ path: sourcePaths[part.pathIndex], pathIndex: part.pathIndex, part }))
      : sourcePaths.map((path, pathIndex) => ({ path, pathIndex }));
    const parts = entries.map(({ path, pathIndex, part }) => {
      const declarations = anatomy.parts.filter(part => part.pathIndex === pathIndex);
      const own = part ?? (declarations.length === 1 && !declarations[0].contourIndices ? declarations[0] : undefined);
      const id = own?.id ?? `paint-${pathIndex}`;
      const draw = declaration.draw?.[variant]?.[id];
      if (draw && (!/^M[\d .,LC-]+$/.test(draw.path) || !Number.isFinite(draw.width) || draw.width <= 0)) {
        throw new TypeError(`Invalid authored draw guide: ${symbol}/${variant}/${id}`);
      }
      const guide = draw && opticalPathSource({ d: draw.path, strokeWidth: draw.width });
      const contourIndices = subtract ? own.contourIndices : undefined;
      return { id, key: hash(layer ? { layer, pathIndex, contourIndices } : path), pathIndex,
        ...(contourIndices && { contourIndices }), anchor: own?.anchor?.map(value => value * 24) ?? [12, 12],
        ...(guide && { draw: { path: { commands: guide.commands, coordinates: guide.coordinates }, width: draw.width } }),
        ...(layer && { layer, ...(own.role === 'counter' && { negative: true }) }) };
    });
    const effects = {};
    for (const gesture of gesturesByVariant[`${symbol}/${variant}`] ?? []) {
      const id = gesture.id.slice(gesture.id.indexOf('.') + 1);
      const tracks = gesture.tracks.map(track => ({ partId: track.partId,
        property: track.kind === 'translate' ? track.axis : track.kind,
        stops: track.kind === 'rotate' ? [[0, track.from], [1, track.to]] : track.stops.map(stop => [stop.at, stop.value]) }));
      if (tracks.some(track => !parts.some(part => part.id === track.partId))) continue;
      effects[id] = { duration: id === 'cycle' || id === 'activity' ? 900 : id === 'ring' ? 500 : 260,
        rest: gesture.restProgress ?? 0, tracks };
    }
    if (anatomy.gesture?.law === 'direction.nudge' && anatomy.gesture.amplitude !== undefined) {
      const part = parts.find(item => item.id === anatomy.gesture.partId);
      verifyNudgeClearance(`${symbol}/${variant}: nudge exceeds the optical canvas`, data.axes,
        sourcePaths[part?.pathIndex], anatomy.gesture.partId, effects.nudge?.tracks[0]);
    }
    const drawn = parts.filter(part => part.draw);
    if (drawn.length) effects.draw = { duration: 360, rest: 1,
      tracks: drawn.map(part => ({ partId: part.id, property: 'draw', stops: [[0, 0], [1, 1]] })) };
    if (anatomy.joint) {
      const joint = joints[`${symbol}/${variant}`];
      if (!joint) throw new TypeError(`Clock requires its proven source joint: ${symbol}/${variant}`);
      const pathIndex = anatomy.joint.pathIndex, path = sourcePaths[pathIndex], clock = compileOpticalClock(path, joint);
      const clockLayer = hash({ paths: sourcePaths, joint: anatomy.joint });
      const index = parts.findIndex(part => part.pathIndex === pathIndex);
      const body = parts[index];
      if (joint.polarity === 'negative') {
        body.contourIndices = Array.from({ length: [...path.commands].filter(command => command === 'M').length }, (_, i) => i)
          .filter(i => i !== anatomy.joint.contourIndex);
      } else parts.splice(index, 1);
      // Moving hands can cross the enclosure. Apply tint once to their complete coverage.
      for (const part of parts) {
        part.layer = clockLayer;
        part.key = hash({ clockLayer, pathIndex: part.pathIndex, contourIndices: part.contourIndices });
      }
      parts.push(...clock.limbs.map(limb => ({ ...limb, pathIndex, anchor: joint.bearing, pivot: clock.pivot,
        layer: clockLayer, ...(joint.polarity === 'negative' && { negative: true }), key: hash({ clockLayer, id: limb.id }) })));
      effects.advance = { duration: 900, rest: 0, parameter: 'elapsed-hours', tracks: clock.limbs.map((limb, index) =>
        ({ partId: limb.id, property: 'rotate', stops: [[0, 0], [1, index === 0 ? 360 : 30]] })) };
    }
    return [variant, { parts, effects }];
  })) };
}

/** One explicit source family list; resolved state data have no cyclic module imports. */
export function compileSymbolFamilies(semantics, document, corpus) {
  return Object.fromEntries(Object.entries(document.stateFamilies ?? {}).map(([family, group]) => {
    const id = Object.values(group)[0];
    if (!id || !corpus.symbols[id]) throw new TypeError(`Empty semantic state family: ${family}`);
    const states = {};
      for (const [name, target] of Object.entries(group)) {
        if (!/^[a-z][a-z0-9-]*$/.test(name) || !corpus.symbols[target]) throw new TypeError(`Unknown semantic state: ${id}/${name}/${target}`);
        if (Object.hasOwn(states, name) && states[name].id !== target) throw new TypeError(`Ambiguous semantic state: ${id}/${name}`);
        states[name] = target === id ? { id } : { id: target, data: corpus.symbols[target].data,
          semantics: semantics[target] };
      }
    return [family, { ...corpus.symbols[id], semantics: { ...semantics[id], states } }];
  }));
}

export const renderSymbolFamilyModule = family => `\nexport const family = /* @__PURE__ */ Object.freeze(${compactDataLiteral(family)});\nexport default family;\n`;
export const symbolFamilyDeclaration = () => "\nimport type { IconSymbol } from '../render/index.js';\nexport declare const family: IconSymbol;\nexport default family;\n";
