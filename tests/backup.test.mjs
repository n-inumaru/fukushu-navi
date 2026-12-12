// バックアップ（js/backup.js）のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupFileName, buildBackup, parseBackup, restoreBackup, BACKUP_FORMAT } from '../js/backup.js';
import { importCsv } from '../js/csv-import.js';
import { importPack } from '../js/packs.js';
import { review } from '../js/srs.js';
import { at, freshDb, samplePackText } from './fixtures.mjs';

const state = (day) => review(null, { result: 'ok', conf: 'sure', day });

async function seeded() {
  const db = await freshDb();
  await importPack(db, samplePackText());
  await db.put('attempts', { qid: 'sample:1-001', ts: at(2026, 12, 1), mode: 'practice', result: 'ok', conf: 'sure', answer: [0], ms: 5000, runId: 'r1' });
  await db.put('attempts', { qid: 'sample:1-002', ts: at(2026, 12, 2), mode: 'mock', result: 'ng', conf: null, answer: [1], ms: null, runId: 'r2' });
  await db.put('srs', { qid: 'sample:1-001', ...state('2026-12-01') });
  await db.put('runs', { runId: 'r1', packId: 'sample', mode: 'practice', startedAt: 1, endedAt: 2, score: 1, total: 1 });
  return db;
}

test('ファイル名は端末の日付', () => {
  assert.equal(backupFileName(at(2026, 12, 3, 22, 0)), 'studynavi-backup-20261203.json');
});

test('書き出し：記録・予定・回・設定。連番 id と問題パックの本体は入れない', async () => {
  const db = await seeded();
  const b = await buildBackup(db, { settings: { dailyGoal: 30, dayStartHour: 3, theme: 'light', appName: 'x' }, appVersion: '0.5.0', now: 123 });
  assert.equal(b.format, BACKUP_FORMAT);
  assert.equal(b.attempts.length, 2);
  assert.ok(b.attempts.every((a) => !('id' in a)));
  assert.equal(b.srs.length, 1);
  assert.equal(b.runs.length, 1);
  assert.deepEqual(b.settings, { dailyGoal: 30, dayStartHour: 3 });
  assert.deepEqual(b.packs, [{ id: 'sample', title: b.packs[0].title, version: b.packs[0].version }]);
  assert.ok(!('questions' in b));
});

test('書き出して、空の端末に読み込むと、同じ記録になる（往復）', async () => {
  const from = await seeded();
  const text = JSON.stringify(await buildBackup(from));
  const to = await freshDb();
  await importPack(to, samplePackText());
  const parsed = parseBackup(text);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.dropped, { attempts: 0, srs: 0, runs: 0 });
  const r = await restoreBackup(to, parsed.backup);
  assert.deepEqual([r.attempts, r.srs, r.runs, r.orphans], [2, 1, 1, 0]);
  const strip = (list) => list.map(({ id, ...x }) => x);
  assert.deepEqual(strip(await to.getAll('attempts')), strip(await from.getAll('attempts')));
  assert.deepEqual(await to.getAll('srs'), await from.getAll('srs'));
  assert.deepEqual(await to.getAll('runs'), await from.getAll('runs'));
});

test('読み込みは「置き換え」：いまの記録は消える。パックがなければ orphans と missingPacks で知らせる', async () => {
  const from = await seeded();
  const backup = parseBackup(JSON.stringify(await buildBackup(from))).backup;
  const to = await freshDb();
  await to.put('attempts', { qid: 'old:1', ts: 1, mode: 'practice', result: 'ok', conf: null, answer: null, ms: null, runId: 'x' });
  await to.put('srs', { qid: 'old:1', ...state('2026-11-01') });
  const r = await restoreBackup(to, backup);
  assert.equal((await to.getAll('attempts')).length, 2, 'いまの記録は残らない');
  assert.equal((await to.getAll('srs')).some((s) => s.qid === 'old:1'), false);
  assert.equal(r.orphans, 2);
  assert.equal(r.missingPacks.length, 1);
});

test('壊れたファイル・別のファイル・新しすぎる版は読み込まない', () => {
  assert.equal(parseBackup('これはJSONではない').ok, false);
  assert.equal(parseBackup('{"format":"other"}').ok, false);
  assert.equal(parseBackup('[]').ok, false);
  assert.equal(parseBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 99, attempts: [], srs: [], runs: [] })).ok, false);
  assert.equal(parseBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 1, attempts: [], srs: [] })).ok, false);
});

test('壊れた行は落として数える。いまの記録はそのまま（落ちたら変えない）', async () => {
  const good = { qid: 'sample:1-001', ts: 5, mode: 'practice', result: 'ok', conf: null, answer: null, ms: null, runId: 'r' };
  const p = parseBackup(
    JSON.stringify({
      format: BACKUP_FORMAT,
      version: 1,
      attempts: [good, { ...good, result: '○' }, { ...good, ts: 'x' }, null, { ...good, id: 99 }],
      srs: [{ qid: 'a', due: 'x' }, { qid: 'sample:1-001', ...state('2026-12-01') }, { qid: 'sample:1-001', ...state('2026-12-01') }],
      runs: [{ runId: 'r' }, { runId: 'r' }, { nope: 1 }],
      settings: { dailyGoal: 9999, dayStartHour: 3 },
    }),
  );
  assert.ok(p.ok);
  assert.equal(p.backup.attempts.length, 2);
  assert.ok(p.backup.attempts.every((a) => !('id' in a)));
  assert.equal(p.backup.srs.length, 1);
  assert.equal(p.backup.runs.length, 1);
  assert.deepEqual(p.dropped, { attempts: 3, srs: 2, runs: 2 });
  assert.deepEqual(p.backup.settings, { dayStartHour: 3 }, '範囲外の目標は読まない');
});

test('CSV の取り込み後に書き出して読み込んでも、記録は同じ（source: csv を保つ）', async () => {
  const db = await freshDb();
  await importPack(db, samplePackText());
  const head = '模試,モード,日時,問題番号,問題ID,分野,小分類,形式,結果,あなたの回答,正解,見直し,問題文,コード,選択肢';
  const csv = `${head}\r\nサンプル1,本番（8:20）,2026-12-01 21:30,1,1-1,a,b,単一選択,正解,A,A,,,,\r\n`;
  assert.equal((await importCsv(db, csv)).imported, 1);
  const b = parseBackup(JSON.stringify(await buildBackup(db))).backup;
  const to = await freshDb();
  await restoreBackup(to, b);
  assert.equal((await to.getAll('attempts'))[0].source, 'csv');
  assert.equal((await to.getAll('runs'))[0].source, 'csv');
});

test('confAt（自信を選んだ時刻。設計書 24）：書き出しと読み込みで残る。数でない・0 以下は落とす', async () => {
  const from = await freshDb();
  await importPack(from, samplePackText());
  await from.put('attempts', { qid: 'sample:1-001', ts: at(2026, 12, 1), mode: 'practice', result: 'ok', conf: 'unsure', confAt: at(2026, 12, 1, 12, 5), answer: [0], ms: 5000, runId: 'r1' });
  await from.put('attempts', { qid: 'sample:1-002', ts: at(2026, 12, 2), mode: 'practice', result: 'ok', conf: 'sure', answer: [0], ms: 5000, runId: 'r1' });
  const text = JSON.stringify(await buildBackup(from));
  const parsed = parseBackup(text);
  assert.ok(parsed.ok);
  assert.equal(parsed.backup.attempts.find((a) => a.qid === 'sample:1-001').confAt, at(2026, 12, 1, 12, 5));
  assert.ok(!('confAt' in parsed.backup.attempts.find((a) => a.qid === 'sample:1-002')));
  const to = await freshDb();
  await importPack(to, samplePackText());
  await restoreBackup(to, parsed.backup);
  const row = (await to.getAll('attempts')).find((a) => a.qid === 'sample:1-001');
  assert.equal(row.conf, 'unsure');
  assert.equal(row.confAt, at(2026, 12, 1, 12, 5));
  // 壊れた confAt
  const bad = JSON.parse(text);
  bad.attempts[0].confAt = 'あした';
  bad.attempts[1].confAt = -5;
  const p2 = parseBackup(JSON.stringify(bad));
  assert.ok(p2.ok && p2.backup.attempts.every((a) => !('confAt' in a)));
});
