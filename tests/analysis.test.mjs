// 分析タブの計算（js/analysis.js）のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, areaSections, mockResults, stemLine, trendSummary, weakQuestions, WEAK_AREAS } from '../js/analysis.js';
import { at, att, exam, qs } from './fixtures.mjs';

const pack = (extra = {}) => ({ id: 'p', title: 'テスト', importedAt: 1, exam: { ...exam, ...extra } });
// 分野A（1.1.1 を6問）・分野B（1.2.1 を2問）・分野C（1.10.1 を3問）
const questions = [...qs('a', 6, '1.1.1', { q: 'Aの問題' }), ...qs('b', 2, '1.2.1'), ...qs('c', 3, '1.10.1')];
const T = at(2026, 12, 1);

test('分野別：弱点の順・信頼度の区別・弱点の印（上位 WEAK_AREAS まで）', () => {
  // A：6問解いて2問正解（正答率 1/3・信頼できる）、B：2問解いて全問正解（まだわからない）、C：未着手
  const attempts = [
    ...[1, 2, 3, 4, 5, 6].map((i) => att(`p:a${i}`, i <= 2 ? 'ok' : 'ng', T + i)),
    att('p:b1', 'ok', T),
    att('p:b2', 'ok', T),
  ];
  const [s] = areaSections({ packs: [pack({ pass: 0.7 })], questions, attempts });
  assert.deepEqual(
    s.rows.map((r) => [r.name, r.status]),
    [
      ['分野A', 'reliable'],
      ['分野B', 'unsure'],
      ['分野C', 'none'],
    ],
  );
  assert.equal(s.rows[0].isWeak, true);
  assert.equal(s.rows[1].isWeak, false, 'まだわからない分野には弱点の印をつけない');
  assert.equal(s.rows[0].target, 0.7);
  assert.ok(WEAK_AREAS >= 1);
});

test('分野別：最新の1回で数える（昔の失敗は残らない）', () => {
  const attempts = [att('p:a1', 'ng', T), att('p:a1', 'ok', T + 1000)];
  const [s] = areaSections({ packs: [pack()], questions, attempts });
  const a = s.rows.find((r) => r.name === '分野A');
  assert.equal(a.solved, 1);
  assert.equal(a.correct, 1);
  assert.equal(a.attempts, 2);
});

test('分野別：別のパックの記録はまざらない・パックが複数なら取り込んだ順', () => {
  const other = { id: 'q', title: '別', importedAt: 0, exam };
  const qOther = [{ qid: 'q:z1', packId: 'q', t: '1.1.1' }];
  const sections = areaSections({ packs: [pack(), other], questions: [...questions, ...qOther], attempts: [att('q:z1', 'ok', T)] });
  assert.deepEqual(sections.map((s) => s.pack.id), ['q', 'p']);
  assert.equal(sections[0].rows.find((r) => r.name === '分野A').solved, 1);
  assert.equal(sections[1].rows.find((r) => r.name === '分野A').solved, 0);
});

test('推移：直近30日・今日を含む・日をまたぐ区切り', () => {
  const attempts = [att('p:a1', 'ok', at(2026, 12, 3, 10)), att('p:a2', 'ng', at(2026, 12, 3, 11)), att('p:a3', 'ok', at(2026, 12, 3, 2, 0)), att('p:a4', 'ok', at(2026, 11, 3, 12))];
  const t = trendSummary({ attempts, today: '2026-12-03' });
  assert.equal(t.rows.length, 30);
  assert.equal(t.rows.at(-1).day, '2026-12-03');
  // 12/3 の午前2時は、区切り4時より前なので 12/2 の分
  assert.equal(t.rows.at(-1).answered, 2);
  assert.equal(t.rows.at(-2).answered, 1);
  assert.equal(t.answered, 3, '30日より前（11/3）は数えない');
  assert.equal(t.correct, 2);
  assert.equal(t.activeDays, 2);
  assert.equal(trendSummary({ attempts: [], today: '2026-12-03' }).accuracy, null);
});

test('模試ごとの結果：mode mock だけ・古い順・合格の目安・CSV の印', () => {
  const runs = [
    { runId: 'm2', packId: 'p', setName: '模試2', mode: 'mock', score: 9, total: 10, endedAt: 200, passed: true, pass: 0.7 },
    { runId: 'x', packId: 'p', mode: 'practice', score: 1, total: 2, endedAt: 50 },
    { runId: 'm1', packId: 'p', setName: '模試1', mode: 'mock', score: 5, total: 10, endedAt: 100 },
    { runId: 'csv:p:模試3:300', packId: 'p', setName: '模試3', mode: 'mock', score: 8, total: 10, endedAt: 300, source: 'csv' },
    { runId: 'empty', packId: 'p', mode: 'mock', score: 0, total: 0, endedAt: 400 },
  ];
  const r = mockResults({ runs, packs: [pack({ pass: 0.7 })] });
  assert.deepEqual(r.map((x) => x.runId), ['m1', 'm2', 'csv:p:模試3:300']);
  assert.equal(r[0].passed, false, 'passed がなければ、パックの目安（70%）と比べる');
  assert.equal(r[0].passRate, 0.7);
  assert.equal(r[1].passed, true);
  assert.equal(r[2].fromCsv, true);
  assert.equal(r[0].packTitle, 'テスト');
});

test('よく間違える問題：2回以上・多い順・いまの正誤・消えた問題は除く', () => {
  const qq = [...questions.slice(0, 4), { qid: 'p:gone', packId: 'p', t: '1.1.1', removed: true, q: '消えた' }];
  const attempts = [
    att('p:a1', 'ng', T),
    att('p:a1', 'ng', T + 1),
    att('p:a1', 'ng', T + 2),
    att('p:a2', 'ng', T),
    att('p:a2', 'ng', T + 1),
    att('p:a2', 'ok', T + 2),
    att('p:a3', 'ng', T), // 1回だけ → 出さない
    att('p:gone', 'ng', T),
    att('p:gone', 'ng', T + 1),
  ];
  const w = weakQuestions({ questions: qq, attempts });
  assert.deepEqual(w.map((x) => [x.qid, x.ng, x.total, x.latestOk]), [
    ['p:a1', 3, 3, false],
    ['p:a2', 2, 3, true],
  ]);
  assert.equal(weakQuestions({ questions: qq, attempts, max: 1 }).length, 1);
});

test('問題文の1行：記号を外し、空白をそろえ、長ければ切る', () => {
  assert.equal(stemLine('次の `a  b` の**結果**は？\n選べ'), '次の a b の結果は？ 選べ');
  assert.equal(stemLine('あ'.repeat(70)), `${'あ'.repeat(60)}…`);
  assert.equal(stemLine(undefined), '');
});

test('analyze：何もなくても落ちない', () => {
  const d = analyze({ packs: [], questions: [], attempts: [], runs: [], today: '2026-12-03' });
  assert.equal(d.hasPacks, false);
  assert.equal(d.trend.answered, 0);
  assert.deepEqual(d.weak, []);
});
