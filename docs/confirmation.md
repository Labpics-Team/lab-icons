# Показать подтверждение

У `checkmark-circle` жест `draw` работает в обоих начертаниях. В Outline он
рисует галочку внутри неподвижного кольца. В Filled галочка открывает фон
сквозь заливку, поэтому подходит и для цветной подложки.

## В приложении

Для установки без сборки подойдёт [Git-поставка `v0.5.0-dist`](package.md#установка).
Установите также `@labpics/motion`.

На время сохранения скройте `#save-icon` и уберите прежнее подтверждение.
После успеха вызовите `showSaved()` и обновите текст «Сохранено» в области
статуса (`role="status"`). SVG остаётся декоративным.

```js
import * as motion from '@labpics/motion';
import checkmarkCircle from '@labpics/icons/symbols/checkmark-circle';
import { createSymbolMotion } from '@labpics/icons/motion';

const optics = { variant: 'filled', size: 16, weight: 500 };
const host = document.querySelector('#save-icon');
host.hidden = true;
const icon = createSymbolMotion(motion).mount(host, checkmarkCircle, optics);

function showSaved() {
  host.hidden = false;
  return icon.effect('draw');
}
```

При включённом в системе уменьшении движения сразу появится готовая галочка.
При удалении индикатора вызовите `icon.dispose()`.

## Сохранить Lottie

Сохраните пример как `export-confirmation.mjs` и запустите
`node export-confirmation.mjs`. В `confirmation.lottie` попадёт полный жест
с той же оптикой и авторским темпом; цвет задаётся в запросе.

```js
import { writeFile } from 'node:fs/promises';
import checkmarkCircle from '@labpics/icons/symbols/checkmark-circle';
import { exportLottie, packDotLottie } from '@labpics/icons/lottie';

const clip = exportLottie(checkmarkCircle, {
  variant: 'filled', size: 16, weight: 500,
  gesture: 'draw', color: '#236653',
});
if (!clip.ok) throw new Error(clip.reason.message);
await writeFile('confirmation.lottie', packDotLottie(clip.animation));
```

У `cloud-checkmark` и `shield-checkmark` в Outline отметка появляется через
`effect('presence')`. Для Filled у них доступна статическая форма. Жесты
выбранного начертания показывает
[`lottieCapabilities`](lottie.md). Прежний [GlyphIR API](symbol-modules.md)
сохраняет `presence` для самостоятельных отметок; `draw` берёт авторскую
геометрию [текущего символа](symbol-motion.md).
