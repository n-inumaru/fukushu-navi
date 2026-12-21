// 出題画面のメモの計算のテスト（設計書 27 フェーズ2）。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addPoint,
  ERASER_R,
  memoAddStroke,
  memoClear,
  memoEmpty,
  memoErase,
  memoFor,
  memoInit,
  memoSetText,
  memoUndo,
  pointSegDist,
  segSegDist,
  strokeHit,
  UNDO_MAX,
} from '../js/memo.js';

const ids = (m) => m.strokes.map((s) => s.id);
/** 横線（y の高さ、x0 → x1） */
const hline = (y, x0 = 0, x1 = 100) => [[x0, y], [(x0 + x1) / 2, y], [x1, y]];

test('白紙のメモ：線も文字もない', () => {
  const m = memoInit();
  assert.deepEqual(m.strokes, []);
  assert.deepEqual(m.undo, []);
  assert.equal(m.text, '');
  assert.equal(memoEmpty(m), true);
});

test('点を足す：近すぎる点は足さない・小数1桁に丸める', () => {
  let pts = addPoint([], 10.04, 20);
  assert.deepEqual(pts, [[10, 20]]);
  pts = addPoint(pts, 10.5, 20.5); // 0.7px しか動いていない
  assert.equal(pts.length, 1);
  pts = addPoint(pts, 15.26, 20);
  assert.deepEqual(pts, [[10, 20], [15.3, 20]]);
});

test('線を足す：番号がふえ、元に戻すの記録が残る。もとのメモは変えない', () => {
  const m0 = memoInit();
  const m1 = memoAddStroke(m0, hline(10));
  const m2 = memoAddStroke(m1, hline(50));
  assert.deepEqual(ids(m2), [1, 2]);
  assert.deepEqual(m2.undo, [{ t: 'add', id: 1 }, { t: 'add', id: 2 }]);
  assert.deepEqual(m0.strokes, []);
  assert.equal(memoEmpty(m2), false);
  assert.equal(memoAddStroke(m2, []), m2, '点のない線は足さない');
});

test('距離：点と線分・線分どうし（交われば 0）', () => {
  assert.equal(pointSegDist([5, 5], [0, 0], [10, 0]), 5);
  assert.equal(pointSegDist([-3, 4], [0, 0], [10, 0]), 5);
  assert.equal(pointSegDist([3, 4], [0, 0], [0, 0]), 5);
  assert.equal(segSegDist([0, -5], [0, 5], [-5, 0], [5, 0]), 0);
  assert.equal(segSegDist([0, 10], [10, 10], [0, 0], [10, 0]), 10);
});

test('当たり判定：線のそば（半径＋太さの半分）ならさわる。速く動かして線をまたいでも、さわる', () => {
  const s = { id: 1, pts: hline(50) };
  assert.equal(strokeHit(s, [50, 55], [50, 55]), true);
  assert.equal(strokeHit(s, [50, 50 + ERASER_R + 1], [50, 50 + ERASER_R + 1]), true); // 太さの半分（1.25）まで
  assert.equal(strokeHit(s, [50, 50 + ERASER_R + 2], [50, 50 + ERASER_R + 2]), false);
  assert.equal(strokeHit(s, [50, 0], [50, 100]), true, '前の点と今の点の間で線をまたいだ');
  assert.equal(strokeHit({ id: 2, pts: [[10, 10]] }, [15, 15], [15, 15]), true, '点だけの線');
});

test('消しゴム：さわった線を丸ごと消す（一部だけは消さない）。さわらなければ同じメモ', () => {
  let m = memoAddStroke(memoAddStroke(memoAddStroke(memoInit(), hline(10)), hline(50)), hline(90));
  const before = m;
  m = memoErase(m, [99, 52], [99, 52], 1); // 2本目の右の端だけにさわる
  assert.deepEqual(ids(m), [1, 3]);
  assert.equal(m.strokes.find((s) => s.id === 3).pts.length, 3, 'ほかの線はそのまま');
  assert.equal(memoErase(m, [50, 200], [50, 200], 2), m, 'さわらない');
  assert.deepEqual(ids(before), [1, 2, 3]);
});

test('消しゴム：ひと引き（同じ g）で消した線は、元に戻すで一緒に元の位置へ戻る', () => {
  let m = memoAddStroke(memoAddStroke(memoAddStroke(memoInit(), hline(10)), hline(50)), hline(90));
  m = memoErase(m, [50, 92], [50, 92], 7); // 3本目
  m = memoErase(m, [50, 92], [50, 12], 7); // 同じひと引きで 1本目・2本目
  assert.deepEqual(ids(m), []);
  assert.equal(m.undo.filter((u) => u.t === 'erase').length, 1, '記録は1つ');
  m = memoUndo(m);
  assert.deepEqual(ids(m), [1, 2, 3], '元の並び（描いた順）で戻る');
});

test('消しゴム：別のひと引きは、別々に戻る', () => {
  let m = memoAddStroke(memoAddStroke(memoInit(), hline(10)), hline(50));
  m = memoErase(m, [50, 10], [50, 10], 1);
  m = memoErase(m, [50, 50], [50, 50], 2);
  assert.deepEqual(ids(m), []);
  m = memoUndo(m);
  assert.deepEqual(ids(m), [2]);
  m = memoUndo(m);
  assert.deepEqual(ids(m), [1, 2]);
});

test('元に戻す：描く・消す・全消去を1つずつ。全消去も戻せる。戻すものがなければ同じメモ', () => {
  let m = memoAddStroke(memoAddStroke(memoInit(), hline(10)), hline(50));
  m = memoClear(m);
  assert.deepEqual(ids(m), []);
  m = memoAddStroke(m, hline(30));
  assert.deepEqual(ids(m), [3]);
  m = memoUndo(m); // 3本目を描いたのを戻す
  assert.deepEqual(ids(m), []);
  m = memoUndo(m); // 全消去を戻す
  assert.deepEqual(ids(m), [1, 2]);
  m = memoUndo(m);
  m = memoUndo(m);
  assert.deepEqual(ids(m), []);
  assert.equal(memoUndo(m), m);
});

test('全消去：線がなければ何もしない（元に戻すの記録もふやさない）', () => {
  const m = memoInit();
  assert.equal(memoClear(m), m);
});

test('元に戻すは上限まで（古いものから捨てる）', () => {
  let m = memoInit();
  for (let i = 0; i < UNDO_MAX + 5; i++) m = memoAddStroke(m, [[i, i]]);
  assert.equal(m.undo.length, UNDO_MAX);
  assert.equal(m.strokes.length, UNDO_MAX + 5);
  for (let i = 0; i < UNDO_MAX + 5; i++) m = memoUndo(m);
  assert.equal(m.strokes.length, 5, '上限より古い線は残る');
});

test('文字のメモ：書き換える。線とは別', () => {
  let m = memoAddStroke(memoInit(), hline(10));
  m = memoSetText(m, '平均 = 12.5');
  assert.equal(m.text, '平均 = 12.5');
  assert.equal(m.strokes.length, 1);
  assert.equal(memoSetText(memoInit(), null).text, '');
  assert.equal(memoEmpty(memoSetText(memoInit(), 'a')), false);
});

test('問題ごとに別：memoFor は問題 ID ごとに白紙を作り、同じ ID は同じメモ', () => {
  const book = new Map();
  const a = memoFor(book, 'p:1');
  book.set('p:1', memoAddStroke(a, hline(10)));
  const b = memoFor(book, 'p:2');
  assert.equal(b.strokes.length, 0);
  book.set('p:2', memoSetText(b, 'メモ'));
  assert.equal(memoFor(book, 'p:1').strokes.length, 1);
  assert.equal(memoFor(book, 'p:1').text, '');
  assert.equal(memoFor(book, 'p:2').text, 'メモ');
  assert.equal(book.size, 2);
});
