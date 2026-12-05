// E2E-сценарий C: решение -> авто-«Далее» -> авто-решение следующей задачи.
// Запуск: node test/e2e-next.mjs [url]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9338;
const URL_ = process.argv[2] || 'https://stepchess.ru/course/90/task/510/puzzle/1953';
const PROFILE = path.join(ROOT, 'test', 'profile_next');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch {}
}

function client(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.addEventListener('open', () => {
      let seq = 0;
      const waits = new Map();
      const events = [];
      ws.addEventListener('message', (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.id && waits.has(m.id)) {
          const w = waits.get(m.id); waits.delete(m.id);
          m.error ? w.rej(new Error(m.error.message)) : w.res(m.result);
        } else if (m.method) events.push(m);
      });
      resolve({
        events,
        send(method, params = {}, timeout = 40000) {
          const id = ++seq;
          return new Promise((res, rej) => {
            waits.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
            setTimeout(() => { if (waits.has(id)) { waits.delete(id); rej(new Error('CDP timeout: ' + method)); } }, timeout);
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
    try { const r = await fetch(url); if (r.ok) return r.json(); } catch {}
    await sleep(250);
  }
  throw new Error('no ' + url);
}

const results = [];
const check = (n, ok, info = '') => {
  results.push({ n, ok, info });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? '  — ' + info : ''}`);
};

async function main() {
  rmrf(PROFILE);
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=1400,1000', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let stderr = '';
  chrome.stderr.on('data', (d) => { stderr += d.toString(); });

  try {
    const version = await fetchJson(`http://127.0.0.1:${PORT}/json/version`);
    const browser = await client(version.webSocketDebuggerUrl);
    const loaded = await browser.send('Extensions.loadUnpacked', { path: ROOT });
    check('расширение загружено', !!loaded.id);

    await browser.send('Target.createTarget', { url: URL_ });

    let page = null;
    for (let i = 0; i < 60; i++) {
      const list = await fetchJson(`http://127.0.0.1:${PORT}/json/list`);
      page = list.find((x) => x.type === 'page' && x.url.includes('stepchess.ru'));
      if (page) break;
      await sleep(500);
    }
    if (!page) throw new Error('page not found');

    const cdp = await client(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');

    let ctx = 0;
    const ev = async (expression, { retry = 8 } = {}) => {
      for (let i = 0; i < retry; i++) {
        try {
          const r = await cdp.send('Runtime.evaluate', {
            expression, awaitPromise: true, returnByValue: true, userGesture: true,
          }, 12000);
          if (r.exceptionDetails) {
            // после перезагрузки контекст может быть другой — просто повторяем
            throw new Error(r.exceptionDetails.exception?.description || 'exception');
          }
          return r.result.value;
        } catch (e) {
          if (i === retry - 1) return null;
          await sleep(400);
        }
      }
      return null;
    };

    const readBridge = `(async function(){
      const id='t'+Math.random().toString(36).slice(2);
      const p=new Promise(res=>{ const h=(e)=>{ if(e.data&&e.data.__sca==='sca-content'&&e.data.id===id){window.removeEventListener('message',h);res(e.data);} }; window.addEventListener('message',h); });
      window.postMessage({__sca:'sca-bridge', id, op:'state'}, '*');
      const r = await Promise.race([p, new Promise(r=>setTimeout(()=>r({timeout:true}),4000))]);
      if(!r||!r.ok) return {error:(r&&r.error)||'timeout'};
      const d=r.data;
      return {href: location.href, fen:d.fen, turn:d.turn, solved:d.solved, puzzle:d.puzzle,
              solvedDom: !!document.getElementById('stars_modal_container')};
    })()`;

    const panelStatus = `(function(){
      const h=document.getElementById('sca-host');
      if(!h||!h.shadowRoot) return {up:false};
      const s=h.shadowRoot;
      return {up:true, status:(s.querySelector('.status')||{}).textContent||'',
              running:(s.querySelector('[data-act="toggle"]')||{}).textContent||'',
              log:[...s.querySelectorAll('.log div')].map(d=>d.textContent)};
    })()`;

    // стартуем
    let up = false;
    let st = null;
    for (let i = 0; i < 40; i++) {
      st = await ev(readBridge);
      if (st && st.fen) { up = true; break; }
      await sleep(400);
    }
    check('первая задача прочитана', up, st && st.fen ? st.fen : '');
    const url1 = st && st.href;

    await ev(`window.postMessage({__sca:'sca-cfg', set:{autoNext:true, autoResume:true, apiMoves:true}}, '*')`);
    await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="toggle"]').click()`);

    // ждём перехода на следующую задачу
    let url2 = url1;
    let navigated = false;
    for (let i = 0; i < 240; i++) {
      await sleep(500);
      const now = await ev(`String(location.href)`);
      if (now && now !== url1) { url2 = now; navigated = true; break; }
    }
    check('переход на следующую задачу', navigated, `${url1} -> ${url2}`);

    // ждём решения второй задачи автоматически
    let solved2 = false;
    let panel2 = null;
    for (let i = 0; i < 240; i++) {
      await sleep(500);
      panel2 = await ev(panelStatus);
      if (panel2 && panel2.up && (panel2.status || '').includes('решено')) { solved2 = true; break; }
    }
    check('вторая задача решена автоматически', solved2, panel2 ? panel2.status : '');

    if (panel2) console.log('\nлог второй задачи:', JSON.stringify(panel2.log, null, 2));

    cdp.close();
    browser.close();
  } catch (e) {
    console.error('TEST ERROR:', e.message);
    if (stderr) console.error(stderr.split('\n').slice(-8).join('\n'));
  } finally {
    try { chrome.kill('SIGKILL'); } catch {}
    await sleep(300);
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} проверок пройдено`);
    process.exit(failed ? 1 : 0);
  }
}

main();
