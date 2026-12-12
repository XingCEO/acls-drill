#!/usr/bin/env node
// 把 ACLS題庫.md 轉成網站用的 data/questions.js
// 用法：node tools/build-questions.mjs [題庫.md路徑]
// 題庫改了之後重跑一次即可；圖片網址會改成 media/ 底下的本地檔名。

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = process.argv[2] || join(root, 'ACLS題庫.md');
const out = join(root, 'data', 'questions.js');

const lines = readFileSync(src, 'utf8').replace(/\r\n?/g, '\n').split('\n');

const categories = [];
const questions = [];
const errors = [];
let cat = null;
let q = null;
let mode = null; // 'stem' | 'exp'

// 這類選項指涉其他選項，洗牌時要固定在原位置
const PINNED = /^(以上|兩者|皆是|皆非|都是|都不是)/;
// 詳解裡用字母指涉選項的題目，不洗牌，免得對不上
const LETTER_REF = /選項\s*[A-D]/;

function finish() {
  if (!q) return;
  const where = `第 ${q.id} 題`;
  if (q.opts.length !== 4) errors.push(`${where}：選項數量是 ${q.opts.length}，應為 4`);
  if (q.ans < 0) errors.push(`${where}：找不到答案`);
  if (!q.exp) errors.push(`${where}：沒有詳解`);
  q.q = q.q.trim();
  q.exp = q.exp.trim();
  q.pin = q.opts.map((t, i) => (PINNED.test(t) ? i : -1)).filter((i) => i >= 0);
  q.noShuffle = LETTER_REF.test(q.exp);
  questions.push(q);
  q = null;
}

for (const raw of lines) {
  const line = raw.trimEnd();
  let m;
  if ((m = line.match(/^## (.+)$/))) {
    finish();
    const name = m[1].replace(/（\d+\s*題）\s*$/, '').trim();
    if (name === '目錄') { cat = null; continue; }
    cat = { id: `c${categories.length + 1}`, name };
    categories.push(cat);
    continue;
  }
  if (!cat) continue;
  if ((m = line.match(/^### (\d+)\.\s*(.+)$/))) {
    finish();
    q = { id: Number(m[1]), cat: cat.id, q: m[2], img: null, opts: [], ans: -1, exp: '' };
    mode = 'stem';
    continue;
  }
  if (!q) continue;
  if ((m = line.match(/^!\[[^\]]*\]\(([^)]+)\)/))) {
    const file = basename(new URL(m[1], 'https://x/').pathname);
    if (!existsSync(join(root, 'media', file))) errors.push(`第 ${q.id} 題：media/${file} 不存在`);
    q.img = `media/${file}`;
    continue;
  }
  if ((m = line.match(/^- ([A-D])\.\s*(.+)$/))) {
    q.opts.push(m[2].trim());
    mode = null;
    continue;
  }
  if ((m = line.match(/^\*\*答案：\s*([A-D])\s*\*\*/))) {
    q.ans = 'ABCD'.indexOf(m[1]);
    continue;
  }
  if ((m = line.match(/^\*\*詳解：\*\*\s*(.*)$/))) {
    q.exp = m[1];
    mode = 'exp';
    continue;
  }
  if (line === '---') { mode = null; continue; }
  if (line && mode === 'exp') q.exp += '\n' + line;
  else if (line && mode === 'stem') q.q += '\n' + line;
}
finish();

const ids = new Set();
for (const x of questions) {
  if (ids.has(x.id)) errors.push(`題號 ${x.id} 重複`);
  ids.add(x.id);
}

if (errors.length) {
  console.error('題庫有問題，沒有輸出：\n- ' + errors.join('\n- '));
  process.exit(1);
}

const bank = {
  title: 'ACLS 題庫',
  source: '高級心臟救命術 課前練習題；解析依據 2025 AHA Guidelines for CPR and ECC',
  builtAt: new Date().toISOString().slice(0, 10),
  categories: categories.map((c) => ({ ...c, count: questions.filter((x) => x.cat === c.id).length })),
  questions,
};

writeFileSync(out, `// 由 tools/build-questions.mjs 自動產生，請改 ACLS題庫.md 後重跑，不要手改這個檔\nwindow.ACLS_BANK = ${JSON.stringify(bank, null, 1)};\n`);

const pinned = questions.filter((x) => x.pin.length).map((x) => x.id);
const fixed = questions.filter((x) => x.noShuffle).map((x) => x.id);
console.log(`完成：${questions.length} 題、${categories.length} 個分類 → ${out}`);
console.log(`固定位置選項的題目：${pinned.join(', ') || '無'}；不洗牌的題目：${fixed.join(', ') || '無'}`);
