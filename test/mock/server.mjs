// Локальный HTTPS-сервер мока контрольной работы.
// Слушает 127.0.0.1:8443; Chrome мапит на него stepchess.ru (--host-resolver-rules).
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const MOCK = path.join(ROOT, 'test', 'mock');
const SITE = path.join(ROOT, 'КР_files');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.gif': 'image/gif',
};

function send(res, file, status = 200) {
  try {
    const body = fs.readFileSync(file);
    res.writeHead(status, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('err ' + e.message);
  }
}

const server = https.createServer(
  { pfx: fs.readFileSync(path.join(MOCK, 'cert.pfx')), passphrase: 'sca' },
  (req, res) => {
    const url = new URL(req.url, 'https://stepchess.ru');
    const p = url.pathname.replace(/\/+$/, '');

    if (p === '/course/90/task/509/control') {
      return send(res, path.join(MOCK, 'control.html'));
    }
    if (p === '/mock/chess.js') {
      return send(res, path.join(SITE, 'c.min.js'));
    }
    if (p === '/mock/control.js') {
      return send(res, path.join(MOCK, 'control.js'));
    }
    // остальное (иконки/звуки) — пустышки, чтобы страница не падала
    if (p.startsWith('/img/')) {
      res.writeHead(204);
      return res.end();
    }
    if (p === '/' || p === '') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<html><body>mock ok</body></html>');
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('404 ' + p);
  },
);

server.listen(8443, '127.0.0.1', () => {
  console.log('mock server on https://127.0.0.1:8443');
});
