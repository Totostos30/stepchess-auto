// campaign.js — автопрохождение курсов stepchess.
// Этап M1: определение типа страницы, парсеры (список курсов, силлабус, навигация темы),
// собственный индекс решённого (нужен в анонимном режиме — сайт прогресс не хранит),
// окно запуска кампании на /tactic.
//
// Публичный API для тестов и следующих этапов: window.__SCA_CAMPAIGN__
(function () {
  'use strict';

  if (window.__SCA_CAMPAIGN_READY__) return;
  window.__SCA_CAMPAIGN_READY__ = true;

  const K_INDEX = 'sca:index';        // { [taskId]: { [puzzleId]: { stars, at } } }
  const K_CAMPAIGN = 'sca:campaign';  // очередь + курсор + опции

  // ------------------------------------------------------------------ storage

  function storageGet(key) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(key, (v) => resolve(v ? v[key] : undefined));
      } catch (e) {
        resolve(undefined);
      }
    });
  }

  function storageSet(key, value) {
    return new Promise((resolve) => {
      const obj = {};
      obj[key] = value;
      try {
        chrome.storage.local.set(obj, () => resolve(true));
      } catch (e) {
        resolve(false);
      }
    });
  }

  let indexCache = null;

  async function getIndex() {
    if (indexCache) return indexCache;
    indexCache = (await storageGet(K_INDEX)) || {};
    return indexCache;
  }

  async function markSolved(taskId, puzzleId, stars) {
    const idx = await getIndex();
    const t = String(taskId);
    const p = String(puzzleId);
    if (!idx[t]) idx[t] = {};
    idx[t][p] = { stars: Math.max(0, Math.min(3, stars | 0)), at: Date.now() };
    await storageSet(K_INDEX, idx);
    return idx[t][p];
  }

  async function getSolvedStars(taskId, puzzleId) {
    const idx = await getIndex();
    const t = idx[String(taskId)];
    if (!t) return null;
    const rec = t[String(puzzleId)];
    return rec ? rec.stars | 0 : null;
  }

  // -------------------------------------------------------------- page kind

  function pageKind() {
    const p = location.pathname;
    if (/^\/tactic\/?$/.test(p)) return 'tactic';
    if (/^\/course\/\d+\/task\/\d+\/puzzle\/\d+/.test(p)) return 'puzzle';
    if (/^\/course\/\d+\/task\/\d+\/control/.test(p)) return 'control';
    if (/^\/course\/\d+\/task\/\d+/.test(p)) return 'task';
    if (/^\/course\/\d+/.test(p)) return 'course';
    return 'other';
  }

  function idsFromUrl() {
    const m = /^\/course\/(\d+)(?:\/task\/(\d+))?(?:\/puzzle\/(\d+))?/.exec(location.pathname);
    if (!m) return {};
    return { courseId: m[1] || null, taskId: m[2] || null, puzzleId: m[3] || null };
  }

  function taskIdFromHref(href) {
    const m = /\/course\/(\d+)\/task\/(\d+)/.exec(href || '');
    return m ? m[2] : null;
  }

  function puzzleIdFromHref(href) {
    const m = /\/puzzle\/(\d+)/.exec(href || '');
    return m ? m[1] : null;
  }

  function tidy(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  // ------------------------------------------------------ /tactic: курсы

  function parseCourseList(root) {
    const scope = root || document;
    const seen = {};
    const out = [];
    const anchors = scope.querySelectorAll('a[href^="/course/"]');
    for (const a of anchors) {
      const href = a.getAttribute('href') || '';
      const m = /^\/course\/(\d+)\/?$/.exec(href);
      if (!m) continue;
      const id = m[1];
      if (seen[id]) continue;

      const img = a.querySelector('img');
      const titleEl = a.querySelector('.mt-2') || a.querySelector('h5, h4, .card-title');
      const title = tidy((titleEl && titleEl.textContent) || (img && img.getAttribute('alt')) || a.textContent);
      if (!title) continue;
      seen[id] = true;
      out.push({ id: id, title: title, url: '/course/' + id });
    }
    return out;
  }

  // ------------------------------------------------- /course/<id>: силлабус

  function lessonFromAnchor(a, isControl) {
    const href = a.getAttribute('href') || '';
    const taskId = taskIdFromHref(href);
    if (!taskId) return null;

    // старый рендер: <a><span><span>1.1</span></span><span> Связка</span></a>
    // новый: <a class="syllabus__link"><span class="syllabus__number">1.1</span>Связка</a>
    const numEl = a.querySelector('span span') || a.querySelector('.syllabus__number');
    let num = numEl ? tidy(numEl.textContent) : '';

    let title = '';
    const direct = a.querySelectorAll(':scope > span');
    if (direct.length >= 2) {
      title = tidy(direct[direct.length - 1].textContent);
    } else if (direct.length === 1) {
      title = tidy(direct[0].textContent);
      if (title === num) title = '';
    }
    if (!title) {
      title = tidy((a.textContent || '').replace(num, ''));
    }
    if (title === num) title = '';

    // у контрольной в названии может подмешиваться статус («Не сдана»), а номера нет
    if (isControl) {
      num = '';
      title = tidy(a.textContent)
        .replace(/(Не сдана|Не сдан|Сдана|Не пройдена|Пройдена|Провалена)/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!title) title = 'Контрольная работа';
    }
    return {
      taskId: taskId,
      url: href,
      num: num,
      title: title || num || ('задача ' + taskId),
      isControl: !!isControl || /\/control\b/.test(href),
    };
  }

  // новый рендер: .syllabus__row внутри секций .syllabus__section
  function parseSyllabusModern(root) {
    const levels = [];
    const nodes = root.querySelectorAll('.syllabus__section, .syllabus__row');
    let current = null;
    for (const node of nodes) {
      const cls = node.className || '';
      if (/syllabus__section/.test(cls) && !/syllabus__row/.test(cls)) {
        current = { title: tidy(node.textContent), lessons: [] };
        levels.push(current);
        continue;
      }
      if (!/syllabus__row/.test(cls)) continue;
      const a = node.querySelector('a[href*="/task/"]');
      if (!a) continue;
      const isControl = /syllabus__row--control|syllabus__link--control/.test(cls) ||
        /\/control\b/.test(a.getAttribute('href') || '');
      const isExam = /syllabus__row--exam|syllabus__link--exam/.test(cls);
      const status = node.querySelector('.syllabus__status');
      const lesson = lessonFromAnchor(a, isControl);
      if (!lesson) continue;
      lesson.isExam = isExam;
      lesson.status = status
        ? (/--pass/.test(status.className) ? 'pass' : /--fail/.test(status.className) ? 'fail' : null)
        : null;
      if (!current) {
        current = { title: 'Уровень 1', lessons: [] };
        levels.push(current);
      }
      current.lessons.push(lesson);
    }
    return levels.filter((l) => l.lessons.length > 0);
  }

  // старый рендер: ul.sortable > li.module > h5 + li.lesson > a
  function parseSyllabusLegacy(root) {
    const levels = [];
    const modules = root.querySelectorAll('li.module');
    for (const mod of modules) {
      const h = mod.querySelector('h5');
      const level = { title: h ? tidy(h.textContent) : 'Уровень ' + (levels.length + 1), lessons: [] };

      for (const a of mod.querySelectorAll('li.lesson a[href*="/task/"]')) {
        const lesson = lessonFromAnchor(a, false);
        if (lesson) level.lessons.push(lesson);
      }
      // контрольная раздела — ссылка с /control внутри модуля
      for (const a of mod.querySelectorAll('a[href*="/control"]')) {
        const lesson = lessonFromAnchor(a, true);
        if (lesson && !level.lessons.some((l) => l.taskId === lesson.taskId && l.isControl)) {
          level.lessons.push(lesson);
        }
      }
      if (level.lessons.length) levels.push(level);
    }
    return levels;
  }

  // совсем общий случай: все ссылки на задачи, сгруппированные по ближайшему заголовку
  function parseSyllabusGeneric(root) {
    const levels = [];
    const anchors = root.querySelectorAll('a[href*="/task/"]');
    let current = { title: 'Уровень 1', lessons: [] };
    for (const a of anchors) {
      const lesson = lessonFromAnchor(a, /\/control\b/.test(a.getAttribute('href') || ''));
      if (!lesson) continue;
      if (lesson.isControl && current.lessons.length) {
        current.lessons.push(lesson);
        continue;
      }
      current.lessons.push(lesson);
    }
    if (current.lessons.length) levels.push(current);
    return levels;
  }

  function parseSyllabus() {
    const root = document.getElementById('course_syllabus') || document;
    // на живой странице могут одновременно присутствовать обе разметки —
    // берём ту, где распозналось больше уроков
    const modern = root.querySelector('.syllabus__row') ? parseSyllabusModern(root) : [];
    const legacy = root.querySelector('li.module') ? parseSyllabusLegacy(root) : [];
    let levels = [];
    const count = (ls) => ls.reduce((a, l) => a + l.lessons.length, 0);
    if (count(modern) >= count(legacy) && count(modern) > 0) levels = modern;
    else if (count(legacy) > 0) levels = legacy;
    else levels = parseSyllabusGeneric(root);

    // контрольные — в конец уровня
    for (const l of levels) {
      l.lessons.sort((a, b) => (a.isControl ? 1 : 0) - (b.isControl ? 1 : 0));
    }
    return levels;
  }

  // --------------------------------- /course/<c>/task/<t>: пазлы темы

  // 1) навигация темы на странице пазла (#task_row заполняется JS)
  function parseTaskNav() {
    const el = document.getElementById('task_row');
    if (!el) return null;
    const links = el.querySelectorAll('a[href*="/puzzle/"]');
    if (!links.length) return null;
    const out = [];
    for (const a of links) {
      const id = puzzleIdFromHref(a.getAttribute('href'));
      if (!id) continue;
      const title = a.getAttribute('title') || '';
      out.push({
        puzzleId: id,
        url: a.getAttribute('href'),
        label: tidy(a.textContent),
        solved: /solved/i.test(title) && !/not\s*solved/i.test(title),
      });
    }
    return out.length ? out : null;
  }

  // 2) страница урока: карточки/кнопки пазлов
  function parseTaskPuzzles() {
    const out = [];
    const links = document.querySelectorAll('a[href*="/puzzle/"]');
    const seen = {};
    for (const a of links) {
      const id = puzzleIdFromHref(a.getAttribute('href'));
      if (!id || seen[id]) continue;
      seen[id] = true;
      const title = a.getAttribute('title') || '';
      let label = tidy(a.textContent).slice(0, 40);
      if (!label || /setBoard|board\d+/i.test(label)) label = id;
      out.push({
        puzzleId: id,
        url: a.getAttribute('href'),
        label: label,
        solved: /solved/i.test(title) && !/not\s*solved/i.test(title),
      });
    }
    return out;
  }

  function parsePuzzles() {
    const nav = parseTaskNav();
    if (nav) return nav;
    return parseTaskPuzzles();
  }

  // ------------------------------------------ звёзды из окна результата

  function readResultStars() {
    const box = document.getElementById('stars_modal_container');
    if (!box) return null;
    let stars = 0;
    for (const img of box.querySelectorAll('.star-container img')) {
      if (/yellow/i.test(img.getAttribute('src') || '')) stars++;
    }
    return stars;
  }

  // ------------------------------------------------------------------ API

  const api = {
    version: 1,
    pageKind: pageKind,
    idsFromUrl: idsFromUrl,
    parseCourseList: parseCourseList,
    parseSyllabus: parseSyllabus,
    parsePuzzles: parsePuzzles,
    readResultStars: readResultStars,
    markSolved: markSolved,
    getSolvedStars: getSolvedStars,
    getIndex: getIndex,
    getCampaign: function () { return storageGet(K_CAMPAIGN); },
    setCampaign: function (c) { return storageSet(K_CAMPAIGN, c); },
  };
  window.__SCA_CAMPAIGN__ = api;

  // Мост для MAIN world и тестов: { __sca:'sca-campaign', id, op, args } ->
  // { __sca:'sca-campaign-res', id, ok, data|error }
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const m = ev.data;
    if (!m || m.__sca !== 'sca-campaign' || !m.id) return;
    const out = { __sca: 'sca-campaign-res', id: m.id };
    try {
      const fn = api[m.op];
      if (typeof fn !== 'function') {
        out.ok = false;
        out.error = 'unknown op: ' + m.op;
      } else {
        Promise.resolve(fn.apply(api, m.args || [])).then(
          (data) => {
            out.ok = true;
            out.data = data === undefined ? null : data;
            window.postMessage(out, '*');
          },
          (e) => {
            out.ok = false;
            out.error = String((e && e.message) || e);
            window.postMessage(out, '*');
          }
        );
        return;
      }
    } catch (e) {
      out.ok = false;
      out.error = String((e && e.stack) || e);
    }
    window.postMessage(out, '*');
  });

  // -------------------------------------------------------- лаунчер на /tactic

  function mountLauncher(courses) {
    const host = document.createElement('div');
    host.id = 'sca-campaign';
    host.style.cssText = 'position:fixed;z-index:2147483000;right:0;bottom:0;width:0;height:0';
    document.documentElement.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
      .w { position: fixed; right: 18px; bottom: 18px; width: 460px; background:#1c2128; color:#e6edf3;
           border:1px solid #30363d; border-radius:12px; box-shadow:0 10px 30px rgba(0,0,0,.45);
           font-size:12px; line-height:1.35; overflow:hidden; }
      .h { display:flex; align-items:center; gap:8px; padding:9px 11px; background:#222a33;
           border-bottom:1px solid #30363d; font-weight:700; }
      .h .x { margin-left:auto; cursor:pointer; color:#8b949e; }
      .b { padding:10px; }
      .list { max-height: 240px; overflow:auto; border:1px solid #30363d; border-radius:8px; padding:6px }
      label.c { display:flex; gap:7px; align-items:center; padding:3px 4px; border-radius:6px; cursor:pointer }
      label.c:hover { background:#21262d }
      .row { display:flex; gap:10px; align-items:center; margin-top:8px; flex-wrap:wrap }
      select, input[type=number] { background:#21262d; color:#e6edf3; border:1px solid #30363d;
           border-radius:6px; padding:4px 6px; font-size:12px }
      button { border:0; border-radius:8px; padding:9px 14px; font-weight:700; cursor:pointer;
           background:#238636; color:#fff; font-size:12.5px }
      button.g { background:#21262d; border:1px solid #30363d; color:#e6edf3; font-weight:600 }
      .muted { color:#8b949e }
      .st { margin-top:8px; color:#8b949e }
    `;
    root.appendChild(style);

    const wrap = document.createElement('div');
    wrap.className = 'w';
    wrap.innerHTML = `
      <div class="h">♟ Прохождение курсов <span class="muted" data-n></span><span class="x" data-x>×</span></div>
      <div class="b">
        <div class="list" data-list></div>
        <div class="row">
          <label>Уровней: первые <input type="number" min="1" max="20" value="1" data-levels></label>
          <label class="c"><input type="checkbox" data-controls> контрольные после уровня</label>
        </div>
        <div class="row">
          <label>Темп <select data-tempo>
            <option value="fast">быстро</option>
            <option value="normal">обычно</option>
            <option value="human" selected>человек</option>
          </select></label>
          <label class="c"><input type="checkbox" checked data-resolve> перерешивать, если не 3 звезды</label>
        </div>
        <div class="row">
          <button data-start>Старт</button>
          <button class="g" data-close>Закрыть</button>
          <span class="muted" data-hint></span>
        </div>
        <div class="st" data-status></div>
      </div>`;
    root.appendChild(wrap);

    const $ = (s) => wrap.querySelector(s);
    $('[data-n]').textContent = '(' + courses.length + ')';

    const list = $('[data-list]');
    for (const c of courses) {
      const label = document.createElement('label');
      label.className = 'c';
      label.innerHTML = '<input type="checkbox" value="' + c.id + '"><span></span>';
      label.querySelector('span').textContent = c.title;
      list.appendChild(label);
    }

    $('[data-x]').onclick = close;
    $('[data-close]').onclick = close;
    $('[data-start]').onclick = async () => {
      const picked = [...list.querySelectorAll('input[type=checkbox]')]
        .filter((i) => i.checked)
        .map((i) => ({ courseId: i.value, title: '' }));
      if (!picked.length) {
        $('[data-status]').textContent = 'Отметьте хотя бы один курс';
        return;
      }
      const titles = {};
      for (const c of courses) titles[c.id] = c.title;
      for (const p of picked) p.title = titles[p.courseId] || p.courseId;

      const campaign = {
        v: 1,
        active: true,
        startedAt: Date.now(),
        options: {
          levelsMode: 'count',
          levelsCount: Math.max(1, parseInt($('[data-levels]').value, 10) || 1),
          solveControls: $('[data-controls]').checked,
          resolveNotPerfect: $('[data-resolve]').checked,
          tempo: $('[data-tempo]').value,
        },
        queue: picked,
        cursor: { courseIdx: 0, levelIdx: 0, lessonIdx: 0, taskId: null, puzzleId: null, phase: 'course' },
        stats: { coursesDone: 0, lessonsDone: 0, puzzlesSolved: 0, errors: 0 },
        log: [],
      };
      await api.setCampaign(campaign);
      $('[data-status]').textContent = 'Сохранено: ' + picked.length + ' курс(ов). Переход к первому…';
      setTimeout(() => {
        location.assign('/course/' + picked[0].courseId);
      }, 400);
    };

    function close() {
      host.remove();
    }
  }

  // ------------------------------------------------- соседний модуль/статус

  async function boot() {
    const kind = pageKind();
    if (kind === 'tactic') {
      const courses = parseCourseList();
      if (courses.length) mountLauncher(courses);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
