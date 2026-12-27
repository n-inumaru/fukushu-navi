// 問題パックの検証と取り込みのテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importPack, MAX_FIG_CHARS, packFromRecords, packHash, packToRecords, planPackImport, validatePack } from '../js/packs.js';
import { freshDb, samplePack, samplePackText } from './fixtures.mjs';

/** サンプルパックを少し壊して検証し、エラーの文を1つにつなげて返す */
function errorsOf(mutate) {
  const p = samplePack();
  mutate(p);
  const v = validatePack(p);
  assert.equal(v.ok, false, 'エラーになるはず');
  return v.errors.join('\n');
}
const q0 = (p) => p.sets[0].qs[0];

test('サンプルパック（架空の10問）は検証を通る', () => {
  const v = validatePack(samplePackText());
  assert.equal(v.ok, true, v.errors?.join('\n'));
  assert.deepEqual(v.warnings, []);
  assert.equal(v.pack.id, 'sample');
  assert.equal(v.pack.sets[0].qs.length, 10);
  // 3つの形式（単一6・複数2・記述2）が入っている
  assert.equal(v.pack.sets[0].qs.map((q) => q.k).sort().join(''), 'mmssssssww');
  // 先頭に BOM があっても読める
  assert.equal(validatePack(`﻿${samplePackText()}`).ok, true);
});

test('壊れた入力：JSON でない・形が違う・必須の項目がない', () => {
  assert.match(validatePack('{ 壊れた').errors[0], /JSON として読めません/);
  assert.match(validatePack('[1,2]').errors[0], /問題パックの形ではありません/);
  assert.match(validatePack(null).errors[0], /問題パックの形ではありません/);
  assert.match(errorsOf((p) => (p.format = 3)), /format が 1 か 2 ではありません/);
  assert.match(errorsOf((p) => (p.id = 'Sample Pack')), /id は/);
  assert.match(errorsOf((p) => delete p.title), /title/);
  assert.match(errorsOf((p) => delete p.version), /version/);
  assert.match(errorsOf((p) => delete p.exam), /exam（試験の設定）がありません/);
  assert.match(errorsOf((p) => (p.sets = [])), /sets（問題のセット）がありません/);
  assert.match(errorsOf((p) => (p.sets[0].qs = [])), /qs（問題）がありません/);
  assert.match(errorsOf((p) => p.sets.push({ ...p.sets[0] })), /セットの名前「サンプル1」が重複/);
});

test('壊れた入力：試験の設定', () => {
  assert.match(errorsOf((p) => (p.exam.areas = [])), /exam.areas（大分類）がありません/);
  assert.match(errorsOf((p) => (p.exam.areas = [['1']])), /exam.areas の1番目/);
  assert.match(errorsOf((p) => p.exam.areas.push(['1', '重複'])), /頭のID「1」が重複/);
  assert.match(errorsOf((p) => (p.exam.topics['9.1'] = 'どこにも入らない')), /「9.1」が、どの大分類にも入りません/);
  assert.match(errorsOf((p) => (p.exam.weights['1.1'] = -1)), /0 以上の数/);
  assert.match(errorsOf((p) => (p.exam.pass = 70)), /exam.pass/);
  assert.match(errorsOf((p) => (p.exam.limitMin = '10分')), /exam.limitMin/);
});

test('壊れた入力：問題（場所と問題IDがわかる）', () => {
  assert.match(errorsOf((p) => (q0(p).id = 'other:1-001')), /「サンプル1」の1問目.*「sample:」で始まる/);
  assert.match(errorsOf((p) => (p.sets[0].qs[1].id = 'sample:1-001')), /問題ID sample:1-001 が重複/);
  assert.match(errorsOf((p) => (q0(p).t = '1.9')), /小分類「1.9」が exam.topics にありません/);
  assert.match(errorsOf((p) => (q0(p).k = 'x')), /k（形式）/);
  assert.match(errorsOf((p) => (q0(p).q = '  ')), /q（問題文）がありません/);
  assert.match(errorsOf((p) => (q0(p).o = ['1つだけ'])), /o（選択肢）は2〜10個/);
  assert.match(errorsOf((p) => (q0(p).a = [0, 1])), /単一選択（s）の正解は1つ/);
  assert.match(errorsOf((p) => (q0(p).a = [4])), /a（正解）は、選択肢の番号/);
  assert.match(errorsOf((p) => (q0(p).a = ['0'])), /a（正解）は、選択肢の番号/);
  assert.match(errorsOf((p) => (p.sets[0].qs[4].a = [0, 0])), /重複なし/);
  assert.match(errorsOf((p) => (q0(p).w = ['短い'])), /w（選択肢ごとの解説）は、選択肢と同じ数/);
  assert.match(errorsOf((p) => (p.sets[0].qs[2].a = [3])), /記述（w）の a（正解）は、受け付ける文字列/);
  assert.match(errorsOf((p) => (q0(p).e = 5)), /e は文字列/);
  assert.match(errorsOf((p) => (q0(p).fix = 'yes')), /fix は true か false/);
  assert.match(errorsOf((p) => (p.sets[0].qs[3] = 'ただの文字')), /4問目：問題の形ではありません/);
  // まちがいが多くても、一覧は長くなりすぎない
  const many = errorsOf((p) => p.sets[0].qs.forEach((q) => (q.k = 'x')));
  assert.equal(many.split('\n').length, 10);
  const huge = samplePack();
  huge.sets[0].qs = Array.from({ length: 50 }, (_, i) => ({ id: `sample:x${i}`, t: '1.1', k: 'x', q: 'q' }));
  const v = validatePack(huge);
  assert.equal(v.errors.length, 31);
  assert.match(v.errors[30], /ほかにも/);
});

test('きれいにする：知らない項目は落として知らせる。複数選択の正解は小さい順にそろえる', () => {
  const p = samplePack();
  q0(p).secret = 'x';
  p.exam.unknownThing = 1;
  p.sets[0].qs[4].a = [4, 0, 2];
  const v = validatePack(p);
  assert.equal(v.ok, true);
  assert.equal('secret' in v.pack.sets[0].qs[0], false);
  assert.equal('unknownThing' in v.pack.exam, false);
  assert.deepEqual(v.pack.sets[0].qs[4].a, [0, 2, 4]);
  assert.ok(v.warnings.some((w) => w.includes('secret')));
  assert.ok(v.warnings.some((w) => w.includes('unknownThing')));
});

test('保存する形：qid・パックID・セットの名前・セットの中の番号', () => {
  const { pack } = validatePack(samplePack());
  const rec = packToRecords(pack, { now: 1000 });
  assert.deepEqual(rec.pack.sets, [{ name: 'サンプル1', count: 10 }]);
  assert.equal(rec.pack.importedAt, 1000);
  const q = rec.questions[5];
  assert.equal(q.qid, 'sample:2-001');
  assert.equal(q.packId, 'sample');
  assert.equal(q.setName, 'サンプル1');
  assert.equal(q.no, 6);
  assert.equal(q.order, 5);
  assert.equal(q.removed, false);
  assert.equal('id' in q, false);
});

test('取り込み直し：同じ qid は上書き、消えた問題は removed にして残す', () => {
  const { pack } = validatePack(samplePack());
  const first = planPackImport(pack, []);
  assert.deepEqual(first.summary, { isUpdate: false, added: 10, updated: 0, unchanged: 0, removed: 0, total: 10 });

  const p2 = samplePack();
  p2.sets[0].qs[0].e = '解説を直した';
  p2.sets[0].qs.splice(9, 1); // 最後の問題を消す
  p2.sets[0].qs.push({ ...p2.sets[0].qs[1], id: 'sample:3-001' }); // 新しい問題
  const second = planPackImport(validatePack(p2).pack, first.questions);
  assert.deepEqual(second.summary, { isUpdate: true, added: 1, updated: 1, unchanged: 8, removed: 1, total: 10 });
  const gone = second.questions.find((q) => q.qid === 'sample:2-005');
  assert.equal(gone.removed, true);
  assert.equal(second.questions.length, 11);
});

test('IndexedDB に取り込む：2回目は更新として扱われ、履歴はそのまま', async () => {
  const db = await freshDb();
  const r1 = await importPack(db, samplePackText(), { now: 1 });
  assert.equal(r1.ok, true);
  assert.equal(r1.added, 10);
  await db.put('attempts', { qid: 'sample:1-001', ts: 5, result: 'ok' });

  const p2 = samplePack();
  p2.sets[0].qs.pop();
  const r2 = await importPack(db, p2, { now: 2 });
  assert.deepEqual([r2.isUpdate, r2.added, r2.updated, r2.unchanged, r2.removed], [true, 0, 0, 9, 1]);
  assert.equal((await db.get('packs', 'sample')).importedAt, 2);
  assert.equal((await db.get('questions', 'sample:2-005')).removed, true);
  assert.equal((await db.getAll('questions')).length, 10);
  assert.equal((await db.getAll('attempts')).length, 1);

  // 消えた問題がパックに戻ったら、removed が外れる
  const r3 = await importPack(db, samplePackText(), { now: 3 });
  assert.deepEqual([r3.updated, r3.removed], [1, 0]);
  assert.equal((await db.get('questions', 'sample:2-005')).removed, false);

  // 壊れたパックは書かない
  const bad = await importPack(db, '{}');
  assert.equal(bad.ok, false);
  assert.equal((await db.getAll('packs')).length, 1);
  db.close();
});

// ---- 図（設計書 28） ----
const FIG = { src: 'data:image/png;base64,iVBORw0KGgo=', alt: '架空の図' };
const figPack = () => {
  const p = samplePack();
  p.format = 2;
  const q = p.sets[0].qs.find((x) => x.k === 's');
  q.f = [{ ...FIG }];
  q.of = q.o.map((_, i) => (i === 0 ? null : { ...FIG, alt: `図${i}` }));
  return { p, q };
};

test('図：正しい図は残り、取り込んで組み立て直しても同じハッシュ', async () => {
  const { p, q } = figPack();
  const v = validatePack(p);
  assert.equal(v.ok, true, v.errors?.join('\n'));
  assert.deepEqual(v.warnings, []);
  assert.equal(v.pack.format, 2);
  const db = await freshDb();
  assert.equal((await importPack(db, p)).ok, true);
  const qs = await db.getAllByIndex('questions', 'packId', 'sample');
  const saved = qs.find((x) => x.qid === q.id);
  assert.deepEqual(saved.f, q.f);
  assert.deepEqual(saved.of, q.of);
  const again = validatePack(packFromRecords(await db.get('packs', 'sample'), qs));
  assert.equal(again.ok, true);
  assert.equal(packHash(again.pack), packHash(v.pack));
  assert.equal((await importPack(db, p)).updated, 0);
  q.f[0].alt = '別の説明';
  assert.equal((await importPack(db, p)).updated, 1, '図だけ変わっても更新になる');
});

test('図：図がないパックは今までどおり format 1（ハッシュも変わらない）', () => {
  assert.equal(validatePack(samplePack()).pack.format, 1);
  assert.equal(validatePack({ ...samplePack(), format: 2 }).pack.format, 1);
});

test('図：format 1 のまま・外の URL・SVG・説明なし・数ちがい・大きすぎは断る', () => {
  const bad = (mutate) => {
    const { p, q } = figPack();
    mutate(q, p);
    const v = validatePack(p);
    assert.equal(v.ok, false);
    return v.errors.join('\n');
  };
  assert.match(bad((q, p) => (p.format = 1)), /format を 2 に/);
  for (const src of ['https://example.com/a.png', 'data:image/svg+xml;base64,AAAA', 'data:image/png;base64,AA" onerror="x', `data:image/png;base64,${'A'.repeat(MAX_FIG_CHARS)}`]) assert.match(bad((q) => (q.f[0].src = src)), /f（問題の図）/);
  assert.match(bad((q) => delete q.f[0].alt), /f（問題の図）/);
  assert.match(bad((q) => (q.f = [])), /f（問題の図）/);
  assert.match(bad((q) => (q.f = Array(5).fill(FIG))), /f（問題の図）/);
  assert.match(bad((q) => q.of.pop()), /of（選択肢の図）/);
  assert.match(bad((q) => (q.of = q.of.map(() => null))), /of（選択肢の図）/);
});
