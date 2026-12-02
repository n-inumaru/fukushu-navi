// 分析（設計書 5.4）のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaOf, areaStats, dailyTrend, latestByQid, medianMs, sortByWeakness, topicStats } from '../js/stats.js';
import { at, att, exam, qs } from './fixtures.mjs';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≒ ${b}`);

const questions = [...qs('a', 6, '1.1.1'), ...qs('b', 3, '1.2.1'), ...qs('c', 2, '1.10.1')];
const attempts = [
  att('p:a1', 'ng', at(2026, 12, 1)),
  att('p:a1', 'ok', at(2026, 12, 2)), // 最新は正解
  ...[2, 3, 4, 5].map((i) => att(`p:a${i}`, 'ok', at(2026, 12, 1))),
  att('p:a6', 'ng', at(2026, 12, 1)),
  att('p:b1', 'ng', at(2026, 12, 1)),
  att('p:b2', 'ng', at(2026, 12, 1)),
  att('p:b3', 'ok', at(2026, 12, 1)),
  att('p:c1', 'ok', at(2026, 12, 1)),
  att('p:zz', 'ok', at(2026, 12, 1)), // パックにない問題は数えない
];

test('分野の頭の一致：1.10.1 は 1.1 ではなく 1.10 に入る', () => {
  assert.equal(areaOf('1.1.1', exam.areas)[0], '1.1');
  assert.equal(areaOf('1.10.1', exam.areas)[0], '1.10');
  assert.equal(areaOf('1.1', exam.areas)[0], '1.1');
  assert.equal(areaOf('9.9.9', exam.areas), null);
  // 長いほうの頭が優先される
  assert.equal(areaOf('2.1.3', [['2', '大'], ['2.1', '中']])[0], '2.1');
});

test('最新の1回：同じ問題を何度も解いたら、最後の結果だけ', () => {
  const m = latestByQid(attempts);
  assert.equal(m.get('p:a1').result, 'ok');
  // 時刻が同じなら後ろのもの
  const same = latestByQid([att('x', 'ng', 5), att('x', 'ok', 5)]);
  assert.equal(same.get('x').result, 'ok');
  // 並び順が古い順でなくても、時刻で決まる
  assert.equal(latestByQid([att('x', 'ok', 9), att('x', 'ng', 3)]).get('x').result, 'ok');
});

test('分野別：正答率は最新の1回、全回答の正答率も出す。解いた数が5未満は「まだわからない」', () => {
  const [a, b, c] = areaStats({ questions, attempts, exam });
  assert.equal(a.id, '1.1');
  assert.equal(a.total, 6);
  assert.equal(a.solved, 6);
  assert.equal(a.correct, 5);
  close(a.accuracy, 5 / 6);
  assert.equal(a.attempts, 7);
  close(a.attemptsAccuracy, 5 / 7);
  assert.equal(a.reliable, true);

  assert.equal(b.solved, 3);
  close(b.accuracy, 1 / 3);
  assert.equal(b.reliable, false);

  assert.equal(c.id, '1.10');
  assert.equal(c.solved, 1);
  assert.equal(c.accuracy, 1);
  assert.equal(c.reliable, false);
});

test('弱点スコア＝（1−正答率）×重要度（重要度は平均1にならす）', () => {
  const [a, b, c] = areaStats({ questions, attempts, exam });
  close(a.importance, 1.5);
  close(b.importance, 0.75);
  close(c.importance, 0.75);
  close(a.weakness, (1 / 6) * 1.5);
  close(b.weakness, (2 / 3) * 0.75);
  close(c.weakness, 0);
  // 重要度がなければ均等（すべて1）
  const flat = areaStats({ questions, attempts, exam: { ...exam, weights: {} } });
  assert.deepEqual(flat.map((s) => s.importance), [1, 1, 1]);
  close(flat[1].weakness, 2 / 3);
});

test('弱点の順：信頼できるもの → まだわからないもの → 未着手。それぞれスコアの高い順', () => {
  const extra = [...qs('d', 1, '1.2.1')]; // 分野Bの未着手の問題が増えても、順は変わらない
  const list = sortByWeakness(areaStats({ questions: [...questions, ...extra], attempts, exam }));
  assert.deepEqual(list.map((s) => s.id), ['1.1', '1.2', '1.10']);
  // 未着手どうしは重要度の高い順
  const none = sortByWeakness(areaStats({ questions, attempts: [], exam }));
  assert.deepEqual(none.map((s) => s.id), ['1.1', '1.2', '1.10']);
  assert.ok(none.every((s) => s.accuracy === null && s.weakness === null));
  // 信頼できる分野どうしは、スコアの高い順
  const many = [...qs('e', 5, '1.2.1')];
  const list2 = sortByWeakness(
    areaStats({
      questions: [...questions, ...many],
      attempts: [...attempts, ...many.map((q) => att(q.qid, 'ng', at(2026, 12, 1)))],
      exam,
    }),
  );
  // B：8問中1問正解 → (7/8)×0.75 ≒ 0.66 > A：0.25
  assert.deepEqual(list2.map((s) => s.id), ['1.2', '1.1', '1.10']);
});

test('パックから消えた問題：問題数には数えないが、解いた結果には数える', () => {
  const qsR = [...qs('a', 2, '1.1.1'), { qid: 'p:old', packId: 'p', t: '1.1.1', removed: true }];
  const [a] = areaStats({ questions: qsR, attempts: [att('p:old', 'ng', 1), att('p:a1', 'ok', 1)], exam });
  assert.equal(a.total, 2);
  assert.equal(a.solved, 2);
  assert.equal(a.correct, 1);
});

test('小分類ごとの集計', () => {
  const t = topicStats({ questions, attempts, exam });
  assert.deepEqual(t.map((s) => s.id), ['1.1.1', '1.1.2', '1.2.1', '1.10.1']);
  assert.equal(t[0].solved, 6);
  assert.equal(t[1].solved, 0);
  assert.equal(t[1].total, 0);
  close(t[0].importance, 3 / 2); // 重み 3、平均 2
  close(t[2].importance, 1);
});

test('推移：直近30日の日ごとの回答数・正答率（午前4時で区切る）', () => {
  const tr = dailyTrend({
    attempts: [
      att('x', 'ok', at(2026, 12, 3, 10)),
      att('x', 'ng', at(2026, 12, 3, 22)),
      att('x', 'ok', at(2026, 12, 4, 2)), // 4時前 → 12/3
      att('x', 'ok', at(2026, 11, 4, 12)), // 30日の範囲の初日
      att('x', 'ok', at(2026, 11, 3, 12)), // 範囲の外
    ],
    today: '2026-12-03',
  });
  assert.equal(tr.length, 30);
  assert.equal(tr[0].day, '2026-11-04');
  assert.equal(tr[29].day, '2026-12-03');
  assert.deepEqual(tr[29], { day: '2026-12-03', answered: 3, correct: 2, accuracy: 2 / 3 });
  assert.equal(tr[0].answered, 1);
  assert.deepEqual(tr[15], { day: '2026-11-19', answered: 0, correct: 0, accuracy: null });
});

test('1問あたりの時間＝中央値。記録がなければ60秒', () => {
  assert.equal(medianMs([]), 60000);
  assert.equal(medianMs([{ ms: null }, { ms: 0 }]), 60000);
  assert.equal(medianMs([{ ms: 30000 }, { ms: 90000 }, { ms: 10000 }]), 30000);
  assert.equal(medianMs([{ ms: 30000 }, { ms: 50000 }, { ms: null }, { ms: 10000 }, { ms: 70000 }]), 40000);
});
