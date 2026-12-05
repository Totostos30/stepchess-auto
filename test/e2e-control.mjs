// E2E контрольной работы на локальном моке (живой сайт требует авторизацию).
// Chrome мапит stepchess.ru -> 127.0.0.1:8443, поэтому content scripts работают как на сайте.
// Запуск: node test/e2e-control.mjs [--hide]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9346;
const MOCK_PORT = 8443;
const HIDE = process.argv.includes('--hide');
const PROFILE = path.join(ROOT, 'test', 'profile_control');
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

// бандл сайта (chess.js + chessground) не лежит в репозитории — нужен из локальной копии КР
const BUNDLE = path.join(ROOT, 'КР_files', 'c.min.js');
if (!fs.existsSync(BUNDLE)) {
  console.log('SKIP: нет ' + BUNDLE);
  console.log('Для запуска теста КР положите сохранённую копию страницы КР рядом с проектом');
  console.log('(файл КР_files/c.min.js из неё).');
  process.exit(0);
}

const server = spawn(process.execPath, [path.join(ROOT, 'test', 'mock', 'server.mjs')], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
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
  // ждём сервер
  for (let i = 0; i < 40 && !/mock server on/.test(srvOut); i++) await sleep(200);

  const version = await json(`http://127.0.0.1:${PORT}/json/version`);
  const browser = await client(version.webSocketDebuggerUrl);
  await browser.send('Extensions.loadUnpacked', { path: ROOT });

  const url = 'https://stepchess.ru/course/90/task/509/control' + (HIDE ? '?hide=1' : '');
  await browser.send('Target.createTarget', { url });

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

  // страница и доска поднялись
  let ready = false;
  for (let i = 0; i < 50; i++) {
    ready = await ev(`!!document.querySelector('#dirty .cg-board') && !!window.__MOCK__`);
    if (ready) break;
    await sleep(400);
  }
  check('мок-страница КР загрузилась', ready);

  // панель расширения
  let up = false;
  for (let i = 0; i < 50; i++) { up = await ev(`!!document.getElementById('sca-host')`); if (up) break; await sleep(400); }
  check('панель появилась на странице КР', up);

  const bc = (op, args) => `(async function(){
    const id='t'+Math.random().toString(36).slice(2);
    const p=new Promise(res=>{ const h=(e)=>{ if(e.data&&e.data.__sca==='sca-content'&&e.data.id===id){window.removeEventListener('message',h);res(e.data);} }; window.addEventListener('message',h); });
    window.postMessage({__sca:'sca-bridge', id, op:'${op}', args:${JSON.stringify(args || {})}}, '*');
    const r = await Promise.race([p, new Promise(r=>setTimeout(()=>r({timeout:true}),5000))]);
    return r;
  })()`;

  const st = (await ev(bc('state', { withSolution: true }))).data;
  check('режим КР распознан', !!st.control, JSON.stringify({
    control: !!st.control, stage: st.control && st.control.stage,
    total: st.control && st.control.total, notStarted: st.control && st.control.notStarted,
  }));
  check('FEN и наш цвет', !!st.fen && (st.ourColor === 'w' || st.ourColor === 'b'), `${st.fen} · ${st.ourColor}`);

  // кнопки панели в режиме КР
  const buttons = await ev(`(function(){
    const s=document.getElementById('sca-host').shadowRoot;
    return { next: s.querySelector('[data-act="next"]').hidden,
             exam: s.querySelector('[data-act="start-exam"]').hidden,
             examDisabled: s.querySelector('[data-act="start-exam"]').disabled,
             banner: s.querySelector('.banner').textContent };
  })()`);
  check('в КР вместо «Далее» кнопка «Старт КР»', buttons.next === true && buttons.exam === false && buttons.examDisabled === false,
    JSON.stringify(buttons));

  if (HIDE) {
    // ---- строгий режим: без читаемого решения не ходим ----
    await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="start-exam"]').click()`);
    await sleep(800);
    await ev(`window.postMessage({__sca:'sca-cfg', set:{strictControl:true}}, '*')`);
    await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="toggle"]').click()`);
    await sleep(3500);
    const stats = await ev(`window.__mockStats()`);
    const panel = await ev(`(function(){
      const s=document.getElementById('sca-host').shadowRoot;
      return {status:(s.querySelector('.status')||{}).textContent,
              log:[...s.querySelectorAll('.log div')].map(d=>d.textContent)};
    })()`);
    console.log('\nстатус:', panel.status);
    console.log('лог:', JSON.stringify(panel.log, null, 2));
    check('в КР не отправлен ни один рискованный ход', stats.moves === 0 && stats.wrong === 0, JSON.stringify(stats));
    check('расширение сообщило об отказе', /КР/.test(panel.status + panel.log.join(' ')), panel.status);
  } else {
    // ---- полный проход контрольной ----
    // 1) пока не начата — авторешение не стартует
    await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="toggle"]').click()`);
    await sleep(1200);
    const notStarted = await ev(`(function(){
      const s=document.getElementById('sca-host').shadowRoot;
      return {status:(s.querySelector('.status')||{}).textContent,
              toggle:s.querySelector('[data-act="toggle"]').textContent};
    })()`);
    check('пока КР не начата — ходов нет', /Авторешение/.test(notStarted.toggle), JSON.stringify(notStarted));

    // 2) жмём «Старт КР» -> поехали
    const t0 = Date.now();
    await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="start-exam"]').click()`);
    await sleep(700);

    const st2 = (await ev(bc('state', { withSolution: true }))).data;
    check('после старта решение вопроса читается', Array.isArray(st2.solution) && st2.solution.length > 0,
      JSON.stringify({ question: st2.control && st2.control.index, solution: st2.solution, movesType: st2.control && st2.control.movesType }));

    let done = false;
    let stats = null;
    for (let i = 0; i < 200; i++) {
      await sleep(400);
      stats = await ev(`window.__mockStats()`);
      if (stats && stats.stage === 'success') { done = true; break; }
    }
    check('КР пройдена до конца', done, JSON.stringify(stats) + ` · ${Date.now() - t0} мс`);
    check('все вопросы решены без ошибок', stats.correct === 3 && stats.errors === 0,
      `верно=${stats.correct}, ошибок=${stats.errors}`);

    // расширение фиксирует финал не мгновенно (опрос + отрисовка) — подождём статус
    let panel = null;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      panel = await ev(`(function(){
        const s=document.getElementById('sca-host').shadowRoot;
        return {status:(s.querySelector('.status')||{}).textContent,
                banner:(s.querySelector('.banner')||{}).textContent,
                pv:[...(s.querySelectorAll('.pv ol li'))].map(li=>li.textContent.trim()),
                log:[...s.querySelectorAll('.log div')].map(d=>d.textContent)};
      })()`);
      if (panel && /КР пройдена/.test(panel.status + ' ' + panel.banner)) break;
    }

    const log = await ev(`window.__MOCKLOG`);
    const moves = log.filter((x) => x.what === 'move');
    console.log('\nходы:', JSON.stringify(moves.map((m) => `${m.from}${m.to}${m.ok ? ' OK' : ' FAIL'}`)));
    check('ни одного отклонённого хода', moves.every((m) => m.ok), moves.filter((m) => !m.ok).length + ' отклонено');

    console.log('\nпанель:', JSON.stringify(panel, null, 2));
    check('панель сообщает об успехе', /КР пройдена/.test(panel.status + ' ' + panel.banner), panel.status);

    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(ROOT, 'test', 'screenshot-control.png'), Buffer.from(shot.data, 'base64'));
    console.log('screenshot: test/screenshot-control.png');
  }

  const errs = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown')
    .map((e) => e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text)
    .filter((x) => x && !/play\(\)/.test(x));
  if (errs.length) { console.log('\nexceptions:'); errs.slice(0, 5).forEach((e) => console.log('  ', String(e).split('\n')[0])); }

  cdp.close(); browser.close();
} catch (e) {
  console.error('TEST ERROR:', e.message);
  if (stderr) console.error(stderr.split('\n').slice(-8).join('\n'));
  if (srvOut) console.error('server:', srvOut.slice(-400));
} finally {
  try { chrome.kill('SIGKILL'); } catch {}
  try { server.kill('SIGKILL'); } catch {}
  await sleep(300);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} проверок пройдено`);
  process.exit(failed ? 1 : 0);
}
