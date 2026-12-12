// 練習モード（「問題」タブ）：出題の範囲、パックのまとめ、1問ごとの記録。画面に依存しない純粋な関数
//
// - 「間違えた問題」＝最新の1回が不正解の問題（分析の「最新の1回」と同じ考え方）
// - 範囲（scope）：{ kind: 'all' } 全部 ／ { kind: 'set', name } 模試セット ／ { kind: 'area', id } 分野（大分類の頭）
// - 1問解くたびに、attempts に1件と、srs の次の状態（srs.js の answer）を作る
import { studyDay, DEFAULT_DAY_START_HOUR } from './dates.js';
import { answer as nextState, replay } from './srs.js';
import { areaOf, latestByQid } from './stats.js';
import { isCorrect } from './grade.js';

/** 1問にかかった時間の上限（離席した時間で、平均の所要時間がふくらまないように） */
export const MAX_MS = 30 * 60 * 1000;

/** パックの問題（パックから消えた問題は除く）を、パックの中の順番で */
export function activeQuestions(questions, packId) {
  return questions.filter((q) => q.packId === packId && !q.removed).sort((a, b) => a.order - b.order);
}

/** 最新の1回が不正解の問題の qid */
export function wrongQids(attempts) {
  const out = new Set();
  for (const [qid, a] of latestByQid(attempts)) if (a.result === 'ng') out.add(qid);
  return out;
}

const inScope = (q, scope, areas) => {
  if (!scope || scope.kind === 'all') return true;
  if (scope.kind === 'set') return q.setName === scope.name;
  if (scope.kind === 'area') return areaOf(q.t, areas)?.[0] === scope.id; // 分析と同じ「いちばん長く一致する頭」
  return false;
};

/**
 * パックのまとめ：全体・分野ごと・セットごとの「問題数・解いた数・間違えた数」
 * @param {{ pack: object, questions: object[], attempts: object[] }} p questions・attempts は全部渡してよい（パックの分だけ数える）
 */
export function packOverview({ pack, questions, attempts }) {
  const qs = activeQuestions(questions, pack.id);
  const latest = latestByQid(attempts);
  const count = (list) => {
    let solved = 0;
    let wrong = 0;
    for (const q of list) {
      const a = latest.get(q.qid);
      if (!a) continue;
      solved += 1;
      if (a.result === 'ng') wrong += 1;
    }
    return { total: list.length, solved, wrong };
  };
  const areas = pack.exam.areas
    .map(([id, name]) => ({ id, name, ...count(qs.filter((q) => inScope(q, { kind: 'area', id }, pack.exam.areas))) }))
    .filter((a) => a.total > 0);
  const sets = (pack.sets || [])
    .map((s) => ({ name: s.name, ...count(qs.filter((q) => q.setName === s.name)) }))
    .filter((s) => s.total > 0);
  return { ...count(qs), areas, sets };
}

/**
 * 練習で解く問題の qid（パックの中の順番）
 * @param {{ pack: object, questions: object[], attempts: object[], scope: object, onlyWrong?: boolean }} p
 */
export function practiceList({ pack, questions, attempts, scope, onlyWrong = false }) {
  const wrong = onlyWrong ? wrongQids(attempts) : null;
  return activeQuestions(questions, pack.id)
    .filter((q) => inScope(q, scope, pack.exam.areas))
    .filter((q) => !wrong || wrong.has(q.qid))
    .map((q) => q.qid);
}

/** 範囲の名前（「サンプル1」「くらしの算数」「全部」。間違えた問題だけなら「（間違えた問題）」を付ける） */
export function scopeLabel(pack, scope, onlyWrong = false) {
  let base = '全部';
  if (scope?.kind === 'set') base = scope.name;
  else if (scope?.kind === 'area') base = pack.exam.areas.find((a) => a[0] === scope.id)?.[1] ?? scope.id;
  return onlyWrong ? `${base}（間違えた問題）` : base;
}

/**
 * 1問解いた記録と、間隔反復の次の状態を作る。
 * 自信（conf）を後から選び直したときは、同じ now・prev で呼び直す（記録は同じ時刻のまま、自信と状態だけ変わる）
 * @param {{ q: object, answer: number[]|string, conf?: 'sure'|'unsure'|null, prev?: object|null, now: number,
 *           ms?: number|null, runId?: string|null, mode?: string, dayStartHour?: number }} p
 *   prev は srs ストアにある、解く前の状態（なければ null）
 * @returns {{ result: 'ok'|'ng', attempt: object, state: object }} state は srs ストアに書く形（qid つき）
 */
export function recordAnswer({ q, answer, conf = null, prev = null, now, ms = null, runId = null, mode = 'practice', dayStartHour = DEFAULT_DAY_START_HOUR }) {
  const result = isCorrect(q, answer) ? 'ok' : 'ng';
  const c = result === 'ok' && (conf === 'sure' || conf === 'unsure') ? conf : null;
  const { qid: _ignore, ...before } = prev || {};
  const next = nextState(prev ? before : null, { result, conf: c, day: studyDay(now, dayStartHour) });
  const time = Number.isFinite(ms) && ms >= 0 ? Math.min(Math.round(ms), MAX_MS) : null;
  return {
    result,
    attempt: { qid: q.qid, ts: now, mode, result, conf: c, answer: Array.isArray(answer) ? [...answer] : String(answer ?? ''), ms: time, runId },
    state: { qid: q.qid, ...next },
  };
}

/**
 * 解いた記録の自信を選ぶ・選び直す（設計書 24）。記録の conf と confAt（選んだ時刻）を直し、
 * 間隔反復の状態は、その問題の全部の記録から作り直す（あとに別の記録があっても正しくなる）。保存はしない
 * @param {{ attempts: object[], match: (a: object) => boolean, conf: 'sure'|'unsure', now: number, dayStartHour?: number }} p
 *   attempts＝その問題（qid）の記録の全部。match＝直す1件を選ぶ。誤答・見つからない・同じ自信のときは null
 * @returns {{ attempt: object, state: object }|null} attempt は直した記録（連番 id はそのまま）、state は srs ストアに書く形
 */
export function changeConf({ attempts, match, conf, now, dayStartHour = DEFAULT_DAY_START_HOUR }) {
  if (conf !== 'sure' && conf !== 'unsure') return null;
  const mine = attempts.find(match);
  if (!mine || mine.result !== 'ok' || mine.conf === conf) return null;
  const prevAt = Number.isFinite(mine.confAt) ? mine.confAt : 0;
  const attempt = { ...mine, conf, confAt: Math.max(now, prevAt + 1) }; // 同期の比べ方（confAt の新しい方）で、必ず前より新しくなるように
  const state = replay(
    attempts.map((a) => (a === mine ? attempt : a)),
    dayStartHour,
  );
  return { attempt, state: { qid: mine.qid, ...state } };
}

/**
 * 練習1回分の記録（runs ストアの形）。results は、この回で解いた問題の結果（qid ごとに最後の1回）
 * @param {{ runId: string, pack: object, scope: object, onlyWrong: boolean, startedAt: number, now: number, results: Map<string,'ok'|'ng'> }} p
 */
export function practiceRun({ runId, pack, scope, onlyWrong, startedAt, now, results }) {
  const list = [...results.values()];
  return {
    runId,
    packId: pack.id,
    setName: scope?.kind === 'set' ? scope.name : null,
    mode: 'practice',
    label: scopeLabel(pack, scope, onlyWrong),
    startedAt,
    endedAt: now,
    score: list.filter((r) => r === 'ok').length,
    total: list.length,
  };
}

/** 練習の終わりのまとめ：解いた数・正解の数・間違えた問題（出した順） */
export function sessionSummary(qids, results) {
  const done = qids.filter((qid) => results.has(qid));
  return {
    total: done.length,
    correct: done.filter((qid) => results.get(qid) === 'ok').length,
    wrong: done.filter((qid) => results.get(qid) === 'ng'),
    skipped: qids.length - done.length,
  };
}
