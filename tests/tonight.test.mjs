// 今夜のパック（設計書 26）のテスト：検証・取り込み（js/tonight.js）、ドライブで触れる範囲（js/drive.js の createTonightDrive・isTonightUrl）、
// ログインの範囲（createGoogleAuth の scopes・required）、オン／オフと通信（js/tonight-control.js）。実行：npm test
// 本物の Google にはつながない（偽物のドライブ・偽物のログイン。データは架空）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createTonightDrive, createGoogleAuth, isTonightUrl, tonightQuery, DriveError,
  API, SCOPE, SCOPE_READONLY, TONIGHT_FILE, MAX_TONIGHT_BYTES,
} from '../js/drive.js';
import { checkTonightPack, importTonight, tonightCard, tonightOnce, loadTonightState, saveTonightState, sanitizeTonightState, TONIGHT_KEY, TONIGHT_TEXT, TONIGHT_CODES } from '../js/tonight.js';
import { createTonightControl, googleScopes } from '../js/tonight-control.js';
import { importPack } from '../js/packs.js';
import { buildBackup } from '../js/backup.js';
import { saveSyncState } from '../js/sync.js';
import { createFakeDrive, fakeGoogle, FAKE_EMAIL } from './fake-drive.mjs';
import { freshDb, samplePackText, tonightPack, tonightPackText, at } from './fixtures.mjs';

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), map: m };
};

/** 偽物のドライブに「DS ＞ 復習 ＞ 今夜のパック.json」を置く。ほかに紛らわしいファイルも置く（読まれないことを確かめる） */
function driveWithTonight(content = tonightPackText()) {
  const fake = createFakeDrive();
  const ds = fake.putMy({ name: 'DS', folder: true });
  const review = fake.putMy({ name: '復習', folder: true, parent: ds });
  const file = fake.putMy({ name: TONIGHT_FILE, parent: review, content });
  // 紛らわしいもの：別の場所の同じ名前・ごみ箱・共有されたもの・同じフォルダーのほかのファイル・同じ名前のフォルダー
  const other = fake.putMy({ name: 'ほかのフォルダー', folder: true });
  const decoys = [
    fake.putMy({ name: TONIGHT_FILE, parent: other, content: '{"decoy":"other-folder"}' }),
    fake.putMy({ name: TONIGHT_FILE, parent: review, content: '{"decoy":"trashed"}', trashed: true }),
    fake.putMy({ name: TONIGHT_FILE, parent: review, content: '{"decoy":"shared"}', owned: false }),
    fake.putMy({ name: '間違いノート.md', parent: review, content: 'secret note' }),
    fake.putMy({ name: TONIGHT_FILE, parent: review, folder: true }),
  ];
  return { fake, ds, review, file, decoys };
}

const tonightDrive = (fake, token = 'tok-1') => createTonightDrive({ fetch: (u, i) => fake.fetch(u, i), getToken: () => token });
const reads = (fake) => fake.calls.filter((c) => c.query === '?alt=media').map((c) => c.path.split('/').pop());

// ---------------------------------------------------------------- 検証と取り込み

test('今夜のパックの検証：正しい形は通る。id が tonight でない・セットが2つ・壊れた JSON は、理由つきで断る', () => {
  const v = checkTonightPack(tonightPackText());
  assert.equal(v.ok, true, v.errors?.join('\n'));
  assert.equal(v.pack.sets[0].qs.length, 3);

  const other = tonightPack();
  other.id = 'stat2';
  other.sets[0].qs.forEach((q) => (q.id = q.id.replace('tonight:', 'stat2:')));
  const r1 = checkTonightPack(other);
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join(), /id が "tonight" ではありません/, 'ほかのパックをドライブのファイルで上書きしない');

  const two = tonightPack();
  two.sets.push({ name: '2026-12-12', qs: [{ ...two.sets[0].qs[0], id: 'tonight:20261212-001' }] });
  assert.match(checkTonightPack(two).errors.join(), /セットは1つだけ/);

  assert.match(checkTonightPack('{ 壊れた').errors[0], /JSON として読めません/);
  const noQ = tonightPack();
  noQ.sets[0].qs[0].a = [];
  assert.equal(checkTonightPack(noQ).ok, false, 'ふつうのパックの検証（packs.js）も通す');
});

test('取り込み：importPack を通す。同じ日の再取り込みで記録は消えない。次の日は前の日の問題が removed になり、記録は残る', async () => {
  const db = await freshDb();
  const r = await importTonight(db, tonightPackText({ day: '2026-12-13', n: 3 }), { now: at(2026, 12, 13, 17) });
  assert.equal(r.ok, true);
  assert.deepEqual([r.setName, r.count, r.added, r.isUpdate], ['2026-12-13', 3, 3, false]);
  await db.write(['attempts'], (tx) => tx.put('attempts', { qid: 'tonight:20261213-001', ts: at(2026, 12, 13, 21), result: 'ok', conf: null, mode: 'practice' }));

  const again = await importTonight(db, tonightPackText({ day: '2026-12-13', n: 3 }), { now: at(2026, 12, 13, 22) });
  assert.deepEqual([again.ok, again.isUpdate, again.unchanged], [true, true, 3]);
  assert.equal((await db.getAll('attempts')).length, 1, '同じ日の再取り込みで記録が消えない');

  const next = await importTonight(db, tonightPackText({ day: '2026-12-14', n: 2 }), { now: at(2026, 12, 14, 17) });
  assert.deepEqual([next.ok, next.added, next.removed], [true, 2, 3]);
  const qs = await db.getAll('questions');
  assert.equal(qs.filter((q) => q.removed).length, 3, '前の日の問題は removed（履歴ごと残す）');
  assert.equal((await db.getAll('attempts')).length, 1, '前の日の記録も残る');
  assert.deepEqual((await db.get('packs', 'tonight')).sets.map((s) => s.name), ['2026-12-14']);
});

test('取り込み：壊れたパックは何も書かない（前のパックのまま）', async () => {
  const db = await freshDb();
  await importTonight(db, tonightPackText({ day: '2026-12-13' }));
  const before = JSON.stringify(await db.getAll('questions'));
  const broken = tonightPack({ day: '2026-12-14' });
  broken.sets[0].qs[1].k = 'x';
  const r = await importTonight(db, JSON.stringify(broken));
  assert.equal(r.ok, false);
  assert.ok(r.errors.length);
  assert.equal(JSON.stringify(await db.getAll('questions')), before);
  assert.deepEqual((await db.get('packs', 'tonight')).sets.map((s) => s.name), ['2026-12-13']);
});

test('今日タブのカード：今夜のセットがあるときだけ。数は removed を除き、解いた問題を数える', async () => {
  const db = await freshDb();
  await importPack(db, samplePackText());
  const load = async () => tonightCard({ packs: await db.getAll('packs'), questions: await db.getAll('questions'), attempts: await db.getAll('attempts') });
  assert.equal(await load(), null, '今夜のパックがなければ出さない');
  await importTonight(db, tonightPackText({ day: '2026-12-13', n: 3 }));
  await importTonight(db, tonightPackText({ day: '2026-12-14', n: 4 }));
  assert.deepEqual(await load(), { packId: 'tonight', setName: '2026-12-14', count: 4, solved: 0 });
  await db.write(['attempts'], (tx) => {
    tx.put('attempts', { qid: 'tonight:20261214-002', ts: 1, result: 'ng', conf: null, mode: 'practice' });
    tx.put('attempts', { qid: 'tonight:20261214-002', ts: 2, result: 'ok', conf: null, mode: 'practice' });
    tx.put('attempts', { qid: 'tonight:20261213-001', ts: 3, result: 'ok', conf: null, mode: 'practice' });
  });
  assert.equal((await load()).solved, 1, '同じ問題は1つ・前の日の問題は数えない');
});

// ---------------------------------------------------------------- ドライブで触れる範囲

test('触れる範囲：送ってよい URL は、決め打ちの検索・見つけたファイルの中身・メールだけ（GET だけ）', () => {
  const base = `${API}/files?spaces=drive&corpora=user&pageSize=10`;
  const search = (q, fields) => `${API}/files?q=${encodeURIComponent(q)}&spaces=drive&corpora=user&fields=${encodeURIComponent(fields)}&pageSize=10`;
  const ds = tonightQuery({ name: 'DS', folder: true });
  const rv = tonightQuery({ name: '復習', folder: true, parents: ['abc_1', 'def-2'] });
  const fl = tonightQuery({ name: TONIGHT_FILE, folder: false, parents: ['xyz'] });
  assert.equal(isTonightUrl(search(ds, 'files(id)')), true);
  assert.equal(isTonightUrl(search(rv, 'files(id)')), true);
  assert.equal(isTonightUrl(search(fl, 'files(id,name,modifiedTime,size)')), true);
  assert.equal(isTonightUrl(`${API}/files/xyz?alt=media`, 'GET', new Set(['xyz'])), true);
  assert.equal(isTonightUrl(`${API}/about?fields=${encodeURIComponent('user(emailAddress)')}`), true);

  const no = [
    [search(ds, 'files(id)'), 'POST'],
    [search(fl, 'files(id,name,modifiedTime,size)'), 'DELETE'],
    [search(tonightQuery({ name: 'Documents', folder: true }), 'files(id)')], // ほかの名前
    [search(tonightQuery({ name: '間違いノート.md', folder: false, parents: ['xyz'] }), 'files(id,name,modifiedTime,size)')],
    [search("name contains '今夜' and trashed = false", 'files(id)')], // ゆるい検索
    [search(ds.replace(" and 'me' in owners", ''), 'files(id)')], // 持ち主の条件がない
    [search(ds.replace('trashed = false', 'trashed = true'), 'files(id)')],
    [search(tonightQuery({ name: TONIGHT_FILE, folder: false }), 'files(id,name,modifiedTime,size)')], // 場所の指定がない
    [search(tonightQuery({ name: '復習', folder: true }), 'files(id)')], // 2段目なのに場所の指定がない
    [search(tonightQuery({ name: TONIGHT_FILE, folder: true, parents: ['xyz'] }), 'files(id)')], // ファイルの名前をフォルダーとして
    [search(tonightQuery({ name: 'DS', folder: false }), 'files(id,name,modifiedTime,size)')], // フォルダーの名前をファイルとして
    [search(ds, 'files(id,name,owners,permissions)')], // 余計な項目
    [search(ds, 'files(id)').replace('corpora=user', 'corpora=allDrives')],
    [search(ds, 'files(id)').replace('pageSize=10', 'pageSize=1000')],
    [`${search(ds, 'files(id)')}&includeItemsFromAllDrives=true`],
    [`${base}&q=${encodeURIComponent(`${fl}) or (name = 'x'`)}&fields=files(id)`],
    [`${API}/files/xyz?alt=media`, 'GET', new Set()], // 見つけていないファイル
    [`${API}/files/other?alt=media`, 'GET', new Set(['xyz'])],
    [`${API}/files/xyz?alt=media&acknowledgeAbuse=true`, 'GET', new Set(['xyz'])],
    [`${API}/files/xyz`, 'GET', new Set(['xyz'])], // 中身ではなく情報（項目を指定しない）
    [`${API}/files/xyz/export?mimeType=text/plain`, 'GET', new Set(['xyz'])],
    [`${API}/files?spaces=appDataFolder&fields=${encodeURIComponent('files(id,name)')}&pageSize=1000`],
    [`${API}/about?fields=*`],
    ['https://example.com/drive/v3/files/xyz?alt=media', 'GET', new Set(['xyz'])],
  ];
  for (const [url, method = 'GET', known] of no) assert.equal(isTonightUrl(url, method, known), false, `${method} ${decodeURIComponent(url)}`);
});

test('探す：DS ＞ 復習 ＞ 今夜のパック.json（自分の・ごみ箱にない・ファイル）だけ。紛らわしいものは選ばず、中身を読むのは見つけた1つだけ', async () => {
  const { fake, file, decoys } = driveWithTonight();
  const d = tonightDrive(fake);
  const found = await d.find();
  assert.equal(found.id, file);
  const text = await d.read(found);
  assert.equal(JSON.parse(text).id, 'tonight');
  assert.deepEqual(reads(fake), [file], '中身を読んだのは今夜のパックだけ');
  for (const id of decoys) await assert.rejects(d.read({ id, size: 10 }), (e) => e instanceof DriveError && e.kind === 'bad', '見つけていないファイルは読まない');
  assert.deepEqual(reads(fake), [file]);
  assert.ok(fake.calls.every((c) => c.method === 'GET'), '送ったのは GET だけ');
  assert.ok(fake.calls.every((c) => isTonightUrl(c.path + c.query, c.method, new Set([file]))), '送った通信は、すべて許した形');
  assert.equal(fake.calls.filter((c) => c.query.includes('spaces=drive')).length, 3, '検索は3回（DS → 復習 → ファイル）');
});

test('探す：フォルダーがない・ファイルがない → null。同じ名前が複数なら、いちばん新しいもの', async () => {
  const empty = createFakeDrive();
  assert.equal(await tonightDrive(empty).find(), null);
  assert.equal(empty.calls.length, 1, 'DS がなければ、そこで止める');

  const { fake, review, file } = driveWithTonight();
  const newer = fake.putMy({ name: TONIGHT_FILE, parent: review, content: tonightPackText({ day: '2026-12-14' }), modifiedTime: Date.UTC(2026, 11, 14, 8) });
  assert.notEqual(newer, file);
  assert.equal((await tonightDrive(fake).find()).id, newer);

  const noFile = createFakeDrive();
  const ds = noFile.putMy({ name: 'DS', folder: true });
  noFile.putMy({ name: '復習', folder: true, parent: ds });
  assert.equal(await tonightDrive(noFile).find(), null);
});

test('読む：大きすぎるファイルは読まない（big）。トークンがなければ login、401 は login、通信できなければ offline', async () => {
  const big = driveWithTonight('x'.repeat(MAX_TONIGHT_BYTES + 1));
  const d = tonightDrive(big.fake);
  const f = await d.find();
  await assert.rejects(d.read(f), (e) => e.kind === 'big');
  assert.deepEqual(reads(big.fake), [], '大きすぎるものは、中身を取りに行かない');

  const { fake } = driveWithTonight();
  await assert.rejects(tonightDrive(fake, null).find(), (e) => e.kind === 'login');
  assert.equal(fake.calls.length, 0, 'トークンがなければ通信しない');
  await assert.rejects(tonightDrive(fake, 'bad-token').find(), (e) => e.kind === 'login');
  fake.offline = true;
  await assert.rejects(tonightDrive(fake).find(), (e) => e.kind === 'offline');
});

// ---------------------------------------------------------------- 1回の確かめ

test('1回の確かめ：見つからない → none。取り込む → ok。更新時刻が同じなら読まない（same）。新しくなれば取り込む', async () => {
  const storage = memStorage();
  const db = await freshDb();
  const empty = createFakeDrive();
  assert.equal((await tonightOnce({ db, drive: tonightDrive(empty), storage })).code, 'none');

  const { fake, file } = driveWithTonight(tonightPackText({ day: '2026-12-13' }));
  const d = tonightDrive(fake);
  const r1 = await tonightOnce({ db, drive: d, storage, now: () => at(2026, 12, 13, 18) });
  assert.deepEqual([r1.code, r1.setName, r1.count, r1.changed], ['ok', '2026-12-13', 3, true]);
  const s1 = loadTonightState(storage);
  assert.equal(s1.setName, '2026-12-13');
  assert.equal(s1.fileModified, fake.myFiles.get(file).modifiedTime);
  assert.equal((await db.getAll('questions')).length, 3);

  const r2 = await tonightOnce({ db, drive: d, storage });
  assert.equal(r2.code, 'same');
  assert.equal(reads(fake).length, 1, '更新時刻が前回と同じなら、中身を取りに行かない');

  fake.touchMy(file, tonightPackText({ day: '2026-12-14', n: 2 }));
  const r3 = await tonightOnce({ db, drive: d, storage });
  assert.deepEqual([r3.code, r3.setName, r3.count], ['ok', '2026-12-14', 2]);
  assert.equal(reads(fake).length, 2);
});

test('1回の確かめ：壊れた新しいファイルは bad（前のパックのまま）。同じ壊れたファイルを何度も読みに行かない。直れば取り込む', async () => {
  const storage = memStorage();
  const db = await freshDb();
  const { fake, file } = driveWithTonight(tonightPackText({ day: '2026-12-13' }));
  const d = tonightDrive(fake);
  await tonightOnce({ db, drive: d, storage });
  fake.touchMy(file, '{"format":1,"id":"tonight"');
  const r = await tonightOnce({ db, drive: d, storage });
  assert.equal(r.code, 'bad');
  assert.match(r.errors[0], /JSON として読めません/);
  assert.deepEqual((await db.get('packs', 'tonight')).sets.map((s) => s.name), ['2026-12-13'], '前のパックのまま');
  assert.equal(loadTonightState(storage).setName, '2026-12-13');
  const n = reads(fake).length;
  const again = await tonightOnce({ db, drive: d, storage });
  assert.equal(again.code, 'bad');
  assert.equal(reads(fake).length, n, '同じ壊れたファイルは読み直さない');
  fake.touchMy(file, tonightPackText({ day: '2026-12-14' }));
  assert.equal((await tonightOnce({ db, drive: d, storage })).code, 'ok');
});

test('1回の確かめ：通信の失敗は結果のコードにする（例外を外に出さない）', async () => {
  const db = await freshDb();
  const { fake } = driveWithTonight();
  const storage = memStorage();
  fake.offline = true;
  assert.equal((await tonightOnce({ db, drive: tonightDrive(fake), storage })).code, 'offline');
  fake.offline = false;
  assert.equal((await tonightOnce({ db, drive: tonightDrive(fake, 'bad-token'), storage })).code, 'login');
  fake.failNext = 500;
  assert.equal((await tonightOnce({ db, drive: tonightDrive(fake), storage })).code, 'http');
  assert.equal(loadTonightState(storage).lastResult.code, 'http');
  for (const c of TONIGHT_CODES) assert.ok(TONIGHT_TEXT[c]?.text, `結果の文がある：${c}`);
});

// ---------------------------------------------------------------- 状態（端末ごと）

test('状態：localStorage の別のキーに、端末ごとに置く。バックアップに入らない。おかしな値は初期値', async () => {
  const storage = memStorage();
  assert.equal(loadTonightState(storage).enabled, false);
  saveTonightState({ enabled: true, accountHint: FAKE_EMAIL, setName: '2026-12-13', count: 3 }, storage);
  assert.ok(storage.map.has(TONIGHT_KEY));
  assert.equal(loadTonightState(storage).accountHint, FAKE_EMAIL);
  assert.deepEqual(sanitizeTonightState({ enabled: 'yes', accountHint: 'x', fileModified: 'no', count: -1, lastResult: { code: 'zzz', at: 1 } }), sanitizeTonightState(null));

  const db = await freshDb();
  await importTonight(db, tonightPackText());
  const b = JSON.stringify(await buildBackup(db, { settings: { dailyGoal: 20, dayStartHour: 4 } }));
  assert.ok(!b.includes(FAKE_EMAIL) && !b.includes('fileModified') && !b.includes('accountHint'), 'バックアップに今夜のパックの設定は入らない');
});

// ---------------------------------------------------------------- ログインの範囲

function authWith(g, scopes) {
  return createGoogleAuth({ clientId: 'test-client', scopes, loadScript: async () => {}, getGoogle: () => g });
}

test('求める範囲：オンにしているものの分だけ（同期＝appdata、今夜のパック＝readonly）', () => {
  const st = memStorage();
  assert.deepEqual(googleScopes(st), []);
  saveSyncState({ enabled: true }, st);
  assert.deepEqual(googleScopes(st), [SCOPE]);
  saveTonightState({ enabled: true }, st);
  assert.deepEqual(googleScopes(st), [SCOPE, SCOPE_READONLY]);
  saveSyncState({ enabled: false }, st);
  assert.deepEqual(googleScopes(st), [SCOPE_READONLY]);
});

test('ログイン：要求のたびに範囲を読む。required は必ず求める。許可された範囲だけを覚える（hasScope）', async () => {
  const asked = [];
  let scopes = [SCOPE];
  const g = fakeGoogle({ onRequest: (o) => asked.push(o.scope) });
  const auth = authWith(g, () => scopes);
  await auth.ready();
  await auth.request();
  assert.deepEqual(asked, [SCOPE], '同期だけなら appdata だけ（drive.readonly は求めない）');
  assert.equal(auth.hasScope(SCOPE), true);
  assert.equal(auth.hasScope(SCOPE_READONLY), false);

  let fired = 0;
  auth.onToken(() => (fired += 1));
  await auth.request({ required: [SCOPE_READONLY] });
  assert.equal(asked[1], `${SCOPE} ${SCOPE_READONLY}`, 'オンにするときだけ、readonly を足して求める');
  assert.equal(auth.hasScope(SCOPE_READONLY), true);
  assert.equal(fired, 1, '新しいトークンを知らせる');
  auth.clear();
  assert.equal(auth.hasScope(SCOPE_READONLY), false, '捨てたら範囲も消える');

  scopes = [];
  await auth.request();
  assert.equal(asked[2], SCOPE, 'どれもオフのときは appdata だけ（readonly は求めない）');
});

test('ログイン：許可の画面で readonly のチェックを外した → required なら denied。静かな取り直しなら、許された範囲だけで続ける', async () => {
  const g = fakeGoogle({ scopeOk: (sc) => sc !== SCOPE_READONLY });
  const auth = authWith(g, () => [SCOPE]);
  await auth.ready();
  await assert.rejects(auth.request({ required: [SCOPE_READONLY] }), (e) => e.kind === 'denied' && /ファイルを読む許可/.test(e.message));
  assert.equal(auth.token(), null);
  const auth2 = authWith(g, () => [SCOPE, SCOPE_READONLY]);
  await auth2.ready();
  await auth2.request();
  assert.equal(auth2.hasScope(SCOPE), true);
  assert.equal(auth2.hasScope(SCOPE_READONLY), false, '読む許可のないトークンでは、今夜のパックを読まない');
});

// ---------------------------------------------------------------- オン／オフと通信

function fakeDoc() {
  const handlers = {};
  return { hidden: false, addEventListener: (t, fn) => ((handlers[t] ||= []).push(fn)), handlers };
}

test('オフのとき：権限を求めない・Google のスクリプトを読み込まない・ドライブと通信しない', async () => {
  const prev = globalThis.localStorage;
  globalThis.localStorage = memStorage();
  try {
    const { fake } = driveWithTonight();
    let loaded = 0;
    const asked = [];
    const auth = createGoogleAuth({ clientId: 'c', scopes: () => googleScopes(), loadScript: async () => (loaded += 1), getGoogle: () => (loaded ? fakeGoogle({ onRequest: (o) => asked.push(o.scope) }) : undefined) });
    const db = await freshDb();
    const ctl = createTonightControl({ auth, getDb: () => db, onUpdate: () => {}, fetch: (u, i) => fake.fetch(u, i), doc: fakeDoc() });
    ctl.start();
    assert.equal(await ctl.check('manual'), null);
    assert.equal(ctl.view(), null);
    assert.equal(loaded, 0, 'Google のスクリプトを読み込まない');
    assert.deepEqual(asked, [], '権限を求めない');
    assert.equal(fake.calls.length, 0, 'ドライブと通信しない');
  } finally {
    globalThis.localStorage = prev;
  }
});

test('オンにする：readonly を求めて、すぐ取り込む。オフにすると、トークンを捨てて読みに行かない', async () => {
  const prev = globalThis.localStorage;
  globalThis.localStorage = memStorage();
  try {
    const { fake } = driveWithTonight();
    const asked = [];
    const g = fakeGoogle({ onRequest: (o) => asked.push(o.scope) });
    const auth = createGoogleAuth({ clientId: 'c', scopes: () => googleScopes(), loadScript: async () => {}, getGoogle: () => g });
    const db = await freshDb();
    let imported = 0;
    const ctl = createTonightControl({ auth, getDb: () => db, onUpdate: () => {}, onImported: () => (imported += 1), fetch: (u, i) => fake.fetch(u, i), doc: fakeDoc() });
    ctl.start();
    const r = await ctl.enable();
    assert.deepEqual(asked, [SCOPE_READONLY], '同期がオフなら readonly だけ');
    assert.equal(r.code, 'ok');
    assert.equal(imported, 1, '取り込んだら、同期へ知らせる');
    assert.equal(loadTonightState().accountHint, FAKE_EMAIL);
    assert.match(ctl.view().text, /取り込みました（2026-12-13・3問）/);
    assert.equal((await ctl.check('manual')).code, 'same');
    assert.equal(imported, 1, '変わっていなければ知らせない');

    ctl.disable();
    assert.equal(ctl.view(), null);
    assert.equal(auth.token(), null, '読む許可つきのトークンを捨てる');
    const n = fake.calls.length;
    assert.equal(await ctl.check('manual'), null);
    assert.equal(fake.calls.length, n, 'オフにしたら通信しない');
    assert.equal((await db.getAll('questions')).length, 3, '取り込んだ問題は残る');
  } finally {
    globalThis.localStorage = prev;
  }
});
