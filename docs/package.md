# Поставка пакета — справка

<!-- Сгенерировано scripts/check-docs-drift.js --write. Не редактировать вручную. -->

Источники: [контракт поставки](../release/contract.json) и [метаданные пакета](../package.json).
Эта справка описывает checkout, а не подтверждает публикацию версии в реестре.

## Установка

Пакет: `@labpics/icons`. Версия checkout: `0.5.0`.

Основной канал — публичный npm:

```sh
pnpm add @labpics/icons
```

Альтернативная ссылка на неизменяемый артефактный тег:

```json
{
  "dependencies": {
    "@labpics/icons": "github:Labpics-Team/lab-icons#v0.5.0-dist"
  }
}
```

## Среда разработки

Версию pnpm задаёт `packageManager` в [package.json](../package.json).
С установленным Corepack запустите в корне проекта `corepack pnpm install --frozen-lockfile`.

| Среда | Ограничение |
|---|---|
| `node` | `>=22.14.0` |
| `pnpm` | `>=11.13.1` |

## Точки входа

| Импорт | JavaScript | Типы |
|---|---|---|
| `@labpics/icons` | `./dist/index.js` | `./dist/index.d.ts` |
| `@labpics/icons/ir` | `./dist/ir/index.js` | `./dist/ir/index.d.ts` |
| `@labpics/icons/ir/recipes` | `./dist/ir/recipes.js` | `./dist/ir/recipes.d.ts` |
| `@labpics/icons/ir/candidates` | `./dist/ir/candidates.js` | `./dist/ir/candidates.d.ts` |
| `@labpics/icons/ir/render` | `./dist/ir/render.js` | `./dist/ir/render.d.ts` |
| `@labpics/icons/authoring` | `./dist/authoring/index.js` | `./dist/authoring/index.d.ts` |
| `@labpics/icons/authoring/compose` | `./dist/authoring/compose.js` | `./dist/authoring/compose.d.ts` |
| `@labpics/icons/render` | `./dist/render/index.js` | `./dist/render/index.d.ts` |
| `@labpics/icons/motion` | `./dist/motion/index.js` | `./dist/motion/index.d.ts` |
| `@labpics/icons/symbols/*` | `./dist/symbols/*.js` | `./dist/symbols/*.d.ts` |
| `@labpics/icons/lottie` | `./dist/export/lottie.js` | `./dist/export/lottie.d.ts` |
| `@labpics/icons/lottie/*` | `./dist/lottie/*.js` | `./dist/lottie/*.d.ts` |
| `@labpics/icons/states/*` | `./dist/states/*.js` | `./dist/states/*.d.ts` |
| `@labpics/icons/variations/*` | `./dist/variations/*.js` | `./dist/variations/*.d.ts` |
| `@labpics/icons/state-variations/*` | `./dist/state-variations/*.js` | `./dist/state-variations/*.d.ts` |
| `@labpics/icons/content-variations/*` | `./dist/content-variations/*.js` | `./dist/content-variations/*.d.ts` |
| `@labpics/icons/gestures/*` | `./dist/gestures/*.js` | `./dist/gestures/*.d.ts` |

## Файлы контракта поставки

Полный упакованный артефакт проверяет `pnpm check:package-artifact`.

Точный список файлов хранится в [release/contract.json](../release/contract.json), поле `files`.

## Транзитивные декларации типов

- `dist/authoring/design-spec.d.ts`
- `dist/authoring/design-symbol.d.ts`
- `dist/authoring/symbol-source.d.ts`
- `dist/export/dotlottie.d.ts`
- `dist/export/symbol-export.d.ts`
- `dist/export/types.d.ts`
- `dist/ir/author-annulus-types.d.ts`
- `dist/ir/author-capsule-motion-types.d.ts`
- `dist/ir/author-capsule-types.d.ts`
- `dist/ir/author-catalog.generated.d.ts`
- `dist/ir/author-clock-motion-types.d.ts`
- `dist/ir/author-content-types.d.ts`
- `dist/ir/author-provenance.d.ts`
- `dist/ir/author-source.d.ts`
- `dist/ir/authored-variation.d.ts`
- `dist/ir/catalog.generated.d.ts`
- `dist/ir/compiler.d.ts`
- `dist/ir/contour-state-types.d.ts`
- `dist/ir/gesture-types.d.ts`
- `dist/ir/glyph-types.d.ts`
- `dist/ir/paint-types.d.ts`
- `dist/ir/request.d.ts`
- `dist/ir/source-state-types.d.ts`
- `dist/ir/state-annulus-types.d.ts`
- `dist/ir/state-common-types.d.ts`
- `dist/ir/state-types.d.ts`
- `dist/motion/execution.d.ts`
- `dist/motion/symbol-state.d.ts`
- `dist/render/optical-grid.d.ts`
