// Тест устойчивости: имитируем гонку, из-за которой цикл раньше умирал молча —
// сайт «переключает вопрос» в тот момент, когда расширение уже собралось ходить
// по старой позиции (мост отвечает stale-position).
// Запуск: node test/e2e-control-race.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9350;
const MOCK_PORT = 8443;
const PROFILE = path.join(ROOT, 'test', 'profile_race');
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

const server = spawn(process.execPath, [path.join(ROOT, 'test', 'mock', 'server.mjs')], { stdio: ['ignore', 'pipe', 'pipe'] });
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
  '--window-size=1500,1000',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = ''; chrome.stderr.on('data', (d) => { stderr += d.toString(); });

try {
  for (let i = 0; i < 50 && !/mock server on/.test(srvOut); i++) await sleep(200);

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
  const cdp = await client(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  const ev = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'exc');
    return r.result.value;
  };

  for (let i = 0; i < 50; i++) {
    if (await ev(`!!window.__MOCK__ && !!document.querySelector('#dirty .cg-board') && !!document.getElementById('sca-host')`)) break;
    await sleep(400);
  }

  const bc = (op, args) => `(async function(){
    const id='t'+Math.random().toString(36).slice(2);
    const p=new Promise(res=>{ const h=(e)=>{ if(e.data&&e.data.__sca==='sca-content'&&e.data.id===id){window.removeEventListener('message',h);res(e.data);} }; window.addEventListener('message',h); });
    window.postMessage({__sca:'sca-bridge', id, op:'${op}', args:${JSON.stringify(args || {})}}, '*');
    const r = await Promise.race([p, new Promise(r=>setTimeout(()=>r({timeout:true}),5000))]);
    return r;
  })()`;

  // Для теста гонки включаем движок в КР: тогда между чтением позиции и ходом
  // есть окно ~200 мс анализа, в которое мы и «переключаем вопрос».
  await ev(`window.postMessage({__sca:'sca-cfg', set:{controlUseEngine:true}}, '*')`);
  await sleep(200);

  // старт
  await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="start-exam"]').click()`);

  // --- инъекции: «переключаем вопрос» ровно в момент, когда расширение уже
  // прочитало позицию и считает анализ (значит expectFen устареет) ---
  const injected = [];
  const plan = [1];
  const done = new Set();
  const t0 = Date.now();

  let solved = false;
  let stats = null;
  for (let i = 0; i < 1200; i++) {
    await sleep(30);
    const probe = (await ev(bc('state', {}))).data;
    if (!probe || !probe.control) continue;
    if (probe.solved) { solved = true; break; }

    const idx = probe.control.index | 0;
    const status = await ev(`document.getElementById('sca-host').shadowRoot.querySelector('.status').textContent`);

    if (plan.includes(idx) && !done.has(idx) && /анализ/.test(status)) {
      done.add(idx);
      const r = await ev(`window.__MOCK__.forceSwitch()`);
      injected.push({ at: idx, status, result: r });
      console.log('  инъекция на вопросе', idx + 1, `(статус «${status}»)`, '->', JSON.stringify(r));
    }

    stats = await ev(`window.__mockStats()`);
    if (stats && stats.stage === 'success') { solved = true; break; }
  }

  stats = await ev(`window.__mockStats()`);

  // цикл может заметить финал на следующей итерации — ждём, пока панель обновится
  let panel = null;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    panel = await ev(`(function(){
      const s=document.getElementById('sca-host').shadowRoot;
      return {status:(s.querySelector('.status')||{}).textContent,
              banner:(s.querySelector('.banner')||{}).textContent,
              running:(s.querySelector('[data-act="toggle"]')||{}).textContent,
              log:[...s.querySelectorAll('.log div')].map(d=>d.textContent)};
    })()`);
    if (panel && /Авторешение/.test(panel.running)) break;
  }

  console.log('\nинъекции:', JSON.stringify(injected));
  console.log('статистика мока:', JSON.stringify(stats));
  console.log('панель:', JSON.stringify(panel, null, 2));

  check('инъекция гонки сработала', injected.length >= 1, JSON.stringify(injected));
  check(
    'мост ответил stale-position, шаг не упал',
    /позиция уже сменилась/.test(panel.log.join(' ')),
    panel.log.join(' | '),
  );
  check('автопрохождение доехало до конца', !!stats && stats.stage === 'success', JSON.stringify(stats));
  check('панель не зависла: цикл сам завершился', /Авторешение/.test(panel.running), panel.running);
  check('панель сообщила финал', /пройдена|не пройдена/.test(panel.status + ' ' + panel.banner),
    panel.status + ' / ' + panel.banner);
  check('после сбоя нет отклонённых ходов', !!stats && stats.wrong === 0, stats ? String(stats.wrong) : '');
  console.log('время:', Date.now() - t0, 'мс');

  const errs = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown')
    .map((e) => e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text)
    .filter((x) => x && !/play\(\)|AbortError/i.test(x));
  check('нет исключений', errs.length === 0, errs[0] ? String(errs[0]).split('\n')[0] : '');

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
