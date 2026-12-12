// 模試モード（「模試」タブ。設計書 4・10 のフェーズ4）。画面に依存しない純粋な関数
//
// - 1回の模試＝パックの1つのセットを、本番形式で解く（制限時間・合格の目安は js/mock-config.js の決まり方：
//   画面で上書きした値 → セットの値 → パック全体の exam の値 → なし＝時間制限なし・目安と比べない）
// - 途中の答え・見直しの印・使った時間は「途中保存」（localStorage）に置く。アプリを閉じても続きから解ける。
//   時間は画面を開いている間だけ進む（閉じている間・ほかのアプリにいる間は止まる）
// - 採点のときに、全問の記録（attempts。mode 'mock'）・間隔反復の状態（srs）・模試の回（runs）をまとめて作る。
//   未回答は不正解（CSV の取り込みの「本番の未回答」と同じ）。
//   自信：正解で見直しの印がない問題は「自信あり」、印がある問題は「あやふや」として間隔反復に渡す
import { DEFAULT_DAY_START_HOUR } from './dates.js';
import { activeQuestions, recordAnswer } from './practice.js';
import { areaOf } from './stats.js';
import { isAnswered, isCorrect } from './grade.js';
import { effectiveValues } from './mock-config.js';

export const MOCK_KEY = 'study-navi:mock';
/** 残り時間がこれ以下になったら、時計の色を変える（秒） */
export const LOW_SEC = 5 * 60;

/** 途中保存のキー（パック＋セット） */
export const progressKey = (packId, setName) => JSON.stringify([packId, setName]);

/** 制限時間（秒）。パックに limitMin がなければ null（時間制限なし） */
export const limitSecOf = (exam) => (typeof exam?.limitMin === 'number' && exam.limitMin > 0 ? Math.round(exam.limitMin * 60) : null);

/** 合格の目安に必要な正解の数。パックに pass がなければ null（浮動小数の誤差で 1問増えないように、少し引いてから切り上げる） */
export function passCount(total, pass) {
  if (!(typeof pass === 'number' && pass > 0 && pass <= 1) || !(total > 0)) return null;
  return Math.ceil(total * pass - 1e-9);
}

/** 秒 → 「12:05」（1時間以上は「1:20:00」）。負の数は 0 */
export function clockText(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

/**
 * パックの模試セットの一覧（パックの sets の並び。パックから消えた問題は除く）
 * @param {{ pack: object, questions: object[], runs?: object[], config?: object }} p runs は全部渡してよい（このパックの mode 'mock' だけ使う）。
 *   config は模試の設定（js/mock-config.js の loadMockConfig の戻り値。なければパックの値だけ）
 * @returns {{ name: string, qids: string[], limitSec: number|null, limitMin: number|null, pass: number|null,
 *            packLimitMin: number|null, packPass: number|null, overrideLimit: boolean, overridePass: boolean, runs: object[] }[]} runs は新しい順
 */
export function mockSets({ pack, questions, runs = [], config = {} }) {
  const qs = activeQuestions(questions, pack.id);
  const mine = runs.filter((r) => r.mode === 'mock' && r.packId === pack.id).sort((a, b) => b.endedAt - a.endedAt);
  return (pack.sets || [])
    .map((s) => ({
      name: s.name,
      qids: qs.filter((q) => q.setName === s.name).map((q) => q.qid),
      ...effectiveValues(pack, s.name, config),
      runs: mine.filter((r) => r.setName === s.name),
    }))
    .filter((s) => s.qids.length > 0);
}

// =====================================================================
// 途中保存
// =====================================================================

/**
 * 新しい模試の途中保存
 * @param {{ pack: object, setName: string, qids: string[], orders?: Record<string, number[]>, now: number, rand?: () => number }} p
 *   orders は qid → 表示する選択肢の順番（元の番号）。続きから解いても同じ並びにするため、ここに入れておく
 */
export function newProgress({ pack, setName, qids, orders = {}, now, rand = Math.random, limitSec }) {
  return {
    v: 1,
    packId: pack.id,
    setName,
    runId: `mock:${now}:${rand().toString(36).slice(2, 8)}`,
    startedAt: now,
    qids: [...qids],
    orders: { ...orders },
    answers: {},
    flags: [],
    idx: 0,
    usedMs: 0,
    spent: {},
    limitSec: limitSec !== undefined ? limitSec : effectiveValues(pack, setName).limitSec,
    savedAt: now,
    editedAt: now,
  };
}

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isAns = (a) => typeof a === 'string' || (Array.isArray(a) && a.every((x) => Number.isInteger(x) && x >= 0));

/** 保存してあった途中保存を、正しい形にそろえる（壊れていたら null） */
export function sanitizeProgress(raw) {
  if (!isObj(raw) || raw.v !== 1) return null;
  if (typeof raw.packId !== 'string' || typeof raw.setName !== 'string' || typeof raw.runId !== 'string') return null;
  if (!Array.isArray(raw.qids) || !raw.qids.length || !raw.qids.every((x) => typeof x === 'string')) return null;
  const qset = new Set(raw.qids);
  const pickMap = (m, ok) => Object.fromEntries(Object.entries(isObj(m) ? m : {}).filter(([k, v]) => qset.has(k) && ok(v)));
  const num = (x, d = 0) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : d);
  return {
    v: 1,
    packId: raw.packId,
    setName: raw.setName,
    runId: raw.runId,
    startedAt: num(raw.startedAt),
    qids: [...raw.qids],
    orders: pickMap(raw.orders, (v) => Array.isArray(v) && v.every((x) => Number.isInteger(x) && x >= 0)),
    answers: pickMap(raw.answers, isAns),
    flags: Array.isArray(raw.flags) ? [...new Set(raw.flags.filter((x) => qset.has(x)))] : [],
    idx: Math.min(Math.max(0, Math.floor(num(raw.idx))), raw.qids.length - 1),
    usedMs: num(raw.usedMs),
    spent: pickMap(raw.spent, (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0),
    limitSec: typeof raw.limitSec === 'number' && raw.limitSec > 0 ? raw.limitSec : null,
    savedAt: num(raw.savedAt),
    // 最後に答え・見直しの印・移動をした時刻（時間が進んだだけでは変えない。同期でどちらの途中保存を使うかを決める＝設計書 22）。前の版の途中保存は savedAt
    editedAt: num(raw.editedAt, num(raw.savedAt)),
  };
}

/**
 * 途中保存を、いまの問題に合わせる：パックから消えた問題（なくなった問題）を外す。全部なくなったら null
 * @param {object} p 途中保存
 * @param {Map<string, object>} byQid いまの問題
 */
export function fitProgress(p, byQid) {
  const qids = p.qids.filter((qid) => byQid.has(qid) && !byQid.get(qid).removed);
  if (!qids.length) return null;
  if (qids.length === p.qids.length) return p;
  const cur = p.qids[p.idx];
  const keep = new Set(qids);
  const only = (m) => Object.fromEntries(Object.entries(m).filter(([k]) => keep.has(k)));
  return {
    ...p,
    qids,
    orders: only(p.orders),
    answers: only(p.answers),
    spent: only(p.spent),
    flags: p.flags.filter((x) => keep.has(x)),
    idx: Math.max(0, qids.includes(cur) ? qids.indexOf(cur) : Math.min(p.idx, qids.length - 1)),
  };
}

/** @param {Storage} [storage] テストでは差し替える @returns {Record<string, object>} キー → 途中保存 */
export function loadAllProgress(storage = globalThis.localStorage) {
  let raw;
  try {
    raw = JSON.parse(storage.getItem(MOCK_KEY) || 'null');
  } catch {
    raw = null;
  }
  const out = {};
  if (!isObj(raw)) return out;
  for (const v of Object.values(raw)) {
    const p = sanitizeProgress(v);
    if (p) out[progressKey(p.packId, p.setName)] = p;
  }
  return out;
}

/** 途中保存の全部を書き直す（同期の合体のあと）。保存できなかったら false */
export function saveAllProgress(all, storage = globalThis.localStorage) {
  try {
    if (Object.keys(all).length) storage.setItem(MOCK_KEY, JSON.stringify(all));
    else storage.removeItem(MOCK_KEY);
    return true;
  } catch {
    return false;
  }
}

/** 答え・見直しの印・移動をしたしるし（editedAt を変える）。元の途中保存は変えない */
export const edited = (p, now = Date.now()) => ({ ...p, editedAt: Math.max(now, p.editedAt + 1) });

/** 途中保存を書く（p が null なら消す）。保存できなかったら false */
export function saveProgress(packId, setName, p, storage = globalThis.localStorage) {
  const all = loadAllProgress(storage);
  const key = progressKey(packId, setName);
  if (p) all[key] = p;
  else delete all[key];
  try {
    if (Object.keys(all).length) storage.setItem(MOCK_KEY, JSON.stringify(all));
    else storage.removeItem(MOCK_KEY);
    return true;
  } catch {
    return false;
  }
}

/** 取り込んでいないパックの途中保存を消す（パックを削除したあと）。消した数 */
export function pruneProgress(packIds, storage = globalThis.localStorage) {
  const all = loadAllProgress(storage);
  const keep = new Set(packIds);
  let n = 0;
  for (const [k, p] of Object.entries(all)) {
    if (!keep.has(p.packId)) {
      delete all[k];
      n += 1;
    }
  }
  if (n) {
    try {
      if (Object.keys(all).length) storage.setItem(MOCK_KEY, JSON.stringify(all));
      else storage.removeItem(MOCK_KEY);
    } catch {
      /* 消せなくても動く */
    }
  }
  return n;
}

/** 使った時間を足す（いまの問題にも足す）。元の途中保存は変えない */
export function addTime(p, deltaMs, now = p.savedAt) {
  const d = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
  const qid = p.qids[p.idx];
  return { ...p, usedMs: p.usedMs + d, spent: { ...p.spent, [qid]: (p.spent[qid] || 0) + d }, savedAt: now };
}

/** 何も解いていない（答えも見直しの印もない）途中保存か。誤って開いたとき「続きから」を残さないために使う */
export const isBlankProgress = (p) => Object.keys(p.answers).length === 0 && p.flags.length === 0;

/** 残り時間（秒）。時間制限がなければ null */
export const remainingSec = (p) => (p.limitSec ? p.limitSec - p.usedMs / 1000 : null);

/** 答えた数 */
export function answeredCount(p, byQid) {
  return p.qids.filter((qid) => byQid.has(qid) && isAnswered(byQid.get(qid), p.answers[qid])).length;
}

// =====================================================================
// 採点
// =====================================================================

const emptyAnswer = (q) => (q.k === 'w' ? '' : []);

/**
 * 採点（保存はしない）
 * @param {{ exam: object, qids: string[], byQid: Map<string, object>, answers: Record<string, any>, flags?: string[], pass?: number|null }} p
 *   pass＝このセットの合格の目安（割合）。渡さなければ exam.pass。null ＝目安と比べない
 * @returns {{ score: number, total: number, ratio: number, pass: number|null, need: number|null, passed: boolean|null, short: number|null,
 *            areas: { id: string, name: string, correct: number, total: number }[],
 *            items: { qid: string, no: number, answer: any, result: 'ok'|'ng', answered: boolean, flagged: boolean }[] }}
 *   need＝合格の目安の正解数、short＝目安まで足りない数（届いていれば 0）。パックに合格の目安がなければ null
 */
export function gradeMock({ exam, qids, byQid, answers, flags = [], pass: passIn }) {
  const flagged = new Set(flags);
  const items = [];
  for (const qid of qids) {
    const q = byQid.get(qid);
    if (!q) continue;
    const answered = isAnswered(q, answers[qid]);
    const answer = answered ? answers[qid] : emptyAnswer(q);
    const result = isCorrect(q, answer) ? 'ok' : 'ng';
    items.push({ qid, no: items.length + 1, answer, result, answered, flagged: flagged.has(qid) });
  }
  const total = items.length;
  const score = items.filter((x) => x.result === 'ok').length;
  const wanted = passIn !== undefined ? passIn : exam?.pass;
  const pass = typeof wanted === 'number' ? wanted : null;
  const need = passCount(total, pass);
  const areas = (exam?.areas || [])
    .map(([id, name]) => {
      const mine = items.filter((x) => areaOf(byQid.get(x.qid).t, exam.areas)?.[0] === id);
      return { id, name, correct: mine.filter((x) => x.result === 'ok').length, total: mine.length };
    })
    .filter((a) => a.total > 0);
  return {
    score,
    total,
    ratio: total ? score / total : 0,
    pass: need == null ? null : pass,
    need,
    passed: need == null ? null : score >= need,
    short: need == null ? null : Math.max(0, need - score),
    areas,
    items,
  };
}

/**
 * 採点して、保存するもの（attempts・srs・runs）を作る
 * @param {object} p
 * @param {object} p.progress 途中保存（使った時間は足し終えたもの）
 * @param {object} p.pack
 * @param {Map<string, object>} p.byQid
 * @param {Map<string, object>} p.srs qid → 解く前の間隔反復の状態（srs ストアの形）
 * @param {number} p.now 採点した時刻
 * @param {boolean} [p.timeUp] 時間切れで採点したか
 * @param {number} [p.dayStartHour]
 * @param {number|null} [p.pass] このセットの合格の目安（いま効いている値。渡さなければパック全体の exam.pass）。runs の pass・passed になる
 * @returns {{ grade: object, attempts: object[], states: object[], run: object }}
 */
export function mockRecords({ progress, pack, byQid, srs, now, timeUp = false, dayStartHour = DEFAULT_DAY_START_HOUR, pass }) {
  const grade = gradeMock({ exam: pack.exam, qids: progress.qids, byQid, answers: progress.answers, flags: progress.flags, pass });
  const attempts = [];
  const states = [];
  for (const it of grade.items) {
    const q = byQid.get(it.qid);
    const conf = it.result === 'ok' ? (it.flagged ? 'unsure' : 'sure') : null;
    const spent = progress.spent[it.qid];
    const rec = recordAnswer({
      q,
      answer: it.answer,
      conf,
      prev: srs.get(it.qid) ?? null,
      now,
      ms: it.answered && spent > 0 ? spent : null,
      runId: progress.runId,
      mode: 'mock',
      dayStartHour,
    });
    attempts.push(rec.attempt);
    states.push(rec.state);
  }
  const usedSec = Math.round(progress.usedMs / 1000);
  const run = {
    runId: progress.runId,
    packId: pack.id,
    setName: progress.setName,
    mode: 'mock',
    label: progress.setName,
    startedAt: progress.startedAt,
    endedAt: now,
    score: grade.score,
    total: grade.total,
    pass: grade.pass,
    passed: grade.passed,
    usedSec: progress.limitSec ? Math.min(usedSec, progress.limitSec) : usedSec,
    limitSec: progress.limitSec,
    timeUp: !!timeUp,
    qids: grade.items.map((x) => x.qid),
    flagged: grade.items.filter((x) => x.flagged).map((x) => x.qid),
  };
  return { grade, attempts, states, run };
}

/**
 * 保存した模試の回から、採点の結果を作り直す（模試タブの「結果を見る」）。いまの問題で採点し直す。
 * 合格の目安は解いたときの値（run.pass。設計書 24）。run に pass の項目がない古い回だけ exam.pass
 * @param {{ run: object, attempts: object[], byQid: Map<string, object>, exam: object }} p attempts は全部渡してよい（この回の分だけ使う）
 */
export function rebuildGrade({ run, attempts, byQid, exam }) {
  const mine = attempts.filter((a) => a.runId === run.runId);
  const answers = Object.fromEntries(mine.map((a) => [a.qid, a.answer]));
  const qids = (Array.isArray(run.qids) && run.qids.length ? run.qids : mine.map((a) => a.qid)).filter((qid) => byQid.has(qid));
  return gradeMock({ exam, qids, byQid, answers, flags: run.flagged || [], pass: 'pass' in run ? run.pass : undefined });
}
