# Показать и настроить символ

Для готового SVG импортируйте `outline` или `filled` из модуля иконки.
Вставьте строку в контейнер внутри кнопки. Доступное имя задайте самой кнопке.

```js
import { outline } from '@labpics/icons/symbols/plus-circle';

document.querySelector('#icon').innerHTML = outline;
```

Если нужно изменить пропорции или толщину линий, используйте `renderIcon`.

```js
import icon from '@labpics/icons/symbols/plus-circle';
import { renderIcon } from '@labpics/icons/render';

const element = document.querySelector('#icon');
element.style.color = '#2463eb';
element.innerHTML = renderIcon(icon, {
  size: 20, variant: 'outline', weight: 500, opsz: 'auto',
});
```

`renderIcon` возвращает SVG-строку. `size` задаёт логические CSS-пиксели;
плотность дисплея не является оптическим размером. `opsz: 'auto'` следует size
в пределах 16…48. Явный `opsz` независим от размера: крупный предпросмотр может
показывать оптику 16. `weight` принимает 300…600. Оси и опоры находятся в
`icon.data.axes`; неверные числа и выход за явный диапазон отвергаются.

Outline и Filled имеют собственные авторские masters. Значения 400/24 сохраняют
исходные контуры. Между опорами числовые коэффициенты меняют толщину, просветы,
контрформы и оптические поправки; CSS stroke не заменяет конструкцию символа.
При импорте только `outline` или `filled` сборщик может удалить числовые данные и код отрисовки.

SVG наследует `currentColor` и декоративен по умолчанию. Для самостоятельного изображения задайте доступное название
контейнеру с `role="img"`.

Если один знак вставляется прямо в HTML несколько раз, передайте третьим
аргументом уникальный ID экземпляра, например из React `useId`:
`renderIcon(icon, options, instanceId)`. Видимый знак сохранит вырезы, даже
если соседняя копия скрыта. Для отдельного SVG-файла ID не нужен.

Для смены свойств и прерываемого движения используйте
[createSymbolMotion](symbol-motion.md). Оптика, состояния и дата одинаковы
для SVG, [экспорта](lottie.md) и [Compose](../native/compose/README.md).
Часы и календарь получают явное время от приложения.

Ранние `glyph()` и `glyphCapabilities()` описаны в
[справке совместимости](symbol-modules.md). Их `AUTHOR_PARITY_REQUIRED`
не ограничивает `renderIcon` и `createSymbolMotion`.
