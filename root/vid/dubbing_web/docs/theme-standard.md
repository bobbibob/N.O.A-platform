# Контракт тем платформы (задача #71)

Документация, не код. Три принятые темы (matrix/geo/brazilpasport) этим файлом не меняются — только описывается
их текущий контракт и правило для будущих тем. Реальный накат переменных в ядро/CSS — отдельным диффом, только
по решению координатора/владельца.

## 1. Что сейчас

Три механизма переключения темы работают одновременно и частично дублируют друг друга:

- `data-page-theme` (`matrix`/`lightmatrix`/`light`) — только для варианта matrix, ставится `theme-select.js`.
- `data-theme` + `data-mode` (`light`/`dark`) — для geo/brazilpasport (и зеркально для matrix).
- `data-visual-skin` (`brazilpasport`/`default`) — отдельный третий флаг только ради бразильской темы.

Унификация этих трёх атрибутов — технический долг, вынесена за рамки v1 (см. раздел 6).

### 1.1 Каркасные переменные (уже обязательны для каждой принятой темы)

Каждая принятая тема переопределяет один и тот же набор — без него шторка/чат/формы остаются в дефолте:

`--paper --ink --line --soft --surface --accent-ink` (всегда пара light+dark).

`--green`/`--muted` — legacy, принадлежат только `.hero`, темы их не трогают.

### 1.2 Сравнение значений (geo, brazilpasport)

| переменная | geo light | geo dark | brazilpasport light | brazilpasport dark |
|---|---|---|---|---|
| `--paper` | `#f3efe3` | `#10242b` | `#faf6ea` | `#0d2f22` |
| `--ink` | `#17424a` | `#d9ece6` | `#0d2f22` | `#f7e8b0` |
| `--line` | `#2f6f6b` | `#3a8f89` | `#c9a227` | `#c9a227` |
| `--soft` | `#e7ddc9` | `#15323b` | `#f3ecd4` | `#123c2b` |
| `--surface` | `#eee8da` | `#13303a` | `#f6efdd` | `#0f3527` |
| `--accent-ink` | `#e8f3ea` | `#0b171b` | `#f7e8b0` | `#0d2f22` |

Видно: `--line` у brazilpasport один и тот же в light/dark (золото-акцент не меняется), у geo — меняется. Оба варианта
допустимы, стандарт не требует различия light/dark для каждой переменной.

### 1.3 Карта «Око сети»

`--eye-base` (agents.css:8) + ручной override `background/border-color/box-shadow` на `.agent-tree`. Обе принятые
темы красят `.agent-tree` через `--eye-base`, каждая со своим значением. Зоны работы: `--area-youtube/--area-web/--area-vps2/--area-social`.

### 1.4 Главная проблема (почему добавлять тему больно)

Поверхности `.topbar` (border), `.video-card`, `.video-number`, `.primary` (+hover), `.policy` (+h2),
`.chat-messages`, `input/select`, `.chat-form textarea`, `.login-panel form` — **не переменные**: в каждой теме
целиком повторяются одни и те же CSS-блоки со своими хардкод-цветами. Это 10+ блоков copy-paste на тему.
В `matrix-page.css` вдобавок тройной fallback `var(--mx-accent,var(--mx-accent,#7cc49a))` — следы правок без
очистки.

## 2. Предложение v1 (безопасное, принятые темы не трогает)

Не переименовываются уже рабочие `--paper/--ink/--line/--soft/--surface/--accent-ink/--eye-base/--area-*` — риск
задеть принятые темы. Добавляется НОВЫЙ слой `--noa-*` для поверхностей, которые сейчас дублируются селекторами,
с дефолтами = текущему поведению (fallback внутри `var()`), чтобы 3 принятые темы продолжали работать без правок:

| группа переменных | что красит |
|---|---|
| `--noa-card-bg` / `--noa-card-border` / `--noa-card-shadow` | `.video-card`, `.policy`, `.login-panel form` |
| `--noa-badge-bg` / `--noa-badge-ink` | `.video-number` |
| `--noa-accent-bg` / `--noa-accent-border` / `--noa-accent-ink` / `--noa-accent-bg-hover` | `.primary` (+hover) |
| `--noa-input-bg` / `--noa-input-border` / `--noa-input-ink` | `input`/`select`/`textarea` |
| `--noa-chat-bg` | `.chat-messages` |
| `--noa-topbar-border` | `.topbar` border-bottom |

## 3. Правило light/dark

`html[data-theme="X"] { ...light... }`, затем `html[data-theme="X"][data-mode="dark"] { ...dark... }` — по образцу
geo/brazilpasport. Один файл на тему, оба набора внутри одного файла.

## 4. Структура новой темы (манифест)

1. Файл `public/<name>-theme.css`.
2. В `theme-select.js`: добавить `<name>` в массив `VARIANTS` (1 строка).
3. В `index.html`: `<option>` в `#theme-variant-select`.
4. Обязательные блоки в файле, в порядке: фон `html`+dark, `body: transparent`, `--noa-card-*`, `--noa-badge-*`,
   `--noa-accent-*`, `--noa-input-*`, `--noa-chat-*`, `--noa-topbar-border`, затем каркас
   `--paper/--ink/--line/--soft/--surface/--accent-ink` (light+dark), затем `.agent-tree`/`--eye-base` (light+dark).
5. Явный запрет трогать: `.hero`, `.hero-agents`, `#page-matrix`, `#page-theme-toggle`, разметку логотипа
   (`.platform-logo*`, `.nolg*`) — печать Novus Ordo Agentum менять нельзя ни одной теме (решение владельца
   6 октября 2026).

## 5. Чек-лист «тема готова»

- grep: в новом файле присутствуют все 6 групп `--noa-*` и все 6 каркасных переменных — и на light, и на dark.
- grep по hex-цветам в `index.html`/`agents.css`/catalog и т.п.: убедиться, что ни одна из перечисленных
  поверхностей не осталась с цветом, не зависящим от `[data-theme="<new>"]`.
- визуально: скриншот light+dark — карточка, кнопка primary, инпут, чат, шторка, карта «Око».
- логотип не изменился (сравнить с дефолтом).

## 6. Вынесено за рамки v1 (не трогать без отдельного решения)

- Унификация трёх атрибутов-переключателей (`data-page-theme` vs `data-theme` vs `data-visual-skin`) — явный
  технический долг, но рефактор задевает все 3 принятые темы + `theme-select.js` → отдельное решение
  владельца/координатора, не делается сейчас.
- Миграция matrix/geo/brazilpasport на сами `--noa-*` (сейчас это только фон для будущих тем; старые темы
  остаются как есть, раз приняты и закрыты).
- Модульность (`.age`) — если темы станут модулями Техника, контракт переменных не меняется, меняется только
  механика подключения файла; согласовать с техником/аналитиком отдельно, не делается сейчас.
