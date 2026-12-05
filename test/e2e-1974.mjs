// E2E: задача 1974 (играем чёрными, доска перевёрнута).
// Проверяем: ориентацию мини-доски, решение без ошибок, появление «Далее».
// Запуск: node test/e2e-1974.mjs [url]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9344;
const URL_ = process.argv[2] || 'https://stepchess.ru/course/90/task/510/puzzle/1974';
const PROFILE = path.join(ROOT, 'test', 'profile_1974');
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

  const bc = (op, args) => `(async function(){
    const id='t'+Math.random().toString(36).slice(2);
    const p=new Promise(res=>{ const h=(e)=>{ if(e.data&&e.data.__sca==='sca-content'&&e.data.id===id){window.removeEventListener('message',h);res(e.data);} }; window.addEventListener('message',h); });
    window.postMessage({__sca:'sca-bridge', id, op:'${op}', args:${JSON.stringify(args || {})}}, '*');
    const r = await Promise.race([p, new Promise(r=>setTimeout(()=>r({timeout:true}),5000))]);
    return r;
  })()`;

  const st = (await ev(bc('state', { withSolution: true }))).data;
  check('играем чёрными, доска перевёрнута', st.ourColor === 'b' && st.orientation === 'black',
    `ourColor=${st.ourColor}, orientation=${st.orientation}`);

  // --- мини-доска: проверяем, что каждая фигура нарисована на своей клетке ---
  await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="analyze"]').click()`);
  for (let i = 0; i < 120; i++) {
    await sleep(300);
    const s = await ev(`document.getElementById('sca-host').shadowRoot.querySelector('.status').textContent`);
    if (/анализ готов/.test(s)) break;
  }

  const mini = await ev(`(function(){
    const s=document.getElementById('sca-host').shadowRoot;
    const b=s.querySelector('.board');
    const rect=b.getBoundingClientRect(); const size=rect.width/8;
    const cells=[...b.querySelectorAll('.sq')];
    const grid={};
    cells.forEach(c=>{
      const g=c.querySelector('.g'); if(!g||!g.textContent) return;
      const r=c.getBoundingClientRect();
      grid[Math.round((r.top-rect.top)/size)+','+Math.round((r.left-rect.left)/size)]=g.textContent;
    });
    const hl=[...b.querySelectorAll('.sq')].map(c=>c.classList.contains('hl')||c.classList.contains('hl-dest')?
      (Math.round((c.getBoundingClientRect().top-rect.top)/size)+','+Math.round((c.getBoundingClientRect().left-rect.left)/size)):null).filter(Boolean);
    return {orient:b.dataset.orient, fen:b.dataset.fen, grid, hl};
  })()`);

  check('мини-доска перевёрнута как на сайте', mini.orient === 'black', 'data-orient=' + mini.orient);

  // FEN -> алгебраические клетки
  const fenGrid = {};
  mini.fen.split(' ')[0].split('/').forEach((row, i) => {
    let col = 0;
    for (const ch of row) {
      if (/[1-8]/.test(ch)) { col += +ch; continue; }
      fenGrid['abcdefgh'[col] + (8 - i)] = ch;
      col++;
    }
  });

  const isWhite = mini.orient !== 'black';
  let bad = [];
  for (const [rc, glyph] of Object.entries(mini.grid)) {
    const [row, col] = rc.split(',').map(Number);
    const file = isWhite ? col : 7 - col;
    const rank = isWhite ? 8 - row : row + 1;
    const sq = 'abcdefgh'[file] + rank;
    const want = fenGrid[sq];
    const map = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟', K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙' };
    const wantGlyph = want ? map[want] : '';
    if (wantGlyph !== glyph) bad.push(`${rc}=${sq} ждали ${want || '-'} (${wantGlyph}) нарисовали ${glyph}`);
  }
  check('все фигуры на своих клетках', bad.length === 0, bad.slice(0, 4).join(' | '));

  // подсветка хода должна попадать на клетки из линии движка
  const pvFirst = await ev(`document.getElementById('sca-host').shadowRoot.querySelector('.pv ol li')?.textContent||''`);
  check('подсветка есть', mini.hl.length === 2, 'клетки (row,col): ' + mini.hl.join(' '));

  // --- решаем и следим за количеством ошибок ---
  await ev(`window.postMessage({__sca:'sca-cfg', set:{trustSite:true, autoNext:false, apiMoves:true}}, '*')`);
  const t0 = Date.now();
  await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="toggle"]').click()`);

  let solved = false;
  let fin = null;
  for (let i = 0; i < 240; i++) {
    await sleep(400);
    fin = (await ev(bc('state', { withSolution: true }))).data;
    if (fin && fin.solved) { solved = true; break; }
  }
  check('задача решена', solved, `за ${Date.now() - t0} мс`);

  const countError = fin && fin.puzzle ? fin.puzzle.countError | 0 : -1;
  check('решена без ошибок (ход ферзём не отправлялся)', countError === 0, 'countError=' + countError);

  const panel = await ev(`(function(){
    const s=document.getElementById('sca-host').shadowRoot;
    return {status:(s.querySelector('.status')||{}).textContent,
            banner:(s.querySelector('.banner')||{}).textContent,
            log:[...s.querySelectorAll('.log div')].map(d=>d.textContent)};
  })()`);
  console.log('\nпанель:', JSON.stringify(panel, null, 2));

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ROOT, 'test', 'screenshot-1974.png'), Buffer.from(shot.data, 'base64'));
  console.log('screenshot: test/screenshot-1974.png');

  const errs = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown')
    .map((e) => e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text)
    .filter((x) => x && !/play\(\)/.test(x));
  if (errs.length) { console.log('exceptions:'); errs.slice(0, 4).forEach((e) => console.log('  ', String(e).split('\n')[0])); }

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
