// @ts-expect-error Existing internal JS geometry owner.
import { pathBBox } from '../src/core/path-data.js';
// @ts-expect-error Existing internal JS geometry owner.
import { rotatePath } from '../src/core/anatomy-gen.js';
import { sha256Hex } from '../src/ir/sha256.js';

function fitViewport(svg: string): string {
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement as unknown as SVGSVGElement;
  const size = Number(root.getAttribute('width'));
  const scale = size / 24;
  let left = 0, top = 0, right = size, bottom = size;
  for (const path of root.querySelectorAll<SVGPathElement>('path[data-part]')) {
    // Black mask parts subtract ink. A hidden drawing guide reveals none.
    if (path.getAttribute('fill') === 'black' || path.getAttribute('stroke') === 'black' || path.getAttribute('opacity') === '0') continue;
    const mask = path.getAttribute('mask')?.slice(5, -1);
    if (mask && root.getElementById(mask)?.firstElementChild?.getAttribute('visibility') === 'hidden') continue;
    // The mounted geometry contains only rigid transforms. Rotate the path,
    // not its bounding rectangle: that would add empty space on every side.
    const transforms = path.transform.baseVal;
    let matrix = new DOMMatrix();
    for (let index = 0; index < transforms.numberOfItems; index++) matrix = matrix.multiply(transforms.getItem(index).matrix);
    const { a, b, e, f } = matrix;
    const angle = Math.atan2(b, a) * 180 / Math.PI;
    const d = path.getAttribute('d')!;
    const { minX, minY, maxX, maxY } = pathBBox(angle ? rotatePath(d, angle, 0, 0) : d);
    const stroke = Number(path.getAttribute('stroke-width')) / 2;
    left = Math.min(left, Math.floor((minX + e - stroke) * scale));
    top = Math.min(top, Math.floor((minY + f - stroke) * scale));
    right = Math.max(right, Math.ceil((maxX + e + stroke) * scale));
    bottom = Math.max(bottom, Math.ceil((maxY + f + stroke) * scale));
  }
  if (left === 0 && top === 0 && right === size && bottom === size) return svg;
  // Grow the file in whole output pixels, keeping the requested optical scale.
  const width = right - left, height = bottom - top;
  root.setAttribute('viewBox', [left, top, width, height].map(value => value / scale).join(' '));
  root.setAttribute('width', String(width)); root.setAttribute('height', String(height));
  return root.outerHTML;
}

export function svgForExport(frame: string): string {
  const svg = fitViewport(frame);
  const references = /(\sid="|url\(#)(lab-icon-[^")]+)/g;
  const ids = new Map<string, number>();
  // The preview reuses IDs as its pose changes. A file must own its mask.
  const canonical = svg.replace(references, (_, start: string, id: string) => {
    if (!ids.has(id)) ids.set(id, ids.size);
    return start + 'lab-icon-' + ids.get(id);
  });
  if (!ids.size) return svg;
  const scope = sha256Hex(canonical).slice(0, 20);
  return canonical.replace(references, (_, start: string, id: string) => start + id + '-' + scope);
}
