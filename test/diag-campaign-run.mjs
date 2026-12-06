// Трассировка кампании: что происходит на каждом шаге (для отладки движка).
// Запуск: node test/diag-campaign-run.mjs [секунды]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9356;
const LIMIT_SEC = parseInt(process.argv[2] || '45', 10);
const PROFILE = path.join(ROOT, 'test', 'profile_campaign_run');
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
    return await Promise.race([p, new Promise(function(r){ setTimeout(function(){ r({timeout:true}); }, 4000); })]);
  })()`;
}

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

  const campaign = {
    v: 1, active: true, startedAt: Date.now(),
    options: { levelsMode: 'count', levelsCount: 1, solveControls: false, resolveNotPerfect: true, tempo: 'fast', maxPuzzlesPerLesson: 2 },
    queue: [{ courseId: '90', title: 'Связка' }],
    cursor: { courseIdx: 0, levelIdx: 0, lessonIdx: 0, phase: 'course' },
    stats: { coursesDone: 0, lessonsDone: 0, puzzlesSolved: 0, errors: 0 },
    state: { doneLessons: {}, totals: {}, ids: {}, controls: {}, perLesson: {} },
    lastActions: [], log: [],
  };
  await ev(campCall('setCampaign', [campaign]));
  await ev(`location.assign('/course/90')`);
  await sleep(1200);

  const t0 = Date.now();
  let lastPath = '';
  let lastActionCount = -1;
  while (Date.now() - t0 < LIMIT_SEC * 1000) {
    await sleep(500);
    let path_ = '';
    try { path_ = await ev(`location.pathname`); } catch (e) { continue; }
    if (path_ !== lastPath) {
      lastPath = path_;
      console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${path_}`);
    }

    const c = await ev(campCall('getCampaign')).catch(() => null);
    const acts = (c && c.ok && c.data && c.data.lastActions) || [];
    if (acts.length !== lastActionCount) {
      lastActionCount = acts.length;
      const fresh = acts.slice(-3);
      for (const a of fresh) console.log(`    · ${a.msg}`);
    }
    // лог панели солвера
    const panelLog = await ev(`(function(){
      const h=document.getElementById('sca-host');
      if(!h||!h.shadowRoot) return [];
      return [...h.shadowRoot.querySelectorAll('.log div')].slice(0,3).map(d=>d.textContent);
    })()`).catch(() => []);
    if (panelLog && panelLog.length) console.log('    [солвер] ' + panelLog.join(' | '));
  }

  const fin = await ev(campCall('getCampaign')).catch(() => null);
  console.log('\n=== итог ===');
  console.log(JSON.stringify(fin && fin.data && { stats: fin.data.stats, options: fin.data.options, active: fin.data.active }, null, 2));
  cdp.close(); browser.close();
} catch (e) {
  console.error('ERR', e.message);
} finally {
  try { chrome.kill('SIGKILL'); } catch {}
  await sleep(300);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
  process.exit(0);
}
