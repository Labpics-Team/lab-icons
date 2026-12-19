# Lab Icons

Иконки для веба и Compose. У каждой есть два начертания, контурное и залитое.
Толщину линий и пропорции можно подобрать под размер текста.

## SVG для макета

- [Контурные SVG](https://github.com/Labpics-Team/lab-icons/tree/main/masters/figma/2416636003859748575/Outline)
- [Залитые SVG](https://github.com/Labpics-Team/lab-icons/tree/main/masters/figma/2416636003859748575/Filled)

Откройте нужную иконку и нажмите **Download raw file**.

## Начало работы

```sh
pnpm add @labpics/icons
```

- [Вставить SVG и настроить размер, цвет и толщину линий](https://github.com/Labpics-Team/lab-icons/blob/main/docs/render-symbols.md)
- [Подключить иконки в Compose](https://github.com/Labpics-Team/lab-icons/blob/main/native/compose/README.md)
- [Требования к среде разработки](https://github.com/Labpics-Team/lab-icons/blob/main/docs/package.md#среда-разработки)
- [Справка по прежнему API glyph](https://github.com/Labpics-Team/lab-icons/blob/main/docs/symbol-modules.md)

## Состояния и движение

Если иконка меняется вместе с состоянием кнопки, подключите
`@labpics/motion`. При повторном нажатии переход продолжится
с того места, где его прервали.

[Смена состояния и жесты](https://github.com/Labpics-Team/lab-icons/blob/main/docs/symbol-motion.md) · [Экспорт анимации](https://github.com/Labpics-Team/lab-icons/blob/main/docs/lottie.md)

## Работа с исходниками

После `pnpm install --frozen-lockfile` запустите `pnpm verify`. Команда собирает
пакет и проверяет его. Для [локальной сборки каталога](https://github.com/Labpics-Team/lab-icons/blob/main/docs/catalog.md#сборка-и-размещение)
запустите `pnpm catalog:build`. Команда `pnpm catalog:check` проверяет каталог.

[Исходные рисунки](https://github.com/Labpics-Team/lab-icons/blob/main/docs/symbol-source.md) · [Импорт из Figma](https://github.com/Labpics-Team/lab-icons/blob/main/docs/agent-workflow.md) ·
[Авторинг через SDK](https://github.com/Labpics-Team/lab-icons/blob/main/docs/authoring.md) · [Выпуск](https://github.com/Labpics-Team/lab-icons/blob/main/docs/build-release.md) ·
[Вся документация](https://github.com/Labpics-Team/lab-icons/blob/main/docs/README.md)

## Лицензия

[MIT](https://github.com/Labpics-Team/lab-icons/blob/main/LICENSE). Встроенный Geist распространяется по SIL OFL.
