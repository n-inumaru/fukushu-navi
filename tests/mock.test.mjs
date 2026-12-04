// 模試モード（js/mock.js）のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePack, packToRecords, deletePack } from '../js/packs.js';
import {
  addTime,
  answeredCount,
  clockText,
  fitProgress,
  gradeMock,
  isBlankProgress,
  limitSecOf,
  loadAllProgress,
  MOCK_KEY,
  mockRecords,
  mockSets,
  newProgress,
  passCount,
  progressKey,
  pruneProgress,
  rebuildGrade,
  remainingSec,
  sanitizeProgress,
  saveProgress,
} from '../js/mock.js';
import { todayPlan } from '../js/today.js';
import { at, freshDb, samplePack } from './fixtures.mjs';

const loaded = () => {
  const v = validatePack(samplePack());
  const rec = packToRecords(v.pack, { now: 0 });
  return { pack: rec.pack, questions: rec.questions, byQid: new Map(rec.questions.map((q) => [q.qid, q])) };
};

/** localStorage の代わり */
const memStorage = () => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    raw: m,
  };
};

const fixedRand = () => 0.5;

/** サンプルの正解（元の番号・文字列） */
const rightAnswer = (q) => (q.k === 'w' ? q.a[0] : [...q.a]);

test('limitSecOf・passCount・clockText', () => {
  assert.equal(limitSecOf({ limitMin: 80 }), 4800);
  assert.equal(limitSecOf({ limitMin: 1.5 }), 90);
  assert.equal(limitSecOf({}), null, '制限時間がなければ null');
  assert.equal(limitSecOf(undefined), null);
  assert.equal(passCount(10, 0.7), 7, '10 × 0.7 は浮動小数で 7.000…01 になるが、7問');
  assert.equal(passCount(45, 0.7), 32, '45 × 0.7 = 31.5 → 32問');
  assert.equal(passCount(3, 0.6), 2);
  assert.equal(passCount(10, null), null);
  assert.equal(passCount(0, 0.7), null);
  assert.equal(clockText(4800), '1:20:00');
  assert.equal(clockText(605.9), '10:05');
  assert.equal(clockText(-3), '00:00');
});

test('mockSets：パックのセットごとの問題・制限時間・このセットの回（新しい順）', () => {
  const { pack, questions } = loaded();
  const runs = [
    { runId: 'm1', packId: 'sample', setName: 'サンプル1', mode: 'mock', endedAt: 1 },
    { runId: 'm2', packId: 'sample', setName: 'サンプル1', mode: 'mock', endedAt: 5 },
    { runId: 'p', packId: 'sample', setName: 'サンプル1', mode: 'practice', endedAt: 9 },
    { runId: 'x', packId: 'other', setName: 'サンプル1', mode: 'mock', endedAt: 9 },
  ];
  const removed = questions.map((q) => (q.qid === 'sample:2-005' ? { ...q, removed: true } : q));
  const sets = mockSets({ pack, questions: removed, runs });
  assert.equal(sets.length, 1);
  assert.equal(sets[0].name, 'サンプル1');
  assert.equal(sets[0].qids.length, 9, 'パックから消えた問題は出さない');
  assert.equal(sets[0].qids[0], 'sample:1-001', 'パックの中の順');
  assert.equal(sets[0].limitSec, 600);
  assert.deepEqual(
    sets[0].runs.map((r) => r.runId),
    ['m2', 'm1'],
    '模試の回だけ、新しい順',
  );
});

test('途中保存：作る・時間を足す・残り時間・答えた数', () => {
  const { pack, byQid } = loaded();
  const qids = [...byQid.keys()];
  const p0 = newProgress({ pack, setName: 'サンプル1', qids, orders: { [qids[0]]: [1, 0, 2, 3] }, now: 1000, rand: fixedRand });
  assert.match(p0.runId, /^mock:1000:/);
  assert.equal(p0.limitSec, 600);
  assert.equal(remainingSec(p0), 600);
  const p1 = addTime(p0, 90_000, 2000);
  assert.equal(p0.usedMs, 0, '元は変えない');
  assert.equal(p1.usedMs, 90_000);
  assert.equal(p1.spent[qids[0]], 90_000, 'いまの問題に足す');
  assert.equal(remainingSec(p1), 510);
  assert.equal(addTime(p1, -5).usedMs, 90_000, '負の時間は足さない');
  const p2 = { ...p1, answers: { [qids[0]]: [0], [qids[1]]: [], [qids[2]]: '  ', [qids[6]]: '反対' } };
  assert.equal(answeredCount(p2, byQid), 2, '空の選択・空白だけの記述は、答えていない');
  assert.equal(remainingSec({ ...p0, limitSec: null }), null, '時間制限なし');
});

test('途中保存：何も解いていない（答えも見直しの印もない）ものは「空」', () => {
  const { pack, byQid } = loaded();
  const qids = [...byQid.keys()];
  const p0 = newProgress({ pack, setName: 'サンプル1', qids, now: 1000, rand: fixedRand });
  assert.equal(isBlankProgress(p0), true, '開いただけ');
  assert.equal(isBlankProgress({ ...p0, idx: 3, usedMs: 90_000 }), true, '問題を行き来して時間が進んだだけでも空');
  assert.equal(isBlankProgress({ ...p0, answers: { [qids[0]]: [0] } }), false, '答えがある');
  assert.equal(isBlankProgress({ ...p0, flags: [qids[1]] }), false, '見直しの印がある');
});

test('途中保存：localStorage に書く・読む・消す。壊れた値は読まない', () => {
  const { pack, byQid } = loaded();
  const st = memStorage();
  const qids = [...byQid.keys()];
  const p = { ...newProgress({ pack, setName: 'サンプル1', qids, now: 1, rand: fixedRand }), answers: { [qids[0]]: [2] }, flags: [qids[1]], idx: 3 };
  assert.equal(saveProgress('sample', 'サンプル1', p, st), true);
  const all = loadAllProgress(st);
  assert.deepEqual(all[progressKey('sample', 'サンプル1')], p);
  assert.equal(saveProgress('sample', 'サンプル1', null, st), true);
  assert.equal(st.getItem(MOCK_KEY), null, '最後の1つを消したらキーごと消す');
  st.setItem(MOCK_KEY, '{ 壊れた');
  assert.deepEqual(loadAllProgress(st), {});
  assert.equal(sanitizeProgress({ ...p, v: 2 }), null);
  assert.equal(sanitizeProgress({ ...p, qids: [] }), null);
  const fixed = sanitizeProgress({ ...p, idx: 99, answers: { [qids[0]]: [1], nope: [0], [qids[1]]: { x: 1 } }, flags: [qids[1], qids[1], 'nope'], usedMs: -5 });
  assert.equal(fixed.idx, qids.length - 1, '番号は範囲の中へ');
  assert.deepEqual(fixed.answers, { [qids[0]]: [1] }, 'ない問題・おかしな答えは落とす');
  assert.deepEqual(fixed.flags, [qids[1]]);
  assert.equal(fixed.usedMs, 0);
  // 取り込んでいないパックの途中保存を消す
  saveProgress('sample', 'サンプル1', p, st);
  saveProgress('gone', 'X', { ...p, packId: 'gone', setName: 'X' }, st);
  assert.equal(pruneProgress(['sample'], st), 1);
  assert.deepEqual(Object.keys(loadAllProgress(st)), [progressKey('sample', 'サンプル1')]);
});

test('fitProgress：パックから消えた問題を外す（いまの問題は同じ問題のまま）', () => {
  const { pack, byQid } = loaded();
  const qids = [...byQid.keys()];
  const p = { ...newProgress({ pack, setName: 'サンプル1', qids, now: 1, rand: fixedRand }), idx: 4, answers: { [qids[1]]: [0], [qids[4]]: [1] }, flags: [qids[1]] };
  assert.equal(fitProgress(p, byQid), p, '変わらなければ同じもの');
  const changed = new Map(byQid);
  changed.set(qids[1], { ...byQid.get(qids[1]), removed: true });
  changed.delete(qids[2]);
  const f = fitProgress(p, changed);
  assert.equal(f.qids.length, 8);
  assert.equal(f.qids[f.idx], qids[4], 'いまの問題はそのまま');
  assert.deepEqual(Object.keys(f.answers), [qids[4]]);
  assert.deepEqual(f.flags, []);
  assert.equal(fitProgress(p, new Map()), null, '全部なくなったら null');
});

test('gradeMock：得点・合格の目安・分野別・未回答は不正解・見直しの印', () => {
  const { pack, byQid } = loaded();
  const qids = [...byQid.keys()];
  const answers = {};
  qids.slice(0, 7).forEach((qid) => {
    answers[qid] = rightAnswer(byQid.get(qid));
  });
  // 8問目は間違え、9・10問目は答えない
  const q8 = byQid.get(qids[7]);
  answers[qids[7]] = q8.k === 'w' ? 'ちがう' : [q8.o.findIndex((_, j) => !q8.a.includes(j))];
  const g = gradeMock({ exam: pack.exam, qids, byQid, answers, flags: [qids[0], qids[9]] });
  assert.equal(g.score, 7);
  assert.equal(g.total, 10);
  assert.equal(g.need, 7);
  assert.equal(g.passed, true, '7／10 は 70% で合格の目安に届く');
  assert.equal(g.short, 0);
  assert.equal(g.items[8].answered, false);
  assert.equal(g.items[8].result, 'ng', '未回答は不正解');
  assert.equal(g.items[0].flagged && g.items[9].flagged, true);
  const sumAreas = g.areas.reduce((s, a) => s + a.total, 0);
  assert.equal(sumAreas, 10, '分野の問題数の合計は全問');
  assert.deepEqual(
    g.areas.map((a) => a.name),
    ['くらしの算数', 'ことば'],
  );
  const g6 = gradeMock({ exam: pack.exam, qids, byQid, answers: { ...answers, [qids[0]]: [] } });
  assert.equal(g6.passed, false);
  assert.equal(g6.short, 1, 'あと1問');
  const noPass = gradeMock({ exam: { ...pack.exam, pass: undefined }, qids, byQid, answers });
  assert.equal(noPass.passed, null, '合格の目安がないパック');
  assert.equal(noPass.need, null);
});

test('mockRecords：全問の記録（mode mock）・間隔反復（正解は見直しの印で自信を決める）・模試の回', () => {
  const { pack, byQid } = loaded();
  const qids = [...byQid.keys()];
  const now = at(2026, 12, 3, 21);
  const answers = { [qids[0]]: rightAnswer(byQid.get(qids[0])), [qids[1]]: rightAnswer(byQid.get(qids[1])), [qids[2]]: 'まちがい' };
  let p = { ...newProgress({ pack, setName: 'サンプル1', qids, now: now - 300_000, rand: fixedRand }), answers, flags: [qids[1]] };
  p = addTime(p, 120_000);
  p = addTime({ ...p, idx: 1 }, 30_000);
  // 4問目は、前から状態がある（期限前）
  const prev4 = { qid: qids[3], due: '2026-12-10', interval: 7, ease: 2.5, reps: 2, lapses: 0, last: '2026-12-03' };
  const r = mockRecords({ progress: p, pack, byQid, srs: new Map([[qids[3], prev4]]), now, timeUp: true });
  assert.equal(r.attempts.length, 10, '答えていない問題も記録する（不正解）');
  assert.ok(r.attempts.every((a) => a.mode === 'mock' && a.runId === p.runId && a.ts === now));
  assert.equal(r.attempts[0].result, 'ok');
  assert.equal(r.attempts[0].conf, 'sure', '正解・印なし → 自信あり');
  assert.equal(r.attempts[1].conf, 'unsure', '正解・見直しの印 → あやふや');
  assert.equal(r.attempts[0].ms, 120_000, '問題ごとの時間');
  assert.equal(r.attempts[4].ms, null, '答えていない問題の時間は記録しない');
  assert.equal(r.attempts[4].result, 'ng');
  const st = new Map(r.states.map((s) => [s.qid, s]));
  assert.equal(st.get(qids[0]).due, '2026-12-06', '自信あり → 3日後');
  assert.equal(st.get(qids[1]).due, '2026-12-04', 'あやふや → 明日');
  assert.equal(st.get(qids[2]).due, '2026-12-04', '間違えた → 明日（間隔反復の対象）');
  assert.equal(st.get(qids[4]).due, '2026-12-04', '答えていない → 明日');
  assert.equal(st.get(qids[3]).lapses, 1, '期限前でも、不正解はやり直し');
  assert.deepEqual(
    { ...r.run, runId: undefined },
    {
      runId: undefined,
      packId: 'sample',
      setName: 'サンプル1',
      mode: 'mock',
      label: 'サンプル1',
      startedAt: now - 300_000,
      endedAt: now,
      score: 2,
      total: 10,
      pass: 0.7,
      passed: false,
      usedSec: 150,
      limitSec: 600,
      timeUp: true,
      qids,
      flagged: [qids[1]],
    },
  );
  // 今日の達成に入る（同じ問題は1問）
  const plan = todayPlan({ packs: [pack], questions: [...byQid.values()], srs: r.states, attempts: r.attempts, goal: 20, now: now + 1000 });
  assert.equal(plan.done, 10, '模試で解いた問題も、今日の達成に入る');
  // 保存した回から、結果を作り直せる
  const again = rebuildGrade({ run: r.run, attempts: [...r.attempts, { qid: qids[0], runId: 'other', answer: [] }], byQid, exam: pack.exam });
  assert.equal(again.score, r.grade.score);
  assert.deepEqual(
    again.items.map((x) => x.flagged),
    r.grade.items.map((x) => x.flagged),
  );
});

test('使った時間は制限時間で止める。パックを削除すると模試の回も消える', async () => {
  const { pack, byQid } = loaded();
  const qids = [...byQid.keys()];
  const p = addTime(newProgress({ pack, setName: 'サンプル1', qids, now: 0, rand: fixedRand }), 700_000);
  const r = mockRecords({ progress: p, pack, byQid, srs: new Map(), now: at(2026, 12, 3, 21), timeUp: true });
  assert.equal(r.run.usedSec, 600, '制限時間より長くはしない');
  const db = await freshDb();
  await db.put('packs', pack);
  await db.putMany('questions', [...byQid.values()]);
  await db.write(['attempts', 'srs', 'runs'], (tx) => {
    for (const a of r.attempts) tx.put('attempts', a);
    for (const s of r.states) tx.put('srs', s);
    tx.put('runs', r.run);
  });
  assert.equal((await db.getAll('runs')).length, 1);
  await deletePack(db, 'sample');
  assert.equal((await db.getAll('runs')).length, 0);
  assert.equal((await db.getAll('attempts')).length, 0);
  db.close();
});
