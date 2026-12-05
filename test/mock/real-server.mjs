// Стенд с НАСТОЯЩИМ приложением контрольной работы (control.min.js) и заглушкой сети.
// Отдаёт сохранённую КР.html, а /control/get подменяет своим списком вопросов
// (payload шифруется тем же AES-128-CTR, что и в app/modifier.js).
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve('.');
const MOCK = path.join(ROOT, 'test', 'mock');
const SITE = path.join(ROOT, 'КР_files');
const PORT = 8444;

// --- шифрование payload как в app/modifier.js ---------------------------------
const KEY = Buffer.from([2, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
const IV = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5]);

function encrypt(text) {
  const c = crypto.createCipheriv('aes-128-ctr', KEY, IV);
  return Buffer.concat([c.update(Buffer.from(text, 'utf8')), c.final()]).toString('hex');
}

// --- вопросы ------------------------------------------------------------------
const QUESTIONS = [
  { fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', moves: [['e1-e8']] },
  { fen: '4k3/8/8/8/8/8/4r3/4R1K1 w - - 0 1', moves: [['e1-e2', 'e8-d8']] },
  { fen: '4k3/4r3/8/8/8/8/8/4R1K1 b - - 0 1', moves: [['e7-e1']] },
  { fen: '7k/8/8/8/8/8/4q3/4R1K1 w - - 0 1', moves: [['e1-e2']] },
  { fen: '7k/8/8/8/8/8/4r3/4R1K1 w - - 0 1', moves: [['e1-e2', 'h8-g7']] },
  { fen: '7k/8/8/8/8/8/4R3/4r1K1 b - - 0 1', moves: [['e1-e2']] },
  { fen: '6k1/6pp/8/8/8/8/6PP/1R4K1 w - - 0 1', moves: [['b1-b8']] },
  { fen: '6k1/6pp/8/8/8/8/6PP/1R4K1 b - - 0 1', moves: [['g8-f7']] },
].map((q, i) => ({
  fen: q.fen,
  moves: JSON.stringify(q.moves),
  initial_move: null,
  id: 9000 + i,
  task_id: 50900 + i,
  r: 1000,
  end_rating: 1000,
}));

let savedResult = null;

// --- раздача ------------------------------------------------------------------
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.gif': 'image/gif',
};

function sendFile(res, file, status = 200) {
  try {
    const body = fs.readFileSync(file);
    res.writeHead(status, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  } catch (e) {
    res.writeHead(404);
    res.end('404');
  }
}

function sendJson(res, obj) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => resolve(data));
  });
}

const html = fs
  .readFileSync(path.join(ROOT, 'КР.html'), 'utf8')
  .replace(/\.\/КР_files\//g, '/site/');

const server = https.createServer(
  { pfx: fs.readFileSync(path.join(MOCK, 'cert.pfx')), passphrase: 'sca' },
  async (req, res) => {
    const url = new URL(req.url, 'https://stepchess.ru');
    const p = url.pathname.replace(/\/+$/, '');

    if (p === '/course/90/task/509/control') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    }

    if (p === '/control/get') {
      const payload = encrypt(JSON.stringify(QUESTIONS));
      return sendJson(res, { status: 'ok', p: payload, hash: 'testhash', attempt_id: 1 });
    }

    if (p === '/control/save') {
      const body = await readBody(req);
      const m = /(?:^|&)result=([^&]*)/.exec(body);
      savedResult = m ? parseInt(decodeURIComponent(m[1]), 10) : null;
      return sendJson(res, { status: 'ok' });
    }

    if (p.startsWith('/control/attempt_status/')) {
      return sendJson(res, { status: 'ok', saved: savedResult !== null, result: savedResult });
    }

    if (p === '/control/get_past_errors') {
      return sendJson(res, { status: 'ok', past_errors: [] });
    }

    if (p === '/control/save_error_effort') {
      return sendJson(res, { status: 'ok' });
    }

    if (p.startsWith('/puzzle/get/')) {
      return sendJson(res, { status: 'ok', puzzle: {} });
    }

    if (p.startsWith('/site/')) {
      const rel = decodeURIComponent(p.slice('/site/'.length));
      return sendFile(res, path.join(SITE, rel));
    }

    // звуки/картинки/шрифты — пустые 200, чтобы не сыпались сетевые ошибки
    if (/^\/(img|sounds|uploads|favicon)/.test(p)) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': '0' });
      return res.end();
    }

    res.writeHead(204);
    res.end();
  },
);

server.listen(PORT, '127.0.0.1', () => {
  console.log('real-app mock server on https://127.0.0.1:' + PORT);
});

export { QUESTIONS };
