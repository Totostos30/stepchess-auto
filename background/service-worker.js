// Service worker: роутер между content-скриптом и offscreen-документом с Stockfish.
// MV3 SW может «засыпать», поэтому offscreen-документ создаётся лениво и живёт сам.

const OFFSCREEN_URL = 'offscreen/offscreen.html';

/** portId -> chrome.runtime.Port */
const ports = new Map();
let portSeq = 0;
let creating = null;

// ---------------------------------------------------------------------------
// offscreen document
// ---------------------------------------------------------------------------

async function hasOffscreen() {
  try {
    if (chrome.offscreen && typeof chrome.offscreen.hasDocument === 'function') {
      return await chrome.offscreen.hasDocument();
    }
  } catch (e) {
    /* older Chrome — считаем, что документа нет */
  }
  return false;
}

async function ensureOffscreen() {
  if (creating) return creating;
  creating = (async () => {
    if (await hasOffscreen()) return;
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_URL,
        reasons: ['WORKERS'],
        justification: 'Stockfish WASM работает в Web Worker вне страницы',
      });
    } catch (e) {
      // Гонка: документ уже создан параллельным вызовом.
      if (!/single offscreen|Only a single/i.test(String(e))) throw e;
    }
  })()
    .catch((e) => {
      console.warn('[sca] offscreen:', e);
      throw e;
    })
    .finally(() => {
      creating = null;
    });
  return creating;
}

// ---------------------------------------------------------------------------
// content <-> offscreen
// ---------------------------------------------------------------------------

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sca-engine') return;

  const portId = 'p' + ++portSeq;
  ports.set(portId, port);

  // Цепочка, чтобы первые сообщения не обогнали создание offscreen-документа.
  let chain = ensureOffscreen().catch(() => {});

  port.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== 'object') return;
    chain = chain
      .then(() =>
        chrome.runtime.sendMessage({ __sca: 'to-offscreen', portId, ...msg }),
      )
      .catch((err) => {
        try {
          port.postMessage({
            kind: 'error',
            id: msg.id,
            error: String((err && err.message) || err),
          });
        } catch (_) {
          /* порт уже закрыт */
        }
        // следующая попытка — с новым offscreen
        chain = ensureOffscreen().catch(() => {});
      });
  });

  port.onDisconnect.addListener(() => {
    ports.delete(portId);
  });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.__sca === 'from-offscreen') {
    const port = ports.get(msg.portId);
    if (!port) return;
    try {
      port.postMessage(msg.payload);
    } catch (_) {
      ports.delete(msg.portId);
    }
    return;
  }

  if (msg.__sca === 'badge') {
    try {
      chrome.action.setBadgeText({ text: String(msg.text || '') });
      chrome.action.setBadgeBackgroundColor({
        color: msg.color || '#1f7a4d',
      });
    } catch (_) {}
  }
});

// При старте SW проверяем, не осталось ли «сирот» offscreen-документа.
chrome.runtime.onInstalled.addListener(() => {
  ensureOffscreen().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  ensureOffscreen().catch(() => {});
});
