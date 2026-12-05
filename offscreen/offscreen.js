// Offscreen-документ: держит Web Worker со Stockfish (WASM, single-thread, NNUE-lite)
// и говорит с ним по UCI. Наружу — только простой JSON-протокол.

const ENGINE_URL = 'engine/stockfish-19-lite-single.js';

/** @type {Worker|null} */
let worker = null;
/** @type {Promise<void>|null} */
let booting = null;
/** текущий поиск */
let active = null;
/** отложенный запрос (пока движок не отдал bestmove) */
let pending = null;
let portId = null;
let engineName = '';
let watchdog = null;

// ---------------------------------------------------------------------------
// Worker lifecycle
// ---------------------------------------------------------------------------

function toWorker(cmd) {
  if (!worker) return;
  try {
    worker.postMessage(cmd);
  } catch (e) {
    console.warn('[sca] worker postMessage:', e);
  }
}

function ensureEngine() {
  if (booting) return booting;
  booting = new Promise((resolve, reject) => {
    let stage = 0; // 0 — ждём uciok, 1 — ждём readyok, 2 — готов
    let settled = false;

    worker = new Worker(chrome.runtime.getURL(ENGINE_URL));

    worker.onerror = (ev) => {
      const err = new Error('worker error: ' + ((ev && ev.message) || 'unknown'));
      if (!settled) {
        settled = true;
        booting = null;
        reject(err);
        return;
      }
      fail(err);
    };

    worker.onmessage = (ev) => {
      const line = typeof ev.data === 'string' ? ev.data : '';
      if (!line) return;

      if (stage < 2) {
        if (line.startsWith('id name')) {
          engineName = line.slice(3).trim();
        } else if (line === 'uciok') {
          toWorker('setoption name Threads value 1');
          toWorker('setoption name Hash value 32');
          toWorker('setoption name Ponder value false');
          toWorker('setoption name Use NNUE value true');
          toWorker('isready');
          stage = 1;
        } else if (stage === 1 && line === 'readyok') {
          stage = 2;
          settled = true;
          post({ kind: 'ready', engine: engineName || 'stockfish' });
          resolve();
        }
        return;
      }

      onEngineLine(line);
    };

    toWorker('uci');
  });
  return booting;
}

function resetEngine() {
  try {
    worker && worker.terminate();
  } catch (_) {}
  worker = null;
  booting = null;
  active = null;
  pending = null;
}

function fail(err) {
  console.warn('[sca] engine fail:', err);
  clearWatchdog();
  const a = active;
  active = null;
  resetEngine();
  if (a) {
    post({ kind: 'error', id: a.id, error: String((err && err.message) || err) });
  }
}

// ---------------------------------------------------------------------------
// UCI
// ---------------------------------------------------------------------------

function clearWatchdog() {
  if (watchdog) {
    clearTimeout(watchdog);
    watchdog = null;
  }
}

function onEngineLine(line) {
  if (!active) return;

  if (line.startsWith('info')) {
    if (line.indexOf(' pv ') === -1 && !/ pv\b/.test(line)) return;
    const info = parseInfo(line);
    if (info && info.pv && info.pv.length) {
      const prev = active.lines.get(info.multipv);
      // держим только «самое глубокое» для каждого multipv
      if (!prev || info.depth >= prev.depth) active.lines.set(info.multipv, info);
    }
    return;
  }

  if (line.startsWith('bestmove')) {
    const parts = line.split(/\s+/);
    finishActive(parts[1] && parts[1] !== '(none)' ? parts[1] : null);
  }
}

function parseInfo(line) {
  const tok = line.split(/\s+/);
  const out = { depth: 0, multipv: 1, pv: [], scoreType: null, scoreValue: null };
  for (let i = 1; i < tok.length; i++) {
    const k = tok[i];
    if (k === 'depth') out.depth = parseInt(tok[++i], 10) || 0;
    else if (k === 'multipv') out.multipv = parseInt(tok[++i], 10) || 1;
    else if (k === 'score') {
      out.scoreType = tok[++i];
      out.scoreValue = parseInt(tok[++i], 10);
    } else if (k === 'pv') {
      out.pv = tok.slice(i + 1).filter((x) => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(x));
      break;
    }
  }
  return out;
}

function buildLines(a) {
  return [...a.lines.values()]
    .sort((x, y) => x.multipv - y.multipv)
    .slice(0, 8)
    .map((l) => ({
      rank: l.multipv,
      uci: l.pv[0],
      pv: l.pv.slice(0, 10),
      depth: l.depth,
      scoreType: l.scoreType,
      score: l.scoreValue,
    }));
}

function startRequest(req) {
  active = {
    id: req.id,
    fen: req.fen,
    lines: new Map(),
    t0: Date.now(),
    timed: req.movetime || 0,
  };

  const multipv = Math.max(1, Math.min(8, req.multipv || 1));
  toWorker(`setoption name MultiPV value ${multipv}`);
  toWorker(`position fen ${req.fen}`);

  let go = 'go';
  if (req.searchmoves && req.searchmoves.length) {
    go += ' searchmoves ' + req.searchmoves.join(' ');
  }
  if (req.depth) {
    go += ` depth ${req.depth}`;
    if (req.movetime) go += ` movetime ${req.movetime}`;
  } else {
    go += ` movetime ${req.movetime || 150}`;
  }
  toWorker(go);

  clearWatchdog();
  const budget = (req.movetime || 150) + (req.depth ? 12000 : 8000);
  watchdog = setTimeout(() => {
    watchdog = null;
    if (!active) return;
    const a = active;
    active = null;
    toWorker('stop');
    post({
      kind: 'error',
      id: a.id,
      error: 'timeout',
      lines: buildLines(a),
    });
  }, budget);
}

function finishActive(bestmove) {
  clearWatchdog();
  const a = active;
  active = null;

  if (a) {
    if (a.cancelled) {
      post({ kind: 'error', id: a.id, error: 'cancelled' });
    } else {
      post({
        kind: 'result',
        id: a.id,
        fen: a.fen,
        bestmove,
        elapsed: Date.now() - a.t0,
        lines: buildLines(a),
      });
    }
  }

  if (pending) {
    const next = pending;
    pending = null;
    startRequest(next);
  }
}

// ---------------------------------------------------------------------------
// Протокол наружу
// ---------------------------------------------------------------------------

function post(payload) {
  if (!portId) return;
  chrome.runtime
    .sendMessage({ __sca: 'from-offscreen', portId, payload })
    .catch(() => {});
}

function handle(msg) {
  portId = msg.portId || portId;

  switch (msg.op) {
    case 'ping':
      return { ok: true, engine: engineName, booted: !!booting };
    case 'stop': {
      const a = active;
      if (a) {
        a.cancelled = true;
        toWorker('stop');
      }
      pending = null;
      return { ok: true };
    }
    case 'newgame': {
      ensureEngine()
        .then(() => {
          toWorker('ucinewgame');
          toWorker('isready');
        })
        .catch((e) => post({ kind: 'error', id: msg.id, error: String(e) }));
      return { ok: true };
    }
    case 'analyze': {
      const req = {
        id: msg.id,
        fen: msg.fen,
        movetime: msg.movetime,
        depth: msg.depth,
        multipv: msg.multipv,
        searchmoves: msg.searchmoves,
      };
      ensureEngine()
        .then(() => {
          if (active) {
            pending = req;
            active.cancelled = true;
            toWorker('stop');
          } else {
            startRequest(req);
          }
        })
        .catch((e) =>
          post({ kind: 'error', id: msg.id, error: String(e) }),
        );
      return { ok: true, queued: true };
    }
    default:
      return { ok: false, error: 'unknown op: ' + msg.op };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.__sca !== 'to-offscreen') return;
  try {
    const res = handle(msg);
    sendResponse(res);
  } catch (e) {
    sendResponse({ ok: false, error: String((e && e.message) || e) });
  }
  return false;
});

// Разбудить движок сразу, чтобы первый ход не ждал загрузки 1.8 МБ wasm.
ensureEngine().catch((e) => console.warn('[sca] warmup:', e));
