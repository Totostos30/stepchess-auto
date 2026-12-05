// bridge.js — world: MAIN.
// Живёт в контексте страницы, поэтому видит window.cg, React-инстанс пазла
// и chess.js сайта. Сам ничего не решает — только читает состояние и делает ходы.
//
// Протокол (window.postMessage, без chrome.* API):
//   content -> bridge: { __sca:'sca-bridge', id, op, args }
//   bridge -> content: { __sca:'sca-content', id, ok, data, error }
//   события:           { __sca:'sca-content', ev:'change', solved, t }
(function () {
  'use strict';

  if (window.__SCA_BRIDGE_READY__) return;
  window.__SCA_BRIDGE_READY__ = true;

  const CH_IN = 'sca-bridge';
  const CH_OUT = 'sca-content';

  /** запомненный цвет игры (для fallback, когда инстанса нет) */
  let ourColorFallback = null;
  /** кэш инстанса + элемента */
  let cachedEl = null;
  let cachedInst = null;

  // -------------------------------------------------------------------------
  // utils
  // -------------------------------------------------------------------------

  const FILES = 'abcdefgh';
  const PIECES_FEN = {
    pawn: 'p',
    knight: 'n',
    bishop: 'b',
    rook: 'r',
    queen: 'q',
    king: 'k',
  };

  function sleep0() {
    return new Promise((r) => setTimeout(r, 0));
  }

  function boardWrap() {
    return (
      document.getElementById('dirty') ||
      document.querySelector('.cg-board-wrap') ||
      null
    );
  }

  function boardEl() {
    const w = boardWrap();
    return (w && w.querySelector('.cg-board')) || document.querySelector('.cg-board');
  }

  function orientation() {
    const w = boardWrap();
    const cls = (w && w.className) || '';
    return /orientation-black/.test(cls) ? 'black' : 'white';
  }

  function indicatorTurn() {
    const el = document.querySelector('.puzzle-turn-indicator');
    if (!el) return null;
    const txt = (el.textContent || '').trim();
    if (/бел/i.test(txt)) return 'w';
    if (/черн|чёрн/i.test(txt)) return 'b';
    return null;
  }

  // -------------------------------------------------------------------------
  // Поиск React-инстанса пазла (через fiber от DOM-узла доски)
  // -------------------------------------------------------------------------

  function findInstance() {
    const el = boardWrap();
    if (!el) return null;

    if (cachedEl === el && cachedInst && isPuzzleInstance(cachedInst)) {
      return cachedInst;
    }

    let fiber = null;
    try {
      const key = Object.keys(el).find((k) => k.indexOf('__reactFiber$') === 0);
      if (key) fiber = el[key];
    } catch (_) {}
    if (!fiber) return null;

    let guard = 0;
    while (fiber && guard++ < 80) {
      const inst = fiber.stateNode;
      if (isPuzzleInstance(inst)) {
        cachedEl = el;
        cachedInst = inst;
        return inst;
      }
      fiber = fiber.return;
    }
    return null;
  }

  function isPuzzleInstance(inst) {
    if (!inst || !inst.game || typeof inst.move !== 'function' || !inst.state) {
      return false;
    }
    const m = inst.state.moves;
    // в пазлах это массив линий, в контрольной может быть и дерево (object)
    return Array.isArray(m) || (m !== null && typeof m === 'object');
  }

  // -------------------------------------------------------------------------
  // FEN
  // -------------------------------------------------------------------------

  function fullFen(inst) {
    try {
      return inst.game.fen();
    } catch (_) {}
    return null;
  }

  function cgFen() {
    try {
      if (window.cg && typeof window.cg.getFen === 'function') {
        return { fen: window.cg.getFen(), source: 'cg' };
      }
    } catch (_) {}
    return null;
  }

  function readPieces() {
    const b = boardEl();
    if (!b) return [];
    const rect = b.getBoundingClientRect();
    const s = rect.width > 0 ? rect.width / 8 : 0;
    if (!s) return [];

    const out = [];
    const nodes = b.querySelectorAll('piece');
    for (const p of nodes) {
      const cls = (p.className || '').split(/\s+/);
      if (cls.indexOf('ghost') !== -1) continue;
      let color = null;
      let type = null;
      for (const c of cls) {
        if (c === 'white' || c === 'black') color = c;
        else if (PIECES_FEN[c]) type = c;
      }
      if (!color || !type) continue;

      const m = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/.exec(
        (p.style && p.style.transform) || '',
      );
      if (!m) continue;
      const x = parseFloat(m[1]);
      const y = parseFloat(m[2]);
      if (x < -1 || y < -1) continue; // спрятанные фигуры (ghost/off-board)

      const col = Math.min(7, Math.max(0, Math.round(x / s)));
      const row = Math.min(7, Math.max(0, Math.round(y / s)));
      const isWhite = orientation() === 'white';
      const file = isWhite ? col : 7 - col;
      const rank = isWhite ? 8 - row : row + 1;

      out.push({
        sq: FILES[file] + rank,
        color,
        type,
        file,
        rank,
      });
    }
    return out;
  }

  function domFen() {
    const pieces = readPieces();
    if (!pieces.length) return null;
    const board = [];
    for (let r = 0; r < 8; r++) board.push(new Array(8).fill(''));

    for (const p of pieces) {
      const letter = PIECES_FEN[p.type] || 'p';
      board[8 - p.rank][p.file] = p.color === 'white' ? letter.toUpperCase() : letter;
    }

    const rows = board.map((row) => {
      let s = '';
      let empty = 0;
      for (const cell of row) {
        if (!cell) {
          empty++;
        } else {
          if (empty) {
            s += empty;
            empty = 0;
          }
          s += cell;
        }
      }
      if (empty) s += empty;
      return s;
    });

    const turn = indicatorTurn() || 'w';
    return `${rows.join('/')} ${turn} - - 0 1`;
  }

  function lastMove() {
    const b = boardEl();
    if (!b) return null;
    const rect = b.getBoundingClientRect();
    const s = rect.width > 0 ? rect.width / 8 : 0;
    if (!s) return null;
    const isWhite = orientation() === 'white';
    const squares = b.querySelectorAll('square.last-move');
    if (squares.length !== 2) return null;
    const keys = [];
    for (const sq of squares) {
      const m = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/.exec(
        (sq.style && sq.style.transform) || '',
      );
      if (!m) return null;
      const col = Math.round(parseFloat(m[1]) / s);
      const row = Math.round(parseFloat(m[2]) / s);
      const file = isWhite ? col : 7 - col;
      const rank = isWhite ? 8 - row : row + 1;
      keys.push(FILES[file] + rank);
    }
    // Chessground рисует сначала клетку-назначение, затем исходную.
    return { from: keys[1], to: keys[0] };
  }

  // -------------------------------------------------------------------------
  // Состояние
  // -------------------------------------------------------------------------

  function pickOurColor(turn, inst) {
    const fm = inst && inst.state && inst.state.first_move;
    if (fm === 'white') return 'w';
    if (fm === 'black') return 'b';
    if (!ourColorFallback && turn) ourColorFallback = turn;
    return ourColorFallback || turn || 'w';
  }

  function isSolvedDom() {
    const box = document.getElementById('stars_modal_container');
    if (!box) return false;
    const tiles = box.querySelectorAll('a.modal-tile');
    for (const t of tiles) {
      const label = t.querySelector('.modal-tile__text');
      const txt = ((label && label.textContent) || t.textContent || '').trim();
      if (/^Далее$/i.test(txt)) return true;
    }
    return tiles.length > 0;
  }

  function readState(opts) {
    const inst = findInstance();
    const puzzleResult = {};

    let fen = null;
    let fenSource = null;
    let turn = null;
    let control = null;

    if (inst) {
      fen = fullFen(inst);
      if (fen) {
        fenSource = 'game';
        turn = fen.split(' ')[1] || null;
      }
      const s = inst.state || {};
      puzzleResult.current = s.puzzle_current_state || null;
      puzzleResult.checkCounter = s.checkCounter | 0;
      puzzleResult.correctI = s.correct_i | 0;
      puzzleResult.attemptSaving = !!s.attempt_saving || !!s.saving_result;
      puzzleResult.limitAllowed = s.daily_attempt_limit_allowed !== false;
      puzzleResult.firstMove = s.first_move || null;
      puzzleResult.stars = !!s.stars_enabled;
      puzzleResult.candy = !!s.candy_enabled;
      puzzleResult.guard = !!s.guard_enabled;
      puzzleResult.homework = !!s.homework;
      puzzleResult.computer = s.computer;
      puzzleResult.hintMisses = s.hint_misses | 0;
      puzzleResult.countError = s.countError | 0;

      try {
        const line = Array.isArray(s.moves) ? s.moves[s.correct_i] : null;
        if (Array.isArray(line)) {
          puzzleResult.lineLength = line.length;
          puzzleResult.movesLeft = Math.max(0, line.length - s.checkCounter);
        }
      } catch (_) {}

      // ---------- контрольная работа ----------
      const isControl =
        Array.isArray(s.puzzles) || /\/control(\/|\?|$)/.test(location.pathname);

      if (isControl) {
        const total = Array.isArray(s.puzzles) ? s.puzzles.length : 0;
        const stage = s.stage == null ? null : String(s.stage);
        const screen = s.state == null ? null : String(s.state);
        const saving = !!s.saving_result;
        const pending = s.pending_result == null ? null : s.pending_result;
        const label = document.getElementById('timer');
        control = {
          index: s.puzzle_counter | 0,
          total,
          correct: s.correct_puzzle_counter | 0,
          errors: s.countError | 0,
          stage,
          screen,
          saving,
          saveFailed: !!s.save_failed,
          pendingResult: pending,
          movesType: inst.puzzle_moves_type || null,
          timeLeft: label ? (label.textContent || '').trim() : null,
          canStart: !!findStartButton(),
        };
        control.notStarted = control.canStart;
        control.timeouted = /timeouted/i.test(String(s.puzzle_current_state));
        control.passed =
          /success/i.test(String(stage)) || pending === 1;
        control.finished =
          control.passed || saving || control.timeouted || control.saveFailed;
      }
    }

    if (!fen) {
      const cg = cgFen();
      if (cg) {
        fen = cg.fen;
        fenSource = cg.source;
        turn = (fen.split(' ')[1] || 'w').toLowerCase();
      }
    }

    if (!fen) {
      fen = domFen();
      if (fen) {
        fenSource = 'dom';
        turn = (fen.split(' ')[1] || 'w').toLowerCase();
      }
    }

    if (!turn) turn = indicatorTurn() || 'w';

    const ourColor = pickOurColor(turn, inst);
    const current = puzzleResult.current || null;
    // В контрольной «puzzle_current_state = over» бывает между вопросами,
    // так что «решено» там = закончилась вся работа.
    const solved = control
      ? !!control.finished
      : current === 'over' || isSolvedDom();

    let solution = null;
    if (opts && opts.withSolution && inst) {
      try {
        const s = inst.state;
        if (Array.isArray(s.moves)) {
          const line = s.moves[s.correct_i | 0];
          if (Array.isArray(line)) solution = line.slice(s.checkCounter | 0);
        } else if (s.moves && typeof s.moves === 'object') {
          // дерево вариантов: отдаём возможные ходы текущего узла
          solution = Object.keys(s.moves).filter((k) => k && k !== 'children');
        }
      } catch (_) {}
    }

    let movesHistory = null;
    if (opts && opts.withHistory && inst) {
      try {
        movesHistory = (inst.state.historyy || []).slice();
      } catch (_) {}
    }

    const wrap = boardWrap();
    const rect = wrap ? wrap.getBoundingClientRect() : null;

    return {
      ok: true,
      href: location.href,
      title: document.title,
      fen,
      fenSource,
      turn,
      ourColor,
      isOurTurn: !solved && turn === ourColor,
      solved,
      puzzle: puzzleResult,
      control,
      solution,
      history: movesHistory,
      orientation: orientation(),
      hasInstance: !!inst,
      hasCg: !!window.cg,
      hasChess: typeof window.Chess === 'function',
      indicator: (() => {
        const el = document.querySelector('.puzzle-turn-indicator');
        return el ? (el.textContent || '').trim() : null;
      })(),
      board: rect
        ? {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          }
        : null,
      lastMove: lastMove(),
      pieces: readPieces(),
    };
  }

  // -------------------------------------------------------------------------
  // Ходы
  // -------------------------------------------------------------------------

  function utilSquareXY(sq, orient, rect) {
    const file = FILES.indexOf(sq[0]);
    const rank = parseInt(sq[1], 10);
    if (file < 0 || !rank) return null;
    let col = file;
    let row = 8 - rank;
    if (orient === 'black') {
      col = 7 - file;
      row = rank - 1;
    }
    const s = rect.width / 8;
    return {
      x: rect.left + (col + 0.5) * s,
      y: rect.top + (row + 0.5) * s,
    };
  }

  function fireMouse(el, type, x, y, buttons) {
    const ev = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      button: 0,
      buttons,
      detail: 1,
    });
    el.dispatchEvent(ev);
  }

  // Клик по фигуре, затем клик по клетке — так доска понимает ход без drag&drop.
  function clickMove(from, to) {
    const b = boardEl();
    if (!b) return { ok: false, error: 'board not found' };
    const rect = b.getBoundingClientRect();
    if (!rect.width) return { ok: false, error: 'board has no size' };

    const orient = orientation();
    const a = utilSquareXY(from, orient, rect);
    const z = utilSquareXY(to, orient, rect);
    if (!a || !z) return { ok: false, error: 'bad squares' };

    // 1) выбор фигуры
    fireMouse(b, 'mousedown', a.x, a.y, 1);
    fireMouse(document, 'mouseup', a.x, a.y, 0);
    // 2) клетка назначения
    fireMouse(b, 'mousedown', z.x, z.y, 1);
    fireMouse(document, 'mouseup', z.x, z.y, 0);

    return { ok: true, via: 'click' };
  }

  function pickPromotion(promo) {
    // Диалог превращения (jQuery UI selectable): li[0]=ферзь, [1]=ладья, [2]=конь, [3]=слон
    const idx = { q: 0, r: 1, n: 2, b: 3 }[(promo || 'q').toLowerCase()] || 0;
    const lis = document.querySelectorAll('#promote-to li');
    if (!lis.length) return false;
    const li = lis[Math.min(idx, lis.length - 1)];
    fireMouse(li, 'mousedown', 0, 0, 1);
    fireMouse(document, 'mouseup', 0, 0, 0);
    fireMouse(li, 'click', 0, 0, 0);
    return true;
  }

  function isPromotionMove(inst, from, to) {
    try {
      const p = inst.game.get(from);
      if (!p || p.type !== 'p') return false;
      const rank = to[1];
      return rank === '8' || rank === '1';
    } catch (_) {
      return false;
    }
  }

  /**
   * Самовосстановление для случая «сайт применил наш ход к game, но не посчитал его»
   * (наша очередь не наступает, ответ сайта не приходит). Откатываем ход в game и
   * играем его заново через штатный обработчик — тогда сайт проведёт валидацию
   * и запустит свой ответ.
   */
  function repairMove() {
    const inst = findInstance();
    if (!inst) return { ok: false, reason: 'no-instance' };

    const s = inst.state || {};
    const our = s.first_move === 'black' ? 'b' : 'w';
    let turn = null;
    try {
      turn = inst.game.turn();
    } catch (_) {}
    if (!turn) return { ok: false, reason: 'no-game' };
    if (turn === our) return { ok: false, reason: 'our-turn' };
    if (
      s.saving_result ||
      /success/i.test(String(s.stage)) ||
      s.puzzle_current_state === 'timeouted'
    ) {
      return { ok: false, reason: 'finished' };
    }

    const line = Array.isArray(s.moves) ? s.moves[s.correct_i | 0] : null;
    const expected = line && line[s.checkCounter | 0];
    if (!expected) return { ok: false, reason: 'no-expected' };

    const m = /^([a-h][1-8])-([a-h][1-8])/.exec(expected);
    const from = m ? m[1] : expected.slice(0, 2);
    const to = m ? m[2] : expected.slice(2, 4);

    try {
      inst.game.undo();
    } catch (_) {}

    try {
      inst.move.call(inst, from, to);
      return { ok: true, move: from + '-' + to };
    } catch (e) {
      return { ok: false, reason: 'throw', error: String((e && e.message) || e) };
    }
  }

  function doMove(args) {
    const { from, to, promo, via, expectFen } = args || {};
    if (!from || !to) return { ok: false, error: 'from/to required' };

    const inst = findInstance();
    if (!inst) return { ok: false, error: 'instance not found' };

    const live = fullFen(inst);
    if (expectFen && live && live !== expectFen) {
      return { ok: false, error: 'stale-position', fen: live };
    }

    const s = inst.state || {};
    if (s.attempt_saving) return { ok: false, error: 'attempt-saving' };
    if (s.daily_attempt_limit_allowed === false) {
      return { ok: false, error: 'attempt-limit' };
    }

    // В контрольной работе состояние puzzle_current_state НЕ сбрасывается между
    // вопросами (сайт ставит "over" при завершении линии и оставляет его дальше),
    // поэтому там проверяем только реальный финал работы.
    const isControl =
      Array.isArray(s.puzzles) || /\/control(\/|\?|$)/.test(location.pathname);

    if (isControl) {
      if (s.stage === 'success' || s.saving_result || s.save_failed) {
        return { ok: false, error: 'exam-finished' };
      }
    } else if (s.puzzle_current_state === 'over') {
      return { ok: false, error: 'already-solved' };
    }

    const promoMove = isPromotionMove(inst, from, to);

    if (via !== 'click') {
      try {
        if (promoMove) {
          // Обходим диалог: обработчик при r === 'promotion' не показывает его.
          inst.state.promotion = promo || 'q';
          inst.move.call(inst, from, to, 'promotion');
        } else {
          inst.move.call(inst, from, to);
        }
        return { ok: true, via: 'api', promotion: promoMove };
      } catch (e) {
        // Если внутренний ход упал — пробуем мышью.
      }
    }

    const r = clickMove(from, to);
    if (!r.ok) return r;

    if (promoMove) {
      // Клик по последней горизонтали открывает диалог превращения — выбираем фигуру.
      setTimeout(() => pickPromotion(promo || 'q'), 0);
    }
    return { ok: true, via: 'click', promotion: promoMove };
  }

  // -------------------------------------------------------------------------
  // SAN через chess.js сайта
  // -------------------------------------------------------------------------

  /** SAN (из решения сайта) -> UCI, через chess.js сайта. */
  function uciFromSan(fen, san) {
    const Chess = window.Chess;
    if (typeof Chess !== 'function' || !fen || !san) return null;
    const norm = (s) =>
      String(s || '')
        .replace(/[+#?!]+$/, '')
        .replace(/^0-0-0$/i, 'O-O-O')
        .replace(/^0-0$/i, 'O-O');
    const target = norm(san);
    let game;
    try {
      game = new Chess(fen);
    } catch (_) {
      return null;
    }
    let moves;
    try {
      moves = game.moves({ verbose: true });
    } catch (_) {
      return null;
    }
    for (const m of moves || []) {
      if (norm(m.san) === target) {
        return m.from + m.to + (m.promotion || '');
      }
    }
    return null;
  }

  function sanFor(fen, pv) {
    const Chess = window.Chess;
    if (typeof Chess !== 'function' || !fen) return null;
    let game;
    try {
      game = new Chess(fen);
    } catch (_) {
      return null;
    }
    const out = [];
    let last = null;
    for (const uci of pv || []) {
      if (typeof uci !== 'string' || uci.length < 4) break;
      let mv = null;
      try {
        mv = game.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci[4] || 'q',
        });
      } catch (_) {
        mv = null;
      }
      if (!mv) break;
      last = mv.san;
      out.push(mv.san);
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Решённость / переход дальше
  // -------------------------------------------------------------------------

  // Кнопка старта в окне контрольной работы (exam-overlay-card).
  // Наличие этой кнопки — самый надёжный признак «КР ещё не начата»
  // (после клика stage ещё какое-то время остаётся "welcome", пока грузятся вопросы).
  function examFlags(inst) {
    const s = (inst && inst.state) || {};
    return {
      stage: String(s.stage || ''),
      screen: String(s.state || ''),
      hasPuzzles: Array.isArray(s.puzzles) && s.puzzles.length > 0,
    };
  }

  function findStartButton() {
    const buttons = [];
    for (const card of document.querySelectorAll('.exam-overlay-card')) {
      for (const b of card.querySelectorAll('.btn')) buttons.push(b);
    }
    if (!buttons.length) return null;

    // локализация на сайте разная: «Старт», «Начать», «Пройти», «Start»
    for (const b of buttons) {
      const t = (b.textContent || '').trim();
      if (/старт|начать|пройти|start/i.test(t)) return b;
    }

    // запасной путь: окно «добро пожаловать» (вопросы ещё не загружены) —
    // единственная кнопка в нём и есть старт
    const f = examFlags(findInstance());
    if (!f.hasPuzzles && (/welcome/i.test(f.stage) || /welcome/i.test(f.screen))) {
      return buttons[0];
    }
    return null;
  }

  // Кнопка старта в окне контрольной работы (exam-overlay-card).
  function clickStartExam() {
    const btn = findStartButton();
    if (btn) {
      btn.click();
      return { ok: true, via: 'btn', label: (btn.textContent || '').trim() };
    }
    return { ok: false, error: 'exam start button not found' };
  }

  function clickNext() {
    const box = document.getElementById('stars_modal_container');
    const scope = box || document;

    const tiles = scope.querySelectorAll('a.modal-tile');
    for (const t of tiles) {
      const label = t.querySelector('.modal-tile__text');
      const txt = ((label && label.textContent) || t.textContent || '').trim();
      if (/^Далее$/i.test(txt)) {
        t.click();
        return { ok: true, via: 'modal-tile' };
      }
    }

    // запасной вариант — ссылка «Далее» внизу страницы
    const links = document.querySelectorAll('a.btn');
    for (const a of links) {
      const txt = (a.textContent || '').trim();
      if (/^Далее$/i.test(txt) && /\/course\/\d+\/task\/\d+/.test(a.getAttribute('href') || '')) {
        a.click();
        return { ok: true, via: 'footer' };
      }
    }
    return { ok: false, error: 'next button not found' };
  }

  // -------------------------------------------------------------------------
  // Протокол
  // -------------------------------------------------------------------------

  function reply(id, ok, data, error) {
    window.postMessage(
      { __sca: CH_OUT, id, ok, data: data || null, error: error || null },
      '*',
    );
  }

  const OPS = {
    hello() {
      return {
        ok: true,
        hasInstance: !!findInstance(),
        hasCg: !!window.cg,
        hasChess: typeof window.Chess === 'function',
        href: location.href,
      };
    },
    state(args) {
      return readState(args);
    },
    move(args) {
      return doMove(args);
    },
    repairMove() {
      return repairMove();
    },
    promote(args) {
      return { ok: pickPromotion(args && args.promo) };
    },
    clickNext() {
      return clickNext();
    },
    startExam() {
      return clickStartExam();
    },
    solved() {
      // В контрольной «решено» = закончилась работа, а не текущий вопрос,
      // поэтому спрашиваем то же состояние, что отдаём в панель.
      const st = readState({});
      return { ok: true, solved: !!st.solved, control: st.control || null };
    },
    san(args) {
      const fen = args && args.fen;
      const lines = (args && args.lines) || [];
      return {
        ok: true,
        lines: lines.map((pv) => sanFor(fen, pv) || []),
      };
    },
    uciFromSan(args) {
      const uci = uciFromSan(args && args.fen, args && args.san);
      return { ok: !!uci, uci };
    },
    pieces() {
      return { ok: true, pieces: readPieces(), orientation: orientation() };
    },
  };

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const msg = ev.data;
    if (!msg || msg.__sca !== CH_IN || !msg.id) return;
    const op = OPS[msg.op];
    if (!op) {
      reply(msg.id, false, null, 'unknown op: ' + msg.op);
      return;
    }
    try {
      const data = op(msg.args);
      reply(msg.id, true, data);
    } catch (e) {
      reply(msg.id, false, null, String((e && e.stack) || e));
    }
  });

  // -------------------------------------------------------------------------
  // События об изменениях на доске и появлении окна «решено»
  // -------------------------------------------------------------------------

  let changeTimer = null;
  function notifyChange() {
    if (changeTimer) return;
    changeTimer = setTimeout(() => {
      changeTimer = null;
      window.postMessage(
        {
          __sca: CH_OUT,
          ev: 'change',
          solved: isSolvedDom(),
          hasBoard: !!boardWrap(),
          t: Date.now(),
        },
        '*',
      );
    }, 40);
  }

  function startObservers() {
    try {
      const mo = new MutationObserver(notifyChange);
      mo.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    } catch (_) {}

    // доска может пересоздаваться (SPA-навигация по задачам) — следим за ней
    setInterval(() => {
      const b = boardEl();
      if (b && b.__scaObserved !== true) {
        b.__scaObserved = true;
        try {
          const mo = new MutationObserver(notifyChange);
          mo.observe(b, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
        } catch (_) {}
        notifyChange();
      }
    }, 500);
  }

  // Дать странице дозагрузиться, затем отправить приветствие.
  (async () => {
    for (let i = 0; i < 60; i++) {
      if (boardWrap()) break;
      await sleep0();
    }
    startObservers();
    window.postMessage({ __sca: CH_OUT, ev: 'bridge-ready', t: Date.now() }, '*');
  })();
})();
