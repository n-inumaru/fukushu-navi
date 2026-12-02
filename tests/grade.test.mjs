// 採点・選択肢の並べ方のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerKeyboard, isAnswered, isCorrect, keepsOrder, kindLabel, lettersOf, normWritten, optionOrder, toggleChoice } from '../js/grade.js';

const single = { k: 's', o: ['あ', 'い', 'う', 'え'], a: [2] };
const multi = { k: 'm', o: ['a', 'b', 'c', 'd', 'e'], a: [0, 2, 4] };
const written = { k: 'w', a: ['getContext', 'canvas.getContext'] };

test('単一選択：正解の1つだけを選んだら正解', () => {
  assert.equal(isCorrect(single, [2]), true);
  assert.equal(isCorrect(single, [1]), false);
  assert.equal(isCorrect(single, []), false);
  assert.equal(isCorrect(single, null), false);
  assert.equal(isCorrect(single, [2, 2]), false);
});

test('複数選択：全部そろって、ほかを選んでいないときだけ正解（順番は関係ない）', () => {
  assert.equal(isCorrect(multi, [4, 0, 2]), true);
  assert.equal(isCorrect(multi, [0, 2]), false, '足りない');
  assert.equal(isCorrect(multi, [0, 1, 2, 4]), false, '余分');
  assert.equal(isCorrect(multi, [0, 0, 2]), false, '重複');
});

test('記述：空白・記号・末尾の () ・全角を無視。大文字・小文字は区別する', () => {
  assert.equal(isCorrect(written, 'getContext'), true);
  assert.equal(isCorrect(written, ' getContext() '), true);
  assert.equal(isCorrect(written, 'ｇｅｔＣｏｎｔｅｘｔ'), true, '全角の英字');
  assert.equal(isCorrect(written, 'canvas.getContext;'), true);
  assert.equal(isCorrect(written, 'getcontext'), false, '大文字・小文字');
  assert.equal(isCorrect(written, ''), false);
  assert.equal(isCorrect(written, ';'), false, '記号だけは答えなし');
  assert.equal(isCorrect({ k: 'w', a: ['0.3', '.3'] }, '０．３'), true, '全角の数字と点');
  assert.equal(isCorrect({ k: 'w', a: ['反対'] }, '反対 '), true, '日本語');
  assert.equal(normWritten('a　b'), 'ab', '全角の空白も消す');
});

test('答えたか', () => {
  assert.equal(isAnswered(single, []), false);
  assert.equal(isAnswered(single, [0]), true);
  assert.equal(isAnswered(written, '  '), false);
  assert.equal(isAnswered(written, 'x'), true);
});

test('選択のタップ：単一は置き換え、複数は付け外し（小さい順）', () => {
  assert.deepEqual(toggleChoice(single, [1], 3), [3]);
  assert.deepEqual(toggleChoice(multi, [4], 0), [0, 4]);
  assert.deepEqual(toggleChoice(multi, [0, 4], 4), [0]);
  assert.deepEqual(toggleChoice(multi, null, 2), [2]);
});

test('選択肢の並べ替え：元の番号を全部含む。fix・数字だけの選択肢・記述は並べ替えない', () => {
  const seq = [0.9, 0.1, 0.5, 0.3];
  let i = 0;
  const rand = () => seq[i++ % seq.length];
  const order = optionOrder(multi, rand);
  assert.deepEqual([...order].sort(), [0, 1, 2, 3, 4]);
  assert.notDeepEqual(order, [0, 1, 2, 3, 4]);
  assert.deepEqual(optionOrder({ ...single, fix: true }, rand), [0, 1, 2, 3]);
  assert.deepEqual(optionOrder({ k: 's', o: ['1', '2', '3'], a: [0] }, rand), [0, 1, 2]);
  assert.deepEqual(optionOrder({ k: 's', o: ['`2`', '`3`'], a: [0] }, rand), [0, 1]);
  assert.deepEqual(optionOrder(written), []);
  assert.equal(keepsOrder(single), false);
});

test('表示の記号：元の番号 → 並べ替えたあとの A・B…', () => {
  // 表示の順：元の 2, 0, 1, 3 → A=2, B=0, C=1, D=3
  assert.equal(lettersOf([0, 3], [2, 0, 1, 3]), 'B、D');
  assert.equal(lettersOf([2], [2, 0, 1, 3]), 'A');
  assert.equal(lettersOf([], [0, 1]), '');
});

test('形式の表示と、記述のキーボード', () => {
  assert.equal(kindLabel(single), '1つ選ぶ');
  assert.equal(kindLabel(multi), '3つ選ぶ');
  assert.equal(kindLabel(written), '記述');
  assert.equal(answerKeyboard(written), 'latin');
  assert.equal(answerKeyboard({ k: 'w', a: ['反対'] }), 'text');
  assert.equal(answerKeyboard({ k: 'w', a: ['0.3', '.3'] }), 'latin');
});
