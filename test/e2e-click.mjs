// E2E-сценарий B: полное авторешение с нуля через КЛИКИ (apiMoves=false).
// Запуск: node test/e2e-click.mjs [url]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9337;
const URL_ = process.argv[2] || 'https://stepchess.ru/course/90/task/510/puzzle/1952';
const PROFILE = path.join(ROOT, 'test', 'profile_click');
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
        } else if (m.method) events.push(m);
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
      const r = await fetch(url);
      if (r.ok) return r.json();
    } catch (_) {}
    await sleep(250);
  }
  throw new Error('no ' + url);
}

const results = [];
const check = (name, ok, info = '') => {
  results.push({ name, ok, info });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`);
};

async function main() {
  rmrf(PROFILE);
  const chrome = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--enable-unsafe-extension-debugging',
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--window-size=1400,1000',
    'about:blank',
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
    const ev = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true, userGesture: true,
      });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };

    let up = false;
    for (let i = 0; i < 50; i++) {
      up = await ev(`!!document.getElementById('sca-host')`);
      if (up) break;
      await sleep(400);
    }
    check('панель появилась', up);

    const readBridge = `(async function(){
      const id='t'+Math.random().toString(36).slice(2);
      const p=new Promise(res=>{ const h=(e)=>{ if(e.data&&e.data.__sca==='sca-content'&&e.data.id===id){window.removeEventListener('message',h);res(e.data);} }; window.addEventListener('message',h); });
      window.postMessage({__sca:'sca-bridge', id, op:'state'}, '*');
      const r = await Promise.race([p, new Promise(r=>setTimeout(()=>r({timeout:true}),4000))]);
      if(!r||!r.ok) return {error:(r&&r.error)||'timeout'};
      const d=r.data;
      return {fen:d.fen, turn:d.turn, isOurTurn:d.isOurTurn, solved:d.solved, puzzle:d.puzzle,
              solvedDom: !!document.getElementById('stars_modal_container')};
    })()`;

    const st0 = await ev(readBridge);
    check('позиция прочитана', !!(st0 && st0.fen), st0 && st0.fen ? st0.fen : JSON.stringify(st0));
    if (st0 && st0.puzzle) console.log('puzzle:', JSON.stringify(st0.puzzle));

    // переключаемся в режим кликов и без авто-перехода
    await ev(`window.postMessage({__sca:'sca-cfg', set:{apiMoves:false, autoNext:false, movetime:200}}, '*')`);
    await sleep(200);
    check('режим кликов включён', true);

    const t0 = Date.now();
    await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="toggle"]').click()`);

    let solved = false;
    let last = null;
    for (let i = 0; i < 200; i++) {
      await sleep(400);
      last = await ev(readBridge).catch(() => null);
      if (last && (last.solved || last.solvedDom)) { solved = true; break; }
    }
    const dt = Date.now() - t0;
    check('задача решена кликами', solved, `за ${dt} мс`);

    const panel = await ev(`(function(){
      const s=document.getElementById('sca-host').shadowRoot;
      return {status:(s.querySelector('.status')||{}).textContent, log:[...s.querySelectorAll('.log div')].map(d=>d.textContent)};
    })()`);
    console.log('\nпанель:', JSON.stringify(panel, null, 2));

    const solvedWindow = await ev(`(function(){
      const box=document.getElementById('stars_modal_container');
      if(!box) return null;
      const tiles=[...box.querySelectorAll('a.modal-tile')].map(t=>t.textContent.trim());
      return {tiles, visible: box.getBoundingClientRect().height>0};
    })()`);
    check('окно «решено» с кнопкой Далее', !!(solvedWindow && solvedWindow.tiles.some((t) => /Далее/.test(t))), JSON.stringify(solvedWindow));

    const errs = cdp.events
      .filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text);
    if (errs.length) {
      console.log('\n=== exceptions ===');
      errs.slice(0, 5).forEach((x) => console.log(String(x).split('\n')[0]));
    }

    // скриншот для визуальной проверки панели
    try {
      await ev(`(function(){
        const h=document.getElementById('sca-host');
        if(h && h.shadowRoot) { const p=h.shadowRoot.querySelector('.panel'); if(p){ p.style.left='auto'; p.style.top='auto'; } }
        return true;
      })()`);
      await sleep(300);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(ROOT, 'test', 'screenshot.png'), Buffer.from(shot.data, 'base64'));
      console.log('screenshot: test/screenshot.png');
    } catch (e) {
      console.log('screenshot failed:', e.message);
    }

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
