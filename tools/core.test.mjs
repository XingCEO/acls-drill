// 執行：node --test tools/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const C = require('../js/core.js');

const sandbox = { window: {} };
vm.runInNewContext(readFileSync(fileURLToPath(new URL('../data/questions.js', import.meta.url)), 'utf8'), sandbox);
const BANK = JSON.parse(JSON.stringify(sandbox.window.ACLS_BANK)); // 轉回本 realm，deepEqual 才能比較

const T0 = new Date(2026, 11, 12, 9, 0).getTime();
const { DAY, HOUR, MIN } = C;

test('題庫：120 題、每題 4 個選項、答案在範圍內、分類題數加總正確', () => {
  assert.equal(BANK.questions.length, 120);
  for (const q of BANK.questions) {
    assert.equal(q.opts.length, 4, `第 ${q.id} 題`);
    assert.ok(q.ans >= 0 && q.ans < 4, `第 ${q.id} 題`);
    assert.ok(q.exp.length > 0, `第 ${q.id} 題`);
  }
  assert.equal(BANK.categories.reduce((s, c) => s + c.count, 0), 120);
});

test('答錯：進錯題本、等級回到 1、10 分鐘後到期', () => {
  const { record, events } = C.applyAnswer(undefined, false, false, T0);
  assert.equal(record.wb, true);
  assert.equal(record.lv, 1);
  assert.equal(record.due, T0 + 10 * MIN);
  assert.equal(events.addedToWrongBook, true);
  assert.equal(events.remaining, 2);
});

test('錯題本：連續有把握答對 2 次才移出，同一輪的短期答對不升級', () => {
  let r = C.applyAnswer(undefined, false, false, T0).record;
  let res = C.applyAnswer(r, true, false, T0 + 2 * MIN); // 同輪再考答對
  assert.equal(res.record.wb, true);
  assert.equal(res.record.lv, 1);
  assert.equal(res.record.due, T0 + 2 * MIN + DAY);
  assert.equal(res.events.remaining, 1);
  res = C.applyAnswer(res.record, true, false, T0 + DAY + 3 * MIN); // 隔天答對
  assert.equal(res.record.wb, false);
  assert.equal(res.events.graduated, true);
  assert.equal(res.record.lv, 2);
});

test('猜對：不算連對、不升級、明天再考；之後答錯會清掉連對', () => {
  let r = C.applyAnswer(undefined, false, false, T0).record;
  r = C.applyAnswer(r, true, false, T0 + DAY).record; // s=1
  const guess = C.applyAnswer(r, true, true, T0 + 2 * DAY);
  assert.equal(guess.record.s, 1);
  assert.equal(guess.record.wb, true);
  assert.equal(guess.record.un, true);
  assert.equal(guess.record.lv, r.lv);
  assert.equal(guess.record.due, T0 + 3 * DAY);
  const wrong = C.applyAnswer(guess.record, false, false, T0 + 3 * DAY);
  assert.equal(wrong.record.s, 0);
  assert.equal(wrong.record.un, false);
});

test('一路答對：間隔 1、3、7、16、35 天，等級最高 5', () => {
  let r;
  let now = T0;
  const seen = [];
  for (let i = 0; i < 6; i++) {
    r = C.applyAnswer(r, true, false, now).record;
    seen.push((r.due - now) / DAY);
    now = r.due;
  }
  assert.deepEqual(seen, [1, 3, 7, 16, 35, 35]);
  assert.equal(C.status(r), 'mastered');
});

test('星星：答對一次一顆、最多 5 顆、答錯歸零、猜對不加', () => {
  let r;
  const seen = [];
  for (let i = 0; i < 7; i++) {
    r = C.applyAnswer(r, true, false, T0 + i * DAY).record;
    seen.push(C.stars(r));
  }
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 5, 5]);
  assert.equal(C.stars(C.applyAnswer(r, true, true, T0 + 8 * DAY).record), 5);
  r = C.applyAnswer(r, false, false, T0 + 9 * DAY).record;
  assert.equal(C.stars(r), 0);
  assert.equal(C.stars(C.applyAnswer(r, true, true, T0 + 10 * DAY).record), 0);
  assert.equal(C.stars(C.applyAnswer(r, true, false, T0 + 10 * DAY).record), 1);
  assert.equal(C.stars(undefined), 0);
});

test('收藏狀態不會被作答覆蓋', () => {
  const r = C.applyAnswer({ ...C.blankRecord(), star: true }, false, false, T0).record;
  assert.equal(r.star, true);
});

test('錯題本移出條件可設定：1 次就移出、3 次要連對 3 次', () => {
  const wrong = C.applyAnswer(undefined, false, false, T0).record;
  const once = C.applyAnswer(wrong, true, false, T0 + MIN, 1);
  assert.equal(once.record.wb, false);
  assert.equal(once.events.graduated, true);
  let r = wrong;
  for (let i = 1; i <= 2; i++) {
    const res = C.applyAnswer(r, true, false, T0 + i * DAY, 3);
    assert.equal(res.record.wb, true);
    assert.equal(res.events.remaining, 3 - i);
    r = res.record;
  }
  assert.equal(C.applyAnswer(r, true, false, T0 + 3 * DAY, 3).events.graduated, true);
});

test('選項洗牌：「以上皆是」固定原位、詳解引用字母的題目不洗牌、結果是排列', () => {
  const rng = C.mulberry32(7);
  const q109 = BANK.questions.find((q) => q.id === 109);
  assert.deepEqual(q109.pin, [2, 3]);
  for (let i = 0; i < 50; i++) {
    const o = C.optionOrder(q109, true, rng);
    assert.equal(o[2], 2);
    assert.equal(o[3], 3);
    assert.deepEqual([...o].sort(), [0, 1, 2, 3]);
  }
  const q116 = BANK.questions.find((q) => q.id === 116);
  assert.deepEqual(C.optionOrder(q116, true, rng), [0, 1, 2, 3]);
  const q1 = BANK.questions.find((q) => q.id === 1);
  const seenFirst = new Set();
  for (let i = 0; i < 80; i++) seenFirst.add(C.optionOrder(q1, true, rng)[0]);
  assert.equal(seenFirst.size, 4);
});

test('今日複習：到期的排前面，不足補新題，總數不超過設定', () => {
  const qs = BANK.questions;
  const records = {};
  records[qs[0].id] = { ...C.blankRecord(), n: 1, due: T0 - DAY };
  records[qs[1].id] = { ...C.blankRecord(), n: 1, due: T0 - HOUR };
  records[qs[2].id] = { ...C.blankRecord(), n: 1, due: T0 + DAY }; // 還沒到期
  const queue = C.buildReviewQueue(qs, records, T0, 10, C.mulberry32(1));
  assert.equal(queue.length, 10);
  assert.ok(queue.includes(qs[0].id) && queue.includes(qs[1].id));
  assert.ok(!queue.includes(qs[2].id));
  assert.equal(new Set(queue).size, 10);
  const onlyDue = C.buildReviewQueue(qs, records, T0, 1, C.mulberry32(1));
  assert.deepEqual(onlyDue, [qs[0].id]);
});

test('模擬考抽題：題數正確、不重複、每個分類都有按比例抽到', () => {
  const ids = C.stratifiedSample(BANK.questions, 50, C.mulberry32(3));
  assert.equal(ids.length, 50);
  assert.equal(new Set(ids).size, 50);
  const byCat = {};
  for (const id of ids) {
    const q = BANK.questions.find((x) => x.id === id);
    byCat[q.cat] = (byCat[q.cat] || 0) + 1;
  }
  for (const c of BANK.categories) {
    const exact = (50 * c.count) / 120;
    assert.ok(byCat[c.id] >= Math.floor(exact) && byCat[c.id] <= Math.ceil(exact), `${c.name}: ${byCat[c.id]} vs ${exact}`);
  }
  assert.equal(C.stratifiedSample(BANK.questions, 999).length, 120);
});

test('答錯插回位置：隔 3 題，剩不夠就排最後', () => {
  assert.equal(C.requeuePosition(0, 20, 3), 4);
  assert.equal(C.requeuePosition(18, 20, 3), 20);
  assert.equal(C.requeuePosition(19, 20, 3), 20);
});

test('連續天數：今天沒作答從昨天算、中斷就停', () => {
  const at = (d, h = 10) => new Date(2026, 11, d, h).getTime();
  const now = at(12, 20);
  assert.equal(C.dayStreak([at(12), at(11), at(10), at(8)], now), 3);
  assert.equal(C.dayStreak([at(11), at(10)], now), 2);
  assert.equal(C.dayStreak([at(9)], now), 0);
  assert.equal(C.dayStreak([], now), 0);
});
