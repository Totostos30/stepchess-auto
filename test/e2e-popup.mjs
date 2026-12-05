// Проверка popup: страница настроек открывается, сохраняет в chrome.storage.sync.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9340;
const PROFILE = path.join(ROOT, 'test', 'profile_popup');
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
        send(method, params = {}, timeout = 20000) {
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

const out = [];
const check = (n, ok, info = '') => { out.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? '  — ' + info : ''}`); };

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = ''; chrome.stderr.on('data', (d) => { stderr += d.toString(); });

try {
  const version = await json(`http://127.0.0.1:${PORT}/json/version`);
  const browser = await client(version.webSocketDebuggerUrl);
  const loaded = await browser.send('Extensions.loadUnpacked', { path: ROOT });
  check('расширение загружено', !!loaded.id, loaded.id);

  const url = `chrome-extension://${loaded.id}/popup/popup.html`;
  await browser.send('Target.createTarget', { url });

  let page = null;
  for (let i = 0; i < 40; i++) {
    const list = await json(`http://127.0.0.1:${PORT}/json/list`);
    page = list.find((x) => x.type === 'page' && x.url.startsWith('chrome-extension://'));
    if (page) break;
    await sleep(300);
  }
  check('popup открылся', !!page);

  const cdp = await client(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  const ev = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'exception');
    return r.result.value;
  };

  // страница могла открыться не мгновенно — ждём появления полей
  for (let i = 0; i < 40; i++) {
    const ready = await ev(`document.querySelectorAll('input,select').length`);
    if (ready > 0) break;
    await sleep(250);
  }

  const fields = await ev(`JSON.stringify({
    inputs: [...document.querySelectorAll('input,select')].map(e=>e.id),
    title: document.title
  })`);
  check('поля настроек на месте', (fields || '').includes('movetime'), fields);
  // ждём загрузки сохранённых значений
  let loadedVal = null;
  for (let i = 0; i < 30; i++) {
    await sleep(200);
    loadedVal = await ev(`document.getElementById('maxDepth').value`);
    if (loadedVal && loadedVal !== '') break;
  }
  check('значения по умолчанию подставлены', loadedVal === '14', 'maxDepth=' + loadedVal);

  // меняем значения и сохраняем
  await ev(`(function(){
    const set=(id,v)=>{ const e=document.getElementById(id); if(!e) return; if(e.type==='checkbox') e.checked=v; else e.value=v; e.dispatchEvent(new Event('change',{bubbles:true})); };
    set('movetime', 333); set('autoNext', false); set('apiMoves', false);
    return true;
  })()`);
  await sleep(600);

  const saved = await ev(`new Promise(res=>chrome.storage.sync.get(null,res))`);
  check('настройки сохраняются', !!saved && saved.movetime === 333 && saved.apiMoves === false, JSON.stringify(saved));
  if (saved) console.log('storage:', JSON.stringify(saved));

  const errs = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown')
    .map((e) => e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text);
  check('без ошибок JS', errs.length === 0, errs[0] ? String(errs[0]).split('\n')[0] : '');

  cdp.close(); browser.close();
} catch (e) {
  console.error('TEST ERROR:', e.message, stderr.split('\n').slice(-5).join('\n'));
} finally {
  try { chrome.kill('SIGKILL'); } catch {}
  await sleep(300);
  const failed = out.filter((x) => !x).length;
  console.log(`\n${out.length - failed}/${out.length} проверок пройдено`);
  process.exit(failed ? 1 : 0);
}
