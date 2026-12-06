// UI-тест: единая панель, каталог из 4 разделов, свой уровень у каждого курса,
// прогресс-бар, возврат к выбору тем после остановки (без уведомления о завершении).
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
  const S = `(function(){ const h=document.getElementById('sca-host'); return h && h.shadowRoot; })()`;

  // ---- каталог: ждём 4 раздела и все темы
  let cat = null;
  for (let i = 0; i < 60; i++) {
    cat = await ev(`(function(){
      const s=${S}; if(!s) return null;
      return { courses: s.querySelectorAll('[data-camp-course]').length,
               groups: [...s.querySelectorAll('.camp-group')].map(g=>g.textContent),
               camp: !!(s.querySelector('.camp') && !s.querySelector('.camp').hidden),
               oldWindow: !!document.getElementById('sca-campaign') };
    })()`);
    if (cat && cat.courses > 60) break;
    await sleep(500);
  }
  check('каталог: все разделы', !!cat && cat.groups.length >= 4, JSON.stringify(cat && cat.groups));
  check('каталог: все темы (>21)', !!cat && cat.courses > 21, 'тем: ' + (cat ? cat.courses : 0));
  check('одна панель, старых окон нет', !!cat && cat.camp && cat.oldWindow === false, JSON.stringify({ camp: cat && cat.camp }));
  check('больше нет общего поля «уровней»', await ev(`(function(){ const s=${S}; return !s.querySelector('[data-camp-levels]'); })()`));

  // ---- отметили курс 90 → появился свой выбор уровня
  const lv = await ev(`(function(){
    const s=${S};
    const cb=[...s.querySelectorAll('[data-camp-course]')].find(b=>b.getAttribute('data-camp-course')==='90');
    if(!cb) return {ok:false};
    cb.checked = true;
    cb.dispatchEvent(new Event('change', {bubbles:true}));
    return {ok:true};
  })()`);
  check('курс отмечен', !!(lv && lv.ok));

  let sel = null;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    sel = await ev(`(function(){
      const s=${S};
      const sel=s.querySelector('[data-camp-levels-for="90"]');
      if(!sel) return null;
      return {hidden: sel.hidden, options: [...sel.options].map(o=>o.value), value: sel.value};
    })()`);
    if (sel && !sel.hidden && sel.options.length > 1) break;
  }
  check('свой выбор уровня у курса', !!sel && sel.hidden === false && sel.options.length >= 2,
    JSON.stringify(sel));

  // ставим 2-й уровень, темп normal, старт
  const go1 = await ev(`(function(){
    const s=${S};
    s.querySelector('[data-camp-levels-for="90"]').value = '2';
    s.querySelector('[data-camp-tempo]').value = 'normal';
    s.querySelector('[data-camp-start]').click();
    return {ok:true};
  })()`);
  check('старт нажат', !!(go1 && go1.ok));

  let camp = null;
  for (let i = 0; i < 30; i++) {
    await sleep(400);
    const r = await ev(campCall('getCampaign')).catch(() => null);
    camp = r && r.ok ? r.data : null;
    if (camp && camp.active) break;
  }
  check('кампания: уровни у курса', !!camp && camp.queue[0].courseId === '90' && camp.queue[0].levelsCount === 2,
    camp ? JSON.stringify(camp.queue) : 'нет');

  // ---- прогресс-бар и стоп
  let bar = null;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    bar = await ev(`(function(){
      const s=${S}; if(!s) return null;
      const wrap=s.querySelector('[data-camp-barwrap]'), fill=s.querySelector('[data-camp-fill]');
      return {path: location.pathname, visible: !!(wrap && !wrap.hidden),
              width: fill && fill.style.width, text: s.querySelector('[data-camp-bartext]').textContent,
              stop: !!s.querySelector('[data-camp-running]') && !s.querySelector('[data-camp-running]').hidden};
    })()`);
    if (bar && bar.visible && /\/course\/90/.test(bar.path)) break;
  }
  check('прогресс-бар', !!bar && bar.visible, JSON.stringify(bar));
  check('кнопка стоп кампании', !!bar && bar.stop === true);

  // ---- остановка → сразу выбор тем, без «завершена»
  await ev(`(function(){ const s=${S}; s.querySelector('[data-camp-stop]').click(); })()`);
  let after = null;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    after = await ev(`(function(){
      const s=${S};
      return {path: location.pathname,
              launcher: !!s && !!s.querySelector('[data-camp-launcher]') && !s.querySelector('[data-camp-launcher]').hidden,
              bar: !!s && !!s.querySelector('[data-camp-barwrap]') && !s.querySelector('[data-camp-barwrap]').hidden,
              title: s && s.querySelector('[data-camp-title]') ? s.querySelector('[data-camp-title]').textContent : null};
    })()`);
    if (after && after.path === '/tactic' && after.launcher) break;
  }
  check('после стопа — снова выбор тем', !!after && after.path === '/tactic' && after.launcher === true,
    JSON.stringify(after));
  check('нет уведомления «кампания завершена»', !!after && !/завершен/i.test(String(after.title)), String(after && after.title));

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ROOT, 'test', 'screenshot-panel-launcher.png'), Buffer.from(shot.data, 'base64'));
  console.log('screenshot: test/screenshot-panel-launcher.png');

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
