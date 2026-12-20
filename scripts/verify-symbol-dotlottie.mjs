import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { installedBrowserInputs } from './lib/installed-browser-inputs.mjs';
import { authoringTransitionSource, readAuthoringExample } from './lib/authoring-tutorial.js';

const root = fileURLToPath(new URL('..', import.meta.url)), output = process.env.LAB_ICONS_EVIDENCE_DIR ?? join(root, 'preview/symbol-dotlottie');
mkdirSync(output, { recursive: true });
const wasm = readFileSync(join(root, 'node_modules/@lottiefiles/dotlottie-web/dist/dotlottie-player.wasm')).toString('base64');
const authoring = readAuthoringExample(root);
const source = `
${authoringTransitionSource(authoring)}
import { DotLottie } from '@lottiefiles/dotlottie-web';
import { exportLottie, packDotLottie } from '@labpics/icons/lottie';
import calendar from '@labpics/icons/symbols/calendar-number';
import time from '@labpics/icons/symbols/time';
import reload from '@labpics/icons/symbols/reload';
import checkmark from '@labpics/icons/symbols/checkmark-circle';
import volume from '@labpics/icons/states/volume';
DotLottie.setWasmUrl('data:application/wasm;base64,${wasm}');
const assert = (value, message) => { if (!value) throw new Error(message); };
async function mount(data, width, height) {
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  canvas.style.width = width + 'px'; canvas.style.height = height + 'px'; document.body.append(canvas);
  const player = new DotLottie({ canvas, data, autoplay: false, loop: false, volume: 0,
    renderConfig: { devicePixelRatio: 1, autoResize: false, freezeOnOffscreen: false } });
  await new Promise((resolve, reject) => { player.addEventListener('load', resolve); player.addEventListener('loadError', reject); });
  return { player, canvas, dispose() { player.destroy(); canvas.remove(); } };
}
const readPixels = canvas => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
function comparePixels(a, b) {
  let maximum = 0, ink = 0;
  for (let index = 0; index < a.length; index++) {
    maximum = Math.max(maximum, Math.abs(a[index] - b[index]));
    if (index % 4 === 3) ink += a[index];
  }
  return { maximum, ink };
}
const alphaAt = (pixels, animation) => (x, y) => {
  const [offsetX, offsetY] = animation.meta.labIcons.offset;
  return pixels[4 * (Math.floor((y + offsetY) * 4) * animation.w * 4 + Math.floor((x + offsetX) * 4)) + 3];
};
// The Filled compass cuts out the moving needle but retains the positive pin.
const compass = compileDesignSymbol({ icon: 'client-compass', master: ({ variant }) => {
  const center = { id: 'center', kind: 'canvas', at: 'center' }, paint = { kind: 'fill' }, filled = variant === 'filled';
  const basePartIds = filled ? ['shell'] : ['shell', 'needle'];
  const cut = filled ? 'needle' : 'pin', target = filled ? 'shell' : 'needle';
  const decorators = [{ id: 'cut', kind: 'knockout', partId: cut, targetPartIds: [target] }];
  if (filled) decorators.push({ id: 'pivot', kind: 'overlay', partId: 'pin', targetPartIds: ['shell'] });
  return { version: 1, anchors: [center], decorators, negativeSpace: [],
    composition: { kind: 'mask-subtract', basePartIds, subtractPartIds: [cut] },
    parts: [
      { id: 'shell', role: 'body', geometry: { kind: 'circle', center: 'center', radius: filled ? .43 : .39 },
        paint: filled ? paint : { kind: 'stroke', width: .08 } },
      { id: 'needle', role: filled ? 'decorator' : 'control', anchor: 'center', paint,
        geometry: { kind: 'ellipse', center: 'center', rx: .24, ry: .13, rotation: -45 } },
      { id: 'pin', role: filled ? 'content' : 'decorator', paint, geometry: { kind: 'circle', center: 'center', radius: .06 } },
    ],
  };
}, gestures: { orient: { duration: 480, tracks: [{ partId: 'needle', property: 'rotate', stops: [[0, 0], [1, 69]] }] } } });
const verifyCompassInk = (alpha, variant, progress, still) => {
  assert(variant === 'filled' ? alpha(12, 12) >= 92 : alpha(12, 12) === 0,
    'The moving needle must not erase the Filled pin or paint over the Outline pin');
  assert(alpha(12, 3) === still(12, 3), 'The fixed compass shell cannot move');
  if (progress === 1) assert(Math.abs(alpha(15, 9) - still(15, 9)) > 45, 'The needle changes bearing');
};
async function run() {
  await DotLottie.preload();
  const receipts = [], date = day => new Date(Date.UTC(2026, 0, day, 12));
  for (const variant of ['outline', 'filled']) for (const [symbol, request, verifyInk] of [
    [time, { gesture: 'advance', from: -.5, to: 2.5, duration: 1000 }],
    [time, { transition: { from: { weight: 300, opsz: 48 }, to: { weight: 600, opsz: 16 } }, duration: 300 }],
    [checkmark, { gesture: 'draw', duration: 300 }],
    [calendar, { date: date(8), timeZone: 'UTC', transition: { from: {}, to: { date: date(28) } }, duration: 300 }],
    [volume, { transition: { from: { state: 'high' }, to: { state: 'mute' } }, duration: 300 }],
    [beaconStates, beaconTransition, verifyBeaconInk],
    [compass, { gesture: 'orient', size: 16, weight: 520 }, verifyCompassInk],
  ]) {
    const exported = exportLottie(symbol, { ...request, variant, color: '#0000005e' }); assert(exported.ok, JSON.stringify(exported));
    const animation = exported.animation, width = animation.w * 4, height = animation.h * 4;
    const packed = packDotLottie(animation);
    const zip = await mount(packed.buffer, width, height), json = await mount(JSON.stringify(animation), width, height);
    assert(zip.player.isLoaded && json.player.isLoaded, 'player must load both formats');
    let reference;
    if (verifyInk) {
      // Canvas can round a luminance matte differently to SVG; compare with its own still image.
      const { transition, duration, gesture, ...optics } = request;
      const still = exportLottie(symbol, { ...optics, ...transition?.from, variant, color: '#0000005e' });
      assert(still.ok, JSON.stringify(still));
      const { animation: initial } = still;
      const rest = await mount(JSON.stringify(initial), initial.w * 4, initial.h * 4);
      reference = alphaAt(readPixels(rest.canvas), initial);
      rest.dispose();
    }
    const inks = [];
    for (const progress of [0, .125, .25, .437, .5, .75, 1]) {
      const frame = animation.meta.labIcons.terminalFrame * progress;
      zip.player.setFrame(frame); json.player.setFrame(frame);
      const a = readPixels(zip.canvas), b = readPixels(json.canvas);
      const { maximum, ink } = comparePixels(a, b);
      verifyInk?.(alphaAt(a, animation), variant, progress, reference);
      receipts.push({ symbol: symbol.id, variant, motion: request.gesture ?? 'transition', progress, maximum, ink, archiveBytes: packed.length });
      inks.push(ink);
      assert(maximum === 0, 'dotLottie must render the same JSON: ' + JSON.stringify(receipts.at(-1)));
      if (progress === 1) assert(ink > 0, 'terminal pose must be visible');
    }
    assert(new Set(inks).size > 1, 'setFrame must change the rendered pose');
    if (symbol === checkmark) {
      assert(variant === 'filled' ? inks[0] > inks.at(-1) : inks[0] < inks.at(-1), 'draw must subtract in Filled and add in Outline');
      // Black visible ink is indistinguishable by RGB from a black cutout.
      // Compare a live recolor on the held frame with its separately exported reference.
      const color = '#e9ecf55e', target = [233 / 255, 236 / 255, 245 / 255];
      const other = exportLottie(symbol, { ...request, variant, color });
      assert(other.ok, 'The same pose must export in the alternate theme');
      const reference = await mount(JSON.stringify(other.animation), width, height);
      const frame = animation.meta.labIcons.terminalFrame * .437;
      zip.player.setFrame(frame);
      reference.player.setFrame(frame);
      const held = zip.player.currentFrame, before = readPixels(zip.canvas);
      assert(zip.player.getSlotType('ink') === 'color' && zip.player.setColorSlot('ink', target), 'The installed player must accept the visible ink slot');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const after = readPixels(zip.canvas);
      assert(zip.player.currentFrame === held && comparePixels(after, readPixels(reference.canvas)).maximum === 0 &&
        after.some((value, i) => value !== before[i]) && after.every((value, i) => i % 4 !== 3 || value === before[i]),
      'Changing the theme must recolor the held frame without changing its cutout, alpha or time');
      reference.dispose();
    }
    zip.dispose(); json.dispose();
  }
  // The full orbit needs room to turn, but off-curve handles must not shrink Reload in a normal slot.
  for (const [size, weight, minimum] of [[16, 570, 55], [24, 600, 110]]) {
    const result = exportLottie(reload, { variant: 'filled', size, weight, gesture: 'cycle' });
    assert(result.ok, JSON.stringify(result));
    const { animation } = result;
    assert(animation.w === 28 && animation.h === 28, 'Reload must fit its painted orbit, not its enlarged control hull');
    const packed = packDotLottie(animation);
    const view = await mount(packed.buffer, size, size);
    const opening = readPixels(view.canvas);
    view.player.setFrame(animation.meta.labIcons.terminalFrame * .437);
    const turning = readPixels(view.canvas);
    for (const channels of [opening, turning]) {
      const covered = channels.filter((alpha, index) => index % 4 === 3 && alpha >= 128).length;
      assert(covered >= minimum, 'The same Reload artwork must stay legible in a ' + size + 'px slot');
    }
    assert(comparePixels(opening, turning).maximum > 0, 'The fitted Reload must still turn');
    view.dispose();
    const orbit = await mount(packed.buffer, animation.w * 4, animation.h * 4);
    orbit.player.setFrame(animation.meta.labIcons.terminalFrame / 8);
    const [x, y] = animation.meta.labIcons.offset.map(offset => offset * 4);
    const outsideOrigin = readPixels(orbit.canvas).some((alpha, index) => {
      if (index % 4 !== 3 || alpha < 128) return false;
      const column = (index >> 2) % orbit.canvas.width, row = Math.floor((index >> 2) / orbit.canvas.width);
      return column < x || column >= x + 96 || row < y || row >= y + 96;
    });
    assert(outsideOrigin, 'A tighter frame must still paint the orbit outside the original viewBox');
    orbit.dispose();
  }
  // An ordinary player fits the archive to the app's slot, not to logicalViewBox.
  const fade = { partId: 'signal', property: 'opacity', stops: [[0, 1], [.5, .8], [1, 0]] };
  const dismiss = compileDesignSymbol({ icon: beacon.id, master: at => beaconMaster(at, .55), gestures: {
    fade: { duration: 320, tracks: [fade] },
    dismiss: { duration: 320, tracks: [fade, { partId: 'signal', property: 'x', stops: [[0, 0], [.5, .9], [1, 1.3]] }] },
  } });
  for (const variant of ['outline', 'filled']) for (const [symbol, reference, gesture, slot] of [
    [reload, {}, 'cycle', 160],
    [dismiss, { gesture: 'fade', reducedMotion: true }, 'dismiss', 16],
  ]) {
    const optics = { variant, size: 16, weight: 500, opsz: 'auto' };
    const still = exportLottie(symbol, { ...optics, ...reference });
    const reduced = exportLottie(symbol, { ...optics, gesture, reducedMotion: true });
    assert(still.ok && reduced.ok, symbol.id + ' must export both reference and reduced poses');
    const packed = packDotLottie(reduced.animation);
    const expected = await mount(JSON.stringify(still.animation), slot, slot);
    const actual = await mount(packed.buffer, slot, slot);
    const { maximum, ink } = comparePixels(readPixels(actual.canvas), readPixels(expected.canvas));
    assert(ink > 0 && maximum === 0, 'Frozen ' + gesture + ' must keep the size and position of the visible ' + variant + ' pose');
    if (symbol === dismiss) {
      const visible = exportLottie(symbol, { ...optics, gesture, to: .5, reducedMotion: true });
      const full = exportLottie(symbol, { ...optics, gesture });
      assert(visible.ok && full.ok && visible.animation.w > reduced.animation.w && full.animation.w > reduced.animation.w,
        'Visible and animated signals still need space to leave the authoring canvas');
      for (const [result, progress] of [[visible, 0], [full, .5]]) {
        const { animation } = result, width = animation.w * 4;
        const view = await mount(packDotLottie(animation).buffer, width, animation.h * 4);
        view.player.setFrame(animation.meta.labIcons.terminalFrame * progress);
        const firstOutside = (24 + animation.meta.labIcons.offset[0]) * 4;
        const outsideInk = readPixels(view.canvas).some((alpha, index) =>
          index % 4 === 3 && (index - 3) / 4 % width >= firstOutside && alpha > 24);
        view.dispose();
        assert(outsideInk, 'The signal outside the authoring canvas must remain visible');
      }
    }
    receipts.push({ symbol: symbol.id, variant, motion: 'reduced-motion', gesture, progress: 1, maximum, ink, archiveBytes: packed.length });
    actual.dispose(); expected.dispose();
  }
  // The cutout leaves the body at mid-gesture. Only its original central aperture can change.
  const shutter = compileDesignSymbol({ icon: beacon.id, master: at => beaconMaster(at, .55), gestures: {
    shutter: { duration: 320, variants: ['filled'], tracks: [
      { partId: 'window', property: 'x', stops: [[0, 0], [.5, .65], [1, 0]] },
    ] },
  } });
  for (const [size, weight] of [[16, 500], [48, 360]]) {
    const optics = { variant: 'filled', size, weight };
    const still = exportLottie(shutter, optics), full = exportLottie(shutter, { ...optics, gesture: 'shutter' });
    const reduced = exportLottie(shutter, { ...optics, gesture: 'shutter', to: .5, reducedMotion: true });
    assert(still.ok && full.ok && reduced.ok && reduced.animation.op === 1,
      'The shutter must export both live motion and the selected one-frame pose');
    const viewport = a => [a.w, a.h, ...a.meta.labIcons.offset, ...a.meta.labIcons.logicalViewBox];
    const expected = viewport(still.animation);
    assert([full, reduced].every(result => viewport(result.animation).every((value, i) => value === expected[i])),
      'A moving cutout must not change the public canvas in a ' + size + 'px slot (width ' + full.animation.w + ' vs ' + still.animation.w + ')');

    const archive = packDotLottie(full.animation);
    const open = await mount(JSON.stringify(still.animation), size, size);
    const play = await mount(archive.buffer, size, size);
    const frozen = await mount(packDotLottie(reduced.animation).buffer, size, size);
    const rest = readPixels(open.canvas), center = (size * (size / 2) + size / 2) * 4 + 3;
    const frame = pixels => pixels.filter((_, offset) => {
      const index = Math.floor(offset / 4), x = index % size, y = Math.floor(index / size), inset = size / 4;
      return x < inset || x >= size - inset || y < inset || y >= size - inset;
    });
    const surround = frame(rest);
    const stationary = pixels => comparePixels(surround, frame(pixels)).maximum === 0;
    const { terminalFrame } = full.animation.meta.labIcons;
    assert(comparePixels(rest, readPixels(play.canvas)).maximum === 0, 'The opening frame must have the still pose size');
    play.player.setFrame(terminalFrame / 2);
    const closed = readPixels(play.canvas), { maximum, ink } = comparePixels(closed, readPixels(frozen.canvas));
    assert(rest[center] === 0 && closed[center] > 0 && maximum === 0,
      'The moving cutout must close and its reduced pose must match');
    assert(stationary(closed), 'Every pixel outside the aperture must stay fixed');
    // Move both versions of the closed frame together; agreement alone would miss this one-pixel error.
    const shifted = new Uint8ClampedArray(closed.length);
    shifted.set(closed.subarray(0, -size * 4), size * 4);
    assert(!stationary(shifted), 'The frame comparison must detect a shared one-pixel shift');
    play.player.setFrame(terminalFrame);
    assert(comparePixels(rest, readPixels(play.canvas)).maximum === 0, 'Reopening must restore the still pose');
    receipts.push({ symbol: shutter.id, variant: 'filled', motion: 'shutter', size, maximum, ink, archiveBytes: archive.length });
    open.dispose(); play.dispose(); frozen.dispose();
  }
  window.result = receipts;
}
run().catch(error => { window.failure = error?.stack ?? JSON.stringify(error); });
`;
const bundle = await build({ stdin: { contents: source, resolveDir: process.env.LAB_ICONS_CONSUMER_DIR ?? root, sourcefile: 'dotlottie-consumer.ts' },
  absWorkingDir: root, nodePaths: [join(root, 'node_modules')], bundle: true, format: 'esm', write: false, metafile: true, target: 'es2022' });
writeFileSync(join(output, 'inputs.json'), JSON.stringify(installedBrowserInputs(bundle.metafile, root, process.env.LAB_ICONS_CONSUMER_DIR), null, 2) + '\n');
let browser;
try {
  browser = await chromium.launch({ ...(existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }), headless: true, args: ['--mute-audio'] });
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><html><body><script type="module">${bundle.outputFiles[0].text.replaceAll('</script', '<\\/script')}</script></body></html>`);
  await page.waitForFunction(() => window.result || window.failure, undefined, { timeout: 60000 });
  const result = await page.evaluate(() => window.result ?? { error: window.failure });
  assert(Array.isArray(result), JSON.stringify(result)); assert.equal(result.length, 104);
  writeFileSync(join(output, 'receipt.json'), JSON.stringify(result, null, 2) + '\n');
  const summary = { player: '@lottiefiles/dotlottie-web@0.83.2', browser: browser.version(), comparisons: result.length, maxDelta: Math.max(...result.map(item => item.maximum)) };
  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary));
} finally { await browser?.close(); }
