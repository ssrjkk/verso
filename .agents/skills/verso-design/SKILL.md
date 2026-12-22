# Verso Design Skill

Редакционная дизайн-система Verso: тёплая бумага и тушь, книжный serif для
заголовков, монохромный акцент и цветные «рамки» как единственный декор.

Все значения ниже — из `src/app/globals.css` (`@theme`), `src/app/layout.tsx` и
`src/app/(dashboard)/layout.tsx`. Проверка: `tests/unit/docs-vs-code.test.ts`
падает, если документ расходится с кодом.

## Токены

- Светлая база: `paper #ffffff`, `paper-raised #ffffff`, `paper-sunken #f5f5f5`.
- Тёмная база: `ink-950 #161616`, `ink-900 #262626`, `ink-800 #343434`, `ink-700 #454545`.
- Акцент — монохромный, а не цветной: `accent`, `accent-strong`, `accent-ink` —
  `#262626`; `accent-deep` — `#000000`; `accent-soft` — `#eeeeee`. Цветного
  акцента (прежних оранжевого и киноварного) в теме нет; где эти цвета ещё
  встречаются как данные — DECISIONS §26.
- Семантические цвета: `moss #007575`, `ochre #886400`.
- Рамки-акценты (декор лендинга и карточек): `frame-yellow #fde300`,
  `frame-teal #00a3a3`, `frame-violet #9146e8`, `frame-coral #ff5533`,
  `frame-blue #2f8fff`, `frame-lime #a6d23a`.
- Передний план на чернильных поверхностях: `on-ink #f2ede2` — класс
  `text-on-ink`, а не литерал `text-[#f2ede2]`.
- Tailwind v4, CSS-first через `@theme`; цвета — hex, oklch в файле нет.

## Типографика

- `Playfair Display` → `--font-display` (бренд и заголовки интерфейса),
  `Inter` → `--font-body` (интерфейс и текст), `Literata` → `--font-editorial`
  (редакторский текст публичных страниц и превью блоков), `JetBrains Mono` →
  `--font-mono` (индексы, статусы, API, клавиши, код). Подключены через
  `next/font/google` в `src/app/layout.tsx`, сабсеты `latin` + `cyrillic`
  у всех четырёх; variable-начертания без фиксированных весов.
- Внутри `.font-editorial` заголовки `h1–h3` переопределяются на Literata
  (правило в `globals.css`), брендовый Playfair остаётся снаружи.
- `time` и `table` получают `font-variant-numeric: tabular-nums`: цифры не
  прыгают по ширине.
- Заголовки держатся на `font-display` + отрицательном трекинге
  (`tracking-[-0.02em]`…`tracking-[-0.035em]`), технические подписи —
  `font-mono text-[9px]…text-[10px] uppercase tracking-[0.14em]…[0.2em]`.
- Гарнитуры предыдущей редакции (и порядок их замены) — DECISIONS §26; в коде
  они не встречаются.

## Формы и сетка

- Радиус: `rounded-sm` (208 вхождений) — карточки, контролы, кнопки;
  `rounded-full` — пилюли статусов, счётчики, теги и точки этапов;
  `rounded-2xl` не используется.
- Границы вместо теней; пилюли — только у статусов; декоративных градиентов нет.
- Дашборд: `aside` + `main`, контент ограничен `max-w-6xl`; лендинг шире —
  `max-w-7xl`. Навигационные секции нумеруются `01…`.
- Тема: `next-themes`, `attribute="class"`, `defaultTheme="light"`, `enableSystem`.

## Доступность

- Кольцо фокуса: `:focus-visible { outline: 2px solid var(--color-accent) }`, в
  тёмной теме `outline-color: var(--color-accent-soft)` — то есть токен, а не
  литерал; проверено по computed style в e2e.
- Контраст обычного текста ≥ 4.5:1, axe на светлой и тёмной темах,
  `prefers-reduced-motion` выключает анимации появления и shimmer скелетона.
- Модальные слои (⌘K-палитра, `Modal`, `ConfirmDialog`) получают клавиатуру и
  фокус из одного хука `useDialogA11y`: Escape закрывает, Tab остаётся в
  панели, возврат фокуса — на открывший элемент. См. DECISIONS §25.
- Печать: `.no-print` скрывает сервисные блоки, `.print-clean` — чистый контент.

## Паттерны

- Коллекции описываются схемой полей (`COLLECTION_FIELD_TYPES`, 8 типов),
  отраслевые заготовки — `COLLECTION_TEMPLATES` (8 шаблонов). Числа в копирайте
  лендинга и на страницах входа берутся из этих массивов, а не литералом.
- Kanban и сортировка блоков — dnd-kit, перенос = смена статуса.
- Мутации — tRPC поверх TanStack Query; после успеха данные обновляются:
  `invalidateQueries`/`utils.*.invalidate` в девяти файлах, а `EntryForm`
  делегирует это вызывающей странице (`onSaved` → `refresh()` в
  `collections/[slug]`). Графики — recharts.
- `global-error.tsx` сознательно держит inline-стили с hex: он заменяет root
  layout целиком и не может полагаться на загруженный `globals.css`.
