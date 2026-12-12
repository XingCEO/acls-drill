// 排題與記憶排程的核心邏輯（不碰 DOM，可在 Node 測試）
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ACLSCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  // Leitner 間隔：等級 1→1 天、2→3 天、3→7 天、4→16 天、5→35 天
  const INTERVALS = [0, 1 * DAY, 3 * DAY, 7 * DAY, 16 * DAY, 35 * DAY];
  const MAX_LEVEL = 5;
  const MASTER_LEVEL = 4; // 等級 4 以上算「精熟」
  const GRADUATE_STREAK = 2; // 錯題本：連續答對 2 次移出
  const WRONG_RETRY = 10 * MIN; // 答錯後 10 分鐘就算到期
  const RELEARN_WINDOW = 6 * HOUR; // 答錯後 6 小時內答對，只算短期記憶，不升級

  function blankRecord() {
    // n 作答次數、c 答對、w 答錯、s 連對（有把握的）、lv 等級、due 到期時間、t 上次作答
    // wb 在錯題本、un 上次是猜對的、star 收藏、lw 上次答錯時間
    return { n: 0, c: 0, w: 0, s: 0, lv: 0, due: 0, t: 0, wb: false, un: false, star: false, lw: 0 };
  }

  // graduate：錯題本要連續答對幾次才移出（預設 2，設定頁可改 1～3）
  function applyAnswer(prev, ok, unsure, now, graduate) {
    const need = graduate || GRADUATE_STREAK;
    const r = Object.assign(blankRecord(), prev || {});
    const events = {};
    r.n += 1;
    r.t = now;
    if (!ok) {
      r.w += 1;
      r.s = 0;
      r.lv = 1;
      r.due = now + WRONG_RETRY;
      r.un = false;
      r.lw = now;
      if (!r.wb) events.addedToWrongBook = true;
      r.wb = true;
    } else if (unsure) {
      // 猜對：不升級、不算連對，明天再考
      r.c += 1;
      r.un = true;
      r.lv = Math.max(1, r.lv);
      r.due = now + DAY;
    } else {
      r.c += 1;
      r.un = false;
      r.s += 1;
      if (r.lw && now - r.lw < RELEARN_WINDOW) {
        r.lv = 1;
        r.due = now + DAY;
      } else {
        r.lv = Math.min(MAX_LEVEL, r.lv + 1);
        r.due = now + INTERVALS[r.lv];
      }
      if (r.wb && r.s >= need) {
        r.wb = false;
        events.graduated = true;
      }
    }
    if (r.wb) events.remaining = Math.max(0, need - r.s);
    return { record: r, events };
  }

  // 星星：有把握地答對一次一顆，最多 5 顆；答錯歸零；猜對不加（就是連對次數，上限 5）
  const MAX_STARS = 5;
  function stars(r) {
    return r ? Math.min(MAX_STARS, r.s || 0) : 0;
  }

  function isDue(r, now) {
    return !!r && r.n > 0 && r.due <= now;
  }

  function status(r) {
    if (!r || !r.n) return 'new';
    if (r.wb) return 'wrong';
    if (r.lv >= MASTER_LEVEL) return 'mastered';
    return 'learning';
  }

  function shuffle(arr, rng) {
    const rand = rng || Math.random;
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  }

  // 回傳「顯示位置 → 原始選項索引」；「以上皆是」這類選項固定在原位
  function optionOrder(q, shuffleOn, rng) {
    const idx = q.opts.map((_, i) => i);
    if (!shuffleOn || q.noShuffle) return idx;
    const pinned = new Set(q.pin || []);
    const mixed = shuffle(idx.filter((i) => !pinned.has(i)), rng);
    return idx.map((i) => (pinned.has(i) ? i : mixed.shift()));
  }

  // 今日複習：先排到期最久的，不足再補沒做過的，最後打散（交錯練習）
  function buildReviewQueue(questions, records, now, size, rng) {
    const due = questions
      .filter((q) => isDue(records[q.id], now))
      .sort((a, b) => records[a.id].due - records[b.id].due)
      .slice(0, size)
      .map((q) => q.id);
    const fresh = shuffle(
      questions.filter((q) => !records[q.id] || !records[q.id].n).map((q) => q.id),
      rng
    ).slice(0, Math.max(0, size - due.length));
    return shuffle(due.concat(fresh), rng);
  }

  // 模擬考：依各分類題數比例抽題（最大餘數法）
  function stratifiedSample(questions, size, rng) {
    const all = questions.map((q) => q.id);
    if (size >= all.length) return shuffle(all, rng);
    const groups = new Map();
    for (const q of questions) {
      if (!groups.has(q.cat)) groups.set(q.cat, []);
      groups.get(q.cat).push(q.id);
    }
    const alloc = [];
    for (const ids of groups.values()) {
      const exact = (size * ids.length) / all.length;
      alloc.push({ ids, take: Math.floor(exact), rem: exact - Math.floor(exact), tie: (rng || Math.random)() });
    }
    let left = size - alloc.reduce((s, a) => s + a.take, 0);
    alloc
      .slice()
      .sort((a, b) => b.rem - a.rem || a.tie - b.tie)
      .forEach((a) => {
        if (left > 0 && a.take < a.ids.length) {
          a.take += 1;
          left -= 1;
        }
      });
    const picked = [];
    for (const a of alloc) picked.push(...shuffle(a.ids, rng).slice(0, a.take));
    return shuffle(picked, rng);
  }

  // 答錯的題目插回佇列：隔 gap 題後再出現；剩下不夠就排在最後
  function requeuePosition(pos, queueLength, gap) {
    return Math.min(pos + 1 + (gap == null ? 3 : gap), queueLength);
  }

  function dayKey(t) {
    const d = new Date(t);
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  }

  // 連續有作答的天數（今天還沒作答時，從昨天往回算）
  function dayStreak(timestamps, now) {
    const days = new Set(timestamps.map(dayKey));
    const d = new Date(now);
    d.setHours(12, 0, 0, 0);
    if (!days.has(dayKey(d.getTime()))) d.setDate(d.getDate() - 1);
    let n = 0;
    while (days.has(dayKey(d.getTime()))) {
      n += 1;
      d.setDate(d.getDate() - 1);
    }
    return n;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  return {
    MIN, HOUR, DAY, INTERVALS, MAX_LEVEL, MASTER_LEVEL, GRADUATE_STREAK, WRONG_RETRY, RELEARN_WINDOW,
    MAX_STARS, stars, blankRecord, applyAnswer, isDue, status, shuffle, optionOrder, buildReviewQueue,
    stratifiedSample, requeuePosition, dayKey, dayStreak, mulberry32,
  };
});
