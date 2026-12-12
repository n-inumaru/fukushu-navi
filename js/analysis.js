// 「分析」タブの計算（設計書 5.4・フェーズ5）。画面に依存しない純粋な関数。
// 集計そのものは js/stats.js（areaStats・sortByWeakness・dailyTrend）。ここはそれを、画面に出す形にまとめるだけ
//
// - 分野別：パックごと。最新の1回の正誤で数え、弱点の順に並べる。信頼度（解いた数）の区別と、弱点の上位の印をつける
// - 推移：今日を含む直近 TREND_DAYS 日の、日ごとの回答数・正答率
// - 模試：runs の mode 'mock'（CSV から取り込んだ回も入る。source: 'csv'）
// - よく間違える問題：間違えた回数が WEAK_MIN_MISSES 回以上の問題（パックから消えた問題は除く）

import { areaStats, dailyTrend, latestByQid, sortByWeakness } from './stats.js';
import { DEFAULT_DAY_START_HOUR } from './dates.js';

export const TREND_DAYS = 30;
/** 分野別で「弱点」の印をつける数（信頼できる分野のうち、弱点スコアの高い順） */
export const WEAK_AREAS = 3;
/** よく間違える問題：間違えた回数がこれ以上 */
export const WEAK_MIN_MISSES = 2;
export const WEAK_LIST_MAX = 10;
export const MOCK_CHART_MAX = 12;
export const MOCK_LIST_MAX = 10;
const STEM_MAX = 60;

const byImported = (a, b) => (a.importedAt || 0) - (b.importedAt || 0) || String(a.title).localeCompare(String(b.title), 'ja');

/** 問題文を、一覧に出す1行にする（コードや太字の記号を外し、空白をそろえ、長ければ切る） */
export function stemLine(q, max = STEM_MAX) {
  const s = String(q ?? '').replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 分野別（パックごと）。
 * status：'reliable'（解いた数が足りて、当てになる）／'unsure'（まだわからない）／'none'（まだ1問も解いていない）
 * @returns {{ pack: object, rows: object[] }[]}
 */
export function areaSections({ packs, questions, attempts }) {
  return [...packs].sort(byImported).map((pack) => {
    const qs = questions.filter((q) => q.packId === pack.id);
    const ids = new Set(qs.map((q) => q.qid));
    const rows = sortByWeakness(areaStats({ questions: qs, attempts: attempts.filter((a) => ids.has(a.qid)), exam: pack.exam || {} }));
    let marked = 0;
    return {
      pack,
      rows: rows.map((r) => {
        const status = r.solved === 0 ? 'none' : r.reliable ? 'reliable' : 'unsure';
        const isWeak = status === 'reliable' && r.weakness > 0 && marked < WEAK_AREAS;
        if (isWeak) marked += 1;
        return { ...r, status, isWeak, target: typeof pack.exam?.pass === 'number' ? pack.exam.pass : null };
      }),
    };
  });
}

/** 直近の推移と、その期間のまとめ */
export function trendSummary({ attempts, today, dayStartHour = DEFAULT_DAY_START_HOUR, days = TREND_DAYS }) {
  const rows = dailyTrend({ attempts, today, days, dayStartHour });
  const answered = rows.reduce((s, r) => s + r.answered, 0);
  const correct = rows.reduce((s, r) => s + r.correct, 0);
  return {
    rows,
    answered,
    correct,
    accuracy: answered ? correct / answered : null,
    activeDays: rows.filter((r) => r.answered > 0).length,
  };
}

/** 模試ごとの結果（古い順）。passRate は合格の目安（なければ null） */
export function mockResults({ runs, packs }) {
  const titles = new Map(packs.map((p) => [p.id, p.title]));
  const exams = new Map(packs.map((p) => [p.id, p.exam]));
  return runs
    .filter((r) => r.mode === 'mock' && r.total > 0)
    .map((r) => {
      const pass = typeof r.pass === 'number' ? r.pass : typeof exams.get(r.packId)?.pass === 'number' ? exams.get(r.packId).pass : null;
      return {
        runId: r.runId,
        packId: r.packId,
        packTitle: titles.get(r.packId) || '',
        setName: r.setName || r.label || '',
        score: r.score,
        total: r.total,
        rate: r.score / r.total,
        passRate: pass,
        passed: typeof r.passed === 'boolean' ? r.passed : pass != null ? r.score / r.total >= pass - 1e-9 : null,
        endedAt: r.endedAt,
        timeUp: !!r.timeUp,
        fromCsv: r.source === 'csv',
      };
    })
    .sort((a, b) => a.endedAt - b.endedAt || a.runId.localeCompare(b.runId));
}

/** よく間違える問題（間違えた回数の多い順。同じなら間違えた割合・新しい順） */
export function weakQuestions({ questions, attempts, max = WEAK_LIST_MAX, minMisses = WEAK_MIN_MISSES }) {
  const byQid = new Map(questions.map((q) => [q.qid, q]));
  const count = new Map();
  for (const a of attempts) {
    const q = byQid.get(a.qid);
    if (!q || q.removed) continue;
    const c = count.get(a.qid) || { ng: 0, total: 0, last: 0 };
    c.total += 1;
    if (a.result === 'ng') c.ng += 1;
    if (a.ts > c.last) c.last = a.ts;
    count.set(a.qid, c);
  }
  const latest = latestByQid(attempts);
  return [...count]
    .filter(([, c]) => c.ng >= minMisses)
    .map(([qid, c]) => {
      const q = byQid.get(qid);
      return { qid, packId: q.packId, setName: q.setName, no: q.no, stem: stemLine(q.q), ng: c.ng, total: c.total, latestOk: latest.get(qid)?.result === 'ok', last: c.last };
    })
    .sort((a, b) => b.ng - a.ng || b.ng / b.total - a.ng / a.total || b.last - a.last || a.qid.localeCompare(b.qid))
    .slice(0, max);
}

/**
 * 分析タブに出すものを全部まとめる
 * @param {{ packs: object[], questions: object[], attempts: object[], runs: object[], today: string, dayStartHour?: number, packFilter?: string }} p
 *   packFilter：'all' か packId。パックを選ぶと、全部の段（分野別・推移・模試ごとの結果・よく間違える問題）をそのパックだけにする（設計書 25）。
 *   パックが2つ未満のとき・消えたパックや知らない値は 'all' として扱う（返り値の packFilter が、実際に使った値）
 */
export function analyze({ packs, questions, attempts, runs, today, dayStartHour = DEFAULT_DAY_START_HOUR, packFilter = 'all' }) {
  const list = [...packs].sort(byImported);
  const filter = list.length >= 2 && typeof packFilter === 'string' && list.some((p) => p.id === packFilter) ? packFilter : 'all';
  const scoped = filter !== 'all';
  // 記録は qid が「パックID:」で始まるもの（パックから消えた問題・ほかの端末だけの問題の記録も入る。設計書 21 の墓標と同じ見分け方）。
  // 今日の復習の回（packId: null）は、模試ごとの結果に入らないので、絞っても影響しない
  const useAttempts = scoped ? attempts.filter((a) => typeof a.qid === 'string' && a.qid.startsWith(`${filter}:`)) : attempts;
  const usePacks = scoped ? list.filter((p) => p.id === filter) : packs;
  const useQuestions = scoped ? questions.filter((q) => q.packId === filter) : questions;
  const useRuns = scoped ? runs.filter((r) => r.packId === filter) : runs;
  return {
    hasPacks: packs.length > 0,
    solvedTotal: useAttempts.length,
    sections: areaSections({ packs: usePacks, questions: useQuestions, attempts: useAttempts }),
    trend: trendSummary({ attempts: useAttempts, today, dayStartHour }),
    mocks: mockResults({ runs: useRuns, packs: usePacks }),
    weak: weakQuestions({ questions: useQuestions, attempts: useAttempts }),
    packs: list.map((p) => ({ id: p.id, title: p.title })), // 切り替えに出すもの
    packFilter: filter, // 実際に使った値
  };
}
