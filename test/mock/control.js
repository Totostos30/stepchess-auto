// Локальный стенд для контрольной работы (КР).
// Отдаёт страницу /course/90/task/509/control и мок-приложение, повторяющее поведение
// control.min.js: вопрос -> наш ход -> автоответ сайта -> следующий вопрос -> итог.
const QUESTIONS = [
  {
    // мат в 1
    fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1',
    moves: [['e1-e8']],
  },
  {
    // наш ход с взятием, затем ответ чёрных
    fen: '4k3/8/8/8/8/8/4r3/4R1K1 w - - 0 1',
    moves: [['e1-e2', 'e8-d8']],
  },
  {
    // играем чёрными
    fen: '4k3/4r3/8/8/8/8/8/4R1K1 b - - 0 1',
    moves: [['e7-e1']],
  },
];

(function () {
  const hide = /[?&]hide=1/.test(location.search);
  const state = {
    puzzles: QUESTIONS.map((q) => ({ fen: q.fen, moves: JSON.stringify(q.moves) })),
    puzzle_counter: 0,
    correct_puzzle_counter: 0,
    countError: 0,
    puzzle_current_state: 'pending',
    first_move: 'white',
    checkCounter: 0,
    correct_i: 0,
    historyy: [],
    moves: [],
    stage: 'welcome',
    state: 'welcome',
    saving_result: false,
    save_failed: false,
    pending_result: null,
    current_streak: 0,
    longest_streak: 0,
  };

  let game = new Chess();
  let cg = null;
  let replyTimer = null;
  window.__MOCKLOG = [];
  const log = (what, extra) => window.__MOCKLOG.push(Object.assign({ what, t: Date.now() }, extra || {}));

  // ------------------------------------------------------------------ board
  function badge() {
    const el = document.getElementById('turn-badge');
    if (!el) return;
    const white = state.first_move === 'white';
    el.className = 'badge dsp-block ' + (white ? 'badge-light' : 'badge-dark');
    el.textContent = white ? 'Ход белых' : 'Ход чёрных';
  }

  function mountBoard() {
    const el = document.getElementById('dirty');
    cg = Chessground(el, {
      fen: game.fen(),
      turnColor: state.first_move,
      orientation: state.first_move,
      movable: {
        free: false,
        color: state.first_move,
        showDests: true,
        dests: dests(game),
      },
      events: { move: (from, to) => instance.move(from, to) },
    });
    window.cg = cg;
    log('board', { fen: game.fen(), orientation: state.first_move });
  }

  function dests(g) {
    // chessground в этой сборке ждёт Map(orig -> dest[])
    const map = new Map();
    for (const m of g.moves({ verbose: true })) {
      const arr = map.get(m.from) || [];
      arr.push(m.to);
      map.set(m.from, arr);
    }
    return map;
  }

  function setFen(fen) {
    if (cg) cg.set({ fen });
  }

  // ---------------------------------------------------------------- вопросы
  function loadQuestion() {
    const q = state.puzzles[state.puzzle_counter];
    const moves = JSON.parse(q.moves);
    game.load(q.fen);
    state.moves = hide ? {} : moves;
    instance.puzzle_moves_type = hide ? 'object' : 'array';
    state.first_move = game.turn() === 'w' ? 'white' : 'black';
    state.checkCounter = 0;
    state.correct_i = 0;
    state.historyy = [];
    // ВАЖНО: реальный сайт НЕ сбрасывает puzzle_current_state при переключении вопроса —
    // после первого вопроса там остаётся "over" (см. checker -> setAnotherPuzzle).
    state.stage = 'started';
    state.state = 'started';
    badge();
    if (cg) cg.destroy();
    mountBoard();
    log('question', { index: state.puzzle_counter, fen: q.fen, first_move: state.first_move });
  }

  function playReply() {
    const line = state.moves[state.correct_i];
    const next = line[state.checkCounter];
    if (!next) return;
    const [from, to] = next.split('-');
    const m = game.move({ from, to, promotion: 'q' });
    if (!m) {
      log('reply-fail', { move: next });
      return;
    }
    state.checkCounter++;
    state.historyy.push(next);
    setFen(game.fen());
    log('reply', { move: next });
    if (state.checkCounter >= line.length) finishQuestion(true);
  }

  function finishQuestion(ok) {
    clearTimeout(replyTimer);
    // как в реальном checker: вопрос закрывается состоянием "over"
    state.puzzle_current_state = 'over';
    if (ok) state.correct_puzzle_counter++;
    state.puzzle_counter++;
    if (state.puzzle_counter >= state.puzzles.length) {
      finishExam(ok);
      return;
    }
    log('next-question', { index: state.puzzle_counter });
    loadQuestion();
  }

  function finishExam(ok) {
    state.stage = ok ? 'success' : 'fail';
    state.state = 'success';
    state.saving_result = true;
    state.pending_result = ok ? 1 : 0;
    state.save_failed = false;
    renderOverlay(
      ok ? 'Контрольная пройдена' : 'Контрольная не пройдена',
      ok ? `решено ${state.correct_puzzle_counter} из ${state.puzzles.length}` : 'есть ошибки',
    );
    log('exam-finish', { ok, correct: state.correct_puzzle_counter, errors: state.countError });
  }

  // ------------------------------------------------------------------- ходы
  const instance = {
    game,
    state,
    puzzle_moves_type: 'array',
    move(from, to) {
      const mv = game.move({ from, to, promotion: 'q' });
      if (!mv) {
        game.undo();
        return false;
      }
      const line = state.moves[state.correct_i];
      const expected = line && line[state.checkCounter];
      const ok = expected && from + '-' + to === expected.split('-').slice(0, 2).join('-');
      log('move', { from, to, san: mv.san, expected: expected || null, ok: !!ok });
      if (ok) {
        state.checkCounter++;
        state.historyy.push(expected);
        setFen(game.fen());
        if (state.checkCounter >= line.length) {
          finishQuestion(true);
        } else {
          replyTimer = setTimeout(playReply, 250);
        }
        return true;
      }
      // ошибка: как в реальном КР — откат и сразу следующий вопрос
      game.undo();
      setFen(game.fen());
      state.countError++;
      state.puzzle_current_state = 'error';
      log('wrong', { from, to });
      setTimeout(() => {
        state.puzzle_current_state = 'pending';
        if (state.countError >= 3) finishExam(false);
        else finishQuestion(false);
      }, 30);
      return false;
    },
  };
  window.__MOCK__ = {
    state,
    instance,
    getGame: () => game,
    // инъекция сбоя: сайт «переключил вопрос» в момент, когда расширение уже
    // собралось ходить по старой позиции (имитация гонки в контрольной)
    forceSwitch() {
      clearTimeout(replyTimer);
      state.puzzle_counter++;
      if (state.puzzle_counter >= state.puzzles.length) {
        finishExam(false);
        log('force-switch', { index: state.puzzle_counter, exam: true });
        return { ok: true, exam: true };
      }
      loadQuestion();
      log('force-switch', { index: state.puzzle_counter });
      return { ok: true, index: state.puzzle_counter };
    },
  };

  // --------------------------------------------- эмуляция React-fiber для моста
  const boardEl = document.getElementById('dirty');
  Object.defineProperty(boardEl, '__reactFiber$mock', {
    value: { stateNode: null, return: { stateNode: instance } },
    enumerable: true,
    configurable: true,
  });

  // --------------------------------------------------------------- оверлеи
  function renderOverlay(title, subtitle) {
    const host = document.getElementById('overlay');
    host.innerHTML = '';
    const card = document.createElement('div');
    card.className =
      'align-self-center bg-white pt-3 pb-3 flex-row exam-overlay-card pl-3 pr-3 rounded rounded-3';
    const h = document.createElement('h3');
    h.className = 'text-center';
    h.textContent = title;
    const s = document.createElement('h6');
    s.className = 'text-center mb-0 pb-0';
    s.textContent = subtitle || '';
    card.appendChild(h);
    card.appendChild(s);
    host.appendChild(card);
  }

  function renderWelcome() {
    const host = document.getElementById('overlay');
    host.innerHTML = '';
    const card = document.createElement('div');
    card.className =
      'align-self-center bg-white pt-3 pb-3 flex-row exam-overlay-card pl-3 pr-3 rounded rounded-3';
    card.innerHTML =
      '<h3 class="text-center">Контрольная работа</h3>' +
      '<h6 class="text-center mb-0 pb-0"><small>Уровень 1</small></h6>' +
      '<div class="mt-3 p-1 control-buttons"><span class="btn btn-block btn-primary br0 btn-lg">Начать</span></div>';
    card.querySelector('.btn').addEventListener('click', () => {
      log('exam-start');
      state.countError = 0;
      state.correct_puzzle_counter = 0;
      state.puzzle_counter = 0;
      host.innerHTML = '';
      loadQuestion();
    });
    host.appendChild(card);
  }

  // ------------------------------------------------------------------ старт
  if (hide) {
    // имитация неподдерживаемого формата решения
    instance.puzzle_moves_type = 'object';
    state.moves = {};
  }
  renderWelcome();
  badge();
  mountBoard();

  // для теста: узнать, сколько ходов реально отправлено
  window.__mockStats = () => ({
    moves: window.__MOCKLOG.filter((x) => x.what === 'move').length,
    wrong: window.__MOCKLOG.filter((x) => x.what === 'wrong').length,
    correct: state.correct_puzzle_counter,
    errors: state.countError,
    stage: state.stage,
    index: state.puzzle_counter,
  });
})();
