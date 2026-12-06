// Диагностика окна результата: звёзды, прогресс темы, кнопки.
// Запуск: node test/diag-modal.mjs [url]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9353;
const URL_ = process.argv[2] || 'https://stepchess.ru/course/90/task/510/puzzle/1951';
const PROFILE = path.join(ROOT, 'test', 'profile_modal');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}

function client(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.addEventListener('open', () => {
      let seq = 0; const waits = new Map(); const events = [];
      ws.addEventListener('message', (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.id && waits.has(m.id)) { const w = waits.get(m.id); waits.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); }
        else if (m.method) events.push(m);
      });
      resolve({
        events,
        send(method, params = {}, timeout = 40000) {
          const id = ++seq;
          return new Promise((res, rej) => {
            waits.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
            setTimeout(() => { if (waits.has(id)) { waits.delete(id); rej(new Error('timeout ' + method)); } }, timeout);
          });
        },
        close: () => ws.close(),
      });
    });
    ws.addEventListener('error', reject);
  });
}

async function json(url, tries = 80) {
  for (let i = 0; i < tries; i++) { try { const r = await fetch(url); if (r.ok) return r.json(); } catch {} await sleep(250); }
  throw new Error('no ' + url);
}

const READ_MODAL = `(function(){
  const b=document.getElementById('stars_modal_container');
  if(!b) return null;
  const stars=[...b.querySelectorAll('.star-container img')].map(i=>/yellow/i.test(i.src)?1:0);
  const text=(b.textContent||'').replace(/\\s+/g,' ').trim();
  const bar=(b.querySelector('.progress-bar')||{}).getAttribute? (b.querySelector('.progress-bar')||{}).getAttribute('aria-valuenow'):null;
  const tiles=[...b.querySelectorAll('a.modal-tile')].map(t=>(t.querySelector('.modal-tile__text')||{}).textContent);
  return {stars, starsSum: stars.reduce(function(a,c){return a+c},0), text: text.slice(0,300), bar, tiles};
})()`;

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--window-size=1500,1000', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });

try {
  const version = await json(`http://127.0.0.1:${PORT}/json/version`);
  const browser = await client(version.webSocketDebuggerUrl);
  await browser.send('Extensions.loadUnpacked', { path: ROOT });
  await browser.send('Target.createTarget', { url: URL_ });

  let page = null;
  for (let i = 0; i < 60; i++) {
    const list = await json(`http://127.0.0.1:${PORT}/json/list`);
    page = list.find((x) => x.type === 'page' && x.url.includes('stepchess.ru'));
    if (page) break;
    await sleep(500);
  }
  const cdp = await client(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  const ev = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'exc');
    return r.result.value;
  };

  for (let i = 0; i < 50; i++) { if (await ev(`!!document.getElementById('sca-host')`)) break; await sleep(400); }

  // не даём солверу самому жать «Далее», иначе окно исчезнет до чтения
  await ev(`window.postMessage({__sca:'sca-cfg', set:{autoNext:false}}, '*')`);
  await sleep(300);

  // решаем пазл через панель
  await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="toggle"]').click()`);

  let appeared = false;
  for (let i = 0; i < 100; i++) {
    await sleep(400);
    if (await ev(`!!document.getElementById('stars_modal_container')`)) { appeared = true; break; }
  }
  console.log('окно появилось:', appeared);
  await sleep(3000);
  console.log('=== окно результата (через 3 с) ===');
  console.log(JSON.stringify(await ev(READ_MODAL), null, 2));

  // что видно в навигации темы
  console.log('=== #task_row ===');
  console.log(JSON.stringify(await ev(`(function(){
    const el=document.getElementById('task_row');
    if(!el) return {exists:false};
    const links=[...el.querySelectorAll('a')];
    return {exists:true, count:links.length,
            titles:[...new Set(links.map(a=>a.getAttribute('title')))].slice(0,6),
            hrefs:links.slice(0,4).map(a=>a.getAttribute('href'))};
  })()`), null, 2));

  await ev(`window.postMessage({__sca:'sca-cfg', set:{autoNext:false}}, '*')`);
  cdp.close(); browser.close();
} catch (e) {
  console.error('ERR', e.message);
} finally {
  try { chrome.kill('SIGKILL'); } catch {}
  await sleep(300);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
  process.exit(0);
}
