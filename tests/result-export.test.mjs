// 1回分の結果の書き出し（js/result-export.js。設計書 23）のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRunResult, detailCount, isoLocal, resultFileName, resultJson, RESULT_FORMAT } from '../js/result-export.js';
import { buildBackup, parseBackup } from '../js/backup.js';
import { mockRecords, newProgress } from '../js/mock.js';
import { importPack } from '../js/packs.js';
import { recordAnswer, practiceRun } from '../js/practice.js';
import { reviewRun } from '../js/today.js';
import { at, freshDb, samplePackText } from './fixtures.mjs';

/** サンプルを取り込んだ DB と、そのパック・問題 */
async function seeded() {
  const db = await freshDb();
  await importPack(db, samplePackText());
  // 2つ目のパック（qid・パック id を other に変えたもの）
  await importPack(db, samplePackText().replaceAll('sample', 'other').replace('サンプル問題パック（架空）', '別のパック（架空）'));
  const [packs, questions] = await Promise.all([db.getAll('packs'), db.getAll('questions')]);
  return { db, packs: new Map(packs.map((p) => [p.id, p])), byQid: new Map(questions.map((q) => [q.qid, q])) };
}

const SET1 = ['1-001', '1-002', '1-003', '1-004', '1-005', '2-001', '2-002', '2-003', '2-004', '2-005'].map((x) => `sample:${x}`);

/** 模試の結果を作る：Q1 正解、Q2 正解＋見直し、Q3 記述の誤り、Q4 未回答、Q5 複数選択の誤り（選びすぎ）、Q6〜10 正解 */
function mockResult({ packs, byQid }) {
  const pack = packs.get('sample');
  const now = at(2026, 12, 10, 21, 30);
  const p = newProgress({ pack, setName: 'サンプル1', qids: SET1, now: now - 3_000_000, rand: () => 0.5 });
  p.answers = {
    'sample:1-001': [0],
    'sample:1-002': [0],
    'sample:1-003': '0.4',
    'sample:1-005': [0, 1, 2, 4],
    'sample:2-001': [0],
    'sample:2-002': '反対',
    'sample:2-003': [1],
    'sample:2-004': [0],
    'sample:2-005': [0, 1],
  };
  p.flags = ['sample:1-002', 'sample:1-004'];
  p.usedMs = 3_120_000;
  p.spent = { 'sample:1-001': 42_400, 'sample:1-002': 65_000, 'sample:1-003': 10_000 };
  const rec = mockRecords({ progress: p, pack, byQid, srs: new Map(), now });
  const attempts = rec.attempts.map((a, i) => ({ ...a, id: i + 1 }));
  return { run: rec.run, attempts, now };
}

test('模試：未回答は null・見直しの印つきの正解はあやふや・合格・時間', async () => {
  const s = await seeded();
  const { run, attempts, now } = mockResult(s);
  const r = buildRunResult({ run, attempts, byQid: s.byQid, packs: s.packs, appVersion: '0.11.0', now });
  assert.equal(r.format, RESULT_FORMAT);
  assert.equal(r.version, 1);
  assert.equal(r.appVersion, '0.11.0');
  assert.equal(r.exportedAt, isoLocal(now));
  assert.deepEqual(r.run.mode, 'mock');
  assert.equal(r.run.label, 'サンプル1');
  assert.equal(r.run.setName, 'サンプル1');
  assert.deepEqual(r.run.packs, [{ id: 'sample', title: s.packs.get('sample').title, version: '2026-12-03' }]);
  assert.equal(r.run.score, 7);
  assert.equal(r.run.total, 10);
  assert.equal(r.run.pass, 0.7);
  assert.equal(r.run.passed, true);
  assert.equal(r.run.usedSec, 600); // 制限時間（10分）で止める
  assert.equal(r.run.limitSec, 600);
  assert.equal(r.run.timeUp, false);
  assert.equal(r.items.length, 10);
  assert.deepEqual(
    r.items.map((x) => x.no),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  );
  assert.deepEqual(
    r.items.map((x) => x.qid),
    SET1,
  );
  const by = (qid) => r.items.find((x) => x.qid === qid);
  // Q1：正解・見直しの印なし → 自信あり（問題文なし）・答えは記号の配列・時間は秒
  assert.deepEqual(by('sample:1-001'), { no: 1, qid: 'sample:1-001', result: 'ok', conf: 'sure', answer: ['A'], sec: 42 });
  // Q2：正解・見直しの印 → あやふや（問題文つき）・flag
  const q2 = by('sample:1-002');
  assert.equal(q2.conf, 'unsure');
  assert.equal(q2.flag, true);
  assert.ok(q2.q && q2.choices.length === 4 && q2.choices[0].startsWith('A. ') && q2.correct[0] === 'A');
  assert.equal(q2.sec, 65);
  // Q4：未回答 → answer null・見直しの印つきの不正解
  const q4 = by('sample:1-004');
  assert.equal(q4.result, 'ng');
  assert.equal(q4.answer, null);
  assert.equal(q4.conf, null);
  assert.equal(q4.flag, true);
  assert.ok(!('sec' in q4)); // 答えなかった問題は時間なし
  assert.deepEqual(q4.correct, ['C']);
  assert.ok(q4.topic.startsWith('1.2 単位'));
  assert.equal(q4.area, 'くらしの算数');
  assert.equal(q4.kind, 's');
  // 正解・自信ありの問題には問題文がない
  for (const x of r.items.filter((x) => x.result === 'ok' && x.conf === 'sure')) assert.ok(!('q' in x) && !('choices' in x) && !('correct' in x), x.qid);
  // 解説は入れない
  assert.ok(r.items.every((x) => !('e' in x) && !('w' in x) && !('n' in x)));
  assert.equal(detailCount(r), 4); // Q2（あやふや）・Q3・Q4・Q5（不正解）
});

test('分野別：パックの exam.areas の順・解いた問題がある分野だけ', async () => {
  const s = await seeded();
  const { run, attempts } = mockResult(s);
  const r = buildRunResult({ run, attempts, byQid: s.byQid, packs: s.packs });
  // 分野1（1.x）：Q1〜Q5 のうち正解は Q1・Q2 の2問。分野2：Q6〜10 は全問正解
  assert.deepEqual(r.areas, [
    { pack: 'sample', area: 'くらしの算数', correct: 2, total: 5 },
    { pack: 'sample', area: 'ことば', correct: 5, total: 5 },
  ]);
  // 1つの分野の問題しか解いていなければ、その分野だけ
  const only = attempts.filter((a) => a.qid.startsWith('sample:2-'));
  const r2 = buildRunResult({ run, attempts: only, byQid: s.byQid, packs: s.packs });
  assert.deepEqual(
    r2.areas.map((a) => a.area),
    ['ことば'],
  );
});

test('記述と複数選択：answer と correct の形', async () => {
  const s = await seeded();
  const { run, attempts } = mockResult(s);
  const r = buildRunResult({ run, attempts, byQid: s.byQid, packs: s.packs });
  const w = r.items.find((x) => x.qid === 'sample:1-003'); // 記述の誤り
  assert.equal(w.answer, '0.4');
  assert.deepEqual(w.correct, ['0.3', '.3']); // 記述は受け付ける文字列の配列
  assert.equal(w.kind, 'w');
  assert.ok(!('choices' in w));
  const m = r.items.find((x) => x.qid === 'sample:1-005'); // 複数選択の誤り（選びすぎ）
  assert.deepEqual(m.answer, ['A', 'B', 'C', 'E']);
  assert.deepEqual(m.correct, ['A', 'C', 'E']);
  assert.equal(m.kind, 'm');
  assert.equal(m.choices.length, 5);
  assert.equal(m.choices[4], `E. ${s.byQid.get('sample:1-005').o[4]}`);
});

test('練習：自信を後から選んだ分が入る・模試だけの項目は出ない・解いた順', async () => {
  const s = await seeded();
  const t0 = at(2026, 12, 10, 20, 0);
  const runId = 'practice:1:abc';
  const qs = ['sample:1-002', 'sample:1-001', 'sample:2-001'].map((qid) => s.byQid.get(qid));
  // 1問目：正解 → あとで「あやふや」を選ぶ（同じ時刻・同じ記録を書き直す）／2問目：誤り／3問目：正解 → 自信あり
  const a1 = recordAnswer({ q: qs[0], answer: [0], conf: null, now: t0, ms: 8000, runId, mode: 'practice' }).attempt;
  const a1b = recordAnswer({ q: qs[0], answer: [0], conf: 'unsure', now: t0, ms: 8000, runId, mode: 'practice' }).attempt;
  const a2 = recordAnswer({ q: qs[1], answer: [2], now: t0 + 60_000, ms: 12_300, runId, mode: 'practice' }).attempt;
  const a3 = recordAnswer({ q: qs[2], answer: [0], conf: 'sure', now: t0 + 120_000, ms: 5000, runId, mode: 'practice' }).attempt;
  const attempts = [{ ...a1b, id: 1 }, { ...a2, id: 2 }, { ...a3, id: 3 }];
  assert.equal(a1.conf, null); // 書き直す前
  const results = new Map([['sample:1-002', 'ok'], ['sample:1-001', 'ng'], ['sample:2-001', 'ok']]);
  const run = practiceRun({ runId, pack: s.packs.get('sample'), scope: { kind: 'all' }, onlyWrong: false, startedAt: t0, now: t0 + 120_000, results });
  const r = buildRunResult({ run, attempts, byQid: s.byQid, packs: s.packs });
  assert.equal(r.run.mode, 'practice');
  assert.equal(r.run.label, '全部');
  assert.ok(!('setName' in r.run) && !('pass' in r.run) && !('usedSec' in r.run) && !('timeUp' in r.run));
  assert.equal(r.run.score, 2);
  assert.equal(r.run.total, 3);
  assert.deepEqual(
    r.items.map((x) => [x.no, x.qid, x.result, x.conf]),
    [[1, 'sample:1-002', 'ok', 'unsure'], [2, 'sample:1-001', 'ng', null], [3, 'sample:2-001', 'ok', 'sure']],
  );
  assert.ok('q' in r.items[0] && 'q' in r.items[1] && !('q' in r.items[2])); // あやふや・不正解だけ問題文つき
  assert.ok(r.items.every((x) => !('flag' in x)));
  assert.equal(r.items[1].sec, 12);
});

test('今日の復習：複数のパック（packs も areas もパックごと）', async () => {
  const s = await seeded();
  const t0 = at(2026, 12, 10, 8, 0);
  const runId = 'review:2:xyz';
  const ids = ['sample:1-001', 'other:2-001', 'other:1-001'];
  const attempts = ids.map((qid, i) => ({
    ...recordAnswer({ q: s.byQid.get(qid), answer: i === 1 ? [3] : [0], conf: 'sure', now: t0 + i * 1000, ms: 3000, runId, mode: 'review' }).attempt,
    id: i + 1,
  }));
  const results = new Map(attempts.map((a) => [a.qid, a.result]));
  const run = reviewRun({ runId, label: '今日の復習', packIds: ids.map((q) => s.byQid.get(q).packId), startedAt: t0, now: t0 + 2000, results });
  assert.equal(run.packId, null);
  const r = buildRunResult({ run, attempts, byQid: s.byQid, packs: s.packs });
  assert.equal(r.run.mode, 'review');
  assert.deepEqual(
    r.run.packs.map((p) => p.id),
    ['sample', 'other'],
  );
  assert.deepEqual(r.areas, [
    { pack: 'sample', area: 'くらしの算数', correct: 1, total: 1 },
    { pack: 'other', area: 'くらしの算数', correct: 1, total: 1 },
    { pack: 'other', area: 'ことば', correct: 0, total: 1 },
  ]);
  assert.equal(r.items[1].result, 'ng');
  assert.equal(r.items[1].area, 'ことば');
});

test('消えた問題・手元にない問題は qid と正誤だけ', async () => {
  const s = await seeded();
  const { run, attempts } = mockResult(s);
  const byQid = new Map(s.byQid);
  byQid.set('sample:1-003', { ...byQid.get('sample:1-003'), removed: true }); // パックから消えた
  byQid.delete('sample:1-005'); // 手元にない
  const r = buildRunResult({ run, attempts, byQid, packs: s.packs });
  assert.deepEqual(r.items[2], { no: 3, qid: 'sample:1-003', result: 'ng', conf: null, answer: '0.4', sec: 10 });
  assert.deepEqual(r.items[4], { no: 5, qid: 'sample:1-005', result: 'ng', conf: null, answer: ['A', 'B', 'C', 'E'] });
  // 分野別は、問題がわかる分だけ数える
  assert.equal(r.areas[0].total, 3);
});

test('ほかの回の記録は混ざらない・同じ問題が2件なら新しい1件', async () => {
  const s = await seeded();
  const { run, attempts } = mockResult(s);
  const other = { qid: 'sample:2-001', ts: run.endedAt + 5, mode: 'practice', result: 'ng', conf: null, answer: [3], ms: 1000, runId: 'practice:9:zzz', id: 99 };
  const dup = { ...attempts[0], ts: run.endedAt + 1, result: 'ng', conf: null, answer: [2], id: 100 };
  const r = buildRunResult({ run, attempts: [...attempts, other, dup], byQid: s.byQid, packs: s.packs });
  assert.equal(r.items.length, 10);
  assert.equal(r.items.filter((x) => x.qid === 'sample:2-001').length, 1);
  assert.equal(r.items.find((x) => x.qid === 'sample:2-001').result, 'ok'); // ほかの回の不正解は入らない
  assert.equal(r.items[0].result, 'ng'); // 同じ回の同じ問題は、ts の新しい方
  assert.deepEqual(r.items[0].answer, ['C']);
});

test('1問1行の整形が JSON.parse で戻る', async () => {
  const s = await seeded();
  const { run, attempts } = mockResult(s);
  const r = buildRunResult({ run, attempts, byQid: s.byQid, packs: s.packs, appVersion: '0.11.0' });
  const text = resultJson(r);
  assert.deepEqual(JSON.parse(text), JSON.parse(JSON.stringify(r)));
  const lines = text.split('\n');
  assert.equal(lines[0], '{');
  assert.ok(lines[1].startsWith('  "format": "study-navi-result"'));
  // items の各行は1問（4つの字下げ）
  const itemLines = lines.filter((l) => l.startsWith('    {"no":'));
  assert.equal(itemLines.length, 10);
  assert.ok(itemLines[0].endsWith(','));
  assert.ok(!itemLines[9].endsWith(','));
  // run は1行
  assert.ok(lines.some((l) => l.startsWith('  "run": {"mode":"mock"')));
  // 問題文の改行・引用符・日本語でも壊れない
  const tricky = { ...r, items: [{ no: 1, qid: 'x', result: 'ng', conf: null, answer: null, q: '行1\n行2 "引用" `code` **太字**', code: '<a href="x">\n  y</a>' }], areas: [] };
  assert.deepEqual(JSON.parse(resultJson(tricky)).items[0], tricky.items[0]);
  assert.equal(JSON.parse(resultJson(tricky)).areas.length, 0);
});

test('ファイル名：回の終わった時刻（ローカル）と mode', () => {
  const run = { mode: 'mock', endedAt: at(2026, 12, 10, 21, 5) };
  assert.equal(resultFileName(run), 'studynavi-result-20261210-2105-mock.json');
  assert.equal(resultFileName({ ...run, mode: 'practice' }), 'studynavi-result-20261210-2105-practice.json');
  assert.equal(resultFileName({ ...run, mode: 'review' }), 'studynavi-result-20261210-2105-review.json');
});

test('日時：端末の時刻帯つきの ISO 文字列で、同じ時刻に戻る', () => {
  const ms = at(2026, 12, 10, 21, 30);
  const s = isoLocal(ms);
  assert.match(s, /^2026-12-10T21:30:00[+-]\d\d:\d\d$/);
  assert.equal(new Date(s).getTime(), ms);
});

test('バックアップの読み込みは、結果のファイルを専用の文で断る（記録は置き換わらない）', async () => {
  const s = await seeded();
  const { run, attempts } = mockResult(s);
  const text = resultJson(buildRunResult({ run, attempts, byQid: s.byQid, packs: s.packs }));
  const p = parseBackup(text);
  assert.equal(p.ok, false);
  assert.equal(p.errors.length, 1);
  assert.ok(p.errors[0].startsWith('これは1回分の結果のファイルです。バックアップの読み込みには使えません'));
  // ふつうのバックアップは今までどおり読める・ほかの JSON は今までどおりの文
  const backup = JSON.stringify(await buildBackup(s.db, { settings: {}, appVersion: '0.11.0', now: 1 }));
  assert.equal(parseBackup(backup).ok, true);
  assert.deepEqual(parseBackup('{"format":"x"}').errors, ['スタディナビのバックアップのファイルではありません']);
});
