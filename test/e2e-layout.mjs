// Проверка вёрстки панели: размеры, мини-доска (совпадает ли с доской сайта), список ходов.
// Запуск: node test/e2e-layout.mjs [url]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9339;
const URL_ = process.argv[2] || 'https://stepchess.ru/course/90/task/510/puzzle/1955';
const PROFILE = path.join(ROOT, 'test', 'profile_layout');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} }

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
            setTimeout(() => { if (waits.has(id)) { waits.delete(id); rej(new Error('CDP timeout ' + method)); } }, timeout);
          });
        },
        close: () => ws.close(),
      });
    });
    ws.addEventListener('error', reject);
  });
}

async function fetchJson(url, tries = 80) {
  for (let i = 0; i < tries; i++) { try { const r = await fetch(url); if (r.ok) return r.json(); } catch {} await sleep(250); }
  throw new Error('no ' + url);
}

const results = [];
const check = (n, ok, info = '') => { results.push({ n, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? '  — ' + info : ''}`); };

async function main() {
  rmrf(PROFILE);
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=1500,1000', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = ''; chrome.stderr.on('data', (d) => { stderr += d.toString(); });

  try {
    const version = await fetchJson(`http://127.0.0.1:${PORT}/json/version`);
    const browser = await client(version.webSocketDebuggerUrl);
    await browser.send('Extensions.loadUnpacked', { path: ROOT });
    await browser.send('Target.createTarget', { url: URL_ });

    let page = null;
    for (let i = 0; i < 60; i++) {
      const list = await fetchJson(`http://127.0.0.1:${PORT}/json/list`);
      page = list.find((x) => x.type === 'page' && x.url.includes('stepchess.ru'));
      if (page) break;
      await sleep(500);
    }
    const cdp = await client(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    const ev = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'exception');
      return r.result.value;
    };

    let up = false;
    for (let i = 0; i < 50; i++) { up = await ev(`!!document.getElementById('sca-host')`); if (up) break; await sleep(400); }
    check('панель появилась', up);

    // запускаем анализ, чтобы появился список ходов
    await ev(`window.postMessage({__sca:'sca-cfg', set:{apiMoves:true, autoNext:false}}, '*')`);
    await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="analyze"]').click()`);
    for (let i = 0; i < 80; i++) {
      await sleep(300);
      const n = await ev(`document.getElementById('sca-host').shadowRoot.querySelectorAll('.pv ol li').length`);
      if (n >= 1 && (await ev(`document.getElementById('sca-host').shadowRoot.querySelector('.pv ol li')?.textContent||''`)).length) break;
    }

    const layout = await ev(`(function(){
      const h=document.getElementById('sca-host'); const s=h.shadowRoot;
      const panel=s.querySelector('.panel'), board=s.querySelector('.board');
      const rect=board.getBoundingClientRect();
      const cells=[...board.querySelectorAll('.sq')];
      const glyphs=cells.map(c=>{ const g=c.querySelector('.g'); return {t:g?g.textContent:'', cls:g?g.className:''}; });
      const cellRects=cells.map(c=>{ const r=c.getBoundingClientRect(); return {w:+r.width.toFixed(2), h:+r.height.toFixed(2), t:+r.top.toFixed(2), l:+r.left.toFixed(2)}; });
      const rowH=[...new Set(cellRects.map(r=>r.h))].sort((a,b)=>a-b);
      const colW=[...new Set(cellRects.map(r=>r.w))].sort((a,b)=>a-b);
      const rowTops=[...new Set(cellRects.map(r=>r.t))].length;
      const colLefts=[...new Set(cellRects.map(r=>r.l))].length;
      const pr=panel.getBoundingClientRect();
      const styles=[...s.querySelectorAll('button.b')].map(b=>({t:b.textContent.trim(), d:b.disabled,
        r:b.getBoundingClientRect()}));
      return {
        panel: {w:Math.round(pr.width), h:Math.round(pr.height), left:Math.round(pr.left), top:Math.round(pr.top),
                inViewport: pr.right<=innerWidth+1 && pr.bottom<=innerHeight+1},
        board: {w:Math.round(rect.width), h:Math.round(rect.height), cells:cells.length},
        cells: {rowHeights:rowH, colWidths:colW, distinctRowTops:rowTops, distinctColLefts:colLefts,
                minH:Math.min(...rowH), maxH:Math.max(...rowH)},
        pieces: glyphs.filter(g=>g.t).length,
        whitePieces: glyphs.filter(g=>g.cls.includes(' w')).length,
        blackPieces: glyphs.filter(g=>g.cls.includes(' b')).length,
        buttons: styles.map(b=>b.t),
        pv: [...s.querySelectorAll('.pv ol li')].map(li=>li.textContent.trim()),
        turn: (s.querySelector('[data-f="turn"]')||{}).textContent,
        evalText: (s.querySelector('[data-f="eval"]')||{}).textContent,
        depth: (s.querySelector('[data-f="depth"]')||{}).textContent,
        elapsed: (s.querySelector('[data-f="elapsed"]')||{}).textContent,
        log: [...s.querySelectorAll('.log div')].map(d=>d.textContent)
      };
    })()`);

    console.log('\n=== layout ===');
    console.log(JSON.stringify(layout, null, 2));

    check('размер панели', layout.panel.w > 250 && layout.panel.w < 400, `${layout.panel.w}x${layout.panel.h}`);
    check('панель целиком во вьюпорте', layout.panel.inViewport);
    check('мини-доска 8x8', layout.board.cells === 64, `${layout.board.w}x${layout.board.h}, клеток ${layout.board.cells}`);
    check(
      'все 8 рядов одинаковой высоты',
      layout.cells.distinctRowTops === 8 &&
        layout.cells.maxH - layout.cells.minH < 0.6 &&
        Math.abs(layout.cells.minH - layout.board.h / 8) < 0.8,
      `высоты: ${layout.cells.rowHeights.join(', ')} (нужно ≈ ${(layout.board.h / 8).toFixed(2)})`,
    );
    check(
      'все 8 колонок одинаковой ширины',
      layout.cells.distinctColLefts === 8 &&
        layout.cells.colWidths.length === 1 &&
        Math.abs(layout.cells.colWidths[0] - layout.board.w / 8) < 0.8,
      `ширины: ${layout.cells.colWidths.join(', ')} (нужно ≈ ${(layout.board.w / 8).toFixed(2)})`,
    );
    check('на мини-доске есть фигуры', layout.pieces > 0, `всего ${layout.pieces}`);
    check('список ходов заполнен', layout.pv.length >= 1, layout.pv[0] || '');

    // фигуры должны быть нарисованы по своей ориентации (важно для игры за чёрных)
    const gridCheck = await ev(`(function(){
      const s=document.getElementById('sca-host').shadowRoot;
      const b=s.querySelector('.board');
      const rect=b.getBoundingClientRect(); const size=rect.width/8;
      const fen=b.dataset.fen||''; const orient=b.dataset.orient==='black'?'black':'white';
      const map={k:'♚',q:'♛',r:'♜',b:'♝',n:'♞',p:'♟',K:'♔',Q:'♕',R:'♖',B:'♗',N:'♘',P:'♙'};
      const fenGrid={};
      fen.split(' ')[0].split('/').forEach((row,i)=>{ let col=0; for(const ch of row){ if(/[1-8]/.test(ch)){col+=+ch;continue;} fenGrid['abcdefgh'[col]+(8-i)]=ch; col++; } });
      const isWhite = orient!=='black';
      const bad=[];
      for(const c of b.querySelectorAll('.sq')){
        const g=c.querySelector('.g'); const r=c.getBoundingClientRect();
        const row=Math.round((r.top-rect.top)/size), col=Math.round((r.left-rect.left)/size);
        const file=isWhite?col:7-col, rank=isWhite?8-row:row+1;
        const sq='abcdefgh'[file]+rank;
        const want=fenGrid[sq]?map[fenGrid[sq]]:'';
        const got=g?g.textContent:'';
        if(want!==got) bad.push(sq+':'+got+'!='+want);
      }
      return {orient, n:bad.length, bad:bad.slice(0,5)};
    })()`);
    check('фигуры нарисованы по своей ориентации', gridCheck.n === 0,
      `orient=${gridCheck.orient}${gridCheck.n ? ', ' + gridCheck.bad.join(' ') : ''}`);

    // сверяем материал с реальной доской сайта
    const sitePieces = await ev(`(async function(){
      const id='t'+Math.random().toString(36).slice(2);
      const p=new Promise(res=>{ const h=(e)=>{ if(e.data&&e.data.__sca==='sca-content'&&e.data.id===id){window.removeEventListener('message',h);res(e.data);} }; window.addEventListener('message',h); });
      window.postMessage({__sca:'sca-bridge', id, op:'pieces'}, '*');
      const r = await Promise.race([p, new Promise(r=>setTimeout(()=>r(null),3000))]);
      if(!r||!r.ok) return null;
      const d=r.data;
      const w=d.pieces.filter(x=>x.color==='white').length;
      const b=d.pieces.filter(x=>x.color==='black').length;
      return {total:d.pieces.length, white:w, black:b, list:d.pieces.map(x=>x.color[0]+x.type[0]+'@'+x.sq)};
    })()`);

    check(
      'материал совпадает с доской сайта',
      !!sitePieces && sitePieces.white === layout.whitePieces && sitePieces.black === layout.blackPieces,
      sitePieces ? `сайт w=${sitePieces.white}/b=${sitePieces.black}, панель w=${layout.whitePieces}/b=${layout.blackPieces}` : 'нет данных',
    );
    if (sitePieces) console.log('site pieces:', sitePieces.list.join(' '));

    // проверяем, что панель не перехватывает клики по доске
    const clickOk = await ev(`(function(){
      const cell=document.querySelector('#dirty .cg-board piece');
      if(!cell) return 'no-piece';
      const r=cell.getBoundingClientRect();
      const el=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
      return el ? (el.tagName.toLowerCase()) : 'none';
    })()`);
    check('доска не перекрыта панелью', clickOk !== 'none', String(clickOk));

    await sleep(300);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(ROOT, 'test', 'screenshot.png'), Buffer.from(shot.data, 'base64'));
    console.log('screenshot: test/screenshot.png');

    cdp.close(); browser.close();
  } catch (e) {
    console.error('TEST ERROR:', e.message);
    if (stderr) console.error(stderr.split('\n').slice(-6).join('\n'));
  } finally {
    try { chrome.kill('SIGKILL'); } catch {}
    await sleep(300);
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} проверок пройдено`);
    process.exit(failed ? 1 : 0);
  }
}

main();
