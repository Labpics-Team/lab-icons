const opcodes = { M: 0, L: 1, C: 2, Z: 3 };
const typeName = id => id.replace(/(^|[.-])([a-z0-9])/g, (_, __, letter) => letter.toUpperCase());
const lowerInitial = name => name[0].toLowerCase() + name.slice(1);
export const propertyName = id => lowerInitial(typeName(id));

// LICN v5 writer shared by the Maven corpus and exported author symbols.
function packetWriter() {
  let bytes = new Uint8Array(1024), view = new DataView(bytes.buffer), length = 0;
  function reserve(size) {
    if (length + size <= bytes.length) return;
    const grown = new Uint8Array(Math.max(bytes.length * 2, length + size));
    grown.set(bytes); bytes = grown; view = new DataView(bytes.buffer);
  }
  return {
    byte(value) { reserve(1); bytes[length++] = value; },
    count(value) {
      if (!Number.isInteger(value) || value < 0 || value > 0x7fffffff) throw new RangeError('native symbol count is out of range');
      reserve(4); view.setUint32(length, value, true); length += 4;
    },
    scalar(value) {
      if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) throw new RangeError('native symbol requires finite Float coordinates');
      reserve(4); view.setFloat32(length, value, true); length += 4;
    },
    append(value) { reserve(value.length); bytes.set(value, length); length += value.length; },
    finish() { return bytes.subarray(0, length); },
  };
}
const encoder = new TextEncoder();
const header = new Uint8Array([76, 73, 67, 78, 5]);

/** Numeric transport decoded once into Kotlin arrays; no SVG parser is shipped. */
function encodeNativeSymbol(symbol, parentAxes, stateName) {
  const { id, data, semantics } = symbol;
  if (data?.version !== 1 || !semantics) throw new TypeError(`${id}: Compose requires a compiled symbol with semantic parts`);
  const { byte, count, scalar, append, finish } = packetWriter();
  append(header);
  const text = value => { const encoded = encoder.encode(value); count(encoded.length); append(encoded); };
  const opticalScalar = value => {
    scalar(value.base); byte(value.terms.length);
    for (const [term, delta] of value.terms) { byte(term); scalar(delta); }
  };
  const encodePaths = paths => {
    count(paths.length);
    for (const path of paths) {
      if (path.stroke?.linecap === 'butt' && /M[^MZ]*(?:M|$)/.test(path.commands)) {
        throw new TypeError('Compose does not support flat stroke caps on open paths');
      }
      count(path.commands.length);
      for (const command of path.commands) {
        if (!Object.hasOwn(opcodes, command)) throw new TypeError(`unsupported native path command: ${command}`);
        byte(opcodes[command]);
      }
      count(path.coordinates.length); path.coordinates.forEach(scalar);
      byte(path.fillRule === 'evenodd' ? 1 : 0);
      byte(path.terms.length);
      for (const [term, delta] of path.terms) {
        byte(term); count(delta.length / 2);
        for (let index = 0; index < delta.length; index += 2) { count(delta[index]); scalar(delta[index + 1]); }
      }
      byte(path.stroke ? 1 : 0); if (path.stroke) opticalScalar(path.stroke.width);
    }
  };
  const encodeParts = parts => {
    count(parts.length);
    for (const part of parts) {
      text(part.id); count(part.pathIndex);
      const contours = part.contourIndices ?? [];
      count(contours.length); contours.forEach(count);
      text(part.key);
      part.anchor.forEach(scalar);
      byte(part.draw ? 1 : 0);
      if (part.draw) {
        const { commands, coordinates } = part.draw.path;
        count(commands.length); for (const command of commands) byte(opcodes[command]);
        count(coordinates.length); coordinates.forEach(scalar); scalar(part.draw.width);
      }
      text(part.layer ?? ''); byte(part.negative ? 1 : 0);
      byte(part.geometry ? 1 : 0);
      if (part.geometry) {
        count(part.geometry.commands.length); for (const command of part.geometry.commands) byte(opcodes[command]);
        part.geometry.basis.forEach(count); count(part.geometry.points.length);
        for (const point of part.geometry.points) {
          byte(typeof point === 'number' ? 0 : 1);
          if (typeof point === 'number') count(point); else point.forEach(scalar);
        }
      }
      byte(part.pivot ? 1 : 0);
      if (part.pivot) { part.pivot.basis.forEach(count); part.pivot.weights.forEach(scalar); }
      byte(part.offsetX ? 1 : 0); if (part.offsetX) opticalScalar(part.offsetX);
    }
  };
  for (const name of ['weight', 'opsz']) {
    const axis = data.axes[name], [min, mid, max] = axis.map(Math.fround);
    if (!(min < mid && mid < max)) throw new RangeError('Compose requires distinct Float optical supports');
    if (parentAxes && String(axis) !== String(parentAxes[name])) {
      throw new RangeError(`Compose state "${stateName}" changes the optical axes`);
    }
    axis.forEach(scalar);
  }
  for (const variant of ['outline', 'filled']) {
    encodePaths(data.variants[variant].paths);
    const { parts, effects } = semantics.variants[variant];
    // Keep the v3 slot: v4 readers also accept earlier separate motion paths.
    // New exports reference contours in the sole static numeric path table.
    byte(0);
    encodeParts(parts);
    const entries = Object.entries(effects); count(entries.length);
    for (const [name, effect] of entries) {
      const { duration, tracks } = effect;
      if (Math.fround(duration) !== duration || !Number.isInteger(duration) || duration >= 2 ** 31) {
        throw new RangeError(`${name}: Compose requires an exactly representable whole duration in milliseconds`);
      }
      text(name); scalar(duration); scalar(effect.rest); byte(effect.parameter === 'elapsed-hours' ? 1 : 0); count(tracks.length);
      for (const { partId, property, stops } of tracks) {
        const index = parts.findIndex(part => part.id === partId), part = parts[index];
        if (!part) throw new TypeError(`Native effect references missing part: ${partId}`);
        if (property === 'rotate' && !part.pivot && part.opticalAnchor?.some(axis => axis.terms.length) && stops.some(([, angle]) => angle !== 0)) {
          throw new TypeError(`${partId}: Compose requires a fixed rotation anchor or a contour pivot`);
        }
        count(index); byte(['opacity','x','y','rotate','draw'].indexOf(property)); count(stops.length);
        let last = -Infinity;
        for (const [phase, value] of stops) {
          const time = Math.fround(phase);
          if (time <= last) throw new RangeError(`${partId}: Compose requires distinct Float stop times`);
          scalar(time); scalar(value); last = time;
        }
      }
    }
  }
  // Web's public state map wins. Once selected, a state is just its own artwork.
  const table = parentAxes ? {} : { ...semantics.states, ...symbol.states };
  for (const name of ['selected', 'unselected']) {
    if (!parentAxes && Object.hasOwn(symbol.states ?? {}, name)) throw new TypeError(`Compose reserves "${name}" for the icon variant`);
    delete table[name];
  }
  const states = Object.entries(table); count(states.length);
  for (const [name, state] of states) {
    if (!state.data && Object.hasOwn(symbol.states ?? {}, name)) throw new TypeError(`Compose state "${name}" needs compiled artwork`);
    const child = state.semantics;
    const nested = state.data && !(state.id === id && state.data === data && child?.variants === semantics.variants && child.calendar === semantics.calendar);
    text(name); text(state.id); byte(nested ? 1 : 0);
    if (nested) { const bytes = encodeNativeSymbol(state, data.axes, name); count(bytes.length); append(bytes); }
  }
  const calendar = semantics.calendar;
  byte(calendar ? 1 : 0);
  if (calendar) {
    text(calendar.key); encodePaths(calendar.digits); opticalScalar(calendar.spacing);
    for (const variant of ['outline', 'filled']) encodeParts(calendar.shells[variant]);
  }
  return finish();
}

const kotlinKeywords = new Set('as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while'.split(' '));

const symbolId = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
export function nativeSymbolSource(symbol, { packageName = 'pics.lab.icons.symbols', exportId = symbol.id } = {}) {
  if (!symbolId.test(symbol.id)) throw new TypeError('native symbol requires a safe family identifier');
  if (!/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/.test(packageName)) throw new TypeError('native export requires a Kotlin package name');
  if (!symbolId.test(exportId)) throw new TypeError('native export requires a safe export identifier');
  const bytes = encodeNativeSymbol(symbol), name = typeName(exportId);
  const property = lowerInitial(name), chunks = [];
  // Keep JVM string constants below 64 KiB; multiples of 3 don't pad interior chunks.
  for (let i = 0; i < bytes.length; i += 12_288) chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 12_288))));
  const kotlinPackage = packageName.split('.').map(segment => kotlinKeywords.has(segment) ? `\`${segment}\`` : segment).join('.');
  const source = `// Generated from SymbolSource. Do not edit.\npackage ${kotlinPackage}\n\nimport pics.lab.icons.SymbolData\nimport pics.lab.icons.decodeSymbolData\n\npublic val \`${property}\`: SymbolData get() = ${name}Storage.value\n\nprivate object ${name}Storage {\n    val value = decodeSymbolData("${symbol.id}", arrayOf(\n${chunks.map(chunk => `        "${chunk}"`).join(',\n')}\n    ))\n}\n`;
  return { file: `${name}Symbol.kt`, source, bytes };
}
