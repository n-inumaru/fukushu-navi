// 出題画面の道具のパネルの計算のテスト（設計書 27）。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALC_INIT, CALC_MIN, clampHeight, KEEP_ABOVE, parseTools } from '../js/tools-panel.js';

test('高さ：最小〜最大（画面 − キーボード − 下のボタン − 上のバー − 120px）に収める', () => {
  const lim = { min: CALC_MIN, viewH: 900, kb: 0, actionsH: 72, barH: 56 };
  const max = 900 - 72 - 56 - KEEP_ABOVE;
  assert.equal(clampHeight(CALC_INIT, lim), CALC_INIT);
  assert.equal(clampHeight(100, lim), CALC_MIN);
  assert.equal(clampHeight(2000, lim), max);
  assert.equal(clampHeight(400.6, lim), 401);
});

test('高さ：キーボードが出ると最大が下がる。画面が小さすぎるときは最小', () => {
  assert.equal(clampHeight(600, { min: CALC_MIN, viewH: 900, kb: 300, actionsH: 72, barH: 56 }), 900 - 300 - 72 - 56 - KEEP_ABOVE);
  assert.equal(clampHeight(600, { min: CALC_MIN, viewH: 400, kb: 0, actionsH: 72, barH: 56 }), CALC_MIN);
});

test('端末ごとの設定：calcH・memoH・memoTab だけ読む。壊れていたら空', () => {
  assert.deepEqual(parseTools('{"calcH":320.4,"memoH":200,"memoTab":"text","x":1}'), { calcH: 320, memoH: 200, memoTab: 'text' });
  assert.deepEqual(parseTools('{"calcH":-5,"memoH":"a","memoTab":"pen"}'), {});
  assert.deepEqual(parseTools('[1]'), {});
  assert.deepEqual(parseTools('こわれた'), {});
  assert.deepEqual(parseTools(null), {});
});
