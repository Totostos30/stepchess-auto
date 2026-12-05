const DEFAULTS = {
  movetime: 200,
  maxDepth: 14,
  multipv: 1,
  retryMultipv: 6,
  moveDelay: 0,
  autoNext: true,
  autoResume: true,
  apiMoves: true,
  trustSite: true,
  strictControl: true,
  controlUseEngine: false,
  autoStartExam: false,
  showPanel: true,
  mode: 'stockfish',
};

const FIELDS = ['movetime', 'maxDepth', 'multipv', 'retryMultipv', 'moveDelay', 'mode'];
const CHECKS = ['trustSite', 'strictControl', 'controlUseEngine', 'autoStartExam', 'autoNext', 'autoResume', 'apiMoves', 'showPanel'];

function $(id) {
  return document.getElementById(id);
}

function hint(text) {
  const el = $('hint');
  el.textContent = text;
  clearTimeout(hint._t);
  hint._t = setTimeout(() => {
    el.textContent = '';
  }, 2000);
}

async function load() {
  const got = await chrome.storage.sync.get(DEFAULTS);
  for (const f of FIELDS) {
    const el = $(f);
    if (!el) continue;
    el.value = got[f];
  }
  for (const c of CHECKS) {
    const el = $(c);
    if (el) el.checked = !!got[c];
  }
}

async function save() {
  const data = {};
  for (const f of FIELDS) {
    const el = $(f);
    if (!el) continue;
    if (f === 'mode') {
      data[f] = el.value || DEFAULTS[f];
      continue;
    }
    const raw = String(el.value == null ? '' : el.value).trim();
    const num = parseInt(raw, 10);
    // пустое/битое поле не должно затирать настройку нулём
    data[f] = raw !== '' && Number.isFinite(num) && num >= 0 ? num : DEFAULTS[f];
  }
  for (const c of CHECKS) {
    const el = $(c);
    if (el) data[c] = el.checked;
  }
  await chrome.storage.sync.set(data);
  hint('сохранено');
}

$('save').addEventListener('click', save);

for (const id of [...FIELDS, ...CHECKS]) {
  const el = $(id);
  if (el) el.addEventListener('change', save);
}

load();
