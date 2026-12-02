// 今日タブの計算（js/today.js）のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doneTodayQids, nextDue, orderQuestions, reviewRun, studyStreak, todayPlan, EXTRA_COUNT } from '../js/today.js';
import { answer } from '../js/srs.js';
import { at, att, exam, qs } from './fixtures.mjs';

const NOW = at(2026, 12, 3, 21); // 2026-12-03 21:00（勉強の「今日」は 12/3）
const state = (qid, due, extra = {}) => ({ qid, due, interval: 3, ease: 2.5, reps: 1, lapses: 0, last: '2026-11-30', ...extra });
const pack = (id, exam_ = exam) => ({ id, title: id, exam: exam_ });

test('今日解いた問題：同じ問題は1つ。1日の区切り（4時）より前は前の日', () => {
  const attempts = [
    att('p:a1', 'ok', at(2026, 12, 3, 9)),
    att('p:a1', 'ng', at(2026, 12, 3, 22)),
    att('p:a2', 'ok', at(2026, 12, 4, 3, 59)), // 12/4 の 3:59 → 12/3
    att('p:a3', 'ok', at(2026, 12, 3, 3, 59)), // 12/3 の 3:59 → 12/2
  ];
  assert.deepEqual([...doneTodayQids(attempts, '2026-12-03')].sort(), ['p:a1', 'p:a2']);
  // 区切りを0時にすると、12/4 3:59 は 12/4、12/3 3:59 は 12/3
  assert.deepEqual([...doneTodayQids(attempts, '2026-12-03', 0)].sort(), ['p:a1', 'p:a3']);
});

test('連続日数：今日解いていれば今日から、まだなら昨日から数える。1日空くと切れる', () => {
  const days = (...ds) => ds.map((d) => att('p:a1', 'ok', at(2026, 12, d, 22)));
  assert.deepEqual(studyStreak(days(1, 2, 3), '2026-12-03'), { days: 3, todayDone: true });
  assert.deepEqual(studyStreak(days(1, 2), '2026-12-03'), { days: 2, todayDone: false }, '今日解けば3日目');
  assert.deepEqual(studyStreak(days(1, 3), '2026-12-03'), { days: 1, todayDone: true });
  assert.deepEqual(studyStreak(days(1), '2026-12-03'), { days: 0, todayDone: false }, 'おとといまで → 切れている');
  assert.deepEqual(studyStreak([], '2026-12-03'), { days: 0, todayDone: false });
  // 夜中をまたいでも、4時前は前の日（12/2 22時 と 12/3 2時 は同じ日）
  const night = [att('p:a1', 'ok', at(2026, 12, 2, 22)), att('p:a1', 'ok', at(2026, 12, 3, 2))];
  assert.deepEqual(studyStreak(night, '2026-12-03'), { days: 1, todayDone: false });
  // 月またぎ
  assert.equal(studyStreak([...days(1), att('p:a1', 'ok', at(2026, 11, 30, 22))], '2026-12-01').days, 2);
});

test('次に期限が来る日：今日より後でいちばん近い日と、その数（パックから消えた問題は数えない）', () => {
  const questions = [...qs('a', 4, '1.1.1'), { qid: 'p:x', packId: 'p', t: '1.1.1', removed: true }];
  const srs = new Map([
    ['p:a1', state('p:a1', '2026-12-03')],
    ['p:a2', state('p:a2', '2026-12-06')],
    ['p:a3', state('p:a3', '2026-12-05')],
    ['p:a4', state('p:a4', '2026-12-05')],
    ['p:x', state('p:x', '2026-12-04')],
  ]);
  assert.deepEqual(nextDue(questions, srs, '2026-12-03'), { day: '2026-12-05', count: 2 });
  assert.equal(nextDue(questions, new Map(), '2026-12-03'), null);
});

test('問題の並び：パックの順（取り込んだ順）→ パックの中の順。パックのない問題は外す', () => {
  const questions = [
    { qid: 'b:1', packId: 'b', order: 0 },
    { qid: 'a:2', packId: 'a', order: 1 },
    { qid: 'a:1', packId: 'a', order: 0 },
    { qid: 'z:1', packId: 'z', order: 0 },
  ];
  assert.deepEqual(orderQuestions([pack('a'), pack('b')], questions).map((q) => q.qid), ['a:1', 'a:2', 'b:1']);
});

function world() {
  const questions = [...qs('a', 6, '1.1.1'), ...qs('b', 4, '1.2.1')].map((q, i) => ({ ...q, order: i }));
  const srs = [state('p:a1', '2026-12-01'), state('p:a2', '2026-12-03'), state('p:b1', '2026-12-02'), state('p:b2', '2026-12-08')];
  return { packs: [pack('p')], questions, srs, attempts: [], now: NOW };
}

test('今日の計画：期限が来た問題 → 新しい問題。目標まで。数と「10分で終わる分」', () => {
  const p = todayPlan({ ...world(), goal: 5 });
  assert.equal(p.today, '2026-12-03');
  assert.deepEqual(p.items.map((x) => x.qid).slice(0, 3), ['p:a1', 'p:b1', 'p:a2']);
  assert.equal(p.dueCount, 3);
  assert.equal(p.newCount, 2);
  assert.equal(p.dueTotal, 3);
  assert.equal(p.dueLeft, 0);
  assert.equal(p.newAvailable, 6);
  assert.equal(p.done, 0);
  assert.equal(p.goalMet, false);
  assert.equal(p.short.length, 5, '記録がなければ1問60秒 → 10分で10問。キューが5問なので5問');
  assert.deepEqual(p.next, { day: '2026-12-08', count: 1 });
  assert.equal(p.hasQuestions, true);
  assert.deepEqual(p.extra, []);
});

test('今日の計画：期限が来た問題が目標より多いと、残りは dueLeft に', () => {
  const p = todayPlan({ ...world(), goal: 2 });
  assert.deepEqual(p.items.map((x) => x.kind), ['due', 'due']);
  assert.equal(p.dueLeft, 1);
});

test('「10分で終わる分」は、記録の所要時間の中央値で数える', () => {
  const w = world();
  w.attempts = [att('p:b2', 'ok', at(2026, 11, 20, 22), { ms: 150000 }), att('p:b2', 'ok', at(2026, 11, 21, 22), { ms: 150000 })];
  const p = todayPlan({ ...w, goal: 20 });
  assert.equal(p.short.length, 4, '1問150秒 → 10分で4問');
});

test('解くと達成が進み、キューが減る。目標を達成したら「もう少し解く」', () => {
  const w = world();
  // 期限が来た p:a1 を今日（21時）正解した
  const prev = w.srs.find((s) => s.qid === 'p:a1');
  const { qid: _q, ...before } = prev;
  const next = { qid: 'p:a1', ...answer(before, { result: 'ok', conf: 'sure', day: '2026-12-03' }) };
  w.srs = w.srs.map((s) => (s.qid === 'p:a1' ? next : s));
  w.attempts = [att('p:a1', 'ok', at(2026, 12, 3, 21))];
  const p = todayPlan({ ...w, goal: 3 });
  assert.equal(p.done, 1);
  assert.ok(!p.items.some((x) => x.qid === 'p:a1'), '解いた問題はキューから消える');
  assert.equal(p.items.length, 2, '目標3 − 解いた1');
  assert.equal(p.streak.days, 1);
  assert.equal(p.streak.todayDone, true);

  const met = todayPlan({ ...w, goal: 1 });
  assert.equal(met.goalMet, true);
  assert.equal(met.items.length, 0);
  assert.equal(met.extra.length, 8, '目標を達成したら、目標とは別に（最大10問。残りは期限2＋新しい6）');
  assert.equal(todayPlan({ ...w, goal: 1, questions: [...w.questions, ...qs('c', 5, '1.2.1')] }).extra.length, EXTRA_COUNT, '多ければ10問まで');
  assert.deepEqual(met.extra.slice(0, 2).map((x) => x.kind), ['due', 'due'], '期限が来た問題から');
});

test('パックがない・問題がないとき', () => {
  const p = todayPlan({ packs: [], questions: [], srs: [], attempts: [], goal: 20, now: NOW });
  assert.equal(p.hasQuestions, false);
  assert.equal(p.items.length, 0);
  assert.equal(p.next, null);
});

test('1日の区切りの時刻：区切りより前は前の日として、期限・達成を数える', () => {
  const w = world();
  w.now = at(2026, 12, 4, 3); // 12/4 の 3時
  w.attempts = [att('p:b3', 'ok', at(2026, 12, 3, 23))];
  const p4 = todayPlan({ ...w, goal: 20, dayStartHour: 4 });
  assert.equal(p4.today, '2026-12-03');
  assert.equal(p4.done, 1, '昨夜23時の分は「今日」に入る');
  const p0 = todayPlan({ ...w, goal: 20, dayStartHour: 0 });
  assert.equal(p0.today, '2026-12-04');
  assert.equal(p0.done, 0);
});

test('今日の復習の回：パックが1つなら packId を入れる。2つ以上なら null（packIds に全部）', () => {
  const results = new Map([
    ['a:1', 'ok'],
    ['a:2', 'ng'],
  ]);
  const one = reviewRun({ runId: 'review:1', label: '今日の復習', packIds: ['a', 'a'], startedAt: 1, now: 2, results });
  assert.deepEqual(one, { runId: 'review:1', packId: 'a', packIds: ['a'], setName: null, mode: 'review', label: '今日の復習', startedAt: 1, endedAt: 2, score: 1, total: 2 });
  const two = reviewRun({ runId: 'review:2', label: 'x', packIds: ['a', 'b'], startedAt: 1, now: 2, results });
  assert.equal(two.packId, null);
  assert.deepEqual(two.packIds, ['a', 'b']);
});

test('設定：1日の目標の「−」「＋」（決まった刻み。刻みにない値は近い数へ。端はそのまま）', async () => {
  const { stepGoal, GOAL_STEPS, dayStartLabel, DAY_START_CHOICES, sanitizeSettings } = await import('../js/settings.js');
  assert.equal(stepGoal(20, 1), 25);
  assert.equal(stepGoal(20, -1), 15);
  assert.equal(stepGoal(30, 1), 40);
  assert.equal(stepGoal(22, 1), 25, '刻みにない値 → 上の刻み');
  assert.equal(stepGoal(22, -1), 20, '刻みにない値 → 下の刻み');
  assert.equal(stepGoal(GOAL_STEPS[0], -1), GOAL_STEPS[0]);
  assert.equal(stepGoal(200, 1), 200);
  assert.equal(stepGoal(300, -1), 200);
  assert.ok(GOAL_STEPS.every((g) => sanitizeSettings({ dailyGoal: g }).dailyGoal === g), '刻みはすべて保存できる値');
  assert.deepEqual([DAY_START_CHOICES[0], DAY_START_CHOICES.at(-1), DAY_START_CHOICES.length], [0, 12, 13]);
  assert.ok(DAY_START_CHOICES.every((h) => sanitizeSettings({ dayStartHour: h }).dayStartHour === h));
  assert.equal(dayStartLabel(4), '午前4時');
  assert.equal(dayStartLabel(12), '正午');
});
