// 問題パックの同期（js/pack-sync.js と、js/sync-run.js の syncOnce の中のパックの段。設計書 21・同期フェーズD）のテスト。実行：npm test
// 本物の Google にはつながない：偽物のドライブ（tests/fake-drive.mjs）。パック・アカウントはすべて架空
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDrive } from '../js/drive.js';
import { syncOnce } from '../js/sync-run.js';
import { saveSyncState, loadSyncState, addTombstone } from '../js/sync.js';
import { loadSettings, saveSettings } from '../js/settings.js';
import { importPack, validatePack, packHash, packFromRecords, deletePack } from '../js/packs.js';
import {
  compareVersion, planPackSync, packFileName, parsePackFileName, parsePackFile, buildPackFile, localPackList, cleanPackList, ORPHAN_FILE_MS,
} from '../js/pack-sync.js';
import { createFakeDrive, FAKE_EMAIL } from './fake-drive.mjs';
import { at, freshDb, samplePack, samplePackText } from './fixtures.mjs';

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), map: m };
};

/** 擬似の端末（パックは入れない）。同期オン */
async function device(id, name, fake) {
  const db = await freshDb();
  const storage = memStorage();
  saveSyncState({ enabled: true, deviceId: id, deviceName: name, accountHint: FAKE_EMAIL }, storage);
  const settingsStore = memStorage();
  const drive = createDrive({ fetch: (u, i) => fake.fetch(u, i), getToken: () => 'tok-1' });
  return {
    id, db, storage,
    run: (t) => syncOnce({ db, drive, storage, getSettings: () => loadSettings(settingsStore), setSettings: (p) => saveSettings(p, settingsStore), appVersion: '0.9.0', now: () => t }),
    solve: (qid, ts, result = 'ok') => db.put('attempts', { qid, ts, mode: 'practice', result, conf: null, answer: null, ms: 1, runId: null }),
  };
}

/** サンプルを少し変えた版：version を上げ、1問の文を変え、1問を消す */
function sampleV2() {
  const p = samplePack();
  p.version = '2026-12-10';
  p.sets[0].qs[0].q = `${p.sets[0].qs[0].q}（改訂）`;
  p.sets[0].qs.pop();
  return p;
}
const hashOf = (raw) => packHash(validatePack(raw).pack);
const packFiles = (fake) => [...fake.files.values()].filter((f) => f.name.startsWith('pack-')).map((f) => f.name).sort();
const packPosts = (fake) => fake.calls.filter((c) => c.method === 'POST').length;
const packReads = (fake, name) => {
  const ids = new Set([...fake.files.values()].filter((f) => f.name === name).map((f) => f.id));
  return fake.calls.filter((c) => c.method === 'GET' && c.query.includes('alt=media') && ids.has(decodeURIComponent(c.path.split('/').pop()))).length;
};

// ---------------------------------------------------------------- 純粋な部品

test('版の比べ方：数字の部分は数として。日付・1.10 と 1.9・同じ数（先頭の0）', () => {
  assert.ok(compareVersion('2026-12-10', '2026-12-03') > 0);
  assert.ok(compareVersion('1.10', '1.9') > 0);
  assert.ok(compareVersion('2', '10') < 0);
  assert.equal(compareVersion('2026-12-3', '2026-12-03'), 0);
  assert.equal(compareVersion('abc', 'abc'), 0);
  assert.ok(compareVersion('1.0.1', '1.0') > 0);
  assert.ok(compareVersion('b', 'a') > 0);
});

test('ファイル名：pack-<パックID>.<ハッシュ16桁>.json。記録のファイル・ほかの名前はパックではない', () => {
  assert.equal(packFileName('html5-lv2', '0123456789abcdef'), 'pack-html5-lv2.0123456789abcdef.json');
  assert.deepEqual(parsePackFileName('pack-html5-lv2.0123456789abcdef.json'), { packId: 'html5-lv2', hash: '0123456789abcdef' });
  for (const n of ['records-aaaaaaaa0001.json', 'pack-x.123.json', 'pack-X.0123456789abcdef.json', 'pack-a.0123456789abcdef.json.bak']) assert.equal(parsePackFileName(n), null, n);
});

test('ハッシュ：保存した問題から組み立て直すと、取り込んだときと同じハッシュ（更新して消えた問題があっても）', async () => {
  const db = await freshDb();
  await importPack(db, samplePackText());
  const rec = await db.get('packs', 'sample');
  assert.equal(rec.hash, hashOf(samplePackText()));
  assert.match(rec.hash, /^[0-9a-f]{16}$/);
  const again = validatePack(packFromRecords(rec, await db.getAllByIndex('questions', 'packId', 'sample')));
  assert.ok(again.ok);
  assert.equal(packHash(again.pack), rec.hash);

  await importPack(db, JSON.stringify(sampleV2()));
  const rec2 = await db.get('packs', 'sample');
  assert.notEqual(rec2.hash, rec.hash, '中身が変われば、ハッシュも変わる');
  const qs = await db.getAllByIndex('questions', 'packId', 'sample');
  assert.equal(qs.filter((q) => q.removed).length, 1, '消えた問題は removed で残っている');
  assert.equal(packHash(validatePack(packFromRecords(rec2, qs)).pack), rec2.hash, '組み立て直しに、消えた問題は入らない');
  assert.notEqual(hashOf({ ...samplePack(), title: 'ちがう名前' }), rec.hash);
  db.close();
});

test('0.9.0 より前に取り込んだ（ハッシュのない）パック：一覧を作るときに計算して保存する', async () => {
  const db = await freshDb();
  await importPack(db, samplePackText(), { now: 100 });
  const { hash, ...old } = await db.get('packs', 'sample');
  await db.put('packs', old);
  assert.deepEqual(await localPackList(db), [{ packId: 'sample', version: '2026-12-03', at: 100, hash }]);
  assert.equal((await db.get('packs', 'sample')).hash, hash, '保存した');
  db.close();
});

test('パックのファイル：名前と中身が合わない・形式不明・新しすぎる版・壊れたパックは読まない', () => {
  const pack = validatePack(samplePackText()).pack;
  const hash = packHash(pack);
  const good = JSON.stringify(buildPackFile({ pack, hash, at: 5 }));
  const expect = { packId: 'sample', hash };
  assert.equal(parsePackFile(good, expect).ok, true);
  assert.equal(parsePackFile(good, expect).at, 5);
  assert.equal(parsePackFile('{ broken', expect).reason, 'json');
  assert.equal(parsePackFile(JSON.stringify({ format: 'x', version: 1 }), expect).reason, 'format');
  assert.equal(parsePackFile(JSON.stringify({ ...JSON.parse(good), version: 2 }), expect).reason, 'newer');
  assert.equal(parsePackFile(good, { packId: 'sample', hash: 'ffffffffffffffff' }).reason, 'body');
  assert.equal(parsePackFile(JSON.stringify({ ...JSON.parse(good), pack: { ...pack, sets: [] } }), expect).reason, 'body');
  const withFormat = (format) => parsePackFile(JSON.stringify({ ...JSON.parse(good), pack: { ...pack, format } }), expect).reason;
  assert.equal(withFormat(3), 'newer', '知らない新しい形式のパックは、壊れているのではなく、アプリが古い');
  assert.equal(withFormat(0), 'body');
});

const E = (packId, version, at, hash) => ({ packId, version, at, hash });
const F = (id, packId, hash, modifiedTime = 1000) => ({ id, name: packFileName(packId, hash), modifiedTime });
const H1 = '1111111111111111';
const H2 = '2222222222222222';
const H3 = '3333333333333333';

test('計画：この端末にしかない版は送る（ドライブにあれば送らない）', () => {
  const local = [E('p', 'v1', 10, H1)];
  assert.deepEqual(planPackSync({ local, remotes: [], files: [], now: 2000 }).upload, [{ packId: 'p', hash: H1 }]);
  const p2 = planPackSync({ local, remotes: [], files: [F('f1', 'p', H1)], now: 2000 });
  assert.deepEqual([p2.upload, p2.download, p2.removeFiles, p2.removeLocal], [[], [], [], []]);
});

test('計画：ほかの端末の新しい版（ファイルがある）を受け取り、古い版のファイルは消す。ファイルがまだないなら、その回は待つ', () => {
  const local = [E('p', '2026-12-03', 10, H1)];
  const remotes = [{ packs: [E('p', '2026-12-10', 5, H2)] }];
  const p = planPackSync({ local, remotes, files: [F('f1', 'p', H1), F('f2', 'p', H2)], now: 2000 });
  assert.deepEqual(p.download.map((d) => [d.packId, d.hash, d.fileId]), [['p', H2, 'f2']]);
  assert.deepEqual(p.upload, []);
  assert.deepEqual(p.removeFiles, ['f1'], '版が新しい方が勝つ（取り込んだ時刻が古くても）');

  const wait = planPackSync({ local, remotes, files: [F('f1', 'p', H1)], now: 2000 });
  assert.deepEqual([wait.download, wait.upload, wait.removeFiles], [[], [], []], 'ほかの端末がまだ送っていない版は、数えない');
  // この端末にないパックも受け取る
  const fresh = planPackSync({ local: [], remotes, files: [F('f2', 'p', H2)], now: 2000 });
  assert.deepEqual(fresh.download.map((d) => d.hash), [H2]);
});

test('計画：同じ版なら取り込んだ時刻の新しい方。中身が同じ（ハッシュが同じ）なら、何も送らない・受け取らない', () => {
  const p = planPackSync({ local: [E('p', 'v1', 10, H1)], remotes: [{ packs: [E('p', 'v1', 20, H2)] }], files: [F('f1', 'p', H1), F('f2', 'p', H2)], now: 2000 });
  assert.deepEqual(p.download.map((d) => d.hash), [H2]);
  const same = planPackSync({ local: [E('p', 'v1', 10, H1)], remotes: [{ packs: [E('p', 'v1', 20, H1)] }], files: [F('f1', 'p', H1)], now: 2000 });
  assert.deepEqual([same.download, same.upload, same.removeFiles], [[], [], []]);
});

test('計画：ほかの端末の並べる順によらず、同じ計画', () => {
  const remotes = [{ packs: [E('p', 'v2', 5, H2), E('q', 'v1', 1, H3)] }, { packs: [E('p', 'v3', 1, H3)] }];
  const files = [F('f1', 'p', H1), F('f2', 'p', H2), F('f3', 'p', H3), F('f4', 'q', H3)];
  const a = planPackSync({ local: [E('p', 'v1', 99, H1)], remotes, files, now: 2000 });
  const b = planPackSync({ local: [E('p', 'v1', 99, H1)], remotes: [...remotes].reverse(), files: [...files].reverse(), now: 2000 });
  assert.deepEqual(a, b);
  assert.deepEqual(a.download.map((d) => `${d.packId}:${d.hash}`), [`p:${H3}`, `q:${H3}`]);
  assert.deepEqual(a.removeFiles, ['f1', 'f2']);
});

test('計画：墓標より前に取り込んだパックは消す（ファイルも）。墓標よりあとに取り込み直したものは有効', () => {
  const tombstones = [{ packId: 'p', at: 50, qids: [] }];
  const p = planPackSync({ local: [E('p', 'v1', 10, H1)], remotes: [{ packs: [E('p', 'v1', 10, H1)] }], files: [F('f1', 'p', H1)], tombstones, now: 2000 });
  assert.deepEqual(p.removeLocal, ['p']);
  assert.deepEqual([p.download, p.upload], [[], []]);
  assert.deepEqual(p.removeFiles, ['f1']);

  const re = planPackSync({ local: [], remotes: [{ packs: [E('p', 'v1', 60, H2)] }], files: [F('f1', 'p', H1), F('f2', 'p', H2)], tombstones, now: 2000 });
  assert.deepEqual(re.download.map((d) => d.hash), [H2], '取り込み直したパック（墓標よりあと）は受け取る');
  assert.deepEqual(re.removeFiles, [], '知らないファイル（f1）は、1日たつまで消さない');
  const re2 = planPackSync({ local: [E('p', 'v1', 60, H2)], remotes: [{ packs: [E('p', 'v1', 10, H1)] }], files: [F('f1', 'p', H1), F('f2', 'p', H2)], tombstones, now: 2000 });
  assert.deepEqual([re2.removeLocal, re2.download, re2.upload, re2.removeFiles], [[], [], [], ['f1']], '墓標より前の版（f1）は消す');
});

test('計画：同じ名前のファイルの重複は新しい方を残す。どの端末の一覧にもないファイルは1日たってから消す', () => {
  const local = [E('p', 'v1', 10, H1)];
  const dup = planPackSync({ local, remotes: [], files: [F('f1', 'p', H1, 1000), F('f2', 'p', H1, 3000)], now: 5000 });
  assert.deepEqual(dup.removeFiles, ['f1']);
  const young = planPackSync({ local, remotes: [], files: [F('f1', 'p', H1), F('f9', 'x', H3, 1000)], now: 1000 + ORPHAN_FILE_MS });
  assert.deepEqual(young.removeFiles, [], 'ほかの端末が送っている途中かもしれない');
  const old = planPackSync({ local, remotes: [], files: [F('f1', 'p', H1), F('f9', 'x', H3, 1000)], now: 1001 + ORPHAN_FILE_MS });
  assert.deepEqual(old.removeFiles, ['f9']);
});

test('パックの一覧をそろえる：おかしい行は落とし、同じ packId は新しい方', () => {
  assert.deepEqual(
    cleanPackList([E('p', 'v1', 1, H1), E('p', 'v2', 0, H2), { packId: 'BAD', version: 'v', at: 1, hash: H1 }, E('q', 'v', -1, H1), E('r', 'v', 1, 'xyz'), null]),
    [E('p', 'v2', 0, H2)],
  );
});

// ---------------------------------------------------------------- 同期1回（syncOnce）の中で

test('同期：1台で取り込んだパックが、もう1台に自動で入る。同じ中身は1回しか送らない・読まない', async () => {
  const fake = createFakeDrive();
  const A = await device('aaaaaaaa0001', 'PC', fake);
  const B = await device('bbbbbbbb0002', 'スマホ', fake);
  await importPack(A.db, samplePackText(), { now: at(2026, 12, 3) });
  await A.solve('sample:1-001', at(2026, 12, 4));

  const r1 = await A.run(at(2026, 12, 6, 9));
  assert.equal(r1.packs.sent, 1);
  const name = packFileName('sample', hashOf(samplePackText()));
  assert.deepEqual(packFiles(fake), [name]);
  const recA = fake.json('records-aaaaaaaa0001.json');
  assert.deepEqual(recA.packs, [{ packId: 'sample', version: '2026-12-03', at: at(2026, 12, 3), hash: hashOf(samplePackText()) }], '記録のファイルにパックの一覧');

  const r2 = await B.run(at(2026, 12, 6, 10));
  assert.equal(r2.code, 'ok');
  assert.equal(r2.packs.received, 1);
  assert.ok(r2.packsChanged && r2.changed);
  assert.equal(await B.db.count('questions'), 10, 'B にパックが入った');
  const pb = await B.db.get('packs', 'sample');
  assert.equal(pb.importedAt, at(2026, 12, 3), '取り込んだ時刻は、元の端末のまま');
  assert.equal(pb.hash, hashOf(samplePackText()));
  assert.equal((await B.db.getAll('attempts')).length, 1, '記録も入った');
  assert.equal(loadSyncState(B.storage).lastResult.packsIn, 1, '前回の結果に「パックを受け取った」');

  const posts = packPosts(fake);
  for (const [dev, h] of [[A, 11], [B, 12], [A, 13], [B, 14]]) {
    const r = await dev.run(at(2026, 12, 6, h));
    assert.equal(r.packs.sent + r.packs.received, 0, '変わっていなければ、パックは送らない・受け取らない');
  }
  assert.equal(packPosts(fake), posts, 'パックのファイルを作り直さない（記録のファイルは上書き）');
  assert.equal(packReads(fake, name), 1, 'パックのファイルを読んだのは B の1回だけ');
  for (const d of [A, B]) d.db.close();
});

test('同期：パックを更新すると、もう1台も新しい版になる（解いた記録はそのまま）。古い版を取り込んでも、新しい版に戻る', async () => {
  const fake = createFakeDrive();
  const A = await device('aaaaaaaa0001', 'PC', fake);
  const B = await device('bbbbbbbb0002', 'スマホ', fake);
  await importPack(A.db, samplePackText(), { now: at(2026, 12, 3) });
  await A.run(at(2026, 12, 6, 9));
  await B.run(at(2026, 12, 6, 10));
  await B.solve('sample:2-005', at(2026, 12, 6, 11)); // v2 で消える問題
  await B.solve('sample:1-001', at(2026, 12, 6, 11));

  await importPack(A.db, JSON.stringify(sampleV2()), { now: at(2026, 12, 10) });
  await A.run(at(2026, 12, 10, 9));
  const v2name = packFileName('sample', hashOf(sampleV2()));
  assert.deepEqual(packFiles(fake), [v2name], '古い版のファイルは消した');
  const r = await B.run(at(2026, 12, 10, 10));
  assert.equal(r.packs.received, 1);
  const pb = await B.db.get('packs', 'sample');
  assert.equal(pb.version, '2026-12-10');
  assert.match((await B.db.get('questions', 'sample:1-001')).q, /（改訂）$/);
  assert.equal((await B.db.get('questions', 'sample:2-005')).removed, true, '消えた問題は removed（記録と一緒に残す）');
  assert.equal((await B.db.getAll('attempts')).length, 2, 'B の記録はそのまま');

  // B で古い版を取り込み直しても、版の新しい方（A の版）に戻る
  await importPack(B.db, samplePackText(), { now: at(2026, 12, 11) });
  const r2 = await B.run(at(2026, 12, 11, 9));
  assert.equal(r2.packs.received, 1);
  assert.equal((await B.db.get('packs', 'sample')).version, '2026-12-10');
  assert.deepEqual(packFiles(fake), [v2name], '古い版は送らない');
  await A.run(at(2026, 12, 11, 10));
  assert.equal((await A.db.get('packs', 'sample')).version, '2026-12-10');
  for (const d of [A, B]) d.db.close();
});

test('同期：パックの削除はもう1台にも効く（パック・記録・ファイル）。そのあとで取り込み直せば、また入る', async () => {
  const fake = createFakeDrive();
  const A = await device('aaaaaaaa0001', 'PC', fake);
  const B = await device('bbbbbbbb0002', 'スマホ', fake);
  await importPack(A.db, samplePackText(), { now: at(2026, 12, 3) });
  await A.run(at(2026, 12, 6, 9));
  await B.run(at(2026, 12, 6, 10));
  await B.solve('sample:1-001', at(2026, 12, 6, 11));
  await B.run(at(2026, 12, 6, 12));

  const del = await deletePack(A.db, 'sample', { tombstone: true, now: at(2026, 12, 7) });
  addTombstone(del.tombstone, A.storage);
  await A.run(at(2026, 12, 7, 1));
  assert.deepEqual(packFiles(fake), [], 'ドライブのパックのファイルも消した');
  const r = await B.run(at(2026, 12, 7, 2));
  assert.equal(r.packs.removed, 1);
  assert.equal(await B.db.count('packs'), 0);
  assert.equal(await B.db.count('questions'), 0, 'B のパックも消えた');
  assert.equal(await B.db.count('attempts'), 0, 'B の記録も消えた');
  assert.equal(loadSyncState(B.storage).lastResult.packsGone, 1);
  await A.run(at(2026, 12, 7, 3));
  assert.equal(await A.db.count('attempts'), 0, '生き返らない');
  assert.equal(await A.db.count('packs'), 0);

  // B で取り込み直す（墓標よりあと）→ A にも入る
  await importPack(B.db, samplePackText(), { now: at(2026, 12, 8) });
  await B.run(at(2026, 12, 8, 1));
  const r2 = await A.run(at(2026, 12, 8, 2));
  assert.equal(r2.packs.received, 1);
  assert.equal(await A.db.count('questions'), 10);
  assert.equal(packFiles(fake).length, 1);
  for (const d of [A, B]) d.db.close();
});

test('同期：壊れたパックのファイルは飛ばして、記録は同期する（前回の結果は pack。自分のパックは壊さない）', async () => {
  const fake = createFakeDrive();
  const A = await device('aaaaaaaa0001', 'PC', fake);
  const B = await device('bbbbbbbb0002', 'スマホ', fake);
  await importPack(A.db, samplePackText(), { now: at(2026, 12, 3) });
  await A.solve('sample:1-001', at(2026, 12, 4));
  await A.run(at(2026, 12, 6, 9));
  const f = [...fake.files.values()].find((x) => x.name.startsWith('pack-'));
  f.content = '{ broken';
  await importPack(B.db, JSON.stringify({ ...samplePack(), version: '2026-12-01' }), { now: at(2026, 12, 1) });
  const r = await B.run(at(2026, 12, 6, 10));
  assert.equal(r.code, 'pack');
  assert.equal(loadSyncState(B.storage).lastResult.code, 'pack');
  assert.equal((await B.db.getAll('attempts')).length, 1, '記録は同期した');
  assert.equal((await B.db.get('packs', 'sample')).version, '2026-12-01', '自分のパックはそのまま');
  f.content = JSON.stringify(buildPackFile({ pack: validatePack(samplePackText()).pack, hash: hashOf(samplePackText()), at: at(2026, 12, 3) }));
  const r2 = await B.run(at(2026, 12, 6, 11));
  assert.equal(r2.code, 'ok');
  assert.equal((await B.db.get('packs', 'sample')).version, '2026-12-03', 'ファイルが直れば受け取る');
  for (const d of [A, B]) d.db.close();
});

test('同期：オフライン（パックを送る途中）→ 記録もファイルも壊さず、次の同期で送る', async () => {
  const fake = createFakeDrive();
  const A = await device('aaaaaaaa0001', 'PC', fake);
  await importPack(A.db, samplePackText(), { now: at(2026, 12, 3) });
  // 一覧と記録の読み込みは通り、パックの作成で通信が切れる
  const orig = fake.fetch;
  fake.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'POST') throw new TypeError('Failed to fetch');
    return orig(url, init);
  };
  const r = await A.run(at(2026, 12, 6, 9));
  assert.equal(r.code, 'offline');
  assert.deepEqual(packFiles(fake), []);
  assert.equal(await A.db.count('questions'), 10);
  fake.fetch = orig;
  const r2 = await A.run(at(2026, 12, 6, 10));
  assert.equal(r2.code, 'ok');
  assert.equal(r2.packs.sent, 1);
  A.db.close();
});
