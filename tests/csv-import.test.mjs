// 模試の結果 CSV の取り込み（設計書 7.3）のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importCsv, modeOf, parseCsv, planCsvImport, resultOf, usedSecOf } from '../js/csv-import.js';
import { importPack, packToRecords, validatePack } from '../js/packs.js';
import { at, freshDb, samplePack, samplePackText } from './fixtures.mjs';

// html5-lv2-mock の書き出しと同じ列（先頭に BOM、改行は CRLF）
const HEAD = ['模試', 'モード', '日時', '問題番号', '問題ID', '分野', '小分類', '形式', '結果', 'あなたの回答', '正解', '見直し', '問題文', 'コード', '選択肢'];
const cell = (v) => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const row = ({ set = 'サンプル1', mode = '本番（8:20）', dt = '2026-12-01 21:30', n = 1, id, result, ans = 'A: 1600円', text = '' }) =>
  [set, mode, dt, n, id, '1 くらしの算数', '1.1 割合と速さ', '単一選択', result, ans, 'A: 1600円', '', text, '', ''];
const csv = (rows) => `﻿${[HEAD, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;

const questions = packToRecords(validatePack(samplePack()).pack).questions;
const plan = (text, opts = {}) => planCsvImport(text, { questions, ...opts });
const TS = at(2026, 12, 1, 21, 30);

test('CSV の読み取り："..." の中の , ・改行・"" と、BOM', () => {
  assert.deepEqual(parseCsv('﻿"a,b","c""d",e\r\n"複数\n行",x\n\n'), [
    ['a,b', 'c"d', 'e'],
    ['複数\n行', 'x'],
  ]);
  assert.deepEqual(parseCsv('a,,b'), [['a', '', 'b']]);
  assert.deepEqual(parseCsv(''), []);
});

test('結果・モード・使った時間の読み取り', () => {
  assert.deepEqual(['正解', '○', '〇', 'OK'].map(resultOf), ['ok', 'ok', 'ok', 'ok']);
  assert.deepEqual(['不正解', '×', '✕', 'NG'].map(resultOf), ['ng', 'ng', 'ng', 'ng']);
  assert.deepEqual(['未回答', ''].map(resultOf), ['blank', 'blank']);
  assert.equal(resultOf('たぶん'), null);
  assert.equal(modeOf('本番（12:34・時間切れ）'), 'mock');
  assert.equal(modeOf('練習（間違えた問題）'), 'practice');
  assert.equal(usedSecOf('本番（12:34・時間切れ）'), 754);
  assert.equal(usedSecOf('練習'), null);
});

test('qid の対応：「模試」の名前＋問題ID（模試の番号-問題の番号）でパックの問題に結びつける', () => {
  const r = plan(
    csv([
      row({ n: 1, id: '1-1', result: '正解' }),
      row({ n: 2, id: '1-2', result: '不正解' }),
      row({ n: 3, id: '1-6', result: '未回答', ans: '' }), // 本番の未回答は不正解として数える
    ]),
  );
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.attempts.map((a) => [a.qid, a.result, a.mode, a.conf, a.ts]),
    [
      ['sample:1-001', 'ok', 'mock', null, TS],
      ['sample:1-002', 'ng', 'mock', null, TS],
      ['sample:2-001', 'ng', 'mock', null, TS],
    ],
  );
  assert.equal(r.attempts[0].answer, 'A: 1600円');
  assert.equal(r.attempts[0].source, 'csv');
  // 1回分の記録（runs）
  assert.equal(r.runs.length, 1);
  assert.deepEqual(r.runs[0], {
    runId: `csv:sample:サンプル1:${TS}`,
    packId: 'sample',
    setName: 'サンプル1',
    mode: 'mock',
    startedAt: TS - 500 * 1000,
    endedAt: TS,
    score: 1,
    total: 3,
    source: 'csv',
  });
  assert.ok(r.attempts.every((a) => a.runId === r.runs[0].runId));
  assert.deepEqual(r.summary, { rows: 3, imported: 3, duplicates: 0, skipped: [], warnings: [], runs: 1, questions: 3 });
});

test('○×の結果を ok／ng に直す', () => {
  const r = plan(csv([row({ id: '1-1', result: '○' }), row({ id: '1-2', result: '×' })]));
  assert.deepEqual(r.attempts.map((a) => a.result), ['ok', 'ng']);
});

test('重複：同じ日時・同じ qid は、2回取り込んでも増えない', () => {
  const text = csv([row({ id: '1-1', result: '正解' }), row({ id: '1-2', result: '不正解' })]);
  const first = plan(text);
  const again = plan(text, { attempts: first.attempts, runs: first.runs });
  assert.equal(again.summary.imported, 0);
  assert.equal(again.summary.duplicates, 2);
  assert.equal(again.runs.length, 0);
  // 1つのファイルの中の重複も1回だけ
  const dup = plan(csv([row({ id: '1-1', result: '正解' }), row({ id: '1-1', result: '正解' })]));
  assert.deepEqual([dup.summary.imported, dup.summary.duplicates], [1, 1]);
  // 日時が違えば別の回
  const other = plan(csv([row({ id: '1-1', result: '正解', dt: '2026-12-02 21:30' })]), { attempts: first.attempts, runs: first.runs });
  assert.equal(other.summary.imported, 1);
  assert.equal(other.runs.length, 1);
});

test('練習の未回答は取り込まない。読めない行は理由つきで飛ばす', () => {
  const r = plan(
    csv([
      row({ mode: '練習', id: '1-1', result: '未回答' }),
      row({ id: '1-1', result: 'たぶん' }),
      row({ id: '1-1', result: '正解', dt: '2026-02-30 10:00' }),
      row({ set: '模試9', id: '9-1', result: '正解' }),
      row({ id: '1-99', result: '正解' }),
      row({ id: '1-3', result: '正解' }),
    ]),
  );
  assert.equal(r.summary.imported, 1);
  assert.deepEqual(
    r.summary.skipped.map((s) => s.line),
    [2, 3, 4, 5, 6],
  );
  const reasons = r.summary.skipped.map((s) => s.reason).join('\n');
  assert.match(reasons, /練習で未回答/);
  assert.match(reasons, /結果「たぶん」が読めません/);
  assert.match(reasons, /日時が読めません/);
  assert.match(reasons, /「模試9」の1問目が、取り込んだパックにありません/);
  assert.match(reasons, /「サンプル1」の99問目/);
});

test('「間違えた問題」の練習：問題番号（解いた順）ではなく、問題ID の番号を使う', () => {
  const r = plan(csv([row({ mode: '練習（間違えた問題）', n: 1, id: '1-8', result: '正解' })]));
  assert.equal(r.attempts[0].qid, 'sample:2-003');
  assert.equal(r.attempts[0].mode, 'practice');
  // 問題ID がないとき：ふつうの練習なら問題番号を使い、「間違えた問題」なら飛ばす
  assert.equal(plan(csv([row({ mode: '練習', n: 4, id: '', result: '正解' })])).attempts[0].qid, 'sample:1-004');
  assert.equal(plan(csv([row({ mode: '練習（間違えた問題）', n: 4, id: '', result: '正解' })])).summary.skipped.length, 1);
});

test('問題文がパックと違えば知らせる（取り込みはする）', () => {
  const r = plan(csv([row({ id: '1-1', result: '正解', text: '別の問題文' }), row({ id: '1-2', result: '正解', text: questions[1].q })]));
  assert.equal(r.summary.imported, 2);
  assert.equal(r.summary.warnings.length, 1);
  assert.match(r.summary.warnings[0], /2行目.*問題文が、パックと違います/);
});

test('同じ名前のセットが複数のパックにあるときは、パックを指定しないと決められない', () => {
  const other = questions.map((q) => ({ ...q, qid: q.qid.replace('sample:', 'other:'), packId: 'other' }));
  const text = csv([row({ id: '1-1', result: '正解' })]);
  const r = planCsvImport(text, { questions: [...questions, ...other] });
  assert.match(r.summary.skipped[0].reason, /複数のパック/);
  const r2 = planCsvImport(text, { questions: [...questions, ...other], packId: 'other' });
  assert.equal(r2.attempts[0].qid, 'other:1-001');
});

test('模試の結果 CSV でなければ取り込まない', () => {
  assert.equal(plan('a,b,c\r\n1,2,3\r\n').ok, false);
  assert.match(plan('').errors[0], /模試の結果 CSV ではありません/);
  assert.match(plan('模試,モード,日時,結果\r\n').errors[0], /問題ID/);
});

test('間隔反復の状態：保存してある履歴＋取り込む履歴を古い順にたどって作る（自信なしの正解は、あやふや）', () => {
  const r = plan(csv([row({ id: '1-1', result: '正解' }), row({ id: '1-2', result: '不正解' })]));
  const s = Object.fromEntries(r.srs.map((x) => [x.qid, x]));
  assert.deepEqual(s['sample:1-001'], { qid: 'sample:1-001', due: '2026-12-02', interval: 1, ease: 2.5, reps: 1, lapses: 0, last: '2026-12-01' });
  assert.deepEqual(s['sample:1-002'], { qid: 'sample:1-002', due: '2026-12-02', interval: 1, ease: 2.5, reps: 0, lapses: 1, last: '2026-12-01' });

  // 前に間違えていた問題を、今回正解：不正解（11/28）→ あやふや（12/1）
  const old = [{ qid: 'sample:1-001', ts: at(2026, 11, 28, 22), result: 'ng', conf: null }];
  const r2 = plan(csv([row({ id: '1-1', result: '正解' })]), { attempts: old });
  assert.deepEqual(r2.srs[0], { qid: 'sample:1-001', due: '2026-12-02', interval: 1, ease: 2.4, reps: 1, lapses: 1, last: '2026-12-01' });
  // 深夜（4時前）の模試は前の日として数える
  const r3 = plan(csv([row({ id: '1-1', result: '正解', dt: '2026-12-02 01:30' })]));
  assert.equal(r3.srs[0].last, '2026-12-01');
});

test('IndexedDB に取り込む：履歴・回・状態をまとめて書き、2回目は増えない', async () => {
  const db = await freshDb();
  await importPack(db, samplePackText());
  const text = csv([row({ id: '1-1', result: '正解' }), row({ id: '1-2', result: '不正解' }), row({ id: '1-6', result: '正解' })]);
  const r1 = await importCsv(db, text);
  assert.equal(r1.ok, true);
  assert.equal(r1.imported, 3);
  assert.equal((await db.getAll('attempts')).length, 3);
  assert.equal((await db.getAll('runs')).length, 1);
  assert.equal((await db.get('srs', 'sample:2-001')).due, '2026-12-02');
  const r2 = await importCsv(db, text);
  assert.deepEqual([r2.imported, r2.duplicates], [0, 3]);
  assert.equal((await db.getAll('attempts')).length, 3);
  assert.equal((await importCsv(db, 'x,y\r\n')).ok, false);
  db.close();
});
