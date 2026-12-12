/**
 * scripts/lib/ink-raster.js — детерминированный path-aware растр чернил.
 *
 * Почему отдельный модуль: SVG применяет fill-rule к каждому <path> отдельно,
 * затем объединяет визуальные чернила элементов. Конкатенация d-строк меняет
 * математику: перекрытие двух самостоятельных path ошибочно вырезается under
 * evenodd. Все видящие гейты должны пользоваться одной моделью рендера.
 */

import { renderedPathEntries } from '../../src/core/icon-geometry.js';
import { samplePolylines } from './curve-sampling.js';

const EPS = 1e-9;
export const DEFAULT_RASTER_PHASES = Object.freeze([
  Object.freeze([0.25, 0.25]),
  Object.freeze([0.75, 0.25]),
  Object.freeze([0.25, 0.75]),
  Object.freeze([0.75, 0.75]),
]);

function assertRasterOptions({ width, height, step, phaseX, phaseY }) {
  if (!(Number.isFinite(width) && width > 0)) throw new Error(`ink-raster: width должен быть > 0; найдено ${width}`);
  if (!(Number.isFinite(height) && height > 0)) throw new Error(`ink-raster: height должен быть > 0; найдено ${height}`);
  if (!(Number.isFinite(step) && step > 0)) throw new Error(`ink-raster: step должен быть > 0; найдено ${step}`);
  for (const [name, value] of [['phaseX', phaseX], ['phaseY', phaseY]]) {
    if (!(Number.isFinite(value) && value >= 0 && value < 1)) {
      throw new Error(`ink-raster: ${name} обязан быть в [0, 1); найдено ${value}`);
    }
  }
}

// Строки идут в порядке возрастания y. Полуоткрытый интервал [minY, maxY)
// назначает общую вершину соседних рёбер одной стороне пересечения.
function scanEdges(polys) {
  const edges = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if (!a || !b) continue;
      const minY = Math.min(a[1], b[1]);
      const maxY = Math.max(a[1], b[1]);
      if (minY < maxY) edges.push({ a, b, minY, maxY });
    }
  }
  return edges.sort((left, right) => left.minY - right.minY);
}

function crossingsAt(scan, y) {
  const { edges, active } = scan;
  while (scan.next < edges.length && edges[scan.next].minY <= y) {
    active.push(edges[scan.next++]);
  }
  const crossings = [];
  let count = 0;
  for (const edge of active) {
    if (edge.maxY <= y) continue;
    active[count++] = edge;
    const { a, b } = edge;
    const x = a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
    crossings.push({ x, winding: b[1] > a[1] ? 1 : -1 });
  }
  active.length = count;
  crossings.sort((a, b) => a.x - b.x);
  return crossings;
}

/** Группировка совпадающих пересечений нужна для касаний и общих вершин. */
function crossingGroups(crossings) {
  const groups = [];
  for (const crossing of crossings) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(last.x - crossing.x) <= EPS) {
      last.count++;
      last.winding += crossing.winding;
    } else {
      groups.push({ x: crossing.x, count: 1, winding: crossing.winding });
    }
  }
  return groups;
}

/** Интервалы чернил одного path на строке y под его собственным fill-rule. */
function inkIntervals(scan, y, fillRule) {
  const groups = crossingGroups(crossingsAt(scan, y));
  if (groups.length < 2) return [];

  const intervals = [];
  let state = 0;
  let previousX = groups[0].x;

  for (const group of groups) {
    const inside = fillRule === 'evenodd' ? state % 2 !== 0 : state !== 0;
    if (inside && group.x - previousX > EPS) intervals.push([previousX, group.x]);
    state = fillRule === 'evenodd' ? (state + group.count) % 2 : state + group.winding;
    previousX = group.x;
  }
  return intervals;
}

function paintIntervals(mask, row, cols, step, phaseX, intervals, value) {
  for (const [startX, endX] of intervals) {
    // Центры ровно на границе не считаем чернилами: boundary не имеет площади,
    // а четыре фазы ниже выявляют зависимость результата от квантования.
    const first = Math.max(0, Math.ceil(startX / step - phaseX + EPS));
    const afterLast = Math.min(cols, Math.ceil(endX / step - phaseX - EPS));
    if (first < afterLast) mask.fill(value, row * cols + first, row * cols + afterLast);
  }
}

/**
 * Растеризация списка самостоятельных SVG path. Каждый path сначала получает
 * собственную маску по своему fill-rule. По умолчанию маски объединяются OR,
 * как source-over у одноцветных непрозрачных элементов. Явный
 * `operation:'subtract'` очищает чернила и моделирует mask-subtract как
 * `base - union(subtractors)`: перекрывающиеся негативные части не превращаются
 * в XOR, как произошло бы при наивной конкатенации под evenodd.
 *
 * @param {Array<{d:string, fillRule?:'evenodd'|'nonzero', operation?:'union'|'subtract'}>} entries
 * @returns {{mask:Uint8Array, cols:number, rows:number, step:number, phase:[number,number]}}
 */
export function rasterizePathEntries(entries, options = {}) {
  return rasterizeWithSampler(entries, options, samplePathEntries);
}

function samplePathEntries(entries, stepsPerSeg) {
  return entries.map((entry, index) => {
    if (!entry || typeof entry.d !== 'string' || entry.d.trim() === '') {
      throw new Error(`ink-raster: path ${index} не несёт d`);
    }
    const fillRule = entry.fillRule === 'evenodd' ? 'evenodd' : 'nonzero';
    return {
      fillRule,
      operation: entry.operation === 'subtract' ? 'subtract' : 'union',
      edges: scanEdges(samplePolylines(entry.d, stepsPerSeg).filter((poly) => poly.length > 2)),
    };
  });
}

function rasterizeWithSampler(
  entries,
  {
    width = 24,
    height = width,
    step = 0.12,
    phaseX = 0.5,
    phaseY = 0.5,
    stepsPerSeg = 24,
  } = {},
  sample,
) {
  assertRasterOptions({ width, height, step, phaseX, phaseY });
  if (!Number.isInteger(stepsPerSeg) || stepsPerSeg < 1) {
    throw new Error(`ink-raster: stepsPerSeg обязан быть положительным целым; найдено ${stepsPerSeg}`);
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('ink-raster: entries обязан быть непустым массивом path');
  }

  const cols = Math.ceil(width / step);
  const rows = Math.ceil(height / step);
  const mask = new Uint8Array(cols * rows);
  const sampled = sample(entries, stepsPerSeg);
  // union(все положительные пути) − union(все вычитаемые), при любом порядке входа.
  for (const operation of ['union', 'subtract']) {
    const value = operation === 'union' ? 1 : 0;
    for (const path of sampled) {
      if (path.operation !== operation) continue;
      const scan = { edges: path.edges, active: [], next: 0 };
      for (let row = 0; row < rows; row++) {
        const y = (row + phaseY) * step;
        if (y >= height) break;
        paintIntervals(mask, row, cols, step, phaseX, inkIntervals(scan, y, path.fillRule), value);
      }
    }
  }

  return { mask, cols, rows, step, phase: [phaseX, phaseY] };
}

/** Растр сырого SVG через единый parser renderedPathEntries(). */
export function rasterizeSvgInk(svgContent, options = {}) {
  return rasterizePathEntries(renderedPathEntries(svgContent), options);
}

/**
 * Маркировка связных областей произвольной бинарной маски.
 *
 * Возвращаем не только площади, но и labels каждой клетки: adjacency-гейту
 * нужно доказуемо назначить именованные части конкретной компоненте baseline,
 * а не угадывать компоненту по bbox/порядку path.
 */
export function labelMaskFeatures(mask, cols, rows, { eightConnected = true } = {}) {
  if (!(mask instanceof Uint8Array) || mask.length !== cols * rows) {
    throw new Error('ink-raster: mask не согласован с cols×rows');
  }
  const labels = new Int32Array(mask.length).fill(-1);
  const stack = new Int32Array(mask.length);
  const features = [];

  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start] !== -1) continue;
    const id = features.length;
    let cells = 0;
    let touchesFrame = false;
    let minRow = rows;
    let minCol = cols;
    let maxRow = -1;
    let maxCol = -1;
    let sumRow = 0;
    let sumCol = 0;
    let top = 0;
    stack[top++] = start;
    labels[start] = id;

    while (top > 0) {
      const index = stack[--top];
      cells++;
      const row = Math.floor(index / cols);
      const col = index % cols;
      sumRow += row;
      sumCol += col;
      if (row < minRow) minRow = row;
      if (col < minCol) minCol = col;
      if (row > maxRow) maxRow = row;
      if (col > maxCol) maxCol = col;
      if (row === 0 || col === 0 || row === rows - 1 || col === cols - 1) touchesFrame = true;

      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          if (!eightConnected && dr !== 0 && dc !== 0) continue;
          const rr = row + dr;
          const cc = col + dc;
          if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
          const next = rr * cols + cc;
          if (mask[next] && labels[next] === -1) {
            labels[next] = id;
            stack[top++] = next;
          }
        }
      }
    }
    features.push({
      id,
      cells,
      touchesFrame,
      bbox: { minRow, minCol, maxRow, maxCol },
      centroidCell: [sumCol / cells, sumRow / cells],
    });
  }
  return { labels, features };
}

// Для площадей не нужны метки клеток, центроиды и границы компонент.
// Объединяем горизонтальные полосы: 4-связность требует общей колонки,
// 8-связность допускает сдвиг на одну колонку.
function componentAreas(mask, cols, rows, ink, eightConnected, excludeFrame) {
  const parents = [], sizes = [], frames = [];
  let previous = [];
  const root = (id) => {
    while (parents[id] !== id) {
      parents[id] = parents[parents[id]];
      id = parents[id];
    }
    return id;
  };
  for (let row = 0; row < rows; row++) {
    const current = [];
    let previousIndex = 0;
    for (let col = 0; col < cols;) {
      if (Boolean(mask[row * cols + col]) !== ink) { col++; continue; }
      const start = col;
      while (col < cols && Boolean(mask[row * cols + col]) === ink) col++;
      const end = col - 1;
      const id = parents.length;
      parents.push(id);
      sizes.push(end - start + 1);
      frames.push(row === 0 || row === rows - 1 || start === 0 || end === cols - 1);
      const margin = eightConnected ? 1 : 0;
      while (previousIndex < previous.length && previous[previousIndex].end < start - margin) previousIndex++;
      for (let index = previousIndex; index < previous.length && previous[index].start <= end + margin; index++) {
        const left = root(id), right = root(previous[index].id);
        if (left === right) continue;
        parents[right] = left;
        sizes[left] += sizes[right];
        frames[left] ||= frames[right];
      }
      current.push({ start, end, id });
    }
    previous = current;
  }
  const areas = [];
  for (let id = 0; id < parents.length; id++) {
    if (parents[id] === id && (!excludeFrame || !frames[id])) areas.push(sizes[id]);
  }
  return areas;
}

/**
 * Цифровая топология: чернила 8-связны, негатив 4-связен. Двойственная
 * связность не позволяет диагональному касанию одновременно соединять оба слоя.
 */
export function topologyOfMask({ mask, cols, rows, step }) {
  if (!(mask instanceof Uint8Array) || mask.length !== cols * rows) {
    throw new Error('ink-raster: mask не согласован с cols×rows');
  }
  const cellArea = step * step;
  const components = componentAreas(mask, cols, rows, true, true, false)
    .map((cells) => cells * cellArea);
  const holes = componentAreas(mask, cols, rows, false, false, true)
    .map((cells) => cells * cellArea);
  return {
    components: components.sort((a, b) => b - a),
    holes: holes.sort((a, b) => b - a),
  };
}

export function topologyOfSvg(svgContent, options = {}) {
  return topologyOfMask(rasterizeSvgInk(svgContent, options));
}

export function significantTopology(topology, minFeatureArea = 0) {
  if (!(Number.isFinite(minFeatureArea) && minFeatureArea >= 0)) {
    throw new Error(`ink-raster: minFeatureArea обязан быть >= 0; найдено ${minFeatureArea}`);
  }
  return {
    components: topology.components.filter((area) => area >= minFeatureArea).length,
    holes: topology.holes.filter((area) => area >= minFeatureArea).length,
  };
}

/**
 * Один topology verdict недостаточен: узкая щель может попасть между центрами
 * клеток. Четыре фиксированные фазы превращают зависимость от растра в явный
 * дефект, а не случайный зелёный результат.
 */
export function topologyAcrossPhases(
  entries,
  { phases = DEFAULT_RASTER_PHASES, minFeatureArea = 0, ...rasterOptions } = {},
) {
  // Кривые одной геометрии готовим один раз; каждая фаза получает полный растр.
  // Подготовка живёт в этом отчёте: следующий вызов видит правки входных путей.
  let sampled;
  let sampledStepsPerSeg;
  const prepare = (paths, stepsPerSeg) => {
    if (sampled === undefined || sampledStepsPerSeg !== stepsPerSeg) {
      sampled = samplePathEntries(paths, stepsPerSeg);
      sampledStepsPerSeg = stepsPerSeg;
    }
    return sampled;
  };
  const samples = phases.map(([phaseX, phaseY]) => {
    const raster = rasterizeWithSampler(entries, { ...rasterOptions, phaseX, phaseY }, prepare);
    const topology = topologyOfMask(raster);
    return { phase: [phaseX, phaseY], topology, significant: significantTopology(topology, minFeatureArea) };
  });
  const signatures = samples.map(({ significant }) => `${significant.components}:${significant.holes}`);
  return {
    stable: signatures.every((signature) => signature === signatures[0]),
    signatures,
    samples,
  };
}
