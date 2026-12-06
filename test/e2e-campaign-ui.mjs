// UI-тест окна запуска: галочки курсов, «первые N уровней», темп, кнопка «Старт».
// Запуск: node test/e2e-campaign-ui.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9358;
const PROFILE = path.join(ROOT, 'test', 'profile_campaign_ui');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}

function client(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.addEventListener('open', () => {
      let seq = 0; const waits = new Map();
      ws.addEventListener('message', (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.id && waits.has(m.id)) { const w = waits.get(m.id); waits.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); }
      });
      resolve({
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

function campCall(op, args) {
  const payload = JSON.stringify({ op, args: args || {} });
  return `(async function(){
    const id = 'c' + Math.random().toString(36).slice(2);
    const p = new Promise(function(res){
      const h = function(e){ if (e.data && e.data.__sca === 'sca-campaign-res' && e.data.id === id) { window.removeEventListener('message', h); res(e.data); } };
      window.addEventListener('message', h);
    });
    window.postMessage(Object.assign({ __sca: 'sca-campaign', id: id }, ${payload}), '*');
    return await Promise.race([p, new Promise(function(r){ setTimeout(function(){ r({timeout:true}); }, 6000); })]);
  })()`;
}

const results = [];
const check = (n, ok, info = '') => { results.push({ n, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? '  — ' + info : ''}`); };

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--window-size=1500,1000', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });

try {
  const version = await json(`http://127.0.0.1:${PORT}/json/version`);
  const browser = await client(version.webSocketDebuggerUrl);
  await browser.send('Extensions.loadUnpacked', { path: ROOT });
  await browser.send('Target.createTarget', { url: 'https://stepchess.ru/tactic' });

  let page = null;
  for (let i = 0; i < 60; i++) {
    const list = await json(`http://127.0.0.1:${PORT}/json/list`);
    page = list.find((x) => x.type === 'page' && x.url.includes('stepchess.ru'));
    if (page) break;
    await sleep(400);
  }
  const cdp = await client(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  const ev = async (expr, tries = 8) => {
    for (let a = 0; a < tries; a++) {
      try {
        const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'exc');
        return r.result.value;
      } catch (e) { if (a === tries - 1) throw e; await sleep(400); }
    }
  };

  // ждём окно
  let hasWindow = false;
  for (let i = 0; i < 50; i++) {
    hasWindow = await ev(`(function(){
      const h=document.getElementById('sca-campaign');
      return !!(h && h.shadowRoot && h.shadowRoot.querySelector('[data-start]'));
    })()`);
    if (hasWindow) break;
    await sleep(400);
  }
  check('окно запуска отрисовано', hasWindow);

  const boxes = await ev(`(function(){
    const s=document.getElementById('sca-campaign').shadowRoot;
    return [...s.querySelectorAll('[data-list] input[type=checkbox]')].map(i=>({v:i.value, checked:i.checked}));
  })()`);
  check('в окне 21 курс, все сняты по умолчанию', Array.isArray(boxes) && boxes.length === 21 && boxes.every((b) => !b.checked),
    'курсов: ' + (boxes ? boxes.length : 0));

  // отмечаем курс 90, ставим уровни = 2, темп = normal
  const picked = await ev(`(function(){
    const s=document.getElementById('sca-campaign').shadowRoot;
    const boxes=[...s.querySelectorAll('[data-list] input[type=checkbox]')];
    const c90=boxes.find(b=>b.value==='90');
    if(!c90) return {ok:false};
    c90.checked = true;
    c90.dispatchEvent(new Event('change', {bubbles:true}));
    s.querySelector('[data-levels]').value = '2';
    s.querySelector('[data-tempo]').value = 'normal';
    s.querySelector('[data-controls]').checked = false;
    return {ok:true, checked: c90.checked};
  })()`);
  check('курс 90 отмечен', !!(picked && picked.ok && picked.checked), JSON.stringify(picked));

  await ev(`document.getElementById('sca-campaign').shadowRoot.querySelector('[data-start]').click()`);
  await sleep(2500);

  const saved = await ev(campCall('getCampaign')).catch(() => null);
  const camp = saved && saved.ok ? saved.data : null;
  check('кампания сохранена из окна', !!camp && !!camp.active && Array.isArray(camp.queue) && camp.queue.length === 1,
    camp ? JSON.stringify({ queue: camp.queue, options: camp.options }) : 'нет');
  check('опции из окна: 2 уровня, normal, без контрольных',
    !!camp && camp.options.levelsCount === 2 && camp.options.tempo === 'normal' && camp.options.solveControls === false,
    camp ? JSON.stringify(camp.options) : '');
  check('уровень сохранения — курс 90', !!camp && camp.queue[0].courseId === '90', camp ? camp.queue[0].courseId : '');

  // должна быть переадресация на курс
  let pathNow = '';
  for (let i = 0; i < 20; i++) {
    await sleep(400);
    pathNow = await ev(`location.pathname`);
    if (/^\/course\/90/.test(pathNow)) break;
  }
  check('открылся первый курс', /^\/course\/90/.test(pathNow), pathNow);

  // плашка кампании на странице курса
  const chip = await ev(`(function(){
    const h=document.getElementById('sca-campaign-status');
    if(!h||!h.shadowRoot) return null;
    return h.shadowRoot.querySelector('.s') ? h.shadowRoot.querySelector('.s').textContent : null;
  })()`);
  check('плашка кампании на странице', !!chip && /курс/.test(chip), String(chip));

  // гасим кампанию, чтобы не осталась активной
  await ev(campCall('stopCampaign', ['UI-тест завершён'])).catch(() => null);

  cdp.close(); browser.close();
} catch (e) {
  console.error('TEST ERROR:', e.message);
} finally {
  try { chrome.kill('SIGKILL'); } catch {}
  await sleep(300);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} проверок пройдено`);
  process.exit(failed ? 1 : 0);
}
