// 分析（設計書 5.4）。画面に依存しない純粋な関数
//
// - 分野別の正答率は、その分野の問題の「最新の1回」の正誤で数える（昔の失敗が永遠に残らないように）。
//   ほかに「全回答の正答率」も出す
// - 信頼度：解いた問題が MIN_SOLVED（5）未満なら reliable=false（画面では「まだわからない」）
// - 弱点スコア＝（1−正答率）×重要度。重要度はパックの weights（なければ均等）を、平均が 1 になるようにならしたもの
// - 推移：日ごとの回答数・正答率（直近30日）
import { addDays, DEFAULT_DAY_START_HOUR, studyDay } from './dates.js';

export const MIN_SOLVED = 5;
export const DEFAULT_MS_PER_QUESTION = 60000;

/** 小分類ID（例 '2.1.1'）が、大分類の頭（例 '2.1'）に入るか。'2.10.1' は '2.1' に入れない */
export const inArea = (t, prefix) => t === prefix || t.startsWith(`${prefix}.`);

/** 小分類ID → 大分類（[頭, 名前, 色?]）。いちばん長く一致する頭を選ぶ。なければ null */
export function areaOf(t, areas = []) {
  let best = null;
  for (const a of areas) if (inArea(t, a[0]) && (!best || a[0].length > best[0].length)) best = a;
  return best;
}

/** 問題ごとの「最新の1回」：Map<qid, attempt>。同じ時刻なら、配列の後ろのものを新しいとみなす */
export function latestByQid(attempts) {
  const map = new Map();
  for (const a of attempts) {
    const cur = map.get(a.qid);
    if (!cur || a.ts >= cur.ts) map.set(a.qid, a);
  }
  return map;
}

const hasWeights = (weights) => !!weights && Object.values(weights).some((w) => typeof w === 'number' && w > 0);

/** グループ（分野・小分類）ごとの重みを、平均が 1 になるようにならす。重みが全部 0 なら均等 */
function normalize(raw) {
  const sum = raw.reduce((s, w) => s + w, 0);
  if (!(sum > 0)) return raw.map(() => 1);
  const mean = sum / raw.length;
  return raw.map((w) => w / mean);
}

function groupStats(groups, keyOf, { questions, attempts, minSolved }) {
  const byQid = new Map(questions.map((q) => [q.qid, q]));
  const index = new Map(groups.map((g, i) => [g.id, i]));
  const acc = groups.map(() => ({ total: 0, solved: 0, correct: 0, attempts: 0, attemptsCorrect: 0 }));
  const at = (q) => {
    const id = keyOf(q.t);
    return id == null ? undefined : acc[index.get(id)];
  };

  for (const q of questions) {
    const g = at(q);
    if (g && !q.removed) g.total += 1;
  }
  for (const a of attempts) {
    const q = byQid.get(a.qid);
    const g = q && at(q);
    if (!g) continue;
    g.attempts += 1;
    if (a.result === 'ok') g.attemptsCorrect += 1;
  }
  for (const [qid, a] of latestByQid(attempts)) {
    const q = byQid.get(qid);
    const g = q && at(q);
    if (!g) continue;
    g.solved += 1;
    if (a.result === 'ok') g.correct += 1;
  }

  return groups.map((grp, i) => {
    const g = acc[i];
    const accuracy = g.solved ? g.correct / g.solved : null;
    return {
      id: grp.id,
      name: grp.name,
      ...g,
      accuracy,
      attemptsAccuracy: g.attempts ? g.attemptsCorrect / g.attempts : null,
      reliable: g.solved >= minSolved,
      importance: grp.importance,
      weakness: accuracy == null ? null : (1 - accuracy) * grp.importance,
    };
  });
}

/**
 * 大分類ごとの集計（パックの exam.areas の並び）。
 * @param {{ questions: object[], attempts: object[], exam: object, minSolved?: number }} p
 *   questions は { qid, t, removed? }。attempts は { qid, ts, result }。パックにない（removed）問題は、
 *   「問題数」には数えないが、解いた結果には数える
 */
export function areaStats({ questions, attempts, exam, minSolved = MIN_SOLVED }) {
  const areas = exam.areas || [];
  const topicIds = Object.keys(exam.topics || {});
  const raw = hasWeights(exam.weights)
    ? areas.map((a) => topicIds.filter((t) => areaOf(t, areas) === a).reduce((s, t) => s + (exam.weights[t] > 0 ? exam.weights[t] : 0), 0))
    : areas.map(() => 1);
  const imp = normalize(raw);
  const groups = areas.map((a, i) => ({ id: a[0], name: a[1], importance: imp[i] }));
  return groupStats(groups, (t) => areaOf(t, areas)?.[0] ?? null, { questions, attempts, minSolved });
}

/** 小分類ごとの集計（パックの exam.topics の並び） */
export function topicStats({ questions, attempts, exam, minSolved = MIN_SOLVED }) {
  const topics = exam.topics || {};
  const ids = Object.keys(topics);
  const raw = hasWeights(exam.weights) ? ids.map((t) => (exam.weights[t] > 0 ? exam.weights[t] : 0)) : ids.map(() => 1);
  const imp = normalize(raw);
  const groups = ids.map((t, i) => ({ id: t, name: topics[t], importance: imp[i] }));
  const known = new Set(ids);
  return groupStats(groups, (t) => (known.has(t) ? t : null), { questions, attempts, minSolved });
}

/**
 * 弱点の順に並べる（元の配列は変えない）。
 * 1. 信頼できる（解いた数が足りる）もの：弱点スコアの高い順
 * 2. まだわからない（解いた数が足りない）もの：弱点スコアの高い順
 * 3. まだ1問も解いていないもの：重要度の高い順
 * 同じなら重要度の高い順、それも同じなら元の並び
 */
export function sortByWeakness(list) {
  const rank = (s) => (s.solved === 0 ? 2 : s.reliable ? 0 : 1);
  return list
    .map((s, i) => ({ s, i }))
    .sort((x, y) => rank(x.s) - rank(y.s) || (y.s.weakness ?? 0) - (x.s.weakness ?? 0) || y.s.importance - x.s.importance || x.i - y.i)
    .map((x) => x.s);
}

/**
 * 日ごとの回答数・正答率（今日を含む直近 days 日。古い順）。回答のない日も 0 件で入る
 * @returns {{ day: string, answered: number, correct: number, accuracy: number|null }[]}
 */
export function dailyTrend({ attempts, today, days = 30, dayStartHour = DEFAULT_DAY_START_HOUR }) {
  const first = addDays(today, -(days - 1));
  const out = [];
  const byDay = new Map();
  for (let i = 0; i < days; i += 1) {
    const row = { day: addDays(first, i), answered: 0, correct: 0, accuracy: null };
    out.push(row);
    byDay.set(row.day, row);
  }
  for (const a of attempts) {
    const row = byDay.get(studyDay(a.ts, dayStartHour));
    if (!row) continue;
    row.answered += 1;
    if (a.result === 'ok') row.correct += 1;
  }
  for (const r of out) r.accuracy = r.answered ? r.correct / r.answered : null;
  return out;
}

/** 1問あたりの所要時間（ms）＝履歴の中央値。記録がなければ 60 秒 */
export function medianMs(attempts) {
  const xs = attempts
    .map((a) => a.ms)
    .filter((ms) => typeof ms === 'number' && Number.isFinite(ms) && ms > 0)
    .sort((a, b) => a - b);
  if (!xs.length) return DEFAULT_MS_PER_QUESTION;
  const mid = xs.length >> 1;
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}
