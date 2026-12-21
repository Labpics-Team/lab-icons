import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { unzipSync } from 'fflate';
import { exportLottie } from '@labpics/icons/lottie';
import calendar from '@labpics/icons/states/calendar';
import clockSymbol from '@labpics/icons/symbols/time';
import notification from '@labpics/icons/symbols/notifications-unread';
import { parseDocumentation } from './lib/docs-markdown.js';

function playbackFinished(end) {
  return document.querySelector('#progress').value === String(end)
    && document.querySelector('#play-label').textContent === 'Воспроизвести';
}

async function verifyPlaybackBoundaries(browser, base) {
  const context = await browser.newContext({ reducedMotion: 'no-preference', acceptDownloads: true });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.install({ time: new Date('2026-11-19T00:00:00Z') });
    await page.goto(`${base}/?icon=time`);
    await page.waitForFunction(() => document.querySelector('#settings')?.disabled === false);
    await page.clock.pauseAt(new Date('2026-11-19T00:01:00Z'));
    await page.locator('#animation').selectOption('advance');
    const geometry = () => page.locator('#stage svg').innerHTML();
    const scrub = value => page.locator('#progress').evaluate((node, value) => {
      node.value = String(value); node.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    const click = id => page.locator(`#${id}`).evaluate(node => node.click());
    const advanceDuration = clockSymbol.semantics.variants.outline.effects.advance.duration;
    const halfAdvance = advanceDuration / 2;
    const start = await geometry();
    await scrub(0.5);
    const middle = await geometry();

    async function roundedEndpoint(id, end) {
      await scrub(0.5);
      // Clock schedules integer-ms frames. Start 0.1 ms after the integer tick
      // so the last pre-completion frame is inside the range's rounding window.
      const alignment = await page.evaluate(half => (16 - (performance.now() + half) % 16) % 16, halfAdvance);
      await page.clock.runFor(alignment);
      await page.locator(`#${id}`).evaluate(node => {
        const now = performance.now.bind(performance);
        Object.defineProperty(performance, 'now', { configurable: true, value: () => now() + 0.1 });
        try { node.click(); }
        finally { Object.defineProperty(performance, 'now', { configurable: true, value: now }); }
      });
      await page.clock.runFor(halfAdvance);
      assert.equal(await page.locator('#progress').inputValue(), String(end));
      assert.equal(await page.evaluate(playbackFinished, end), false, 'A rounded range endpoint is not playback completion');
    }

    await roundedEndpoint('reverse', 0);
    const almostStart = await geometry();
    assert.notEqual(almostStart, start, 'The fractional frame must precede the exact starting pose');
    const roundedReverse = await page.evaluate(() => ({
      range: document.querySelector('#progress').value,
      label: document.querySelector('#play-label').textContent,
      minute: document.querySelector('[data-part="clock-minute"]').getAttribute('transform'),
    }));
    await click('play'); // Pause with a nonzero position that the range displays as 0.
    await click('reverse');
    assert.equal(await geometry(), almostStart, 'Reverse after pausing near zero must preserve the exact position');
    await page.clock.runFor(16);
    assert.equal(await page.evaluate(playbackFinished, 0), true);
    assert.equal(await geometry(), start, 'Reverse must finish at the exact starting pose');

    await scrub(1);
    const end = await geometry();
    await scrub(0.5);
    assert.equal(await geometry(), middle, 'Scrubbing back from a completed clip must restore the midpoint');
    await scrub(1);
    await click('reverse');
    await page.clock.runFor(advanceDuration + 16);
    assert.equal(await page.evaluate(playbackFinished, 0), true);
    assert.equal(await geometry(), start, 'Reverse from the completed endpoint must restore the starting pose');

    await roundedEndpoint('play', 1);
    const almostEnd = await geometry();
    assert.notEqual(almostEnd, end, 'The rounded final range value must precede the exact final pose');
    await click('play');
    await click('play');
    assert.equal(await geometry(), almostEnd, 'Play after pausing near one must preserve the exact position');
    await page.clock.runFor(16);
    assert.equal(await page.evaluate(playbackFinished, 1), true);
    assert.equal(await geometry(), end, 'Forward playback must finish at the exact final pose');

    await scrub(0.5);
    await click('reduce-motion');
    assert.equal(await geometry(), end, 'Enabling reduced motion must finish a paused clip');
    await click('reverse');
    assert.equal(await page.evaluate(playbackFinished, 0), true, 'Reduced reverse must use the freshly prepared clip duration');
    assert.equal(await geometry(), start, 'Reduced reverse of a paused clip must restore the starting pose');
    await click('reduce-motion');

    await scrub(0);
    await click('play');
    await page.clock.runFor(400);
    assert.notEqual(await geometry(), start, 'Reduced-motion toggle must interrupt an existing moving clip');
    assert.notEqual(await geometry(), end, 'Reduced-motion toggle must happen before normal completion');
    await click('reduce-motion');
    assert.equal(await page.evaluate(playbackFinished, 1), true);
    assert.equal(await geometry(), end, 'Enabling reduced motion must finish the existing clip');
    await click('reverse');
    assert.equal(await page.evaluate(playbackFinished, 0), true, 'Reduced reverse after a toggle must finish immediately');
    assert.equal(await geometry(), start, 'Reduced reverse after a toggle must restore the starting pose');
    await page.clock.runFor(1100);
    assert.equal(await geometry(), start, 'The previous driver must not overwrite the reduced reverse pose');
    await click('play');
    assert.equal(await page.evaluate(playbackFinished, 1), true);
    assert.equal(await geometry(), end, 'Reduced forward after a toggle must show the final pose');
    await click('reduce-motion');
    await click('reverse');
    await page.clock.runFor(400);
    assert.equal(await page.locator('#play-label').textContent(), 'Пауза');
    assert.notEqual(await geometry(), start, 'Disabling reduced motion must restore animated reverse');
    assert.notEqual(await geometry(), end, 'Animated reverse must leave its final pose');
    await click('reduce-motion');
    assert.equal(await page.evaluate(playbackFinished, 0), true, 'Enabling reduced motion during reverse must finish in reverse');
    assert.equal(await geometry(), start, 'Reducing reverse motion must preserve its requested endpoint');
    await page.clock.runFor(1100);
    assert.equal(await page.evaluate(playbackFinished, 0), true);
    assert.equal(await geometry(), start);

    await click('reduce-motion');
    await scrub(1);
    await click('reverse');
    await page.clock.runFor(400);
    assert.notEqual(await geometry(), start, 'The reverse clip must be moving before the system preference changes');
    assert.notEqual(await geometry(), end);
    // Chromium delivers media changes separately from the page's paused clock.
    async function systemReduction(reducedMotion) {
      await page.evaluate(() => {
        matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', ({ matches }) => {
          document.documentElement.dataset.systemReduced = String(matches);
        }, { once: true });
      });
      await page.emulateMedia({ reducedMotion });
      const effective = reducedMotion === 'reduce';
      await page.locator(`html[data-system-reduced="${effective}"]`).waitFor({ state: 'attached' });
    }
    await systemReduction('reduce');
    assert.equal(await page.evaluate(playbackFinished, 0), true, 'System reduction must finish the active reverse');
    assert.equal(await geometry(), start, 'System reduction must keep the active direction');
    await systemReduction('no-preference');
    await page.clock.runFor(16);
    assert.equal(await geometry(), start, 'Turning off system reduction must not replay the clip');

    await page.locator('#animation').selectOption('');
    const weight = value => page.locator('#weight').evaluate((node, value) => {
      node.value = String(value); node.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    async function saveSvg() {
      const result = page.waitForEvent('download');
      await click('download');
      return readFile(await (await result).path());
    }
    await weight(300);
    await page.clock.runFor(200);
    await weight(600);
    await page.clock.runFor(90);
    assert.equal(await page.locator('#weight-value').textContent(), '600');
    const intermediate = await geometry();
    const early = await saveSvg();
    await page.clock.runFor(200);
    assert.notEqual(await geometry(), intermediate, 'Test must save before the passive optical transition settles');
    assert(early.equals(await saveSvg()), 'A static SVG must save the chosen weight, not the passive preview tween');
    assert.deepEqual(errors, []);
    return { roundedReverse, checks: ['fractional endpoints', 'pause near both endpoints', 'scrub from completed clip', 'reverse from completed clip', 'toggle reduced motion on paused and playing clips'] };
  } finally { await context.close(); }
}

const root = fileURLToPath(new URL('..', import.meta.url));
const site = resolve(root, 'preview/catalog');
const output = join(root, 'preview/catalog-check');
await mkdir(output, { recursive: true });
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = createServer(async (request, response) => {
  try {
    const path = resolve(site, `.${decodeURIComponent(new URL(request.url, 'http://localhost').pathname)}`);
    if (path !== site && !path.startsWith(`${site}${sep}`)) { response.writeHead(403).end(); return; }
    const file = path === site ? join(path, 'index.html') : path;
    response.setHeader('Content-Type', types[extname(file)] ?? 'text/plain'); response.end(await readFile(file));
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ ...(existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }), headless: true, args: ['--mute-audio'] });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1120 }, acceptDownloads: true, colorScheme: 'light', reducedMotion: 'no-preference' });
  const page = await context.newPage();
  const errors = [], failed = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (response.status() >= 400) failed.push([response.status(), response.url()]); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const playbackBoundaries = await verifyPlaybackBoundaries(browser, base);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const ready = () => page.waitForFunction(() => document.querySelector('#settings')?.disabled === false);
  const change = (id, value) => page.locator(`#${id}`).evaluate((node, value) => { node.value = String(value); node.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  const geometry = () => page.locator('#stage svg').innerHTML();
  async function download(format) {
    await page.locator('#format').selectOption(format);
    const result = page.waitForEvent('download');
    await page.locator('#download').click();
    const file = await result;
    return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
  }
  async function copiedCode() {
    const expected = await page.locator('#import-code').textContent();
    await page.locator('#copy').click();
    await page.waitForFunction(async code => await navigator.clipboard.readText() === code, expected);
    return expected;
  }
  async function runSnippet(source) {
    await page.evaluate(() => { window.__copiedView?.dispose(); document.querySelector('#icon')?.remove(); const element = document.createElement('span'); element.id = 'icon'; document.body.append(element); });
    await importExample(source);
    assert.equal(await page.locator('#icon svg').count(), 1);
    assert.equal(await page.locator('#icon').evaluate(node => getComputedStyle(node).color), 'rgb(201, 53, 84)');
  }
  async function importExample(source) {
    const result = await build({ stdin: { contents: source, resolveDir: root }, bundle: true, format: 'esm', write: false, platform: 'browser' });
    await page.evaluate(async content => {
      const url = URL.createObjectURL(new Blob([content], { type: 'text/javascript' }));
      try { await import(url); }
      finally { URL.revokeObjectURL(url); }
    }, result.outputFiles[0].text);
  }
  await page.goto(`${base}/?icon=cloud-checkmark`);
  await ready();
  const filter = page.locator('#filter');
  for (const [id, scope] of [['cloud-checkmark', 'all'], ['volume-middle', 'states'], ['checkmark-circle', 'states']]) {
    const tile = page.getByRole('button', { name: id, exact: true });
    await page.locator('#search').fill(id);
    await filter.selectOption(scope);
    await tile.click(); await ready();
    await filter.selectOption('motion');
    for (const variant of ['outline', 'filled', 'outline']) {
      await page.locator(`[data-variant="${variant}"]`).click();
      const hasGesture = await page.locator('#animation option').evaluateAll(options =>
        options.some(option => option.value && option.value !== 'transition'));
      assert.equal(await tile.count(), Number(hasGesture), `${id} in ${variant}: Motion must match the gestures offered`);
      assert.equal(await page.locator('#symbol-name').textContent(), id, 'Changing the filter must not replace the chosen symbol');
      if (hasGesture) assert.equal(await tile.getAttribute('aria-pressed'), 'true');
    }
    await filter.selectOption(scope);
    assert.equal(await tile.getAttribute('aria-pressed'), 'true', 'The selection must survive returning to all or related states');
  }
  await page.locator('[data-variant="filled"]').click();
  await change('size', 16);
  await change('weight', 520);
  await change('color', '#236653');
  await page.locator('#animation').selectOption('draw');
  const filledPreview = page.locator('#stage svg');
  const firstFrame = (await download('svg')).bytes;
  const intact = await filledPreview.screenshot();
  await change('progress', .437);
  const partial = await filledPreview.screenshot();
  const partGeometry = await geometry();
  await change('color', '#e9ecf5');
  await filledPreview.screenshot();
  await change('color', '#236653');
  assert.equal(await geometry(), partGeometry, 'Recoloring must keep the actual draw phase');
  assert((await filledPreview.screenshot()).equals(partial), 'Repainting the live preview must not change its partial cutout');
  const filledPose = (await download('svg')).bytes;
  await page.locator('[data-variant="outline"]').click();
  const outlinedPose = (await download('svg')).bytes;
  await change('progress', .437);
  assert(outlinedPose.equals((await download('svg')).bytes),
    'Changing to another variant with the same gesture must preserve the exported frame');
  await page.locator('[data-variant="filled"]').click();
  assert(filledPose.equals((await download('svg')).bytes), 'Changing back must restore the same drawn pose');
  await change('progress', .5);
  const middlePose = (await download('svg')).bytes;
  await page.locator('[data-variant="outline"]').click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('[data-variant="filled"]').click();
  assert(middlePose.equals((await download('svg')).bytes),
    'A paused gesture must keep its static SVG frame when the system requests reduced motion');
  await page.locator('#reduce-motion').check();
  const reducedEnd = (await download('svg')).bytes;
  await page.locator('#reduce-motion').uncheck();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await change('progress', 1);
  assert(reducedEnd.equals((await download('svg')).bytes), 'The preview reduction switch must finish an explicit snapshot');
  assert(!partial.equals(intact) && !partial.equals(await filledPreview.screenshot()),
    'The preview must already show a partial cutout, not just its start or end');
  await change('progress', 0);
  assert.deepEqual((await download('svg')).bytes, firstFrame,
    'Selecting a gesture must show its first frame without scrubbing');
  await change('progress', .437);
  await change('weight', 557);
  const partialDraw = page.locator('#stage path[data-part][mask^="url"]');
  assert.equal(await partialDraw.count(), 1, 'Retuning must keep the explicitly held draw');
  await page.locator('#animation').selectOption('transition');
  assert.equal(await partialDraw.count(), 0, 'Choosing an optical transition must reset the previous draw');
  await page.locator('#animation').selectOption('');
  assert.notDeepEqual((await download('svg')).bytes, firstFrame, 'Clearing motion restores the complete static icon');

  await page.goto(`${base}/?icon=time`);
  await ready();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('.symbol-tile').count(), 330);
  const cdp = await context.newCDPSession(page);
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  const { root: documentNode } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: documentNode.nodeId, selector: '#library-title' });
  const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
  assert(fonts.length && fonts.every(font => font.isCustomFont && /Geist/.test(font.familyName)), `Unexpected rendered fonts: ${JSON.stringify(fonts)}`);
  async function systemTheme(colorScheme) {
    await page.evaluate(() => {
      window.systemThemeChanged = new Promise(resolve => matchMedia('(prefers-color-scheme: dark)')
        .addEventListener('change', ({ matches }) => resolve(matches), { once: true }));
    });
    await page.emulateMedia({ colorScheme });
    assert.equal(await page.evaluate(() => window.systemThemeChanged), colorScheme === 'dark');
  }

  await page.screenshot({ path: join(output, 'light.png') });
  const uncoloredPose = await geometry();
  await systemTheme('dark');
  assert.equal(await page.locator('#stage').evaluate(node => getComputedStyle(node).color), 'rgb(255, 255, 255)',
    'System dark theme must reach the open preview without reloading');
  assert.equal(await geometry(), uncoloredPose);
  assert.match((await download('svg')).bytes.toString(), /fill="#ffffff"/);
  assert.deepEqual(JSON.parse((await download('lottie')).bytes).slots.ink.p.k, [1, 1, 1]);
  await page.screenshot({ path: join(output, 'dark.png') });

  await change('color', '#9ccc8a');
  await systemTheme('light');
  assert.equal(await page.locator('#color').inputValue(), '#9ccc8a', 'System theme must not replace the authored color');
  await page.locator('#reset').click();

  await page.locator('#theme').click();
  await systemTheme('dark');
  await systemTheme('light');
  assert.equal(await page.locator('#color').inputValue(), '#ffffff', 'Explicit dark preview must not switch back to system light');
  await page.locator('#theme').click();
  await page.locator('#animation').selectOption('');
  const optics = await page.evaluate(() => {
    const grid = document.querySelector('#grid');
    const observer = new MutationObserver(() => {});
    observer.observe(grid, { attributes: true, attributeFilter: ['aria-pressed'], subtree: true });
    const replace = history.replaceState;
    let navigations = 0;
    history.replaceState = function (...args) { navigations++; return replace.apply(this, args); };
    try {
      const weight = document.querySelector('#weight'), original = weight.value;
      const weights = ['500', original].map(value => {
        weight.value = value;
        weight.dispatchEvent(new Event('input', { bubbles: true }));
        return document.querySelector('#weight-value').textContent;
      });
      return { weights, navigations, selectionChanges: observer.takeRecords().length };
    } finally { history.replaceState = replace; observer.disconnect(); }
  });
  assert.deepEqual(optics, { weights: ['500', '400'], navigations: 0, selectionChanges: 0 });
  const themedCode = await copiedCode();
  await page.evaluate(() => {
    const app = document.body.appendChild(document.createElement('span'));
    app.id = 'themed-app'; app.style.color = '#102d72';
    const icon = app.appendChild(document.createElement('span')); icon.id = 'icon';
  });
  await importExample(themedCode);
  const paintedColor = () => page.locator('#icon svg').evaluate(svg => getComputedStyle(svg).color);
  assert.equal(await paintedColor(), 'rgb(16, 45, 114)', 'Copied SVG must inherit the app color by default');
  await page.locator('#themed-app').evaluate(app => { app.style.color = '#f1dd74'; });
  assert.equal(await paintedColor(), 'rgb(241, 221, 116)', 'Changing the app theme must recolor the same symbol');
  await page.locator('#themed-app').evaluate(app => app.remove());
  await change('color', '#c93554');
  assert.equal(await page.locator('#animation').inputValue(), '', 'Editing optics must not turn a static export into motion');
  await runSnippet(await copiedCode());
  assert.equal(await page.locator('#icon svg').getAttribute('width'), '24');
  assert(await page.locator('#icon svg path').count() > 0);
  const staticFile = await download('lottie');
  const staticLottie = JSON.parse(staticFile.bytes);
  assert.equal(staticFile.name, 'time.json');
  assert(staticLottie.layers.length > 0, 'A static export must still contain the symbol');
  assert.equal(staticLottie.op - staticLottie.ip, 1, 'No motion exports one frame');
  const staticArchive = await download('dotlottie');
  assert.equal(staticArchive.name, 'time.lottie');
  const archiveFiles = unzipSync(staticArchive.bytes);
  const animationId = JSON.parse(Buffer.from(archiveFiles['manifest.json'])).animations[0].id;
  assert.deepEqual(JSON.parse(Buffer.from(archiveFiles[`a/${animationId}.json`])), staticLottie);
  await page.locator('#animation').selectOption('transition');
  await change('weight', '560');
  const transition = JSON.parse((await download('lottie')).bytes);
  assert.equal(transition.meta.labIcons.gesture, null, 'The chosen transition must not become a gesture');
  assert.equal(transition.meta.labIcons.terminalFrame, transition.fr, 'A chosen optical transition still uses the catalogue’s one-second timeline');
  const transitionLayers = [...transition.layers, ...transition.assets.flatMap(asset => asset.layers)];
  assert(transition.op > transition.ip + 1 && transitionLayers.some(layer => layer.shapes?.some(shape => shape.ty === 'sh' && shape.ks.a === 1)),
    'Choosing a transition must export the changing optical geometry');
  await page.reload(); await ready();
  const reopened = JSON.parse((await download('lottie')).bytes);
  assert.equal(reopened.op - reopened.ip, 1, 'Reopening without a transition to replay must export one frame');
  await page.clock.install({ time: new Date('2026-11-19T00:00:00Z') });
  await page.goto(`${base}/?icon=notifications-unread`); await ready();
  await change('size', 16);
  await change('color', '#c93554');
  await page.locator('#animation').selectOption('ring');
  const snippet = await copiedCode();
  const lottie = JSON.parse((await download('lottie')).bytes);
  const ringDuration = notification.semantics.variants.outline.effects.ring.duration;
  assert.equal(lottie.meta.labIcons.terminalFrame, ringDuration * lottie.fr / 1000, 'The downloaded bell must use its authored tempo');
  const clapper = root => page.locator(`${root} svg`).evaluate(svg => {
    const bounds = svg.getBoundingClientRect();
    return (svg.querySelector('[data-part="notification-clapper"]').getBoundingClientRect().x - bounds.x) * 16 / bounds.width;
  });
  const rest = await clapper('#stage');
  await change('progress', .2);
  const previewShift = (await clapper('#stage')) - rest;
  const svg = await download('svg');
  assert.equal(svg.name, 'notifications-unread.svg'); assert.match(svg.bytes.toString(), /<svg/); assert.match(svg.bytes.toString(), /#c93554/);
  await page.addScriptTag({ path: fileURLToPath(import.meta.resolve('lottie-web/build/player/lottie.min.js')) });
  const fileShifts = await page.evaluate(async animationData => {
    const container = document.body.appendChild(document.createElement('span'));
    container.style.cssText = 'display:block;width:16px;height:16px';
    const player = window.lottie.loadAnimation({ container, renderer: 'svg', loop: false, autoplay: false, animationData });
    try {
      await new Promise((resolve, reject) => {
        player.addEventListener('DOMLoaded', resolve);
        player.addEventListener('data_failed', () => reject(new Error('Downloaded Lottie did not load')));
      });
      const xs = () => [...container.querySelectorAll('svg path')].map(path => path.getBoundingClientRect().x);
      const before = xs();
      player.goToAndStop(.2 * animationData.meta.labIcons.terminalFrame, true);
      return xs().map((x, i) => x - before[i]).filter(dx => Math.abs(dx) > .01);
    } finally { player.destroy(); container.remove(); }
  }, lottie);
  assert(previewShift > 0 && fileShifts.length === 1 && Math.abs(fileShifts[0] - previewShift) < .02,
    'At its first swing only the clapper should move, by the same amount in preview and downloaded Lottie');
  const samplePaths = () => page.locator('#samples svg path').evaluateAll(paths => paths.map(path => path.getAttribute('d')));
  const samplesBeforeWeight = await samplePaths();
  await change('weight', 560);
  assert.notDeepEqual(await samplePaths(), samplesBeforeWeight, 'A weight change must retune the fixed-size samples');
  assert.equal(await page.locator('#progress').inputValue(), '0.2', 'Tailoring the weight must keep the chosen gesture frame');
  const tailoredFrame = (await download('svg')).bytes;
  await change('progress', .2);
  assert.deepEqual((await download('svg')).bytes, tailoredFrame, 'Download must keep the tailored frame without asking the user to seek again');
  assert.notDeepEqual(tailoredFrame, svg.bytes, 'The saved frame must use the new weight');
  await change('weight', 400);
  await page.clock.pauseAt(new Date('2026-11-19T00:01:00Z'));
  await change('progress', 0);
  await runSnippet(snippet + '\nwindow.__copiedView = view;');
  const copiedRest = await clapper('#icon');
  await page.locator('#play').evaluate(button => button.click());
  const early = Math.ceil(ringDuration / 5 + 16);
  await page.clock.runFor(early);
  assert(await clapper('#icon') > copiedRest && await clapper('#stage') > rest, 'Both the copied example and preview must visibly ring');
  const ringingFrame = await page.locator('#progress').inputValue();
  const fixedSamples = page.locator('#samples svg');
  await fixedSamples.evaluateAll(samples => { window.__fixedSizeSamples = samples; });
  await change('size', 24);
  await change('color', '#236653');
  assert(await fixedSamples.evaluateAll(samples => samples.length === 3 && samples.every((sample, index) =>
    sample === window.__fixedSizeSamples[index] && getComputedStyle(sample).fill === 'rgb(35, 102, 83)')),
  'Changing the stage size or color must not rebuild its fixed optical samples');
  assert.equal(await page.locator('#progress').inputValue(), ringingFrame, 'The ring keeps its phase during the edit');
  await change('size', 16);
  await change('color', '#c93554');
  await page.clock.runFor(Math.ceil(ringDuration * 1.2) - early);
  assert.equal(await page.evaluate(playbackFinished, 1), true, 'Preview must complete at the authored tempo');
  assert.equal(await clapper('#stage'), rest);
  assert.equal(await clapper('#icon'), copiedRest, 'The copied example must already have settled at the authored tempo');
  await page.evaluate(() => { window.__copiedView.dispose(); document.querySelector('#icon').remove(); });
  await page.clock.resume();
  const dot = unzipSync((await download('dotlottie')).bytes);
  assert(dot['manifest.json']);
  const manifest = JSON.parse(new TextDecoder().decode(dot['manifest.json']));
  assert.equal(manifest.version, '2');
  assert(dot[`a/${manifest.animations[0].id}.json`]);
  await page.goto(`${base}/?icon=reload`); await ready();
  await change('size', 16); await change('weight', 500);
  await page.locator('#animation').selectOption('cycle');
  await change('progress', .61);
  const escapedPose = (await download('svg')).bytes.toString();
  // Playwright disables BFCache; exercise the browser's persisted lifecycle events.
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  assert.equal(await page.locator('#stage svg').count(), 1, 'A cached catalog must keep its mounted symbol');
  assert.equal(await page.locator('#progress').inputValue(), '0.61');
  assert.equal((await download('svg')).bytes.toString(), escapedPose, 'Returning must keep the exportable frame');
  await change('progress', 1);
  const settledPose = (await download('svg')).bytes.toString();
  const snapshots = await page.evaluate(async frames => {
    return Promise.all(frames.map(async frame => {
      const image = new Image();
      image.src = 'data:image/svg+xml,' + encodeURIComponent(frame);
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth * 5; canvas.height = image.naturalHeight * 5;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const left = ctx.getImageData(0, 0, 10, canvas.height).data;
      return { size: [image.naturalWidth, image.naturalHeight],
        ink: left.some((sample, index) => index % 4 === 3 && sample > 128) };
    }));
  }, [escapedPose, settledPose]);
  assert.deepEqual(snapshots[0], { size: [18, 16], ink: true }, 'A standalone SVG must keep the ink left of the original viewport at the selected scale');
  assert.deepEqual(snapshots[1].size, [16, 16], 'A settled pose needs no empty export margins');
  await page.goto(`${base}/?icon=time`); await ready();
  await page.locator('#animation').selectOption('advance');
  await page.locator('#reduce-motion').check();
  await page.locator('#play').click();
  assert.equal(await page.locator('#progress').inputValue(), '1');
  await page.locator('#reduce-motion').uncheck();
  await page.locator('[data-variant="filled"]').click();
  await page.locator('#animation').selectOption('advance');
  await change('progress', .2);
  const lightClock = (await download('svg')).bytes.toString();
  await change('weight', '580');
  await change('color', '#6237c5');
  await change('progress', .74);
  const boldClock = (await download('svg')).bytes.toString();
  assert.equal((await download('svg')).bytes.toString(), boldClock, 'Downloading the same visible pose does not churn the file');
  const standalone = await page.evaluate(async clocks => {
    const parser = new DOMParser(), serialize = new XMLSerializer(), size = 96;
    const image = async svg => {
      const result = new Image();
      result.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
      await result.decode();
      return result;
    };
    const separate = await Promise.all(clocks.map(image));
    const canvas = document.createElement('canvas');
    canvas.width = size * 2; canvas.height = size;
    const context = canvas.getContext('2d');
    for (const [i, order] of [[0, 1], [1, 0]].entries()) {
      context.clearRect(0, 0, canvas.width, canvas.height);
      order.forEach((clock, x) => context.drawImage(separate[clock], x * size, 0, size, size));
      const reference = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const pair = parser.parseFromString('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="24"/>', 'image/svg+xml').documentElement;
      for (const [x, clock] of order.entries()) {
        const svg = parser.parseFromString(clocks[clock], 'image/svg+xml').documentElement;
        svg.setAttribute('x', String(x * 24));
        pair.append(svg);
      }
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(await image(serialize.serializeToString(pair)), 0, 0, canvas.width, canvas.height);
      const together = context.getImageData(0, 0, canvas.width, canvas.height).data;
      if (together.some((value, pixel) => Math.abs(value - reference[pixel]) > 1)) return i + 1;
    }
    return 0;
  }, [lightClock, boldClock]);
  assert.equal(standalone, 0, 'Two SVG downloads must reproduce their separate visible poses when inlined together, in either order');
  await page.locator('[data-variant="outline"]').click();
  await page.locator('#search').fill('calendar');
  await page.locator('[data-id="calendar-number"]').click();
  await page.waitForFunction(() => document.querySelector('#symbol-name').textContent === 'calendar-number' && !document.querySelector('#settings').disabled);
  assert.equal(new URL(page.url()).searchParams.get('icon'), 'calendar-number');
  assert.equal(await page.locator('.symbol-tile[aria-pressed="true"]').getAttribute('data-id'), 'calendar-number');
  await page.screenshot({ path: join(output, 'calendar.png') });
  await page.locator('[data-variant="filled"]').click();
  await change('size', 16); await change('weight', 560); await change('color', '#236653');
  await page.locator('#date').fill('');
  await page.locator('#date').fill('2026-11-07');
  assert.match(await page.locator('#import-code').textContent(), /2026-11-07/);
  await page.locator('#animation').selectOption('transition');
  const calendarOptics = { variant: 'filled', size: 16, weight: 560, opsz: 'auto', state: 'date' };
  const expectedCalendar = exportLottie(calendar, {
    color: '#236653', duration: 1000,
    transition: { from: calendarOptics, to: { ...calendarOptics, date: new Date('2026-11-07T12:00:00Z'), timeZone: 'UTC' } },
  });
  assert(expectedCalendar.ok);
  assert((await download('lottie')).bytes.equals(Buffer.from(JSON.stringify(expectedCalendar.animation))),
    'Adding a date must animate from the original calendar master, not the already dated calendar');
  await page.locator('#date').fill('');
  await page.locator('[data-id="calendar-clear"]').click(); await ready();
  assert.equal(await page.locator('#symbol-name').textContent(), 'calendar-clear');
  assert.equal(await page.locator('#stage svg').count(), 1);
  await page.locator('[data-id="calendar-number"]').click(); await ready();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#close-detail').click();
  await page.locator('#clear-search').evaluate(button => { document.querySelector('#search').value = ''; document.querySelector('#search').dispatchEvent(new Event('input')); });
  await page.screenshot({ path: join(output, 'mobile-grid.png') });
  await page.locator('[data-id="calendar-number"]').click();
  await page.waitForFunction(() => !document.querySelector('#settings').disabled);
  await page.screenshot({ path: join(output, 'mobile-detail.png') });
  await page.locator('#close-detail').click();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'calendar-number');
  // A default mobile visit leaves search available; a deep link opens its detail.
  await page.goto(base); await ready();
  assert.equal(await page.locator('#inspector').isVisible(), false);
  assert.equal(await page.locator('#search').evaluate(node => !!node.closest('[inert]')), false);
  await page.locator('#search').fill('volume-high');
  await page.locator('[data-id="volume-high"]').click(); await ready();
  const volumeHigh = await geometry();
  await page.locator('[data-state="mute"]').click();
  await page.locator('#animation').selectOption('transition');
  await page.locator('#reduce-motion').check();
  await page.locator('#reverse').click();
  assert.equal(await page.locator('#progress').inputValue(), '0');
  assert.equal(await geometry(), volumeHigh, 'Reduced reverse must show the actual initial state');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'volume-high', 'Close should restore the actual opener after changing state');
  await page.goto(`${base}/?icon=time`); await ready();
  assert.equal(await page.locator('#inspector').getAttribute('aria-modal'), 'true');
  // Closing while an uncached module loads must not reopen the detail or steal focus.
  await page.locator('#close-detail').click();
  let releaseModule;
  const held = new Promise(resolve => { releaseModule = resolve; });
  await page.route('**/assets/*', async route => { await held; await route.continue(); });
  await page.locator('#search').fill('paw');
  await page.locator('[data-id="paw"]').click();
  await page.locator('#close-detail').click();
  releaseModule(); await ready(); await page.unroute('**/assets/*');
  assert.equal(await page.locator('#inspector').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'paw');

  await page.goto(base); await ready();
  await page.locator('[data-variant="filled"]').click();
  await filter.selectOption('motion');
  await page.locator('#search').fill('checkmark');
  const currentTile = page.getByRole('button', { name: 'checkmark-circle', exact: true });
  await currentTile.click(); await ready();
  await change('size', 16); await change('weight', 537);
  await page.locator('#auto-optics').uncheck();
  await change('opsz', 41); await change('color', '#236653');
  const animation = page.locator('#animation');
  const phase = page.locator('#progress');
  await animation.selectOption('draw'); await change('progress', .437);
  const reopenedSVG = (await download('svg')).bytes;
  const reopenedMotion = (await download('dotlottie')).bytes;
  await page.keyboard.press('Escape');
  assert.equal(await currentTile.evaluate(node => node === document.activeElement), true);
  await currentTile.click(); await ready();
  assert.equal(await phase.inputValue(), '0.437', 'Reopening the chosen symbol must keep its pause');
  assert((await download('svg')).bytes.equals(reopenedSVG), 'Reopening must keep the authored SVG pose and optics');
  assert((await download('dotlottie')).bytes.equals(reopenedMotion), 'Reopening must keep the full authored motion');

  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
  await page.locator('#play').evaluate(button => button.click());
  await page.clock.runFor(64);
  assert.equal(await page.locator('#play-label').textContent(), 'Пауза');
  await page.keyboard.press('Escape');
  const stopped = await geometry();
  const stoppedPhase = await phase.inputValue();
  await page.clock.runFor(1000);
  assert.equal(await geometry(), stopped, 'A hidden inspector must not keep playing');
  await page.clock.resume();

  const otherTile = page.getByRole('button', { name: 'checkmark', exact: true });
  const otherModule = '**/assets/checkmark-*.js';
  let releaseOther;
  const holdOther = new Promise(resolve => { releaseOther = resolve; });
  await page.route(otherModule, async route => { await holdOther; await route.continue(); });
  const otherRequested = page.waitForRequest(otherModule);
  await otherTile.click();
  const pending = await otherRequested;
  try {
    assert.equal(await page.locator('#inspector').getAttribute('aria-busy'), 'true');
    await page.keyboard.press('Escape');
    await currentTile.click(); await ready();
  } finally { releaseOther(); }
  await page.evaluate(url => import(url).then(() => {}), pending.url());
  await page.unroute(otherModule);
  assert.equal(await phase.inputValue(), stoppedPhase);
  assert.equal(await geometry(), stopped, 'Reopening the still-selected symbol must keep its pause and ignore the late load');

  await page.keyboard.press('Escape');
  await otherTile.click(); await ready();
  assert.equal(await animation.inputValue(), 'draw');
  assert.equal(await phase.inputValue(), '0', 'A different symbol must start its own drawing');
  const freshSVG = (await download('svg')).bytes;
  await change('progress', .437);
  assert(!(await download('svg')).bytes.equals(freshSVG), 'The new drawing must have a distinct middle frame');
  await change('progress', 0);
  assert((await download('svg')).bytes.equals(freshSVG), 'The actual first frame must agree with the new progress');

  // Check what remains on screen after running the published integration code.
  const examples = async file => parseDocumentation(await readFile(join(root, 'docs', file), 'utf8')).examples;
  const render = await examples('render-symbols.md');
  const [motion] = await examples('symbol-motion.md');
  assert.equal(render.length, 2);
  for (const [source, targets] of [[render[0], ['icon']], [render[1], ['icon']], [motion, ['refresh', 'mic']]]) {
    await page.evaluate(ids => {
      for (const id of ids) {
        const element = document.getElementById(id) ?? document.body.appendChild(document.createElement('span'));
        element.id = id;
        element.replaceChildren();
      }
    }, targets);
    await importExample(source);
    for (const id of targets) {
      const svg = page.locator(`#${id} svg`);
      assert.equal(await svg.count(), 1, `Expected one SVG in #${id}`);
      assert.ok(await svg.isVisible(), `Expected a visible icon in #${id}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 1120 });
  const visiblePose = root => page.locator(`${root} svg [data-part]`).evaluateAll(paths => paths
    .filter(path => Number(path.getAttribute('opacity')) > .99)
    .map(path => [path.dataset.part, path.getAttribute('d')]).sort());
  async function playbackTransition(opticsFirst) {
    await page.goto(`${base}/?icon=play-circle`); await ready();
    const tailor = async () => { await change('size', 16); await change('weight', 560); };
    if (opticsFirst) await tailor();
    await page.locator('#states [data-state="pause"]').click();
    await page.locator('#animation').selectOption('transition');
    if (!opticsFirst) await tailor();
    await change('color', '#c93554');
    const snippet = await copiedCode();
    const file = JSON.parse((await download('lottie')).bytes);
    // Observe the actual start and end, not just the unchanged label “Переход”.
    const preview = [];
    for (const phase of [0, 1]) { await change('progress', phase); preview.push(await visiblePose('#stage')); }
    await page.addScriptTag({ path: fileURLToPath(import.meta.resolve('lottie-web/build/player/lottie.min.js')) });
    const lottie = await page.evaluate(async animationData => {
      const container = document.body.appendChild(document.createElement('span'));
      container.style.cssText = 'display:block;width:16px;height:16px';
      const player = window.lottie.loadAnimation({ container, renderer: 'svg', loop: false, autoplay: false, animationData });
      try {
        await new Promise((resolve, reject) => {
          player.addEventListener('DOMLoaded', resolve);
          player.addEventListener('data_failed', () => reject(new Error('Downloaded transition did not load')));
        });
        return [0, animationData.meta.labIcons.terminalFrame].map(frame => {
          player.goToAndStop(frame, true);
          return [...container.querySelectorAll('svg path')].filter(path => {
            for (let node = path; node !== container; node = node.parentElement) {
              if (node.tagName === 'defs' || Number(node.getAttribute('opacity') ?? 1) < .99) return false;
            }
            return true;
          }).map(path => path.getAttribute('d')).sort();
        });
      } finally { player.destroy(); container.remove(); }
    }, file);
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
    await runSnippet(snippet + '\nwindow.__copiedView = view;');
    const copy = [await visiblePose('#icon')];
    await page.clock.runFor(Math.ceil(file.meta.labIcons.terminalFrame * 1000 / file.fr) + 32);
    copy.push(await visiblePose('#icon'));
    await page.evaluate(() => { window.__copiedView.dispose(); document.querySelector('#icon').remove(); });
    await page.clock.resume();
    assert.deepEqual(copy, preview, 'The copied appearance and both states must reproduce the mounted transition');
    return { preview, lottie };
  }
  const opticsFirst = await playbackTransition(true);
  assert(opticsFirst.preview[0].some(([part]) => part === 'play-mark') && opticsFirst.preview[1].some(([part]) => part === 'pause-first-bar'));
  assert.notDeepEqual(opticsFirst.lottie[0], opticsFirst.lottie[1], 'The downloaded transition must actually change the sign');
  assert.deepEqual(await playbackTransition(false), opticsFirst,
    'Styling after choosing Play → Pause must keep the same fitted endpoints in preview, copied example and downloaded Lottie');
  assert.deepEqual(errors, []); assert.deepEqual(failed, []);
  await writeFile(join(output, 'receipt.json'), JSON.stringify({ errors, failed, symbols: 330, fonts, playbackBoundaries, checks: ['light/dark/mobile', 'rendered Cyrillic font', 'working copied code and color', 'partial cutout survives theme repaint', 'authored timing across preview, copied example and downloads', 'styling preserves both semantic transition endpoints', 'optics preserve the chosen export mode', 'play/pause/scrub/reverse/reduced motion', 'SVG/Lottie/dotLottie downloads', 'portable SVG snapshots', 'date', 'mobile focus and async close', 'reopening a selected pose'] }, null, 2) + '\n');
  console.log('Catalog: 330 symbols, rendered Geist, working copy, playback, SVG/Lottie/dotLottie downloads, mobile focus and async close');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
