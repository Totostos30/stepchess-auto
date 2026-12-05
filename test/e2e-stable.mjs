// Стабильность панели: кнопка «Стоп» всегда на одном месте и всегда доступна.
// Запуск: node test/e2e-stable.mjs [url]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9345;
const URL_ = process.argv[2] || 'https://stepchess.ru/course/90/task/510/puzzle/1951';
const PROFILE = path.join(ROOT, 'test', 'profile_stable');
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

const results = [];
const check = (n, ok, info = '') => { results.push({ n, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? '  — ' + info : ''}`); };

const MEASURE = `(function(){
  const s=document.getElementById('sca-host').shadowRoot;
  const p=s.querySelector('.panel');
  const R=e=>{ const r=e.getBoundingClientRect(); return {x:+r.x.toFixed(2),y:+r.y.toFixed(2),w:+r.width.toFixed(2),h:+r.height.toFixed(2)}; };
  const stop=s.querySelector('[data-act="stop"]');
  const tog=s.querySelector('[data-act="toggle"]');
  const pv=s.querySelector('.pv ol');
  return {
    panel:R(p), header:R(s.querySelector('.hdr')), stop:R(stop), toggle:R(tog),
    pv:R(pv), log:R(s.querySelector('.log')), banner:R(s.querySelector('.banner')),
    stopDisabled: stop.disabled, stopText: stop.textContent.trim(),
    toggleText: tog.textContent.trim(),
    collapsed: p.classList.contains('collapsed'),
    status: (s.querySelector('.status')||{}).textContent,
    pvCount: s.querySelectorAll('.pv ol li').length,
    logCount: s.querySelectorAll('.log div').length,
    inViewport: R(p).y >= 0 && R(p).y + R(p).h <= innerHeight + 0.5 && R(p).x >= 0
  };
})()`;

const same = (a, b) =>
  !!a && !!b &&
  Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 &&
  Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5;

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--window-size=1500,1000', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = ''; chrome.stderr.on('data', (d) => { stderr += d.toString(); });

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
  await sleep(600);

  // 1) состояние «как загрузилось»
  const s0 = await ev(MEASURE);
  check('кнопка «Стоп» есть в шапке', s0.stopText === '■ Стоп' && s0.stop.w > 20, `${s0.stopText} ${s0.stop.w}x${s0.stop.h}`);
  check('«Стоп» внутри панели и в экране', s0.stop.x >= s0.panel.x && s0.stop.y >= s0.panel.y && s0.inViewport);
  check('«Стоп» недоступна, пока не запущено', s0.stopDisabled === true);

  // 2) после анализа (заполнился список ходов, баннер, статус)
  await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="analyze"]').click()`);
  for (let i = 0; i < 100; i++) {
    await sleep(300);
    const st = await ev(`document.getElementById('sca-host').shadowRoot.querySelector('.status').textContent`);
    if (/анализ готов/.test(st)) break;
  }
  const s1 = await ev(MEASURE);
  check('список ходов заполнился', s1.pvCount >= 1, `линий: ${s1.pvCount}`);
  check('панель не изменила размер после анализа', same(s0.panel, s1.panel), `${s0.panel.h} -> ${s1.panel.h}`);
  check('«Стоп» на прежнем месте после анализа', same(s0.stop, s1.stop), JSON.stringify({ was: s0.stop, now: s1.stop }));

  // 3) анализ и старт: во время работы кнопка доступна и реально останавливает
  await ev(`window.postMessage({__sca:'sca-cfg', set:{autoNext:false, moveDelay:1500}}, '*')`);
  await sleep(150);

  await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="toggle"]').click()`);
  await sleep(600);
  const s3 = await ev(MEASURE);
  check('во время работы «Стоп» доступна', s3.stopDisabled === false, `toggle="${s3.toggleText}"`);
  check('«Стоп» на прежнем месте во время работы', same(s0.stop, s3.stop), JSON.stringify({ was: s0.stop, now: s3.stop }));

  await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="stop"]').click()`);
  await sleep(600);
  const s4 = await ev(MEASURE);
  check('кнопка «Стоп» останавливает', /Авторешение/.test(s4.toggleText), `кнопка: "${s4.toggleText}", статус: "${s4.status}"`);
  check('после остановки «Стоп» снова неактивна', s4.stopDisabled === true);
  check('панель не изменила размер после остановки', same(s0.panel, s4.panel), `${s0.panel.h} -> ${s4.panel.h}`);
  check('«Стоп» на прежнем месте после остановки', same(s0.stop, s4.stop));

  // 4) свёрнутая панель: шапка с «Стоп» остаётся на виду
  await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="collapse"]').click()`);
  await sleep(300);
  const s5 = await ev(MEASURE);
  check('в свёрнутой панели «Стоп» видна',
    s5.collapsed === true && s5.stop.w > 20 && s5.stop.x >= s5.panel.x && s5.stop.y >= s5.panel.y - 0.5 && s5.inViewport,
    `collapsed=${s5.collapsed}, ${s5.stop.w}x${s5.stop.h}, inViewport=${s5.inViewport}`);
  await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="collapse"]').click()`);
  await sleep(200);

  // 5) Esc останавливает (аварийная кнопка)
  await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="toggle"]').click()`);
  await sleep(500);
  const runningBefore = await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="toggle"]').textContent`);
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))`);
  await sleep(600);
  const s6 = await ev(MEASURE);
  check('Esc останавливает авторешение', /Авторешение/.test(s6.toggleText), `было: "${runningBefore}", стало: "${s6.toggleText}"`);

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ROOT, 'test', 'screenshot-panel.png'), Buffer.from(shot.data, 'base64'));
  console.log('screenshot: test/screenshot-panel.png');

  cdp.close(); browser.close();
} catch (e) {
  console.error('TEST ERROR:', e.message, stderr.split('\n').slice(-5).join('\n'));
} finally {
  try { chrome.kill('SIGKILL'); } catch {}
  await sleep(300);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} проверок пройдено`);
  process.exit(failed ? 1 : 0);
}
