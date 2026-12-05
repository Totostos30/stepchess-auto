// E2E-тест расширения: headless Chrome + CDP.
// Расширение грузится через CDP Extensions.loadUnpacked (работает и в брендовом Chrome).
// Запуск: node test/e2e.mjs [url]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9336;
const URL_ = process.argv[2] || 'https://stepchess.ru/course/90/task/510/puzzle/1951';
const PROFILE = path.join(ROOT, 'test', 'profile');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rmrf(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true });
  } catch (_) {}
}

function client(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.addEventListener('open', () => {
      let seq = 0;
      const waits = new Map();
      const events = [];
      ws.addEventListener('message', (ev) => {
        let m;
        try {
          m = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (m.id && waits.has(m.id)) {
          const w = waits.get(m.id);
          waits.delete(m.id);
          m.error ? w.rej(new Error(m.error.message)) : w.res(m.result);
        } else if (m.method) {
          events.push(m);
        }
      });
      resolve({
        events,
        send(method, params = {}, timeout = 40000) {
          const id = ++seq;
          return new Promise((res, rej) => {
            waits.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
            setTimeout(() => {
              if (waits.has(id)) {
                waits.delete(id);
                rej(new Error('CDP timeout: ' + method));
              }
            }, timeout);
          });
        },
        close: () => ws.close(),
      });
    });
    ws.addEventListener('error', reject);
  });
}

async function fetchJson(url, tries = 80) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (_) {}
    await sleep(250);
  }
  throw new Error('cannot reach ' + url);
}

const results = [];
function check(name, ok, info = '') {
  results.push({ name, ok, info });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`);
}

async function main() {
  rmrf(PROFILE);
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${PROFILE}`,
      '--enable-unsafe-extension-debugging',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--window-size=1400,1000',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let stderr = '';
  chrome.stderr.on('data', (d) => {
    stderr += d.toString();
  });

  try {
    const version = await fetchJson(`http://127.0.0.1:${PORT}/json/version`);
    console.log('browser:', version.Browser);

    const browser = await client(version.webSocketDebuggerUrl);
    const loaded = await browser.send('Extensions.loadUnpacked', { path: ROOT });
    check('расширение загружено', !!loaded.id, 'id=' + loaded.id);

    const t = await browser.send('Target.createTarget', { url: URL_ });
    void t;

    // ждём страницу
    let page = null;
    for (let i = 0; i < 60; i++) {
      const list = await fetchJson(`http://127.0.0.1:${PORT}/json/list`);
      page = list.find((x) => x.type === 'page' && x.url.includes('stepchess.ru'));
      if (page) break;
      await sleep(500);
    }
    if (!page) throw new Error('page target not found');

    const cdp = await client(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    const evalJs = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (r.exceptionDetails) {
        throw new Error(
          'page error: ' +
            (r.exceptionDetails.exception?.description || r.exceptionDetails.text),
        );
      }
      return r.result.value;
    };

    // ---------------------------------------------------------------- панель
    let panelUp = false;
    for (let i = 0; i < 50; i++) {
      panelUp = await evalJs(`!!document.getElementById('sca-host')`);
      if (panelUp) break;
      await sleep(400);
    }
    check('панель вставлена в страницу', panelUp);

    const readStatus = `(function(){
      const h=document.getElementById('sca-host'); if(!h||!h.shadowRoot) return null;
      const s=h.shadowRoot;
      return {
        status: (s.querySelector('.status')||{}).textContent||'',
        running: (s.querySelector('[data-act="toggle"]')||{}).textContent||'',
        solved: !!(s.querySelector('.solved-banner')||{classList:{contains:()=>false}}).classList.contains('show'),
        nextDisabled: (s.querySelector('[data-act="next"]')||{}).disabled,
        pv: [...s.querySelectorAll('.pv ol li')].map(li=>li.textContent.trim()),
        log: [...s.querySelectorAll('.log div')].map(d=>d.textContent.trim()),
        turn: (s.querySelector('[data-f="turn"]')||{}).textContent||'',
        evalText: (s.querySelector('[data-f="eval"]')||{}).textContent||'',
        depth: (s.querySelector('[data-f="depth"]')||{}).textContent||'',
        elapsed: (s.querySelector('[data-f="elapsed"]')||{}).textContent||'',
      };
    })()`;

    const readBridge = `(async function(){
      const id='t'+Math.random().toString(36).slice(2);
      const p=new Promise(res=>{
        const h=(ev)=>{ if(ev.data && ev.data.__sca==='sca-content' && ev.data.id===id){ window.removeEventListener('message',h); res(ev.data); } };
        window.addEventListener('message',h);
      });
      window.postMessage({__sca:'sca-bridge', id, op:'state'}, '*');
      const r = await Promise.race([p, new Promise(r=>setTimeout(()=>r({timeout:true}),4000))]);
      if(!r || !r.ok) return {error: (r && r.error) || 'timeout'};
      const d=r.data;
      return {fen:d.fen, turn:d.turn, ourColor:d.ourColor, isOurTurn:d.isOurTurn, solved:d.solved,
              hasInstance:d.hasInstance, hasCg:d.hasCg, hasChess:d.hasChess,
              puzzle:d.puzzle, pieces:(d.pieces||[]).length, indicator:d.indicator, href:d.href,
              fenSource:d.fenSource};
    })()`;

    let st = null;
    for (let i = 0; i < 25; i++) {
      st = await evalJs(readBridge);
      if (st && st.fen) break;
      await sleep(400);
    }
    check(
      'позиция читается',
      !!(st && st.fen),
      st && st.fen
        ? `source=${st.fenSource} instance=${st.hasInstance} pieces=${st.pieces} turn=${st.turn}`
        : JSON.stringify(st),
    );
    check('React-инстанс найден', !!(st && st.hasInstance));
    check('chess.js сайта доступен', !!(st && st.hasChess));
    if (st && st.fen) console.log('FEN:', st.fen);
    if (st && st.puzzle) console.log('puzzle:', JSON.stringify(st.puzzle));

    await sleep(400);
    const v0 = await evalJs(readStatus);
    check('панель показывает ход', !!v0 && /белые|чёрные/.test(v0.turn || ''), (v0 && v0.turn) || '');

    // ---------------------------------------------------------------- анализ
    const tA = Date.now();
    await evalJs(
      `document.getElementById('sca-host').shadowRoot.querySelector('[data-act="analyze"]').click()`,
    );
    let v = null;
    for (let i = 0; i < 80; i++) {
      await sleep(300);
      v = await evalJs(readStatus);
      if (v && v.pv && v.pv.length && /анализ готов/.test(v.status)) break;
    }
    check(
      'Stockfish даёт линии',
      !!(v && v.pv && v.pv.length),
      v && v.pv && v.pv[0] ? `${v.pv[0]} · ${Date.now() - tA} мс` : '',
    );
    if (v) console.log('PV:', JSON.stringify(v.pv));

    // ---------------------------------------------------------------- один ход
    const before = await evalJs(readBridge);
    await evalJs(
      `document.getElementById('sca-host').shadowRoot.querySelector('[data-act="step"]').click()`,
    );
    let after = null;
    let movedOk = false;
    for (let i = 0; i < 60; i++) {
      await sleep(400);
      after = await evalJs(readBridge).catch(() => null);
      if (!after || !after.fen) continue;
      if (after.solved || after.fen !== before.fen) {
        movedOk = true;
        break;
      }
      const s = await evalJs(readStatus);
      if (s && /ошибк|отклон/i.test(s.status + ' ' + (s.log || []).join(' '))) break;
    }
    check(
      'ход принят сайтом',
      movedOk,
      before && after ? `${(before.fen || '').split(' ')[0]} -> ${(after.fen || '').split(' ')[0]}` : '',
    );

    // ---------------------------------------------------------------- авторешение
    await evalJs(
      `document.getElementById('sca-host').shadowRoot.querySelector('[data-act="toggle"]').click()`,
    );
    let solved = false;
    let lastStatus = '';
    const tB = Date.now();
    for (let i = 0; i < 180; i++) {
      await sleep(400);
      const s = await evalJs(readStatus);
      lastStatus = s ? s.status : '';
      if (s && (s.solved || /решено/i.test(s.status))) {
        solved = true;
        break;
      }
    }
    check('задача решена автоматически', solved, `${lastStatus} · ${Date.now() - tB} мс`);

    const final = await evalJs(readStatus);
    console.log('\n=== панель ===');
    console.log(JSON.stringify(final, null, 2));

    const errors = cdp.events
      .filter((e) => e.method === 'Runtime.exceptionThrown')
      .map(
        (e) =>
          e.params.exceptionDetails?.exception?.description ||
          e.params.exceptionDetails?.text,
      );
    const logs = cdp.events
      .filter((e) => e.method === 'Runtime.consoleAPICalled')
      .map((e) => ({
        type: e.params.type,
        text: (e.params.args || [])
          .map((a) => a.value ?? a.description ?? '')
          .join(' '),
      }))
      .filter((l) => /\[sca\]|Uncaught|wasm|engine/i.test(l.text));
    console.log('\n=== console ===');
    logs.slice(-30).forEach((l) => console.log(l.type, l.text.slice(0, 300)));
    if (errors.length) {
      console.log('\n=== page exceptions ===');
      errors.slice(0, 8).forEach((e) => console.log(String(e).split('\n')[0]));
    }

    cdp.close();
    browser.close();
  } catch (e) {
    console.error('TEST ERROR:', e.message);
    if (stderr) console.error(stderr.split('\n').slice(-10).join('\n'));
  } finally {
    try {
      chrome.kill('SIGKILL');
    } catch (_) {}
    await sleep(400);
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} проверок пройдено`);
    process.exit(failed ? 1 : 0);
  }
}

main();
