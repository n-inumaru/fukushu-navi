// パソコンのキー操作の対応表のテスト（設計書 24 フェーズ3）。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcKey, memoKey, mockKey, quizKey } from '../js/keys.js';

const ev = (key, o = {}) => ({ key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false, isComposing: false, keyCode: 0, ...o });

/** 練習の状態。既定は「答える前・選択問題・4択・途中の問題」 */
const before = { inInput: false, coarse: false, checked: false, result: null, conf: null, answered: false, optionCount: 4, first: false, last: false };
const picked = { ...before, answered: true };
const waitConf = { ...before, checked: true, result: 'ok', conf: null, answered: true };
const doneOk = { ...before, checked: true, result: 'ok', conf: 'sure', answered: true };
const doneNg = { ...before, checked: true, result: 'ng', conf: null, answered: true };
const written = { ...before, optionCount: 0 };
const typing = { ...written, inInput: true, answered: true };

const KEYS = ['Enter', 'ArrowRight', 'ArrowLeft', '0', '1', '2', 'a', 'D', 'k', 'r', 'Escape', ' ', 'Tab'];
const all = (fn, s) => Object.fromEntries(KEYS.map((k) => [k, fn(ev(k), s)]));

test('練習・答える前：A〜J で選ぶ・0 でわからない・←（最初でなければ）で前へ。Enter・→・1・2 は何もしない', () => {
  const r = all(quizKey, before);
  assert.deepEqual(r, { Enter: null, ArrowRight: null, ArrowLeft: 'prev', 0: 'dont-know', 1: null, 2: null, a: 'pick:0', D: 'pick:3', k: null, r: null, Escape: null, ' ': null, Tab: null });
});

test('練習・最初の問題では ← は何もしない', () => {
  assert.equal(quizKey(ev('ArrowLeft'), { ...before, first: true }), null);
  assert.equal(quizKey(ev('ArrowLeft'), { ...doneOk, first: true }), null);
});

test('練習・選択肢の数を超える文字は選ばない（2択なら C は何もしない）。大文字・小文字どちらも', () => {
  const two = { ...before, optionCount: 2 };
  assert.equal(quizKey(ev('b'), two), 'pick:1');
  assert.equal(quizKey(ev('B'), two), 'pick:1');
  assert.equal(quizKey(ev('c'), two), null);
  assert.equal(quizKey(ev('j'), { ...before, optionCount: 10 }), 'pick:9');
  assert.equal(quizKey(ev('K'), { ...before, optionCount: 10 }), null);
});

test('練習・記述問題（入力欄の外）：A〜J では選ばない。0 でわからない', () => {
  assert.equal(quizKey(ev('a'), written), null);
  assert.equal(quizKey(ev('0'), written), 'dont-know');
});

test('答え合わせ（Ctrl+Enter）：答えが入っているときだけ。選択問題でも記述問題でも同じ', () => {
  assert.equal(quizKey(ev('Enter', { ctrlKey: true }), picked), 'check');
  assert.equal(quizKey(ev('Enter', { ctrlKey: true }), before), null, '未選択');
  assert.equal(quizKey(ev('Enter', { ctrlKey: true }), { ...written, answered: true }), 'check', '記述（入力欄の外）');
  assert.equal(quizKey(ev('Enter', { ctrlKey: true }), typing), 'check', '記述（入力欄の中）');
  assert.equal(quizKey(ev('Enter', { ctrlKey: true }), { ...typing, answered: false }), null, '記述が空');
  assert.equal(quizKey(ev('Enter', { ctrlKey: true }), doneOk), null, '答え合わせのあと');
  assert.equal(quizKey(ev('Enter', { ctrlKey: true }), doneNg), null);
  assert.equal(quizKey(ev('Enter', { ctrlKey: true }), waitConf), null, '自信待ち');
});

test('Ctrl つきのほかのキー・Alt・Meta つきは効かせない', () => {
  for (const k of ['a', '0', '1', 'ArrowLeft', 'ArrowRight', 'Enter']) {
    for (const m of ['altKey', 'metaKey']) assert.equal(quizKey(ev(k, { [m]: true }), picked), null, `${m}+${k}`);
  }
  for (const k of ['a', '0', '1', '2', 'ArrowLeft', 'ArrowRight']) assert.equal(quizKey(ev(k, { ctrlKey: true }), doneOk), null, `Ctrl+${k}`);
  assert.equal(quizKey(ev('Enter', { altKey: true }), picked), null);
  assert.equal(quizKey(ev('Enter', { ctrlKey: true, shiftKey: true }), picked), null);
  assert.equal(quizKey(ev('Enter', { metaKey: true }), picked), null, 'Cmd+Enter は使わない');
});

test('長押し（repeat）・変換中は何もしない', () => {
  for (const k of KEYS) assert.equal(quizKey(ev(k, { repeat: true }), doneOk), null, `repeat ${k}`);
  assert.equal(quizKey(ev('Enter', { ctrlKey: true, repeat: true }), picked), null);
  assert.equal(quizKey(ev('Enter', { repeat: true }), doneOk), null);
  assert.equal(quizKey(ev('Enter', { isComposing: true }), doneOk), null);
  assert.equal(quizKey(ev('Enter', { keyCode: 229 }), doneOk), null);
  assert.equal(quizKey(ev('Enter', { ctrlKey: true, isComposing: true }), typing), null);
  assert.equal(quizKey(ev('Enter', { isComposing: true }), { ...typing, coarse: true }), null, 'スマホでも、変換を確定する Enter では閉じない');
});

test('答え合わせのあと（誤答）：Enter・→ で次へ・← で前へ。0・1・2・A〜J は何もしない', () => {
  assert.deepEqual(all(quizKey, doneNg), { Enter: 'next', ArrowRight: 'next', ArrowLeft: 'prev', 0: null, 1: null, 2: null, a: null, D: null, k: null, r: null, Escape: null, ' ': null, Tab: null });
});

test('答え合わせのあと（正解・自信待ち）：1・2 で選ぶ。Enter・→ は進まない（←は戻れる）', () => {
  const r = all(quizKey, waitConf);
  assert.equal(r['1'], 'conf-sure');
  assert.equal(r['2'], 'conf-unsure');
  assert.equal(r.Enter, null);
  assert.equal(r.ArrowRight, null);
  assert.equal(r.ArrowLeft, 'prev');
  assert.equal(r['0'], null);
  assert.equal(r.a, null);
});

test('前へで戻った正解（自信あり）：2 で切り替え・1 は同じなので何もしない・Enter・→ で次へ', () => {
  const r = all(quizKey, doneOk);
  assert.equal(r['2'], 'conf-unsure');
  assert.equal(r['1'], null);
  assert.equal(r.Enter, 'next');
  assert.equal(r.ArrowRight, 'next');
  assert.equal(quizKey(ev('1'), { ...doneOk, conf: 'unsure' }), 'conf-sure');
  assert.equal(quizKey(ev('2'), { ...doneOk, conf: 'unsure' }), null);
});

test('最後の問題でも Enter は次へ（呼ぶ側が「結果を見る」になる）', () => {
  assert.equal(quizKey(ev('Enter'), { ...doneNg, last: true }), 'next');
  assert.equal(quizKey(ev('Enter'), { ...doneOk, last: true }), 'next');
});

test('Shift つきの Enter・矢印は何もしない（A〜J の大文字は選べる）', () => {
  assert.equal(quizKey(ev('Enter', { shiftKey: true }), doneNg), null);
  assert.equal(quizKey(ev('ArrowRight', { shiftKey: true }), doneNg), null);
  assert.equal(quizKey(ev('ArrowLeft', { shiftKey: true }), doneNg), null);
  assert.equal(quizKey(ev('A', { shiftKey: true }), before), 'pick:0');
});

test('記述の入力欄の中（パソコン）：← → 0 1 2・Enter 単独・文字は入力に使うので何もしない。Esc だけ閉じる', () => {
  for (const s of [typing, { ...typing, checked: true, result: 'ok', conf: 'sure' }, { ...typing, first: true }]) {
    for (const k of ['Enter', 'ArrowRight', 'ArrowLeft', '0', '1', '2', 'a', 'r', ' ']) assert.equal(quizKey(ev(k), s), null, `入力欄で ${k}`);
    assert.equal(quizKey(ev('Escape'), s), 'blur');
  }
});

test('記述の入力欄の中（スマホ＝pointer: coarse）：Enter でキーボードを閉じる（今までどおり）。Ctrl+Enter は答え合わせ', () => {
  const phone = { ...typing, coarse: true };
  assert.equal(quizKey(ev('Enter'), phone), 'blur');
  assert.equal(quizKey(ev('Enter', { shiftKey: true }), phone), null);
  assert.equal(quizKey(ev('Enter', { ctrlKey: true }), phone), 'check');
  assert.equal(quizKey(ev('0'), phone), null);
});

test('入力欄の外では、スマホ幅でも同じ（Enter は次へ）', () => {
  assert.equal(quizKey(ev('Enter'), { ...doneNg, coarse: true }), 'next');
});

// ---- 模試 ----

const mock = { inInput: false, coarse: false, optionCount: 4, first: false, last: false };

test('模試：Enter・→ で次へ・← で前へ・R で見直しの印・A〜J で選ぶ', () => {
  assert.equal(mockKey(ev('Enter'), mock), 'next');
  assert.equal(mockKey(ev('ArrowRight'), mock), 'next');
  assert.equal(mockKey(ev('ArrowLeft'), mock), 'prev');
  assert.equal(mockKey(ev('r'), mock), 'flag');
  assert.equal(mockKey(ev('R'), mock), 'flag');
  assert.equal(mockKey(ev('c'), mock), 'pick:2');
  assert.equal(mockKey(ev('e'), mock), null, '4択に E はない');
});

test('模試：最初の問題の ←・最後の問題の → は何もしない。最後の問題の Enter は採点（確認が出る）', () => {
  assert.equal(mockKey(ev('ArrowLeft'), { ...mock, first: true }), null);
  assert.equal(mockKey(ev('ArrowRight'), { ...mock, last: true }), null);
  assert.equal(mockKey(ev('Enter'), { ...mock, last: true }), 'finish');
  assert.equal(mockKey(ev('Enter'), { ...mock, first: true }), 'next');
});

test('模試：答え合わせ・わからない・自信のキー（Ctrl+Enter・0・1・2）は効かない', () => {
  for (const k of ['0', '1', '2']) assert.equal(mockKey(ev(k), mock), null);
  assert.equal(mockKey(ev('Enter', { ctrlKey: true }), mock), null);
  assert.equal(mockKey(ev('Enter', { ctrlKey: true }), { ...mock, last: true }), null);
});

test('模試：記述問題（入力欄の外）は A〜J で選ばない。R は効く', () => {
  const w = { ...mock, optionCount: 0 };
  assert.equal(mockKey(ev('a'), w), null);
  assert.equal(mockKey(ev('r'), w), 'flag');
});

test('模試：入力欄の中は、パソコンでは何もしない（Esc だけ閉じる）。スマホの Enter は閉じる。R は文字', () => {
  const t = { ...mock, optionCount: 0, inInput: true };
  for (const k of ['Enter', 'ArrowRight', 'ArrowLeft', 'r', 'R', '0', 'a']) assert.equal(mockKey(ev(k), t), null, k);
  assert.equal(mockKey(ev('Escape'), t), 'blur');
  assert.equal(mockKey(ev('Enter'), { ...t, coarse: true }), 'blur');
  assert.equal(mockKey(ev('Enter', { isComposing: true }), { ...t, coarse: true }), null);
  assert.equal(mockKey(ev('Enter', { ctrlKey: true }), t), null);
});

test('模試：長押し・Ctrl・Alt・Meta つき・変換中は何もしない', () => {
  for (const k of ['Enter', 'ArrowRight', 'ArrowLeft', 'r', 'a']) {
    assert.equal(mockKey(ev(k, { repeat: true }), mock), null, `repeat ${k}`);
    for (const m of ['ctrlKey', 'altKey', 'metaKey']) assert.equal(mockKey(ev(k, { [m]: true }), mock), null, `${m}+${k}`);
  }
  assert.equal(mockKey(ev('Enter', { isComposing: true }), mock), null);
  assert.equal(mockKey(ev('Enter', { shiftKey: true }), mock), null);
});

// ---- 電卓が開いているとき（設計書 27） ----

const calcOpen = { open: true, inInput: false };

test('電卓：数字・小数点・＋−＊／・＝・Backspace は電卓へ', () => {
  for (const d of '0123456789') assert.equal(calcKey(ev(d), calcOpen), d);
  assert.equal(calcKey(ev('.'), calcOpen), '.');
  assert.equal(calcKey(ev('+', { shiftKey: true }), calcOpen), '+', '日本語の配列の ＋ は Shift つき');
  assert.equal(calcKey(ev('-'), calcOpen), '-');
  assert.equal(calcKey(ev('*', { shiftKey: true }), calcOpen), '*');
  assert.equal(calcKey(ev('/'), calcOpen), '/');
  assert.equal(calcKey(ev('='), calcOpen), '=');
  assert.equal(calcKey(ev('Backspace'), calcOpen), 'BS');
});

test('電卓：テンキーの Enter は ＝。テンキーでない Enter は今のまま（null）', () => {
  assert.equal(calcKey(ev('Enter', { code: 'NumpadEnter' }), calcOpen), '=');
  assert.equal(calcKey(ev('Enter', { code: 'Enter' }), calcOpen), null);
  assert.equal(calcKey(ev('Enter'), calcOpen), null);
});

test('電卓：Esc で閉じる', () => {
  assert.equal(calcKey(ev('Escape'), calcOpen), 'close');
});

test('電卓：←・→・Ctrl+Enter・A〜J・R は今のまま（null）', () => {
  for (const k of ['ArrowLeft', 'ArrowRight', 'a', 'J', 'r', 'R', ' ', 'Tab']) assert.equal(calcKey(ev(k), calcOpen), null, k);
  assert.equal(calcKey(ev('Enter', { ctrlKey: true }), calcOpen), null);
  assert.equal(calcKey(ev('Enter', { ctrlKey: true, code: 'NumpadEnter' }), calcOpen), null);
});

test('電卓：開いている間は 0・1・2 が電卓に入る（わからない・自信のキーにはならない）', () => {
  // 画面側は calcKey を先に呼び、何か返れば quizKey は呼ばない
  for (const k of ['0', '1', '2']) assert.equal(calcKey(ev(k), calcOpen), k);
});

test('電卓：入力欄にいるとき・閉じているときは効かない', () => {
  for (const k of ['1', '+', 'Backspace', 'Escape', '=']) {
    assert.equal(calcKey(ev(k), { open: true, inInput: true }), null, `入力欄の ${k}`);
    assert.equal(calcKey(ev(k), { open: false, inInput: false }), null, `閉じている ${k}`);
  }
});

test('電卓：長押し・Ctrl・Alt・Meta つき・変換中は効かない', () => {
  assert.equal(calcKey(ev('1', { repeat: true }), calcOpen), null);
  assert.equal(calcKey(ev('1', { ctrlKey: true }), calcOpen), null);
  assert.equal(calcKey(ev('1', { altKey: true }), calcOpen), null);
  assert.equal(calcKey(ev('1', { metaKey: true }), calcOpen), null);
  assert.equal(calcKey(ev('1', { isComposing: true }), calcOpen), null);
  assert.equal(calcKey(ev('Backspace', { keyCode: 229 }), calcOpen), null);
});

// ---- メモ（設計書 27 フェーズ2） ----

const memoOpen = { open: true, inInput: false, inMemoText: false };
const inMemo = { open: true, inInput: true, inMemoText: true };

test('メモ：文字のメモに入力中は、キーは全部文字の入力に使う（Enter・Ctrl+Enter・数字・矢印も。ほかの操作をしない）', () => {
  for (const k of ['a', '0', '1', '2', 'Enter', 'ArrowLeft', 'ArrowRight', 'Backspace', 'r', 'A']) assert.equal(memoKey(ev(k), inMemo), 'type', k);
  assert.equal(memoKey(ev('Enter', { ctrlKey: true }), inMemo), 'type', 'Ctrl+Enter で答え合わせしない');
  assert.equal(memoKey(ev('Enter', { isComposing: true }), inMemo), 'type', '変換の確定');
  assert.equal(memoKey(ev('Escape', { isComposing: true }), inMemo), 'type', '変換の取り消し');
  assert.equal(memoKey(ev('Escape'), inMemo), 'blur', 'Esc は入力欄を閉じる');
  // 比べ：同じキーを quizKey に渡すと操作になる（memoKey を先に呼ぶので起きない）
  assert.equal(quizKey(ev('Enter', { ctrlKey: true }), typing), 'check');
});

test('メモ：入力欄の外では Esc で閉じる。ほかのキーは今のまま（null）。閉じているときは何もしない', () => {
  assert.equal(memoKey(ev('Escape'), memoOpen), 'close');
  for (const k of ['0', '1', 'Enter', 'ArrowRight', 'a']) assert.equal(memoKey(ev(k), memoOpen), null, k);
  assert.equal(memoKey(ev('Escape', { ctrlKey: true }), memoOpen), null);
  assert.equal(memoKey(ev('Escape'), { open: true, inInput: true, inMemoText: false }), null, '記述の入力欄の Esc は今のまま');
  assert.equal(memoKey(ev('Escape'), { open: false, inInput: false, inMemoText: false }), null);
  assert.equal(memoKey(ev('a'), { open: false, inInput: true, inMemoText: false }), null);
});
