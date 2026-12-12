// テストの部品（すべて架空のデータ）
import { readFileSync } from 'node:fs';
import { IDBFactory } from 'fake-indexeddb';
import { openDb } from '../js/db.js';

/** ローカル時刻のミリ秒（月は 1〜12） */
export const at = (y, m, d, h = 12, mi = 0) => new Date(y, m - 1, d, h, mi).getTime();

export const samplePackText = () => readFileSync(new URL('../samples/sample-pack.json', import.meta.url), 'utf8');
export const samplePack = () => JSON.parse(samplePackText());

/** テストごとに空の保存先を作って開く */
export const freshDb = () => openDb({ factory: new IDBFactory() });

/**
 * 分析・キュー用の小さな試験。'1.10' は '1.1' の頭で始まるが、別の分野（数え間違いの確認用）
 * 重要度：分野 1.1 = 3+1 = 4、1.2 = 2、1.10 = 2 → 平均 8/3 でならすと 1.5、0.75、0.75
 */
export const exam = {
  areas: [
    ['1.1', '分野A'],
    ['1.2', '分野B'],
    ['1.10', '分野C'],
  ],
  topics: { '1.1.1': 'A-1', '1.1.2': 'A-2', '1.2.1': 'B-1', '1.10.1': 'C-1' },
  weights: { '1.1.1': 3, '1.1.2': 1, '1.2.1': 2, '1.10.1': 2 },
};

/** 問題を作る：q('a', 3, '1.1.1') → a1〜a3 */
export const qs = (prefix, n, t, extra = {}) =>
  Array.from({ length: n }, (_, i) => ({ qid: `p:${prefix}${i + 1}`, packId: 'p', t, ...extra }));

/** 回答を作る */
export const att = (qid, result, ts, extra = {}) => ({ qid, result, ts, conf: null, ...extra });

/**
 * 架空の「今夜のパック」（設計書 26 の形：id tonight・今日の1セットだけ・問題 id に日付）。
 * day は 'YYYY-MM-DD'、n は問題の数。中身は架空の計算問題（選択と記述）
 */
export function tonightPack({ day = '2026-12-13', n = 3, version } = {}) {
  const d = day.replaceAll('-', '');
  const qs = Array.from({ length: n }, (_, i) => {
    const id = `tonight:${d}-${String(i + 1).padStart(3, '0')}`;
    return i % 2 === 0
      ? { id, t: '1.1', k: 's', q: `（架空${i + 1}）${i + 2} × 3 はいくつか。`, o: [String((i + 2) * 3), String((i + 2) * 3 + 1)], a: [0], e: `${i + 2} × 3 = ${(i + 2) * 3}` }
      : { id, t: '1.2', k: 'w', q: `（架空${i + 1}）${i + 10} ÷ 2 を半角の数で答えよ。`, a: [String((i + 10) / 2)], e: `${i + 10} ÷ 2 = ${(i + 10) / 2}` };
  });
  return {
    format: 1,
    id: 'tonight',
    title: '今夜のパック',
    version: version ?? `${day}T17:00`,
    exam: { title: '今夜のパック', areas: [['1', '計算（架空）']], topics: { '1.1': 'かけ算', '1.2': 'わり算' } },
    sets: [{ name: day, qs }],
  };
}
export const tonightPackText = (opts) => JSON.stringify(tonightPack(opts));
