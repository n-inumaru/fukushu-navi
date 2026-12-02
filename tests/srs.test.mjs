// 間隔反復（設計書 5.2）のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDue, isValidState, MAX_INTERVAL, MIN_EASE, replay, review } from '../js/srs.js';
import { at } from './fixtures.mjs';

const DAY = '2026-12-03';
const ok = (conf) => ({ result: 'ok', conf, day: DAY });
const ng = { result: 'ng', day: DAY };
const st = (s) => ({ due: DAY, last: '2026-11-01', ease: 2.5, reps: 1, lapses: 0, interval: 3, ...s });

test('初めて解いた：不正解は1日後、あやふやは1日後、自信ありは3日後', () => {
  assert.deepEqual(review(null, ng), { due: '2026-12-04', interval: 1, ease: 2.5, reps: 0, lapses: 1, last: DAY });
  assert.deepEqual(review(null, ok('unsure')), { due: '2026-12-04', interval: 1, ease: 2.5, reps: 1, lapses: 0, last: DAY });
  assert.deepEqual(review(null, ok('sure')), { due: '2026-12-06', interval: 3, ease: 2.5, reps: 1, lapses: 0, last: DAY });
  // 自信の記録がない正解は、あやふやとして扱う
  assert.deepEqual(review(null, ok(null)), review(null, ok('unsure')));
});

test('2回目：自信ありは interval×ease。連続正解の2回目は7日、1回目は3日を下限にする', () => {
  // 初回 自信あり（3日）→ 2回目 自信あり：round(3×2.5)=8（7以上なのでそのまま）
  const s1 = review(review(null, ok('sure')), { result: 'ok', conf: 'sure', day: '2026-12-06' });
  assert.deepEqual(s1, { due: '2026-12-14', interval: 8, ease: 2.55, reps: 2, lapses: 0, last: '2026-12-06' });
  // 初回 あやふや（1日）→ 2回目 自信あり：round(1×2.5)=3 → 下限の7
  const s2 = review(review(null, ok('unsure')), ok('sure'));
  assert.equal(s2.interval, 7);
  assert.equal(s2.reps, 2);
  // 不正解のあと（連続正解0）→ 自信あり：round(1×2.3)=2 → 下限の3
  const s3 = review(review(st({ interval: 10 }), ng), ok('sure'));
  assert.equal(s3.interval, 3);
  assert.equal(s3.reps, 1);
  assert.equal(s3.ease, 2.35);
  // 3回目以降は下限なし：round(20×2.5)=50
  assert.equal(review(st({ interval: 20, reps: 2 }), ok('sure')).interval, 50);
});

test('2回目以降の不正解：1日後・連続正解0・ease−0.2・失敗+1', () => {
  const s = review(st({ interval: 20, reps: 4, lapses: 1 }), ng);
  assert.deepEqual(s, { due: '2026-12-04', interval: 1, ease: 2.3, reps: 0, lapses: 2, last: DAY });
});

test('2回目以降のあやふや：interval×1.2（最低1日）・ease−0.1', () => {
  const s = review(st({ interval: 10, reps: 2 }), ok('unsure'));
  assert.deepEqual(s, { due: '2026-12-15', interval: 12, ease: 2.4, reps: 3, lapses: 0, last: DAY });
  assert.equal(review(st({ interval: 1 }), ok('unsure')).interval, 1);
  assert.equal(review(st({ interval: 3 }), ok('unsure')).interval, 4); // 3.6 → 4
});

test('interval は最大180日。ease は最大3.0', () => {
  const s = review(st({ interval: 100, ease: 3.0, reps: 5 }), ok('sure'));
  assert.equal(s.interval, MAX_INTERVAL);
  assert.equal(s.due, '2027-06-01');
  assert.equal(s.ease, 3.0);
  // 何度正解しても180日を超えない
  let x = review(null, ok('sure'));
  for (let i = 0; i < 30; i += 1) x = review(x, { result: 'ok', conf: 'sure', day: x.due });
  assert.equal(x.interval, 180);
  assert.equal(x.ease, 3.0);
});

test('ease は最低1.3。小数の誤差もたまらない', () => {
  let x = st({ ease: 1.4 });
  x = review(x, ng);
  assert.equal(x.ease, MIN_EASE);
  x = review(x, ng);
  assert.equal(x.ease, MIN_EASE);
  assert.equal(review(st({ ease: 1.35 }), ok('unsure')).ease, MIN_EASE);
  // あやふや10回：2.5 − 0.1×10 = 1.5 ちょうど
  let y = st({});
  for (let i = 0; i < 10; i += 1) y = review(y, ok('unsure'));
  assert.equal(y.ease, 1.5);
  // 何度間違えても 1.3 で止まる
  for (let i = 0; i < 20; i += 1) y = review(y, ng);
  assert.equal(y.ease, 1.3);
  assert.equal(y.lapses, 20);
});

test('元の状態は変えない・おかしな入力は止める', () => {
  const s = st({});
  const copy = { ...s };
  review(s, ok('sure'));
  assert.deepEqual(s, copy);
  assert.throws(() => review(null, { result: 'maybe', day: DAY }), RangeError);
  assert.throws(() => review(null, { result: 'ok', day: '2026-02-30' }), RangeError);
});

test('期限が来ているか', () => {
  assert.equal(isDue(st({ due: '2026-12-03' }), '2026-12-03'), true);
  assert.equal(isDue(st({ due: '2026-12-01' }), '2026-12-03'), true);
  assert.equal(isDue(st({ due: '2026-12-04' }), '2026-12-03'), false);
  assert.equal(isDue(null, '2026-12-03'), false);
});

test('履歴から状態を作り直す：古い順にたどり、日付は午前4時で区切る', () => {
  const list = [
    { result: 'ok', conf: 'sure', ts: at(2026, 12, 5, 21) },
    { result: 'ng', ts: at(2026, 12, 3, 3, 30) }, // 4時前 → 12/2 として数える
  ];
  const s = replay(list);
  // 12/2 不正解（1日・ease 2.5・lapses1）→ 12/5 自信あり：連続正解0なので下限3 → 12/8
  assert.deepEqual(s, { due: '2026-12-08', interval: 3, ease: 2.55, reps: 1, lapses: 1, last: '2026-12-05' });
  assert.equal(replay([]), null);
  assert.equal(replay([{ result: 'ng', ts: at(2026, 12, 3, 3, 30) }]).due, '2026-12-03');
});

test('状態の形の検証', () => {
  assert.equal(isValidState(review(null, ok('sure'))), true);
  assert.equal(isValidState(st({ ease: 1.2 })), false);
  assert.equal(isValidState(st({ interval: 181 })), false);
  assert.equal(isValidState(st({ due: '2026-02-30' })), false);
  assert.equal(isValidState(null), false);
});
