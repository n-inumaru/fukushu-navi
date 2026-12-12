// 模試ごとの制限時間・合格の目安（設計書 24 フェーズ2。js/mock-config.js と、packs・mock・backup・sync の対応）のテスト。実行：npm test
// 本物の Google にはつながない（偽物のドライブ）。データはすべて架空（サンプルパック）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePack, packToRecords, packFromRecords, packHash, importPack, deletePack } from '../js/packs.js';
import {
  cleanMockConfig, configKey, effectiveValues, loadMockConfig, MOCK_CONFIG_KEY, mergeMockConfig, packValues, pruneMockConfig, resetOverride,
  saveMockConfig, setOverride, syncMockConfig,
} from '../js/mock-config.js';
import { gradeMock, mockRecords, mockSets, newProgress, rebuildGrade } from '../js/mock.js';
import { buildBackup, parseBackup } from '../js/backup.js';
import { addTombstone, buildSyncFile, parseSyncFile, saveSyncState } from '../js/sync.js';
import { syncOnce } from '../js/sync-run.js';
import { createDrive } from '../js/drive.js';
import { loadSettings, saveSettings } from '../js/settings.js';
import { createFakeDrive, FAKE_EMAIL } from './fake-drive.mjs';
import { freshDb, samplePack, samplePackText } from './fixtures.mjs';

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), raw: m };
};

/** サンプルを2つのセット（6問・4問）に分けたパック。set1・set2 に limitMin・pass を足せる */
function twoSets({ exam = {}, set1 = {}, set2 = {} } = {}) {
  const p = samplePack();
  const qs = p.sets[0].qs;
  p.exam = { ...p.exam, ...exam };
  if (exam.limitMin === undefined && 'limitMin' in exam) delete p.exam.limitMin;
  if (exam.pass === undefined && 'pass' in exam) delete p.exam.pass;
  p.sets = [
    { name: '模試1', ...set1, qs: qs.slice(0, 6) },
    { name: '模試2', ...set2, qs: qs.slice(6) },
  ];
  return p;
}

const recordsOf = (raw) => {
  const v = validatePack(raw);
  assert.ok(v.ok, JSON.stringify(v.errors));
  const rec = packToRecords(v.pack, { now: 0 });
  return { pack: rec.pack, questions: rec.questions, byQid: new Map(rec.questions.map((q) => [q.qid, q])), clean: v.pack };
};

// =====================================================================
// パックの検証・保存
// =====================================================================

test('パック：sets[].limitMin・pass は省略できる。書けば正しい値だけ通って、保存する形にも入る', () => {
  const none = validatePack(samplePack());
  assert.ok(none.ok);
  assert.deepEqual(Object.keys(none.pack.sets[0]), ['name', 'qs'], '書かなければ項目は増えない（今のパックのハッシュが変わらない）');
  const v = validatePack(twoSets({ set1: { limitMin: 45, pass: 0.65 }, set2: { pass: 1 } }));
  assert.ok(v.ok);
  assert.deepEqual(Object.keys(v.pack.sets[0]), ['name', 'limitMin', 'pass', 'qs']);
  assert.equal(v.pack.sets[0].limitMin, 45);
  assert.equal(v.pack.sets[1].limitMin, undefined);
  assert.equal(v.pack.sets[1].pass, 1);
  assert.equal(v.pack.format, 1, 'format は 1 のまま');
  const rec = packToRecords(v.pack, { now: 5 });
  assert.deepEqual(rec.pack.sets, [{ name: '模試1', count: 6, limitMin: 45, pass: 0.65 }, { name: '模試2', count: 4, pass: 1 }]);
  assert.deepEqual(packToRecords(none.pack).pack.sets, [{ name: 'サンプル1', count: 10 }], '書かないセットは今までと同じ形');
});

test('パック：sets[].limitMin・pass の検証（範囲外・型違い。どのセットの値かを添える）', () => {
  for (const limitMin of [0, -1, 1441, '30', NaN, null, [30]]) {
    const v = validatePack(twoSets({ set2: { limitMin } }));
    assert.equal(v.ok, false, `limitMin ${JSON.stringify(limitMin)}`);
    assert.ok(v.errors.some((m) => m.includes('セット「模試2」') && m.includes('limitMin（制限時間・分）は 1〜1440 の数')), v.errors.join('/'));
  }
  for (const pass of [0, -0.1, 1.01, 70, '0.7', NaN, null]) {
    const v = validatePack(twoSets({ set1: { pass } }));
    assert.equal(v.ok, false, `pass ${JSON.stringify(pass)}`);
    assert.ok(v.errors.some((m) => m.includes('セット「模試1」') && m.includes('pass（合格の目安）は 0 より大きく 1 以下の数')), v.errors.join('/'));
  }
  for (const [limitMin, pass] of [[1, 0.01], [1440, 1], [0.5, 0.5]]) assert.ok(validatePack(twoSets({ set1: { limitMin, pass } })).ok, `${limitMin}・${pass}`);
});

test('パック：保存したものから組み立て直しても、セットの値とハッシュは同じ（同期で別の端末に渡る）', () => {
  const { pack, questions, clean } = recordsOf(twoSets({ exam: { limitMin: 60 }, set1: { limitMin: 45, pass: 0.65 } }));
  const back = packFromRecords(pack, questions);
  assert.deepEqual(back, clean);
  assert.equal(packHash(validatePack(back).pack), packHash(clean));
  assert.notEqual(packHash(recordsOf(twoSets({ exam: { limitMin: 60 }, set1: { limitMin: 46, pass: 0.65 } })).clean), packHash(clean), 'セットの値が変わればハッシュも変わる＝更新として同期される');
});

// =====================================================================
// 値の決まり方
// =====================================================================

test('値の決まり方：上書き → セット → パック全体 → なし（全部の組み合わせ）', () => {
  const layers = (ov, set, pk) => [ov, set, pk];
  // 制限時間：上書き（undefined＝なし・0＝時間制限なし・45）× セット（なし・30）× パック全体（なし・60）
  for (const ov of [undefined, 0, 45]) {
    for (const set of [undefined, 30]) {
      for (const pk of [undefined, 60]) {
        const raw = twoSets({ exam: { limitMin: pk }, set1: set === undefined ? {} : { limitMin: set } });
        const { pack } = recordsOf(raw);
        const cfg = ov === undefined ? {} : { [configKey('sample', '模試1')]: { limitMin: ov, updatedAt: 1 } };
        const v = effectiveValues(pack, '模試1', cfg);
        let expect;
        if (ov !== undefined) expect = ov > 0 ? ov : null;
        else if (set !== undefined) expect = set;
        else expect = pk ?? null;
        assert.equal(v.limitMin, expect, `limitMin：${JSON.stringify(layers(ov, set, pk))}`);
        assert.equal(v.limitSec, expect == null ? null : expect * 60);
        assert.equal(v.packLimitMin, set ?? pk ?? null, 'パックの値（上書きを除いた値）');
        assert.equal(v.overrideLimit, ov !== undefined);
      }
    }
  }
  // 合格の目安：同じ組み合わせ（上書き 0＝目安なし・0.5）
  for (const ov of [undefined, 0, 0.5]) {
    for (const set of [undefined, 0.8]) {
      for (const pk of [undefined, 0.7]) {
        const { pack } = recordsOf(twoSets({ exam: { pass: pk }, set1: set === undefined ? {} : { pass: set } }));
        const cfg = ov === undefined ? {} : { [configKey('sample', '模試1')]: { pass: ov, updatedAt: 1 } };
        const v = effectiveValues(pack, '模試1', cfg);
        const expect = ov !== undefined ? (ov > 0 ? ov : null) : set !== undefined ? set : pk ?? null;
        assert.equal(v.pass, expect, `pass：${JSON.stringify(layers(ov, set, pk))}`);
        assert.equal(v.packPass, set ?? pk ?? null);
        assert.equal(v.overridePass, ov !== undefined);
      }
    }
  }
});

test('値の決まり方：上書きはセットごと・項目ごと。リセットした設定（updatedAt だけ）はパックの値を使う', () => {
  const { pack } = recordsOf(twoSets({ exam: { limitMin: 60, pass: 0.7 }, set2: { limitMin: 20 } }));
  const cfg = { [configKey('sample', '模試1')]: { limitMin: 90, updatedAt: 5 }, [configKey('sample', '模試2')]: { updatedAt: 9 } };
  const a = effectiveValues(pack, '模試1', cfg);
  assert.deepEqual([a.limitMin, a.pass], [90, 0.7], '時間だけ上書き。目安はパックのまま');
  const b = effectiveValues(pack, '模試2', cfg);
  assert.deepEqual([b.limitMin, b.pass, b.overrideLimit, b.overridePass], [20, 0.7, false, false], 'リセット済み＝セットの値');
  assert.deepEqual(packValues(pack, '知らないセット'), { limitMin: 60, pass: 0.7 });
  const other = effectiveValues({ ...pack, id: 'other' }, '模試1', cfg);
  assert.equal(other.overrideLimit, false, 'ほかのパックの同じ名前のセットには効かない');
});

test('mockSets：セットごとの値と上書きが一覧に入る（config なしならパックの値だけ）', () => {
  const { pack, questions } = recordsOf(twoSets({ exam: { limitMin: 60, pass: 0.7 }, set1: { limitMin: 45 }, set2: { pass: 0.9 } }));
  const plain = mockSets({ pack, questions });
  assert.deepEqual(plain.map((s) => [s.name, s.limitSec, s.pass]), [['模試1', 2700, 0.7], ['模試2', 3600, 0.9]]);
  const cfg = setOverride({}, 'sample', '模試2', { limitMin: 0, pass: 0.5 }, 100);
  const sets = mockSets({ pack, questions, config: cfg });
  assert.deepEqual(sets.map((s) => [s.name, s.limitSec, s.pass, s.overrideLimit, s.overridePass]), [['模試1', 2700, 0.7, false, false], ['模試2', null, 0.5, true, true]]);
  assert.deepEqual([sets[1].packLimitMin, sets[1].packPass], [60, 0.9], 'パックの値は上書きと別に持つ（シートに出す）');
});

// =====================================================================
// 保存・上書き・戻す
// =====================================================================

test('模試の設定の保存：壊れた項目は落とす・空なら消す・知らない項目と変なキーは落とす', () => {
  const st = memStorage();
  assert.deepEqual(loadMockConfig(st), {});
  const k1 = configKey('sample', '模試1');
  st.setItem(MOCK_CONFIG_KEY, JSON.stringify({
    [k1]: { limitMin: 45, pass: 0.7, updatedAt: 3, extra: 1 },
    [configKey('sample', '模試2')]: { limitMin: 'x', pass: 2, updatedAt: 4 }, // 項目だけ落とす（リセットの印として残る）
    '["a"]': { limitMin: 10, updatedAt: 1 }, // キーの形が違う
    'not json': { limitMin: 10, updatedAt: 1 },
    [configKey('a', 'b')]: { limitMin: 10 }, // updatedAt がない
    [configKey('a', 'c')]: 'text',
  }));
  assert.deepEqual(loadMockConfig(st), { [k1]: { limitMin: 45, pass: 0.7, updatedAt: 3 }, [configKey('sample', '模試2')]: { updatedAt: 4 } });
  st.setItem(MOCK_CONFIG_KEY, '{ broken');
  assert.deepEqual(loadMockConfig(st), {}, '壊れていても動く');
  assert.equal(saveMockConfig({ [k1]: { limitMin: 45, updatedAt: 1 } }, st), true);
  assert.deepEqual(JSON.parse(st.getItem(MOCK_CONFIG_KEY)), { [k1]: { limitMin: 45, updatedAt: 1 } });
  saveMockConfig({}, st);
  assert.equal(st.getItem(MOCK_CONFIG_KEY), null, '空なら項目ごと消す');
  assert.deepEqual(cleanMockConfig(null), {});
  assert.deepEqual(cleanMockConfig([1]), {});
});

test('上書き：項目ごとに足す・null でパックの値に戻す・updatedAt は必ず進む。「パックの値に戻す」は updatedAt だけ残す', () => {
  let cfg = setOverride({}, 'sample', '模試1', { limitMin: 30 }, 1000);
  const k = configKey('sample', '模試1');
  assert.deepEqual(cfg[k], { limitMin: 30, updatedAt: 1000 });
  cfg = setOverride(cfg, 'sample', '模試1', { pass: 0.5 }, 2000);
  assert.deepEqual(cfg[k], { limitMin: 30, pass: 0.5, updatedAt: 2000 }, '時間はそのまま・目安を足す');
  cfg = setOverride(cfg, 'sample', '模試1', { limitMin: 0 }, 1500);
  assert.deepEqual(cfg[k], { limitMin: 0, pass: 0.5, updatedAt: 2001 }, '時計が戻っていても、前より新しい時刻にする');
  cfg = setOverride(cfg, 'sample', '模試1', { pass: null }, 3000);
  assert.deepEqual(cfg[k], { limitMin: 0, updatedAt: 3000 }, 'null＝その項目だけパックの値に戻す');
  const before = JSON.stringify(cfg);
  cfg = resetOverride(cfg, 'sample', '模試1', 4000);
  assert.deepEqual(cfg[k], { updatedAt: 4000 });
  assert.notEqual(JSON.stringify(cfg), before);
  assert.deepEqual(setOverride({}, 'p', 's', { limitMin: 5000, pass: 3 }, 1)[configKey('p', 's')], { updatedAt: 1 }, '範囲外の値は入れない');
});

test('パックを削除したら、そのパックの模試の設定も消える', () => {
  const st = memStorage();
  let cfg = setOverride({}, 'sample', '模試1', { limitMin: 30 }, 1);
  cfg = setOverride(cfg, 'other', '模試A', { pass: 0.5 }, 2);
  saveMockConfig(cfg, st);
  assert.equal(pruneMockConfig(['sample', 'other'], st), 0);
  assert.equal(pruneMockConfig(['other'], st), 1, 'sample が消えた');
  assert.deepEqual(Object.keys(loadMockConfig(st)), [configKey('other', '模試A')]);
  assert.equal(pruneMockConfig([], st), 1);
  assert.equal(st.getItem(MOCK_CONFIG_KEY), null);
});

// =====================================================================
// 採点・過去の結果
// =====================================================================

test('採点：効いている目安（pass）で判定し、runs に保存する。パック全体の目安を変えても、保存した回の判定は変わらない', () => {
  const { pack, questions, byQid } = recordsOf(twoSets({ exam: { limitMin: 60, pass: 0.9 }, set1: { pass: 0.5 } }));
  const qids = questions.filter((q) => q.setName === '模試1').map((q) => q.qid); // 6問
  const right = (qid) => {
    const q = byQid.get(qid);
    return q.k === 'w' ? q.a[0] : [...q.a];
  };
  const answers = Object.fromEntries(qids.slice(0, 3).map((qid) => [qid, right(qid)])); // 3問正解（50%）
  const eff = effectiveValues(pack, '模試1', {});
  assert.equal(eff.pass, 0.5);
  const progress = { ...newProgress({ pack, setName: '模試1', qids, now: 0, limitSec: eff.limitSec }), answers };
  assert.equal(progress.limitSec, 2700 === eff.limitSec ? 2700 : 3600, 'newProgress に渡した制限時間が入る');
  const rec = mockRecords({ progress, pack, byQid, srs: new Map(), now: 10, pass: eff.pass });
  assert.deepEqual([rec.run.pass, rec.run.passed, rec.grade.need, rec.run.limitSec], [0.5, true, 3, 3600]);
  // pass を渡さなければ、パック全体の目安（今までと同じ）
  const old = mockRecords({ progress, pack, byQid, srs: new Map(), now: 10 });
  assert.deepEqual([old.run.pass, old.run.passed], [0.9, false]);
  // 目安なし（null）を渡せば、比べない
  const none = mockRecords({ progress, pack, byQid, srs: new Map(), now: 10, pass: null });
  assert.deepEqual([none.run.pass, none.run.passed, none.grade.need], [null, null, null]);
  // あとでパックの値・上書きが変わっても、保存した回の結果の画面は解いたときの目安
  const changed = { ...pack, exam: { ...pack.exam, pass: 0.1 }, sets: pack.sets.map((s) => ({ ...s, pass: 1 })) };
  const again = rebuildGrade({ run: rec.run, attempts: rec.attempts, byQid, exam: changed.exam });
  assert.deepEqual([again.pass, again.passed, again.need], [0.5, true, 3]);
  const noneAgain = rebuildGrade({ run: none.run, attempts: none.attempts, byQid, exam: changed.exam });
  assert.deepEqual([noneAgain.pass, noneAgain.passed], [null, null], '目安なしで解いた回は、あとでパックに目安ができても比べない');
  // pass の項目がない古い回だけ、パックの exam.pass
  const { pass, ...oldRun } = rec.run;
  assert.equal(rebuildGrade({ run: oldRun, attempts: rec.attempts, byQid, exam: pack.exam }).pass, 0.9);
});

test('gradeMock：pass を渡せる（渡さなければ exam.pass）', () => {
  const { pack, questions, byQid } = recordsOf(samplePack());
  const qids = questions.map((q) => q.qid);
  const base = { exam: pack.exam, qids, byQid, answers: {} };
  assert.equal(gradeMock(base).pass, 0.7);
  assert.equal(gradeMock({ ...base, pass: 0.2 }).pass, 0.2);
  assert.equal(gradeMock({ ...base, pass: null }).pass, null);
  assert.equal(gradeMock({ ...base, pass: undefined }).pass, 0.7);
});

// =====================================================================
// バックアップ
// =====================================================================

test('バックアップ：模試の設定を書き出し、読み込みで取り出せる。書いていない古いバックアップは null（いまのまま）', async () => {
  const db = await freshDb();
  await importPack(db, samplePackText());
  const cfg = setOverride({}, 'sample', 'サンプル1', { limitMin: 0, pass: 0.5 }, 77);
  const b = await buildBackup(db, { mockConfig: cfg, now: 1 });
  assert.deepEqual(b.mockConfig, cfg);
  const parsed = parseBackup(JSON.stringify(b));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.backup.mockConfig, cfg);
  const empty = parseBackup(JSON.stringify(await buildBackup(db, { now: 1 })));
  assert.deepEqual(empty.backup.mockConfig, {}, '設定がなければ空（読み込むと、いまの設定を空にする）');
  const { mockConfig, ...older } = b;
  assert.equal(parseBackup(JSON.stringify(older)).backup.mockConfig, null);
  const broken = parseBackup(JSON.stringify({ ...b, mockConfig: { [configKey('sample', 'x')]: { limitMin: 'a', updatedAt: 'b' }, ok: 1 } }));
  assert.deepEqual(broken.backup.mockConfig, {}, '壊れた項目は落とす');
});

// =====================================================================
// 同期
// =====================================================================

test('同期のファイル：mockConfig を入れて読める。古い版のファイル（mockConfig なし）は空', () => {
  const cfg = setOverride({}, 'sample', 'サンプル1', { limitMin: 20 }, 9);
  const file = buildSyncFile({ deviceId: 'aaaaaaaa0001', now: 1, attempts: [], runs: [], settings: {}, mockConfig: cfg });
  assert.deepEqual(file.mockConfig, cfg);
  const r = parseSyncFile(JSON.stringify(file));
  assert.ok(r.ok);
  assert.deepEqual(r.file.mockConfig, cfg);
  const { mockConfig, ...older } = file;
  assert.deepEqual(parseSyncFile(JSON.stringify(older)).file.mockConfig, {});
  const bad = parseSyncFile(JSON.stringify({ ...file, mockConfig: { x: 1, [configKey('a', 'b')]: { updatedAt: 1, limitMin: -5 } } }));
  assert.deepEqual(bad.file.mockConfig, { [configKey('a', 'b')]: { updatedAt: 1 } });
});

test('合体：キーごとに updatedAt の新しい方。同じ時刻なら JSON の大きい方。渡す順に依らない。戻した設定は生き返らない', () => {
  const k1 = configKey('sample', '模試1');
  const k2 = configKey('sample', '模試2');
  const A = { [k1]: { limitMin: 30, updatedAt: 100 }, [k2]: { pass: 0.5, updatedAt: 300 } };
  const B = { [k1]: { limitMin: 45, updatedAt: 200 }, [k2]: { updatedAt: 250 } };
  const m = mergeMockConfig(A, B);
  assert.deepEqual(m, { [k1]: { limitMin: 45, updatedAt: 200 }, [k2]: { pass: 0.5, updatedAt: 300 } }, 'キーごとに別々の端末が勝つ');
  assert.deepEqual(mergeMockConfig(B, A), m);
  assert.deepEqual(mergeMockConfig(A, B, A), m);
  // 戻した（リセット：項目なし・updatedAt だけ）ものが、古い上書きに負けない
  const reset = { [k1]: { updatedAt: 500 } };
  assert.deepEqual(mergeMockConfig(A, B, reset)[k1], { updatedAt: 500 });
  assert.deepEqual(mergeMockConfig(reset, A, B)[k1], { updatedAt: 500 });
  // 同じ時刻：JSON の文字列で大きい方（どの順でも同じ）
  const x = { [k1]: { limitMin: 30, updatedAt: 7 } };
  const y = { [k1]: { limitMin: 40, updatedAt: 7 } };
  assert.deepEqual(mergeMockConfig(x, y), mergeMockConfig(y, x));
  assert.equal(mergeMockConfig(x, y)[k1].limitMin, 40);
  assert.deepEqual(mergeMockConfig(A, { [k1]: 'broken', 'not json': { updatedAt: 1 } })[k1], A[k1], '壊れた項目は落とす');
});

test('同期の段 syncMockConfig：ほかの端末の新しい設定が入る・ないパックの設定は入れない（この端末の分も落とす）・変わらなければ保存しない', () => {
  const st = memStorage();
  const k1 = configKey('sample', '模試1');
  const kx = configKey('gone', '模試1');
  saveMockConfig({ [k1]: { limitMin: 30, updatedAt: 100 }, [kx]: { limitMin: 5, updatedAt: 1 } }, st);
  const remotes = [{ mockConfig: { [k1]: { limitMin: 45, updatedAt: 200 } } }, { mockConfig: {} }, {}];
  const r = syncMockConfig({ remotes, packIds: ['sample'], storage: st });
  assert.equal(r.changed, true);
  assert.deepEqual(r.config, { [k1]: { limitMin: 45, updatedAt: 200 } });
  assert.deepEqual(loadMockConfig(st), r.config);
  assert.equal(syncMockConfig({ remotes, packIds: ['sample'], storage: st }).changed, false);
  assert.equal(syncMockConfig({ remotes: [], packIds: ['sample'], storage: st }).changed, false, '相手がいなくても、この端末の設定はそのまま');
});

const ID_A = 'aaaaaaaa0001';
const ID_B = 'bbbbbbbb0002';
const SET = 'サンプル1';

async function device(id, fake) {
  const db = await freshDb();
  await importPack(db, samplePackText());
  const storage = memStorage();
  saveSyncState({ enabled: true, deviceId: id, deviceName: id, accountHint: FAKE_EMAIL }, storage);
  const settingsStore = memStorage();
  const drive = createDrive({ fetch: (u, i) => fake.fetch(u, i), getToken: () => 'tok-1', onAuthError: () => {} });
  return {
    db,
    storage,
    run: () => syncOnce({ db, drive, storage, appVersion: '0.13.0', getSettings: () => loadSettings(settingsStore), setSettings: (p) => saveSettings(p, settingsStore) }),
    config: () => loadMockConfig(storage),
    set: (patch, now) => saveMockConfig(setOverride(loadMockConfig(storage), 'sample', SET, patch, now), storage),
    reset: (now) => saveMockConfig(resetOverride(loadMockConfig(storage), 'sample', SET, now), storage),
  };
}

test('同期1回：A で変えた時間と目安が B に入る。B が新しく変えると A に戻る。戻した設定（パックの値）も伝わって生き返らない', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, fake);
  const B = await device(ID_B, fake);
  const k = configKey('sample', SET);
  A.set({ limitMin: 20, pass: 0.5 }, 1000);
  const ra = await A.run();
  assert.equal(ra.code, 'ok');
  assert.deepEqual(fake.json(`records-${ID_A}.json`).mockConfig, { [k]: { limitMin: 20, pass: 0.5, updatedAt: 1000 } }, '自分のファイルに入る');
  const rb = await B.run();
  assert.equal(rb.changed, true);
  assert.equal(rb.configChanged, true);
  assert.deepEqual(B.config(), { [k]: { limitMin: 20, pass: 0.5, updatedAt: 1000 } });
  // B で時間だけ変える（新しい）→ A に入る。目安は A の値のまま
  B.set({ limitMin: 0 }, 2000);
  await B.run();
  const rA = await A.run();
  assert.equal(rA.configChanged, true);
  assert.deepEqual(A.config()[k], { limitMin: 0, pass: 0.5, updatedAt: 2000 });
  // A で「パックの値に戻す」→ B にも伝わり、B の古い上書きが A に生き返らない
  A.reset(3000);
  await A.run();
  await B.run();
  assert.deepEqual(B.config()[k], { updatedAt: 3000 });
  await A.run();
  assert.deepEqual(A.config()[k], { updatedAt: 3000 });
  const again = await B.run();
  assert.equal(again.configChanged, false, '変わらなければ、画面を描き直さない');
  // 古い版の端末（mockConfig なしのファイル）があっても、同期は続き、この端末の設定はそのまま
  const { mockConfig, ...older } = fake.json(`records-${ID_B}.json`);
  fake.put(`records-${ID_B}.json`, JSON.stringify(older));
  A.set({ pass: 0.9 }, 4000);
  assert.equal((await A.run()).code, 'ok');
  assert.deepEqual(A.config()[k], { pass: 0.9, updatedAt: 4000 });
});

test('同期1回：パックを削除した端末の設定は消え、同期でほかの端末の古い設定が戻ってこない', async () => {
  const fake = createFakeDrive();
  const A = await device(ID_A, fake);
  const B = await device(ID_B, fake);
  A.set({ limitMin: 20 }, 1000);
  await A.run();
  await B.run();
  assert.equal(Object.keys(B.config()).length, 1);
  const del = await deletePack(B.db, 'sample', { tombstone: true, now: Date.now() + 1000 });
  addTombstone(del.tombstone, B.storage); // 同期がオンのときの削除（墓標つき）
  const r = await B.run();
  assert.equal(r.code, 'ok');
  assert.deepEqual(B.config(), {}, 'パックがない端末には入れない');
  await A.run(); // A でもパックが消える（墓標）→ A の設定も消える
  assert.deepEqual(A.config(), {});
  assert.equal((await B.run()).code, 'ok');
  assert.deepEqual(B.config(), {}, '戻ってこない');
  assert.deepEqual(fake.json(`records-${ID_B}.json`).mockConfig, {}, '自分のファイルにも入れない');
});
