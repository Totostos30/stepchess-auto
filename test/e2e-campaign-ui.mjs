// UI-тест единой панели: блок кампании внутри панели решателя + прогресс-бар.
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

  const store = `(function(){
    const h=document.getElementById('sca-host');
    if(!h||!h.shadowRoot) return null;
    return h.shadowRoot;
  })()`;

  // ждём единую панель с блоком кампании
  let ready = null;
  for (let i = 0; i < 60; i++) {
    ready = await ev(`(function(){
      const s=(${store});
      if(!s) return null;
      const camp=s.querySelector('.camp');
      return {hasPanel: !!s.querySelector('.panel'), campVisible: !!(camp && !camp.hidden),
              launcher: !!s.querySelector('[data-camp-launcher]') && !s.querySelector('[data-camp-launcher]').hidden,
              courses: s.querySelectorAll('[data-camp-course]').length,
              start: !!s.querySelector('[data-camp-start]'),
              oldWindow: !!document.getElementById('sca-campaign'),
              oldChip: !!document.getElementById('sca-campaign-status')};
    })()`);
    if (ready && ready.campVisible && ready.courses > 0) break;
    await sleep(500);
  }
  check('одна панель с блоком кампании', !!ready && ready.hasPanel && ready.campVisible, JSON.stringify(ready));
  check('список курсов внутри панели', !!ready && ready.courses === 21, 'курсов: ' + (ready ? ready.courses : 0));
  check('нет дублирующих окон/плашек', !!ready && ready.oldWindow === false && ready.oldChip === false,
    JSON.stringify({ oldWindow: ready && ready.oldWindow, oldChip: ready && ready.oldChip }));

  // скриншот режима «запуск» (до старта)
  {
    const sh = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(ROOT, 'test', 'screenshot-panel-launcher.png'), Buffer.from(sh.data, 'base64'));
    console.log('screenshot: test/screenshot-panel-launcher.png');
  }
  // отмечаем курс 90, ставим 2 уровня и темп normal, жмём старт
  const picked = await ev(`(function(){
    const s=(${store});
    const cb=[...s.querySelectorAll('[data-camp-course]')].find(b=>b.getAttribute('data-camp-course')==='90');
    if(!cb) return {ok:false};
    cb.checked = true;
    s.querySelector('[data-camp-levels]').value = '2';
    s.querySelector('[data-camp-tempo]').value = 'normal';
    s.querySelector('[data-camp-controls]').checked = false;
    s.querySelector('[data-camp-start]').click();
    return {ok:true};
  })()`);
  check('старт из панели нажат', !!(picked && picked.ok), JSON.stringify(picked));

  // кампания сохранена и пошла навигация
  let camp = null;
  for (let i = 0; i < 30; i++) {
    await sleep(400);
    const r = await ev(campCall('getCampaign')).catch(() => null);
    camp = r && r.ok ? r.data : null;
    if (camp && camp.active) break;
  }
  check('кампания сохранена из панели', !!camp && camp.active && camp.queue.length === 1 && camp.queue[0].courseId === '90',
    camp ? JSON.stringify({ queue: camp.queue, options: camp.options }) : 'нет');
  check('опции из панели', !!camp && camp.options.levelsCount === 2 && camp.options.tempo === 'normal',
    camp ? JSON.stringify(camp.options) : '');

  // прогресс-бар в панели на странице курса/пазла
  let bar = null;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    bar = await ev(`(function(){
      const s=(${store});
      if(!s) return null;
      const wrap=s.querySelector('[data-camp-barwrap]');
      const fill=s.querySelector('[data-camp-fill]');
      const meta=s.querySelector('[data-camp-meta]');
      const text=s.querySelector('[data-camp-bartext]');
      return {path: location.pathname,
              barVisible: !!(wrap && !wrap.hidden),
              width: fill ? fill.style.width : null,
              meta: meta ? meta.textContent : null,
              text: text ? text.textContent : null,
              stop: !!s.querySelector('[data-camp-stop]') && !s.querySelector('[data-camp-running]').hidden};
    })()`);
    if (bar && bar.barVisible && /\/course\/90/.test(bar.path)) break;
  }
  check('прогресс-бар отображается', !!bar && bar.barVisible, JSON.stringify(bar));
  check('в шапке кампании есть счётчики', !!bar && /курс|1\//.test(String(bar.meta)), bar ? String(bar.meta) : '');
  check('кнопка «Стоп кампании» в панели', !!bar && bar.stop === true, JSON.stringify(bar && { stop: bar.stop }));

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ROOT, 'test', 'screenshot-panel-campaign.png'), Buffer.from(shot.data, 'base64'));
  console.log('screenshot: test/screenshot-panel-campaign.png');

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
