# Stepchess Auto-Solver — проект расширения (Chromium / MV3)

Документ-основа. Всё ниже — результат разбора сохранённых страниц
`Сайт.html` (задача не решена) и `Сайт + окно с кнопкой Далее.html` (задача решена)
и минифицированных бандлов `Сайт_files/c(1).min.js` (React + логика пазла)
и `Сайт_files/c.min.js` (chess.js + Chessground).

---

## 1. Что выяснено про сайт (факты, а не догадки)

### 1.1 Доска
* Доска — **Chessground** (старая сборка, класс `.cg-board-wrap`), создаётся так:
  `window.cg = Chessground(document.getElementById("dirty"), {fen: this.pos, turnColor: ..., orientation: ..., events:{move: this.move}, movable:{color:..., dests: ...}})`.
* Разметка (см. `Сайт.html:1476`):

```html
<div id="dirty" class="cg-board-wrap orientation-white manipulable" style="width:540px;height:540px">
  <div class="cg-board">
    <square class="last-move" style="transform: translate(202.5px, 270px);"></square>
    <piece class="black king" style="transform: translate(270px, 67.5px);"></piece>
    ...
  </div>
  <coords class="ranks">…</coords><coords class="files">…</coords>
</div>
```

* Клетка = `rect.width / 8` (540 px → 67.5 px).
  `x/67.5` = индекс вертикали (a..h), `y/67.5` = строка сверху (`rank = 8 - index`).
* Классы фигуры: `white pawn|knight|bishop|rook|queen|king`, аналогично `black …`.
* Ориентация: класс `orientation-white` / `orientation-black` на `#dirty`
  (если играем чёрными и доска перевёрнута — координаты инвертируются).
* `<square class="last-move">` — подсветка последнего хода (полезно как эвристика).

### 1.2 Чей ход
* Бейдж над доской: `<h6 class="badge badge-light puzzle-turn-indicator">Ход белых</h6>`
  (`badge-light` = белые, `badge-dark` = чёрные; тексты из
  `CoursePuzzlePuzzleWhiteToMove = 'Ход белых'`, `CoursePuzzlePuzzleBlackToMove = 'Ход черных'`,
  см. `Сайт.html:1569`, `1579`).
* Надёжнее: `instance.game.turn()` / FEN-поле хода у React-инстанса (см. 1.4).

### 1.3 Данные задачи в странице
```js
var apos = '1r3rk1/6bp/p5p1/3b1p2/2Q1pP2/4P1P1/P5BP/1RB2RK1 b - - 0 1'; // полный FEN старта
var pos  = 'dd3f41…'  // тот же FEN в закодированном виде (то, что читает React)
var m    = 'b70f55…'  // закодированный список ходов решения
var ma, em            // плоские списки SAN (логикой пазла НЕ используются — мусор в снапшоте)
var start_black = '0';
```

### 1.4 React-инстанс пазла — главный источник правды
Бандл — React 17 (ключи `__reactFiber$…`, `__reactProps$…`).
Класс-компонент пазла имеет состояние:

| поле | смысл |
|---|---|
| `state.fen` | стартовый FEN |
| `state.moves` | **массив вариантов**, каждый — массив ходов-плей по порядку (наш ход, ответ сайта, наш ход, …) |
| `state.correct_i` | индекс текущего варианта |
| `state.checkCounter` | сколько плей уже сыграно |
| `state.historyy` | фактические SAN сыгранных плей |
| `state.puzzle_current_state` | `pending` / `good` / `error` / `over` |
| `state.first_move` | цвет, за который играем (`white` / `black`) |
| `state.attempt_saving`, `state.daily_attempt_limit_allowed` | блокировки хода |
| `this.game` | экземпляр **chess.js** → `game.fen()` = живой FEN со всеми правами |
| `this.move(from, to, mode)` | обработчик хода, который Chessground дергает через `events.move` |

Ход решения в `state.moves[i][j]` хранится **либо** как SAN (`"Qxg5#"`),
**либо** как `"from-to"` / `"from-to-…-q"` (UCI + превращение).

### 1.5 Валидация хода (метод `move`)
```js
var e = this.game.move({from:t, to:n, promotion:this.state.promotion});
if (e === null) { this.game.undo(); return false; }
...
var z = (t+"-"+n === from+"-"+to || e.san === expected) && prefixEqual(state.historyy, moves[i]);
if (z) { state.checkCounter++; checker(false); }          // принято
else   { this.game.undo(); cg.set({fen: game.fen()}); … } // «Неверное решение»
```
Последствия:
* **неверный ход просто отменяется** (доска возвращается, `puzzle_current_state='error'`,
  `countError++`), задача не блокируется → можно сразу пробовать следующий кандидат;
* после верного хода `checker(false)` через **250 мс** вызывает `makeNextMove()`,
  который сам играет сохранённый **ответ сайта** и делает `cg.set({fen})`
  → доска обновляется сразу двумя ходами;
* если `checkCounter >= moves[correct_i].length` → вариант закончен → `setOver()`.

### 1.6 «Задача решена»
`setOver()` ставит `puzzle_current_state = 'over'` и рендерит окно результата:

```html
<div class="d-flex justify-content-center abs animated bounceIn" id="stars_modal_container">
  … звёзды, «Прогресс по теме», прогресс-бар …
  <a class="btn btn-block btn-primary … modal-tile"><span class="modal-tile__text">Далее</span></a>
  <a class="btn btn-block btn-success  … modal-tile"><span class="modal-tile__text">Снова</span></a>
  <a class="btn btn-block btn-warning  … modal-tile"><span class="modal-tile__text">К позиции</span></a>
  <a class="btn btn-block btn-info     … modal-tile"><span class="modal-tile__text">В тему</span></a>
</div>
```

Проверено: в нерешённой странице `#stars_modal_container` **нет вообще**
(`Сайт.html` — 0 вхождений), в решённой — есть (`Сайт + окно с кнопкой Далее.html:1476`).
`#stars .modal-tile__text` = "Далее" — ссылка на следующую задачу (полный переход страницы).

**Важно:** `window.nextbtn = true` и нижняя ссылка «Далее» присутствуют **всегда**
(в нерешённой странице тоже) — как признак решения не годятся.

---

## 2. Архитектура расширения

MV3, без сборщика (чистый JS + ES-модули там, где можно).

```
Stepchess_extension/
├─ manifest.json
├─ background/
│  └─ service-worker.js        # роутер сообщений, offscreen-документ, badge
├─ offscreen/
│  ├─ offscreen.html
│  └─ offscreen.js             # Worker(Stockfish) + UCI-клиент + chess-утилиты
├─ engine/
│  ├─ stockfish-19-lite-single.js    # ~30 КБ загрузчик
│  └─ stockfish-19-lite-single.wasm  # ~1.8 МБ NNUE-lite, single-thread
├─ content/
│  ├─ bridge.js                # world: MAIN  — доступ к window.cg / React / chess.js
│  ├─ content.js               # world: ISOLATED — оркестратор + UI-панель
│  ├─ panel.css
│  └─ ui.js                    # рендер панели и мини-доски (Shadow DOM)
├─ popup/
│  ├─ popup.html / popup.js    # настройки
│  └─ popup.css
├─ lib/
│  ├─ chess-lite.js            # fallback: FEN/SAN/UCI без зависимости от страницы
│  └─ protocol.js              # общие типы сообщений
└─ icons/
```

### manifest (ключевое)
```json
{
  "manifest_version": 3,
  "name": "Stepchess Auto-Solver",
  "version": "0.1.0",
  "permissions": ["storage", "scripting", "offscreen"],
  "host_permissions": ["*://stepchess.ru/*"],
  "background": { "service_worker": "background/service-worker.js", "type": "module" },
  "content_scripts": [
    { "matches": ["*://stepchess.ru/*"], "js": ["content/bridge.js"], "world": "MAIN", "run_at": "document_idle" },
    { "matches": ["*://stepchess.ru/*"], "js": ["content/content.js"], "world": "ISOLATED", "run_at": "document_idle" }
  ],
  "action": { "default_popup": "popup/popup.html" },
  "content_security_policy": {
    "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"
  }
}
```
`world: "MAIN"` (Chrome 111+) — без инъекций `<script>` и без `web_accessible_resources`.

### Потоки данных
```
content.js (ISOLATED)  ──window.postMessage(nonce)──▶  bridge.js (MAIN)
        │                                                    │ window.cg / React fiber / window.Chess
        │  chrome.runtime.sendMessage({to:'sw', engine:…})    │
        ▼
service-worker.js ──chrome.runtime.sendMessage({to:'offscreen'})──▶ offscreen.js
                                                                     └─ Worker(Stockfish)
```

---

## 3. Модули и их функции

### 3.1 `content/bridge.js` (MAIN) — «глаза и руки»
Экспортирует в `window.__sca` (и отвечает на `postMessage`):

| функция | как реализуется | зачем |
|---|---|---|
| `getState()` | `#dirty` → `__reactFiber$…` → вверх по `.return` до `stateNode.game && stateNode.state.moves` | FEN, чей ход, `puzzle_current_state`, `correct_i/checkCounter`, список решения, `first_move` |
| `getFen()` | `inst.game.fen()` → fallback `window.cg.getFen()` → fallback парсинг `<piece>` | позиция для движка |
| `getBoardPieces()` | парсинг `<piece>` из DOM (класс + transform) | визуализация «что видит движок», fallback-FEN |
| `getTurn()` | `game.turn()` / `.puzzle-turn-indicator` | чей ход |
| `isSolved()` | `state.puzzle_current_state === 'over'` **или** наличие `#stars_modal_container a.modal-tile` с текстом «Далее» | п.4 задачи |
| `playMove(from,to)` | `inst.move(from,to)` (штатный обработчик, мгновенно) | ход |
| `playMoveByClick(from,to)` | fallback: синтетические `mousedown` на `.cg-board` в центре клетки → `mousemove`/`mouseup` на `document` | если инстанс недоступен |
| `clickNext()` | клик по `a.modal-tile` с `.modal-tile__text` === "Далее" | авто-переход |
| `toSan/uciToSan` | `window.Chess` сайта (chess.js) | подписи ходов |
| `subscribe()` | `MutationObserver` на `#dirty .cg-board` + `#stars_modal_container` | события позиции/решения |

Поиск инстанса (устойчивый):
```js
function findInstance(){
  const el = document.getElementById('dirty') || document.querySelector('.cg-board-wrap');
  if (!el) return null;
  const k = Object.keys(el).find(x => x.startsWith('__reactFiber$'));
  let f = k ? el[k] : null;
  while (f) {
    const i = f.stateNode;
    if (i && i.game && typeof i.move === 'function' && i.state && i.state.moves) return i;
    f = f.return;
  }
  return null;
}
```

### 3.2 `content/content.js` (ISOLATED) — оркестратор
* Инициализация панели (Shadow DOM, `z-index:2147483000`, `position:fixed`).
* Машина состояний авторешения (см. §5).
* Запросы к движку через SW, отмена по `stop`.
* Хранение настроек (`chrome.storage.sync`), восстановление после перехода «Далее».
* Не мешает доске: `panel.addEventListener('mousedown', e => e.stopPropagation())`.

### 3.3 `offscreen/offscreen.js` — движок
* `new Worker(chrome.runtime.getURL('engine/stockfish-19-lite-single.js'))`.
* UCI-клиент: `uci` → `isready` → `setoption name Threads value 1`,
  `Hash 32`, `MultiPV N`, `Skill Level 20`, `ucinewgame`.
* Запрос: `position fen <fen>` + `go movetime X` (или `depth D`, или `searchmoves …`).
* Парсинг `info depth … multipv … score cp/mate … pv …` → массив линий.
* Ответ: `{requestId, bestmove, lines:[{rank, uci, san, cp|mate, depth, pv}]}`.
* `stop` по требованию (смена позиции / отмена).
* Конвертация UCI→SAN через `lib/chess-lite.js` (не зависит от сайта).

### 3.4 `background/service-worker.js`
* `chrome.offscreen.createDocument({url:'offscreen/offscreen.html', reasons:['WORKERS'], justification:'Stockfish WASM'})` — лениво, один раз.
* Роутер сообщений content ⇄ offscreen, `requestId`.
* Badge: `ON` / `⏸` / `✔`.
* `chrome.commands` (Alt+S — старт/стоп) — опционально.

### 3.5 `content/ui.js` + `panel.css` — интерфейс (п.1 задачи)
Панель справа снизу, перетаскиваемая, сворачиваемая:

```
┌─────────────────────────────────────────┐
│ ♟ Stepchess Auto          [—] [×]       │
│ ● Статус: анализ… / ждём ход сайта      │
├─────────────────────────────────────────┤
│   a b c d e f g h      Ход: чёрных      │
│ 8 ♜ · ♛ · · ♜ · ♚ 8    Оценка: +3.21    │
│ 7 · · · · · · ♝ ♟ 7    Глубина: 12      │
│ 6 ♟ · · · · · ♟ · 6    Время: 180 мс    │
│ 5 · · · ♝ · ♟ · · 5    Ходов: 3         │
│ 4 · · ♕ · ♟ ♙ · · 4    Плей: 5          │
│ 3 · · · · ♙ · ♙ · 3                     │
│ 2 ♙ · · · · · ♗ ♙ 2    [Авторешение ▶]  │
│ 1 · ♖ ♗ · · ♖ ♔ · 1    [Ход] [Анализ]   │
│   a b c d e f g h      [Далее ▶] (если решено)
├─────────────────────────────────────────┤
│ Ходы по Stockfish:                      │
│ 1. Qxd6  +3.21   Qxd6 Rxd6 Qf5 …        │
│ 2. Qc4   +0.85   Qc4 …                  │
│ 3. Qf5   +0.62   Qf5 …                  │
├─────────────────────────────────────────┤
│ Лог: отправлен Qxd6 → ждём ответ сайта… │
└─────────────────────────────────────────┘
```

* Мини-доска строится **из того же FEN**, что уходит в движок (визуальный контроль
  «что видит движок»), клетка лучшего хода подсвечивается (from/to).
* «Список следующих ходов» = MultiPV-линии Stockfish (SAN + оценка + короткий PV).
  Это **анализ на текущий ход**, а не заранее просчитанная линия партии.
* Дополнительно (опция): SVG-стрелка поверх настоящей доски сайта.

---

## 4. Чтение данных с сайта (п.3 задачи)

Приоритет источников, чтобы не сломаться при обновлении сайта:

1. **React-инстанс**: `game.fen()` (полный FEN: права рокировки, en passant, счётчики),
   `puzzle_current_state`, `first_move`, `checkCounter`, `moves`.
2. **`window.cg.getFen()`** — Chessground сам умеет; FEN без прав рокировки
   (приемлемый fallback для анализа).
3. **DOM-парсинг**: `piece` → `{sq, color, type}` → FEN; чей ход — `.puzzle-turn-indicator`;
   ориентация — класс `orientation-*`.

Кто ходит:
* `ourColor = state.first_move` (или `game.turn()` в момент, когда позиция «наша»);
* «наш ход» ⟺ `game.turn()` соответствует нашей стороне **и** `puzzle_current_state ∈ {pending, good}`
  **и** `!state.attempt_saving` **и** `state.daily_attempt_limit_allowed`.

---

## 5. Алгоритм авторешения — ОДИН ход за раз (п.2 задачи)

Ключевая идея: после нашего хода сайт сам играет ответ из решения (задержка 250 мс),
поэтому глубокий просчёт собственной линии **бесполезен** — противник «бесплатный».
Считаем ровно одну позицию → один ход → ждём сайт → заново.

```
start():
  loop:
    ждать(наша позиция и pending/good), таймаут 3с
    если isSolved()  → стоп, статус «Решено», (опц.) clickNext()
    fen  = getFen()
    line = engine.analyze(fen, {multipv, movetime=150, depthMax=14})   // 1 запрос
    обновить UI: мини-доска, оценка, список линий
    кандидаты = line.map(l => l.uci)                     // отсортированы движком
    для move в кандидаты:
        before = fen
        playMove(move.from, move.to)
        r = ждать_реакцию(до 2500 мс)
        если r == 'accepted' или r == 'solved': break       # сайт ответил / решил
        если r == 'rejected': continue                      # откат, пробуем следующий
    если все кандидаты отклонены → engine.analyze(multipv=6) и ещё круг
```

`ждать_реакцию()` — опрос состояния каждые 40 мс:
* `puzzle_current_state === 'over'` → `solved`;
* `countError` вырос / `puzzle_current_state === 'error'` → `rejected`;
* `game.fen() !== before` → `accepted` (сайт уже сыграл ответ, FEN изменился на 2 полухода);
* таймаут → считаем `unknown` → перечитываем FEN и продолжаем (не спамим повторами).

Тайминги (оценка): движок 120–250 мс + сайт 250 мс + анимация ≈ **500–600 мс на полуход**,
задача из 3–4 наших ходов — **2–3 секунды**.

### Почему Stockfish-ход обычно совпадает с решением
Пазлы stepchess — тактические («найди лучший ход», мат в N), решение = объективно
лучший ход. Но бывают позиции с несколькими равными выигрышами, а сайт принимает один
— поэтому и нужен «лестничный» перебор кандидатов из MultiPV + повторная попытка.

### Режим «мгновенно» (опция, по умолчанию выкл.)
`state.moves[correct_i][checkCounter]` — это **готовый ключ ответов**, который сайт
присылает в браузер. Можно играть сразу его: 0 мс на анализ, 100 % совпадение.
Включается галочкой «Играть по решению сайта»; основной режим — всё-таки Stockfish.
Плюс: этот же список — идеальный «оракул» для отладки движка/валидации.

---

## 6. Stockfish: сборка и интеграция

| параметр | значение |
|---|---|
| источник | npm `stockfish@19.0.1` (GitHub `nmrugg/stockfish.js`, релиз v19.0.1) |
| файлы | `stockfish-19-lite-single.js` + `.wasm` (~1.8 МБ, NNUE-lite) |
| потоки | **single-thread** → не нужны SharedArrayBuffer / COOP-COEP |
| CSP | `'wasm-unsafe-eval'` в `extension_pages` |
| где живёт | offscreen-документ (`reasons:['WORKERS']`) + Web Worker |
| Hash / Threads | 32 МБ / 1 |
| поиск | `go movetime 150` + ранний выход при `mate`; `MultiPV 1`, при отказе → `MultiPV 6` |
| отмена | `stop` при смене FEN (requestId-эпоха) |

Почему offscreen, а не content script: Worker из `chrome-extension://` в контексте
страницы упирается в CSP сайта; offscreen-документ живёт в origin расширения и
переживает переключение вкладок. Обмен — через SW, задержка 1–3 мс.

---

## 7. Детект «решено» (п.4 задачи)

```
solved = inst.state.puzzle_current_state === 'over'
      || !!document.querySelector('#stars_modal_container a.modal-tile')
```
DOM-наблюдатель: `MutationObserver(document.body, {childList:true, subtree:true})`
на появление `#stars_modal_container` — именно так в решённой копии страницы
появляется «небольшое окошко» со звёздами и кнопкой **Далее**
(`Сайт + окно с кнопкой Далее.html:1476`).

Реакция UI: статус «✔ Задача решена», кнопка «Далее» в панели становится активной;
опция «авто-переход» сама кликает ссылку `modal-tile` с текстом «Далее» (полная
перезагрузка страницы → content script поднимается заново и, благодаря флагу
в `chrome.storage.session`, продолжает авторешение).

---

## 8. Настройки (popup + панель)

`chrome.storage.sync`:
```js
{
  autosolveOnLoad: false,   // продолжать после перехода «Далее»
  movetime: 150,            // мс на позицию
  maxDepth: 14,
  multipv: 1,               // 1 → быстрее; при отказе автоматически 6
  autoNext: false,          // самому жать «Далее»
  moveDelay: 0,             // искусственная пауза (для «человечности»)
  mode: 'stockfish',        // 'stockfish' | 'site-solution'
  showOverlay: true,        // стрелка на доске сайта
  showPanel: true
}
```

---

## 9. План реализации по этапам

1. **Каркас**: `manifest.json`, SW, offscreen-плейсхолдер, пустая панель —
   проверка, что расширение грузится и панель появляется на странице задачи.
2. **Чтение позиции**: `bridge.getState()` + мини-доска в панели + вывод FEN/чей ход.
   Проверка на живой странице: позиция совпадает с доской сайта.
3. **Движок**: скачать `lite-single`, поднять Worker в offscreen, UCI-обмен,
   показать линии в панели. Проверка: `bestmove` осмысленный, время < 300 мс.
4. **Один ход**: `playMove` через инстанс (+ fallback клики), детект `accepted/rejected/solved`,
   ручная кнопка «Ход».
5. **Автоцикл**: кнопка «Авторешение», ожидание ответа сайта, лестница кандидатов,
   лог в панели. Проверка на 10–15 задачах подряд.
6. **Совместимость**: перевёрнутая доска (игра за чёрных), превращение пешки,
   «Далее»/авто-переход, восстановление после перезагрузки, задачи типа
   stars/candy/guard (там логика другая — оставляем Stockfish-режим).
7. **Полировка**: настройки, хоткеи, иконки, иконка-badge, README с установкой.

---

## 10. Риски и запасные варианты

| риск | митигация |
|---|---|
| сайт сменит бандл → нет React-инстанса | fallback: `window.cg.getFen()` → DOM-парсинг `<piece>`; ход — синтетические мышиные события |
| сайт не примет SF-ход (несколько равных решений) | MultiPV-лестница + `searchmoves`, повторный анализ |
| доска перевёрнута / масштаб страницы | координаты из `getBoundingClientRect()` + класс `orientation-*` |
| `attempt_saving` / лимит попыток | ждём снятия флага, показываем статус |
| ошибки ходов портят статистику | по умолчанию анализируем чуть дольше (150–250 мс), чтобы попадать с первого раза |
| панель мешает доске | Shadow DOM + `stopPropagation` |
| MV3 SW засыпает | offscreen-документ держим, SW пересоздаётся прозрачно |

---

## 11. Что НЕ делаем (по требованию)

* Не считаем дерево на несколько наших ходов вперёд — только текущая позиция.
* Не подменяем позицию через `cg.set({fen})` (это сломало бы валидацию).
* Не трогаем серверные эндпоинты сайта (`/stockfish` и т.п.).
