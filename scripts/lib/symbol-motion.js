import { createHash } from 'node:crypto';
import { loadSymbolSource, projectAuthorAnatomy, projectAuthorBaseline } from './symbol-source.js';
import { loadAuthorBaseline } from './author-baseline.js';
import { compileAuthorAnatomyWithEvidence } from './author-anatomy.js';
import { compactDataLiteral } from './generated-module.js';
import { compileOpticalClock } from './optical-clock.js';
import { compileCalendarSymbol } from './calendar-symbol.js';
import { opticalPathSource } from '../../src/core/optical-compile.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
const variants = ['outline', 'filled'];

/** Standalone exporters use the same validated author tracks as the web build. */
export function compileSemanticCorpus(root, corpus) {
  const document = loadSymbolSource(root);
  const author = loadAuthorBaseline(root, { manifest: projectAuthorBaseline(document) });
  const { contracts, jointEvidence } = compileAuthorAnatomyWithEvidence(author, projectAuthorAnatomy(document), undefined, { scope: 'source' });
  const semantics = Object.fromEntries(Object.keys(corpus.symbols).map(id => [id,
    compileSymbolMotion(id, corpus.symbols[id].data, Object.fromEntries(variants.map(variant => [variant,
      { motion: { gestures: contracts[`${id}/${variant}`]?.gestures ?? [] } }])), document.symbols[id], jointEvidence, document.opticalProfiles)]));
  return { semantics, families: compileSymbolFamilies(semantics, document, corpus) };
}

/** Semantic lowering consumes validated author gesture tracks, never infers intent from names. */
export function compileSymbolMotion(symbol, data, capabilities, declaration, joints = {}, profiles = {}) {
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
    for (const gesture of capabilities?.[variant]?.motion?.gestures ?? []) {
      const id = gesture.id.slice(gesture.id.indexOf('.') + 1);
      const tracks = gesture.tracks.map(track => ({ partId: track.partId,
        property: track.kind === 'translate' ? track.axis : track.kind,
        stops: track.kind === 'rotate' ? [[0, track.from], [1, track.to]] : track.stops.map(stop => [stop.at, stop.value]) }));
      if (tracks.some(track => !parts.some(part => part.id === track.partId))) continue;
      effects[id] = { duration: id === 'cycle' || id === 'activity' ? 900 : id === 'ring' ? 500 : 260,
        rest: gesture.restProgress ?? 0, tracks };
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
