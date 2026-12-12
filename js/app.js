(() => {
  'use strict';

  const BANK = window.ACLS_BANK;
  const C = window.ACLSCore;
  const app = document.getElementById('app');
  if (!BANK || !C) {
    app.innerHTML = '<p class="fatal">題庫沒有載入。請確認 data/questions.js 與 js/core.js 都還在，且和 index.html 保持原本的資料夾結構。</p>';
    return;
  }

  const QUESTIONS = BANK.questions;
  const QMAP = new Map(QUESTIONS.map((q) => [q.id, q]));
  const CATS = BANK.categories;
  const CATMAP = new Map(CATS.map((c) => [c.id, c]));
  const TOTAL = QUESTIONS.length;
  const LETTERS = 'ABCDEFGH';
  const STORE_KEY = 'acls-drill:v1';
  const LOG_CAP = 20000;
  const REQUEUE_GAP = 3;
  const REQUEUE_MAX = 3;
  const AUTO_NEXT_MS = 1100;

  const DEFAULTS = { sessionSize: 20, shuffle: true, requeue: true, autoNext: false, examSize: 50, examMinutes: 60, passPct: 84, graduate: 2 };

  /* ---------- 儲存 ---------- */

  function normalizeStore(d) {
    const s = { v: 1, q: {}, log: [], settings: { ...DEFAULTS } };
    if (!d || typeof d !== 'object') return s;
    if (d.q && typeof d.q === 'object') {
      for (const [k, r] of Object.entries(d.q)) {
        if (QMAP.has(Number(k)) && r && typeof r === 'object') s.q[k] = { ...C.blankRecord(), ...r };
      }
    }
    if (Array.isArray(d.log)) s.log = d.log.filter((e) => Array.isArray(e) && e.length >= 3).slice(-LOG_CAP);
    if (d.settings && typeof d.settings === 'object') {
      for (const k of Object.keys(DEFAULTS)) {
        if (typeof d.settings[k] === typeof DEFAULTS[k]) s.settings[k] = d.settings[k];
      }
    }
    return s;
  }

  function loadStore() {
    try {
      return normalizeStore(JSON.parse(localStorage.getItem(STORE_KEY) || 'null'));
    } catch (_) {
      return normalizeStore(null);
    }
  }

  let store = loadStore();
  let storageOk = true;
  const settings = () => store.settings;
  const graduateText = () => (settings().graduate === 1 ? '答對 1 次就移出' : `連續答對 ${settings().graduate} 次才移出`);

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(store));
      storageOk = true;
    } catch (_) {
      if (storageOk) toast('進度存不進瀏覽器（可能是無痕模式或空間已滿），關掉分頁就會遺失。可到「設定與備份」匯出。');
      storageOk = false;
    }
  }

  function record(id, ok, unsure) {
    const now = Date.now();
    const prev = store.q[id];
    const { record: next, events } = C.applyAnswer(prev, ok, unsure, now, settings().graduate);
    store.q[id] = next;
    store.log.push([now, id, ok ? 1 : 0, unsure ? 1 : 0]);
    if (store.log.length > LOG_CAP) store.log.splice(0, store.log.length - LOG_CAP);
    save();
    return { prev: prev ? { ...prev } : undefined, events };
  }

  function toggleStar(id) {
    const r = store.q[id] || C.blankRecord();
    r.star = !r.star;
    store.q[id] = r;
    save();
    return r.star;
  }

  /* ---------- 工具 ---------- */

  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const paras = (s) => esc(s).split(/\n+/).map((p) => `<p>${p}</p>`).join('');
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

  function humanDuration(ms) {
    if (ms < C.HOUR) return `${Math.max(1, Math.round(ms / C.MIN))} 分鐘`;
    if (ms < C.DAY) return `${Math.round(ms / C.HOUR)} 小時`;
    return `${Math.round(ms / C.DAY)} 天`;
  }

  function clock(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(s / 60);
    return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  function counts() {
    const now = Date.now();
    const out = { due: 0, fresh: 0, wrong: 0, unsure: 0, star: 0, mastered: 0, often: 0, stars: 0, full: 0, unfull: 0, byStars: [0, 0, 0, 0, 0, 0] };
    for (const q of QUESTIONS) {
      const r = store.q[q.id];
      const st = C.stars(r);
      out.stars += st;
      out.byStars[st]++;
      if (st === C.MAX_STARS) out.full++; else out.unfull++;
      if (r && r.star) out.star++;
      if (!r || !r.n) { out.fresh++; continue; }
      if (C.isDue(r, now)) out.due++;
      if (r.wb) out.wrong++;
      if (r.un) out.unsure++;
      if (r.w >= 2) out.often++;
      if (r.lv >= C.MASTER_LEVEL) out.mastered++;
    }
    return out;
  }

  function catStars(catId) {
    const t = { stars: 0, full: 0, wrong: 0 };
    for (const q of QUESTIONS) {
      if (q.cat !== catId) continue;
      const r = store.q[q.id];
      const st = C.stars(r);
      t.stars += st;
      if (st === C.MAX_STARS) t.full++;
      if (r && r.wb) t.wrong++;
    }
    return t;
  }

  const starBar = (n) => `<span class="stars" role="img" aria-label="${n} 顆星（最多 ${C.MAX_STARS} 顆）">${'★'.repeat(n)}<span class="stars-off">${'★'.repeat(C.MAX_STARS - n)}</span></span>`;
  const BOOKMARK = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6.5 3.5h11v17l-5.5-3.8-5.5 3.8z"/></svg>';

  let toastTimer = null;
  function toast(msg) {
    let el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  /* ---------- 節律條 ---------- */

  const BEAT = 30;
  const FILL_BEATS = 44;

  function beatPath(kind, x, seed) {
    const X = (n) => +(x + n).toFixed(1);
    if (kind === 'ok') {
      return `M${X(0)} 36H${X(4)}Q${X(5.5)} 31 ${X(7)} 36H${X(10)}L${X(11)} 39L${X(13)} 7L${X(15)} 49L${X(16)} 36H${X(19)}Q${X(22.5)} 27 ${X(26)} 36H${X(30)}`;
    }
    if (kind === 'unsure') {
      return `M${X(0)} 36H${X(4)}Q${X(5.5)} 33 ${X(7)} 36H${X(10)}L${X(11)} 38L${X(13)} 21L${X(15)} 42L${X(16)} 36H${X(19)}Q${X(22.5)} 31 ${X(26)} 36H${X(30)}`;
    }
    if (kind === 'wrong') {
      const rnd = C.mulberry32(seed * 2654435761);
      let d = `M${X(0)} 36`;
      for (let k = 1; k <= 9; k++) {
        const amp = 5 + rnd() * 15;
        d += `L${X(k * 3)} ${(36 + (k % 2 ? -amp : amp * 0.75)).toFixed(1)}`;
      }
      return `${d}L${X(30)} 36`;
    }
    return `M${X(0)} 36H${X(30)}`;
  }

  // beats: [{kind:'ok'|'unsure'|'wrong'|'flat', seed}]
  // fit：結果頁用，整輪壓縮進容器寬度（像加快走紙速度），不截掉前面的拍子
  function stripSVG(beats, { pending = false, animateLast = false, label = '', fit = false } = {}) {
    const list = fit ? beats.slice(-300) : beats.slice(-FILL_BEATS);
    const minBeats = fit ? 24 : FILL_BEATS;
    const pad = Math.max(0, minBeats - list.length - (pending ? 1 : 0));
    const items = [];
    for (let i = 0; i < pad; i++) items.push({ kind: 'flat' });
    items.push(...list);
    if (pending) items.push({ kind: 'pending' });
    const w = items.length * BEAT;
    const paths = items.map((b, i) => {
      const last = animateLast && i === items.length - (pending ? 2 : 1);
      const cls = `beat beat-${b.kind}${last ? ' draw' : ''}`;
      return `<path class="${cls}" d="${beatPath(b.kind, i * BEAT, b.seed || i + 1)}" pathLength="1"/>`;
    });
    const cursor = pending ? `<circle class="cursor" cx="${w - 2}" cy="36" r="3"/>` : '';
    const size = fit ? 'width="100%" preserveAspectRatio="none"' : `width="${w}"`;
    return `<svg class="trace${fit ? ' fit' : ''}" ${size} height="60" viewBox="0 0 ${w} 60" role="img" aria-label="${esc(label)}">${paths.join('')}${cursor}</svg>`;
  }

  const beatOf = (ok, unsure, seed) => ({ kind: ok ? (unsure ? 'unsure' : 'ok') : 'wrong', seed });

  /* ---------- 路由 ---------- */

  let session = null;
  let browse = { text: '', cat: '', filter: 'all' };
  let examReviewWrongOnly = false;

  function viewName() {
    return location.hash.replace(/^#\/?/, '') || 'home';
  }

  function go(view, replace) {
    const hash = view === 'home' ? '#/' : `#/${view}`;
    if (replace) {
      history.replaceState(null, '', hash);
      render();
    } else if (location.hash === hash || (view === 'home' && !location.hash)) {
      render();
    } else {
      location.hash = hash;
    }
  }

  const VIEWS = {
    home: viewHome,
    quiz: viewQuiz,
    result: viewResult,
    exam: viewExam,
    'exam-result': viewExamResult,
    flash: viewFlash,
    browse: viewBrowse,
    settings: viewSettings,
  };

  function resolveView() {
    const v = viewName();
    const ok = {
      quiz: session && session.kind === 'practice' && !session.done,
      result: session && session.kind === 'practice' && session.done,
      exam: session && session.kind === 'exam' && !session.submitted,
      'exam-result': session && session.kind === 'exam' && session.submitted,
      flash: session && session.kind === 'flash',
    };
    if (v in ok && !ok[v]) return 'home';
    return VIEWS[v] ? v : 'home';
  }

  let lastView = null;
  function render() {
    cancelAutoNext();
    const v = resolveView();
    if (v !== viewName() && !(v === 'home' && !location.hash)) history.replaceState(null, '', v === 'home' ? '#/' : `#/${v}`);
    app.innerHTML = VIEWS[v]();
    app.dataset.view = v;
    document.title = { home: 'ACLS 刷題', browse: '題庫瀏覽｜ACLS 刷題', settings: '設定與備份｜ACLS 刷題', exam: '模擬考｜ACLS 刷題', flash: '背題｜ACLS 刷題' }[v] || 'ACLS 刷題';
    if (v !== lastView) window.scrollTo(0, 0);
    lastView = v;
    afterRender(v);
  }

  function afterRender(v) {
    if (v === 'browse') renderBrowseList();
    if (v === 'quiz' && session.cur.chosen !== null) {
      const nb = document.getElementById('next-btn');
      if (nb) nb.focus({ preventScroll: true });
    }
    if (v === 'exam') updateTimer();
  }

  /* ---------- 首頁 ---------- */

  function viewHome() {
    const k = counts();
    const now = Date.now();
    const s = settings();
    const todayKey = C.dayKey(now);
    const todayAnswers = store.log.filter((e) => C.dayKey(e[0]) === todayKey).length;
    const recent = store.log.slice(-FILL_BEATS).map((e, i) => beatOf(e[2], e[3], e[1] * 31 + i));
    const answeredTotal = store.log.length;
    const correctTotal = store.log.reduce((a, e) => a + e[2], 0);
    const streak = C.dayStreak(store.log.map((e) => e[0]), now);
    const reviewN = Math.min(s.sessionSize, k.due + k.fresh);
    const maxStars = TOTAL * C.MAX_STARS;

    const resume = session && !session.done && !session.submitted && !session.finished
      ? `<button class="btn ghost" data-action="resume">繼續剛才的${esc(session.title)}（第 ${session.pos + 1} 題）</button>`
      : '';

    const stats = answeredTotal
      ? `總正確率 ${pct(correctTotal, answeredTotal)}%，今天作答 ${todayAnswers} 題，連續 ${streak} 天。`
      : '每題答對一次得一顆星，最多 5 顆，答錯歸零。';

    const chapters = CATS.map((c) => {
      const t = catStars(c.id);
      const p = pct(t.stars, c.count * C.MAX_STARS);
      return `<li class="chapter${p === 100 ? ' done' : ''}">
        <div class="ch-head"><span class="ch-name">${esc(c.name)}</span><span class="ch-pct">${p}<small>%</small></span></div>
        <div class="ch-bar" aria-hidden="true"><i style="width:${p}%"></i></div>
        <div class="ch-foot">
          <span class="ch-meta"><span class="ch-star">★</span> ${t.stars}／${c.count * C.MAX_STARS}　滿星 ${t.full}／${c.count} 題${t.wrong ? `　<span class="ch-wrong">錯題 ${t.wrong}</span>` : ''}</span>
          <span class="ch-btns">
            <button class="btn ghost small" data-action="flash-cat" data-cat="${c.id}" aria-label="背題：${esc(c.name)}">背題</button>
            <button class="btn primary small" data-action="start" data-mode="cat" data-cat="${c.id}" aria-label="作答：${esc(c.name)}">作答</button>
          </span>
        </div>
      </li>`;
    }).join('');

    const row = (attrs, name, desc, n, disabled) => `
      <li><button class="row" ${attrs} ${disabled ? 'disabled' : ''}>
        <span class="row-main"><span class="row-name">${name}</span><span class="row-desc">${desc}</span></span>
        <span class="row-n">${n}</span>
      </button></li>`;

    const tier = (n) => `<button class="tier" data-action="start" data-mode="starsN" data-n="${n}" ${k.byStars[n] ? '' : 'disabled'} aria-label="${n} 顆星的題，${k.byStars[n]} 題">
        <span>${n ? '★'.repeat(n) : '0 顆'}</span><b>${k.byStars[n]}</b></button>`;
    const tierRow = `
      <li class="row-tiers">
        <span class="row-main"><span class="row-name">依星星數刷</span><span class="row-desc">挑某個星星數的題目刷，0 顆包含沒做過和剛答錯的</span></span>
        <span class="tiers">${[0, 1, 2, 3, 4].map(tier).join('')}</span>
      </li>`;

    const others = [
      row('data-action="flash"', '背題模式', '全部 120 題直接看答案和詳解，照章節順序，不記入作答紀錄', TOTAL),
      row('data-action="start" data-mode="unfull"', '還沒滿星的題', '星星不到 5 顆的題目全部打散刷一輪', k.unfull, !k.unfull),
      tierRow,
      row('data-action="start" data-mode="review"', '今日複習', `間隔複習：到期 ${k.due} 題，不夠補新題，一輪 ${s.sessionSize} 題`, reviewN, !reviewN),
      row('data-action="start" data-mode="unsure"', '沒把握的題', '上次答對但按了「我是猜的」', k.unsure, !k.unsure),
      row('data-action="start" data-mode="star"', '收藏的題', '作答時按書籤收藏的題目', k.star, !k.star),
      row('data-action="start" data-mode="unseen"', '還沒做過的題', '從沒作答過的題目', k.fresh, !k.fresh),
    ].join('');

    return `
      <header class="masthead">
        <div class="brand">
          <h1>ACLS 刷題</h1>
          <p>${TOTAL} 題、${CATS.length} 個章節。進度存在這個瀏覽器裡。</p>
        </div>
        <nav class="topnav" aria-label="其他頁面">
          <a href="#/browse">題庫瀏覽</a>
          <a href="#/settings">設定與備份</a>
        </nav>
      </header>

      <section class="today" aria-labelledby="today-h">
        <div class="strip ecg">
          ${stripSVG(recent, { label: answeredTotal ? `最近 ${recent.length} 次作答的節律` : '還沒有作答紀錄' })}
          ${answeredTotal ? '' : '<p class="strip-note">目前是一直線。做完第一題就有心跳了。</p>'}
        </div>
        <div class="today-body">
          <div class="overall">
            <span class="ov-num">${pct(k.stars, maxStars)}<small>%</small></span>
            <div class="ov-text">
              <h2 id="today-h">總完成度</h2>
              <p><span class="ch-star">★</span> ${k.stars}／${maxStars} 顆星，滿星 ${k.full}／${TOTAL} 題。${stats}</p>
            </div>
          </div>
          <div class="today-actions">
            <button class="btn primary big" data-action="start" data-mode="all">狂刷全部 ${TOTAL} 題</button>
            <button class="btn ghost big" data-action="start" data-mode="wrong" ${k.wrong ? '' : 'disabled'}>只刷錯題（${k.wrong}）</button>
            ${resume}
          </div>
          <p class="legend">錯題本：答錯自動加入，${graduateText()}。${answeredTotal ? '<span class="lg lg-ok">高波：答對</span><span class="lg lg-unsure">矮波：猜對</span><span class="lg lg-wrong">亂波：答錯</span>' : ''}</p>
        </div>
      </section>

      <section aria-labelledby="ch-h">
        <h2 id="ch-h">章節</h2>
        <ul class="chapters">${chapters}</ul>
      </section>

      <section aria-labelledby="modes-h">
        <h2 id="modes-h">其他練習</h2>
        <div class="others">
          <ul class="rows">${others}</ul>
          <button class="exam-entry" data-action="exam">
            <span class="row-name">模擬考</span>
            <span class="row-desc">${s.examSize >= TOTAL ? `全部 ${TOTAL}` : s.examSize} 題依章節比例抽題，${s.examMinutes ? `限時 ${s.examMinutes} 分鐘，` : ''}交卷才看答案。及格線 ${s.passPct}%</span>
          </button>
        </div>
      </section>

      <footer class="foot">
        <p>${esc(BANK.source)}。題庫更新於 ${esc(BANK.builtAt)}。</p>
      </footer>`;
  }

  /* ---------- 練習 ---------- */

  function idsFor(mode, cat, n) {
    const all = QUESTIONS.map((q) => q.id);
    const R = (id) => store.q[id];
    switch (mode) {
      case 'review': return C.buildReviewQueue(QUESTIONS, store.q, Date.now(), settings().sessionSize);
      case 'all': return C.shuffle(all);
      case 'wrong': return C.shuffle(all.filter((id) => R(id) && R(id).wb));
      case 'often': return C.shuffle(all.filter((id) => R(id) && R(id).w >= 2));
      case 'starsN': return C.shuffle(all.filter((id) => C.stars(R(id)) === n));
      case 'unfull': return C.shuffle(all.filter((id) => C.stars(R(id)) < C.MAX_STARS));
      case 'unsure': return C.shuffle(all.filter((id) => R(id) && R(id).un));
      case 'star': return C.shuffle(all.filter((id) => R(id) && R(id).star));
      case 'unseen': return C.shuffle(all.filter((id) => !R(id) || !R(id).n));
      case 'cat': return C.shuffle(QUESTIONS.filter((q) => q.cat === cat).map((q) => q.id));
      default: return [];
    }
  }

  const MODE_TITLES = { review: '今日複習', all: '狂刷全部', wrong: '只刷錯題', often: '常錯的題', unsure: '沒把握的題', star: '收藏的題', unseen: '還沒做過的題', unfull: '還沒滿星的題' };

  function startPractice(mode, opts = {}) {
    const ids = opts.ids || idsFor(mode, opts.cat, opts.n);
    if (!ids.length) {
      toast('這裡目前沒有題目。');
      return;
    }
    stopTimer();
    session = {
      kind: 'practice',
      mode,
      cat: opts.cat,
      title: opts.title || (mode === 'cat' ? CATMAP.get(opts.cat).name : mode === 'starsN' ? `${opts.n} 顆星的題` : MODE_TITLES[mode]),
      queue: ids.slice(),
      origin: ids.slice(),
      startStars: ids.reduce((a, id) => a + C.stars(store.q[id]), 0),
      pos: 0,
      beats: [],
      first: new Map(),
      tries: new Map(),
      cur: null,
      animate: false,
      done: false,
    };
    prepareCurrent();
    go('quiz');
  }

  function prepareCurrent() {
    const id = session.queue[session.pos];
    session.cur = { id, order: C.optionOrder(QMAP.get(id), settings().shuffle), chosen: null, ok: null, unsure: false, prev: undefined, events: null, requeuedIn: 0, beat: -1 };
  }

  function choose(displayIdx) {
    const s = session;
    const cur = s.cur;
    if (!s || cur.chosen !== null || displayIdx >= cur.order.length) return;
    const q = QMAP.get(cur.id);
    cur.chosen = displayIdx;
    cur.ok = cur.order[displayIdx] === q.ans;
    const { prev, events } = record(cur.id, cur.ok, cur.ok && cur.unsure);
    cur.prev = prev;
    cur.events = events;
    if (!s.first.has(cur.id)) s.first.set(cur.id, cur.ok);
    s.beats.push(beatOf(cur.ok, cur.unsure, cur.id * 7 + s.beats.length));
    cur.beat = s.beats.length - 1;
    if (!cur.ok && settings().requeue) {
      const n = (s.tries.get(cur.id) || 0) + 1;
      s.tries.set(cur.id, n);
      if (n <= REQUEUE_MAX) {
        const at = C.requeuePosition(s.pos, s.queue.length, REQUEUE_GAP);
        s.queue.splice(at, 0, cur.id);
        cur.requeuedIn = at - s.pos;
      }
    }
    s.animate = true;
    render();
    s.animate = false;
    if (cur.ok && !cur.unsure && settings().autoNext) scheduleAutoNext();
  }

  // 作答前：標記沒把握；答對後：改判成「猜對」（撤銷剛才那筆紀錄再重記）
  function toggleUnsure() {
    const cur = session && session.cur;
    if (!cur) return;
    if (cur.chosen === null) {
      cur.unsure = !cur.unsure;
      render();
      return;
    }
    if (!cur.ok) return;
    cancelAutoNext();
    cur.unsure = !cur.unsure;
    const star = !!(store.q[cur.id] && store.q[cur.id].star);
    if (cur.prev) store.q[cur.id] = { ...cur.prev, star };
    else if (star) store.q[cur.id] = { ...C.blankRecord(), star };
    else delete store.q[cur.id];
    const last = store.log[store.log.length - 1];
    if (last && last[1] === cur.id) store.log.pop();
    cur.events = record(cur.id, true, cur.unsure).events;
    session.beats[cur.beat] = beatOf(true, cur.unsure, session.beats[cur.beat].seed);
    render();
  }

  function next() {
    const s = session;
    if (!s || s.kind !== 'practice' || s.cur.chosen === null) return;
    cancelAutoNext();
    s.pos += 1;
    if (s.pos >= s.queue.length) {
      s.done = true;
      go('result', true);
      return;
    }
    prepareCurrent();
    render();
    window.scrollTo(0, 0);
    const stem = document.getElementById('q-stem');
    if (stem) stem.focus({ preventScroll: true });
  }

  function endPractice() {
    if (!session) return go('home');
    if (session.first.size === 0) {
      session = null;
      return go('home');
    }
    session.done = true;
    go('result', true);
  }

  let autoTimer = null;
  function scheduleAutoNext() {
    cancelAutoNext();
    const bar = document.getElementById('next-btn');
    if (bar) bar.classList.add('counting');
    autoTimer = setTimeout(() => { autoTimer = null; next(); }, AUTO_NEXT_MS);
  }
  function cancelAutoNext() {
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = null;
    const bar = document.getElementById('next-btn');
    if (bar) bar.classList.remove('counting');
  }

  function viewQuiz() {
    const s = session;
    const cur = s.cur;
    const q = QMAP.get(cur.id);
    const answered = cur.chosen !== null;
    const before = answered ? cur.prev : store.q[cur.id];
    const starred = !!(store.q[cur.id] && store.q[cur.id].star);
    const remaining = s.queue.length - s.pos - 1;

    const opts = cur.order.map((orig, di) => {
      let cls = 'opt';
      let mark = '';
      if (answered) {
        if (orig === q.ans) { cls += ' is-correct'; mark = '<span class="opt-mark">正確答案</span>'; }
        else if (di === cur.chosen) { cls += ' is-wrong'; mark = '<span class="opt-mark">你的答案</span>'; }
        else cls += ' is-dim';
      }
      return `<li><button class="${cls}" data-action="choose" data-i="${di}" ${answered ? 'aria-disabled="true"' : ''}>
        <span class="opt-key">${LETTERS[di]}</span><span class="opt-txt">${esc(q.opts[orig])}</span>${mark}</button></li>`;
    }).join('');

    const history = before && before.n
      ? `答過 ${before.n} 次，錯 ${before.w} 次`
      : '第一次作答';

    const unsureBtn = !answered || cur.ok
      ? `<button class="unsure" data-action="unsure" aria-pressed="${cur.unsure}">我是猜的<kbd>G</kbd></button>`
      : '';

    return `
      <div class="quiz">
        <header class="bar-top">
          <button class="link" data-action="end">結束這輪</button>
          <p class="bar-title"><span>${esc(s.title)}</span><span class="bar-count">第 ${s.pos + 1} 題，還有 ${remaining} 題</span></p>
          <button class="bookmark" data-action="star" aria-pressed="${starred}" aria-label="收藏這題" title="收藏（S）">${BOOKMARK}</button>
        </header>
        <div class="strip ecg live">${stripSVG(s.beats, { pending: !answered, animateLast: s.animate, label: `這一輪已作答 ${s.beats.length} 次` })}</div>

        <article class="qcard">
          <p class="q-meta">${starBar(C.stars(before))}<span>${esc(CATMAP.get(q.cat).name)}</span><span>第 ${q.id} 題</span><span>${history}</span></p>
          <h2 id="q-stem" class="q-stem" tabindex="-1">${esc(q.q)}</h2>
          ${q.img ? `<figure class="q-fig ecg"><img src="${esc(q.img)}" alt="題目心律圖"></figure>` : ''}
          <ol class="opts">${opts}</ol>
          <div class="q-tools">${unsureBtn}${answered ? '' : '<span class="kbd-hint">按 1–4 或 A–D 作答</span>'}</div>
          <div class="feedback-wrap" aria-live="polite">${answered ? feedbackHTML(q, cur) : ''}</div>
        </article>

        ${answered ? `<div class="actionbar">
          <label class="auto"><input type="checkbox" name="autoNext" data-action="toggle-auto" ${settings().autoNext ? 'checked' : ''}> 答對自動下一題</label>
          <button id="next-btn" class="btn primary" data-action="next">${remaining ? '下一題' : '看這輪結果'}<kbd>Enter</kbd></button>
        </div>` : ''}
      </div>`;
  }

  function feedbackHTML(q, cur) {
    const correctDi = cur.order.indexOf(q.ans);
    const r = store.q[cur.id];
    const ev = cur.events || {};
    let head;
    let tone;
    if (!cur.ok) { head = `答錯了，正確答案是 ${LETTERS[correctDi]}`; tone = 'wrong'; }
    else if (cur.unsure) { head = '猜對了，這題先當作還不熟'; tone = 'unsure'; }
    else { head = '答對了'; tone = 'ok'; }

    const notes = [];
    if (ev.addedToWrongBook) notes.push('已加入錯題本。');
    else if (ev.graduated) notes.push(settings().graduate === 1 ? '已移出錯題本。' : `連續答對 ${settings().graduate} 次，已移出錯題本。`);
    else if (ev.remaining != null) notes.push(cur.ok && cur.unsure ? `還在錯題本：猜對不算連對，再有把握地答對 ${ev.remaining} 次才會移出。` : `還在錯題本：再連續答對 ${ev.remaining} 次就移出。`);
    if (cur.requeuedIn) notes.push(cur.requeuedIn === 1 ? '這題下一題會再考一次。' : `這題過 ${cur.requeuedIn - 1} 題後會再考一次。`);
    if (cur.ok && r) notes.push(`下次複習：${humanDuration(r.due - Date.now())}後。`);

    const sBefore = C.stars(cur.prev);
    const sAfter = C.stars(r);
    let starNote;
    if (!cur.ok) starNote = sBefore ? `星星歸零（原本 ${sBefore} 顆）` : '還是 0 顆星';
    else if (cur.unsure) starNote = '猜對不加星';
    else starNote = sAfter > sBefore ? `+1 顆星${sAfter === C.MAX_STARS ? '，滿星了' : ''}` : '已經滿星';

    return `<div class="feedback fb-${tone}">
      <p class="fb-head">${head}</p>
      <p class="fb-stars">${starBar(sAfter)}<span>${starNote}</span></p>
      ${notes.length ? `<p class="fb-notes">${notes.join('')}</p>` : ''}
      <div class="fb-exp"><h3>詳解</h3>${paras(q.exp)}</div>
    </div>`;
  }

  function viewResult() {
    const s = session;
    const answered = s.first.size;
    const right = [...s.first.values()].filter(Boolean).length;
    const wrongIds = [...s.first.entries()].filter(([, ok]) => !ok).map(([id]) => id);
    const list = wrongIds.map((id) => {
      const q = QMAP.get(id);
      return `<li><details><summary><span class="li-id">第 ${q.id} 題</span>${esc(q.q)}</summary>
        ${q.img ? `<figure class="q-fig ecg"><img src="${esc(q.img)}" alt="題目心律圖"></figure>` : ''}
        <p class="li-ans">正確答案：${esc(q.opts[q.ans])}</p>${paras(q.exp)}</details></li>`;
    }).join('');
    const unfinished = s.origin.filter((id) => !s.first.has(id)).length;
    const gained = s.origin.reduce((a, id) => a + C.stars(store.q[id]), 0) - s.startStars;
    return `
      <div class="result">
        <header class="bar-top">
          <a class="link" href="#/">回首頁</a>
          <p class="bar-title"><span>${esc(s.title)}：這一輪的結果</span></p>
          <span></span>
        </header>
        <div class="strip ecg">${stripSVG(s.beats, { label: `這一輪 ${s.beats.length} 次作答的節律`, fit: true })}</div>
        <section class="result-sum">
          <p class="big-line">第一次就答對 <b>${right}</b>／${answered} 題（${pct(right, answered)}%）</p>
          <p class="sub-line">這輪星星 ${gained >= 0 ? `+${gained}` : gained} 顆。${wrongIds.length ? `答錯的 ${wrongIds.length} 題已放進錯題本。` : '這一輪沒有答錯。'}${unfinished ? `還有 ${unfinished} 題沒做到。` : ''}</p>
          <div class="today-actions">
            ${wrongIds.length ? `<button class="btn primary" data-action="review-wrong">複習這輪錯題（${wrongIds.length} 題）</button>
            <button class="btn ghost" data-action="retry-wrong">錯題再做一次</button>` : ''}
            <button class="btn ${wrongIds.length ? 'ghost' : 'primary'}" data-action="again">${s.mode === 'review' ? '再排一輪今日複習' : '整輪再做一次'}</button>
            <a class="btn ghost" href="#/">回首頁</a>
          </div>
          ${wrongIds.length ? '<p class="hint">複習錯題會直接顯示答案和詳解，看完可以選擇把剛剛錯的再做一次。</p>' : ''}
        </section>
        ${wrongIds.length ? `<section><h2>這輪答錯的題目</h2><ul class="qlist">${list}</ul></section>` : ''}
      </div>`;
  }

  /* ---------- 背題模式 ---------- */

  // opts.redoTitle：看完後「再做一次」那一輪的名稱；opts.wrongReview：是不是在複習剛剛的錯題
  function startFlash(ids, title, opts = {}) {
    if (!ids.length) { toast('這裡目前沒有題目。'); return; }
    stopTimer();
    session = { kind: 'flash', title, queue: ids.slice(), pos: 0, finished: false, redoTitle: opts.redoTitle || title.replace(/^背題：/, ''), wrongReview: !!opts.wrongReview };
    go('flash');
  }

  function flashMove(step) {
    const s = session;
    if (!s || s.kind !== 'flash' || s.finished) return;
    const to = s.pos + step;
    if (to < 0) return;
    if (to >= s.queue.length) { finishFlash(); return; }
    s.pos = to;
    render();
    window.scrollTo(0, 0);
  }

  function finishFlash() {
    if (!session || session.kind !== 'flash') return;
    session.finished = true;
    render();
    window.scrollTo(0, 0);
  }

  function viewFlashDone() {
    const s = session;
    const n = s.queue.length;
    const seen = Math.min(n, s.pos + 1);
    const redoLabel = s.wrongReview ? `剛剛錯的 ${n} 題再做一次` : `這 ${n} 題做一次`;
    return `
      <div class="result">
        <header class="bar-top">
          <a class="link" href="#/">回首頁</a>
          <p class="bar-title"><span>${esc(s.title)}</span></p>
          <span></span>
        </header>
        <section class="result-sum">
          <p class="big-line">${seen === n ? `看完 <b>${n}</b> 題了` : `看了 <b>${seen}</b>／${n} 題`}</p>
          <p class="sub-line">${s.wrongReview ? '答案都看過了，接著把剛剛錯的題目實際再做一次，答對才會拿到星星。' : '接著實際作答一次，確認真的記住，答對才會拿到星星。'}</p>
          <div class="today-actions">
            <button class="btn primary" data-action="flash-redo">${redoLabel}</button>
            <button class="btn ghost" data-action="flash-again">再看一次</button>
            <a class="btn ghost" href="#/">回首頁</a>
          </div>
        </section>
      </div>`;
  }

  function viewFlash() {
    const s = session;
    if (s.finished) return viewFlashDone();
    const id = s.queue[s.pos];
    const q = QMAP.get(id);
    const r = store.q[id];
    const starred = !!(r && r.star);
    const last = s.pos === s.queue.length - 1;
    const opts = q.opts.map((o, i) => {
      const right = i === q.ans;
      return `<li><div class="opt ${right ? 'is-correct' : 'is-dim'}"><span class="opt-key">${LETTERS[i]}</span><span class="opt-txt">${esc(o)}</span>${right ? '<span class="opt-mark">正確答案</span>' : ''}</div></li>`;
    }).join('');
    const history = r && r.n ? `答過 ${r.n} 次，錯 ${r.w} 次` : '還沒作答過';
    return `
      <div class="quiz flash">
        <header class="bar-top">
          <button class="link" data-action="flash-end">結束</button>
          <p class="bar-title"><span>${esc(s.title)}</span><span class="bar-count">第 ${s.pos + 1}／${s.queue.length} 題</span></p>
          <button class="bookmark" data-action="flash-star" aria-pressed="${starred}" aria-label="收藏這題" title="收藏（S）">${BOOKMARK}</button>
        </header>
        <div class="flash-progress" role="progressbar" aria-label="看題進度" aria-valuemin="1" aria-valuemax="${s.queue.length}" aria-valuenow="${s.pos + 1}"><i style="width:${((s.pos + 1) / s.queue.length) * 100}%"></i></div>
        <article class="qcard">
          <p class="q-meta">${starBar(C.stars(r))}<span>${esc(CATMAP.get(q.cat).name)}</span><span>第 ${q.id} 題</span><span>${history}</span></p>
          <h2 id="q-stem" class="q-stem" tabindex="-1">${esc(q.q)}</h2>
          ${q.img ? `<figure class="q-fig ecg"><img src="${esc(q.img)}" alt="題目心律圖"></figure>` : ''}
          <ol class="opts">${opts}</ol>
          <div class="feedback fb-note"><div class="fb-exp"><h3>詳解</h3>${paras(q.exp)}</div></div>
          <p class="kbd-hint">← → 換題，S 收藏不熟的題目。</p>
        </article>
        <div class="actionbar">
          <button class="btn ghost" data-action="flash-prev" ${s.pos === 0 ? 'disabled' : ''}>上一題</button>
          <button class="btn primary" data-action="flash-next">${last ? (s.wrongReview ? '看完了，選下一步' : '看完了') : '下一題'}<kbd>→</kbd></button>
        </div>
      </div>`;
  }

  /* ---------- 模擬考 ---------- */

  function startExam() {
    const s = settings();
    const ids = C.stratifiedSample(QUESTIONS, Math.min(s.examSize, TOTAL));
    stopTimer();
    session = {
      kind: 'exam',
      title: '模擬考',
      queue: ids,
      pos: 0,
      orders: new Map(ids.map((id) => [id, C.optionOrder(QMAP.get(id), s.shuffle)])),
      answers: new Map(),
      startedAt: Date.now(),
      deadline: s.examMinutes ? Date.now() + s.examMinutes * C.MIN : 0,
      submitted: false,
      result: null,
    };
    examReviewWrongOnly = false;
    startTimer();
    go('exam');
  }

  let timer = null;
  function startTimer() {
    stopTimer();
    if (session && session.deadline) timer = setInterval(updateTimer, 1000);
  }
  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
  }
  function updateTimer() {
    if (!session || session.kind !== 'exam' || session.submitted || !session.deadline) return;
    const left = session.deadline - Date.now();
    if (left <= 0) {
      stopTimer();
      submitExam(true);
      return;
    }
    const el = document.getElementById('exam-timer');
    if (el) {
      el.textContent = clock(left);
      el.classList.toggle('urgent', left < 5 * C.MIN);
    }
  }

  function viewExam() {
    const s = session;
    const id = s.queue[s.pos];
    const q = QMAP.get(id);
    const order = s.orders.get(id);
    const picked = s.answers.get(id);
    const done = s.answers.size;
    const opts = order.map((orig, di) => `<li><button class="opt${picked === di ? ' is-picked' : ''}" data-action="pick" data-i="${di}" aria-pressed="${picked === di}">
      <span class="opt-key">${LETTERS[di]}</span><span class="opt-txt">${esc(q.opts[orig])}</span></button></li>`).join('');
    const grid = s.queue.map((qid, i) => `<button class="cell${s.answers.has(qid) ? ' filled' : ''}${i === s.pos ? ' here' : ''}" data-action="jump" data-i="${i}" aria-label="第 ${i + 1} 題${s.answers.has(qid) ? '，已作答' : ''}">${i + 1}</button>`).join('');
    const last = s.pos === s.queue.length - 1;
    return `
      <div class="quiz exam">
        <header class="bar-top">
          <button class="link" data-action="abandon">放棄</button>
          <p class="bar-title"><span>模擬考</span><span class="bar-count">第 ${s.pos + 1}／${s.queue.length} 題，已作答 ${done} 題</span></p>
          ${s.deadline ? `<span id="exam-timer" class="timer" aria-label="剩餘時間">${clock(s.deadline - Date.now())}</span>` : '<span class="timer muted">不限時</span>'}
        </header>
        <article class="qcard">
          <p class="q-meta"><span>${esc(CATMAP.get(q.cat).name)}</span></p>
          <h2 id="q-stem" class="q-stem" tabindex="-1">${esc(q.q)}</h2>
          ${q.img ? `<figure class="q-fig ecg"><img src="${esc(q.img)}" alt="題目心律圖"></figure>` : ''}
          <ol class="opts">${opts}</ol>
          <p class="kbd-hint">交卷前都可以改答案。按 1–4 作答，← → 換題。</p>
        </article>
        <details class="overview"><summary>題目總覽（灰底是已作答）</summary><div class="grid">${grid}</div></details>
        <div class="actionbar">
          <button class="btn ghost" data-action="prev" ${s.pos === 0 ? 'disabled' : ''}>上一題</button>
          ${last ? '' : '<button class="btn ghost" data-action="fwd">下一題</button>'}
          <button class="btn primary" data-action="submit">交卷</button>
        </div>
      </div>`;
  }

  function submitExam(timeUp) {
    const s = session;
    if (!s || s.kind !== 'exam' || s.submitted) return;
    if (!timeUp) {
      const blank = s.queue.length - s.answers.size;
      if (!confirm(blank ? `還有 ${blank} 題沒作答，沒作答的算錯。確定交卷？` : '確定交卷？')) return;
    }
    stopTimer();
    const items = s.queue.map((id) => {
      const q = QMAP.get(id);
      const chosen = s.answers.has(id) ? s.answers.get(id) : null;
      const ok = chosen !== null && s.orders.get(id)[chosen] === q.ans;
      if (chosen !== null) record(id, ok, false);
      return { id, chosen, ok };
    });
    const right = items.filter((x) => x.ok).length;
    s.result = { items, right, pct: pct(right, items.length), usedMs: Date.now() - s.startedAt, timeUp: !!timeUp };
    s.submitted = true;
    if (timeUp) toast('時間到，已自動交卷。');
    go('exam-result', true);
  }

  function viewExamResult() {
    const s = session;
    const res = s.result;
    const pass = res.pct >= settings().passPct;
    const beats = res.items.map((x, i) => (x.chosen === null ? { kind: 'flat' } : beatOf(x.ok, false, x.id * 13 + i)));
    const perCat = CATS.map((c) => {
      const mine = res.items.filter((x) => QMAP.get(x.id).cat === c.id);
      if (!mine.length) return '';
      const ok = mine.filter((x) => x.ok).length;
      return `<li><span class="pc-name">${esc(c.name)}</span><span class="pc-bar" aria-hidden="true"><i style="width:${pct(ok, mine.length)}%"></i></span><span class="pc-n">${ok}／${mine.length}</span></li>`;
    }).join('');
    const wrongIds = res.items.filter((x) => !x.ok).map((x) => x.id);
    const review = res.items.filter((x) => !examReviewWrongOnly || !x.ok).map((x) => {
      const q = QMAP.get(x.id);
      const order = s.orders.get(x.id);
      const mine = x.chosen === null ? '沒作答' : `${LETTERS[x.chosen]}. ${esc(q.opts[order[x.chosen]])}`;
      const correct = `${LETTERS[order.indexOf(q.ans)]}. ${esc(q.opts[q.ans])}`;
      return `<li class="${x.ok ? 'r-ok' : 'r-wrong'}"><details ${x.ok ? '' : 'open'}><summary><span class="li-id">${res.items.indexOf(x) + 1}</span>${esc(q.q)}</summary>
        ${q.img ? `<figure class="q-fig ecg"><img src="${esc(q.img)}" alt="題目心律圖"></figure>` : ''}
        <p class="li-ans">${x.ok ? `答對：${correct}` : `你的答案：${mine}<br>正確答案：${correct}`}</p>${paras(q.exp)}</details></li>`;
    }).join('');
    return `
      <div class="result">
        <header class="bar-top">
          <a class="link" href="#/">回首頁</a>
          <p class="bar-title"><span>模擬考結果</span></p>
          <span></span>
        </header>
        <div class="strip ecg">${stripSVG(beats, { label: '模擬考作答節律', fit: true })}</div>
        <section class="result-sum">
          <p class="big-line ${pass ? 'pass' : 'fail'}"><b>${res.right}</b>／${res.items.length} 題，${res.pct}%，${pass ? '及格' : '未達及格線'}</p>
          <p class="sub-line">及格線 ${settings().passPct}%。用時 ${clock(res.usedMs)}${res.timeUp ? '（時間到自動交卷）' : ''}。有作答的題目已記入進度，答錯的進錯題本。</p>
          <div class="today-actions">
            ${wrongIds.length ? `<button class="btn primary" data-action="exam-review-wrong">複習這次錯題（${wrongIds.length} 題）</button>
            <button class="btn ghost" data-action="exam-retry-wrong">錯題再做一次</button>` : ''}
            <button class="btn ghost" data-action="exam">再考一次</button>
            <a class="btn ghost" href="#/">回首頁</a>
          </div>
        </section>
        <section><h2>各分類表現</h2><ul class="percat">${perCat}</ul></section>
        <section>
          <div class="sec-head"><h2>逐題檢討</h2><label class="auto"><input type="checkbox" name="wrongOnly" data-action="exam-wrong-only" ${examReviewWrongOnly ? 'checked' : ''}> 只看答錯</label></div>
          <ul class="qlist">${review || '<li class="empty">全部答對，沒有要檢討的題目。</li>'}</ul>
        </section>
      </div>`;
  }

  /* ---------- 題庫瀏覽 ---------- */

  const FILTERS = [
    ['all', '全部'], ['wrong', '錯題本'], ['often', '常錯'], ['unsure', '沒把握'], ['star', '收藏'], ['new', '沒做過'], ['unfull', '未滿星'], ['full', '滿星'],
  ];

  function browseMatches() {
    const t = browse.text.trim().toLowerCase();
    return QUESTIONS.filter((q) => {
      const r = store.q[q.id];
      if (browse.cat && q.cat !== browse.cat) return false;
      switch (browse.filter) {
        case 'wrong': if (!(r && r.wb)) return false; break;
        case 'often': if (!(r && r.w >= 2)) return false; break;
        case 'unsure': if (!(r && r.un)) return false; break;
        case 'star': if (!(r && r.star)) return false; break;
        case 'new': if (r && r.n) return false; break;
        case 'unfull': if (C.stars(r) >= C.MAX_STARS) return false; break;
        case 'full': if (C.stars(r) < C.MAX_STARS) return false; break;
        default: break;
      }
      if (!t) return true;
      return (q.q + ' ' + q.opts.join(' ') + ' ' + q.exp).toLowerCase().includes(t) || String(q.id) === t;
    });
  }

  function viewBrowse() {
    const catOpts = CATS.map((c) => `<option value="${c.id}" ${browse.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    const chips = FILTERS.map(([k, label]) => `<button class="chip" data-action="filter" data-f="${k}" aria-pressed="${browse.filter === k}">${label}</button>`).join('');
    return `
      <div class="browse">
        <header class="bar-top">
          <a class="link" href="#/">回首頁</a>
          <p class="bar-title"><span>題庫瀏覽</span></p>
          <span></span>
        </header>
        <div class="filters">
          <label class="search"><span class="sr">搜尋題目</span><input type="search" id="browse-text" placeholder="搜尋題目、選項或詳解" value="${esc(browse.text)}"></label>
          <label class="select"><span class="sr">分類</span><select id="browse-cat"><option value="">所有分類</option>${catOpts}</select></label>
          <div class="chips" role="group" aria-label="作答狀態">${chips}</div>
        </div>
        <div id="browse-list"></div>
      </div>`;
  }

  function renderBrowseList() {
    const el = document.getElementById('browse-list');
    if (!el) return;
    const list = browseMatches();
    const items = list.map((q) => {
      const r = store.q[q.id];
      const badges = (r && r.wb ? '<span class="badge b-wrong">錯題本</span>' : '') + (r && r.star ? '<span class="badge b-star">已收藏</span>' : '');
      const opts = q.opts.map((o, i) => `<li class="${i === q.ans ? 'b-correct' : ''}"><span class="opt-key">${LETTERS[i]}</span>${esc(o)}</li>`).join('');
      const stat = r && r.n ? `答過 ${r.n} 次，對 ${r.c}、錯 ${r.w}。${r.t ? `上次作答 ${new Date(r.t).toLocaleDateString('zh-TW')}。` : ''}` : '還沒作答過。';
      return `<li><details>
        <summary><span class="li-id">${q.id}</span><span class="li-q">${esc(q.q)}<span class="li-tags">${starBar(C.stars(r))}${badges}</span></span></summary>
        <div class="li-body">
          ${q.img ? `<figure class="q-fig ecg"><img src="${esc(q.img)}" alt="題目心律圖"></figure>` : ''}
          <ol class="b-opts">${opts}</ol>
          ${paras(q.exp)}
          <p class="li-stat">${esc(CATMAP.get(q.cat).name)}。${stat}</p>
          <button class="btn ghost small" data-action="browse-star" data-id="${q.id}">${r && r.star ? '取消收藏' : '收藏這題'}</button>
        </div></details></li>`;
    }).join('');
    el.innerHTML = `
      <div class="sec-head"><p class="count">符合 ${list.length} 題</p>
      ${list.length ? `<span class="sec-actions"><button class="btn ghost small" data-action="browse-flash">背這 ${list.length} 題</button><button class="btn primary small" data-action="browse-drill">刷這 ${list.length} 題</button></span>` : ''}</div>
      <ul class="qlist browse-list">${items || '<li class="empty">沒有符合的題目。換個關鍵字或狀態試試。</li>'}</ul>`;
  }

  /* ---------- 設定 ---------- */

  function viewSettings() {
    const s = settings();
    const sel = (key, options) => `<select name="${key}" data-setting="${key}">${options.map(([v, label]) => `<option value="${v}" ${s[key] === v ? 'selected' : ''}>${label}</option>`).join('')}</select>`;
    const tog = (key) => `<input type="checkbox" name="${key}" data-setting="${key}" ${s[key] ? 'checked' : ''}>`;
    return `
      <div class="settings">
        <header class="bar-top">
          <a class="link" href="#/">回首頁</a>
          <p class="bar-title"><span>設定與備份</span></p>
          <span></span>
        </header>

        <section>
          <h2>練習</h2>
          <div class="field"><span>今日複習每輪題數</span>${sel('sessionSize', [[10, '10 題'], [20, '20 題'], [30, '30 題'], [50, '50 題']])}</div>
          <label class="field"><span>選項順序打亂<small>避免記成「這題選 C」。「以上皆是」這類選項會留在原位。</small></span>${tog('shuffle')}</label>
          <div class="field"><span>錯題本移出條件<small>考前衝刺可以改成答對 1 次就移出，錯題本清得比較快。</small></span>${sel('graduate', [[1, '答對 1 次'], [2, '連續答對 2 次'], [3, '連續答對 3 次']])}</div>
          <label class="field"><span>答錯的題目在同一輪再考<small>隔 ${REQUEUE_GAP} 題後再出現，同一題一輪最多重考 ${REQUEUE_MAX} 次。</small></span>${tog('requeue')}</label>
          <label class="field"><span>答對自動下一題<small>答對且沒按「我是猜的」時，約 1 秒後跳下一題，適合狂刷。</small></span>${tog('autoNext')}</label>
        </section>

        <section>
          <h2>模擬考</h2>
          <div class="field"><span>題數</span>${sel('examSize', [[25, '25 題'], [50, '50 題'], [TOTAL, `全部 ${TOTAL} 題`]])}</div>
          <div class="field"><span>時間限制</span>${sel('examMinutes', [[0, '不限時'], [30, '30 分鐘'], [45, '45 分鐘'], [60, '60 分鐘'], [90, '90 分鐘']])}</div>
          <label class="field"><span>及格線（%）<small>請依你的課程規定調整。</small></span><input type="number" name="passPct" min="1" max="100" step="1" data-setting="passPct" value="${s.passPct}"></label>
        </section>

        <section>
          <h2>備份與換裝置</h2>
          <p class="hint">進度只存在這個瀏覽器。換手機或電腦時，先在這裡匯出，再到另一台的同一頁匯入。</p>
          <div class="today-actions">
            <button class="btn ghost" data-action="export">匯出進度</button>
            <label class="btn ghost file">匯入進度<input type="file" name="import" accept="application/json,.json" id="import-file"></label>
          </div>
        </section>

        <section>
          <h2>排題規則</h2>
          <ul class="rules">
            <li><b>主動回想</b>：先作答再看解答，比反覆讀題更記得住。每題答完立刻看詳解。</li>
            <li><b>星星</b>：每題最多 5 顆。有把握地答對加 1 顆，答錯歸零重算，按了「我是猜的」不加。章節完成度＝拿到的星星÷滿分（題數×5）。</li>
            <li><b>間隔複習</b>：答對的題目依序在 1、3、7、16、35 天後再出現；答錯 10 分鐘後就到期。「今日複習」先排到期最久的題目，不足再補新題。</li>
            <li><b>同輪重考</b>：答錯的題目過 ${REQUEUE_GAP} 題後再考一次，直到答對。答錯後 6 小時內答對只算短期記憶，不會升級。</li>
            <li><b>錯題本</b>：答錯自動加入，${graduateText()}（猜對不算）。</li>
            <li><b>背題模式</b>：不作答直接看答案和詳解，適合考前快速翻過一遍；不記入作答紀錄。</li>
            <li><b>我是猜的</b>：猜對不算會。標了之後不升級、不算連對，明天再考。</li>
            <li><b>交錯練習</b>：各分類打散混著考，選項順序也打亂，逼自己真的看懂題目。</li>
            <li><b>模擬考</b>：依各分類題數比例抽題，交卷前不給答案，最接近正式考試的狀態。</li>
          </ul>
        </section>

        <section class="danger-zone">
          <h2>清除紀錄</h2>
          <p class="hint">刪掉這個瀏覽器裡所有作答紀錄、錯題本和收藏，設定會保留。建議先匯出備份。</p>
          <button class="btn danger" data-action="reset">清除所有作答紀錄</button>
        </section>
      </div>`;
  }

  function exportData() {
    const blob = new Blob([JSON.stringify({ app: 'acls-drill', exportedAt: new Date().toISOString(), ...store })], { type: 'application/json' });
    const a = document.createElement('a');
    const d = new Date();
    a.download = `ACLS刷題進度-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    a.href = URL.createObjectURL(blob);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('已匯出進度檔。');
  }

  function importData(file) {
    const reader = new FileReader();
    reader.onload = () => {
      let data;
      try { data = JSON.parse(reader.result); } catch (_) { data = null; }
      if (!data || typeof data.q !== 'object' || !Array.isArray(data.log)) {
        toast('這個檔案不是 ACLS 刷題的進度檔，沒有匯入。');
        return;
      }
      const n = Object.values(data.q).filter((r) => r && r.n).length;
      if (!confirm(`檔案裡有 ${n} 題的作答紀錄、${data.log.length} 筆作答。匯入會取代這個瀏覽器目前的進度，確定嗎？`)) return;
      store = normalizeStore(data);
      session = null;
      save();
      toast('已匯入進度。');
      render();
    };
    reader.readAsText(file);
  }

  /* ---------- 事件 ---------- */

  const actions = {
    start: (el) => startPractice(el.dataset.mode, { cat: el.dataset.cat, n: Number(el.dataset.n) || 0 }),
    resume: () => go(session.kind === 'exam' ? 'exam' : session.kind === 'flash' ? 'flash' : 'quiz'),
    choose: (el) => choose(Number(el.dataset.i)),
    unsure: () => toggleUnsure(),
    next: () => next(),
    end: () => endPractice(),
    star: () => {
      cancelAutoNext();
      const on = toggleStar(session.cur.id);
      toast(on ? '已收藏這題。' : '已取消收藏。');
      render();
    },
    'retry-wrong': () => {
      const ids = [...session.first.entries()].filter(([, ok]) => !ok).map(([id]) => id);
      startPractice('custom', { ids: C.shuffle(ids), title: '這輪答錯的題' });
    },
    again: () => {
      const s = session;
      if (s.mode === 'review') startPractice('review');
      else startPractice(s.mode, { ids: C.shuffle(s.origin), cat: s.cat, title: s.title });
    },
    exam: () => startExam(),
    pick: (el) => {
      session.answers.set(session.queue[session.pos], Number(el.dataset.i));
      render();
    },
    prev: () => { if (session.pos > 0) { session.pos--; render(); } },
    fwd: () => { if (session.pos < session.queue.length - 1) { session.pos++; render(); } },
    jump: (el) => { session.pos = Number(el.dataset.i); render(); },
    submit: () => submitExam(false),
    abandon: () => {
      if (!confirm('放棄這次模擬考？作答不會記錄。')) return;
      stopTimer();
      session = null;
      go('home');
    },
    'exam-retry-wrong': () => {
      const ids = session.result.items.filter((x) => !x.ok).map((x) => x.id);
      startPractice('custom', { ids: C.shuffle(ids), title: '模擬考答錯的題' });
    },
    filter: (el) => {
      browse.filter = el.dataset.f;
      document.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.f === browse.filter)));
      renderBrowseList();
    },
    'browse-star': (el) => {
      toggleStar(Number(el.dataset.id));
      renderBrowseList();
    },
    flash: () => startFlash(QUESTIONS.map((q) => q.id), '背題：全部', { redoTitle: '狂刷全部' }),
    'flash-cat': (el) => {
      const c = CATMAP.get(el.dataset.cat);
      startFlash(QUESTIONS.filter((q) => q.cat === c.id).map((q) => q.id), `背題：${c.name}`, { redoTitle: c.name });
    },
    'flash-redo': () => {
      const s = session;
      startPractice('custom', { ids: C.shuffle(s.queue), title: s.wrongReview ? '剛剛錯的再做一次' : s.redoTitle });
    },
    'flash-again': () => {
      session.finished = false;
      session.pos = 0;
      render();
      window.scrollTo(0, 0);
    },
    'review-wrong': () => {
      const ids = [...session.first.entries()].filter(([, ok]) => !ok).map(([id]) => id);
      startFlash(ids, '複習這輪錯題', { wrongReview: true });
    },
    'exam-review-wrong': () => {
      const ids = session.result.items.filter((x) => !x.ok).map((x) => x.id);
      startFlash(ids, '複習模擬考錯題', { wrongReview: true });
    },
    'browse-flash': () => startFlash(browseMatches().map((q) => q.id), '背題：題庫篩選', { redoTitle: '題庫篩選' }),
    'flash-prev': () => flashMove(-1),
    'flash-next': () => flashMove(1),
    'flash-end': () => finishFlash(),
    'flash-star': () => {
      const on = toggleStar(session.queue[session.pos]);
      toast(on ? '已收藏這題，之後可以在首頁「收藏的題」刷。' : '已取消收藏。');
      render();
    },
    'browse-drill': () => startPractice('custom', { ids: C.shuffle(browseMatches().map((q) => q.id)), title: '題庫篩選' }),
    export: () => exportData(),
    reset: () => {
      if (!confirm('確定清除所有作答紀錄、錯題本和收藏？這個動作無法復原。')) return;
      store = normalizeStore({ settings: store.settings });
      session = null;
      save();
      toast('已清除所有作答紀錄。');
      render();
    },
  };

  app.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled || el.tagName === 'INPUT') return;
    const fn = actions[el.dataset.action];
    if (fn) {
      e.preventDefault();
      fn(el, e);
    }
  });

  app.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.setting) {
      const key = el.dataset.setting;
      let val;
      if (el.type === 'checkbox') val = el.checked;
      else if (key === 'passPct') val = Math.min(100, Math.max(1, Math.round(Number(el.value) || DEFAULTS.passPct)));
      else val = Number(el.value);
      store.settings[key] = val;
      save();
      if (key === 'passPct') el.value = val;
      if (key === 'graduate') {
        render(); // 更新下方排題規則的說明
        const again = document.querySelector('[data-setting="graduate"]');
        if (again) again.focus({ preventScroll: true });
      }
      toast('設定已儲存。');
      return;
    }
    if (el.dataset.action === 'toggle-auto') {
      store.settings.autoNext = el.checked;
      save();
      if (!el.checked) cancelAutoNext();
      return;
    }
    if (el.dataset.action === 'exam-wrong-only') {
      examReviewWrongOnly = el.checked;
      render();
      return;
    }
    if (el.id === 'browse-cat') {
      browse.cat = el.value;
      renderBrowseList();
      return;
    }
    if (el.id === 'import-file' && el.files && el.files[0]) {
      importData(el.files[0]);
      el.value = '';
    }
  });

  app.addEventListener('input', (e) => {
    if (e.target.id === 'browse-text') {
      browse.text = e.target.value;
      renderBrowseList();
    }
  });

  // 自動下一題：碰到題目卡就取消倒數，讓人有時間看詳解
  app.addEventListener('pointerdown', (e) => {
    if (autoTimer && !e.target.closest('#next-btn')) cancelAutoNext();
  });

  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t.matches && t.matches('input[type="search"], input[type="number"], select, textarea')) return;
    const onControl = t.closest && t.closest('button, a, input, summary');
    const v = app.dataset.view;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const choiceIdx = '1234'.indexOf(key) >= 0 ? '1234'.indexOf(key) : 'abcd'.indexOf(key);

    if (v === 'quiz') {
      const cur = session.cur;
      if (cur.chosen === null && choiceIdx >= 0) { e.preventDefault(); choose(choiceIdx); return; }
      if (key === 'g') { e.preventDefault(); toggleUnsure(); return; }
      if (key === 's') { e.preventDefault(); actions.star(); return; }
      if (key === 'Escape') { e.preventDefault(); endPractice(); return; }
      if (cur.chosen !== null && (key === 'Enter' || key === ' ' || key === 'ArrowRight' || key === 'n')) {
        if ((key === 'Enter' || key === ' ') && onControl) return; // 讓按鈕自己處理，避免跳兩題
        e.preventDefault();
        next();
      }
      return;
    }
    if (v === 'flash') {
      if (session.finished) return;
      if (key === 'ArrowRight' || key === 'n' || ((key === 'Enter' || key === ' ') && !onControl)) { e.preventDefault(); flashMove(1); return; }
      if (key === 'ArrowLeft' || key === 'p') { e.preventDefault(); flashMove(-1); return; }
      if (key === 's') { e.preventDefault(); actions['flash-star'](); return; }
      if (key === 'Escape') { e.preventDefault(); finishFlash(); return; }
      return;
    }
    if (v === 'exam') {
      if (choiceIdx >= 0) { e.preventDefault(); session.answers.set(session.queue[session.pos], choiceIdx); render(); return; }
      if (key === 'ArrowLeft') { e.preventDefault(); actions.prev(); return; }
      if (key === 'ArrowRight') { e.preventDefault(); actions.fwd(); return; }
    }
  });

  window.addEventListener('hashchange', render);
  window.addEventListener('storage', (e) => {
    if (e.key === STORE_KEY && !session) { store = loadStore(); render(); }
  });

  render();
})();
