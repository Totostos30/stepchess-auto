// E2E кампании: курс 90, 1 уровень, без контрольных, лимит 2 пазла на урок.
// Проверяем: переходы курс -> урок -> пазлы -> назад, запись звёзд, закрытие урока
// по лимиту, завершение кампании, отсутствие сбоев.
// Запуск: node test/e2e-campaign.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9355;
const PROFILE = path.join(ROOT, 'test', 'profile_campaign_e2e');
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
let stderr = '';
chrome.stderr.on('data', (d) => { stderr += d.toString(); });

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
  if (!page) throw new Error('нет таргета');
  const cdp = await client(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');

  const ev = async (expr, tries = 8) => {
    for (let a = 0; a < tries; a++) {
      try {
        const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'exc');
        return r.result.value;
      } catch (e) {
        if (a === tries - 1) throw e;
        await sleep(500);
      }
    }
  };

  // ждём extension API
  let apiOk = false;
  for (let i = 0; i < 40; i++) {
    const r = await ev(campCall('pageKind')).catch(() => null);
    if (r && r.ok) { apiOk = true; break; }
    await sleep(400);
  }
  check('campaign.js доступен на /tactic', apiOk);

  // готовим кампанию программно (UI проверен отдельным тестом)
  const campaign = {
    v: 1,
    active: true,
    startedAt: Date.now(),
    options: {
      levelsMode: 'count',
      levelsCount: 1,
      solveControls: false,
      resolveNotPerfect: true,
      tempo: 'fast',
      maxPuzzlesPerLesson: 2,
      stopOnControlFail: true,
    },
    queue: [{ courseId: '90', title: 'Связка' }],
    cursor: { courseIdx: 0, levelIdx: 0, lessonIdx: 0, phase: 'course' },
    stats: { coursesDone: 0, lessonsDone: 0, puzzlesSolved: 0, errors: 0 },
    state: { doneLessons: {}, totals: {}, ids: {}, controls: {}, perLesson: {} },
    lastActions: [],
    log: [],
  };
  const set = await ev(campCall('setCampaign', [campaign]));
  check('кампания сохранена', !!(set && set.ok), JSON.stringify(set && set.data));

  // стартуем: переходим на курс
  await ev(`location.assign('/course/90')`);
  await sleep(1500);

  const visited = [];
  let lastHref = '';
  let lastIndex = 0;
  const t0 = Date.now();
  let finished = false;
  let stats = null;
  let state = null;
  let actions = [];

  for (let i = 0; i < 240; i++) {
    await sleep(700);
    let href = '';
    try { href = await ev(`location.pathname`); } catch (e) { continue; }
    if (href && href !== lastHref) {
      lastHref = href;
      visited.push(href);
      console.log('  → ' + href + '  (+' + Math.round((Date.now() - t0) / 1000) + 's)');
    }

    const c = await ev(campCall('getCampaign')).catch(() => null);
    if (c && c.ok && c.data) {
      stats = c.data.stats || stats;
      state = c.data.state || state;
      actions = c.data.lastActions || [];
      if (!c.data.active && c.data.finishedAt) { finished = true; break; }
    }
    const idx = await ev(campCall('getIndex')).catch(() => null);
    if (idx && idx.ok) {
      lastIndex = Object.keys(idx.data || {}).reduce((a, k) => a + Object.keys(idx.data[k] || {}).length, 0);
    }
  }

  const elapsed = Math.round((Date.now() - t0) / 1000);
  console.log('\nпосещено (' + visited.length + '):');
  visited.forEach((v) => console.log('   ' + v));
  console.log('\nстат:', JSON.stringify(stats));
  console.log('в индексе пазлов:', lastIndex, '| время:', elapsed, 's');
  console.log('последние действия:');
  actions.slice(-12).forEach((a) => console.log('   ' + a.msg));

  check('кампания дошла до конца', finished, 'finished=' + finished + ', ' + elapsed + 's');
  check('посетила курс и уроки', visited.some((v) => v === '/course/90') && visited.some((v) => /\/task\/\d+/.test(v)),
    visited.join(' | '));
  check('открывала разные уроки', new Set(visited.filter((v) => /\/task\/\d+$/.test(v))).size >= 2,
    'уроков: ' + new Set(visited.filter((v) => /\/task\/\d+$/.test(v))).size);
  check('пазлы решены и записаны', lastIndex >= 4, 'в индексе: ' + lastIndex);
  check('без сбоев', !stats || (stats.errors | 0) === 0, stats ? String(stats.errors) : '');
  check('в логе есть закрытие темы/лимит', actions.some((a) => /закрыт|лимит|тема/.test(a.msg)),
    actions.slice(-3).map((a) => a.msg).join(' | '));

  cdp.close(); browser.close();
} catch (e) {
  console.error('TEST ERROR:', e.message);
  if (stderr) console.error(stderr.split('\n').slice(-5).join('\n'));
} finally {
  try { chrome.kill('SIGKILL'); } catch {}
  await sleep(300);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} проверок пройдено`);
  process.exit(failed ? 1 : 0);
}
