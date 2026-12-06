// content.js — оркестратор (isolated world).
// Читает позицию через bridge, спрашивает Stockfish (offscreen), делает ОДИН ход,
// ждёт ответ сайта, повторяет. Никаких расчётов на несколько наших ходов вперёд.
(function () {
  'use strict';

  if (window.__SCA_CONTENT_READY__) return;
  window.__SCA_CONTENT_READY__ = true;

  const DEFAULTS = {
    movetime: 200,      // мс на позицию
    maxDepth: 14,       // ограничение глубины
    multipv: 1,         // линий при первом заходе
    retryMultipv: 6,    // линий, если сайт не принял ход
    moveDelay: 0,       // пауза перед ходом, мс
    autoNext: true,     // самому жать «Далее» после решения
    apiMoves: true,     // сначала пробовать внутренний вызов, потом клики
    trustSite: true,    // сверять ход движка с решением сайта (без «решено с ошибками»)
    strictControl: true, // в контрольной не ходить без подтверждённого хода (ошибка = провал вопроса)
    controlUseEngine: false, // в КР считать анализ движком (не обязательно для хода)
    autoStartExam: false, // не начинать контрольную без явного нажатия
    showPanel: true,
    autoResume: true,   // продолжать на следующей задаче
  };

  const SESSION_KEY = 'sca:autosolve';

  /** @type {any} */
  let settings = { ...DEFAULTS };
  let panel = null;
  let bridgeReady = false;
  const pending = new Map();
  let seq = 0;

  const S = {
    running: false,
    stopRequested: false,
    movesMade: 0,
    lastState: null,
    lastLines: null,
    lastEngine: null,
    busy: false,
    autoNextTimer: null,
  };

  /** кэш анализа по FEN: страница часто спрашивает одну и ту же позицию дважды */
  const analysisCache = new Map();

  // =========================================================================
  // Bridge (MAIN world) — запрос/ответ через postMessage
  // =========================================================================

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const m = ev.data;
    if (!m || m.__sca !== 'sca-content') return;

    if (m.ev) {
      if (m.ev === 'bridge-ready') bridgeReady = true;
      return;
    }
    if (!m.id) return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.data);
    else p.reject(new Error(m.error || 'bridge error'));
  });

  function bridge(op, args, timeoutMs = 4000) {
    const id = 'c' + ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('bridge timeout: ' + op));
      }, timeoutMs);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      window.postMessage({ __sca: 'sca-bridge', id, op, args }, '*');
    });
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * Безопасный вызов моста: отказ (ok:false) и таймаут превращаются в результат,
   * а не в исключение. Цикл авторешения не должен падать из-за одного неудачного хода.
   */
  async function bridgeSafe(op, args, timeoutMs) {
    try {
      return await bridge(op, args, timeoutMs);
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  // =========================================================================
  // Stockfish через SW + offscreen
  // =========================================================================

  const engine = {
    port: null,
    inflight: new Map(),
    ready: false,
    name: 'stockfish',

    connect() {
      if (this.port) return this.port;
      try {
        this.port = chrome.runtime.connect({ name: 'sca-engine' });
      } catch (e) {
        this.port = null;
        return null;
      }
      this.port.onMessage.addListener((msg) => {
        if (!msg || !msg.kind) return;
        if (msg.kind === 'ready') {
          this.ready = true;
          this.name = msg.engine || 'stockfish';
          return;
        }
        const req = this.inflight.get(msg.id);
        if (!req) return;
        this.inflight.delete(msg.id);
        if (msg.kind === 'error') {
          req.reject(new Error(msg.error || 'engine error'));
        } else {
          req.resolve(msg);
        }
      });
      this.port.onDisconnect.addListener(() => {
        this.port = null;
        this.ready = false;
        for (const [, req] of this.inflight) req.reject(new Error('engine disconnected'));
        this.inflight.clear();
      });
      return this.port;
    },

    send(msg, timeoutMs = 15000) {
      const port = this.connect();
      if (!port) return Promise.reject(new Error('engine port unavailable'));
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.inflight.delete(id);
          reject(new Error('engine timeout'));
        }, timeoutMs);
        this.inflight.set(id, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
        try {
          port.postMessage({ ...msg, id });
        } catch (e) {
          clearTimeout(timer);
          this.inflight.delete(id);
          reject(e);
        }
      });
    },

    analyze(fen, opts) {
      return this.send(
        {
          op: 'analyze',
          fen,
          movetime: opts.movetime,
          depth: opts.depth,
          multipv: opts.multipv,
          searchmoves: opts.searchmoves,
        },
        (opts.movetime || 150) + 15000,
      );
    },

    newGame() {
      return this.send({ op: 'newgame' }, 5000).catch(() => null);
    },

    stop() {
      try {
        this.port && this.port.postMessage({ op: 'stop', id: ++seq });
      } catch (_) {}
    },
  };

  // =========================================================================
  // Панель
  // =========================================================================

  let pendingCampaignView = null;

  window.SCA_UI = {
    setCampaign: function (view) {
      pendingCampaignView = view;
      if (panel && panel.setCampaign) panel.setCampaign(view);
    },
    getCampaignOptions: function () {
      return panel && panel.readCampaignOptions ? panel.readCampaignOptions() : null;
    },
    setCourseLevels: function (id, count, titles) {
      if (panel && panel.setCourseLevels) panel.setCourseLevels(id, count, titles);
    },
  };

  function mountPanel() {
    if (panel || !window.SCAPanel) return;
    panel = window.SCAPanel.create({
      onToggle: () => {
        if (S.running) stopSolving('остановлено');
        else startSolving();
      },
      onStop: () => {
        if (S.running) stopSolving('остановлено');
        else setStatusSafe('авторешение не запущено', '');
      },
      onStep: () => {
        ensurePanelState();
        stepOnce({ manual: true });
      },
      onAnalyze: () => {
        analyzeOnly();
      },
      onNext: () => {
        clickNextAndMaybeContinue();
      },
      onStartExam: () => {
        startExamAndSolve();
      },
      onCampaignStart: (opts) => {
        const c = window.__SCA_CAMPAIGN__;
        if (c && c.startFromUI) c.startFromUI(opts);
        else log('модуль кампании не загружен');
      },
      onCampaignToggleCourse: (id) => {
        const c = window.__SCA_CAMPAIGN__;
        if (c && c.ensureLevels) c.ensureLevels(id);
      },
      onCampaignStop: () => {
        const c = window.__SCA_CAMPAIGN__;
        if (c && c.stopCampaign) c.stopCampaign('остановлено пользователем');
      },
      onClose: () => {
        panel = null;
      },
    });
    panel.setStatus('ожидание', '');
    panel.setRunning(false);
    if (pendingCampaignView) panel.setCampaign(pendingCampaignView);
  }

  function log(msg) {
    console.log('[sca]', msg);
    if (panel) panel.log(msg);
  }

  // =========================================================================
  // Чтение состояния
  // =========================================================================

  async function getState(opts) {
    try {
      const st = await bridge('state', opts || {}, 3000);
      if (st && st.ok) S.lastState = st;
      return st;
    } catch (e) {
      return null;
    }
  }

  function turnText(st) {
    if (!st) return '—';
    if (st.turn === 'w') return 'белые';
    return 'чёрные';
  }

  // =========================================================================
  // Анализ
  // =========================================================================

  function formatScore(line) {
    if (!line) return { text: '—', cls: '' };
    if (line.scoreType === 'mate' && Number.isFinite(line.score)) {
      const n = line.score;
      if (n > 0) return { text: 'мат в ' + n, cls: 'good' };
      return { text: 'мат нам ' + Math.abs(n), cls: 'bad' };
    }
    if (line.scoreType === 'cp' && Number.isFinite(line.score)) {
      const v = line.score / 100;
      const sign = v > 0 ? '+' : '';
      return {
        text: sign + v.toFixed(2),
        cls: v > 0.5 ? 'good' : v < -0.5 ? 'bad' : '',
      };
    }
    return { text: '—', cls: '' };
  }

  function scoreShort(line) {
    if (!line) return '';
    if (line.scoreType === 'mate' && Number.isFinite(line.score)) {
      return (line.score > 0 ? '+M' : '-M') + Math.abs(line.score);
    }
    if (line.scoreType === 'cp' && Number.isFinite(line.score)) {
      const v = line.score / 100;
      return (v > 0 ? '+' : '') + v.toFixed(2);
    }
    return '';
  }

  async function analyzePosition(st, opts) {
    const fen = st.fen;
    if (!fen) throw new Error('нет FEN');

    const multi = opts.multipv || 1;
    const cacheKey = fen + '|' + multi + '|' + (opts.movetime || 0);
    const hit = analysisCache.get(cacheKey);
    if (!opts.fresh && hit && Date.now() - hit.at < 20000) {
      return { ...hit.value, cached: true };
    }

    const res = await engine.analyze(fen, {
      movetime: opts.movetime,
      depth: opts.depth,
      multipv: opts.multipv,
      searchmoves: opts.searchmoves,
    });

    let lines = (res.lines || []).filter((l) => l.uci);
    if (!lines.length && res.bestmove) {
      lines = [{ rank: 1, uci: res.bestmove, pv: [res.bestmove], depth: 0, scoreType: null, score: null }];
    }

    // SAN + продолжение линии — силами chess.js сайта
    if (lines.length) {
      try {
        const san = await bridge(
          'san',
          { fen, lines: lines.map((l) => l.pv.slice(0, 5)) },
          2500,
        );
        if (san && san.lines) {
          lines = lines.map((l, i) => {
            const arr = san.lines[i] || [];
            return {
              ...l,
              san: arr[0] || l.uci,
              cont: arr.slice(1, 4).join(' '),
            };
          });
        }
      } catch (_) {
        /* без SAN тоже переживём */
      }
    }

    const value = { lines, bestmove: res.bestmove, elapsed: res.elapsed, fen };
    analysisCache.set(cacheKey, { at: Date.now(), value });
    if (analysisCache.size > 64) {
      const oldest = analysisCache.keys().next().value;
      analysisCache.delete(oldest);
    }
    return value;
  }

  // =========================================================================
  // Отрисовка панели
  // =========================================================================

  function render(st, analysis, statusText, statusKind) {
    if (!panel) return;

    if (statusText !== undefined) panel.setStatus(statusText, statusKind);

    if (!st) {
      panel.update({ turnText: '—', lines: [] });
      return;
    }

    const lines = (analysis && analysis.lines) || [];
    const best = lines[0] || null;
    const sc = formatScore(best);
    const site = (analysis && analysis.site) || null;
    const ctrl = st.control || null;

    const view = {
      fen: analysis ? analysis.fen : st.fen,
      orientation: st.orientation,
      highlight: best ? best.uci.slice(0, 2) + '-' + best.uci.slice(2, 4) : '',
      solved: !!st.solved,
      canNext: !!st.solved && !ctrl,
      exam: !!ctrl,
      canStartExam: !!ctrl && !!ctrl.notStarted,
      solvedText: ctrl
        ? ctrl.passed
          ? '✔ КР пройдена'
          : '✖ КР не пройдена'
        : '✔ Задача решена',
      turnText: turnText(st) + (st.isOurTurn ? ' · наш' : ''),
      evalText: sc.text,
      evalClass: sc.cls,
      depthText: best && best.depth ? String(best.depth) : '—',
      elapsedText: analysis && analysis.elapsed ? analysis.elapsed + ' мс' : '—',
      plyText: ctrl
        ? (ctrl.total ? ctrl.index + 1 : ctrl.index + 1) + '/' + (ctrl.total || '?')
        : st.puzzle && Number.isFinite(st.puzzle.checkCounter)
          ? String(st.puzzle.checkCounter) + (st.puzzle.lineLength ? '/' + st.puzzle.lineLength : '')
          : '—',
      engineText: engine.name || 'stockfish',
      modeText: site
        ? 'сайт: ' + site.san
        : ctrl
          ? (ctrl.notStarted
              ? 'КР не начата'
              : ctrl.errors
                ? 'КР · ошибок ' + ctrl.errors
                : 'КР · вопрос ' + (ctrl.index + 1))
          : settings.mode === 'site'
            ? 'решение сайта'
            : 'stockfish',
      lines: lines.slice(0, 3).map((l) => ({
        san: l.san || l.uci,
        scoreText: l.fromSite ? 'сайт' : scoreShort(l),
        cont: l.cont || '',
        site: !!site && l.uci === site.uci,
      })),
    };
    panel.update(view);
  }

  // =========================================================================
  // Один ход
  // =========================================================================

  async function tryMove(st, uci) {
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promo = uci[4];
    const before = {
      fen: st.fen,
      checkCounter: (st.puzzle && st.puzzle.checkCounter) | 0,
      countError: (st.puzzle && st.puzzle.countError) | 0,
      controlIndex: st.control ? st.control.index | 0 : -1,
    };

    // Никогда не бросаем наружу: отказ моста (например, stale-position при смене
    // вопроса) не должен убивать цикл авторешения.
    const res = await bridgeSafe('move', {
      from,
      to,
      promo,
      via: settings.apiMoves ? 'api' : 'click',
      expectFen: st.fen,
    });

    if (!res || res.ok === false) {
      const err = String((res && res.error) || 'bridge error');
      if (/stale-position/.test(err)) {
        // сайт уже перешёл к следующему вопросу/позиции — просто перечитаем состояние
        return { result: 'stale', state: st };
      }
      if (/exam-finished|already-solved/.test(err)) {
        return { result: 'solved', state: (await getState()) || st };
      }
      if (/instance not found/.test(err)) {
        return { result: 'stale', state: st };
      }
      log('мост не дал сделать ход: ' + err);
      return { result: 'timeout', state: st };
    }

    const viaApi = res && res.ok && res.via === 'api';

    if (res && res.ok && res.via === 'api') {
      // дали движку страницы время применить ход к своей модели
      await sleep(30);
    }

    const t0 = Date.now();
    let lastFen = null;
    let apiClickFallback = false;

    while (Date.now() - t0 < 2600) {
      await sleep(35);
      const s = await getState();
      if (!s) continue;
      lastFen = s.fen;

      // --- контрольная: вопросы переключаются сами, следим за номером ---
      if (s.control) {
        if (s.control.finished || s.solved) return { result: 'solved', state: s };
        if ((s.control.index | 0) !== (before.controlIndex | 0)) {
          const advancedWithError =
            (s.puzzle && (s.puzzle.countError | 0) > before.countError) ||
            (s.puzzle && s.puzzle.current === 'error');
          return { result: 'accepted', state: s, advanced: true, error: advancedWithError };
        }
      }

      if (s.solved) return { result: 'solved', state: s };

      if (s.puzzle && s.puzzle.current === 'error') {
        return { result: 'rejected', state: s };
      }
      if (before.fen && lastFen && lastFen !== before.fen) {
        return { result: 'accepted', state: s };
      }
      if (
        s.puzzle &&
        (s.puzzle.checkCounter | 0) > before.checkCounter
      ) {
        return { result: 'accepted', state: s };
      }
      if (s.puzzle && (s.puzzle.countError | 0) > before.countError) {
        return { result: 'rejected', state: s };
      }

      // API-ход не сработал: один раз пробуем мышью (как человек — клик по фигуре и клетке)
      if (viaApi && !apiClickFallback && Date.now() - t0 > 500) {
        apiClickFallback = true;
        log('внутренний ход не сработал — пробую кликами');
        await bridgeSafe('move', { from, to, promo, via: 'click', expectFen: before.fen });
      }
    }

    return { result: 'timeout', state: await getState() };
  }

  /** Найти лучший ход и сыграть его. Возвращает 'accepted'|'solved'|'rejected'|'idle' */
  async function stepOnce({ manual } = {}) {
    if (S.busy) return 'busy';
    S.busy = true;
    try {
      const st = await getState({ withSolution: true });
      if (!st) {
        setStatusSafe('нет связи с доской', 'err');
        return 'idle';
      }

      if (st.solved) {
        await onSolved(st);
        return 'solved';
      }
      if (!st.fen) {
        setStatusSafe('позиция не читается', 'err');
        return 'idle';
      }
      if (st.puzzle && st.puzzle.limitAllowed === false) {
        stopSolving('исчерпан лимит попыток');
        return 'idle';
      }
      if (!st.isOurTurn) {
        setStatusSafe('ждём ход сайта…', 'warn');
        return 'idle';
      }

      // ход, который ждёт сайт (он присылает список решения в браузер)
      const isControl = !!st.control;
      const site =
        settings.mode === 'site' || settings.trustSite || isControl
          ? await describeMove(st, st.solution && st.solution[0])
          : null;

      // --- контрольная работа: строгий режим ---
      // Ошибка в КР = провал вопроса (а три ошибки — провал всей работы),
      // поэтому без подтверждённого хода из решения сайта мы просто не ходим.
      if (isControl && settings.strictControl) {
        if (st.control.movesType && st.control.movesType !== 'array') {
          log('КР: формат решения «' + st.control.movesType + '» не поддержан — останавливаюсь');
          stopSolving('КР: неизвестный формат решения');
          return 'idle';
        }
        if (!site) {
          log('КР: ход не прочитан из решения сайта — не рискую (ошибка = провал вопроса)');
          stopSolving('КР: решение недоступно');
          return 'idle';
        }
      }

      // --- режим «по решению сайта» (мгновенно, без движка) ---
      if (settings.mode === 'site') {
        if (site) {
          log('ход по решению сайта: ' + site.san + ' (' + site.uci + ')');
          return (await tryMove(st, site.uci)).result;
        }
      }

      // --- контрольная: быстрый путь без движка ---
      // В КР движок нужен только для «красоты» (анализ в панели). Если он недоступен
      // или падает, прохождение не должно вставать: ход берём из решения сайта сразу.
      if (isControl && site && !settings.controlUseEngine) {
        const quick = {
          fen: st.fen,
          site,
          lines: [
            {
              uci: site.uci,
              san: site.san,
              pv: [site.uci],
              depth: 0,
              scoreType: null,
              score: null,
              fromSite: true,
            },
          ],
        };
        S.lastLines = quick.lines;
        render(st, quick, 'по решению сайта', 'run');

        { const d = await pickMoveDelay(); if (d > 0) await sleep(d); }
        if (S.stopRequested) return 'idle';

        log('ход ' + site.san + ' (по решению сайта)');
        const r = await tryMove(st, site.uci);

        if (r.result === 'solved') {
          await onSolved(r.state);
          return 'solved';
        }
        if (r.result === 'accepted') {
          S.movesMade++;
          log(
            r.advanced
              ? r.error
                ? 'КР: вопрос зачтён с ошибкой, сайт переключил на следующий'
                : 'КР: вопрос решён, сайт переключил на следующий'
              : 'принято, ждём ответ сайта',
          );
          setStatusSafe(r.advanced ? 'вопрос решён, следующий…' : 'принято', 'run');
          return 'accepted';
        }
        if (r.result === 'rejected') {
          log('КР: сайт отклонил ход — вопрос провален');
          return 'idle';
        }
        log('нет реакции на ход — перечитываю состояние');
        return 'idle';
      }

      // --- Stockfish ---
      setStatusSafe('анализ…', 'run');
      let round = 0;
      const tried = [];
      let lastResult = 'idle';

      while (round < 3 && !S.stopRequested) {
        round++;
        const multipv = round === 1 ? settings.multipv : settings.retryMultipv;
        // после отказа сайта считаем дольше — чтобы попасть в решение со 2-го раза
        const movetime = round === 1 ? settings.movetime : Math.max(400, settings.movetime * 2);

        setStatusSafe(round === 1 ? 'анализ…' : 'перебор вариантов…', 'run');

        let analysis;
        try {
          analysis = await analyzePosition(st, {
            movetime,
            depth: settings.maxDepth,
            multipv,
          });
        } catch (e) {
          log('движок: ' + e.message);
          setStatusSafe('движок недоступен', 'err');
          return 'idle';
        }

        let candidates = analysis.lines.slice();

        // Сверка с сайтом: пазл — сценарный, и движок иногда ставит выше
        // другой выигрывающий ход, который сайт не примет (ошибка → «решено с ошибками»).
        if (round === 1 && (settings.trustSite || isControl) && site) {
          const idx = candidates.findIndex((l) => l.uci === site.uci);
          if (idx === 0) {
            log('движок и сайт совпали: ' + site.san);
          } else if (idx > 0) {
            const [m] = candidates.splice(idx, 1);
            candidates.unshift(m);
            log(`сайт ждёт ${site.san} — по движку это линия ${idx + 1}`);
          } else {
            candidates.unshift({
              uci: site.uci,
              san: site.san,
              pv: [site.uci],
              depth: 0,
              scoreType: null,
              score: null,
              fromSite: true,
            });
            const top = analysis.lines[0];
            log(
              `движок предлагал ${top ? top.san || top.uci : '?'}, сайт ждёт ${site.san} — играю ход сайта`,
            );
          }
        }

        analysis.site = site;
        S.lastLines = candidates;
        render(st, analysis, 'линия найдена', 'run');

        if (!candidates.length) {
          log('движок не дал ходов');
          return 'idle';
        }

        let free = candidates.filter((l) => tried.indexOf(l.uci) === -1);
        if (!free.length) break;

        for (const line of free) {
          if (S.stopRequested) break;
          tried.push(line.uci);

          { const d = await pickMoveDelay(); if (d > 0) await sleep(d); }
          if (S.stopRequested) break;

          log(
            'ход ' +
              (line.san || line.uci) +
              (line.fromSite ? ' (по решению сайта)' : ' (' + scoreShort(line) + ')'),
          );
          const r = await tryMove(st, line.uci);
          lastResult = r.result;

          if (r.result === 'solved') {
            await onSolved(r.state);
            return 'solved';
          }
          if (r.result === 'accepted') {
            S.movesMade++;
            if (r.advanced) {
              log(
                r.error
                  ? 'КР: вопрос зачтён с ошибкой, сайт переключил на следующий'
                  : 'КР: вопрос решён, сайт переключил на следующий',
              );
              setStatusSafe('вопрос решён, следующий…', 'run');
            } else {
              setStatusSafe('принято, ждём ответ сайта', 'run');
            }
            return 'accepted';
          }
          if (r.result === 'stale') {
            log('позиция уже сменилась — перечитываю состояние');
            return 'idle';
          }
          if (r.result === 'rejected') {
            if (isControl) {
              // в КР отказ = вопрос уже провален и сайт ушёл дальше, перебирать нельзя
              log('КР: сайт отклонил ход — вопрос провален, дальше по списку');
              return 'idle';
            }
            log('ход отклонён сайтом, пробую следующий вариант');
            // сайт откатил ход — позиция та же, берём следующий кандидат
            continue;
          }
          if (r.result === 'timeout') {
            log('нет реакции на ход');
            const now = r.state || (await getState());
            if (now && now.solved) {
              await onSolved(now);
              return 'solved';
            }
            if (now && now.fen === st.fen) continue;
            return 'accepted';
          }
        }
      }
      return lastResult;
    } catch (e) {
      // Любая неожиданность (мост, движок, разметка) не должна убивать цикл.
      log('сбой шага: ' + String((e && e.message) || e));
      return 'idle';
    } finally {
      S.busy = false;
    }
  }

  async function toUci(st, moveDesc) {
    if (typeof moveDesc !== 'string') return null;
    // уже UCI: e2e4 / e7e8q
    if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(moveDesc)) return moveDesc;
    // формат решения сайта: e2-e4 или e7-e8-q
    const m = /^([a-h][1-8])-([a-h][1-8])(?:-[a-z0-9]*)?(?:-([qrbn]))?$/i.exec(moveDesc);
    if (m) return m[1] + m[2] + (m[3] ? m[3].toLowerCase() : '');
    // SAN: Qxd6, Nf3+, 0-0
    try {
      const r = await bridge('uciFromSan', { fen: st.fen, san: moveDesc }, 1500);
      if (r && r.ok && r.uci) return r.uci;
    } catch (_) {}
    return null;
  }

  /** Решение сайта -> { uci, san } для сверки и подписи в панели. */
  async function describeMove(st, desc) {
    if (typeof desc !== 'string' || !desc) return null;
    const isFromTo = /^[a-h][1-8]-[a-h][1-8]/.test(desc);
    const uci = await toUci(st, desc);
    if (!uci) return null;

    // SAN всегда считаем сами — и для «e2-e4», и для SAN из решения
    try {
      const r = await bridge('san', { fen: st.fen, lines: [[uci]] }, 1500);
      if (r && r.lines && r.lines[0] && r.lines[0][0]) {
        return { uci, san: r.lines[0][0] };
      }
    } catch (_) {}
    return { uci, san: isFromTo ? uci : desc };
  }

  // =========================================================================
  // Главный цикл
  // =========================================================================

  function setStatusSafe(text, kind) {
    if (panel) panel.setStatus(text, kind);
  }

  async function startSolving() {
    if (S.running) return;
    S.running = true;
    S.stopRequested = false;
    S.movesMade = 0;
    try {
      sessionStorage.setItem(SESSION_KEY, '1');
    } catch (_) {}
    if (panel) panel.setRunning(true);
    setStatusSafe('запуск…', 'run');
    try {
      chrome.runtime.sendMessage({ __sca: 'badge', text: 'ON' }).catch(() => {});
    } catch (_) {}

    engine.connect();
    engine.newGame();

    log('авторешение запущено');

    let idle = 0;
    let guard = 0;
    let waitSameFen = 0;
    let lastWaitFen = null;
    let repairedFor = null;

    try {
      while (S.running && !S.stopRequested && guard++ < 400) {
        try {
          const st = await getState();
          if (!st || !st.fen) {
            await sleep(300);
            if (++idle > 40) stopSolving('нет доски на странице');
            continue;
          }
          idle = 0;

          if (st.solved) {
            await onSolved(st);
            return;
          }
          // --- контрольная работа ---
          if (st.control) {
            if (st.control.notStarted) {
              stopSolving('КР не начата — нажмите «Старт КР»');
              return;
            }
            if (st.control.saving) {
              setStatusSafe('сохраняю результат КР…', 'warn');
              await sleep(300);
              continue;
            }
          }
          if (st.puzzle && st.puzzle.limitAllowed === false) {
            stopSolving('исчерпан лимит попыток');
            return;
          }
          if (st.puzzle && st.puzzle.attemptSaving) {
            setStatusSafe('сохраняю попытку…', 'warn');
            await sleep(250);
            continue;
          }
          if (!st.isOurTurn) {
            setStatusSafe('ждём ход сайта…', 'warn');

            // Самовосстановление: сайт «застрял» — ход применён к его game, но не
            // посчитан (шах/проверка/исключение), поэтому наша очередь не наступает.
            if (lastWaitFen === st.fen) {
              waitSameFen++;
            } else {
              lastWaitFen = st.fen;
              waitSameFen = 0;
            }
            if (waitSameFen === 40 && repairedFor !== st.fen) {
              repairedFor = st.fen;
              const rep = await bridgeSafe('repairMove', {}, 2000);
              if (rep && rep.ok) log('сайт не ответил — откатил и повторил ход');
              else if (rep && rep.reason && rep.reason !== 'our-turn') {
                log('шаг восстановления: ' + rep.reason);
              }
            }
            await sleep(120);
            continue;
          }
          waitSameFen = 0;
          lastWaitFen = null;

          const r = await stepOnce({ manual: false });
          if (r === 'idle' || r === 'busy') await sleep(200);
        } catch (e) {
          log('сбой цикла: ' + String((e && e.message) || e) + ' — продолжаю');
          await sleep(400);
        }
      }
    } finally {
      // что бы ни случилось, панель не должна врать про «работает»
      if (S.running) stopSolving('готово');
    }
  }

  function stopSolving(reason) {
    S.running = false;
    S.stopRequested = true;
    if (panel) panel.setRunning(false);
    setStatusSafe(reason || 'остановлено', '');
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch (_) {}
    try {
      chrome.runtime.sendMessage({ __sca: 'badge', text: '' }).catch(() => {});
    } catch (_) {}
    log('стоп: ' + (reason || ''));
  }

  // API для кампании (campaign.js) и для отладки
  window.SCA_SOLVER = {
    start: function () { startSolving(); },
    stop: function (reason) { stopSolving(reason || 'остановлено'); },
    startExam: function () { startExamAndSolve(); },
    isRunning: function () { return S.running; },
  };

  async function onSolved(st) {
    S.running = false;
    S.stopRequested = true;
    const best = S.lastLines && S.lastLines[0];
    const isControl = !!st.control;
    const passed = isControl
      ? !!(st.control.passed || (st.control.total > 0 && st.control.correct >= st.control.total))
      : true;
    const solvedText = isControl
      ? passed
        ? '✔ КР пройдена' + (st.control.total ? ` (${st.control.correct}/${st.control.total})` : '')
        : '✖ КР не пройдена'
      : '✔ Задача решена';
    if (panel) {
      panel.setRunning(false);
      panel.setStatus(isControl ? (passed ? 'КР пройдена ✔' : 'КР не пройдена ✖') : 'решено ✔', passed ? 'run' : 'err');
      panel.update({
        fen: st.fen,
        orientation: st.orientation,
        solved: true,
        solvedText,
        canNext: !isControl,
        exam: isControl,
        turnText: turnText(st),
        evalText: best ? formatScore(best).text : '—',
        evalClass: best ? formatScore(best).cls : '',
        depthText: best && best.depth ? String(best.depth) : '—',
        engineText: engine.name || 'stockfish',
        modeText: isControl ? '' : settings.trustSite ? 'сверка с сайтом' : 'stockfish',
        lines: S.lastLines
          ? S.lastLines.slice(0, 3).map((l) => ({
              san: l.san || l.uci,
              scoreText: l.fromSite ? 'сайт' : scoreShort(l),
              cont: l.cont || '',
              site: false,
            }))
          : [],
      });
    }
    log(isControl ? (passed ? 'КР пройдена' : 'КР не пройдена') : 'задача решена');
    try {
      chrome.runtime.sendMessage({ __sca: 'badge', text: 'OK' }).catch(() => {});
    } catch (_) {}

    // Кампания: сохранить звёзды и отдать управление ей (навигация вместо «Далее»)
    const handed = await campaignHandoff(st, isControl, passed);
    if (handed) return;

    // В контрольной нет кнопки «Далее» — следующий вопрос включается сам.
    if (settings.autoNext && !isControl) {
      clearTimeout(S.autoNextTimer);
      S.autoNextTimer = setTimeout(() => clickNextAndMaybeContinue(true), 800);
    }
  }

  // ------------------------------------------------------- связка с кампанией

  async function campaignHandoff(st, isControl, passed) {
    try {
      const camp = window.__SCA_CAMPAIGN__;
      if (!camp || !camp.getCampaign) return false;
      const c = await camp.getCampaign();
      if (!c || !c.active) return false;

      if (isControl) {
        await camp.onControlFinished({ passed: !!passed, taskId: (camp.idsFromUrl() || {}).taskId });
        return true;
      }

      const ids = camp.idsFromUrl() || {};
      const taskId = ids.taskId;
      const puzzleId = ids.puzzleId;
      if (!taskId || !puzzleId) return false;

      let stars = 0;
      try {
        if (typeof camp.readResultStarsReady === 'function') {
          stars = await camp.readResultStarsReady(2500);
        } else {
          stars = camp.readResultStars();
        }
      } catch (_) {}
      if (stars == null) stars = 0;

      await camp.markSolved(taskId, puzzleId, stars);
      await camp.onPuzzleSolved({ taskId: taskId, puzzleId: puzzleId, stars: stars });
      log('кампания: пазл ' + puzzleId + ' → ' + stars + '★');
      return true;
    } catch (e) {
      log('кампания: сбой передачи ' + ((e && e.message) || e));
      return false;
    }
  }

  // задержка между ходами: в кампании — по выбранному темпу, иначе фикс. из настроек
  async function pickMoveDelay() {
    try {
      const camp = window.__SCA_CAMPAIGN__;
      if (camp && camp.getCampaign) {
        const c = await camp.getCampaign();
        if (c && c.active && camp.moveDelayForTempo) {
          return Math.round(camp.moveDelayForTempo(c.options && c.options.tempo));
        }
      }
    } catch (_) {}
    return settings.moveDelay | 0;
  }

  async function startExamAndSolve() {
    const r = await bridge('startExam', {}, 2500).catch(() => null);
    if (!r || !r.ok) {
      log('кнопка «Начать» в КР не найдена');
      setStatusSafe('нажмите «Начать» в контрольной', 'warn');
      return;
    }
    log('КР начата (' + (r.label || 'Начать') + ')');
    await sleep(400);
    startSolving();
  }

  async function clickNextAndMaybeContinue(auto) {
    if (auto) {
      // ставим флаг ДО перехода, чтобы новый content script подхватил эстафету
      try {
        sessionStorage.setItem(SESSION_KEY, '1');
      } catch (_) {}
    }
    const ok = await bridge('clickNext', {}, 2000).catch(() => null);
    if (ok && ok.ok) {
      log('нажал «Далее»');
      return true;
    }
    log('кнопка «Далее» не найдена');
    return false;
  }

  async function analyzeOnly() {
    const st = await getState();
    if (!st || !st.fen) {
      setStatusSafe('позиция не читается', 'err');
      return;
    }
    setStatusSafe('анализ…', 'run');
    try {
      const analysis = await analyzePosition(st, {
        movetime: Math.max(400, settings.movetime),
        depth: settings.maxDepth,
        multipv: Math.max(3, settings.retryMultipv),
      });
      S.lastLines = analysis.lines;
      render(st, analysis, 'анализ готов', 'run');
      log('анализ: ' + analysis.lines.map((l) => (l.san || l.uci) + ' ' + scoreShort(l)).join(', '));
    } catch (e) {
      setStatusSafe('движок недоступен', 'err');
      log('движок: ' + e.message);
    }
  }

  // =========================================================================
  // Инициализация
  // =========================================================================

  async function loadSettings() {
    try {
      const got = await chrome.storage.sync.get(DEFAULTS);
      settings = { ...DEFAULTS, ...got };
    } catch (_) {
      settings = { ...DEFAULTS };
    }
  }

  function ensurePanelState() {
    if (!panel) mountPanel();
  }

  async function boot() {
    await loadSettings();

    // ждём bridge (он поднимается на document_idle параллельно)
    for (let i = 0; i < 40 && !bridgeReady; i++) await sleep(100);

    const probe = await getState().catch(() => null);
    if (!probe || !probe.fen) {
      // доски нет — не мешаем (но панель оставим, если пользователь на странице задачи)
      log('доска stepchess не найдена на этой странице');
    }

    if (settings.showPanel) mountPanel();
    engine.connect();

    if (probe) render(probe, null, probe.solved ? 'решено ✔' : 'готов', '');

    let resume = false;
    try {
      resume = sessionStorage.getItem(SESSION_KEY) === '1';
    } catch (_) {}

    if (resume && settings.autoResume) {
      log('продолжаю на следующей задаче');
      startSolving();
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const k of Object.keys(changes)) {
      if (k in DEFAULTS) settings[k] = changes[k].newValue;
    }
  });

  // Отладочный/ручной хук: из консоли страницы
  //   postMessage({__sca:'sca-cfg', set:{movetime:300, apiMoves:false}}, '*')
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const m = ev.data;
    if (!m || m.__sca !== 'sca-cfg' || !m.set) return;
    for (const k of Object.keys(m.set)) {
      if (k in DEFAULTS) settings[k] = m.set[k];
    }
    log('настройки изменены: ' + JSON.stringify(m.set));
  });

  // Esc — аварийный стоп на случай, если задача решается быстрее, чем успеваешь
  // попасть мышью по кнопке.
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || !S.running) return;
      e.preventDefault();
      e.stopPropagation();
      stopSolving('стоп по Esc');
    },
    true,
  );

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
