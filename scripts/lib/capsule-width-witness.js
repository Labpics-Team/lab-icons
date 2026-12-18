/** Независимый reader исходного SVG: сохраняет controls, subpaths и явный Z. */
function rawCapsuleContours(d) {
  if (typeof d !== 'string' || !d.length) throw new TypeError('Нужен authored path.');
  const tokens = [], expression = /[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g;
  let end = 0;
  for (const match of d.matchAll(expression)) {
    if (!/^[\s,]*$/.test(d.slice(end, match.index))) throw new TypeError('Некорректный path token.');
    tokens.push(match[0]); end = match.index + match[0].length;
  }
  if (!/^[\s,]*$/.test(d.slice(end))) throw new TypeError('Некорректное окончание path.');
  const counts = { M: 2, L: 2, C: 6, Q: 4, H: 1, V: 1 }, contours = [];
  let cursor = 0, command, point = [0, 0], start;
  while (cursor < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[cursor])) command = tokens[cursor++];
    const kind = command?.toUpperCase(), relative = command !== kind;
    if (kind === 'Z') {
      if (!start || contours.at(-1)?.at(-1)?.cmd === 'Z') throw new TypeError('Лишний Z.');
      contours.at(-1).push({ cmd: 'Z', values: [] }); point = [...start]; start = null; command = null;
      continue;
    }
    const count = counts[kind];
    if (!count || cursor + count > tokens.length) throw new TypeError('Неподдержанная либо неполная команда.');
    const values = tokens.slice(cursor, cursor + count).map(Number); cursor += count;
    if (!values.every(Number.isFinite)) throw new TypeError('Нужны конечные operands.');
    if (kind === 'H' || kind === 'V') {
      const axis = kind === 'H' ? 0 : 1, target = [...point]; target[axis] = values[0] + (relative ? point[axis] : 0);
      values.splice(0, values.length, ...target);
    } else if (relative) {
      for (let i = 0; i < values.length; i++) values[i] += point[i % 2];
    }
    if (kind === 'M') {
      if (start) throw new TypeError('Контур обязан иметь явный Z.');
      contours.push([]); start = values.slice(-2); command = relative ? 'l' : 'L';
    } else if (!start) throw new TypeError('Контур начинается с M.');
    contours.at(-1).push({ cmd: kind === 'H' || kind === 'V' ? 'L' : kind, values }); point = values.slice(-2);
  }
  if (start || !contours.length || contours.some(contour => contour.at(-1).cmd !== 'Z')) throw new TypeError('Незамкнутый контур.');
  return contours;
}

/** Width law сверяется с raw authored operands, без coefficient packet/compiler parser. */
export function matchesAuthoredCapsulePath(before, after, width) {
  try {
    if (!Number.isFinite(width) || width <= 0 || width > 1) return false;
    const source = rawCapsuleContours(before), changed = rawCapsuleContours(after);
    if (source.length < 1 || source.length > 2 || changed.length !== source.length) return false;
    const spans = source.map(contour => {
      const xs = contour.flatMap(segment => segment.values.filter((_, index) => index % 2 === 0));
      const low = Math.min(...xs), high = Math.max(...xs);
      return { width: high - low, center: (low + high) / 2 };
    });
    return source.every((contour, index) => {
      const original = spans[index], targetWidth = index === 0 ? original.width * width
        : original.width - spans[0].width * (1 - width);
      const factor = targetWidth / original.width;
      return original.width > 0 && targetWidth > 0 && contour.length === changed[index].length && contour.every((segment, part) => {
        const actual = changed[index][part];
        return segment.cmd === actual.cmd && segment.values.length === actual.values.length && segment.values.every((value, coordinate) => {
          const expected = coordinate % 2 ? value : original.center + (value - original.center) * factor;
          return Math.abs(actual.values[coordinate] - expected) < 1e-10;
        });
      });
    });
  } catch { return false; }
}
