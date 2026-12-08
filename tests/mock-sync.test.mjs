// 模試の途中保存の同期（js/mock-sync.js・設計書 22）のテスト。実行：npm test
// 本物の Google にはつながない（偽物のドライブ）。データはすべて架空（サンプルパック）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePack, packToRecords } from '../js/packs.js';
import { edited, loadAllProgress, MOCK_KEY, newProgress, progressKey, sanitizeProgress, saveProgress } from '../js/mock.js';
import {
  addGone, cleanGone, cleanMockSync, GONE_KEEP_MS, GONE_MAX, loadGone, MOCK_GONE_KEY, mockSyncPayload, newerProgress, planMockSync, syncMockProgress,
} from '../js/mock-sync.js';
import { buildSyncFile, parseSyncFile, saveSyncState } from '../js/sync.js';
import { syncOnce } from '../js/sync-run.js';
import { createDrive } from '../js/drive.js';
import { loadSettings, saveSettings } from '../js/settings.js';
import { importPack } from '../js/packs.js';
import { createFakeDrive, FAKE_EMAIL } from './fake-drive.mjs';
import { freshDb, samplePack, samplePackText } from './fixtures.mjs';

const ID_A = 'aaaaaaaa0001';
const ID_B = 'bbbbbbbb0002';
const ID_C = 'cccccccc0003';
const SET = 'サンプル1';
const KEY = progressKey('sample', SET);

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), raw: m };
};

const loaded = () => {
  const v = validatePack(samplePack());
  const rec = packToRecords(v.pack, { now: 0 });
  return { pack: rec.pack, qids: rec.questions.filter((q) => q.setName === SET).map((q) => q.qid) };
};

let seq = 0;
/** 途中保存（答えを1つ入れたもの）。editedAt・usedMs を指定できる */
function prog({ editedAt = 100, usedMs = 1000, runId, answer = [0], idx = 0 } = {}) {
  const { pack, qids } = loaded();
  seq += 1;
  const p = newProgress({ pack, setName: SET, qids, now: 10, rand: () => 0.25 + seq / 1000 });
  return { ...p, runId: runId ?? p.runId, answers: { [qids[0]]: answer }, idx, usedMs, editedAt, savedAt: editedAt };
}
const remote = (progress = [], gone = []) => ({ mocks: { progress, gone } });

// ---------------------------------------------------------------- 純粋な関数

test('editedAt：新しい途中保存に入る・前の版（editedAt なし）は savedAt・edited で必ず増える', () => {
  const { pack, qids } = loaded();
  const p = newProgress({ pack, setName: SET, qids, now: 50 });
  assert.equal(p.editedAt, 50);
  const { editedAt, ...old } = { ...p, savedAt: 77 };
  assert.equal(sanitizeProgress(old).editedAt, 77, '前の版の途中保存は savedAt を使う');
  assert.equal(edited(p, 200).editedAt, 200);
  assert.equal(edited({ ...p, editedAt: 300 }, 200).editedAt, 301, '時計が戻っても、操作したら必ず新しくなる');
});

test('合体：editedAt の新しい方が勝つ・同じなら使った時間・それも同じなら runId。ファイルの順に依らない', () => {
  const a = prog({ editedAt: 100, runId: 'mock:1:a' });
  const b = prog({ editedAt: 200, runId: 'mock:1:a', answer: [1] });
  const base = { runIds: [], packIds: ['sample'], now: 1000 };
  let plan = planMockSync({ ...base, local: { [KEY]: a }, remotes: [remote([b])] });
  assert.deepEqual(plan.progress[KEY], b, 'ほかの端末で後から解いた方');
  assert.deepEqual(plan.changedKeys, [KEY]);
  assert.equal(plan.adopted, 1);
  plan = planMockSync({ ...base, local: { [KEY]: b }, remotes: [remote([a])] });
  assert.deepEqual(plan.progress[KEY], b, 'この端末の方が新しければそのまま');
  assert.deepEqual(plan.changedKeys, []);
  assert.equal(plan.changed, false);
  // 同じ editedAt → 使った時間の多い方 → runId の大きい方
  const t1 = prog({ editedAt: 5, usedMs: 10, runId: 'mock:1:x' });
  const t2 = prog({ editedAt: 5, usedMs: 20, runId: 'mock:1:a' });
  const t3 = prog({ editedAt: 5, usedMs: 20, runId: 'mock:1:b' });
  assert.equal(newerProgress(t2, t1), true);
  assert.equal(newerProgress(t3, t2), true);
  const orders = [[t1, t2, t3], [t3, t1, t2], [t2, t3, t1]];
  const results = orders.map(([x, y, z]) => planMockSync({ ...base, local: { [KEY]: x }, remotes: [remote([y]), remote([z])] }).progress[KEY].runId);
  assert.deepEqual(results, ['mock:1:b', 'mock:1:b', 'mock:1:b'], '並べる順によらず同じ');
  // ほかの端末にだけある → 入る
  plan = planMockSync({ ...base, local: {}, remotes: [remote([a])] });
  assert.deepEqual(Object.keys(plan.progress), [KEY]);
  assert.equal(plan.adopted, 1);
});

test('合体：採点した回（runs にある）・捨てた回（印）は、どの端末のものも消える。ないパックは入れない', () => {
  const a = prog({ editedAt: 100, runId: 'mock:1:a' });
  const b = prog({ editedAt: 50, runId: 'mock:1:b' });
  const base = { packIds: ['sample'], now: 1000 };
  let plan = planMockSync({ ...base, local: { [KEY]: a }, remotes: [remote([a])], runIds: ['mock:1:a'] });
  assert.deepEqual(plan.progress, {}, 'ほかの端末で採点した → この端末の途中保存も消える');
  assert.deepEqual(plan.changedKeys, [KEY]);
  assert.equal(plan.adopted, 0);
  plan = planMockSync({ ...base, local: { [KEY]: a }, remotes: [remote([b], [{ runId: 'mock:1:a', at: 900 }])], runIds: [] });
  assert.deepEqual(plan.progress[KEY], b, '捨てた回は消えて、残りの中で新しいもの');
  assert.deepEqual(plan.gone, [{ runId: 'mock:1:a', at: 900 }], '印も持つ（広める）');
  plan = planMockSync({ local: { [KEY]: a }, remotes: [remote([b])], runIds: [], packIds: [], now: 1000 });
  assert.deepEqual(plan.progress, {}, 'この端末にないパックの途中保存は持たない');
});

test('印：runId で1つ・180日より古いものは落とす・500件まで・壊れたものは落とす', () => {
  const now = 1000 * GONE_KEEP_MS;
  assert.deepEqual(
    cleanGone([{ runId: 'r1', at: now - 5 }, { runId: 'r1', at: now - 1 }, { runId: 'old', at: now - GONE_KEEP_MS - 1 }, { runId: '', at: 1 }, { at: 3 }, null, 'x'], now),
    [{ runId: 'r1', at: now - 1 }],
  );
  const many = Array.from({ length: GONE_MAX + 10 }, (_, i) => ({ runId: `r${String(i).padStart(4, '0')}`, at: now - 1000 + i }));
  const kept = cleanGone(many, now);
  assert.equal(kept.length, GONE_MAX);
  assert.ok(!kept.some((g) => g.runId === 'r0000'), '古い方から落とす');
  const st = memStorage();
  addGone('mock:9:z', { storage: st, now: 5 });
  addGone('mock:9:z', { storage: st, now: 6 });
  assert.deepEqual(loadGone(st, 7), [{ runId: 'mock:9:z', at: 6 }]);
  st.setItem(MOCK_GONE_KEY, '{ 壊れた');
  assert.deepEqual(loadGone(st), []);
});

test('ファイルの mocks：壊れたものは落とす・同じセットは1つ・前の版のファイル（mocks なし）は空。自分のファイルに入る', () => {
  const a = prog({ editedAt: 100 });
  const m = cleanMockSync({ progress: [a, { ...a, v: 2 }, 'x', { ...a, qids: [] }, { ...a, editedAt: 1 }], gone: [{ runId: 'r', at: 5 }, { runId: 3 }] }, 10);
  assert.equal(m.progress.length, 1);
  assert.deepEqual(m.gone, [{ runId: 'r', at: 5 }]);
  assert.deepEqual(cleanMockSync(undefined), { progress: [], gone: [] });
  const file = buildSyncFile({ deviceId: ID_A, now: 10, attempts: [], runs: [], settings: {}, mocks: mockSyncPayload({ [KEY]: a }, [{ runId: 'r', at: 5 }]) });
  const back = parseSyncFile(JSON.stringify(file));
  assert.equal(back.ok, true);
  assert.deepEqual(back.file.mocks.progress, [sanitizeProgress(a)]);
  const { mocks, ...older } = file; // 0.9.x のファイル
  assert.deepEqual(parseSyncFile(JSON.stringify(older)).file.mocks, { progress: [], gone: [] });
});

test('syncMockProgress：読み直してから合わせる（同期の通信の間に、この端末で解いた分を上書きしない）', () => {
  const st = memStorage();
  const a = prog({ editedAt: 100, runId: 'mock:1:a' });
  const remoteOld = prog({ editedAt: 150, runId: 'mock:1:a', answer: [1] });
  // 同期を始めたあと、この端末で解き進めた（editedAt 300）
  saveProgress('sample', SET, { ...a, editedAt: 300, answers: { ...a.answers, x: [0] } }, st);
  const plan = syncMockProgress({ remotes: [remote([remoteOld])], runIds: [], packIds: ['sample'], storage: st, now: 1000 });
  assert.equal(plan.changedKeys.length, 0);
  assert.equal(loadAllProgress(st)[KEY].editedAt, 300, 'この端末の新しい分が残る');
  // ほかの端末の方が新しければ入る
  const newer = prog({ editedAt: 400, runId: 'mock:1:a', answer: [2] });
  syncMockProgress({ remotes: [remote([newer])], runIds: [], packIds: ['sample'], storage: st, now: 1000 });
  assert.equal(loadAllProgress(st)[KEY].editedAt, 400);
  // 採点された → 消える（キーごと）
  syncMockProgress({ remotes: [], runIds: ['mock:1:a'], packIds: ['sample'], storage: st, now: 1000 });
  assert.equal(st.getItem(MOCK_KEY), null);
});

// ---------------------------------------------------------------- 同期1回（偽物のドライブで2台）

async function device(id, fake) {
  const db = await freshDb();
  await importPack(db, samplePackText());
  const storage = memStorage();
  saveSyncState({ enabled: true, deviceId: id, deviceName: id, accountHint: FAKE_EMAIL }, storage);
  const settingsStore = memStorage();
  const drive = createDrive({ fetch: (u, i) => fake.fetch(u, i), getToken: () => 'tok-1', onAuthError: () => {} });
  const dev = {
    db, storage, changed: [],
    run: (opts = {}) =>
      syncOnce({
        db, drive, storage, appVersion: '0.10.0',
        getSettings: () => loadSettings(settingsStore), setSettings: (p) => saveSettings(p, settingsStore),
        onMocks: (keys) => dev.changed.push(...keys),
        ...opts,
      }),
    progress: () => loadAllProgress(storage)[KEY] ?? null,
  };
  return dev;
}

test('同期1回：A で中断した模試が B に入る → B で続きを解く → A に戻る → B で採点すると A からも消える', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, fake);
  const B = await device(ID_B, fake);
  const p = prog({ editedAt: 100, runId: 'mock:1:a' });
  saveProgress('sample', SET, p, A.storage);
  assert.equal((await A.run()).code, 'ok');
  const rb = await B.run();
  assert.equal(rb.code, 'ok');
  assert.deepEqual(B.progress(), sanitizeProgress(p), 'B に A の途中保存が入った');
  assert.deepEqual(B.changed, [KEY], '画面に知らせる');
  assert.deepEqual(rb.mocksChanged, [KEY]);
  assert.equal(JSON.parse(B.storage.getItem('study-navi:sync')).lastResult.mocksIn, 1);
  // B で続きを解いて中断
  const q = loaded().qids;
  const next = edited({ ...B.progress(), answers: { ...B.progress().answers, [q[1]]: [1] }, idx: 1 }, 200);
  saveProgress('sample', SET, next, B.storage);
  await B.run();
  await A.run();
  assert.equal(A.progress().editedAt, 200, 'A は B の続き');
  assert.deepEqual(A.progress().answers, next.answers);
  // B で採点した（runs に入って、途中保存は消える）
  await B.db.put('runs', { runId: 'mock:1:a', packId: 'sample', setName: SET, mode: 'mock', startedAt: 10, endedAt: 300, score: 1, total: 10 });
  saveProgress('sample', SET, null, B.storage);
  await B.run();
  A.changed.length = 0;
  await A.run();
  assert.equal(A.progress(), null, 'A の途中保存も消えた');
  assert.deepEqual(A.changed, [KEY]);
  assert.equal(fake.json(`records-${ID_A}.json`).mocks.progress.length, 0, 'A のファイルからも消えた（ほかの端末に戻らない）');
});

test('同期1回：最初からやり直した回は、ほかの端末からも消える。3台目にも広まる', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, fake);
  const B = await device(ID_B, fake);
  const C = await device(ID_C, fake);
  const p = prog({ editedAt: 100, runId: 'mock:1:a' });
  saveProgress('sample', SET, p, A.storage);
  await A.run();
  await B.run();
  assert.ok(B.progress());
  // B で「最初からやり直す」→ 印を残して消す（何も解かずに閉じた）
  addGone('mock:1:a', { storage: B.storage });
  saveProgress('sample', SET, null, B.storage);
  await B.run();
  await A.run();
  assert.equal(A.progress(), null, 'A の同じ回も消えた');
  await C.run();
  assert.equal(C.progress(), null, 'C には入らない');
  assert.deepEqual(loadGone(C.storage).map((g) => g.runId), ['mock:1:a'], '印は C にも広まる');
});

test('同期1回：前の版のアプリのファイル（mocks なし）があっても、記録の同期は続き、この端末の途中保存はそのまま', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, fake);
  const p = prog({ editedAt: 100 });
  saveProgress('sample', SET, p, A.storage);
  const { mocks, ...older } = buildSyncFile({ deviceId: ID_B, now: 1, attempts: [], runs: [], settings: {} });
  fake.put(`records-${ID_B}.json`, JSON.stringify({ ...older, appVersion: '0.9.1' }));
  const r = await A.run();
  assert.equal(r.code, 'ok');
  assert.deepEqual(A.progress(), sanitizeProgress(p));
  assert.deepEqual(A.changed, []);
});
