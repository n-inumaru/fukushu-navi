// 今日のキュー（設計書 5.3）のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaPriority, buildQueue, fitMinutes, interleave } from '../js/queue.js';
import { att, exam, qs } from './fixtures.mjs';

const TODAY = '2026-12-03';
const state = (due) => ({ due, interval: 3, ease: 2.5, reps: 1, lapses: 0, last: '2026-11-30' });
const areaOfQid = (qid) => ({ a: '1.1', b: '1.2', c: '1.10' })[qid[2]];

function setup() {
  const questions = [...qs('a', 6, '1.1.1'), ...qs('b', 4, '1.2.1'), ...qs('c', 4, '1.10.1')];
  const srs = new Map([
    ['p:a1', state('2026-12-01')],
    ['p:a2', state('2026-12-03')],
    ['p:a3', state('2026-12-01')],
    ['p:b1', state('2026-11-30')],
    ['p:c1', state('2026-12-05')], // まだ期限前
  ]);
  return { questions, srs, exams: { p: exam }, today: TODAY };
}

test('期限が来た問題が先：期限の古い順（同じ日なら問題の並び順）。期限前は出さない', () => {
  const q = buildQueue({ ...setup(), goal: 20 });
  const due = q.items.filter((x) => x.kind === 'due').map((x) => x.qid);
  assert.deepEqual(due, ['p:b1', 'p:a1', 'p:a3', 'p:a2']);
  assert.ok(q.items.slice(0, 4).every((x) => x.kind === 'due'));
  assert.equal(q.dueTotal, 4);
  // 新しい問題は、状態がまだない9問（c1 は状態があるので「新しい」ではない）
  assert.equal(q.newAvailable, 9);
  assert.equal(q.items.length, 13);
  assert.ok(!q.items.some((x) => x.qid === 'p:c1'));
});

test('件数は1日の目標まで。今日すでに解いた数は目標から引く', () => {
  const s = setup();
  assert.deepEqual(buildQueue({ ...s, goal: 3 }).items.map((x) => x.qid), ['p:b1', 'p:a1', 'p:a3']);
  const q = buildQueue({ ...s, goal: 6 });
  assert.equal(q.items.length, 6);
  assert.deepEqual(q.items.map((x) => x.kind), ['due', 'due', 'due', 'due', 'new', 'new']);
  assert.deepEqual(buildQueue({ ...s, goal: 20, doneToday: 18 }).items.map((x) => x.qid), ['p:b1', 'p:a1']);
  assert.equal(buildQueue({ ...s, goal: 20, doneToday: 25 }).items.length, 0);
  assert.equal(buildQueue({ ...s, goal: 0 }).items.length, 0);
});

test('パックから消えた問題は出さない', () => {
  const s = setup();
  s.questions = s.questions.map((q) => (q.qid === 'p:b1' || q.qid === 'p:a4' ? { ...q, removed: true } : q));
  const ids = buildQueue({ ...s, goal: 50 }).items.map((x) => x.qid);
  assert.ok(!ids.includes('p:b1'));
  assert.ok(!ids.includes('p:a4'));
});

test('新しい問題は弱点分野を優先し、同じ分野が続かないように混ぜる', () => {
  // 分野A：5問解いて全部不正解（弱点）、分野B：5問解いて全部正解、分野C：未着手
  const questions = [...qs('a', 10, '1.1.1'), ...qs('b', 10, '1.2.1'), ...qs('c', 10, '1.10.1')];
  const solved = [...questions.slice(0, 5), ...questions.slice(10, 15)];
  const srs = new Map(solved.map((q) => [q.qid, state('2027-01-01')]));
  const attempts = solved.map((q) => att(q.qid, q.qid.startsWith('p:a') ? 'ng' : 'ok', 1));
  const q = buildQueue({ questions, srs, attempts, exams: { p: exam }, today: TODAY, goal: 10 });
  const areas = q.items.map((x) => areaOfQid(x.qid));
  assert.equal(q.items.length, 10);
  assert.ok(q.items.every((x) => x.kind === 'new'));
  assert.equal(areas[0], '1.1', '最初は弱点の分野A');
  for (let i = 1; i < areas.length; i += 1) assert.notEqual(areas[i], areas[i - 1], `${i}問目で同じ分野が続いた`);
  const count = (id) => areas.filter((x) => x === id).length;
  assert.equal(count('1.1'), 5);
  assert.ok(count('1.10') >= count('1.2'), '未着手の分野Cは、よくできている分野Bより多い');
  assert.ok(count('1.2') >= 1, 'よくできている分野も少しは出る');
  // 同じ分野の中は、問題の並び順
  assert.deepEqual(q.items.filter((x) => areaOfQid(x.qid) === '1.1').map((x) => x.qid), ['p:a6', 'p:a7', 'p:a8', 'p:a9', 'p:a10']);
});

test('分野の重み：まだわからない分野は正答率50%とみなし、よくできていても重要度の1割は残す', () => {
  assert.equal(areaPriority({ reliable: true, accuracy: 0.2, importance: 1.5 }), 0.8 * 1.5);
  assert.equal(areaPriority({ reliable: false, accuracy: 0, importance: 1 }), 0.5);
  assert.equal(areaPriority({ reliable: false, accuracy: null, importance: 2 }), 1);
  assert.equal(areaPriority({ reliable: true, accuracy: 1, importance: 2 }), 0.2);
});

test('混ぜ方：ほかの分野が残っていれば同じ分野を続けない。残りが1つの分野だけなら続けてよい', () => {
  const out = interleave(
    [
      { key: 'x', weight: 10, items: [1, 2, 3] },
      { key: 'y', weight: 1, items: [4] },
    ],
    4,
  );
  assert.deepEqual(out, [1, 4, 2, 3]);
  assert.deepEqual(interleave([{ key: 'x', weight: 1, items: [1, 2] }], 5), [1, 2]);
  assert.deepEqual(interleave([], 3), []);
});

test('パックの設定がない問題も、新しい問題として出せる', () => {
  const q = buildQueue({ questions: qs('a', 3, '1.1.1'), srs: {}, today: TODAY, goal: 2 });
  assert.deepEqual(q.items.map((x) => x.qid), ['p:a1', 'p:a2']);
});

test('「10分で終わる分」：1問あたりの時間（履歴の中央値。なければ60秒）で数える', () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ qid: `q${i}`, kind: 'due' }));
  assert.equal(fitMinutes(items, 10).length, 10);
  assert.equal(fitMinutes(items, 10, { attempts: [{ ms: 120000 }, { ms: 100000 }, { ms: 150000 }] }).length, 5);
  assert.equal(fitMinutes(items, 10, { msPerQuestion: 45000 }).length, 13);
  assert.equal(fitMinutes(items, 10, { msPerQuestion: 20 * 60000 }).length, 1, '最低1問');
  assert.equal(fitMinutes(items.slice(0, 3), 10).length, 3);
  assert.deepEqual(fitMinutes([], 10), []);
  assert.equal(fitMinutes(items, 10)[0].qid, 'q0', '先頭から');
});
