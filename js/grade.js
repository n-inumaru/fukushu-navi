// 採点と、選択肢の並べ方（問題の形は設計書 5.1）。画面に依存しない純粋な関数
//
// 答えの形：単一選択・複数選択は「元の選択肢の番号（0始まり）の配列」、記述は文字列。
// 選択肢は、表示するときだけ並べ替える（optionOrder）。保存する答えは、いつも元の番号。

export const LETTERS = 'ABCDEFGHIJ';

/**
 * 記述の答えをそろえる（html5-lv2-mock と同じ決まり＋全角の英数字・記号を半角に）。
 * 空白と ; " ' ` を除き、末尾の () を外す。大文字・小文字は区別する（HTML や API の名前は区別があるため）
 */
export function normWritten(s) {
  return String(s ?? '')
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, '')
    .replace(/[;"'`“”‘’]/g, '')
    .replace(/\(\)$/, '');
}

/** 答えたか（選択は1つ以上、記述は空白以外の文字がある） */
export function isAnswered(q, ans) {
  if (q.k === 'w') return typeof ans === 'string' && ans.trim() !== '';
  return Array.isArray(ans) && ans.length > 0;
}

/** 正解か。複数選択は、正解を全部選んで、ほかを選んでいないときだけ正解 */
export function isCorrect(q, ans) {
  if (q.k === 'w') {
    if (!isAnswered(q, ans)) return false;
    const n = normWritten(ans);
    return n !== '' && q.a.some((x) => normWritten(x) === n);
  }
  if (!Array.isArray(ans) || ans.length !== q.a.length || new Set(ans).size !== ans.length) return false;
  return q.a.every((x) => ans.includes(x));
}

/** 選択肢をタップしたときの答え：単一は置き換え、複数は付け外し（小さい順にそろえる） */
export function toggleChoice(q, ans, j) {
  if (q.k === 's') return [j];
  const cur = Array.isArray(ans) ? ans : [];
  return (cur.includes(j) ? cur.filter((x) => x !== j) : [...cur, j]).sort((a, b) => a - b);
}

/**
 * 選択肢の並びを変えない問題か：記述、fix の印がある問題、選択肢が数字だけの問題（「1」「2」…の並びに意味がある）。
 * html5-lv2-mock と同じ決まり
 */
export const keepsOrder = (q) => q.k === 'w' || q.fix === true || /^`?\d+`?$/.test(String(q.o?.[0] ?? '').trim());

/**
 * 表示する選択肢の順番（元の番号の配列）。答えの位置を覚えてしまわないように、出すたびに並べ替える
 * @param {() => number} rand 0以上1未満を返す関数（テストでは固定の値を渡す）
 */
export function optionOrder(q, rand = Math.random) {
  if (q.k === 'w') return [];
  const order = q.o.map((_, i) => i);
  if (keepsOrder(q)) return order;
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** 元の番号の答え → 表示の記号（「A、C」）。order は optionOrder の結果 */
export function lettersOf(ans, order) {
  return [...(ans || [])]
    .map((j) => order.indexOf(j))
    .filter((p) => p >= 0)
    .sort((a, b) => a - b)
    .map((p) => LETTERS[p])
    .join('、');
}

/** 問題の形式の表示（「1つ選ぶ」「3つ選ぶ」「記述」） */
export const kindLabel = (q) => (q.k === 's' ? '1つ選ぶ' : q.k === 'm' ? `${q.a.length}つ選ぶ` : '記述');

/**
 * 記述の答えに合うキーボード：受け付ける答えが全部半角の英数字・記号なら 'latin'（英字のキーボードで開く）、
 * 日本語を含むなら 'text'（ふつうのキーボード）
 */
export const answerKeyboard = (q) => (q.k === 'w' && q.a.every((x) => /^[\x20-\x7e]+$/.test(x)) ? 'latin' : 'text');
