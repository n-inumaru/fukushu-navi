// パソコンのキー操作の対応表（設計書 24 の「キーボード操作（パソコン）の追加」。純粋な関数だけ。画面には触らない）。
// quiz.js（練習・今日の復習）と mock-exam.js（模試）の onKeydown が、キーイベントと「いまの状態」を渡して、
// 返ってきた操作の名前に合わせて今のボタンの処理を呼ぶだけ。押せない状態では null（何も起きない）
//
//   練習・今日の復習：A〜J＝選ぶ・Ctrl+Enter＝答え合わせ・Enter／→＝次へ・←＝前へ・0＝わからない・1＝自信あり・2＝あやふや
//   模試：A〜J＝選ぶ・Enter／→＝次へ（最後の問題の Enter は採点）・←＝前へ・R＝見直しの印
//   記述の入力欄にいるとき：文字の入力に使うので、キーは全部効かない。Ctrl+Enter（答え合わせ）と Esc（入力欄を閉じる）だけ
//   スマホ（pointer: coarse）の入力欄：Enter でキーボードを閉じる（今までどおり）
//   電卓が開いているとき（設計書 27）：数字・演算子・BS・＝・テンキーの Enter は電卓へ、Esc で閉じる（calcKey。先に呼ぶ）
//   メモが開いているとき（設計書 27 フェーズ2）：文字のメモに入力中は、キーは全部文字の入力に使う（Esc だけ入力欄を閉じる）。
//     入力欄にいなければ Esc で閉じる（memoKey。calcKey と同じく先に呼ぶ）
import { LETTERS } from './grade.js';

/** キー名 → 表示（ボタンの横に出す名前）。画面側の部品と、テストで同じものを見る */
export const KEY_LABELS = { check: 'Ctrl+Enter', next: 'Enter', prev: '←', dontKnow: '0', sure: '1', unsure: '2', flag: 'R' };

/** ボタンの横に出すキーの名前（パソコンの幅だけ見える。css の .keyname。読み上げには入れない） */
export const keyHint = (label) => `<kbd class="keyname" aria-hidden="true">${label}</kbd>`;

/** 日本語の変換を確定する Enter（e.isComposing、または古い形式の keyCode 229） */
const composing = (e) => !!e.isComposing || e.keyCode === 229;

/**
 * 共通の前ぶれ：長押し・Alt/Meta つき・変換中は null。Ctrl つきは ctrl＝true で知らせる（Ctrl+Enter だけ使うため）
 * @returns {null | { ctrl: boolean }}
 */
function gate(e) {
  if (!e || e.repeat || e.altKey || e.metaKey || composing(e)) return null;
  return { ctrl: !!e.ctrlKey };
}

/** 入力欄にいるとき：Esc は閉じる。スマホの Enter は閉じる（今までどおり）。それ以外は入力に使うので null */
function inInputAction(e, s) {
  if (e.ctrlKey || e.shiftKey) return null;
  if (e.key === 'Escape') return 'blur';
  if (e.key === 'Enter' && s.coarse) return 'blur';
  return null;
}

/** A〜J の押した位置（0〜）。選択肢の数を超える・A〜J でないときは -1 */
function letterPos(e, count) {
  if (e.ctrlKey || e.key.length !== 1) return -1;
  const p = LETTERS.indexOf(e.key.toUpperCase());
  return p >= 0 && p < count ? p : -1;
}

/**
 * 練習・今日の復習（js/quiz.js）
 * @param {{ key: string, ctrlKey?: boolean, shiftKey?: boolean, altKey?: boolean, metaKey?: boolean, repeat?: boolean, isComposing?: boolean, keyCode?: number }} e
 * @param {{ inInput: boolean, coarse?: boolean, checked: boolean, result?: 'ok'|'ng'|null, conf?: 'sure'|'unsure'|null,
 *           answered: boolean, optionCount: number, first: boolean, last: boolean }} s
 *   inInput＝記述の入力欄にいる／checked＝答え合わせ済み／result・conf＝その結果と自信／answered＝答えが入っている（空でない）／
 *   optionCount＝選択肢の数（記述問題は 0）／first・last＝最初・最後の問題
 * @returns {'check'|'next'|'prev'|'dont-know'|'conf-sure'|'conf-unsure'|'blur'|`pick:${number}`|null}
 */
export function quizKey(e, s) {
  const g = gate(e);
  if (!g) return null;
  // Ctrl つき：Ctrl+Enter（答え合わせ。選択問題も記述問題も、入力欄の中でも）だけ。ほかの Ctrl つきは今までどおり効かせない
  if (g.ctrl) return e.key === 'Enter' && !e.shiftKey && !s.checked && s.answered ? 'check' : null;
  if (s.inInput) return inInputAction(e, s);
  const plain = !e.shiftKey;
  const waitingConf = s.checked && s.result === 'ok' && !s.conf; // 「正解！自信はありましたか？」：1・2 で選ぶまで進めない
  switch (e.key) {
    case 'Enter':
    case 'ArrowRight':
      return plain && s.checked && !waitingConf ? 'next' : null;
    case 'ArrowLeft':
      return plain && !s.first ? 'prev' : null;
    case '0':
      return !s.checked ? 'dont-know' : null;
    case '1':
    case '2': {
      const conf = e.key === '1' ? 'sure' : 'unsure';
      return s.checked && s.result === 'ok' && s.conf !== conf ? `conf-${conf}` : null; // 同じものを押しても何もしない
    }
    default: {
      const p = s.checked ? -1 : letterPos(e, s.optionCount);
      return p >= 0 ? `pick:${p}` : null;
    }
  }
}

/**
 * 電卓が開いているときのキー（設計書 27。練習・今日の復習・模試で共通）。quizKey・mockKey より先に呼ぶ。
 * 0〜9・小数点・＋−＊／・Backspace（BS）・＝・テンキーの Enter（＝）は電卓へ。Esc＝電卓を閉じる。
 * そのほかのキー（Enter・←・→・Ctrl+Enter・A〜J など）は null＝今までどおり quizKey・mockKey へ。
 * 数字は電卓に取られるので、そのあいだ 0＝わからない・1＝自信あり・2＝あやふや は効かない（ボタンで押す）。
 * 入力欄にいるとき・電卓が閉じているときは null。Shift は見ない（日本語の配列では ＋ と ＊ が Shift つき）
 * @param {object} e quizKey と同じ（code も見る：テンキーの Enter は 'NumpadEnter'）
 * @param {{ open: boolean, inInput: boolean }} s open＝電卓が開いている／inInput＝入力欄にいる
 * @returns {string|null} 電卓のキーの名前（js/calc.js の CALC_KEYS）か 'close'
 */
export function calcKey(e, s) {
  if (!s.open || s.inInput || !e || e.repeat || e.altKey || e.metaKey || e.ctrlKey || composing(e)) return null;
  const k = e.key;
  if (/^[0-9]$/.test(k)) return k;
  if (k === '.' || k === 'Decimal') return '.';
  if (k === '+' || k === '-' || k === '*' || k === '/') return k;
  if (k === '=') return '=';
  if (k === 'Enter' && e.code === 'NumpadEnter') return '=';
  if (k === 'Backspace') return 'BS';
  if (k === 'Escape') return 'close';
  return null;
}

/**
 * メモが開いているとき（設計書 27 フェーズ2。quizKey・mockKey より先に呼ぶ）
 * @param {object} e quizKey と同じ
 * @param {{ open: boolean, inInput: boolean, inMemoText: boolean }} s open＝メモが開いている／inInput＝入力欄にいる／
 *   inMemoText＝文字のメモ（textarea）に入力中
 * @returns {'type'|'blur'|'close'|null} type＝文字の入力に使う（ほかの操作は何もしない。Enter・Ctrl+Enter・スマホの Enter も）／
 *   blur＝文字のメモを閉じる（Esc）／close＝メモを閉じる（入力欄の外の Esc）／null＝メモは使わない
 */
export function memoKey(e, s) {
  if (!s.open || !e) return null;
  if (s.inMemoText) {
    const plain = !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && !composing(e);
    return e.key === 'Escape' && plain ? 'blur' : 'type';
  }
  if (s.inInput || e.repeat || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || composing(e)) return null;
  return e.key === 'Escape' ? 'close' : null;
}

/**
 * 模試（js/mock-exam.js）。答え合わせ・わからない・自信のボタンはないので、Ctrl+Enter と 0・1・2 は効かない
 * @param {object} e quizKey と同じ
 * @param {{ inInput: boolean, coarse?: boolean, optionCount: number, first: boolean, last: boolean }} s
 * @returns {'next'|'prev'|'finish'|'flag'|'blur'|`pick:${number}`|null}
 */
export function mockKey(e, s) {
  const g = gate(e);
  if (!g || g.ctrl) return null;
  if (s.inInput) return inInputAction(e, s);
  const plain = !e.shiftKey;
  switch (e.key) {
    case 'Enter':
      return plain ? (s.last ? 'finish' : 'next') : null; // 最後の問題の Enter は「採点する」（確認が出る）
    case 'ArrowRight':
      return plain && !s.last ? 'next' : null;
    case 'ArrowLeft':
      return plain && !s.first ? 'prev' : null;
    default: {
      if (e.key === 'r' || e.key === 'R') return 'flag'; // 選択肢（A〜J）と重ならない
      const p = letterPos(e, s.optionCount);
      return p >= 0 ? `pick:${p}` : null;
    }
  }
}
