export type LineDirection = readonly [number, number];

/** An upper bound on the padding fraction on each axis for a flat-cap stroke through
 * linearly interpolated directions. A normal can reach an axis extremum
 * between supports only when the corresponding tangent component changes sign. */
export function strokeProjection(directions: readonly (LineDirection | undefined)[]): readonly [number, number] {
  let x = 0, y = 0, signsX = 0, signsY = 0;
  for (const direction of directions) {
    if (!direction) return [1, 1];
    const [dx, dy] = direction;
    const length = Math.hypot(dx, dy);
    if (!length || !Number.isFinite(length)) return [1, 1];
    x = Math.max(x, Math.abs(dy) / length);
    y = Math.max(y, Math.abs(dx) / length);
    signsX |= dx < 0 ? 1 : dx > 0 ? 2 : 0;
    signsY |= dy < 0 ? 1 : dy > 0 ? 2 : 0;
  }
  return [signsX === 3 ? 1 : x, signsY === 3 ? 1 : y];
}

export type InkBounds = { minX: number; minY: number; maxX: number; maxY: number };

export function padStroke(box: InkBounds, half: number, [x, y]: readonly [number, number]): InkBounds {
  return { minX: box.minX - half * x, minY: box.minY - half * y,
    maxX: box.maxX + half * x, maxY: box.maxY + half * y };
}
