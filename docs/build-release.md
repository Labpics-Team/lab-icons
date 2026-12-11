# Собрать и выпустить пакет

Требования к инструментам находятся в [справке пакета](package.md#среда-разработки).
Геометрические проверки используют сохранённые авторские версии из Git.
Для shallow checkout сначала выполните `git fetch --unshallow origin`.

## Проверить изменение

```sh
pnpm install --frozen-lockfile
pnpm verify
```

`verify` собирает пакет и проверяет его состав, геометрию, движение, типы и тесты.
Список команд находится в [package.json](../package.json), поддерживаемые Node и ОС —
в [CI](../.github/workflows/ci.yml). Для проверки одной области используйте
`pnpm test anatomy-generation` или фильтр Vitest `-t`.

Для просмотра изменённых символов выполните
`node scripts/build-source-atlas.mjs` и откройте `preview/source-atlas.html`.
Атлас показывает Outline/Filled при 16/24/48 px. `pnpm observatory` сравнивает
ранние compatibility-модели.

## Собрать

```sh
pnpm build
pnpm pack
```

`prepack` повторяет сборку. Состав артефакта задан в
[release/contract.json](../release/contract.json); `pnpm check:package-artifact`
проверяет установленный пакет в отдельном проекте.

После изменения метаданных или контракта обновите справку:

```sh
node scripts/check-docs-drift.js --write
```

## Выпустить

Выберите версию по [политике совместимости](semver-policy.md).
После merge и успешного CI запустите штатный workflow:

```sh
gh workflow run release-packages.yml --ref main
```

Он публикует уже проверенные npm, Maven и каталог того же коммита.
Если CI ещё не завершён или его артефакты истекли, завершите либо повторите CI
этого SHA и запустите выпуск снова. Исходный тег — `v<version>`, Maven —
`maven-compose-v<version>`. Адрес Maven и подключение находятся в
[справке Compose](../native/compose/README.md). Каталог распаковывается в `/icons/`.

Npm Trusted Publisher настраивается для `Labpics-Team/lab-icons`,
workflow `release-packages.yml`; [инструкция npm](https://docs.npmjs.com/trusted-publishers/).
Workflow проверяет установку опубликованных пакетов и целостность release assets.
Незавершённый черновик можно продолжить повторным запуском.
Опубликованные версии неизменяемы: исправление выпускается новой версией.
