// 「今日」タブの計算（設計書 4・5.3）。画面に依存しない純粋な関数
//
// - 今日の達成＝今日（1日の区切りの時刻で決めた日）に解いた問題の数。同じ問題を何度解いても1問。練習・模試・今日の復習のどれも数える
// - 連続日数＝1問以上解いた日が、何日続いているか。今日まだ解いていなければ、昨日までの続き（今日解けば続く）
// - 今日のキュー＝js/queue.js の buildQueue（目標から、今日すでに解いた数を引く）。「10分で終わる分」は fitMinutes
import { addDays, studyDay, DEFAULT_DAY_START_HOUR } from './dates.js';
import { buildQueue, fitMinutes } from './queue.js';

/** 「10分で終わる分」の分 */
export const SHORT_MINUTES = 10;
/** 目標を達成したあとの「もう少し解く」の問題数 */
export const EXTRA_COUNT = 10;

/** 今日解いた問題の qid（同じ問題は1つ） */
export function doneTodayQids(attempts, today, dayStartHour = DEFAULT_DAY_START_HOUR) {
  const out = new Set();
  for (const a of attempts) if (studyDay(a.ts, dayStartHour) === today) out.add(a.qid);
  return out;
}

/**
 * 連続日数
 * @returns {{ days: number, todayDone: boolean }} days は今日（解いていれば）または昨日から数えた日数
 */
export function studyStreak(attempts, today, dayStartHour = DEFAULT_DAY_START_HOUR) {
  const days = new Set(attempts.map((a) => studyDay(a.ts, dayStartHour)));
  const todayDone = days.has(today);
  let d = todayDone ? today : addDays(today, -1);
  let n = 0;
  while (days.has(d)) {
    n += 1;
    d = addDays(d, -1);
  }
  return { days: n, todayDone };
}

/** 次に期限が来る日と、その日の問題数（今日より後で、いちばん近い日）。なければ null */
export function nextDue(questions, srs, today) {
  const active = new Set(questions.filter((q) => !q.removed).map((q) => q.qid));
  let day = null;
  let count = 0;
  for (const s of srs.values()) {
    if (!active.has(s.qid) || s.due <= today) continue;
    if (day === null || s.due < day) {
      day = s.due;
      count = 1;
    } else if (s.due === day) count += 1;
  }
  return day ? { day, count } : null;
}

/** パックの並び（取り込んだ順）→ パックの中の順で、問題を並べる（キューの「同じ分野の中は問題の並び順」に使う） */
export function orderQuestions(packs, questions) {
  const rank = new Map(packs.map((p, i) => [p.id, i]));
  return questions
    .filter((q) => rank.has(q.packId))
    .sort((a, b) => rank.get(a.packId) - rank.get(b.packId) || (a.order ?? 0) - (b.order ?? 0));
}

/**
 * 今日タブに出すもの全部
 * @param {object} p
 * @param {object[]} p.packs 取り込んだパック（取り込んだ順に並べておく）
 * @param {object[]} p.questions 全部の問題
 * @param {object[]} p.srs 間隔反復の状態（srs ストアの中身。qid つき）
 * @param {object[]} p.attempts 全部の記録
 * @param {number} p.goal 1日の目標
 * @param {string} [p.packFilter] 'all' か packId。選んだパックだけで、今日やること・もう少し解く・次の復習を作る（今日の達成・連続日数は全パックの合計。設計書 18）
 * @param {number} [p.dayStartHour]
 * @param {number} p.now いまの時刻（ms）
 */
export function todayPlan({ packs, questions, srs, attempts, goal, dayStartHour = DEFAULT_DAY_START_HOUR, now, packFilter = 'all' }) {
  const today = studyDay(now, dayStartHour);
  const ordered = orderQuestions(packs, questions);
  const srsMap = new Map(srs.map((s) => [s.qid, s]));
  const done = doneTodayQids(attempts, today, dayStartHour).size;

  // 切り替えに出すパック：使える問題（removed でない）が1問以上あるもの。2つ以上あるときだけ絞り込める
  const usable = packs
    .map((p) => ({ id: p.id, title: p.title, due: ordered.filter((q) => q.packId === p.id && !q.removed && srsMap.get(q.qid)?.due <= today).length, size: ordered.filter((q) => q.packId === p.id && !q.removed).length }))
    .filter((p) => p.size > 0);
  const filter = usable.length >= 2 && usable.some((p) => p.id === packFilter) ? packFilter : 'all';
  const scopedPacks = filter === 'all' ? packs : packs.filter((p) => p.id === filter);
  const scoped = filter === 'all' ? ordered : ordered.filter((q) => q.packId === filter);
  const exams = Object.fromEntries(scopedPacks.map((p) => [p.id, p.exam]));
  const base = { questions: scoped, srs: srsMap, attempts, exams, today };

  const queue = buildQueue({ ...base, goal, doneToday: done });
  const dueCount = queue.items.filter((x) => x.kind === 'due').length;
  const goalMet = done >= goal;
  // 目標を達成したあとの「もう少し解く」：目標とは別に、期限が来た問題 → 新しい問題を EXTRA_COUNT 問
  const extra = goalMet ? buildQueue({ ...base, goal: EXTRA_COUNT, doneToday: 0 }).items : [];

  return {
    today,
    goal,
    done,
    goalMet,
    streak: studyStreak(attempts, today, dayStartHour),
    items: queue.items,
    dueCount, // キューの中の、期限が来た問題（今日の復習）
    newCount: queue.items.length - dueCount, // キューの中の、新しい問題
    dueTotal: queue.dueTotal, // 期限が来ている問題の全部（目標を超える分も）
    dueLeft: queue.dueTotal - dueCount, // 目標に入りきらない、期限が来た問題
    newAvailable: queue.newAvailable,
    short: fitMinutes(queue.items, SHORT_MINUTES, { attempts }),
    extra,
    next: nextDue(scoped, srsMap, today),
    packs: usable.map(({ id, title, due }) => ({ id, title, due })), // 今日タブの切り替えに出すもの
    packFilter: filter, // 実際に使った値（消えたパック・知らない値は 'all'）
    hasQuestions: ordered.some((q) => !q.removed),
  };
}

/**
 * 今日の復習1回分の記録（runs ストアの形）。いくつかのパックにまたがるので、packId は1つのパックだけのときに入れる
 * @param {{ runId: string, label: string, packIds: string[], startedAt: number, now: number, results: Map<string,'ok'|'ng'> }} p
 */
export function reviewRun({ runId, label, packIds, startedAt, now, results }) {
  const list = [...results.values()];
  const ids = [...new Set(packIds)];
  return {
    runId,
    packId: ids.length === 1 ? ids[0] : null,
    packIds: ids,
    setName: null,
    mode: 'review',
    label,
    startedAt,
    endedAt: now,
    score: list.filter((r) => r === 'ok').length,
    total: list.length,
  };
}
