// 同期の通信（js/drive.js）と同期1回の流れ・間引き（js/sync-run.js）のテスト。実行：npm test
// 本物の Google にはつながない：偽物の fetch（tests/fake-drive.mjs）と偽物のログインで確かめる（アカウント・データはすべて架空）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDrive, createGoogleAuth, DriveError, GSI_URL, SCOPE } from '../js/drive.js';
import { syncOnce, createSyncer, failureCode, RESULT_TEXT } from '../js/sync-run.js';
import { loadSyncState, saveSyncState, touchSettings, syncFileName, buildSyncFile, SYNC_VERSION, RESULT_CODES } from '../js/sync.js';
import { loadSettings, saveSettings } from '../js/settings.js';
import { importPack, validatePack, packHash } from '../js/packs.js';
import { packFileName } from '../js/pack-sync.js';
import { answer } from '../js/srs.js';
import { studyDay } from '../js/dates.js';
import { createFakeDrive, fakeGoogle, FAKE_EMAIL } from './fake-drive.mjs';
import { at, freshDb, samplePackText } from './fixtures.mjs';

const ID_A = 'aaaaaaaa0001';
const ID_B = 'bbbbbbbb0002';

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), map: m };
};

const driveWith = (fake, token = 'tok-1', onAuthError = () => {}) => createDrive({ fetch: (u, i) => fake.fetch(u, i), getToken: () => token, onAuthError });

/** 擬似の端末：IndexedDB（fake-indexeddb）・localStorage（メモリ）・同期オン */
async function device(id, name, fake, { token = 'tok-1' } = {}) {
  const db = await freshDb();
  await importPack(db, samplePackText());
  const storage = memStorage();
  saveSyncState({ enabled: true, deviceId: id, deviceName: name, accountHint: FAKE_EMAIL }, storage);
  const dev = {
    id, db, storage,
    token,
    drive: null,
    settingsStore: memStorage(),
    run: (opts = {}) =>
      syncOnce({
        db, drive: dev.drive, storage,
        getSettings: () => loadSettings(dev.settingsStore),
        setSettings: (p) => saveSettings(p, dev.settingsStore),
        appVersion: '0.8.0',
        ...opts,
      }),
    /** 画面で解いたのと同じ：記録と srs を書く */
    async solve(qid, result, ts, conf = result === 'ok' ? 'sure' : null) {
      await db.put('attempts', { qid, ts, mode: 'practice', result, conf, answer: null, ms: 1, runId: null });
      const prev = await db.get('srs', qid);
      const { qid: _q, ...state } = prev ?? {};
      await db.put('srs', { qid, ...answer(prev ? state : null, { result, conf, day: studyDay(ts, 4) }) });
    },
  };
  dev.drive = createDrive({ fetch: (u, i) => fake.fetch(u, i), getToken: () => dev.token, onAuthError: () => (dev.token = null) });
  return dev;
}

const strip = async (db) => (await db.getAll('attempts')).map(({ id, ...a }) => a).sort((x, y) => x.ts - y.ts || (x.qid < y.qid ? -1 : 1));

// ---------------------------------------------------------------- drive.js：ドライブ

test('ドライブ：作る → 一覧 → 読む → 上書き → 消す。appDataFolder にだけ置き、トークンを付けて送る', async () => {
  const fake = createFakeDrive();
  const d = driveWith(fake);
  const made = await d.create('records-aaaaaaaa0001.json', '{"a":1}');
  assert.match(made.id, /^f\d+$/);
  const list = await d.list();
  assert.deepEqual(list.map((f) => f.name), ['records-aaaaaaaa0001.json']);
  assert.ok(list[0].modifiedTime);
  assert.equal(await d.read(made.id), '{"a":1}');
  await d.update(made.id, '{"a":2,"日本語":"はい"}');
  assert.equal(await d.read(made.id), '{"a":2,"日本語":"はい"}');
  assert.equal(await d.email(), FAKE_EMAIL);
  await d.remove(made.id);
  await d.remove(made.id); // もうなくても失敗しない
  assert.deepEqual(await d.list(), []);
  assert.ok(fake.calls.every((c) => c.path.startsWith('https://www.googleapis.com/')), '通信先は www.googleapis.com だけ');
});

test('ドライブ：一覧はページをまたいで全部取る', async () => {
  const fake = createFakeDrive({ pageSize: 2 });
  for (let i = 0; i < 5; i++) fake.put(`records-cccccccc000${i}.json`, '{}');
  const list = await driveWith(fake).list();
  assert.equal(list.length, 5);
  assert.equal(fake.calls.filter((c) => c.method === 'GET').length, 3);
});

test('ドライブ：オフライン → offline。トークンなし → login（通信しない）。トークン切れ（401）→ login でトークンを捨てる。そのほか → http・notfound', async () => {
  const fake = createFakeDrive();
  fake.offline = true;
  await assert.rejects(driveWith(fake).list(), (e) => e instanceof DriveError && e.kind === 'offline');
  fake.offline = false;

  const before = fake.calls.length;
  await assert.rejects(driveWith(fake, null).list(), (e) => e.kind === 'login');
  assert.equal(fake.calls.length, before, 'トークンがなければ通信しない');

  let dropped = 0;
  await driveWith(fake, 'tok-old').list(); // 使えるうちは通る
  fake.revoked.add('tok-old');
  await assert.rejects(driveWith(fake, 'tok-old', () => (dropped += 1)).list(), (e) => e.kind === 'login' && e.status === 401);
  assert.equal(dropped, 1, '401 でトークンを捨てる');

  fake.failNext = 500;
  await assert.rejects(driveWith(fake).list(), (e) => e.kind === 'http' && e.status === 500);
  await assert.rejects(driveWith(fake).read('nope'), (e) => e.kind === 'notfound');
});

// ---------------------------------------------------------------- drive.js：ログイン

function authWith(g, { now = () => 1000, loadScript } = {}) {
  let loaded = 0;
  let google = null;
  const auth = createGoogleAuth({
    clientId: 'test-client.apps.googleusercontent.com',
    getGoogle: () => google,
    loadScript:
      loadScript ??
      (async (src) => {
        assert.equal(src, GSI_URL);
        loaded += 1;
        google = g;
      }),
    now,
  });
  return { auth, loaded: () => loaded };
}

test('ログイン：スクリプトは ready() を呼ぶまで読み込まない（オフなら通信なし）。トークンはメモリだけで、期限が来たら使えない', async () => {
  let t = 1000;
  const hints = [];
  const { auth, loaded } = authWith(fakeGoogle({ onRequest: (o) => hints.push(o.hint ?? '') }), { now: () => t });
  assert.equal(loaded(), 0, 'まだ読み込んでいない');
  assert.equal(auth.isReady(), false);
  await assert.rejects(auth.request(), (e) => e.kind === 'login', '準備の前は取れない');
  await auth.ready();
  await auth.ready();
  assert.equal(loaded(), 1, '読み込みは1回だけ');
  assert.equal(await auth.request({ hint: FAKE_EMAIL }), 'tok-1');
  assert.deepEqual(hints, [FAKE_EMAIL], 'ヒントつきで静かに取る');
  assert.equal(auth.token(), 'tok-1');
  t += 3599 * 1000 - 61 * 1000;
  assert.equal(auth.token(), 'tok-1');
  t += 2000;
  assert.equal(auth.token(), null, '期限の1分前からは切れたものとして扱う');
  await auth.request();
  assert.equal(auth.token(), 'tok-2');
  auth.clear();
  assert.equal(auth.token(), null);
});

test('ログイン拒否：窓を閉じた → denied。拒否 → denied。許可が足りない → denied。窓が開けない → popup', async () => {
  for (const [mode, kind] of [['deny', 'denied'], ['access_denied', 'denied'], ['popup', 'popup']]) {
    const { auth } = authWith(fakeGoogle({ mode: () => mode }));
    await auth.ready();
    await assert.rejects(auth.request(), (e) => e instanceof DriveError && e.kind === kind, mode);
    assert.equal(auth.token(), null);
    assert.equal(auth.isPending(), false);
  }
  const { auth } = authWith(fakeGoogle({ scopeOk: false }));
  await auth.ready();
  await assert.rejects(auth.request(), (e) => e.kind === 'denied');
});

test('ログイン：同時に頼んでも窓は1回だけ（結果を分け合う）。戻らない窓は時間切れ', async () => {
  let n = 0;
  const { auth } = authWith(fakeGoogle({ onRequest: () => (n += 1), delay: 5 }));
  await auth.ready();
  const [a, b] = await Promise.all([auth.request(), auth.request()]);
  assert.equal(a, b);
  assert.equal(n, 1);
  const h = authWith(fakeGoogle({ mode: () => 'hang' }));
  await h.auth.ready();
  await assert.rejects(h.auth.request({ timeoutMs: 20 }), (e) => e.kind === 'login');
  assert.equal(h.auth.isPending(), false);
});

test('ログイン：スクリプトが読み込めない（オフライン）→ offline。次の ready() でやり直せる', async () => {
  let fail = true;
  let google = null;
  const auth = createGoogleAuth({
    clientId: 'x',
    getGoogle: () => google,
    loadScript: async () => {
      if (fail) throw new Error('net');
      google = fakeGoogle();
    },
  });
  await assert.rejects(auth.ready(), (e) => e.kind === 'offline');
  fail = false;
  await auth.ready();
  assert.equal(auth.isReady(), true);
  assert.equal(SCOPE, 'https://www.googleapis.com/auth/drive.appdata', '範囲はアプリ専用の場所だけ');
});

// ---------------------------------------------------------------- sync-run.js：同期1回

test('同期1回：2台で解いた記録が合体し、同じ srs になる。ドライブには端末ごとに1つのファイルと、同じパックは1つだけ', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, 'PC', fake);
  const B = await device(ID_B, 'スマホ', fake);
  await A.solve('sample:1-001', 'ok', at(2026, 12, 1));
  await B.solve('sample:1-001', 'ng', at(2026, 12, 5));
  await B.solve('sample:1-002', 'ok', at(2026, 12, 5));

  const r1 = await A.run({ now: () => at(2026, 12, 6, 9) });
  assert.equal(r1.code, 'ok');
  const r2 = await B.run({ now: () => at(2026, 12, 6, 10) });
  assert.equal(r2.code, 'ok');
  assert.equal(r2.summary.addedAttempts, 1, 'B は A の1件を入れる');
  const r3 = await A.run({ now: () => at(2026, 12, 6, 11) });
  assert.equal(r3.summary.addedAttempts, 2, 'A は B の2件を入れる');
  assert.deepEqual(await strip(A.db), await strip(B.db));
  assert.equal((await strip(A.db)).length, 3);
  assert.deepEqual(await A.db.getAll('srs'), await B.db.getAll('srs'));

  const sampleFile = packFileName('sample', packHash(validatePack(samplePackText()).pack));
  assert.deepEqual([...fake.files.values()].map((f) => f.name).sort(), [sampleFile, syncFileName(ID_A), syncFileName(ID_B)]);
  assert.equal(fake.calls.filter((c) => c.method === 'POST').length, 3, '同じ中身のパックは1回だけ送る（A の記録・パック・B の記録）');
  const fileA = fake.json(syncFileName(ID_A));
  assert.equal(fileA.deviceName, 'PC');
  assert.equal(fileA.attempts.length, 3);
  assert.ok(!JSON.stringify(fileA).includes(FAKE_EMAIL), '同期のファイルにメールアドレスを入れない');
  assert.ok(!JSON.stringify(fileA).includes('tok-'), '同期のファイルにトークンを入れない');

  const sa = loadSyncState(A.storage);
  assert.equal(sa.lastSyncAt, at(2026, 12, 6, 11));
  assert.deepEqual(sa.lastResult, { at: at(2026, 12, 6, 11), code: 'ok', added: 2, removed: 0, files: 1, skipped: 0, packsIn: 0, packsGone: 0, mocksIn: 0 });
  assert.deepEqual(sa.devices, [{ deviceId: ID_B, name: 'スマホ', lastSyncAt: at(2026, 12, 6, 10), unreadable: false }]);
  assert.ok(!A.storage.map.get('study-navi:sync').includes('tok-'), '同期の状態にトークンを入れない');
});

test('同期1回：設定（目標）はほかの端末で変えた新しい方が入る。自分の同じ名前の古いファイルは消す', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, 'PC', fake);
  const B = await device(ID_B, 'スマホ', fake);
  saveSettings({ dailyGoal: 40 }, B.settingsStore);
  touchSettings(['dailyGoal'], { now: at(2026, 12, 6), storage: B.storage });
  await B.run();
  // A の同じ名前のファイルが2つある（Drive は同じ名前を何個でも作れる）
  fake.put(syncFileName(ID_A), '{}', at(2026, 12, 1));
  fake.put(syncFileName(ID_A), '{}', at(2026, 12, 2));
  const r = await A.run();
  assert.equal(r.code, 'ok');
  assert.equal(r.settingsChanged, true);
  assert.equal(loadSettings(A.settingsStore).dailyGoal, 40, 'A の目標も 40 に');
  assert.equal(loadSyncState(A.storage).settingsUpdatedAt.dailyGoal, at(2026, 12, 6));
  assert.equal(fake.byName(syncFileName(ID_A)).length, 1, '自分のファイルは1つに');
});

test('オフライン・トークン切れ・ログインなし：記録は変わらず、前回の結果に残す（最終同期の時刻は変えない）', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, 'PC', fake);
  await A.solve('sample:1-001', 'ok', at(2026, 12, 1));
  await A.run({ now: () => 500 });
  const before = await strip(A.db);

  fake.offline = true;
  let r = await A.run({ now: () => 600 });
  assert.equal(r.code, 'offline');
  assert.deepEqual(await strip(A.db), before);
  assert.equal(loadSyncState(A.storage).lastSyncAt, 500);
  assert.equal(loadSyncState(A.storage).lastResult.code, 'offline');
  fake.offline = false;

  fake.revoked.add(A.token);
  r = await A.run({ now: () => 700 });
  assert.equal(r.code, 'login', '401 → ログインし直しが要る');
  assert.equal(A.token, null, 'トークンを捨てた');
  assert.deepEqual(await strip(A.db), before);
  r = await A.run();
  assert.equal(r.code, 'login', 'トークンがなければ通信せずに login');

  A.token = 'tok-new';
  r = await A.run({ now: () => 800 });
  assert.equal(r.code, 'ok', '取り直したら同期できる');
  assert.equal(loadSyncState(A.storage).lastSyncAt, 800);
  assert.ok(Object.values(RESULT_TEXT).every((x) => typeof x.text === 'string'));
  assert.deepEqual(Object.keys(RESULT_TEXT).sort(), [...RESULT_CODES].sort(), '前回の結果の文は、保存できる種類と同じ');
  assert.equal(failureCode(new Error('idb')), 'save');
});

test('壊れた相手のファイル・新しすぎる版：飛ばして、ほかの端末とは同期する。自分の記録とファイルは壊さない', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, 'PC', fake);
  const B = await device(ID_B, 'スマホ', fake);
  await A.solve('sample:1-001', 'ok', at(2026, 12, 1));
  await B.solve('sample:1-002', 'ok', at(2026, 12, 2));
  await B.run();
  fake.put('records-deadbeef0001.json', '{ broken json');
  fake.put('notes.txt', 'ほかのファイル（端末のファイルでない名前は無視）');
  const r = await A.run();
  assert.equal(r.code, 'partial');
  assert.equal(r.summary.addedAttempts, 1, 'B の記録は入る');
  assert.equal((await strip(A.db)).length, 2);
  const s = loadSyncState(A.storage);
  assert.equal(s.lastResult.skipped, 1);
  assert.ok(s.devices.some((d) => d.deviceId === 'deadbeef0001' && d.unreadable), '読めない端末に印');
  assert.equal(fake.json(syncFileName(ID_A)).attempts.length, 2, '自分のファイルは正しく書けている');

  // 新しすぎる版 → newer（アプリの更新を促す）
  const newer = buildSyncFile({ deviceId: 'eeeeeeee0005', now: 1, attempts: [], runs: [], settings: {} });
  fake.put('records-eeeeeeee0005.json', JSON.stringify({ ...newer, version: SYNC_VERSION + 1 }));
  assert.equal((await A.run()).code, 'newer');
  // 中身の端末ID がファイル名と違う → 読まない
  fake.put('records-ffffffff0006.json', JSON.stringify(buildSyncFile({ deviceId: ID_B, now: 1, attempts: [], runs: [], settings: {} })));
  assert.equal((await A.run()).skipped.length, 3);
});

test('同期がオフ：何もしない（通信もしない）', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, 'PC', fake);
  saveSyncState({ enabled: false }, A.storage);
  const r = await A.run();
  assert.equal(r.code, 'off');
  assert.equal(fake.calls.length, 0);
});

test('自分のファイルが一覧のあとで消えていたら、作り直す', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, 'PC', fake);
  await A.run();
  const [f] = fake.byName(syncFileName(ID_A));
  const orig = fake.handle.bind(fake);
  fake.handle = async (req) => {
    if (req.method === 'PATCH') fake.files.delete(f.id);
    return orig(req);
  };
  assert.equal((await A.run()).code, 'ok');
  assert.equal(fake.byName(syncFileName(ID_A)).length, 1);
});

// ---------------------------------------------------------------- 同時同期・間引き

test('同時同期：走っている間に頼まれた分は、終わったあとに1回だけ続けて走る。開いたときの連続は間引く', async () => {
  let runs = 0;
  let release;
  let t = 0;
  const gate = new Promise((r) => (release = r));
  const syncer = createSyncer({
    now: () => t,
    run: async () => {
      runs += 1;
      if (runs === 1) await gate;
      return { code: 'ok' };
    },
  });
  const p1 = syncer.request('open');
  const p2 = syncer.request('run-end');
  const p3 = syncer.request('manual');
  assert.equal(syncer.isRunning(), true);
  release();
  await Promise.all([p1, p2, p3]);
  assert.equal(runs, 2, '1回目＋続けて1回');
  assert.equal(syncer.isRunning(), false);
  t = 10 * 1000;
  assert.equal(await syncer.request('visible'), null, '30秒以内の「戻った」は走らせない');
  assert.equal(runs, 2);
  await syncer.request('manual');
  assert.equal(runs, 3, '「いま同期」は走る');
});

test('同時同期（2台が同時に）：書き込みはぶつからず、もう1周で同じ中身になる', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, 'PC', fake);
  const B = await device(ID_B, 'スマホ', fake);
  await A.solve('sample:1-001', 'ok', at(2026, 12, 1));
  await B.solve('sample:1-002', 'ng', at(2026, 12, 2));
  let open;
  fake.hold = new Promise((r) => (open = r));
  const both = Promise.all([A.run(), B.run()]);
  open();
  const [ra, rb] = await both;
  fake.hold = null;
  assert.equal(ra.code, 'ok');
  assert.equal(rb.code, 'ok');
  assert.equal(fake.byName(syncFileName(ID_A)).length, 1);
  assert.equal(fake.byName(syncFileName(ID_B)).length, 1);
  await A.run();
  await B.run();
  assert.deepEqual(await strip(A.db), await strip(B.db));
  assert.equal((await strip(A.db)).length, 2);
  assert.deepEqual(await A.db.getAll('srs'), await B.db.getAll('srs'));
});

test('同期の途中で失敗しても、続けて頼まれた分は次の機会に回す（失敗を繰り返さない）', async () => {
  let runs = 0;
  let release;
  const gate = new Promise((r) => (release = r));
  const syncer = createSyncer({
    run: async () => {
      runs += 1;
      await gate;
      return { code: 'offline' };
    },
  });
  const p = syncer.request('manual');
  syncer.request('run-end');
  release();
  assert.equal((await p).code, 'offline');
  assert.equal(runs, 1);
});
