// E2E на НАСТОЯЩЕМ приложении КР (control.min.js) с заглушённой сетью: 8 вопросов.
// Проверяем, что автопрохождение не встаёт на 4-5 вопросе.
// Запуск: node test/e2e-real-control.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9348;
const MOCK_PORT = 8444;
const PROFILE = path.join(ROOT, 'test', 'profile_real');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}

const BUNDLE = path.join(ROOT, 'КР_files', 'c.min.js');
if (!fs.existsSync(BUNDLE) || !fs.existsSync(path.join(ROOT, 'КР.html'))) {
  console.log('SKIP: нужна сохранённая копия страницы КР (КР.html и КР_files/)');
  process.exit(0);
}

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

const server = spawn(process.execPath, [path.join(ROOT, 'test', 'mock', 'real-server.mjs')], { stdio: ['ignore', 'pipe', 'pipe'] });
let srvOut = '';
server.stdout.on('data', (d) => { srvOut += d.toString(); });
server.stderr.on('data', (d) => { srvOut += d.toString(); });

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  '--enable-unsafe-extension-debugging',
  `--host-resolver-rules=MAP stepchess.ru 127.0.0.1:${MOCK_PORT}`,
  '--ignore-certificate-errors',
  '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  '--autoplay-policy=no-user-gesture-required',
  '--window-size=1500,1000',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = ''; chrome.stderr.on('data', (d) => { stderr += d.toString(); });

try {
  for (let i = 0; i < 50 && !/real-app mock server/.test(srvOut); i++) await sleep(200);

  const version = await json(`http://127.0.0.1:${PORT}/json/version`);
  const browser = await client(version.webSocketDebuggerUrl);
  await browser.send('Extensions.loadUnpacked', { path: ROOT });
  await browser.send('Target.createTarget', { url: 'https://stepchess.ru/course/90/task/509/control' });

  let page = null;
  for (let i = 0; i < 60; i++) {
    const list = await json(`http://127.0.0.1:${PORT}/json/list`);
    page = list.find((x) => x.type === 'page' && x.url.includes('stepchess.ru'));
    if (page) break;
    await sleep(500);
  }
  if (!page) throw new Error('page not found');

  const cdp = await client(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  const ev = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'exc');
    return r.result.value;
  };

  // настоящее приложение должно поднять доску и окно «Начать»
  let ready = false;
  for (let i = 0; i < 60; i++) {
    ready = await ev(`!!document.querySelector('#dirty .cg-board') && !!document.querySelector('.exam-overlay-card .btn')`);
    if (ready) break;
    await sleep(400);
  }
  check('приложение КР поднялось (настоящий control.min.js)', ready);

  const bc = (op, args) => `(async function(){
    const id='t'+Math.random().toString(36).slice(2);
    const p=new Promise(res=>{ const h=(e)=>{ if(e.data&&e.data.__sca==='sca-content'&&e.data.id===id){window.removeEventListener('message',h);res(e.data);} }; window.addEventListener('message',h); });
    window.postMessage({__sca:'sca-bridge', id, op:'${op}', args:${JSON.stringify(args || {})}}, '*');
    const r = await Promise.race([p, new Promise(r=>setTimeout(()=>r({timeout:true}),5000))]);
    return r;
  })()`;

  let up = false;
  for (let i = 0; i < 50; i++) { up = await ev(`!!document.getElementById('sca-host')`); if (up) break; await sleep(400); }
  check('панель расширения на странице', up);

  const st0 = (await ev(bc('state', { withSolution: true }))).data;
  check('КР распознана и кнопка «Старт» найдена', !!st0.control && st0.control.canStart === true,
    JSON.stringify(st0.control && { stage: st0.control.stage, canStart: st0.control.canStart, total: st0.control.total }));

  // вопросы сайт грузит только после старта (POST /control/get) — стартуем и ждём их
  await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="start-exam"]').click()`);

  let total = 0;
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    const s = (await ev(bc('state', {}))).data;
    total = s && s.control ? s.control.total | 0 : 0;
    if (total > 0) break;
  }
  check('вопросы загрузились после старта', total === 8, 'total=' + total);
  const examTotal = total;

  const t0 = Date.now();
  let last = null;
  let lastIndex = -1;
  let lastChange = Date.now();
  let stalled = false;

  for (let i = 0; i < 600; i++) {
    await sleep(500);
    const s = (await ev(bc('state', { withSolution: true }))).data;
    if (!s) continue;
    last = s;
    const idx = s.control ? s.control.index | 0 : -1;
    if (idx !== lastIndex) {
      lastIndex = idx;
      lastChange = Date.now();
      const log = await ev(`[...document.querySelectorAll('.log div')].length`);
      void log;
    }
    if (s.solved) break;
    if (Date.now() - lastChange > 30000) { stalled = true; break; }
  }

  const panel = await ev(`(function(){
    const h=document.getElementById('sca-host'); if(!h||!h.shadowRoot) return null;
    const s=h.shadowRoot;
    return {status:(s.querySelector('.status')||{}).textContent,
            banner:(s.querySelector('.banner')||{}).textContent,
            running:(s.querySelector('[data-act="toggle"]')||{}).textContent,
            log:[...s.querySelectorAll('.log div')].map(d=>d.textContent)};
  })()`);

  console.log('\n--- состояние приложения ---');
  console.log(JSON.stringify(last && last.control, null, 2));
  console.log('puzzle_current_state:', last && last.puzzle && last.puzzle.current,
    '| checkCounter:', last && last.puzzle && last.puzzle.checkCounter,
    '| fen:', last && last.fen);
  console.log('\n--- панель ---');
  console.log(JSON.stringify(panel, null, 2));

  check('автопрохождение дошло до конца (8/8)', !!last && last.solved && last.control && last.control.correct === examTotal,
    last && last.control ? `correct=${last.control.correct}/${examTotal}, errors=${last.control.errors}, stage=${last.control.stage}` : 'нет данных');
  check('без ошибок', !!last && last.control && last.control.errors === 0,
    last && last.control ? String(last.control.errors) : '');
  check('цикл не встал на середине', !stalled, stalled ? 'нет прогресса 30s' : `за ${Date.now() - t0} мс`);

  const errs = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown')
    .map((e) => e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text)
    // в моке нет mp3 (звуки сайта) — это не ошибка расширения
    .filter((x) => x && !/play\(\)|AbortError|NotSupportedError|no supported sources/i.test(x));
  console.log('\nисключения страницы (без аудио):', errs.length);
  errs.slice(0, 6).forEach((e) => console.log('  ', String(e).split('\n')[0]));
  check('нет исключений в приложении', errs.length === 0, errs.length ? String(errs[0]).split('\n')[0] : '');

  // цикл фиксирует финал на следующей итерации — дождёмся статуса панели
  let panelFinal = null;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    panelFinal = await ev(`(function(){
      const s=document.getElementById('sca-host').shadowRoot;
      return {status:(s.querySelector('.status')||{}).textContent,
              banner:(s.querySelector('.banner')||{}).textContent,
              running:(s.querySelector('[data-act="toggle"]')||{}).textContent};
    })()`);
    if (panelFinal && /Авторешение/.test(panelFinal.running)) break;
  }
  check('панель показала финал КР', !!panelFinal && /пройдена/.test(panelFinal.status + ' ' + panelFinal.banner),
    panelFinal ? panelFinal.status + ' / ' + panelFinal.banner : '');

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ROOT, 'test', 'screenshot-real-control.png'), Buffer.from(shot.data, 'base64'));
  console.log('screenshot: test/screenshot-real-control.png');

  cdp.close(); browser.close();
} catch (e) {
  console.error('TEST ERROR:', e.message);
  if (stderr) console.error(stderr.split('\n').slice(-6).join('\n'));
  if (srvOut) console.error('server:', srvOut.slice(-300));
} finally {
  try { chrome.kill('SIGKILL'); } catch {}
  try { server.kill('SIGKILL'); } catch {}
  await sleep(300);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} проверок пройдено`);
  process.exit(failed ? 1 : 0);
}
