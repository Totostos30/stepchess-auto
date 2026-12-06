// Проверка парсеров кампании на живых страницах: /tactic, курс, урок.
// Запуск: node test/diag-campaign.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9354;
const PROFILE = path.join(ROOT, 'test', 'profile_campaign');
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

// вызов API кампании из MAIN world через postMessage-мост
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

  const open = async (url) => {
    await browser.send('Target.createTarget', { url });
    let page = null;
    for (let i = 0; i < 60; i++) {
      const list = await json(`http://127.0.0.1:${PORT}/json/list`);
      page = list.find((x) => x.type === 'page' && x.url.startsWith(url));
      if (page) break;
      await sleep(400);
    }
    if (!page) throw new Error('нет таргета для ' + url);
    const cdp = await client(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    // страница может перезагружаться/редиректить — переживаем смену контекста
    const ev = async (expr) => {
      let lastErr = null;
      for (let a = 0; a < 6; a++) {
        try {
          const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'exc');
          return r.result.value;
        } catch (e) {
          lastErr = e;
          if (!/context|destroyed|Cannot find/i.test(String(e.message))) throw e;
          await sleep(700);
        }
      }
      throw lastErr;
    };
    // ждём загрузку
    for (let i = 0; i < 40; i++) {
      try { if ((await ev('document.readyState')) === 'complete') break; } catch (e) {}
      await sleep(300);
    }
    return { cdp, ev };
  };

  // ---------------------------------------------------------------- /tactic
  const tac = await open('https://stepchess.ru/tactic');
  let ready = null;
  for (let i = 0; i < 40; i++) {
    ready = await tac.ev(campCall('pageKind'));
    if (ready && ready.ok) break;
    await sleep(400);
  }
  check('/tactic: campaign.js на странице', !!ready && ready.ok === true, JSON.stringify(ready));

  const list = await tac.ev(campCall('parseCourseList'));
  const courses = (list && list.data) || [];
  check('/tactic: список курсов', courses.length > 5,
    courses.length + ' курсов; первые: ' + courses.slice(0, 3).map((c) => c.title).join(' | '));
  console.log('  ids: ' + courses.map((c) => c.id).join(','));

  const launcher = await tac.ev(`(function(){
    const h=document.getElementById('sca-campaign');
    if(!h||!h.shadowRoot) return null;
    const s=h.shadowRoot;
    return { boxes:[...s.querySelectorAll('[data-list] input')].length,
             hasStart: !!s.querySelector('[data-start]'),
             levelVal: (s.querySelector('[data-levels]')||{}).value,
             tempo: (s.querySelector('[data-tempo]')||{}).value };
  })()`);
  check('/tactic: окно запуска с галочками', !!launcher && launcher.hasStart && launcher.boxes > 5, JSON.stringify(launcher));
  tac.cdp.close();

  // ------------------------------------------------------------ /course/90
  const crs = await open('https://stepchess.ru/course/90');
  let sylRes = null;
  for (let i = 0; i < 40; i++) {
    sylRes = await crs.ev(campCall('parseSyllabus'));
    if (sylRes && sylRes.ok) break;
    await sleep(400);
  }
  const syl = (sylRes && sylRes.data) || [];
  const lessons = syl.reduce((a, l) => a + l.lessons.length, 0);
  check('/course/90: уровни и уроки', syl.length >= 2 && lessons >= 5, `уровней: ${syl.length}, уроков: ${lessons}`);
  syl.forEach((l) => console.log('  [' + l.title + '] ' + l.lessons.map((x) => (x.isControl ? 'КР' : '') + x.num + ' ' + x.title.slice(0, 20)).join(' | ')));
  crs.cdp.close();

  // ------------------------------------------------- /course/90/task/510
  const tsk = await open('https://stepchess.ru/course/90/task/510');
  let puzRes = null;
  for (let i = 0; i < 40; i++) {
    puzRes = await tsk.ev(campCall('parsePuzzles'));
    const n = (puzRes && puzRes.data) ? puzRes.data.length : 0;
    if (n > 5) break;
    await sleep(400);
  }
  const puz = (puzRes && puzRes.data) || [];
  check('/course/90/task/510: пазлы темы', puz.length > 5,
    puz.length + ' пазлов; первый: ' + JSON.stringify(puz[0]));
  tsk.cdp.close();

  browser.close();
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
