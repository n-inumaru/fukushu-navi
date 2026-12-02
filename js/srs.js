// 間隔反復（SM-2 を簡単にしたもの。設計書 5.2）。画面に依存しない純粋な関数
//
// 問題ごとの状態：{ due: 'YYYY-MM-DD', interval: 日数, ease, reps: 連続正解数, lapses: 失敗回数, last: 'YYYY-MM-DD' }
// 評価：result は 'ok'（正解）／'ng'（不正解）。正解のときだけ conf = 'sure'（自信あり）／'unsure'（あやふや）
import { addDays, DEFAULT_DAY_START_HOUR, isValidISO, studyDay } from './dates.js';

export const START_EASE = 2.5;
export const MIN_EASE = 1.3;
export const MAX_EASE = 3.0;
export const MAX_INTERVAL = 180;

// 小数の誤差（2.5 − 0.1 − 0.1 … が 2.2999… になる）をためないよう、ease は小数2けたにそろえる
const round2 = (x) => Math.round(x * 100) / 100;
const clampInterval = (n) => Math.min(MAX_INTERVAL, Math.max(1, n));

/**
 * 1回解いた結果で、次の状態を作る（state は変更しない）。
 * @param {object|null} state いまの状態（初めて解いたときは null）
 * @param {{ result: 'ok'|'ng', conf?: 'sure'|'unsure'|null, day: string }} answer day は解いた日（studyDay で求めた日付）
 */
export function review(state, { result, conf = null, day }) {
  if (result !== 'ok' && result !== 'ng') throw new RangeError(`result は ok か ng: ${result}`);
  if (!isValidISO(day)) throw new RangeError(`日付が正しくありません: ${day}`);
  const sure = result === 'ok' && conf === 'sure';
  let interval;
  let ease;
  let reps;
  let lapses;

  if (!state) {
    // 初めて解いた
    ease = START_EASE;
    if (result === 'ng') {
      interval = 1;
      reps = 0;
      lapses = 1;
    } else {
      interval = sure ? 3 : 1;
      reps = 1;
      lapses = 0;
    }
  } else {
    ease = state.ease;
    lapses = state.lapses;
    if (result === 'ng') {
      interval = 1;
      reps = 0;
      ease = Math.max(MIN_EASE, round2(ease - 0.2));
      lapses += 1;
    } else if (!sure) {
      // あやふや（自信の印がないときも、あやふやとして扱う）
      interval = Math.max(1, Math.round(state.interval * 1.2));
      ease = Math.max(MIN_EASE, round2(ease - 0.1));
      reps = state.reps + 1;
    } else {
      // 自信あり。連続正解の1回目は3日、2回目は7日を下限にする
      const floor = state.reps === 0 ? 3 : state.reps === 1 ? 7 : 1;
      interval = Math.max(floor, Math.round(state.interval * ease));
      ease = Math.min(MAX_EASE, round2(ease + 0.05));
      reps = state.reps + 1;
    }
  }

  interval = clampInterval(interval);
  return { due: addDays(day, interval), interval, ease, reps, lapses, last: day };
}

/** 期限が来ているか（due ≦ today） */
export const isDue = (state, today) => !!state && state.due <= today;

/**
 * 1回解いた結果を、間隔反復の状態に反映する（練習・模試・今日の復習のどれで解いても、これを通す。フェーズ2で決めた）。
 * - 初めて解いた／期限が来ている → review で進める
 * - 期限前の正解 → 変えない（先取りで解いても、間隔は伸ばさない。同じ日に何度解いても、間隔が伸びすぎないように）
 * - 期限前の不正解 → review（忘れていたので、やり直し）。ただし、今日すでに間違えた問題をもう一度間違えても、二重には数えない
 * @returns {object} 次の状態。変えないときは、渡した state をそのまま返す
 */
export function answer(state, { result, conf = null, day }) {
  if (!state || isDue(state, day)) return review(state, { result, conf, day });
  if (result !== 'ok' && result !== 'ng') throw new RangeError(`result は ok か ng: ${result}`);
  if (!isValidISO(day)) throw new RangeError(`日付が正しくありません: ${day}`);
  if (result === 'ok') return state;
  if (state.reps === 0 && state.last === day) return state;
  return review(state, { result, conf, day });
}

/**
 * 履歴（attempts）を古い順にたどって、状態を作り直す（CSV の取り込み・バックアップの復元用）。
 * 1つの問題の履歴だけを渡す。自信の記録がない正解は「あやふや」として扱う。
 * 画面で解いたときと同じ answer の決まりでたどる（期限前の正解は数えない）。
 * @returns {object|null} 履歴がなければ null
 */
export function replay(attempts, dayStartHour = DEFAULT_DAY_START_HOUR) {
  const sorted = attempts
    .map((a, i) => ({ a, i }))
    .sort((x, y) => x.a.ts - y.a.ts || x.i - y.i)
    .map((x) => x.a);
  let state = null;
  for (const a of sorted) {
    state = answer(state, { result: a.result, conf: a.conf ?? null, day: studyDay(a.ts, dayStartHour) });
  }
  return state;
}

/** 状態として正しい形か（バックアップの読み込みの検証用） */
export function isValidState(s) {
  return (
    !!s &&
    typeof s === 'object' &&
    isValidISO(s.due) &&
    isValidISO(s.last) &&
    Number.isInteger(s.interval) &&
    s.interval >= 1 &&
    s.interval <= MAX_INTERVAL &&
    typeof s.ease === 'number' &&
    s.ease >= MIN_EASE &&
    s.ease <= MAX_EASE &&
    Number.isInteger(s.reps) &&
    s.reps >= 0 &&
    Number.isInteger(s.lapses) &&
    s.lapses >= 0
  );
}
