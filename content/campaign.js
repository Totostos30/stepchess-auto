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

  function parseSyllabus(rootArg) {
    const root = rootArg || document.getElementById('course_syllabus') || document;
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

  // звёзды заполняются анимацией (1→2→3 с паузами ~50 мс), поэтому мало дождаться
  // первой жёлтой: ждём, пока значение перестанет меняться
  async function readResultStarsReady(timeoutMs) {
    const deadline = Date.now() + (timeoutMs || 2500);
    let seen = null;
    while (Date.now() < deadline) {
      if (document.getElementById('stars_modal_container')) {
        seen = readResultStars();
        break;
      }
      await sleep(100);
    }
    if (seen === null) return 0;

    let prev = seen;
    for (let i = 0; i < 24; i++) {
      await sleep(120);
      const cur = readResultStars();
      if (cur === null) break;
      if (cur !== prev) {
        prev = cur;
        continue;
      }
      if (i >= 3) return cur; // три одинаковых подряд ≈ 360 мс стабильности
    }
    return prev;
  }

  // ------------------------------------------------------------------ API

  const api = {
    version: 1,
    pageKind: pageKind,
    idsFromUrl: idsFromUrl,
    parseCourseList: parseCourseList,
    parseSyllabus: parseSyllabus,
    parsePuzzles: parsePuzzles,
    parseTaskNav: parseTaskNav,
    readResultStars: readResultStars,
    readResultStarsReady: readResultStarsReady,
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



  // ==========================================================================
  // M3–M5: движок кампании (навигация, прогресс, темп, отчёт при сбое)
  // ==========================================================================

  // ---- каталог: курсы лежат в четырёх разделах сайта ----
  const SECTIONS = [
    { title: 'Тактика', url: '/tactic' },
    { title: 'Дебюты', url: '/debut' },
    { title: 'Эндшпиль', url: '/ending' },
    { title: 'Для начинающих', url: '/beginner' },
  ];

  const K_COURSES = 'sca:courses';
  const K_LEVELS = 'sca:levels';
  const COURSES_TTL = 12 * 60 * 60 * 1000;
  const LEVELS_TTL = 7 * 24 * 60 * 60 * 1000;

  async function fetchDoc(url) {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
    const html = await res.text();
    return new DOMParser().parseFromString(html, 'text/html');
  }

  // все курсы всех разделов (с кэшем)
  async function loadAllCourses(force) {
    const cached = await storageGet(K_COURSES);
    if (!force && cached && cached.at && Date.now() - cached.at < COURSES_TTL && cached.groups) {
      return cached.groups;
    }
    const groups = [];
    const seen = {};
    for (const s of SECTIONS) {
      try {
        const doc = await fetchDoc(s.url);
        const list = parseCourseList(doc).filter(function (c) {
          if (seen[c.id]) return false;
          seen[c.id] = true;
          return true;
        });
        if (list.length) groups.push({ title: s.title, url: s.url, courses: list });
      } catch (e) {
        logAction({ stats: {}, lastActions: [], queue: [], cursor: {}, options: {}, state: {} }, 'каталог ' + s.url + ': ' + ((e && e.message) || e));
      }
    }
    if (groups.length) await storageSet(K_COURSES, { at: Date.now(), groups: groups });
    return groups;
  }

  // сколько уровней в курсе (с кэшем)
  async function ensureLevels(courseId) {
    const id = String(courseId);
    const cache = (await storageGet(K_LEVELS)) || {};
    const hit = cache[id];
    if (hit && hit.at && Date.now() - hit.at < LEVELS_TTL) {
      uiSetLevels(id, hit.count, hit.titles);
      return hit;
    }
    try {
      const doc = await fetchDoc('/course/' + id);
      const levels = parseSyllabus(doc.getElementById('course_syllabus') || doc);
      const info = {
        at: Date.now(),
        count: levels.length,
        titles: levels.map(function (l) { return l.title; }),
      };
      cache[id] = info;
      await storageSet(K_LEVELS, cache);
      uiSetLevels(id, info.count, info.titles);
      return info;
    } catch (e) {
      uiSetLevels(id, 0, []);
      return { count: 0, titles: [] };
    }
  }

  function uiSetLevels(courseId, count, titles) {
    if (window.SCA_UI && window.SCA_UI.setCourseLevels) {
      window.SCA_UI.setCourseLevels(String(courseId), count, titles || []);
    }
  }
  function nowTick() { return Date.now(); }

  function rr(min, max) { return min + Math.random() * (max - min); }

  // задержка между ходами по темпу
  function moveDelayForTempo(tempo) {
    if (tempo === 'fast') return rr(40, 180);
    if (tempo === 'normal') return rr(250, 700);
    // human: большинство «человеческих» пауз + редкие «подумал»
    if (Math.random() < 0.07) return rr(2000, 4000);
    return rr(600, 1600);
  }

  function pageDelayForTempo(tempo) {
    if (tempo === 'fast') return rr(250, 600);
    if (tempo === 'normal') return rr(700, 1600);
    return rr(1200, 2600);
  }

  function go(url) {
    try {
      location.assign(url);
    } catch (e) {
      location.href = url;
    }
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  function courseKey(courseId, taskId) { return String(courseId) + ':' + String(taskId); }

  function ensureState(c) {
    if (!c.state) c.state = {};
    if (!c.state.doneLessons) c.state.doneLessons = {};
    if (!c.state.totals) c.state.totals = {};
    if (!c.state.ids) c.state.ids = {};
    if (!c.state.controls) c.state.controls = {};
    if (!c.state.perLesson) c.state.perLesson = {};
    if (!c.lastActions) c.lastActions = [];
    if (!c.stats) c.stats = { coursesDone: 0, lessonsDone: 0, puzzlesSolved: 0, errors: 0 };
    if (!c.cursor) c.cursor = { courseIdx: 0, levelIdx: 0, lessonIdx: 0, phase: 'course' };
    return c;
  }

  // известные id пазлов темы (запоминаем, когда видели #task_row)
  function puzzleIdsOf(c, taskId) {
    ensureState(c);
    return c.state.ids[String(taskId)] || [];
  }

  function logAction(c, msg) {
    ensureState(c);
    c.lastActions.push({ t: nowTick(), msg: String(msg).slice(0, 300) });
    if (c.lastActions.length > 120) c.lastActions = c.lastActions.slice(-120);
  }

  async function save(c) { return api.setCampaign(c); }

  function currentCourse(c) {
    return c && c.queue ? c.queue[c.cursor.courseIdx] : null;
  }

  async function solvedStarsOf(taskId, puzzleId) {
    return api.getSolvedStars(taskId, puzzleId);
  }

  async function isPuzzlePerfect(taskId, puzzleId) {
    const s = await solvedStarsOf(taskId, puzzleId);
    return s !== null && (s | 0) >= 3;
  }

  async function countPerfect(taskId, ids) {
    let n = 0;
    for (const id of ids) {
      if (await isPuzzlePerfect(taskId, id)) n++;
    }
    return n;
  }

  // ---------------------------------------------------------- отчёт при сбое

  function buildReport(c, reason) {
    const html = (document.documentElement && document.documentElement.outerHTML) || '';
    return {
      reason: reason,
      at: new Date().toISOString(),
      url: location.href,
      title: document.title,
      ua: navigator.userAgent,
      options: c.options,
      cursor: c.cursor,
      stats: c.stats,
      queue: c.queue,
      state: c.state,
      lastActions: (c.lastActions || []).slice(-60),
      pageHtml: html,
    };
  }

  async function saveReport(c, reason) {
    const report = buildReport(c, reason);
    await storageSet('sca:lastReport', report);

    // предлагаем скачать файл (без permissions: blob + <a download>)
    try {
      const text = 'URL: ' + report.url + '\n' + 'REASON: ' + report.reason + '\n' +
        'AT: ' + report.at + '\n\n=== последние действия ===\n' +
        report.lastActions.map((a) => new Date(a.t).toLocaleTimeString() + '  ' + a.msg).join('\n') +
        '\n\n=== состояние ===\n' + JSON.stringify({
          options: report.options, cursor: report.cursor, stats: report.stats,
          queue: report.queue, state: report.state,
        }, null, 2) +
        '\n\n=== HTML страницы ===\n' + report.pageHtml;
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'stepchess-campaign-log-' + new Date().toISOString().replace(/[:.]/g, '-') + '.txt';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(a.href);
        a.remove();
      }, 5000);
      return { ok: true, file: a.download };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }

  // ------------------------------------------------------------- остановка

  let stopping = false;

  async function stopCampaign(reason, opts) {
    if (stopping) return;
    stopping = true;
    const c = await api.getCampaign();
    if (!c) return;
    ensureState(c);
    c.active = false;
    c.finishedAt = nowTick();
    c.stopReason = reason;
    logAction(c, 'СТОП: ' + reason);
    await save(c);
    const dl = (opts && opts.report === false) ? { ok: false } : await saveReport(c, reason);
    try {
      if (window.SCA_SOLVER && window.SCA_SOLVER.stop) window.SCA_SOLVER.stop('кампания остановлена');
    } catch (e) {}

    if (opts && opts.error) {
      // при сбое оставляем объяснение и (если скачался) отметку про лог
      uiSet({
        mode: 'progress',
        title: 'Кампания остановлена',
        meta: '',
        percent: null,
        barText: reason + (dl && dl.ok ? ' · лог скачан' : ''),
        canStop: false,
      });
      return;
    }

    // обычная остановка — сразу возвращаем выбор тем
    uiSet(null);
    setTimeout(function () { go('/tactic'); }, 300);
  }

  // ----------------------------------------------------------------- курс

  async function decideCourse(c) {
    const course = currentCourse(c);
    if (!course) return finishCampaign(c, 'очередь пуста');

    // страница могла ещё не отрисоваться — не делаем выводов по пустому парсингу
    let levels = api.parseSyllabus();
    for (let i = 0; i < 12 && (!levels || !levels.length); i++) {
      await sleep(300);
      levels = api.parseSyllabus();
    }
    if (!levels || !levels.length) {
      return stopCampaign('не нашёл программу курса на странице ' + location.pathname, { report: true, error: true });
    }
    logAction(c, 'курс ' + course.courseId + ': уровней ' + levels.length);

    if (c.cursor.levelIdx >= knowLevelsCount(c, levels)) {
      return nextCourse(c);
    }
    const level = levels[c.cursor.levelIdx];
    if (!level) return nextCourse(c);

    const lessons = (level.lessons || []).filter((l) => !l.isControl);
    const controls = (level.lessons || []).filter((l) => l.isControl);

    for (const lesson of lessons) {
      const key = courseKey(course.courseId, lesson.taskId);
      if (c.state.doneLessons[key]) continue;

      // если объём темы известен и все пазлы уже с 3 звёздами — урок закрыт
      const ids = puzzleIdsOf(c, lesson.taskId);
      if (ids.length) {
        const perfect = await countPerfect(lesson.taskId, ids);
        if (perfect >= ids.length) {
          c.state.doneLessons[key] = true;
          c.stats.lessonsDone = (c.stats.lessonsDone || 0) + 1;
          logAction(c, 'урок ' + lesson.num + ' уже закрыт (все 3★)');
          continue;
        }
      }
      logAction(c, 'открываю урок ' + (lesson.num || lesson.taskId) + ' «' + lesson.title + '»');
      await save(c);
      await sleep(pageDelayForTempo(c.options.tempo));
      return go(lesson.url);
    }

    // уроки уровня закрыты — контрольная (если включена)
    if (c.options.solveControls && controls.length) {
      const cl = controls[0];
      if (!c.state.controls[cl.taskId]) {
        logAction(c, 'контрольная уровня ' + (c.cursor.levelIdx + 1));
        await save(c);
        await sleep(pageDelayForTempo(c.options.tempo));
        return go(cl.url);
      }
    }

    // следующий уровень
    c.cursor.levelIdx++;
    logAction(c, 'уровень ' + c.cursor.levelIdx + ' закрыт, перехожу к следующему');
    await save(c);
    if (c.cursor.levelIdx >= knowLevelsCount(c, levels)) {
      return nextCourse(c);
    }
    return decideCourse(c);
  }

  function knowLevelsCount(c, levels) {
    const q = currentCourse(c) || {};
    const want = q.levelsCount === 'all'
      ? levels.length
      : ((q.levelsCount | 0) || (c.options.levelsCount | 0) || 1);
    return Math.min(want, levels.length);
  }

  async function nextCourse(c) {
    c.stats.coursesDone = (c.stats.coursesDone || 0) + 1;
    logAction(c, 'курс ' + currentCourse(c).title + ' пройден');
    c.cursor = { courseIdx: c.cursor.courseIdx + 1, levelIdx: 0, lessonIdx: 0, phase: 'course' };
    await save(c);
    if (c.cursor.courseIdx >= c.queue.length) return finishCampaign(c, 'все курсы пройдены');
    const next = currentCourse(c);
    await sleep(pageDelayForTempo(c.options.tempo));
    return go('/course/' + next.courseId);
  }

  async function finishCampaign(c, reason) {
    ensureState(c);
    c.active = false;
    c.finishedAt = nowTick();
    c.stopReason = reason;
    logAction(c, 'ГОТОВО: ' + reason);
    await save(c);
    // без уведомления о завершении — сразу показываем выбор тем заново
    uiSet(null);
    setTimeout(function () { go('/tactic'); }, 600);
  }

  // ------------------------------------------------------------------ урок

  async function decideTask(c) {
    const { courseId, taskId } = api.idsFromUrl();
    if (!courseId || !taskId) return;
    const puzzles = api.parsePuzzles();
    logAction(c, 'урок ' + taskId + ': пазлов на странице ' + puzzles.length);

    for (const p of puzzles) {
      if (!(await isPuzzlePerfect(taskId, p.puzzleId))) {
        await save(c);
        await sleep(pageDelayForTempo(c.options.tempo));
        return go(p.url);
      }
    }
    // все видимые решены — идём за полным списком на первый пазл (там #task_row)
    if (puzzles.length) {
      await save(c);
      await sleep(pageDelayForTempo(c.options.tempo));
      return go(puzzles[0].url);
    }
    return backToCourse(c, courseId);
  }

  async function backToCourse(c, courseId) {
    const id = courseId || (currentCourse(c) && currentCourse(c).courseId);
    if (!id) return finishCampaign(c, 'не знаю, куда возвращаться');
    await save(c);
    await sleep(pageDelayForTempo(c.options.tempo));
    return go('/course/' + id);
  }

  // ------------------------------------------------------------------ пазл

  // вызывается солвером после решения пазла (в т.ч. при перерешивании)
  async function onPuzzleSolved(info) {
    const c = await api.getCampaign();
    if (!c || !c.active) return { ok: false, reason: 'campaign-inactive' };
    ensureState(c);

    const taskId = String(info.taskId || '');
    const puzzleId = String(info.puzzleId || '');
    const stars = Math.max(0, Math.min(3, (info.stars | 0) || 0));
    const replay = !!info.replay;

    // при возобновлении (replay) статистику не удваиваем
    if (!replay) {
      c.stats.puzzlesSolved = (c.stats.puzzlesSolved || 0) + 1;
      c.state.perLesson[taskId] = (c.state.perLesson[taskId] | 0) + 1;
      logAction(c, 'решён пазл ' + puzzleId + ' (' + stars + '★)');
      await paintCampaign();
    }

    // ограничитель (тесты/лимит пользователя)
    const limit = c.options.maxPuzzlesPerLesson | 0;
    if (!replay && limit > 0 && (c.state.perLesson[taskId] | 0) >= limit) {
      logAction(c, 'лимит пазлов на урок (' + limit + ') достигнут — закрываю урок');
      const courseId = (currentCourse(c) || {}).courseId;
      c.state.doneLessons[courseKey(courseId, taskId)] = true;
      await save(c);
      return backToCourse(c, courseId);
    }

    // дальше по теме: полный список берём из #task_row
    const nav = api.parseTaskNav();
    if (!nav || !nav.length) {
      await save(c);
      return backToCourse(c);
    }
    c.state.totals[taskId] = nav.length;
    c.state.ids[taskId] = nav.map((p) => String(p.puzzleId));

    for (const p of nav) {
      if (!(await isPuzzlePerfect(taskId, p.puzzleId))) {
        await save(c);
        await sleep(pageDelayForTempo(c.options.tempo));
        return go(p.url);
      }
    }

    // тема закрыта
    const courseId = (currentCourse(c) || {}).courseId;
    c.state.doneLessons[courseKey(courseId, taskId)] = true;
    c.stats.lessonsDone = (c.stats.lessonsDone || 0) + 1;
    logAction(c, 'тема ' + taskId + ' закрыта (' + nav.length + ' пазлов)');
    await save(c);
    return backToCourse(c, courseId);
  }

  // ------------------------------------------------------------- контрольная

  async function onControlFinished(info) {
    const c = await api.getCampaign();
    if (!c || !c.active) return { ok: false };
    ensureState(c);
    const { taskId } = api.idsFromUrl();
    const passed = !!(info && info.passed);
    c.state.controls[taskId] = passed ? 'pass' : 'fail';
    logAction(c, 'контрольная ' + taskId + ': ' + (passed ? 'пройдена' : 'провалена'));
    await paintCampaign();

    if (!passed && c.options.stopOnControlFail !== false) {
      return stopCampaign('контрольная провалена: ' + taskId, { error: true });
    }
    await save(c);
    return backToCourse(c);
  }

  // ---------------------------------------------------------------- решатель

  async function startSolverIfNeeded() {
    for (let i = 0; i < 40; i++) {
      if (window.SCA_SOLVER && typeof window.SCA_SOLVER.start === 'function') break;
      await sleep(100);
    }
    if (!window.SCA_SOLVER) return false;
    const kind = pageKind();
    try {
      if (kind === 'puzzle') { window.SCA_SOLVER.start(); return true; }
      if (kind === 'control') { window.SCA_SOLVER.startExam(); return true; }
    } catch (e) {}
    return false;
  }

  // ------------------------------------------------------------------ выбор

  let deciding = false;

  async function decide() {
    if (deciding) return;
    deciding = true;
    try {
      await decideInner();
    } finally {
      deciding = false;
    }
  }

  async function decideInner() {
    const c = await api.getCampaign();
    if (!c || !c.active) return;
    ensureState(c);

    const kind = pageKind();
    if (kind === 'tactic') return; // ждём выбора пользователя

    try {
      if (kind === 'course') return await decideCourse(c);
      if (kind === 'task') return await decideTask(c);
      if (kind === 'puzzle') {
        const { taskId, puzzleId } = api.idsFromUrl();
        if (taskId && puzzleId && (await isPuzzlePerfect(taskId, puzzleId))) {
          // этот пазл уже закрыт — идём дальше по теме
          return await onPuzzleSolved({ taskId, puzzleId, stars: 3, replay: true });
        }
        return await startSolverIfNeeded();
      }
      if (kind === 'control') {
        const { taskId } = api.idsFromUrl();
        if (c.state.controls[taskId] === 'pass') return backToCourse(c);
        return await startSolverIfNeeded();
      }
    } catch (e) {
      c.stats.errors = (c.stats.errors | 0) + 1;
      logAction(c, 'сбой шага: ' + ((e && e.message) || e));
      await save(c);
      if (c.stats.errors >= 3) return stopCampaign('три сбоя подряд: ' + ((e && e.message) || e), { error: true });
    }
  }

  // -------------------------------------------------------------- плашка UI

  // ------------------------------------------------------------ единая панель

  // отдаём вид в панель решателя (SCA_UI монтируется content.js)
  function uiSet(view) {
    let tries = 0;
    (function attempt() {
      if (window.SCA_UI && window.SCA_UI.setCampaign) {
        window.SCA_UI.setCampaign(view);
        return;
      }
      if (tries++ < 40) setTimeout(attempt, 100);
    })();
  }

  function countPerfectSync(index, taskId) {
    const rec = index[String(taskId)];
    if (!rec) return 0;
    let n = 0;
    for (const p in rec) {
      if ((rec[p].stars | 0) >= 3) n++;
    }
    return n;
  }

  // вид «прогресс кампании»: процент по текущей теме или по уровню + счётчики
  async function paintCampaign() {
    const c = await api.getCampaign();
    if (!c) { uiSet(null); return; }
    ensureState(c);

    if (!c.active) {
      uiSet({
        mode: 'progress',
        title: 'Кампания завершена',
        meta: c.stats && c.stats.coursesDone ? 'курсов: ' + c.stats.coursesDone : '',
        percent: 100,
        barText: (c.stopReason || 'готово') + ' · решено ' + (c.stats.puzzlesSolved | 0),
        canStop: false,
      });
      return;
    }

    const { courseId, taskId } = api.idsFromUrl();
    const idx = await api.getIndex();
    let percent = null;
    let barText = 'идёт прохождение';

    if (taskId) {
      const nav = api.parseTaskNav();
      const total = (c.state.totals[taskId] | 0) || (nav ? nav.length : 0) || (api.parsePuzzles() || []).length;
      const solved = countPerfectSync(idx, taskId);
      if (total) {
        percent = (100 * solved) / total;
        barText = 'тема: ' + solved + '/' + total + ' пазлов с 3★';
      }
    }
    if (percent === null && courseId) {
      const levels = api.parseSyllabus();
      const lvl = levels[c.cursor.levelIdx];
      if (lvl) {
        const ls = (lvl.lessons || []).filter(function (l) { return !l.isControl; });
        const done = ls.filter(function (l) {
          return c.state.doneLessons[courseKey(courseId, l.taskId)];
        }).length;
        if (ls.length) {
          percent = (100 * done) / ls.length;
          barText = 'уровень ' + (c.cursor.levelIdx + 1) + ': уроки ' + done + '/' + ls.length;
        }
      }
    }

    const course = currentCourse(c);
    const parts = [];
    if (course) parts.push((c.cursor.courseIdx + 1) + '/' + c.queue.length + ' · ' + course.title);
    parts.push('ур. ' + (c.cursor.levelIdx + 1) + '/' + (c.options.levelsMode === 'all' ? '?' : c.options.levelsCount));
    parts.push('3★: ' + countPerfectSync(idx, taskId || '') );
    if (c.stats.errors) parts.push('сбоев ' + c.stats.errors);

    uiSet({
      mode: 'progress',
      title: 'Кампания: прохождение курсов',
      meta: parts.join(' · '),
      percent: percent,
      barText: barText,
      canStop: true,
    });
  }

  // вид «запуск»: все разделы (тактика / дебюты / эндшпиль / для начинающих)
  async function paintLauncher() {
    const groups = await loadAllCourses();
    const c = await api.getCampaign();
    const finished = !!c && !c.active;
    const selected = (!finished && c && c.queue)
      ? c.queue.map(function (q) { return { id: String(q.courseId), levels: q.levelsCount || 1 }; })
      : [];
    const cache = (await storageGet(K_LEVELS)) || {};
    const levelsFor = {};
    for (const id in cache) levelsFor[id] = cache[id].count;

    const total = groups.reduce(function (a, g) { return a + g.courses.length; }, 0);
    uiSet({
      mode: 'launcher',
      title: 'Прохождение курсов',
      meta: total + ' тем · ' + groups.length + ' разд.',
      groups: groups,
      selected: selected,
      levelsFor: levelsFor,
      options: (c && c.options) || { tempo: 'human', solveControls: false, resolveNotPerfect: true },
    });
  }

  // запуск из панели: opts = { courses:[{id,levels}], solveControls, tempo, resolveNotPerfect }
  async function startFromUI(opts) {
    const groups = await loadAllCourses();
    const map = {};
    for (const g of groups) {
      for (const c of g.courses) map[String(c.id)] = { title: c.title, section: g.title };
    }

    const picked = ((opts && opts.courses) || []).map(function (item) {
      const id = String(item && item.id != null ? item.id : item);
      const lv = item && item.levels != null ? item.levels : 1;
      const meta = map[id] || {};
      return {
        courseId: id,
        title: meta.title || id,
        section: meta.section || '',
        levelsCount: lv === 'all' ? 'all' : Math.max(1, lv | 0 || 1),
      };
    });
    if (!picked.length) return { ok: false, error: 'не выбран ни один курс' };

    const campaign = {
      v: 1,
      active: true,
      startedAt: Date.now(),
      options: {
        solveControls: !!(opts && opts.solveControls),
        resolveNotPerfect: !(opts && opts.resolveNotPerfect === false),
        tempo: (opts && opts.tempo) || 'human',
        maxPuzzlesPerLesson: 0,
        levelsCount: 1,
      },
      queue: picked,
      cursor: { courseIdx: 0, levelIdx: 0, lessonIdx: 0, phase: 'course' },
      stats: { coursesDone: 0, lessonsDone: 0, puzzlesSolved: 0, errors: 0 },
      state: { doneLessons: {}, totals: {}, ids: {}, controls: {}, perLesson: {} },
      lastActions: [],
      log: [],
    };
    await save(campaign);
    await paintCampaign();
    setTimeout(function () { go('/course/' + picked[0].courseId); }, 400);
    return { ok: true };
  }

  // подмешиваем движок в публичное API (мост читает api[op])
  api.decide = decide;
  api.stopCampaign = stopCampaign;
  api.onPuzzleSolved = onPuzzleSolved;
  api.onControlFinished = onControlFinished;
  api.getLastReport = function () { return storageGet('sca:lastReport'); };
  api.moveDelayForTempo = moveDelayForTempo;
  api.paintCampaign = paintCampaign;
  api.startFromUI = startFromUI;
  api.ensureLevels = ensureLevels;
  api.loadAllCourses = loadAllCourses;

  // ---------------------------------------------------------------- boot

  async function boot() {
    const kind = pageKind();
    if (kind === 'tactic') {
      await paintLauncher();
      return;
    }
    const c = await api.getCampaign();
    if (!c || !c.active) { uiSet(null); return; }
    await paintCampaign();
    await decide();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();