import * as motion from '@labpics/motion';
import { createSymbolMotion, type MountedIcon, type SymbolPlayback } from '@labpics/icons/motion';
import { renderIcon, type IconSymbol, type IconVariant, type RenderIconOptions } from '@labpics/icons/render';
import { entries, families, loaders, version } from '#catalog';

const byId = new Map(entries.map(entry => [entry.id, entry]));
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
const select = (id: string) => $<HTMLSelectElement>(id);
const icons = createSymbolMotion(motion);
const preference = matchMedia('(prefers-reduced-motion: reduce)');
const narrow = matchMedia('(max-width: 760px)');
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
let variant: IconVariant = 'outline';
let selectedId = 'time';
let familyId = '';
let symbol: IconSymbol | undefined;
let mounted: MountedIcon | undefined;
let options: RenderIconOptions = { size: 24, weight: 400, opsz: 'auto', variant };
let transitionFrom: RenderIconOptions | undefined;
let revision = 0;
let clip: SymbolPlayback | undefined;
let driver: Pick<SymbolPlayback, 'stop' | 'finish'> | undefined;
let position: number | undefined;
let colorChanged = false;
let detailOpener: HTMLElement | undefined;
const modules = new Map<string, Promise<IconSymbol>>();
const transitionDuration = 1000;
const labels: Record<string, string> = {
  left: 'Влево', right: 'Вправо', up: 'Вверх', down: 'Вниз', normal: 'Обычное', unread: 'Новое', off: 'Выключено', on: 'Включено',
  high: 'Высокая', middle: 'Средняя', low: 'Низкая', quiet: 'Тихо', mute: 'Без звука', date: 'Дата', today: 'Сегодня', clear: 'Пустой', grid: 'Сетка',
  confirmed: 'Готово', dismissed: 'Отмена', question: 'Вопрос', attention: 'Внимание', increase: 'Добавить', decrease: 'Убрать',
  play: 'Воспроизведение', pause: 'Пауза', stop: 'Стоп', cycle: 'Вращение', draw: 'Рисование', presence: 'Появление',
  nudge: 'Направление', ring: 'Звонок', advance: 'Ход часов', level: 'Громкость',
};
const label = (id: string) => labels[id] ?? id.replaceAll('-', ' ');

function message(id: string, text = '') { $(id).textContent = text; $(id).hidden = !text; }
function load(id: string) {
  if (!modules.has(id)) modules.set(id, loaders[id]().catch(error => { modules.delete(id); throw error; }));
  return modules.get(id)!;
}
function progress(value?: number) {
  position = value;
  input('progress').value = String(value ?? 0);
  $('progress-value').textContent = `${Math.round((value ?? 0) * 100)}%`;
}
function stop() {
  driver?.stop(); driver = undefined;
  $('play-label').textContent = 'Воспроизвести';
}
function clearClip() { stop(); clip?.stop(); clip = undefined; progress(); }
function currentEffects(appearance: IconVariant = variant) {
  const selected = options.state && symbol?.semantics?.states?.[options.state];
  return (selected && selected.semantics || symbol?.semantics)?.variants[appearance].effects ?? {};
}
function updateAnimationChoices() {
  const animation = select('animation');
  const chosen = animation.value;
  const choices = [new Option('Без движения', ''), ...Object.keys(currentEffects()).map(id => new Option(label(id), id))];
  if (transitionFrom) choices.push(new Option('Переход', 'transition'));
  animation.replaceChildren(...choices);
  animation.value = choices.some(option => option.value === chosen) ? chosen : '';
  const disabled = !animation.value;
  for (const id of ['play', 'reverse', 'progress']) ($<HTMLButtonElement>(id)).disabled = disabled;
}
function sameContent(left: RenderIconOptions, right: RenderIconOptions) {
  return left.state === right.state && left.date?.getTime() === right.date?.getTime() && left.timeZone === right.timeZone;
}
function apply(next: RenderIconOptions) {
  if (!mounted || !symbol) return;
  const same = sameContent(options, next);
  const from = transitionFrom && !sameContent(transitionFrom, options) ? transitionFrom : undefined;
  const animation = select('animation').value;
  const changedVariant = options.variant !== next.variant, changedSize = options.size !== next.size;
  // The swatches own their sizes. The stage size alone cannot change their geometry.
  const changedSamples = !same || changedVariant || options.weight !== next.weight || options.opsz !== next.opsz;
  const effects = currentEffects(next.variant);
  const frame = same && animation && (animation === 'transition'
    ? !changedVariant && from
    : Object.hasOwn(effects, animation)) ? position : undefined;
  const retain = frame !== undefined && animation !== 'transition' && !changedVariant && !effects[animation]?.parameter;
  if (frame === undefined) clearClip();
  else if (!retain) {
    // The other variant owns its tempo. Keep the pose without reusing the old clock.
    if (changedVariant) stop();
    clip?.stop();
    clip = undefined;
  }
  // Tailor both endpoints of a content change without replacing its source pose.
  transitionFrom = from && same ? { ...next, state: from.state, date: from.date, timeZone: from.timeZone } : options;
  options = { ...next };
  if (frame === undefined) mounted.set(options, { duration: 180, reducedMotion: input('reduce-motion').checked });
  else if (!retain) seek(frame);
  else if (changedSamples || changedSize) mounted.set(options, { duration: 0 });
  updateAnimationChoices();
  if (changedSamples) renderSizeSamples(symbol);
  updateDetail();
}
function renderGrid() {
  const query = input('search').value.trim().toLowerCase().replaceAll(/[_\s]+/g, '-');
  const filter = select('filter').value;
  const filtered = entries.filter(entry => entry.id.includes(query) && (filter === 'all' || filter === 'motion' && entry.motionVariants.includes(variant) || filter === 'states' && entry.families.length));
  const fragment = document.createDocumentFragment();
  for (const entry of filtered) {
    const tile = document.createElement('button'); tile.className = 'symbol-tile'; tile.type = 'button';
    tile.dataset.id = entry.id; tile.title = entry.id; tile.setAttribute('aria-label', entry.id);
    tile.setAttribute('aria-pressed', String(entry.id === selectedId));
    const image = document.createElement('img'); image.src = `icons/${entry.id}-${variant}.svg`; image.alt = ''; image.width = image.height = 28; image.loading = 'lazy';
    const name = document.createElement('span'); name.textContent = entry.id;
    tile.append(image, name); fragment.append(tile);
  }
  $('grid').replaceChildren(fragment); $('empty').hidden = !!filtered.length;
  $('visible-count').textContent = `${filtered.length} из ${entries.length}`;
}
function highlight() {
  const grid = $('grid');
  const current = grid.querySelector<HTMLElement>('.symbol-tile[aria-pressed="true"]');
  if (current?.dataset.id === selectedId) return;
  current?.setAttribute('aria-pressed', 'false');
  grid.querySelector(`.symbol-tile[data-id="${CSS.escape(selectedId)}"]`)?.setAttribute('aria-pressed', 'true');
}
function serializedOptions(value: RenderIconOptions) {
  const fields = [`size: ${value.size}`, `weight: ${value.weight}`, `opsz: ${JSON.stringify(value.opsz)}`, `variant: '${value.variant}'`];
  if (value.state) fields.push(`state: '${value.state}'`);
  if (value.date) fields.push(`date: new Date('${value.date.toISOString()}')`, `timeZone: '${value.timeZone}'`);
  return `{ ${fields.join(', ')} }`;
}
function code() {
  const path = familyId ? `states/${familyId}` : `symbols/${selectedId}`;
  const animation = select('animation').value;
  const target = `const element = document.querySelector('#icon');\n` +
    (colorChanged ? `element.style.color = '${input('color').value}';\n` : '');
  if (animation) return `import icon from '@labpics/icons/${path}';\nimport { createSymbolMotion } from '@labpics/icons/motion';\nimport * as motion from '@labpics/motion';\n\n${target}const view = createSymbolMotion(motion).mount(element, icon, ${serializedOptions(animation === 'transition' && transitionFrom ? transitionFrom : options)});\n` +
    (animation === 'transition' ? `view.set(${serializedOptions(options)}, { duration: ${transitionDuration} });` : `view.effect('${animation}');`) + '\n// При удалении элемента: view.dispose();';
  return `import icon from '@labpics/icons/${path}';\nimport { renderIcon } from '@labpics/icons/render';\n\n${target}element.innerHTML = renderIcon(icon, ${serializedOptions(options)});`;
}
function renderSizeSamples(icon: IconSymbol) {
  $('samples').replaceChildren(...[16, 24, 48].map(size => {
    const sample = document.createElement('div'); sample.className = 'size-sample';
    const art = document.createElement('span'); art.innerHTML = renderIcon(icon, { ...options, size });
    art.setAttribute('aria-hidden', 'true');
    const caption = document.createElement('span'); caption.textContent = `${size} px`; sample.append(art, caption); return sample;
  }));
}
function updateDetail() {
  if (!symbol) return;
  const color = input('color').value;
  $('symbol-name').textContent = selectedId;
  $('stage').style.color = color;
  $('samples').style.color = color;
  $('stage').setAttribute('aria-label', `${selectedId}, ${variant === 'outline' ? 'контур' : 'заливка'}`);
  $('stage').style.setProperty('--preview-size', `${Math.min(192, Number(options.size) * 5)}px`);
  $('import-code').textContent = code(); $('size-value').textContent = `${options.size} px`;
  $('weight-value').textContent = String(options.weight); $('opsz-value').textContent = input('opsz').value;
  $('color-value').textContent = input('color').value.toUpperCase();
  for (const choice of document.querySelectorAll<HTMLElement>('[data-state]')) choice.setAttribute('aria-pressed', String(choice.dataset.state === options.state));
  highlight(); message('export-status');
  const url = new URL(location.href); url.searchParams.set('icon', selectedId); url.searchParams.set('variant', variant);
  if (familyId) url.searchParams.set('family', familyId); else url.searchParams.delete('family');
  if (url.href !== location.href) history.replaceState(null, '', url);
}
async function choose(id: string, requestedFamily?: string, present = true) {
  const entry = byId.get(id); if (!entry) return;
  if (present) {
    if (document.activeElement instanceof HTMLElement && !$('inspector').contains(document.activeElement)) detailOpener = document.activeElement;
    document.body.classList.add('detail-open');
    if (narrow.matches) $('close-detail').focus();
  }
  syncModal();
  const ownRevision = ++revision;
  const settings = $<HTMLFieldSetElement>('settings');
  function loaded() {
    settings.disabled = false; $('inspector').setAttribute('aria-busy', 'false'); message('load-status');
  }
  $('retry').hidden = true;
  // A pending load has not replaced the mounted selection.
  if (mounted && selectedId === id && (requestedFamily === undefined || requestedFamily === familyId)) {
    if (settings.disabled) loaded();
    return;
  }
  stop();
  const membership = entry.families.find(value => value.family === requestedFamily) ?? entry.families[0];
  const key = membership ? `states/${membership.family}` : id;
  $('inspector').setAttribute('aria-busy', 'true'); settings.disabled = true; message('load-status', 'Загрузка символа…');
  try {
    const next = await load(key); if (ownRevision !== revision) return;
    clearClip(); mounted?.dispose(); mounted = undefined;
    symbol = next; selectedId = id; familyId = membership?.family ?? ''; transitionFrom = undefined;
    options = { size: Number(input('size').value), weight: Number(input('weight').value),
      opsz: input('auto-optics').checked ? 'auto' : Number(input('opsz').value), variant,
      ...(membership ? { state: membership.state } : {}),
      ...(next.semantics?.calendar && input('date').value ? { date: new Date(`${input('date').value}T12:00:00Z`), timeZone: 'UTC' } : {}) };
    mounted = icons.mount($('stage'), next, options);
    input('weight').min = String(next.data.axes.weight[0]); input('weight').max = String(next.data.axes.weight[2]);
    input('opsz').min = String(next.data.axes.opsz[0]); input('opsz').max = String(next.data.axes.opsz[2]);
    $('states-section').hidden = !membership;
    $('states').replaceChildren(...Object.keys(next.semantics?.states ?? {}).map(state => {
      const button = document.createElement('button'); button.type = 'button'; button.dataset.state = state; button.textContent = label(state); return button;
    }));
    $('family-control').hidden = entry.families.length < 2;
    select('family').replaceChildren(...entry.families.map(value => new Option(value.family, value.family)));
    select('family').value = familyId;
    $('date-section').hidden = !next.semantics?.calendar;
    updateAnimationChoices();
    if (select('animation').value) seek(0);
    renderSizeSamples(next); updateDetail(); loaded();
  } catch {
    if (ownRevision !== revision) return;
    message('load-status', 'Не удалось загрузить символ. Проверьте соединение и повторите.');
    $('retry').hidden = false; $('retry').onclick = () => void choose(id, requestedFamily, document.body.classList.contains('detail-open'));
    $('inspector').setAttribute('aria-busy', 'false');
  }
}
function prepareClip(snapshot?: number) {
  if (!mounted) return;
  const animation = select('animation').value;
  mounted.set(animation === 'transition' && transitionFrom ? transitionFrom : options, { duration: 0 });
  if (snapshot !== undefined) {
    if (animation !== 'transition') mounted.effect(animation, { to: snapshot, duration: 0 });
    clip = undefined;
    return;
  }
  const reducedMotion = input('reduce-motion').checked || preference.matches;
  clip = animation === 'transition'
    ? mounted.set(options, { duration: transitionDuration, reducedMotion })
    : mounted.effect(animation, { reducedMotion });
  clip.pause();
}
function ensureClip() {
  // Seeking to the end completes a playback. A later scrub or reverse needs
  // a fresh clip; completed controls no longer write to the mounted symbol.
  if (!clip || clip.state !== 'running' && clip.state !== 'paused') prepareClip();
}
function seek(value: number) {
  ensureClip();
  if (clip?.duration === 0) {
    const animation = select('animation').value;
    const effect = animation === 'transition' ? undefined : currentEffects()[animation];
    // An explicit gesture snapshot does not need a motion clock. Elapsed hours
    // are not normalized progress, so their reduced clip keeps its endpoint.
    if (value === 0 || (value < 1 && effect && effect.parameter !== 'elapsed-hours')) prepareClip(value);
    else value = 1;
  } else if (clip) clip.seek(value * clip.duration);
  progress(value);
}
function play(reverse = false) {
  if (!mounted || !select('animation').value) return;
  if (driver && !reverse) { stop(); return; }
  stop();
  // The range rounds to its step, including to an endpoint before the last frame.
  let start = position ?? (reverse ? 1 : 0), end = reverse ? 0 : 1;
  if (start === end) { clip?.stop(); clip = undefined; start = reverse ? 1 : 0; }
  // Preparation applies the current reduced-motion choice. Check that clip's
  // timing before choosing an immediate endpoint or creating a driver.
  ensureClip();
  if (!clip) return;
  const duration = clip.duration;
  if (duration === 0) {
    if (reverse) prepareClip(0);
    clip = undefined; progress(end); return;
  }
  seek(start);
  const clock = motion.value(start);
  const unsubscribe = clock.subscribe(seek);
  const controls = clock.animate(end, { duration: Math.abs(end - start) * duration, ease: 'linear', reducedMotion: 'user' });
  const release = () => { unsubscribe(); clock.dispose(); if (driver?.stop === release) { driver = undefined; $('play-label').textContent = 'Воспроизвести'; } };
  driver = { stop: release, finish: () => controls.finish() }; $('play-label').textContent = 'Пауза';
  void controls.finished.then(result => {
    if (driver?.stop === release && result.status === 'finished') { progress(end); clip?.seek(end * duration); clip?.stop(); clip = undefined; }
  }).finally(release);
}
function download(content: string | Uint8Array, type: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content as BlobPart], { type }));
  const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
async function exportFile() {
  if (!symbol) return;
  const animation = select('animation').value, format = select('format').value;
  message('export-status');
  try {
    // Saving a still commits the selected optics, not the preview's passive tween.
    if (format === 'svg' && !animation) mounted?.set(options, { duration: 0 });
    const captured = { symbol, options: { ...options }, transitionFrom, animation,
      format, id: selectedId, color: input('color').value as `#${string}`,
      frame: mounted?.element.outerHTML };
    if (captured.format === 'svg') {
      const svg = (captured.frame ?? renderIcon(captured.symbol, captured.options)).replaceAll('currentColor', captured.color);
      const { svgForExport } = await import('./svg-export.js');
      download(svgForExport(svg), 'image/svg+xml', `${captured.id}.svg`); return;
    }
    const { exportLottie, packDotLottie } = await import('@labpics/icons/lottie');
    // A transition owns two complete poses. Its source must not inherit the destination's date.
    const request = captured.animation === 'transition' && captured.transitionFrom
      ? { transition: { from: captured.transitionFrom, to: captured.options }, duration: transitionDuration }
      : { ...captured.options, ...(captured.animation ? { gesture: captured.animation } : {}) };
    const result = exportLottie(captured.symbol, { ...request, color: captured.color });
    if (!result.ok) { message('export-status', 'Это движение пока нельзя сохранить в выбранном формате. SVG текущего состояния доступен.'); return; }
    if (captured.format === 'dotlottie') download(packDotLottie(result.animation), 'application/zip', `${captured.id}.lottie`);
    else download(JSON.stringify(result.animation), 'application/json', `${captured.id}.json`);
  } catch { message('export-status', 'Не удалось сохранить файл. Попробуйте ещё раз.'); }
}

$('grid').addEventListener('click', event => { const tile = (event.target as HTMLElement).closest<HTMLElement>('[data-id]'); if (tile) void choose(tile.dataset.id!); });
$('grid').addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  const tiles = [...document.querySelectorAll<HTMLButtonElement>('.symbol-tile')]; const index = tiles.indexOf(document.activeElement as HTMLButtonElement); if (index < 0) return;
  const columns = getComputedStyle($('grid')).gridTemplateColumns.split(' ').length;
  const destination = event.key === 'Home' ? 0 : event.key === 'End' ? tiles.length - 1 : index + ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key] ?? 0);
  tiles[Math.max(0, Math.min(tiles.length - 1, destination))]?.focus(); event.preventDefault();
});
input('search').addEventListener('input', renderGrid); select('filter').addEventListener('change', renderGrid);
$('clear-search').onclick = () => { input('search').value = ''; select('filter').value = 'all'; renderGrid(); input('search').focus(); };
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-variant]')) button.onclick = () => {
  variant = button.dataset.variant as IconVariant;
  for (const item of document.querySelectorAll('[data-variant]')) item.setAttribute('aria-pressed', String(item === button));
  renderGrid(); apply({ ...options, variant });
};
for (const name of ['size', 'weight', 'opsz']) input(name).addEventListener('input', () => apply({ ...options,
  size: Number(input('size').value), weight: Number(input('weight').value), opsz: input('auto-optics').checked ? 'auto' : Number(input('opsz').value) }));
input('auto-optics').onchange = () => { $('optics-control').hidden = input('auto-optics').checked; apply({ ...options, opsz: input('auto-optics').checked ? 'auto' : Number(input('opsz').value) }); };
input('color').oninput = () => { colorChanged = true; updateDetail(); };
$('states').onclick = event => { const state = (event.target as HTMLElement).closest<HTMLElement>('[data-state]')?.dataset.state; if (state) { selectedId = families[familyId][state]; apply({ ...options, state }); } };
select('family').onchange = () => void choose(selectedId, select('family').value);
input('date').onchange = () => {
  if (!input('date').validity.valid) return;
  const { date, timeZone, ...rest } = options;
  apply(input('date').value ? { ...rest, date: new Date(`${input('date').value}T12:00:00Z`), timeZone: 'UTC' } : rest);
};
select('animation').onchange = () => {
  clearClip(); updateAnimationChoices();
  const animation = select('animation').value;
  if (!animation || animation === 'transition') mounted?.set(options, { duration: 0 });
  if (animation) seek(0);
  updateDetail();
};
input('reduce-motion').onchange = () => {
  if (!input('reduce-motion').checked || !select('animation').value) return;
  if (driver) driver.finish();
  else { stop(); seek(1); }
};
preference.addEventListener('change', () => {
  if (preference.matches) driver?.finish();
});
$('play').onclick = () => play(); $('reverse').onclick = () => play(true);
input('progress').oninput = () => { stop(); seek(Number(input('progress').value)); };
$('reset').onclick = () => { input('size').value = '24'; input('weight').value = '400'; input('opsz').value = '24'; input('auto-optics').checked = true; $('optics-control').hidden = true; colorChanged = false; setTheme(document.documentElement.dataset.theme === 'dark'); apply({ ...options, size: 24, weight: 400, opsz: 'auto' }); };
$('copy').onclick = async () => { try { await navigator.clipboard.writeText(code()); $('copy-status').textContent = 'Скопировано'; } catch { const selection = getSelection(), range = document.createRange(); range.selectNodeContents($('import-code')); selection?.removeAllRanges(); selection?.addRange(range); $('copy-status').textContent = 'Нажмите Ctrl+C'; } };
$('download').onclick = () => void exportFile();
function syncModal() {
  const open = narrow.matches && document.body.classList.contains('detail-open');
  $('library').inert = open; document.querySelector<HTMLElement>('.topbar')!.inert = open;
  if (open) { $('inspector').setAttribute('role', 'dialog'); $('inspector').setAttribute('aria-modal', 'true'); }
  else { $('inspector').removeAttribute('role'); $('inspector').removeAttribute('aria-modal'); }
}
narrow.addEventListener('change', syncModal);
function closeDetail() {
  if (!document.body.classList.contains('detail-open')) return;
  stop();
  document.body.classList.remove('detail-open'); syncModal();
  const opener = detailOpener?.isConnected && detailOpener.getClientRects().length ? detailOpener : input('search');
  opener.focus();
}
$('close-detail').onclick = closeDetail;
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && narrow.matches) closeDetail();
  if (event.key === 'Tab' && narrow.matches && document.body.classList.contains('detail-open')) {
    const focusable = [...$('inspector').querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)')].filter(node => node.getClientRects().length && !node.closest('fieldset:disabled'));
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
  if (event.key === '/' && !/INPUT|SELECT|TEXTAREA/.test((event.target as HTMLElement).tagName) && !$('library').inert) { event.preventDefault(); input('search').focus(); }
});
function setTheme(dark: boolean) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('theme').setAttribute('aria-label', dark ? 'Светлая тема' : 'Тёмная тема');
  $('theme').title = dark ? 'Светлая тема' : 'Тёмная тема';
  if (!colorChanged) input('color').value = dark ? '#ffffff' : '#101012';
  updateDetail();
}
const followSystemTheme = () => setTheme(systemTheme.matches);
systemTheme.addEventListener('change', followSystemTheme);
$('theme').onclick = () => {
  systemTheme.removeEventListener('change', followSystemTheme);
  setTheme(document.documentElement.dataset.theme !== 'dark');
};
// Stop the preview clock without discarding a document the browser can restore.
window.addEventListener('pagehide', stop);
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
const query = new URLSearchParams(location.search);
variant = query.get('variant') === 'filled' ? 'filled' : 'outline';
for (const button of document.querySelectorAll('[data-variant]')) button.setAttribute('aria-pressed', String((button as HTMLElement).dataset.variant === variant));
input('date').value = new Date().toISOString().slice(0, 10);
$('corpus-count').textContent = `${entries.length} символов. Два начертания. Оптика и движение.`;
$('version').textContent = `v${version}`;
for (const host of document.querySelectorAll<HTMLElement>('[data-icon]')) {
  const image = document.createElement('img'); image.src = `icons/${host.dataset.icon}-outline.svg`; image.alt = ''; image.width = image.height = 18; host.append(image);
}
followSystemTheme(); renderGrid();
const linkedIcon = query.get('icon');
void choose(byId.has(linkedIcon ?? '') ? linkedIcon! : 'time', query.get('family') ?? undefined, !!linkedIcon && byId.has(linkedIcon));
