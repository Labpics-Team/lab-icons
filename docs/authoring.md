# Создать свой символ с оптикой и движением

Опишите части знака один раз. `compileDesignSymbol` собирает из них тот же
`IconSymbol`, что у встроенных иконок. Не нужно регистрировать знак в каталоге
или отдельно рисовать исходник для Lottie.

Для Git-установки `v0.5.0-dist` откройте [руководство из этой поставки](https://github.com/Labpics-Team/lab-icons/blob/v0.5.0-dist/docs/authoring.md).
Там пример использует `compileDesignSpec`.

## Собрать знак

Сделаем маяк: кольцо остаётся на месте, сигнальная точка проходит вокруг него.
На 16 px штрих чуть полнее, на 48 px тоньше. Заливка содержит настоящую
прозрачную контрформу, а не круг цвета фона. Оба начертания используют одну
геометрию точек и один жест.

```js
import { compileDesignSymbol } from '@labpics/icons/authoring';

export function beaconMaster({ variant, weight, opsz }, corner = 1) {
  const small = Math.max(0, (24 - opsz) / 8);
  const large = Math.max(0, (opsz - 24) / 24);
  const emphasis = (weight - 400) / 100;
  const ink = 0.055 + 0.040 * small - 0.008 * large + 0.009 * emphasis;
  const dot = (id, center, radius, role) => ({
    id, role, geometry: { kind: 'circle', center, radius }, paint: { kind: 'fill' },
  });
  const shell = (id, radius, role) => corner === 1 ? dot(id, 'center', radius, role) : ({
    id, role, geometry: { kind: 'rect', center: 'center', width: 2 * radius,
      height: 2 * radius, cornerRadius: radius * corner }, paint: { kind: 'fill' },
  });
  const filled = variant === 'filled';
  const rim = filled ? 0.255 - 0.010 * small + 0.008 * large
    : 0.210 - 0.012 * small + 0.012 * large;
  const signalRadius = 0.045 + 0.010 * small + 0.006 * emphasis;
  const signal = { ...dot('signal', 'signal', signalRadius, 'decorator'), anchor: 'center' };
  const outer = rim * (corner + Math.SQRT2 * (1 - corner)) + (filled ? 0 : ink / 2);
  // Считаем от самого дальнего угла. Точка не прилипает к рамке на обороте.
  const orbit = Math.max(0.32, outer + signalRadius + 0.036 + 0.008 * small);
  const parts = filled ? [
    shell('body', rim, 'body'),
    shell('window', 0.160 + 0.011 * small - 0.010 * emphasis, 'decorator'),
    signal,
  ] : [
    { ...shell('body', rim, 'body'), paint: { kind: 'stroke', width: ink } },
    dot('focus', 'center', 0.055 + 0.013 * small + 0.004 * emphasis, 'content'),
    signal,
  ];
  return {
    version: 1,
    anchors: [
      { id: 'center', kind: 'canvas', at: 'center' },
      { id: 'signal', kind: 'polar', from: 'center', angle: -45, distance: orbit },
    ],
    parts,
    composition: filled
      ? { kind: 'mask-subtract', basePartIds: ['body', 'signal'], subtractPartIds: ['window'] }
      : { kind: 'layers' },
    decorators: filled
      ? [{ id: 'window', kind: 'knockout', partId: 'window', targetPartIds: ['body'] }]
      : [{ id: 'signal-overlay', kind: 'overlay', partId: 'signal', targetPartIds: ['body'] }],
    negativeSpace: [{
      id: 'canvas-margin', kind: 'exterior-margin', minimum: 0.14,
      participants: parts.map(part => part.id), measurement: 'ink-bounds-to-canvas',
    }],
  };
}

export function createBeacon({ corner = 1 } = {}) {
  return compileDesignSymbol({
    icon: 'focus-beacon',
    master: at => beaconMaster(at, corner),
    gestures: {
      scan: {
        duration: 720,
        tracks: [{ partId: 'signal', property: 'rotate',
          stops: [[0, 0], [0.12, 12], [0.82, 330], [1, 360]] }],
      },
    },
  });
}
export const beacon = createBeacon();
```

Сохраните пример как `beacon.mjs`. Функция `master` получает вес, оптический
размер и начертание. По умолчанию опоры веса 300 / 400 / 600, размера
16 / 24 / 48. Можно указать свои три опоры для каждой оси в `axes`.
Изменяйте размеры и отношения частей, а не весь знак через `scale`.
Если знак нужно сделать для более тяжёлой типографики клиента, сначала
выберите другой вес. Конструкцию выберите при сборке: `createBeacon({ corner: 0.55 })`
делает тот же маяк более собранным, с округлой квадратной рамкой. Вес, жест
и API те же; нейтральный вариант остаётся прежним. Это настройка рецепта,
а не ещё одна ось, по которой пришлось бы интерполировать разные фигуры.

## Использовать и экспортировать

```js
import { writeFile } from 'node:fs/promises';
import { renderIcon } from '@labpics/icons/render';
import { exportLottie, packDotLottie } from '@labpics/icons/lottie';
import { beacon } from './beacon.mjs';

const options = { variant: 'filled', size: 16, weight: 500 };
await writeFile('beacon.svg', renderIcon(beacon, options), 'utf8');

const result = exportLottie(beacon, { ...options, gesture: 'scan', color: '#236653' });
if (!result.ok) throw new Error(result.reason.message);
await writeFile('beacon.lottie', packDotLottie(result.animation));
```

В интерфейсе передайте тот же знак в `createSymbolMotion(runtime).mount(host,
beacon, options)` и вызовите `mounted.effect('scan')`. Цвет SVG задаёт CSS
`color`; в Lottie экспортируется указанный цвет. Если знак на кнопке
декоративный, подпись задайте кнопке, а не SVG. Компиляцию можно выполнить
при сборке и сохранить объект как JSON: потребитель рендера не загружает
авторский компилятор.

## Тот же знак в Compose

Из того же `beacon` создайте один Kotlin-файл при сборке, рядом с остальными
исходниками приложения. [Подключите Lab Icons для Compose](../native/compose/README.md#подключение).

```js
import { writeFile } from 'node:fs/promises';
import { exportCompose } from '@labpics/icons/authoring/compose';
import { beacon } from './beacon.mjs';

const { file, source } = exportCompose(beacon, { packageName: 'my.app.icons' });
await writeFile(file, source, 'utf8');
```

Добавьте полученный `FocusBeaconSymbol.kt` в `commonMain` своего приложения.
В приложении не нужны Node, SVG или отдельный авторский каталог:

```kotlin
import androidx.compose.ui.unit.dp
import my.app.icons.focusBeacon
import pics.lab.icons.Icon
import pics.lab.icons.rememberIconMotion

val motion = rememberIconMotion(focusBeacon, initialWeight = 500f)
Icon(focusBeacon, tint = labelColor, size = 16.dp, motion = motion)
// В обработчике кнопки:
motion.effect("scan")
```

Compose следует фактическому размеру и читает те же оптические опоры и жест.
Если в одном приложении нужны оба характера маяка, передайте для второго
`name: 'client-beacon'`: это имя Kotlin-значения, не новый знак или рецепт.
Для знака с состояниями передайте в тот же экспорт `{ ...idle, states: { idle, active } }`,
где `idle` и `active` собраны обычным `compileDesignSymbol`. В Compose используйте
`IconMotion.setState("active")`, на вебе — тот же `setState("active")`.
Оптические оси у обоих рисунков должны совпадать, чтобы вес и размер не прыгали при смене состояния.

Открытый плоский штрих и вращение вокруг свободной оптической опоры без связи с контуром
не помещаются в текущий формат Compose. Экспорт сообщит об этом вместо
того, чтобы молча скруглить штрих или сдвинуть шарнир. Для нецелого времени
жеста укажите миллисекунды целым числом.

## Что сохраняется

- В центре осей `renderIcon` возвращает исходный SVG этой опоры. Фигура
  Figma и встроенный каталог не меняются.
- Между опорами движутся соответствующие точки, толщина и pivot, а не весь
  SVG. Части и порядок окраски остаются прежними. У прямоугольника радиус
  может начинаться с нуля: острая опора остаётся острой. Если разметка
  меняется по смыслу, это другой вариант, а не промежуточный вес.
- Проверяются границы чернил и объявленные просветы, в том числе между
  соседними опорами. `opsz: 'auto'` ограничен краями авторского диапазона,
  явное значение за его пределами отклоняется. Это не автоматическая
  проверка вкуса или всех самопересечений: сравните новый знак при 16, 24
  и 48 px рядом с остальными. Одинаковые мастера не придумывают движения
  по оси: меняется только то, что задал автор.
- Для жеста, перехода и Lottie точные SVG-дуги переводятся в соответствующие
  кубические сегменты при сборке, не при рендере. `x` и `y` задаются долями
  холста, `rotate` градусами, `opacity` от 0 до 1. `compound` красится как
  одна часть `shape`: у его вычитающих контуров нет отдельных красок или
  дорожек. Для независимого движения остаются `layers` и `mask-subtract`.

Если нужен только один статический рисунок без оптических опор, используйте
`compileDesignSpec(spec, { icon })` и сохраните `glyph.svg`. Описание
примитивов, якорей и ошибок есть в [справочнике DesignSpec](authoring-reference.md).
