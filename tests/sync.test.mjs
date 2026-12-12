// 同期の合体の計算（js/sync.js）のテスト。実行：npm test
// 擬似の端末（メモリ上）と擬似のドライブ（Map：端末ID → ファイルの文字列）で、同期を何度か回して確かめる（すべて架空のデータ）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newDeviceId, isDeviceId, syncFileName, deviceIdOfFileName, pickDeviceFiles, syncDevices, cleanDeviceName,
  mergeTombstones, tombstoneJudge, mergeSettings, cleanSyncSettings,
  buildSyncFile, parseSyncFile, planSync, applySyncPlan,
  loadSyncState, saveSyncState, ensureDeviceId, addTombstone, touchSettings, localSyncSettings, SYNC_FORMAT, SYNC_VERSION, SYNC_STATE_KEY,
} from '../js/sync.js';
import { answer, replay } from '../js/srs.js';
import { studyDay } from '../js/dates.js';
import { importPack, deletePack } from '../js/packs.js';
import { at, freshDb, samplePackText } from './fixtures.mjs';

const ID_A = 'aaaaaaaa0001';
const ID_B = 'bbbbbbbb0002';
const ID_C = 'cccccccc0003';
const DAY = 24 * 60 * 60 * 1000;

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), map: m };
};

// ---------------------------------------------------------------- 擬似の端末

function device(id, name = id) {
  return {
    id, name, nextId: 1, attempts: [], runs: [], srs: new Map(), tombstones: [],
    settings: { dailyGoal: 20, dayStartHour: 4, updatedAt: { dailyGoal: 0, dayStartHour: 0 } },
  };
}

/** 画面で解いたのと同じ：記録を足し、srs は answer で1回ずつ進める */
function solve(dev, qid, result, ts, { conf = result === 'ok' ? 'sure' : null, runId = null, mode = 'practice' } = {}) {
  dev.attempts.push({ id: dev.nextId++, qid, ts, mode, result, conf, answer: null, ms: 1000, runId });
  dev.srs.set(qid, answer(dev.srs.get(qid) ?? null, { result, conf, day: studyDay(ts, dev.settings.dayStartHour) }));
}

/** 画面で自信を選び直したのと同じ：記録の conf・confAt を直し、srs はその問題の全部の記録から replay（quiz.js の setConf・practice.js の changeConf） */
function setConfOn(dev, qid, ts, conf, confAt) {
  dev.attempts = dev.attempts.map((a) => (a.qid === qid && a.ts === ts ? { ...a, conf, confAt } : a));
  dev.srs.set(qid, replay(dev.attempts.filter((a) => a.qid === qid), dev.settings.dayStartHour));
}

/** パックの削除（deletePack と同じく、そのパックの問題の記録・srs・回を消して、墓標を残す） */
function deleteLocalPack(dev, packId, qids, now) {
  const set = new Set(qids);
  dev.attempts = dev.attempts.filter((a) => !set.has(a.qid));
  for (const q of qids) dev.srs.delete(q);
  dev.runs = dev.runs.filter((r) => r.packId !== packId);
  dev.tombstones = mergeTombstones(dev.tombstones, [{ packId, at: now, qids }]);
}

const fileOf = (dev, now) =>
  JSON.stringify(buildSyncFile({ deviceId: dev.id, deviceName: dev.name, appVersion: '0.8.0', now, attempts: dev.attempts, runs: dev.runs, settings: dev.settings, tombstones: dev.tombstones }));

/** 同期1回（①一覧 → ②読む → ③合体 → ④⑤入れて srs を作り直す → ⑥自分のファイルを上書き） */
function sync(dev, drive, { now = at(2026, 12, 20), reverse = false } = {}) {
  let texts = [...drive.entries()].filter(([id]) => id !== dev.id).map(([, t]) => t);
  if (reverse) texts = texts.reverse();
  const remotes = texts.map(parseSyncFile).filter((r) => r.ok).map((r) => r.file);
  const plan = planSync({ selfId: dev.id, local: dev, remotes });
  const rm = new Set(plan.attempts.removeIds);
  dev.attempts = dev.attempts.filter((a) => !rm.has(a.id));
  for (const u of plan.attempts.update ?? []) dev.attempts = dev.attempts.map((a) => (a.id === u.id ? u : a));
  for (const a of plan.attempts.add) dev.attempts.push({ ...a, id: dev.nextId++ });
  const rmRuns = new Set(plan.runs.removeIds);
  dev.runs = dev.runs.filter((r) => !rmRuns.has(r.runId)).concat(plan.runs.add);
  for (const q of plan.srs.remove) dev.srs.delete(q);
  for (const { qid, ...s } of plan.srs.put) dev.srs.set(qid, s);
  dev.settings = plan.settings;
  dev.tombstones = plan.tombstones;
  drive.set(dev.id, fileOf(dev, now));
  return plan;
}

/** 端末の中身を比べられる形に（id・並び順を除く） */
const view = (dev) => ({
  attempts: dev.attempts.map(({ id, ...a }) => a).sort((x, y) => x.ts - y.ts || (x.qid < y.qid ? -1 : 1)),
  runs: [...dev.runs].sort((x, y) => (x.runId < y.runId ? -1 : 1)),
  srs: Object.fromEntries([...dev.srs].sort(([a], [b]) => (a < b ? -1 : 1))),
  settings: dev.settings,
});

/** srs が、記録の全部から replay したものと同じか */
function assertSrsIsReplay(dev) {
  const by = new Map();
  for (const a of dev.attempts) by.set(a.qid, [...(by.get(a.qid) ?? []), a]);
  assert.deepEqual([...dev.srs.keys()].sort(), [...by.keys()].sort(), `${dev.id}：srs のある問題＝記録のある問題`);
  for (const [qid, list] of by) assert.deepEqual(dev.srs.get(qid), replay(list, dev.settings.dayStartHour), `${dev.id}：${qid} の srs`);
}

/** 3台がそれぞれ解いた状態を作る（同じ問題を別々の端末で解く・同じ CSV を2台で取り込む、を含む） */
function threeDevices() {
  const A = device(ID_A, 'PC');
  const B = device(ID_B, 'Pixel 9');
  const C = device(ID_C, 'タブレット');
  solve(A, 'p:1', 'ok', at(2026, 12, 1, 21), { runId: 'rA1' });
  solve(A, 'p:2', 'ng', at(2026, 12, 1, 21, 5), { runId: 'rA1' });
  A.runs.push({ runId: 'rA1', packId: 'p', mode: 'practice', startedAt: at(2026, 12, 1, 21), endedAt: at(2026, 12, 1, 21, 6), score: 1, total: 2 });
  solve(B, 'p:1', 'ng', at(2026, 12, 4, 8)); // A が 12/1 に正解 → 12/4 に B で不正解
  solve(B, 'p:2', 'ok', at(2026, 12, 2, 7), { conf: 'unsure' });
  solve(B, 'p:3', 'ok', at(2026, 12, 2, 7, 3));
  solve(C, 'p:1', 'ok', at(2026, 12, 9, 22)); // さらに C で
  solve(C, 'p:2', 'ok', at(2026, 12, 3, 2)); // 区切り（午前4時）より前＝12/2 の分
  // 同じ CSV を A と C で取り込んだ（同じ qid + ts の記録）
  for (const dev of [A, C]) {
    solve(dev, 'p:4', 'ok', at(2026, 11, 30, 20), { conf: null, runId: 'csv:p:模試1:1', mode: 'mock' });
    dev.runs.push({ runId: 'csv:p:模試1:1', packId: 'p', mode: 'mock', startedAt: at(2026, 11, 30, 19), endedAt: at(2026, 11, 30, 20), score: 1, total: 1, source: 'csv' });
  }
  return [A, B, C];
}

// ---------------------------------------------------------------- 端末

test('端末ID：16進24文字・毎回ちがう。ファイル名と行き来できる', () => {
  const a = newDeviceId();
  const b = newDeviceId();
  assert.match(a, /^[0-9a-f]{24}$/);
  assert.notEqual(a, b);
  assert.ok(isDeviceId(a));
  assert.equal(syncFileName(a), `records-${a}.json`);
  assert.equal(deviceIdOfFileName(syncFileName(a)), a);
  assert.equal(deviceIdOfFileName('records-.json'), null);
  assert.equal(deviceIdOfFileName('other.json'), null);
  assert.equal(newDeviceId((arr) => arr.fill(255)), 'f'.repeat(24), '乱数は差し替えられる');
});

test('端末ID は初回に作って保存し、次からは同じものを使う', () => {
  const st = memStorage();
  const first = ensureDeviceId(st);
  assert.ok(isDeviceId(first.deviceId));
  assert.equal(ensureDeviceId(st).deviceId, first.deviceId);
  assert.equal(JSON.parse(st.map.get(SYNC_STATE_KEY)).deviceId, first.deviceId);
});

test('ドライブの一覧：端末ごとにいちばん新しいファイルを使い、同じ名前の残りは extras', () => {
  const r = pickDeviceFiles([
    { id: 'f1', name: syncFileName(ID_A), modifiedTime: '2026-12-06T10:00:00.000Z' },
    { id: 'f2', name: syncFileName(ID_A), modifiedTime: '2026-12-06T11:00:00.000Z' },
    { id: 'f3', name: syncFileName(ID_B), modifiedTime: '2026-12-05T11:00:00.000Z' },
    { id: 'f4', name: 'sync-lab-test.json', modifiedTime: '2026-12-06T12:00:00.000Z' },
    { id: 'f5', name: syncFileName(ID_A), modifiedTime: '2026-12-06T11:00:00.000Z' },
  ]);
  assert.deepEqual(r.files.map((f) => [f.deviceId, f.id]), [[ID_A, 'f5'], [ID_B, 'f3']], '同じ時刻なら id の大きい方');
  assert.deepEqual(r.extras.map((f) => f.id).sort(), ['f1', 'f2']);
});

test('同期している端末の一覧：自分が先頭、ほかは最終同期の新しい順。30日以上は stale', () => {
  const now = at(2026, 12, 31);
  const list = syncDevices(
    [
      { deviceId: ID_B, deviceName: '  Pixel   9 ', updatedAt: now - 2 * DAY },
      { deviceId: ID_C, deviceName: '', updatedAt: now - 30 * DAY },
      { deviceId: ID_A, deviceName: '自分の古いファイル', updatedAt: 1 },
    ],
    { selfId: ID_A, selfName: 'PC', lastSyncAt: now - 60000, now },
  );
  assert.deepEqual(list.map((d) => [d.deviceId, d.name, d.self, d.stale]), [
    [ID_A, 'PC', true, false],
    [ID_B, 'Pixel 9', false, false],
    [ID_C, '', false, true],
  ]);
  assert.equal(cleanDeviceName('x'.repeat(50)).length, 30);
});

// ---------------------------------------------------------------- 自分のファイル・検証

test('自分のファイル：attempts（連番 id なし）・runs・設定（更新時刻つき）・墓標。srs は入れない', () => {
  const [A] = threeDevices();
  A.tombstones = [{ packId: 'old', at: 5, qids: ['old:2', 'old:1', 'old:1'] }];
  const f = buildSyncFile({ deviceId: A.id, deviceName: ' PC ', appVersion: '0.8.0', now: 99, attempts: A.attempts, runs: A.runs, settings: A.settings, tombstones: A.tombstones });
  assert.equal(f.format, SYNC_FORMAT);
  assert.equal(f.version, SYNC_VERSION);
  assert.deepEqual([f.deviceId, f.deviceName, f.updatedAt, f.appVersion], [ID_A, 'PC', 99, '0.8.0']);
  assert.equal(f.attempts.length, 3);
  assert.ok(f.attempts.every((a) => !('id' in a)));
  assert.ok(!('srs' in f));
  assert.deepEqual(f.settings, { dailyGoal: 20, dayStartHour: 4, updatedAt: { dailyGoal: 0, dayStartHour: 0 } });
  assert.deepEqual(f.tombstones, [{ packId: 'old', at: 5, qids: ['old:1', 'old:2'] }]);
  assert.ok(A.attempts.every((a) => 'id' in a), '元の記録は変えない');
  assert.throws(() => buildSyncFile({ deviceId: 'x', attempts: [], runs: [], settings: {} }), RangeError);
});

test('ほかの端末のファイル：往復で同じ中身。壊れた行は落として数える', () => {
  const [A] = threeDevices();
  const good = JSON.parse(fileOf(A, 100));
  const r0 = parseSyncFile(JSON.stringify(good));
  assert.ok(r0.ok);
  assert.deepEqual(r0.dropped, { attempts: 0, runs: 0, tombstones: 0 });
  assert.deepEqual(r0.file.attempts, good.attempts);
  assert.equal(parseSyncFile(`﻿${JSON.stringify(good)}`).ok, true, '先頭の BOM は外す');

  good.attempts.push({ qid: '', ts: 1, result: 'ok' }, { qid: 'p:9', ts: 'x', result: 'ok' }, { qid: 'p:9', ts: 1, result: 'maybe' }, null, { ...good.attempts[0] });
  good.runs.push({ runId: '' }, 'x', { ...good.runs[0] });
  good.tombstones = [{ packId: 'ok-pack', at: 3, qids: ['ok-pack:1', 7] }, { packId: 'BAD ID', at: 1 }, { packId: 'p', at: -1 }];
  good.settings = { dailyGoal: 9999, dayStartHour: 3, updatedAt: { dayStartHour: 50 } };
  const r = parseSyncFile(good);
  assert.ok(r.ok);
  assert.deepEqual(r.dropped, { attempts: 5, runs: 3, tombstones: 2 }, '同じ qid + ts・runId の重複も落とす');
  assert.equal(r.file.attempts.length, 3);
  assert.deepEqual(r.file.tombstones, [{ packId: 'ok-pack', at: 3, qids: ['ok-pack:1'] }]);
  assert.deepEqual(r.file.settings, { dayStartHour: 3, updatedAt: { dayStartHour: 50 } }, 'おかしな目標は落とす（ほかの端末の値で上書きしない）');
});

test('形式不明・新しすぎる版・壊れたファイルは読まない（理由つき）', () => {
  const [A] = threeDevices();
  const good = JSON.parse(fileOf(A, 100));
  const reason = (x) => parseSyncFile(x).reason;
  assert.equal(reason('{ not json'), 'json');
  assert.equal(reason(JSON.stringify({ ...good, format: 'study-navi-backup' })), 'format');
  assert.equal(reason('[]'), 'format');
  assert.equal(reason({ ...good, version: 0 }), 'version');
  assert.equal(reason({ ...good, version: SYNC_VERSION + 1 }), 'newer');
  assert.match(parseSyncFile({ ...good, version: SYNC_VERSION + 1 }).errors[0], /新しい版/);
  assert.equal(reason({ ...good, deviceId: '../x' }), 'device');
  assert.equal(reason({ ...good, attempts: {} }), 'body');
});

test('読めないファイルがあっても、ほかのファイルで同期でき、自分の記録は壊れない', () => {
  const [A, B] = threeDevices();
  const drive = new Map([[ID_B, fileOf(B, 1)], ['broken', '{"format":"study-navi-sync","version":99}']]);
  const before = view(A);
  const plan = sync(A, drive);
  assert.equal(plan.summary.files, 1);
  assert.equal(plan.summary.addedAttempts, 3);
  for (const a of before.attempts) assert.ok(view(A).attempts.some((x) => JSON.stringify(x) === JSON.stringify(a)), '前からある記録は残る');
});

// ---------------------------------------------------------------- 和集合

test('2台：互いの記録が入り、重複しない（同じ CSV を両方で取り込んでも1件）', () => {
  const [A, , C] = threeDevices();
  const drive = new Map();
  sync(A, drive);
  const plan = sync(C, drive);
  assert.equal(plan.summary.addedAttempts, 2, 'A の p:1・p:2 だけ。p:4 は C にもある');
  assert.deepEqual(plan.runs.add.map((r) => r.runId), ['rA1']);
  sync(A, drive);
  assert.deepEqual(view(A).attempts, view(C).attempts);
  assert.equal(view(A).attempts.filter((a) => a.qid === 'p:4').length, 1);
  assert.deepEqual(view(A).runs, view(C).runs);
  // もう1回同期しても増えない
  const again = sync(C, drive);
  assert.equal(again.changed, false);
  assert.equal(again.summary.addedAttempts, 0);
});

test('3台：同期の順序に依らず同じ結果（A→B→C と C→A→B）。srs は記録の全部から replay したもの', () => {
  const finalOf = (order) => {
    const devs = threeDevices();
    const by = Object.fromEntries(devs.map((d) => [d.id, d]));
    const drive = new Map();
    for (let round = 0; round < 2; round += 1) for (const id of order) sync(by[id], drive);
    return devs;
  };
  const x = finalOf([ID_A, ID_B, ID_C]);
  const y = finalOf([ID_C, ID_A, ID_B]);
  for (const devs of [x, y]) {
    for (const d of devs) assertSrsIsReplay(d);
    assert.deepEqual(view(devs[1]), view(devs[0]));
    assert.deepEqual(view(devs[2]), view(devs[0]));
  }
  assert.deepEqual(view(x[0]), view(y[0]));
  assert.equal(view(x[0]).attempts.length, 8);
  assert.equal(view(x[0]).runs.length, 2);
});

test('同じ問題を両端末で別々に解いた履歴から、両方で同じ srs ができる', () => {
  const [A, B] = threeDevices();
  const aBefore = A.srs.get('p:1');
  const drive = new Map();
  sync(A, drive);
  sync(B, drive);
  sync(A, drive);
  const expected = replay(
    [
      { qid: 'p:1', ts: at(2026, 12, 1, 21), result: 'ok', conf: 'sure' },
      { qid: 'p:1', ts: at(2026, 12, 4, 8), result: 'ng', conf: null },
    ],
    4,
  );
  assert.deepEqual(A.srs.get('p:1'), expected);
  assert.deepEqual(B.srs.get('p:1'), expected);
  assert.notDeepEqual(aBefore, expected, 'A だけの状態（正解のまま）とは違う＝B の不正解が効いた');
  assert.equal(expected.reps, 0);
});

test('合体の計画は、ほかの端末のファイルを並べる順に依らない', () => {
  const [A, B, C] = threeDevices();
  C.tombstones = [{ packId: 'gone', at: 50, qids: ['gone:1'] }];
  const files = [B, C].map((d) => parseSyncFile(fileOf(d, 1)).file);
  const p1 = planSync({ selfId: A.id, local: A, remotes: files });
  const p2 = planSync({ selfId: A.id, local: A, remotes: [...files].reverse() });
  assert.deepEqual(p1, p2);
});

test('自分の端末ID のファイルは合体に使わない（バックアップで置き換えた記録が、そのまま自分のファイルになる）', () => {
  const [A] = threeDevices();
  const old = parseSyncFile(fileOf(A, 1)).file;
  A.attempts = [];
  A.srs.clear();
  const plan = planSync({ selfId: A.id, local: A, remotes: [old] });
  assert.equal(plan.summary.files, 0);
  assert.equal(plan.attempts.add.length, 0);
});

// ---------------------------------------------------------------- 墓標

test('墓標：削除した記録は、ほかの端末からも消え、同期で生き返らない', () => {
  const [A, B] = threeDevices();
  const drive = new Map();
  sync(A, drive);
  sync(B, drive);
  sync(A, drive); // ここで A・B とも p:1〜p:3 の記録を持つ
  const T = at(2026, 12, 10);
  deleteLocalPack(A, 'p', ['p:1', 'p:2', 'p:3', 'p:4'], T);
  assert.equal(A.attempts.length, 0);
  sync(A, drive);
  assert.equal(A.attempts.length, 0, 'B のファイルにまだある記録を、A に戻さない');
  const planB = sync(B, drive);
  assert.equal(planB.summary.removedAttempts, 6, 'B の手元の記録も消える（自分の3件＋A から来た3件）');
  assert.equal(B.attempts.length, 0);
  assert.equal(B.srs.size, 0, 'srs も消える');
  assert.equal(B.runs.length, 0, '回も消える');
  sync(A, drive);
  sync(B, drive);
  assert.equal(A.attempts.length + B.attempts.length, 0, '何度同期しても生き返らない');
});

test('墓標：取り込み直してから解いた記録・削除のあとにほかの端末で解いた記録は有効', () => {
  const [A, B, C] = threeDevices();
  const drive = new Map();
  for (const d of [A, B, C, A, B]) sync(d, drive);
  const T = at(2026, 12, 10);
  deleteLocalPack(A, 'p', ['p:1', 'p:2', 'p:3', 'p:4'], T);
  solve(A, 'p:1', 'ok', T + DAY); // 取り込み直して解いた
  solve(B, 'p:2', 'ng', T + 2 * DAY); // B はパックを消していないので、削除のあとにも解く
  solve(C, 'p:9', 'ok', T - DAY, { conf: null }); // C が削除より前に解いた（まだ同期していない）記録
  for (const d of [A, B, C, A, B, C]) sync(d, drive);
  for (const d of [A, B, C]) {
    assert.deepEqual(
      view(d).attempts.map((a) => [a.qid, a.ts]),
      [
        ['p:1', T + DAY],
        ['p:2', T + 2 * DAY],
      ],
      `${d.id}：削除より後の記録だけ（p:9 は qids になくても「p:」で始まるので消える）`,
    );
    assertSrsIsReplay(d);
    assert.deepEqual(d.tombstones.map((t) => t.packId), ['p'], '墓標は全部の端末に広まる');
  }
});

test('墓標の判定：同じ packId はいちばん新しい時刻。ほかのパックの問題・回には効かない', () => {
  const ts = mergeTombstones([{ packId: 'p', at: 10, qids: ['p:1'] }], [{ packId: 'p', at: 20, qids: ['p:2'] }, { packId: 'q', at: 5 }]);
  assert.deepEqual(ts, [
    { packId: 'p', at: 20, qids: ['p:1', 'p:2'] },
    { packId: 'q', at: 5, qids: [] },
  ]);
  const j = tombstoneJudge(ts);
  assert.equal(j.dead({ qid: 'p:7', ts: 19 }), true);
  assert.equal(j.dead({ qid: 'p:7', ts: 20 }), false, '時刻ちょうどは有効');
  assert.equal(j.dead({ qid: 'pp:1', ts: 1 }), false, '「pp:」は「p:」のパックではない');
  assert.equal(j.dead({ qid: 'r:1', ts: 1 }), false);
  assert.equal(j.deadRun({ runId: 'x', packId: 'p', endedAt: 19 }), true);
  assert.equal(j.deadRun({ runId: 'x', packId: 'p', startedAt: 10, endedAt: 21 }), false);
  assert.equal(j.deadRun({ runId: 'x', packId: 'r', endedAt: 1 }), false);
});

test('deletePack：tombstone を頼んだときだけ、返り値に墓標（消したパックの全部の qid と時刻）', async () => {
  const db = await freshDb();
  await importPack(db, samplePackText());
  const r = await deletePack(db, 'sample', { tombstone: true, now: 1234 });
  assert.deepEqual([r.questions, r.attempts, r.runs], [10, 0, 0]);
  assert.equal(r.tombstone.packId, 'sample');
  assert.equal(r.tombstone.at, 1234);
  assert.equal(r.tombstone.qids.length, 10);
  assert.ok(r.tombstone.qids.every((q) => q.startsWith('sample:')));
  await importPack(db, samplePackText());
  assert.ok(!('tombstone' in (await deletePack(db, 'sample'))), '頼まなければ今までどおり');
  db.close();
});

test('墓標を残すのは、同期がオンのときだけ（はじめてオンにしたとき、両端末の記録はどちらも消えない）', () => {
  const st = memStorage();
  const t = { packId: 'p', at: 10, qids: ['p:1'] };
  assert.deepEqual(addTombstone(t, st).tombstones, []);
  saveSyncState({ enabled: true }, st);
  assert.deepEqual(addTombstone(t, st).tombstones, [t]);
  assert.deepEqual(addTombstone({ packId: 'p', at: 30, qids: ['p:2'] }, st).tombstones, [{ packId: 'p', at: 30, qids: ['p:1', 'p:2'] }]);
  assert.deepEqual(loadSyncState(st).tombstones, [{ packId: 'p', at: 30, qids: ['p:1', 'p:2'] }]);
});

// ---------------------------------------------------------------- 設定

test('設定は項目ごとに新しい方が勝つ。一度も変えていない（時刻 0）値は負ける', () => {
  const pc = { dailyGoal: 30, dayStartHour: 4, updatedAt: { dailyGoal: 100, dayStartHour: 0 } };
  const pixel = { dailyGoal: 20, dayStartHour: 2, updatedAt: { dailyGoal: 50, dayStartHour: 70 } };
  const m = mergeSettings(pc, [pixel]);
  assert.deepEqual(m, { dailyGoal: 30, dayStartHour: 2, updatedAt: { dailyGoal: 100, dayStartHour: 70 } });
  assert.deepEqual(mergeSettings(pixel, [pc]), m, 'どちらの端末で合体しても同じ');
  const tieA = { dailyGoal: 15, dayStartHour: 4, updatedAt: { dailyGoal: 9, dayStartHour: 0 } };
  const tieB = { dailyGoal: 40, dayStartHour: 4, updatedAt: { dailyGoal: 9, dayStartHour: 0 } };
  assert.equal(mergeSettings(tieA, [tieB]).dailyGoal, mergeSettings(tieB, [tieA]).dailyGoal, '同じ時刻でも、どちらの端末でも同じ値');
  assert.deepEqual(cleanSyncSettings({ dailyGoal: 0, dayStartHour: 99 }), { dayStartHour: 4, updatedAt: { dayStartHour: 0 } });
});

test('設定の同期：PC で目標を、Pixel で区切りを変えると、両方に両方が入る', () => {
  const A = device(ID_A);
  const B = device(ID_B);
  A.settings = { dailyGoal: 40, dayStartHour: 4, updatedAt: { dailyGoal: 1000, dayStartHour: 0 } };
  B.settings = { dailyGoal: 20, dayStartHour: 3, updatedAt: { dailyGoal: 0, dayStartHour: 2000 } };
  const drive = new Map();
  sync(A, drive);
  const p = sync(B, drive);
  assert.equal(p.settingsChanged, true);
  sync(A, drive);
  assert.deepEqual(A.settings, B.settings);
  assert.deepEqual([A.settings.dailyGoal, A.settings.dayStartHour], [40, 3]);
});

test('同期の状態（localStorage）：おかしな値は初期値。設定を変えた時刻を記録できる', () => {
  const st = memStorage();
  st.setItem(SYNC_STATE_KEY, '{"enabled":"yes","deviceId":"Bad","deviceName":5,"lastSyncAt":"x","token":"secret"}');
  const s = loadSyncState(st);
  assert.deepEqual(s, { enabled: false, deviceId: null, deviceName: '', lastSyncAt: null, settingsUpdatedAt: { dailyGoal: 0, dayStartHour: 0 }, tombstones: [], accountHint: null, lastResult: null, devices: [] });
  assert.ok(!('token' in s), '知らない項目（トークンなど）は残さない');
  // アカウントのヒントはメールの形だけ。前回の結果・端末の一覧もそろえる（フェーズC）
  st.setItem(SYNC_STATE_KEY, JSON.stringify({
    accountHint: 'test@example.com', lastResult: { at: 5, code: 'ok', added: 3, junk: 1 },
    devices: [{ deviceId: ID_B, name: ' スマホ ', lastSyncAt: 9 }, { deviceId: ID_B, name: 'dup' }, { deviceId: 'Bad' }],
  }));
  const h = loadSyncState(st);
  assert.equal(h.accountHint, 'test@example.com');
  assert.deepEqual(h.lastResult, { at: 5, code: 'ok', added: 3, removed: 0, files: 0, skipped: 0, packsIn: 0, packsGone: 0, mocksIn: 0 });
  assert.deepEqual(h.devices, [{ deviceId: ID_B, name: 'スマホ', lastSyncAt: 9, unreadable: false }]);
  st.setItem(SYNC_STATE_KEY, JSON.stringify({ accountHint: 'not an email', lastResult: { at: 5, code: 'weird' } }));
  assert.equal(loadSyncState(st).accountHint, null);
  assert.equal(loadSyncState(st).lastResult, null);
  st.setItem(SYNC_STATE_KEY, '{ broken');
  assert.equal(loadSyncState(st).enabled, false);
  touchSettings(['dailyGoal', 'theme'], { now: 777, storage: st });
  const s2 = loadSyncState(st);
  assert.deepEqual(s2.settingsUpdatedAt, { dailyGoal: 777, dayStartHour: 0 });
  assert.deepEqual(localSyncSettings({ dailyGoal: 25, dayStartHour: 4, theme: 'dark' }, s2), { dailyGoal: 25, dayStartHour: 4, updatedAt: { dailyGoal: 777, dayStartHour: 0 } });
});

// ---------------------------------------------------------------- IndexedDB で通す

test('IndexedDB の2台で：解いた記録が合体し、同じ srs になる。削除はもう一方にも効く', async () => {
  const dbs = { [ID_A]: await freshDb(), [ID_B]: await freshDb() };
  for (const db of Object.values(dbs)) await importPack(db, samplePackText());
  const drive = new Map();
  const settings = { dailyGoal: 20, dayStartHour: 4, updatedAt: { dailyGoal: 0, dayStartHour: 0 } };
  const tombs = { [ID_A]: [], [ID_B]: [] };
  // 画面で解いたときと同じく、記録と srs を書く
  const put = async (db, qid, result, ts, conf = null) => {
    await db.put('attempts', { qid, ts, mode: 'practice', result, conf, answer: null, ms: 1, runId: null });
    const prev = await db.get('srs', qid);
    const { qid: _q, ...state } = prev ?? {};
    await db.put('srs', { qid, ...answer(prev ? state : null, { result, conf, day: studyDay(ts, 4) }) });
  };
  await put(dbs[ID_A], 'sample:1-001', 'ok', at(2026, 12, 1), 'sure');
  await put(dbs[ID_B], 'sample:1-001', 'ng', at(2026, 12, 5));
  await put(dbs[ID_B], 'sample:1-002', 'ok', at(2026, 12, 5), 'sure');

  async function syncDb(id) {
    const db = dbs[id];
    const [attempts, runs] = await Promise.all([db.getAll('attempts'), db.getAll('runs')]);
    const remotes = [...drive].filter(([k]) => k !== id).map(([, t]) => parseSyncFile(t)).filter((r) => r.ok).map((r) => r.file);
    const plan = planSync({ selfId: id, local: { attempts, runs, settings, tombstones: tombs[id] }, remotes });
    await applySyncPlan(db, plan);
    tombs[id] = plan.tombstones;
    const [a2, r2] = await Promise.all([db.getAll('attempts'), db.getAll('runs')]);
    drive.set(id, JSON.stringify(buildSyncFile({ deviceId: id, attempts: a2, runs: r2, settings: plan.settings, tombstones: tombs[id], now: 1 })));
    return plan;
  }
  await syncDb(ID_A);
  await syncDb(ID_B);
  await syncDb(ID_A);
  const strip = async (db) => (await db.getAll('attempts')).map(({ id, ...a }) => a).sort((x, y) => x.ts - y.ts || (x.qid < y.qid ? -1 : 1));
  assert.deepEqual(await strip(dbs[ID_A]), await strip(dbs[ID_B]));
  assert.equal((await strip(dbs[ID_A])).length, 3);
  assert.deepEqual(await dbs[ID_A].getAll('srs'), await dbs[ID_B].getAll('srs'));
  assert.equal((await dbs[ID_A].get('srs', 'sample:1-001')).reps, 0, 'B の不正解が A の srs にも効く');

  // A でパックを削除 → B の記録も消える。B のパック（問題）は残る
  const del = await deletePack(dbs[ID_A], 'sample', { tombstone: true, now: at(2026, 12, 6) });
  tombs[ID_A] = mergeTombstones(tombs[ID_A], [del.tombstone]);
  await syncDb(ID_A);
  const pb = await syncDb(ID_B);
  assert.equal(pb.summary.removedAttempts, 3);
  assert.equal(await dbs[ID_B].count('attempts'), 0);
  assert.equal(await dbs[ID_B].count('srs'), 0);
  assert.equal(await dbs[ID_B].count('questions'), 10, '合体の計画（planSync）は問題を消さない（パックはパックの同期＝pack-sync.test.mjs）');
  await syncDb(ID_A);
  assert.equal(await dbs[ID_A].count('attempts'), 0, '生き返らない');
  for (const db of Object.values(dbs)) db.close();
});

// ---------------------------------------------------------------- 自信の切り替え（設計書 24）

const T1 = at(2026, 12, 5, 21);

/** 2台が同じ正解の記録（qid＋ts が同じ）を持ち、片方で自信を選び直した状態 */
function twoWithSameAttempt() {
  const A = device(ID_A, 'PC');
  const B = device(ID_B, 'Pixel 9');
  for (const d of [A, B]) solve(d, 'p:1', 'ok', T1, { conf: 'sure', runId: 'r1' });
  return [A, B];
}

test('自信の切り替え：confAt の新しい方の conf が、もう一方の端末にも入り、srs も作り直される', () => {
  const [A, B] = twoWithSameAttempt();
  const drive = new Map();
  sync(A, drive);
  sync(B, drive);
  const sure = A.srs.get('p:1');
  setConfOn(A, 'p:1', T1, 'unsure', T1 + 1000); // A で あやふや に切り替え
  assert.notDeepEqual(A.srs.get('p:1'), sure, '自信ありとあやふやでは、次に出る日が違う');
  sync(A, drive);
  const plan = sync(B, drive);
  assert.equal(plan.summary.updatedAttempts, 1);
  assert.equal(plan.summary.addedAttempts, 0);
  assert.equal(plan.changed, true);
  assert.deepEqual(plan.srs.put.map((s) => s.qid), ['p:1']);
  const b = B.attempts.find((a) => a.qid === 'p:1');
  assert.equal(b.conf, 'unsure');
  assert.equal(b.confAt, T1 + 1000);
  assertSrsIsReplay(B);
  assert.deepEqual(view(A), view(B));
  // もう1回同期しても変わらない
  assert.equal(sync(B, drive).changed, false);
  assert.equal(sync(A, drive).changed, false);
});

test('自信の切り替え：両方向（あやふや→自信あり も）・古い方（confAt が小さい）は負ける', () => {
  const [A, B] = twoWithSameAttempt();
  setConfOn(A, 'p:1', T1, 'unsure', T1 + 1000);
  setConfOn(B, 'p:1', T1, 'sure', T1 + 5000); // B のほうが新しい
  const drive = new Map();
  sync(A, drive);
  sync(B, drive);
  sync(A, drive);
  for (const d of [A, B]) {
    assert.equal(d.attempts[0].conf, 'sure');
    assert.equal(d.attempts[0].confAt, T1 + 5000);
    assertSrsIsReplay(d);
  }
  assert.deepEqual(view(A), view(B));
});

test('自信の切り替え：どの順で同期しても同じ結果（3台。時刻が同じで自信が違っても、どの端末でも同じ）', () => {
  const run = (order, tie) => {
    const devs = [device(ID_A), device(ID_B), device(ID_C)];
    for (const d of devs) solve(d, 'p:1', 'ok', T1, { conf: null }); // 自信を選ぶ前の記録
    setConfOn(devs[0], 'p:1', T1, 'sure', T1 + 100);
    setConfOn(devs[1], 'p:1', T1, 'unsure', tie ? T1 + 100 : T1 + 200);
    // C は選んでいない
    const by = Object.fromEntries(devs.map((d) => [d.id, d]));
    const drive = new Map();
    for (let round = 0; round < 3; round += 1) for (const id of order) sync(by[id], drive);
    return devs;
  };
  for (const tie of [false, true]) {
    const x = run([ID_A, ID_B, ID_C], tie);
    const y = run([ID_C, ID_B, ID_A], tie);
    for (const devs of [x, y]) {
      assert.deepEqual(view(devs[1]), view(devs[0]));
      assert.deepEqual(view(devs[2]), view(devs[0]));
      for (const d of devs) assertSrsIsReplay(d);
    }
    assert.deepEqual(view(x[0]), view(y[0]));
    assert.equal(x[0].attempts[0].conf, 'unsure', tie ? '同じ時刻なら文字の大きい方（unsure）' : '新しい方（B の unsure）');
  }
  // 時刻が B のほうが古いとき：A の sure が勝つ
  const devs = [device(ID_A), device(ID_B)];
  for (const d of devs) solve(d, 'p:1', 'ok', T1, { conf: null });
  setConfOn(devs[0], 'p:1', T1, 'sure', T1 + 300);
  setConfOn(devs[1], 'p:1', T1, 'unsure', T1 + 200);
  const drive = new Map();
  sync(devs[0], drive);
  sync(devs[1], drive);
  sync(devs[0], drive);
  assert.equal(devs[0].attempts[0].conf, 'sure');
  assert.equal(devs[1].attempts[0].conf, 'sure');
});

test('自信の切り替え：計画は、ほかの端末のファイルを並べる順に依らない（自信が複数の端末で違うとき）', () => {
  const devs = [device(ID_A), device(ID_B), device(ID_C)];
  for (const d of devs) solve(d, 'p:1', 'ok', T1, { conf: null });
  setConfOn(devs[1], 'p:1', T1, 'sure', T1 + 100);
  setConfOn(devs[2], 'p:1', T1, 'unsure', T1 + 200);
  const files = [devs[1], devs[2]].map((d) => parseSyncFile(fileOf(d, 1)).file);
  const p1 = planSync({ selfId: ID_A, local: devs[0], remotes: files });
  const p2 = planSync({ selfId: ID_A, local: devs[0], remotes: [...files].reverse() });
  assert.deepEqual(p1, p2);
  assert.equal(p1.attempts.update[0].conf, 'unsure');
});

test('自信の切り替え：confAt のない古い記録（古い版の端末・模試・CSV）とは、いまある方が勝つ。confAt のある方が、ない方に勝つ', () => {
  const [A, B] = twoWithSameAttempt();
  // 両方 confAt なしで自信が違う（古い版の端末で選んだ）：どちらも動かない
  B.attempts[0] = { ...B.attempts[0], conf: 'unsure' };
  const drive = new Map();
  sync(A, drive);
  const plan = sync(B, drive);
  assert.equal(plan.summary.updatedAttempts, 0);
  assert.equal(B.attempts[0].conf, 'unsure');
  const planA = sync(A, drive);
  assert.equal(planA.summary.updatedAttempts, 0);
  assert.equal(A.attempts[0].conf, 'sure');
  // A が切り替えた（confAt あり）→ confAt のない B の記録に勝つ
  setConfOn(A, 'p:1', T1, 'unsure', T1 + 10);
  setConfOn(A, 'p:1', T1, 'sure', T1 + 20);
  sync(A, drive);
  sync(B, drive);
  assert.equal(B.attempts[0].conf, 'sure');
  assert.equal(B.attempts[0].confAt, T1 + 20);
});

test('自信の切り替え：まだ選んでいない記録（conf なし）に、ほかの端末で選んだ自信が入る。誤答・壊れた自信は入らない', () => {
  const A = device(ID_A);
  const B = device(ID_B);
  solve(A, 'p:1', 'ok', T1, { conf: null });
  solve(B, 'p:1', 'ok', T1, { conf: null });
  setConfOn(B, 'p:1', T1, 'sure', T1 + 50); // 初めて選んだときも confAt が入る
  solve(A, 'p:2', 'ng', T1 + 1);
  solve(B, 'p:2', 'ng', T1 + 1);
  B.attempts[1] = { ...B.attempts[1], conf: 'sure', confAt: T1 + 99 }; // 誤答に自信がついた壊れた記録
  solve(A, 'p:3', 'ok', T1 + 2, { conf: 'unsure' });
  solve(B, 'p:3', 'ok', T1 + 2, { conf: 'unsure' });
  B.attempts[2] = { ...B.attempts[2], conf: 'どちらでもない', confAt: T1 + 99 };
  const drive = new Map();
  sync(B, drive);
  const plan = sync(A, drive);
  assert.equal(plan.summary.updatedAttempts, 1);
  assert.equal(A.attempts.find((a) => a.qid === 'p:1').conf, 'sure');
  assert.equal(A.attempts.find((a) => a.qid === 'p:2').conf, null);
  assert.equal(A.attempts.find((a) => a.qid === 'p:3').conf, 'unsure');
});

test('自信の切り替え：自分の端末にまだない記録は、いちばん新しい自信つきで入る。墓標で消える記録は更新しない', () => {
  const A = device(ID_A);
  const B = device(ID_B);
  const C = device(ID_C);
  for (const d of [B, C]) solve(d, 'p:1', 'ok', T1, { conf: null });
  setConfOn(B, 'p:1', T1, 'sure', T1 + 10);
  setConfOn(C, 'p:1', T1, 'unsure', T1 + 20);
  const drive = new Map();
  sync(B, drive);
  sync(C, drive);
  const plan = sync(A, drive);
  assert.equal(plan.summary.addedAttempts, 1);
  assert.equal(A.attempts[0].conf, 'unsure');
  assert.equal(A.attempts[0].confAt, T1 + 20);
  assertSrsIsReplay(A);
  // 墓標：消えるはずの記録は、自信が新しくても更新されない（消える）
  const D = device('dddddddd0004');
  solve(D, 'p:1', 'ok', T1, { conf: 'sure' });
  D.tombstones = [{ packId: 'p', at: T1 + 1, qids: ['p:1'] }];
  const gone = planSync({ selfId: D.id, local: D, remotes: [parseSyncFile(fileOf(C, 1)).file] });
  assert.equal(gone.attempts.update.length, 0);
  assert.equal(gone.attempts.removeIds.length, 1);
});

test('自信の切り替え：同期の往復（ファイルに confAt が残る）。IndexedDB に書いて、srs も変わる', async () => {
  const [A, B] = twoWithSameAttempt();
  setConfOn(A, 'p:1', T1, 'unsure', T1 + 1000);
  const parsed = parseSyncFile(fileOf(A, 1));
  assert.equal(parsed.file.attempts[0].confAt, T1 + 1000);
  // IndexedDB の端末 B
  const db = await freshDb();
  for (const { id, ...a } of B.attempts) await db.put('attempts', a);
  await db.put('srs', { qid: 'p:1', ...B.srs.get('p:1') });
  const local = { attempts: await db.getAll('attempts'), runs: [], settings: B.settings, tombstones: [] };
  const plan = planSync({ selfId: ID_B, local, remotes: [parsed.file] });
  await applySyncPlan(db, plan);
  const [row] = await db.getAll('attempts');
  assert.equal(row.conf, 'unsure');
  assert.equal(row.confAt, T1 + 1000);
  assert.equal((await db.getAll('attempts')).length, 1, '記録は増えない（同じ id を書き直す）');
  const { qid, ...state } = await db.get('srs', 'p:1');
  assert.deepEqual(state, A.srs.get('p:1'));
});
