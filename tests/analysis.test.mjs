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

// ---------------------------------------------------------------- パックの絞り込み（設計書 25）

// パック p（分野A 6問・分野B 2問）と、パック r（分野A 3問）。どちらにも記録・模試の回がある
const world = () => {
  const packP = { id: 'p', title: 'パックP', importedAt: 1, exam: { ...exam, pass: 0.7 } };
  const packR = { id: 'r', title: 'パックR', importedAt: 2, exam };
  const questions2 = [
    ...qs('a', 6, '1.1.1', { q: 'P-A' }),
    ...qs('b', 2, '1.2.1'),
    ...qs('a', 3, '1.1.1', { q: 'R-A' }).map((q) => ({ ...q, qid: q.qid.replace('p:', 'r:'), packId: 'r' })),
  ];
  const day = (d) => at(2026, 12, d);
  const attempts = [
    att('p:a1', 'ng', day(1)),
    att('p:a1', 'ng', day(2)),
    att('p:a1', 'ok', day(3)),
    att('p:b1', 'ok', day(3)),
    att('r:a1', 'ng', day(3)),
    att('r:a1', 'ng', day(3) + 1),
    att('r:a2', 'ok', day(3)),
    att('p:gone', 'ng', day(2)), // パックから消えた問題の記録（パックP の記録として数える）
  ];
  const runs = [
    { runId: 'mp', packId: 'p', setName: '模試P', mode: 'mock', score: 5, total: 10, endedAt: 100 },
    { runId: 'mr', packId: 'r', setName: '模試R', mode: 'mock', score: 8, total: 10, endedAt: 200 },
    { runId: 'rv', packId: null, label: '今日の復習', mode: 'review', score: 3, total: 4, endedAt: 300 },
  ];
  return { packs: [packR, packP], questions: questions2, attempts, runs, today: '2026-12-04' };
};

test('絞り込み：all は絞らないときと同じ。返り値に切り替え用の packs と packFilter（取り込んだ順）', () => {
  const w = world();
  const base = analyze(w);
  const all = analyze({ ...w, packFilter: 'all' });
  assert.deepEqual(all, base);
  assert.equal(all.packFilter, 'all');
  assert.deepEqual(all.packs, [{ id: 'p', title: 'パックP' }, { id: 'r', title: 'パックR' }], '取り込んだ順（importedAt）');
  assert.equal(all.solvedTotal, 8);
  assert.deepEqual(all.sections.map((s) => s.pack.id), ['p', 'r']);
  assert.deepEqual(all.mocks.map((m) => m.runId), ['mp', 'mr']);
});

test('絞り込み：パックを選ぶと、4つの段がそのパックだけになる（ほかのパックの記録・回・問題は混ざらない）', () => {
  const w = world();
  const p = analyze({ ...w, packFilter: 'p' });
  assert.equal(p.packFilter, 'p');
  assert.deepEqual(p.packs.map((x) => x.id), ['p', 'r'], '切り替えの一覧は絞っても全パック');
  assert.equal(p.hasPacks, true);
  // 分野別
  assert.deepEqual(p.sections.map((s) => s.pack.id), ['p']);
  assert.deepEqual(Object.fromEntries(p.sections[0].rows.map((r) => [r.name, r.solved])), { 分野A: 1, 分野B: 1, 分野C: 0 });
  // 推移：p の記録だけ（p:gone も入る＝5件。r の3件は入らない）
  assert.equal(p.solvedTotal, 5);
  assert.equal(p.trend.answered, 5);
  assert.equal(p.trend.correct, 2);
  // 模試ごとの結果：p の回だけ。今日の復習（packId: null）は元から入らない
  assert.deepEqual(p.mocks.map((m) => m.runId), ['mp']);
  // よく間違える問題：p の問題だけ（r:a1 は2回間違えているが出ない）。p:a1 は2回間違い
  assert.deepEqual(p.weak.map((x) => x.qid), ['p:a1']);

  const r = analyze({ ...w, packFilter: 'r' });
  assert.deepEqual(r.sections.map((s) => s.pack.id), ['r']);
  assert.equal(r.trend.answered, 3);
  assert.deepEqual(r.mocks.map((m) => m.runId), ['mr']);
  assert.deepEqual(r.weak.map((x) => x.qid), ['r:a1']);
});

test('絞り込み：パックから消えた問題・この端末にない問題の記録も、そのパックの分に入る', () => {
  const w = world();
  const p = analyze({ ...w, packFilter: 'p' });
  assert.equal(p.trend.answered, w.attempts.filter((a) => a.qid.startsWith('p:')).length);
  assert.ok(w.attempts.some((a) => a.qid === 'p:gone'));
  // r の合計には p:gone は入らない
  assert.equal(analyze({ ...w, packFilter: 'r' }).solvedTotal, 3);
});

test('絞り込み：推移の棒の高さの元（日ごとの回答数）も、そのパックの分だけ', () => {
  const w = world();
  const dayRow = (d, day) => d.trend.rows.find((x) => x.day === day);
  assert.equal(dayRow(analyze({ ...w, packFilter: 'all' }), '2026-12-03').answered, 5);
  assert.equal(dayRow(analyze({ ...w, packFilter: 'p' }), '2026-12-03').answered, 2);
  assert.equal(dayRow(analyze({ ...w, packFilter: 'r' }), '2026-12-03').answered, 3);
});

test('絞り込み：消えたパック・知らない値・文字列でない値・パックが1つ以下は all', () => {
  const w = world();
  const base = analyze(w);
  assert.deepEqual(analyze({ ...w, packFilter: 'zzz' }), base);
  assert.equal(analyze({ ...w, packFilter: 'zzz' }).packFilter, 'all');
  for (const bad of [5, null, undefined, {}, '']) assert.equal(analyze({ ...w, packFilter: bad }).packFilter, 'all');
  // パックが1つだけ（保存してあるのがそのパックでも all）
  const one = { ...w, packs: w.packs.filter((p) => p.id === 'p') };
  assert.equal(analyze({ ...one, packFilter: 'p' }).packFilter, 'all');
  assert.equal(analyze({ ...one, packFilter: 'p' }).packs.length, 1);
});

test('絞り込み：まだ何も解いていないパックは、記録も回も空（画面が「記録がありません」を出す元）', () => {
  const w = world();
  const empty = analyze({ ...w, packs: [...w.packs, { id: 'n', title: '新しい', importedAt: 3, exam }], questions: [...w.questions, ...qs('x', 2, '1.1.1').map((q) => ({ ...q, qid: q.qid.replace('p:', 'n:'), packId: 'n' }))], packFilter: 'n' });
  assert.equal(empty.packFilter, 'n');
  assert.equal(empty.solvedTotal, 0);
  assert.equal(empty.trend.answered, 0);
  assert.deepEqual(empty.mocks, []);
  assert.deepEqual(empty.weak, []);
  assert.equal(empty.hasPacks, true);
});
