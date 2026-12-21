// 電卓の計算のテスト（設計書 27）。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcAnswerText, calcDisplay, calcInit, calcPress, calcPressAll, plainNumber, withCommas } from '../js/calc.js';

/** キーを順に押して、表示の値を返す。'2+3*4=' のような文字は1字ずつ、配列はそのまま */
const run = (keys, s = calcInit()) => calcPressAll(s, Array.isArray(keys) ? keys : [...keys]);
const shown = (keys, s) => calcDisplay(run(keys, s)).value;

test('押した順に計算する（式の優先順位は使わない）：2＋3×4＝ は 20', () => {
  assert.equal(shown('2+3*4='), '20');
  assert.equal(shown('10-4/3='), '2');
  assert.equal(shown('7*6='), '42');
});

test('演算子を押すと、そこまでの結果が出て、式に「12 ＋」と出る', () => {
  const s = run('5+7+');
  assert.equal(calcDisplay(s).value, '12');
  assert.equal(calcDisplay(s).expr, '12 ＋');
});

test('演算子を続けて押したら、演算子を変えるだけ', () => {
  assert.equal(shown('8+-3='), '5');
  assert.equal(calcDisplay(run('8+*')).expr, '8 ×');
});

test('＝のあとの式は「2 ＋ 3 ＝」', () => {
  assert.equal(calcDisplay(run('2+3=')).expr, '2 ＋ 3 ＝');
});

test('＝を続けて押すと、直前の計算をくり返す（2＋3＝＝ → 5, 8）', () => {
  const a = run('2+3=');
  assert.equal(calcDisplay(a).value, '5');
  const b = calcPress(a, '=');
  assert.equal(calcDisplay(b).value, '8');
  assert.equal(calcDisplay(b).expr, '5 ＋ 3 ＝');
  assert.equal(shown('10-2==='), '4');
  assert.equal(shown('3*2==='), '24');
});

test('「3 ＋ ＝」は 3＋3。＝のあとに数字を打つと、新しい計算', () => {
  assert.equal(shown('3+='), '6');
  const s = run('2+3=4');
  assert.equal(calcDisplay(s).value, '4');
  assert.equal(calcDisplay(s).expr, '');
  assert.equal(shown('2+3=4='), '4', '前の計算はくり返さない');
});

test('÷0 はエラー。エラーのあとは AC か数字で戻る。ほかのキーは効かない', () => {
  const e = run('5/0=');
  assert.equal(calcDisplay(e).value, 'エラー');
  assert.equal(calcDisplay(e).err, true);
  assert.equal(calcDisplay(calcPress(e, '+')).value, 'エラー');
  assert.equal(calcDisplay(calcPress(e, 'sqrt')).value, 'エラー');
  assert.equal(calcDisplay(calcPress(e, 'AC')).value, '0');
  assert.equal(calcDisplay(calcPress(e, '7')).value, '7');
  assert.equal(calcDisplay(calcPress(e, '.')).value, '0.');
  assert.equal(shown('5/0+'), 'エラー', '演算子で計算したときも');
});

test('√ と x²：表示の値にすぐ効く。負の数の √ はエラー', () => {
  assert.equal(shown(['9', 'sqrt']), '3');
  assert.equal(shown(['2', 'sqrt']), '1.41421356237');
  assert.equal(shown(['1', '2', 'sq']), '144');
  assert.equal(shown(['9', '+', '1', '6', 'sqrt', '=']), '13', '右の数にも効く');
  assert.equal(shown(['4', 'neg', 'sqrt']), 'エラー');
  assert.equal(shown(['1', '.', '5', 'sq']), '2.25');
});

test('±：表示の値の符号を変える（打っている途中も、結果も）', () => {
  assert.equal(shown(['1', '2', 'neg']), '-12');
  assert.equal(shown(['1', '2', 'neg', 'neg']), '12');
  assert.equal(shown(['5', '+', '3', '=', 'neg']), '-8');
  assert.equal(shown(['neg']), '0', '0 は変わらない');
  assert.equal(shown(['3', 'neg', '+', '5', '=']), '2');
});

test('BS：打っている途中の最後の1字を消す。結果には効かない', () => {
  assert.equal(shown(['1', '2', '3', 'BS']), '12');
  assert.equal(shown(['5', 'BS']), '0');
  assert.equal(shown(['1', '.', '5', 'BS']), '1.');
  assert.equal(shown(['2', '+', '3', '=', 'BS']), '5');
  assert.equal(shown(['7', 'neg', 'BS']), '0');
});

test('00：0 を2つ。先頭では 0 のまま', () => {
  assert.equal(shown(['1', '00']), '100');
  assert.equal(shown(['00']), '0');
  assert.equal(shown(['00', '00', '5']), '5');
  assert.equal(shown(['0', '.', '00', '1']), '0.001');
});

test('小数点は1つまで。先頭で押すと 0.', () => {
  assert.equal(shown('1.2.3'), '1.23');
  assert.equal(shown('.5'), '0.5');
  assert.equal(shown('.5+.25='), '0.75');
});

test('浮動小数の誤差は有効数字 12 桁で丸める（0.1＋0.2＝0.3）', () => {
  assert.equal(shown('.1+.2='), '0.3');
  assert.equal(shown('1/3='), '0.333333333333');
  assert.equal(shown('2/3='), '0.666666666667');
  assert.equal(shown('1/3*3='), '1');
  assert.equal(shown('1.1*1.1='), '1.21');
});

test('桁あふれ：整数部が 12 桁を超えたらエラー。打てる数字は 12 桁まで', () => {
  assert.equal(shown('999999999999'), '999,999,999,999');
  assert.equal(shown('9999999999999'), '999,999,999,999', '13 桁目は入らない');
  assert.equal(shown('999999999999+1='), 'エラー');
  assert.equal(shown(['9', '9', '9', '9', '9', '9', '9', 'sq']), 'エラー');
  assert.equal(shown(['9', '9', '9', '9', '9', '9', 'sq']), '999,998,000,001');
  assert.equal(shown(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '1', '00']), '123,456,789,010', '00 は残りが1桁なら 0 を1つ');
});

test('メモリー：M+／M− で足す・引く、MR で呼び出す、MC で消す。印「M」', () => {
  let s = run(['5', 'M+']);
  assert.equal(calcDisplay(s).mem, true);
  assert.equal(calcDisplay(s).value, '5');
  s = run(['3', 'M+', '2', 'M-'], s); // 5 + 3 − 2 = 6
  assert.equal(calcDisplay(calcPress(s, 'MR')).value, '6');
  s = run(['AC'], s);
  assert.equal(calcDisplay(s).value, '0');
  assert.equal(calcDisplay(s).mem, true, 'AC ではメモリーは消えない');
  assert.equal(shown(['MR'], s), '6');
  assert.equal(shown(['1', '0', '+', 'MR', '='], s), '16');
  s = run(['MC'], s);
  assert.equal(calcDisplay(s).mem, false);
  assert.equal(shown(['MR'], s), '0');
  assert.equal(calcDisplay(run(['4', 'M+', '4', 'M-'])).mem, false, '0 になったら印は消える');
});

test('M+ のあとに数字を打つと、新しい数（入力中の数はそこで確定）', () => {
  assert.equal(shown(['1', '2', 'M+', '3']), '3');
  assert.equal(shown(['2', '+', '3', 'M+', '=']), '5', '待っている計算はそのまま');
});

test('メモリーはエラーでも消えない', () => {
  const s = run(['7', 'M+', '1', '/', '0', '=']);
  assert.equal(calcDisplay(s).err, true);
  assert.equal(calcDisplay(s).mem, true);
  assert.equal(shown(['AC', 'MR'], s), '7');
});

test('表示：整数部に3桁ごとのカンマ。打っている途中の「12.」「0.50」はそのまま', () => {
  assert.equal(shown('1234567'), '1,234,567');
  assert.equal(shown('1234.5'), '1,234.5');
  assert.equal(shown('12.'), '12.');
  assert.equal(shown('0.50'), '0.50');
  assert.equal(shown(['1', '2', '3', '4', 'neg']), '-1,234');
  assert.equal(withCommas('-1234567.891'), '-1,234,567.891');
});

test('「答えに入れる」の書き方：カンマなし・指数表記にしない・末尾の余計な 0 なし。エラーは null', () => {
  assert.equal(calcAnswerText(run('2.50')), '2.5');
  assert.equal(calcAnswerText(run('1234567')), '1234567');
  assert.equal(calcAnswerText(run('12.')), '12');
  assert.equal(calcAnswerText(run('.1+.2=')), '0.3');
  assert.equal(calcAnswerText(run(['3', 'neg'])), '-3');
  assert.equal(calcAnswerText(run('1/3=')), '0.333333333333');
  assert.equal(calcAnswerText(run('1/1000000/10=')), '0.0000001', '小さい数も指数表記にしない');
  assert.equal(calcAnswerText(run('5/0=')), null);
  assert.equal(calcAnswerText(calcInit()), '0');
});

test('plainNumber：大きい数・小さい数・負の数', () => {
  assert.equal(plainNumber(123456789012), '123456789012');
  assert.equal(plainNumber(1e-7), '0.0000001');
  assert.equal(plainNumber(-0.000123), '-0.000123');
  assert.equal(plainNumber(100), '100');
  assert.equal(plainNumber(-0), '0');
  assert.equal(plainNumber(0.1 + 0.2), '0.3');
});

test('知らないキーは何もしない。元の状態は変えない', () => {
  const s = run('12');
  assert.equal(calcPress(s, '%'), s);
  const before = JSON.stringify(s);
  calcPress(s, '+');
  assert.equal(JSON.stringify(s), before);
});
