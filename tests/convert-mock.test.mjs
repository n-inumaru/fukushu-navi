// 変換スクリプト（tools/convert-mock.mjs）のテスト。実行：npm test
// 本物の模試（..\html5-lv2-mock）があれば、それも変換して検証する（なければその確認だけ飛ばす）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertMock, DEFAULT_SRC, isInside, main, REPO_ROOT } from '../tools/convert-mock.mjs';
import { packToRecords, validatePack } from '../js/packs.js';

// 架空の小さな模試（config.js と data1.js・data2.js）を一時フォルダーに作る
function fakeMock() {
  const dir = mkdtempSync(join(tmpdir(), 'study-mock-'));
  writeFileSync(
    join(dir, 'config.js'),
    `window.EXAM = { key: 'demo-v1', title: '架空の模試', limitMin: 30, pass: 0.7,
      areas: [['1', '分野1'], ['2', '分野2']], topics: { '1.1': '小1', '2.1': '小2' }, weights: { '1.1': 2, '2.1': 1 } };`,
  );
  const q = (t, extra = '') => `{ t: '${t}', k: 's', q: '問題', o: ['\`A\`', 'B'], a: [0], e: '解説', w: ['正解。', '違う。']${extra} }`;
  writeFileSync(join(dir, 'data1.js'), `window.SETS = window.SETS || {};\nwindow.SETS[1] = { name: '模試1', qs: [${q('1.1')}, ${q('2.1', ', fix: true')}] };`);
  writeFileSync(
    join(dir, 'data2.js'),
    `window.SETS = window.SETS || {};\nwindow.SETS[2] = { name: '模試2', qs: [${q('1.1')}, { t: '2.1', k: 'w', q: '記述', a: ['x'], e: '解説' }] };`,
  );
  return dir;
}

test('模試 → 問題パック：検証を通り、qid は「パックID:模試の番号-問題の番号(3桁)」', () => {
  const dir = fakeMock();
  try {
    const pack = convertMock(dir, { id: 'demo', version: 'v1' });
    const v = validatePack(pack);
    assert.equal(v.ok, true, v.errors?.join('\n'));
    assert.deepEqual(v.warnings, []);
    assert.equal(pack.title, '架空の模試');
    assert.equal(pack.version, 'v1');
    assert.equal('key' in pack.exam, false, 'ブラウザ保存用の key は持ち込まない');
    assert.deepEqual(pack.sets.map((s) => s.name), ['模試1', '模試2']);
    assert.deepEqual(pack.sets.flatMap((s) => s.qs.map((q) => q.id)), ['demo:1-001', 'demo:1-002', 'demo:2-001', 'demo:2-002']);
    assert.equal(pack.sets[0].qs[1].fix, true);
    assert.equal(pack.sets[1].qs[1].k, 'w');
    // version を省くと、ファイルの更新日
    assert.match(convertMock(dir).version, /^\d{4}-\d{2}-\d{2}$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('出力先が Study の中ならエラー。外なら書き出して、その JSON が検証を通る', () => {
  const dir = fakeMock();
  const outDir = mkdtempSync(join(tmpdir(), 'study-out-'));
  try {
    assert.equal(isInside(join(REPO_ROOT, 'x.json'), REPO_ROOT), true);
    assert.equal(isInside(join(REPO_ROOT, '..', 'Study2', 'x.json'), REPO_ROOT), false);
    assert.throws(() => main(['--src', dir, '--out', join(REPO_ROOT, 'samples', 'real.pack.json')], () => {}), /Study の中/);
    assert.equal(existsSync(join(REPO_ROOT, 'samples', 'real.pack.json')), false);
    assert.throws(() => main(['--bad', 'x'], () => {}), /知らない指定/);

    const out = join(outDir, 'sub', 'demo.pack.json');
    const lines = [];
    assert.equal(main(['--src', dir, '--out', out, '--id', 'demo'], (s) => lines.push(s)), out);
    assert.equal(validatePack(readFileSync(out, 'utf8')).ok, true);
    assert.match(lines[0], /2セット・4問/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('壊れた模試は変換しない', () => {
  const dir = mkdtempSync(join(tmpdir(), 'study-mock-'));
  const outDir = mkdtempSync(join(tmpdir(), 'study-out-'));
  try {
    assert.throws(() => convertMock(dir), /config.js がありません/);
    writeFileSync(join(dir, 'config.js'), `window.EXAM = { title: 'x', areas: [['1', 'a']], topics: { '1.1': 'b' } };`);
    writeFileSync(join(dir, 'data1.js'), `window.SETS = { 1: { name: '模試1', qs: [{ t: '9.9', k: 's', q: 'q', o: ['a', 'b'], a: [0] }] } };`);
    assert.throws(() => main(['--src', dir, '--out', join(outDir, 'x.json')], () => {}), /検証を通りませんでした[\s\S]*9\.9/);
    assert.equal(existsSync(join(outDir, 'x.json')), false);
    mkdirSync(join(dir, 'empty'));
    assert.throws(() => convertMock(join(dir, 'empty')), /config.js/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('本物の html5-lv2-mock：6セット・270問が変換でき、検証を通る', { skip: !existsSync(DEFAULT_SRC) && '模試のフォルダーがないので飛ばす' }, () => {
  const pack = convertMock(DEFAULT_SRC);
  const v = validatePack(pack);
  assert.equal(v.ok, true, v.errors?.join('\n'));
  assert.equal(v.pack.id, 'html5-lv2');
  assert.equal(v.pack.sets.length, 6);
  assert.deepEqual(v.pack.sets.map((s) => s.qs.length), [45, 45, 45, 45, 45, 45]);
  const rec = packToRecords(v.pack);
  assert.equal(rec.questions.length, 270);
  assert.equal(new Set(rec.questions.map((q) => q.qid)).size, 270);
  assert.ok(rec.questions.some((q) => q.qid === 'html5-lv2:1-023' && q.setName === '模試1' && q.no === 23));
  assert.ok(rec.questions.some((q) => q.qid === 'html5-lv2:6-045'));
  // 3つの形式がそろっている（単一185・複数68・記述17）
  const kinds = {};
  for (const q of rec.questions) kinds[q.k] = (kinds[q.k] || 0) + 1;
  assert.deepEqual(kinds, { s: 185, m: 68, w: 17 });
});
