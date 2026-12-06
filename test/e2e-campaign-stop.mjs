// Проверки: (1) остановка кампании с логом-репортом (HTML + последние действия),
// (2) режимы задержек между ходами.
// Запуск: node test/e2e-campaign-stop.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9357;
const PROFILE = path.join(ROOT, 'test', 'profile_campaign_stop');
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
  const ev = async (expr, tries = 6) => {
    for (let a = 0; a < tries; a++) {
      try {
        const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'exc');
        return r.result.value;
      } catch (e) { if (a === tries - 1) throw e; await sleep(400); }
    }
  };
  for (let i = 0; i < 40; i++) { const r = await ev(campCall('pageKind')).catch(() => null); if (r && r.ok) break; await sleep(300); }

  // ---------- 1. режимы задержек ----------
  const sample = async (tempo) => {
    const out = [];
    for (let i = 0; i < 30; i++) {
      const r = await ev(campCall('moveDelayForTempo', [tempo]));
      if (r && r.ok) out.push(Math.round(r.data));
    }
    return out;
  };
  const fast = await sample('fast');
  const normal = await sample('normal');
  const human = await sample('human');
  const avg = (a) => Math.round(a.reduce((x, y) => x + y, 0) / (a.length || 1));
  const mm = (a) => [Math.min.apply(null, a), Math.max.apply(null, a)];
  check('темп fast: 0–250 мс', mm(fast)[1] <= 250 && mm(fast)[0] >= 0, JSON.stringify(mm(fast)) + ' avg ' + avg(fast));
  check('темп normal: 200–900 мс', mm(normal)[0] >= 200 && mm(normal)[1] <= 900, JSON.stringify(mm(normal)) + ' avg ' + avg(normal));
  check('темп human: 500–4200 мс и есть разброс', mm(human)[0] >= 500 && mm(human)[1] <= 4200 && mm(human)[1] - mm(human)[0] > 300,
    JSON.stringify(mm(human)) + ' avg ' + avg(human));
  check('задержки не одинаковые (рандом)', new Set(fast.concat(normal, human)).size > 10,
    'уникальных значений: ' + new Set(fast.concat(normal, human)).size);

  // ---------- 2. аварийная остановка с репортом ----------
  const campaign = {
    v: 1, active: true, startedAt: Date.now(),
    options: { levelsMode: 'count', levelsCount: 1, solveControls: false, tempo: 'fast' },
    queue: [{ courseId: '999999', title: 'Несуществующий курс' }],
    cursor: { courseIdx: 0, levelIdx: 0, lessonIdx: 0, phase: 'course' },
    stats: { coursesDone: 0, lessonsDone: 0, puzzlesSolved: 0, errors: 0 },
    state: { doneLessons: {}, totals: {}, ids: {}, controls: {}, perLesson: {} },
    lastActions: [], log: [],
  };
  await ev(campCall('setCampaign', [campaign]));
  await ev(`location.assign('/course/999999')`);
  await sleep(1500);

  let stopped = null;
  for (let i = 0; i < 40; i++) {
    await sleep(700);
    const c = await ev(campCall('getCampaign')).catch(() => null);
    if (c && c.ok && c.data && !c.data.active && c.data.finishedAt) { stopped = c.data; break; }
  }
  check('кампания остановилась на нераспознанной странице', !!stopped,
    stopped ? 'reason: ' + (stopped.stopReason || '') : 'не остановилась');

  const rep = await ev(campCall('getLastReport')).catch(() => null);
  const report = rep && rep.ok ? rep.data : null;
  check('репорт сохранён', !!report, report ? 'причина: ' + report.reason : 'нет репорта');
  check('в репорте есть HTML страницы', !!report && typeof report.pageHtml === 'string' && report.pageHtml.length > 500,
    report ? 'HTML: ' + report.pageHtml.length + ' символов' : '');
  check('в репорте есть последние действия', !!report && Array.isArray(report.lastActions) && report.lastActions.length > 0,
    report ? 'действий: ' + report.lastActions.length : '');
  check('в репорте есть URL и опции', !!report && !!report.url && !!report.options, report ? report.url : '');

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
