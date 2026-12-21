// 電卓の計算（設計書 27。純粋な関数だけ。画面には触らない）。
// 普通の電卓と同じ「押した順」に計算する（2＋3×4＝ は 20。式の優先順位は使わない）。
// 浮動小数の誤差は、表示のとき有効数字 12 桁で丸める（0.1＋0.2＝0.3。中の値は丸めない＝1÷3×3＝1）。整数部が 12 桁を超える・÷0・負の数の √ は「エラー」。
// エラーのあとは AC か数字（小数点）で戻る。メモリーは AC でもエラーでも消えない（MC だけで消える）
//
// キーの名前：'0'〜'9'・'00'・'.'・'+'・'-'・'*'・'/'・'='・'AC'・'BS'・'neg'（±）・'sqrt'（√）・'sq'（x²）・'M+'・'M-'・'MR'・'MC'

/** 入力できる数字の桁数（符号・小数点は数えない） */
export const MAX_DIGITS = 12;
/** これ以上の大きさ（整数部が 13 桁以上）はエラー */
const LIMIT = 1e12;

export const CALC_KEYS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '.', '+', '-', '*', '/', '=', 'AC', 'BS', 'neg', 'sqrt', 'sq', 'M+', 'M-', 'MR', 'MC'];

/** 式に出す演算子の記号 */
export const OP_SYMBOL = { '+': '＋', '-': '−', '*': '×', '/': '÷' };

/**
 * 電卓の状態（作り直して返す。元は変えない）
 * input：打っている途中の数の文字（null＝打っていない。value を出す）／value：表示の値／acc・op：左の数と、待っている演算子／
 * awaiting：演算子を押した直後（次の数をまだ打っていない）／rep：＝のくり返し用（直前の演算子と右の数）／
 * expr：表示の上の小さな式／mem：メモリー／err：エラー
 */
export function calcInit(mem = 0) {
  return { input: null, value: 0, acc: null, op: null, awaiting: false, rep: null, expr: '', mem, err: false };
}

/** 有効数字 12 桁に丸める（-0 は 0 に） */
export function round12(n) {
  const r = Number(n.toPrecision(12));
  return Object.is(r, -0) ? 0 : r;
}

/** 計算の結果が使えるか（有限で、整数部が 12 桁まで） */
const fits = (n) => Number.isFinite(n) && Math.abs(round12(n)) < LIMIT;

/** 指数表記にしない、カンマなしの書き方（有効数字 12 桁・末尾の余計な 0 なし）。例 2.5・-0.000001・123456789012 */
export function plainNumber(n) {
  const r = round12(n);
  if (r === 0) return '0';
  const [mant, expPart] = r.toPrecision(12).split('e');
  const neg = mant.startsWith('-');
  const digits = mant.replace(/[-.]/g, ''); // 数字だけ
  const dot = mant.replace('-', '').indexOf('.');
  // 整数部の桁数（指数表記なら、指数から決める）
  const intLen = expPart != null ? 1 + Number(expPart) : dot === -1 ? digits.length : dot;
  let s;
  if (intLen <= 0) s = `0.${'0'.repeat(-intLen)}${digits}`;
  else if (intLen >= digits.length) s = digits + '0'.repeat(intLen - digits.length);
  else s = `${digits.slice(0, intLen)}.${digits.slice(intLen)}`;
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  s = s.replace(/^0+(?=\d)/, '');
  return neg ? `-${s}` : s;
}

/** 表示用：整数部に 3 桁ごとのカンマ（打っている途中の「12.」「0.50」もそのまま） */
export function withCommas(text) {
  const m = /^(-?)(\d+)(.*)$/.exec(text);
  if (!m) return text;
  return `${m[1]}${m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${m[3]}`;
}

/** いまの表示の数（打っている途中なら、その数） */
export function calcValue(s) {
  return s.input != null ? Number(s.input) : s.value;
}

const digitCount = (text) => text.replace(/[-.]/g, '').length;

function compute(a, op, b) {
  if (op === '/' && b === 0) return null;
  const r = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : a / b;
  return fits(r) ? r : null; // 中は丸めずに持つ（丸めるのは表示と「答えに入れる」のとき）
}

const error = (s) => ({ ...calcInit(s.mem), err: true });
const show = (n) => withCommas(plainNumber(n));

/** 数字（'0'〜'9'・'00'）と小数点 */
function typeKey(s, key) {
  let cur = s.input;
  if (cur == null) {
    // 新しい数を打ち始める。＝のあとなら、計算もやり直し（メモリーは残す）
    if (s.rep && !s.op) s = { ...s, rep: null, expr: '' };
    cur = key === '.' ? '0.' : key === '00' ? '0' : key;
    return { ...s, input: cur, awaiting: false };
  }
  if (key === '.') return cur.includes('.') ? s : { ...s, input: `${cur}.` };
  const neg = cur.startsWith('-');
  const body = neg ? cur.slice(1) : cur;
  let next;
  if (body === '0') next = key === '00' ? '0' : key; // 先頭の 0 は 1 つだけ
  else {
    const room = MAX_DIGITS - digitCount(body);
    if (room <= 0) return s;
    next = body + (key === '00' ? '0'.repeat(Math.min(2, room)) : key);
  }
  return { ...s, input: neg ? `-${next}` : next };
}

/** 表示の値を置き換える（√・x²・±・MR）。打っている途中の数は確定する */
function setValue(s, v) {
  if (v == null || !fits(v)) return error(s);
  const base = s.rep && !s.op ? { ...s, rep: null, expr: '' } : s; // ＝のあとの √ などは、新しい計算の始まり
  return { ...base, input: null, value: v, awaiting: false };
}

/**
 * キーを 1 つ押す
 * @param {ReturnType<typeof calcInit>} s
 * @param {string} key CALC_KEYS のどれか（ほかは何もしない）
 */
export function calcPress(s, key) {
  if (!CALC_KEYS.includes(key)) return s;
  if (key === 'AC') return calcInit(s.mem);
  if (key === 'MC') return { ...s, mem: 0 };
  if (s.err) {
    // エラーのあとは、AC・数字・小数点で戻る（ほかは効かない）
    if (/^\d+$/.test(key) || key === '.') return typeKey(calcInit(s.mem), key);
    return s;
  }
  if (/^\d+$/.test(key) || key === '.') return typeKey(s, key);

  if (key === 'BS') {
    // 打っている途中の数だけ。計算の結果には効かない
    if (s.input == null) return s;
    let t = s.input.slice(0, -1);
    if (t === '' || t === '-') t = '0';
    return { ...s, input: t };
  }

  if (key === 'neg') {
    if (s.input != null) {
      if (Number(s.input) === 0 && !s.input.includes('.')) return s;
      return { ...s, input: s.input.startsWith('-') ? s.input.slice(1) : `-${s.input}` };
    }
    const v = calcValue(s);
    return v === 0 ? s : setValue(s, -v);
  }

  if (key === 'sqrt') {
    const v = calcValue(s);
    return v < 0 ? error(s) : setValue(s, Math.sqrt(v));
  }
  if (key === 'sq') {
    const v = calcValue(s);
    return setValue(s, v * v);
  }

  if (key === 'MR') return setValue(s, s.mem);
  if (key === 'M+' || key === 'M-') {
    const v = calcValue(s);
    const mem = key === 'M+' ? s.mem + v : s.mem - v;
    if (!fits(mem)) return error(s);
    return { ...s, mem, input: null, value: v };
  }

  if (key in OP_SYMBOL) {
    // 演算子を続けて押したら、演算子を変えるだけ
    if (s.op && s.awaiting) return { ...s, op: key, expr: `${show(s.acc)} ${OP_SYMBOL[key]}` };
    const v = calcValue(s);
    let acc = v;
    if (s.op && s.acc != null) {
      acc = compute(s.acc, s.op, v);
      if (acc == null) return error(s);
    }
    return { ...s, input: null, value: acc, acc, op: key, awaiting: true, rep: null, expr: `${show(acc)} ${OP_SYMBOL[key]}` };
  }

  if (key === '=') {
    if (s.op) {
      const a = s.acc;
      const b = s.awaiting ? s.acc : calcValue(s); // 「3 ＋ ＝」は 3＋3
      const r = compute(a, s.op, b);
      if (r == null) return error(s);
      return { ...s, input: null, value: r, acc: null, op: null, awaiting: false, rep: { op: s.op, b }, expr: `${show(a)} ${OP_SYMBOL[s.op]} ${show(b)} ＝` };
    }
    if (s.rep) {
      // ＝を続けて押す：直前の計算をくり返す（2＋3＝＝ → 5, 8）
      const a = calcValue(s);
      const r = compute(a, s.rep.op, s.rep.b);
      if (r == null) return error(s);
      return { ...s, input: null, value: r, expr: `${show(a)} ${OP_SYMBOL[s.rep.op]} ${show(s.rep.b)} ＝` };
    }
    return { ...s, input: null, value: calcValue(s) };
  }
  return s;
}

/** 何回か押す（テスト・e2e 用） */
export const calcPressAll = (s, keys) => keys.reduce(calcPress, s);

/**
 * 表示するもの
 * @returns {{ value: string, expr: string, mem: boolean, err: boolean }}
 */
export function calcDisplay(s) {
  const mem = round12(s.mem) !== 0;
  if (s.err) return { value: 'エラー', expr: '', mem, err: true };
  return { value: s.input != null ? withCommas(s.input) : show(s.value), expr: s.expr, mem, err: false };
}

/** 「答えに入れる」で入れる文字（カンマなし・指数表記にしない・末尾の余計な 0 なし）。エラーのときは null */
export function calcAnswerText(s) {
  return s.err ? null : plainNumber(calcValue(s));
}
