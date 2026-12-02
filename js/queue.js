// 今日のキュー（設計書 5.3）。画面に依存しない純粋な関数
//
// 1. 期限が来た問題（due ≦ 今日）を、期限が古い順に
// 2. 目標に空きがあれば、新しい問題（間隔反復の状態がまだない問題）。弱点分野を優先し、同じ分野が続かないように混ぜる
// 3. 件数は「1日の目標」まで。「10分で終わる分」は fitMinutes で、1問あたりの時間（履歴の中央値）から数える
import { areaOf, areaStats, MIN_SOLVED, medianMs } from './stats.js';

/** まだわからない分野（解いた数が足りない）は、正答率 50% とみなして優先度を出す */
export const UNKNOWN_ACCURACY = 0.5;
/** よくできている分野も、新しい問題がまったく出なくならないように、重要度の 1 割は残す */
export const MIN_SHARE = 0.1;

const stateOf = (srs, qid) => (srs instanceof Map ? srs.get(qid) : srs?.[qid]) ?? null;

/** 分野ごとの、新しい問題を出す重み */
export function areaPriority(stat) {
  const acc = stat.reliable ? stat.accuracy : UNKNOWN_ACCURACY;
  return Math.max((1 - acc) * stat.importance, MIN_SHARE * stat.importance);
}

/**
 * 分野ごとの問題の列を、重みに比例して混ぜる（なめらかな重み付きラウンドロビン）。
 * 直前と同じ分野は、ほかの分野に残りがある限り選ばない。重みが同じなら、groups の並びが先のものから
 * @param {{ key: string, weight: number, items: any[] }[]} groups
 * @param {number} n 取り出す数
 */
export function interleave(groups, n) {
  const live = groups.map((g) => ({ ...g, items: [...g.items], cur: 0 })).filter((g) => g.items.length);
  const out = [];
  let last = null;
  while (out.length < n && live.length) {
    const total = live.reduce((s, g) => s + g.weight, 0);
    for (const g of live) g.cur += g.weight;
    let pick = null;
    for (const g of live) {
      if (live.length > 1 && g.key === last) continue;
      if (!pick || g.cur > pick.cur) pick = g;
    }
    pick.cur -= total;
    out.push(pick.items.shift());
    last = pick.key;
    if (!pick.items.length) live.splice(live.indexOf(pick), 1);
  }
  return out;
}

/**
 * 今日のキューを作る。
 * @param {object} p
 * @param {object[]} p.questions 対象の問題 { qid, packId, t, removed? }（この並びが、同じ分野の中での出す順になる）
 * @param {Map|object} p.srs qid → 間隔反復の状態
 * @param {object[]} [p.attempts] 履歴（分野の弱点を出すのに使う）
 * @param {object} [p.exams] packId → パックの exam（分野・重要度）
 * @param {string} p.today 'YYYY-MM-DD'（studyToday で求めた日付）
 * @param {number} p.goal 1日の目標（問題数）
 * @param {number} [p.doneToday] 今日すでに解いた数（目標から引く）
 * @returns {{ items: { qid: string, kind: 'due'|'new' }[], dueTotal: number, newAvailable: number }}
 */
export function buildQueue({ questions, srs, attempts = [], exams = {}, today, goal, doneToday = 0, minSolved = MIN_SOLVED }) {
  const active = questions.filter((q) => !q.removed);
  const order = new Map(active.map((q, i) => [q.qid, i]));
  const slots = Math.max(0, Math.floor(goal) - Math.max(0, doneToday));

  const due = active
    .filter((q) => {
      const s = stateOf(srs, q.qid);
      return s && s.due <= today;
    })
    .sort((a, b) => {
      const da = stateOf(srs, a.qid).due;
      const db = stateOf(srs, b.qid).due;
      return da < db ? -1 : da > db ? 1 : order.get(a.qid) - order.get(b.qid);
    });
  const fresh = active.filter((q) => !stateOf(srs, q.qid));

  const dueItems = due.slice(0, slots).map((q) => ({ qid: q.qid, kind: 'due' }));
  const newSlots = slots - dueItems.length;
  const newItems = newSlots > 0 ? pickNew(fresh, { questions, attempts, exams, minSolved }, newSlots) : [];

  return { items: [...dueItems, ...newItems.map((q) => ({ qid: q.qid, kind: 'new' }))], dueTotal: due.length, newAvailable: fresh.length };
}

// 新しい問題を、分野の弱点の重みで混ぜて n 問選ぶ
function pickNew(fresh, { questions, attempts, exams, minSolved }, n) {
  // パックごとに分野の集計を出して、分野の重みを決める
  const weights = new Map();
  for (const packId of new Set(fresh.map((q) => q.packId))) {
    const exam = exams[packId];
    if (!exam) continue;
    const qs = questions.filter((q) => q.packId === packId);
    const qids = new Set(qs.map((q) => q.qid));
    const stats = areaStats({ questions: qs, attempts: attempts.filter((a) => qids.has(a.qid)), exam, minSolved });
    for (const s of stats) weights.set(`${packId}|${s.id}`, areaPriority(s));
  }

  const groups = new Map();
  for (const q of fresh) {
    const area = areaOf(q.t, exams[q.packId]?.areas);
    const key = `${q.packId}|${area ? area[0] : ''}`;
    if (!groups.has(key)) groups.set(key, { key, weight: weights.get(key) ?? UNKNOWN_ACCURACY, items: [] });
    groups.get(key).items.push(q);
  }
  // 重みの大きい分野から（同じなら問題の並び順）
  const list = [...groups.values()].map((g, i) => ({ g, i })).sort((x, y) => y.g.weight - x.g.weight || x.i - y.i).map((x) => x.g);
  return interleave(list, n);
}

/**
 * 「10分で終わる分」：キューの先頭から、minutes 分で終わる数だけ取り出す（最低1問）。
 * msPerQuestion を省くと、履歴の所要時間の中央値（なければ60秒）を使う
 */
export function fitMinutes(items, minutes, { msPerQuestion, attempts = [] } = {}) {
  if (!items.length) return [];
  const per = msPerQuestion > 0 ? msPerQuestion : medianMs(attempts);
  return items.slice(0, Math.max(1, Math.floor((minutes * 60000) / per)));
}
