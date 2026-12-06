// ui.js — панель расширения (isolated world). Shadow DOM, чтобы стили сайта не мешали.
(function () {
  'use strict';

  if (window.SCAPanel) return;

  const FILES = 'abcdefgh';
  const GLYPH = {
    K: '\u2654', Q: '\u2655', R: '\u2656', B: '\u2657', N: '\u2658', P: '\u2659',
    k: '\u265A', q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E', p: '\u265F',
  };

  const STYLE = `
  :host { all: initial; }
  * { box-sizing: border-box; font-family: -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
  .panel {
    position: fixed; right: 18px; top: 16px; width: 324px;
    max-height: calc(100vh - 32px); display: flex; flex-direction: column;
    background: #1c2128; color: #e6edf3; border: 1px solid #30363d;
    border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,.45);
    z-index: 2147483000; overflow: hidden; user-select: none;
    font-size: 12px; line-height: 1.35;
  }
  .panel.collapsed .body { display: none; }
  .hdr {
    display: flex; align-items: center; gap: 8px; padding: 8px 10px;
    background: linear-gradient(180deg,#222831,#1b2027);
    border-bottom: 1px solid #30363d; cursor: move;
  }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: #6e7681; flex: 0 0 auto; }
  .dot.run { background: #3fb950; box-shadow: 0 0 8px #3fb95099; }
  .dot.warn { background: #d29922; }
  .dot.err { background: #f85149; }
  .title { font-weight: 700; font-size: 12.5px; letter-spacing: .2px; }
  .status { margin-left: auto; width: 104px; text-align: right; font-size: 11px;
            color: #8b949e; white-space: nowrap; overflow: hidden;
            text-overflow: ellipsis; flex: 0 0 auto; }
  .stopbtn {
    flex: 0 0 auto; border: 1px solid #b62324; background: #8b2c24; color: #fff;
    border-radius: 6px; padding: 3px 9px; font-size: 11px; font-weight: 700;
    line-height: 1.2; cursor: pointer; white-space: nowrap;
  }
  .stopbtn:hover:not(:disabled) { background: #b62324; }
  .stopbtn:disabled {
    border-color: #30363d; background: #21262d; color: #6e7681; cursor: default;
  }
  .icon-btn {
    border: 0; background: transparent; color: #8b949e; cursor: pointer;
    font-size: 14px; line-height: 1; padding: 2px 4px; border-radius: 6px;
  }
  .icon-btn:hover { background: #30363d; color: #e6edf3; }

  .body { padding: 10px; overflow: auto; }
  .top { display: flex; gap: 10px; align-items: flex-start; }

  .board {
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    grid-template-rows: repeat(8, 1fr);   /* иначе пустые ряды схлопываются */
    width: 168px; height: 168px; flex: 0 0 auto;
    border-radius: 6px; overflow: hidden; border: 1px solid #30363d;
  }
  .sq {
    position: relative; display: flex; align-items: center; justify-content: center;
    min-width: 0; min-height: 0;
    font-size: 17px; line-height: 1;
  }
  .sq.light { background: #e8d3ab; }
  .sq.dark  { background: #b07d54; }
  .sq .g { position: relative; z-index: 2; }
  .sq .g.w { color: #fffdf7; text-shadow: 0 0 1px #333, 0 1px 1px #00000055; }
  .sq .g.b { color: #16110d; text-shadow: 0 0 1px #fff8, 0 1px 1px #ffffff33; }
  .sq.hl::after {
    content: ""; position: absolute; inset: 0; background: rgba(63,185,80,.35);
    box-shadow: inset 0 0 0 2px #3fb950; z-index: 1;
  }
  .sq.hl-dest::after {
    content: ""; position: absolute; inset: 0; background: rgba(88,166,255,.30);
    box-shadow: inset 0 0 0 2px #58a6ff; z-index: 1;
  }

  .meta { flex: 1 1 auto; display: flex; flex-direction: column; gap: 3px; }
  .kv { display: flex; justify-content: space-between; gap: 6px; }
  .kv .k { color: #8b949e; }
  .kv .v { color: #e6edf3; font-variant-numeric: tabular-nums; text-align: right;
           overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 130px; }
  .kv .v.bad { color: #f85149; }
  .kv .v.good { color: #3fb950; }

  .btns { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 9px; }
  .btns .wide { grid-column: 1 / -1; }
  button.b {
    border: 1px solid #30363d; background: #21262d; color: #e6edf3;
    border-radius: 8px; padding: 7px 8px; font-size: 12px; font-weight: 600;
    cursor: pointer; transition: background .12s, border-color .12s;
  }
  button.b:hover { background: #30363d; }
  button.b:disabled { opacity: .45; cursor: default; }
  button.b.primary { background: #238636; border-color: #2ea043; }
  button.b.primary:hover { background: #2ea043; }
  button.b.danger { background: #8b2c24; border-color: #b62324; }
  button.b.danger:hover { background: #b62324; }
  button.b.next { background: #1f6feb; border-color: #388bfd; }
  button.b.next:hover { background: #388bfd; }

  /* Высоты всех «растущих» блоков зафиксированы: панель не меняет размер
     и кнопки (в т.ч. «Стоп») не смещаются при обновлении списка ходов и лога. */
  .pv { margin-top: 9px; border-top: 1px solid #30363d; padding-top: 7px; }
  .pv-head { color: #8b949e; font-size: 11px; height: 15px; margin-bottom: 4px;
             display: flex; justify-content: space-between; }
  .pv ol { margin: 0; padding-left: 16px; height: 62px; overflow: hidden; }
  .pv li { margin: 2px 0; color: #c9d1d9; height: 18px; white-space: nowrap;
           overflow: hidden; text-overflow: ellipsis; }
  .pv li .san { color: #e6edf3; font-weight: 700; }
  .pv li .sc { color: #8b949e; font-variant-numeric: tabular-nums; }
  .pv li .cont { color: #6e7681; }
  .pv li.best .san { color: #3fb950; }
  .pv li.site .san::after { content: " ✓"; color: #3fb950; }

  .log { margin-top: 8px; border-top: 1px solid #30363d; padding-top: 6px;
         height: 54px; overflow: hidden; color: #8b949e; font-size: 11px; }
  .log div { white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
             height: 16px; }

  .banner {
    display: flex; align-items: center; justify-content: center;
    margin-top: 8px; height: 30px; padding: 0 9px; border-radius: 8px;
    background: #21262d; color: #8b949e; font-weight: 700; font-size: 11.5px;
    text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  /* --- блок кампании (прохождение курсов) --- */
  .camp { border-bottom: 1px solid #30363d; background: #191f26; }
  .camp-h { display: flex; align-items: center; gap: 6px; padding: 7px 10px; font-weight: 700; font-size: 12px; }
  .camp-h .m { margin-left: auto; color: #8b949e; font-weight: 600; font-size: 11px; }
  .camp-body { padding: 8px 10px 10px; }
  .camp-bar { position: relative; height: 10px; background: #21262d; border-radius: 6px; overflow: hidden; }
  .camp-fill { position: absolute; left: 0; top: 0; bottom: 0; width: 0%; background: #238636; transition: width .25s; }
  .camp-fill.warn { background: #d29922; }
  .camp-bartext { color: #8b949e; font-size: 11px; margin-top: 4px; }
  .camp-list { max-height: 150px; overflow: auto; border: 1px solid #30363d; border-radius: 7px; padding: 5px; }
  .camp-list label { display: flex; gap: 6px; align-items: center; padding: 2px 3px; border-radius: 5px; cursor: pointer; font-size: 11.5px; }
  .camp-list label:hover { background: #21262d; }
  .camp-group { margin: 6px 0 3px; color: #6e7681; font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; }
  .camp-course .n { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .camp-course select { flex: 0 0 auto; margin-left: 6px; background: #21262d; color: #e6edf3;
    border: 1px solid #30363d; border-radius: 5px; padding: 1px 3px; font-size: 10.5px; }
  .camp-course select[hidden] { display: none; }
  .camp-opts { display: flex; flex-direction: column; gap: 5px; margin-top: 7px; }
  .camp-opts label { display: flex; gap: 6px; align-items: center; color: #c9d1d9; font-size: 11.5px; }
  .camp-opts input[type=number] { width: 46px; background: #21262d; color: #e6edf3;
    border: 1px solid #30363d; border-radius: 5px; padding: 2px 4px; font-size: 11.5px; }
  .camp-opts select { background: #21262d; color: #e6edf3; border: 1px solid #30363d;
    border-radius: 5px; padding: 2px 4px; font-size: 11.5px; }
  button.camp-start { width: 100%; margin-top: 7px; }
  button.camp-stop { width: 100%; }
  .banner.solved { background: #1a7f37; color: #fff; }
  .banner.site { background: #1f3a5f; color: #cfe8ff; }
  `;

  function create(handlers) {
    const host = document.createElement('div');
    host.id = 'sca-host';
    host.style.cssText =
      'position:fixed;z-index:2147483000;right:0;bottom:0;width:0;height:0';
    document.documentElement.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = STYLE;
    root.appendChild(style);

    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.innerHTML = `
      <div class="hdr">
        <span class="dot"></span>
        <span class="title">Stepchess Auto</span>
        <span class="status">ожидание</span>
        <button class="stopbtn" data-act="stop" disabled title="Остановить авторешение (Esc)">■ Стоп</button>
        <button class="icon-btn" data-act="collapse" title="Свернуть">–</button>
        <button class="icon-btn" data-act="close" title="Скрыть панель">×</button>
      </div>
      <div class="camp" data-camp hidden>
        <div class="camp-h"><span data-camp-title>Прохождение курсов</span><span class="m" data-camp-meta></span></div>
        <div class="camp-body">
          <div data-camp-barwrap hidden>
            <div class="camp-bar"><div class="camp-fill" data-camp-fill></div></div>
            <div class="camp-bartext" data-camp-bartext></div>
          </div>
          <div data-camp-launcher hidden>
            <div class="camp-list" data-camp-list></div>
            <div class="camp-opts">
              <label><input type="checkbox" data-camp-controls> контрольные после уровня</label>
              <label>Темп
                <select data-camp-tempo>
                  <option value="fast">быстро</option>
                  <option value="normal">обычно</option>
                  <option value="human" selected>человек</option>
                </select>
              </label>
              <label><input type="checkbox" data-camp-resolve checked> перерешивать, если не 3 звезды</label>
            </div>
            <button class="b primary camp-start" data-act="camp-start" data-camp-start>▶ Запустить прохождение</button>
          </div>
          <div data-camp-running hidden>
            <button class="b danger camp-stop" data-act="camp-stop" data-camp-stop>■ Стоп кампании</button>
          </div>
        </div>
      </div>      <div class="body">
        <div class="top">
          <div class="board"></div>
          <div class="meta">
            <div class="kv"><span class="k">Ход</span><span class="v" data-f="turn">—</span></div>
            <div class="kv"><span class="k">Оценка</span><span class="v" data-f="eval">—</span></div>
            <div class="kv"><span class="k">Глубина</span><span class="v" data-f="depth">—</span></div>
            <div class="kv"><span class="k">Найдено</span><span class="v" data-f="elapsed">—</span></div>
            <div class="kv"><span class="k">Сыграно</span><span class="v" data-f="ply">—</span></div>
            <div class="kv"><span class="k">Движок</span><span class="v" data-f="engine">—</span></div>
          </div>
        </div>
        <div class="btns">
          <button class="b primary wide" data-act="toggle">▶ Авторешение</button>
          <button class="b" data-act="step">Ход</button>
          <button class="b" data-act="analyze">Анализ</button>
          <button class="b next wide" data-act="next" disabled>Далее ▶</button>
          <button class="b primary wide" data-act="start-exam" hidden>Старт КР</button>
        </div>
        <div class="banner" data-f="banner">готов</div>
        <div class="pv">
          <div class="pv-head"><span>Ходы по Stockfish</span></div>
          <ol></ol>
        </div>
        <div class="log"></div>
      </div>
    `;
    root.appendChild(panel);

    const $ = (sel) => panel.querySelector(sel);
    const $$ = (sel) => Array.from(panel.querySelectorAll(sel));

    // ---- доска ----
    const boardEl = $('.board');
    const cells = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const cell = document.createElement('div');
        cell.className = 'sq ' + ((row + col) % 2 === 0 ? 'light' : 'dark');
        const g = document.createElement('span');
        g.className = 'g';
        cell.appendChild(g);
        boardEl.appendChild(cell);
        cells.push({ cell, g, row, col });
      }
    }

    let lastKey = null;
    let lastFen = null;
    let lastHl = '';
    let lastOrient = 'white';

    function drawBoard(view) {
      const fen = view.fen || '';
      const hl = view.highlight || '';
      const orient = view.orientation === 'black' ? 'black' : 'white';
      const key = fen + '|' + orient + '|' + hl;
      if (key === lastKey) return;
      lastKey = key;
      lastFen = fen;
      lastHl = hl;
      lastOrient = orient;

      // для тестов/отладки: чем именно нарисована доска
      boardEl.dataset.fen = fen;
      boardEl.dataset.orient = orient;

      const grid = fenToGrid(fen);
      const [hlFrom, hlTo] = (hl || '').split('-');

      for (const c of cells) {
        const sq = squareName(c.row, c.col, orient);
        const piece = (grid && grid[sq]) || '';
        c.g.textContent = GLYPH[piece] || '';
        c.g.className = 'g' + (piece ? (piece === piece.toUpperCase() ? ' w' : ' b') : '');
        c.cell.classList.toggle('hl', !!hlFrom && sq === hlFrom);
        c.cell.classList.toggle('hl-dest', !!hlTo && sq === hlTo);
      }
    }

    // FEN -> { 'e4': 'P', ... } в алгебраических координатах.
    // Ориентация доски здесь НЕ применяется: FEN всегда читается от 8-й горизонтали
    // слева направо, а переворот делает squareName() при отрисовке.
    function fenToGrid(fen) {
      const placement = (fen || '').split(' ')[0];
      if (!placement) return null;
      const rows = placement.split('/');
      if (rows.length !== 8) return null;
      const out = {};
      rows.forEach((rowStr, rowIdx) => {
        let col = 0;
        for (const ch of rowStr) {
          if (/[1-8]/.test(ch)) {
            col += parseInt(ch, 10);
            continue;
          }
          out[FILES[col] + (8 - rowIdx)] = ch;
          col++;
        }
      });
      return out;
    }

    function squareName(row, col, orient) {
      const isWhite = orient !== 'black';
      const file = isWhite ? col : 7 - col;
      const rank = isWhite ? 8 - row : row + 1;
      return FILES[file] + rank;
    }

    // ---- события ----
    panel.addEventListener('mousedown', (e) => e.stopPropagation(), false);
    panel.addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('[data-act]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const act = btn.getAttribute('data-act');
      if (act === 'collapse') {
        panel.classList.toggle('collapsed');
        btn.textContent = panel.classList.contains('collapsed') ? '+' : '–';
        return;
      }
      if (act === 'close') {
        host.remove();
        handlers.onClose && handlers.onClose();
        return;
      }
      if (act === 'toggle') handlers.onToggle && handlers.onToggle();
      else if (act === 'stop') handlers.onStop && handlers.onStop();
      else if (act === 'step') handlers.onStep && handlers.onStep();
      else if (act === 'analyze') handlers.onAnalyze && handlers.onAnalyze();
      else if (act === 'next') handlers.onNext && handlers.onNext();
      else if (act === 'start-exam') handlers.onStartExam && handlers.onStartExam();
      else if (act === 'camp-start') handlers.onCampaignStart && handlers.onCampaignStart(readCampOptions());
      else if (act === 'camp-stop') handlers.onCampaignStop && handlers.onCampaignStop();
    });

    // отметили курс — подгружаем его уровни и показываем выбор
    panel.addEventListener('change', (e) => {
      const cb = e.target.closest && e.target.closest('[data-camp-course]');
      if (!cb) return;
      const id = cb.getAttribute('data-camp-course');
      const sel = panel.querySelector('[data-camp-levels-for="' + id + '"]');
      if (sel) sel.hidden = !cb.checked;
      if (cb.checked && handlers.onCampaignToggleCourse) handlers.onCampaignToggleCourse(id);
    });

    // ---- перетаскивание ----
    let drag = null;
    $('.hdr').addEventListener('mousedown', (e) => {
      if (e.target.closest('[data-act]')) return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      e.preventDefault();
      document.addEventListener('mousemove', onDragMove, true);
      document.addEventListener('mouseup', onDragEnd, true);
    });
    function onDragMove(e) {
      if (!drag) return;
      const r = panel.getBoundingClientRect();
      let left = e.clientX - drag.dx;
      let top = e.clientY - drag.dy;
      left = Math.max(4, Math.min(window.innerWidth - r.width - 4, left));
      top = Math.max(4, Math.min(window.innerHeight - r.height - 4, top));
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    }
    function onDragEnd() {
      drag = null;
      document.removeEventListener('mousemove', onDragMove, true);
      document.removeEventListener('mouseup', onDragEnd, true);
      keepInView();
    }

    // Панель не должна уезжать за край экрана (важно на низких окнах:
    // шапка с кнопкой «Стоп» обязана оставаться видимой).
    function keepInView() {
      requestAnimationFrame(() => {
        const r = panel.getBoundingClientRect();
        const margin = 6;
        if (r.top >= margin && r.bottom <= window.innerHeight - margin) return;
        const left = Math.max(
          margin,
          Math.min(window.innerWidth - r.width - margin, r.left),
        );
        const top = Math.max(
          margin,
          Math.min(window.innerHeight - Math.min(r.height, window.innerHeight - margin * 2) - margin, r.top),
        );
        panel.style.left = left + 'px';
        panel.style.top = top + 'px';
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
      });
    }

    window.addEventListener('resize', keepInView);

    // ---- публичное API ----
    const api = {
      host,
      root,
      panel,

      setStatus(text, kind) {
        const dot = $('.dot');
        dot.className = 'dot' + (kind ? ' ' + kind : '');
        $('.status').textContent = text || '';
      },

      setRunning(on) {
        const btn = $('[data-act="toggle"]');
        btn.textContent = on ? '■ Стоп' : '▶ Авторешение';
        btn.classList.toggle('primary', !on);
        btn.classList.toggle('danger', on);
        // кнопка в шапке всегда на месте, доступна только во время работы
        const stop = $('[data-act="stop"]');
        stop.disabled = !on;
        // во время авторешения не даём запустить параллельный шаг/анализ
        $('[data-act="step"]').disabled = on;
        $('[data-act="analyze"]').disabled = on;
      },

      update(view) {
        drawBoard(view);
        const set = (f, v, cls) => {
          const el = panel.querySelector(`[data-f="${f}"]`);
          if (!el) return;
          el.textContent = v == null ? '—' : String(v);
          if (cls !== undefined) el.className = 'v' + (cls ? ' ' + cls : '');
        };
        set('turn', view.turnText);
        set('eval', view.evalText, view.evalClass);
        set('depth', view.depthText);
        set('elapsed', view.elapsedText);
        set('ply', view.plyText);
        set('engine', view.engineText);

        // Полоса статуса: всегда одной высоты, поэтому панель не «прыгает».
        const banner = $('.banner');
        const solved = !!view.solved;
        const modeText = view.modeText || '';
        const siteSan = /^сайт:\s*(.+)$/.exec(modeText);
        banner.classList.toggle('solved', solved);
        banner.classList.toggle('site', !solved && !!siteSan);
        banner.textContent = solved
          ? view.solvedText || '✔ Задача решена'
          : siteSan
            ? 'сайт ждёт: ' + siteSan[1].trim()
            : modeText === 'решение сайта'
              ? 'режим: по решению сайта'
              : modeText
                ? modeText
                : 'движок: ' + (view.engineText || 'stockfish');

        // Кнопки в общем слоте: в панели задач — «Далее», в контрольной — «Старт КР»
        const nextBtn = $('[data-act="next"]');
        const startBtn = $('[data-act="start-exam"]');
        nextBtn.hidden = !!view.exam;
        startBtn.hidden = !view.exam;
        nextBtn.disabled = !view.canNext;
        startBtn.disabled = !view.canStartExam;

        const ol = $('.pv ol');
        if (view.lines && view.lines.length !== ol.__n) {
          ol.innerHTML = '';
          ol.__n = view.lines.length;
        }
        if (view.lines) {
          view.lines.forEach((line, i) => {
            let li = ol.children[i];
            if (!li) {
              li = document.createElement('li');
              ol.appendChild(li);
            }
            li.className = (i === 0 ? 'best' : '') + (line.site ? ' site' : '');
            li.innerHTML =
              `<span class="san"></span> <span class="sc"></span> ` +
              `<span class="cont"></span>`;
            li.children[0].textContent = line.san || line.uci || '';
            li.children[1].textContent = line.scoreText || '';
            li.children[2].textContent = line.cont || '';
          });
        }

        keepInView();
      },

      // ---------------------------------------------------- кампания (курсы)
      setCampaign(view) {
        const camp = $('.camp');
        if (!camp) return;
        if (!view) {
          camp.hidden = true;
          return;
        }
        camp.hidden = false;

        $('[data-camp-title]').textContent = view.title || 'Прохождение курсов';
        $('[data-camp-meta]').textContent = view.meta || '';

        const barwrap = $('[data-camp-barwrap]');
        const launcher = $('[data-camp-launcher]');
        const running = $('[data-camp-running]');

        if (view.mode === 'launcher') {
          barwrap.hidden = true;
          running.hidden = true;
          launcher.hidden = false;

          const list = $('[data-camp-list]');
          list.innerHTML = '';
          const selected = {};
          for (const s of view.selected || []) {
            if (s && s.id != null) selected[String(s.id)] = s.levels;
          }
          const levelsFor = view.levelsFor || {};

          const drawCourse = function (c) {
            const label = document.createElement('label');
            label.className = 'camp-course';
            label.innerHTML =
              '<input type="checkbox" data-camp-course><span class="n"></span>' +
              '<select class="camp-lv" data-camp-levels-for hidden><option value="all">все</option></select>';
            const cb = label.querySelector('input');
            const id = String(c.id);
            cb.setAttribute('data-camp-course', id);
            cb.checked = selected[id] !== undefined;
            label.querySelector('.n').textContent = c.title;

            const sel = label.querySelector('select');
            sel.setAttribute('data-camp-levels-for', id);
            const cnt = levelsFor[id] | 0;
            if (cnt > 0) {
              for (let i = 1; i <= cnt; i++) {
                const o = document.createElement('option');
                o.value = String(i);
                o.textContent = 'Ур. ' + i;
                sel.appendChild(o);
              }
              const want = selected[id];
              sel.value = want === 'all' ? 'all' : String(Math.min(cnt, want | 0 || 1));
            }
            sel.hidden = !cb.checked;
            list.appendChild(label);
          };

          const groups = view.groups && view.groups.length ? view.groups : [{ title: '', courses: view.courses || [] }];
          for (const g of groups) {
            if (g.title) {
              const head = document.createElement('div');
              head.className = 'camp-group';
              head.textContent = g.title + ' · ' + (g.courses || []).length;
              list.appendChild(head);
            }
            for (const c of g.courses || []) drawCourse(c);
          }

          const o = view.options || {};
          $('[data-camp-controls]').checked = !!o.solveControls;
          $('[data-camp-tempo]').value = o.tempo || 'human';
          $('[data-camp-resolve]').checked = o.resolveNotPerfect !== false;
          $('[data-camp-start]').disabled = !list.querySelector('[data-camp-course]');
          return;
        }

        // режим прогресса
        launcher.hidden = true;
        running.hidden = view.canStop === false;
        barwrap.hidden = view.percent == null;
        if (view.percent != null) {
          const fill = $('[data-camp-fill]');
          const p = Math.max(0, Math.min(100, Math.round(view.percent)));
          fill.style.width = p + '%';
          fill.classList.toggle('warn', p < 100 && view.paused === true);
          $('[data-camp-bartext]').textContent = view.barText || (p + '%');
        }
      },

      readCampaignOptions() {
        return readCampOptions();
      },

      setCourseLevels(courseId, count, titles) {
        setCourseLevels(courseId, count, titles);
      },
      log(msg) {
        const box = $('.log');
        const line = document.createElement('div');
        line.textContent = msg;
        box.insertBefore(line, box.firstChild);
        while (box.children.length > 4) box.removeChild(box.lastChild);
      },
    };

    function readCampOptions() {
      const courses = [];
      for (const cb of panel.querySelectorAll('[data-camp-course]')) {
        if (!cb.checked) continue;
        const id = cb.getAttribute('data-camp-course');
        const sel = panel.querySelector('[data-camp-levels-for="' + id + '"]');
        let levels = 1;
        if (sel && !sel.hidden && sel.value) {
          levels = sel.value === 'all' ? 'all' : (parseInt(sel.value, 10) || 1);
        }
        courses.push({ id: id, levels: levels });
      }
      return {
        courses: courses,
        solveControls: $('[data-camp-controls]').checked,
        tempo: $('[data-camp-tempo]').value,
        resolveNotPerfect: $('[data-camp-resolve]').checked,
      };
    }

    function setCourseLevels(courseId, count, titles) {
      const sel = panel.querySelector('[data-camp-levels-for="' + courseId + '"]');
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = '';

      const all = document.createElement('option');
      all.value = 'all';
      all.textContent = 'все';
      sel.appendChild(all);

      const n = Math.max(0, count | 0);
      for (let i = 1; i <= n; i++) {
        const o = document.createElement('option');
        o.value = String(i);
        o.textContent = (titles && titles[i - 1]) || ('Ур. ' + i);
        sel.appendChild(o);
      }
      sel.hidden = !sel.parentElement.querySelector('[data-camp-course]').checked;
      sel.disabled = false;
      if (n > 0) {
        sel.value = prev && prev !== 'all' && (parseInt(prev, 10) || 0) <= n ? prev : String(Math.min(1, n));
      } else {
        sel.value = 'all';
      }
    }

    handlers.__api = api;
    return api;
  }

  window.SCAPanel = { create };
})();
