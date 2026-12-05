// Прогон решения по шагам: что ждёт сайт и что предлагает движок на каждом полуходе.
// Запуск: node test/diag-steps.mjs [url]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9343;
const URL_ = process.argv[2] || 'https://stepchess.ru/course/90/task/510/puzzle/1974';
const PROFILE = path.join(ROOT, 'test', 'profile_steps');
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
        send(method, params = {}, timeout = 60000) {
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
    const r = await Promise.race([p, new Promise(r=>setTimeout(()=>r({timeout:true}),6000))]);
    return r;
  })()`;

  const st0 = (await ev(bc('state', { withSolution: true }))).data;
  console.log('FEN:', st0.fen, '| solution:', JSON.stringify(st0.solution));

  const toUci = (s) => {
    if (/^[a-h][1-8]-[a-h][1-8]/.test(s)) {
      const m = /^([a-h][1-8])-([a-h][1-8])(?:-[a-z]*)?(?:-([qrbn]))?$/i.exec(s);
      return m ? m[1] + m[2] + (m[3] ? m[3].toLowerCase() : '') : null;
    }
    if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(s)) return s;
    return null;
  };

  // для каждого полухода: анализ -> сверка с ожидаемым -> играем ожидаемый
  for (let ply = 0; ply < 6; ply++) {
    const st = (await ev(bc('state', { withSolution: true }))).data;
    if (!st || st.solved) { console.log('\nрешено'); break; }
    if (!st.isOurTurn) { await sleep(400); continue; }
    const expected = st.solution && st.solution[0] ? toUci(st.solution[0]) : null;

    for (const mv of [200, 1500]) {
      await ev(`window.postMessage({__sca:'sca-cfg', set:{movetime:${mv}, retryMultipv:5}}, '*')`);
      await sleep(150);
      await ev(`document.getElementById('sca-host').shadowRoot.querySelector('[data-act="analyze"]').click()`);
      let pv = [];
      for (let i = 0; i < 160; i++) {
        await sleep(300);
        pv = await ev(`[...document.getElementById('sca-host').shadowRoot.querySelectorAll('.pv ol li')].map(li=>li.textContent.trim())`);
        const s = await ev(`document.getElementById('sca-host').shadowRoot.querySelector('.status').textContent`);
        if (pv.length && /анализ готов/.test(s)) break;
      }
      const depth = await ev(`(document.getElementById('sca-host').shadowRoot.querySelector('[data-f="depth"]')||{}).textContent`);
      console.log(`\n--- ход ${ply + 1} (наш), ожидает сайт: ${st.solution[0]} = ${expected} | movetime ${mv}, depth ${depth}`);
      pv.forEach((l, i) => console.log('   ', i + 1 + '.', l));
      const inTop = pv.some((l) => {
        const first = l.split(' ')[0];
        return expected && (first === st.solution[0] || first.toLowerCase() === (expected ? 'x' : ''));
      });
      console.log('    ожидаемый ход в списке:', inTop ? 'да' : 'НЕТ');
    }

    if (!expected) { console.log('нет ожидаемого хода'); break; }
    const r = await ev(bc('move', { from: expected.slice(0, 2), to: expected.slice(2, 4), promo: expected[4], via: 'api', expectFen: st.fen }));
    console.log('    играем', expected, '->', JSON.stringify(r));
    await sleep(1500);
  }

  const fin = (await ev(bc('state', { withSolution: true }))).data;
  console.log('\nитог: solved =', fin.solved, '| ошибок:', fin.puzzle.countError, '| история:', JSON.stringify(fin.history));

  cdp.close(); browser.close();
} catch (e) {
  console.error('ERR', e.message, stderr.split('\n').slice(-6).join('\n'));
} finally {
  try { chrome.kill('SIGKILL'); } catch {}
  await sleep(300);
  process.exit(0);
}
