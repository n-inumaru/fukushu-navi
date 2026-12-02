// IndexedDB のラッパーのテスト（保存先は fake-indexeddb に差し替える）。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { DB_NAME, deleteDb, openDb, STORE_NAMES } from '../js/db.js';
import { freshDb } from './fixtures.mjs';

test('5つのストアができる', async () => {
  const db = await freshDb();
  assert.deepEqual([...db.raw.objectStoreNames].sort(), [...STORE_NAMES].sort());
  assert.equal(db.raw.name, DB_NAME);
  db.close();
});

test('書く・読む・索引で探す・数える・消す', async () => {
  const db = await freshDb();
  await db.put('questions', { qid: 'a:1', packId: 'a' });
  await db.putMany('questions', [
    { qid: 'a:2', packId: 'a' },
    { qid: 'b:1', packId: 'b' },
  ]);
  assert.deepEqual(await db.get('questions', 'a:1'), { qid: 'a:1', packId: 'a' });
  assert.equal(await db.get('questions', 'zz'), undefined);
  assert.deepEqual((await db.getAllByIndex('questions', 'packId', 'a')).map((q) => q.qid), ['a:1', 'a:2']);
  assert.equal(await db.count('questions'), 3);
  await db.delete('questions', 'a:1');
  assert.equal(await db.count('questions'), 2);
  await db.clear('questions');
  assert.equal(await db.count('questions'), 0);
  db.close();
});

test('attempts は自動連番', async () => {
  const db = await freshDb();
  const keys = await db.putMany('attempts', [
    { qid: 'a:1', ts: 1, result: 'ok' },
    { qid: 'a:1', ts: 2, result: 'ng' },
  ]);
  assert.deepEqual(keys, [1, 2]);
  assert.equal(await db.put('attempts', { qid: 'a:2', ts: 3, result: 'ok' }), 3);
  const all = await db.getAll('attempts');
  assert.deepEqual(all.map((a) => a.id), [1, 2, 3]);
  assert.equal((await db.getAllByIndex('attempts', 'qid', 'a:1')).length, 2);
  db.close();
});

test('まとめて書く：途中で失敗したら全部取り消される', async () => {
  const db = await freshDb();
  await assert.rejects(
    db.write(['questions', 'srs'], (tx) => {
      tx.put('questions', { qid: 'ok:1' });
      tx.put('srs', { notQid: 'キーがない' }); // キーがないので失敗
    }),
  );
  assert.equal(await db.count('questions'), 0);
  // 関数の中で例外が出ても取り消される
  await assert.rejects(
    db.write(['questions'], (tx) => {
      tx.put('questions', { qid: 'ok:2' });
      throw new Error('途中で失敗');
    }),
    /途中で失敗/,
  );
  assert.equal(await db.count('questions'), 0);
  db.close();
});

test('保存先は引数で渡す：別の保存先どうしは混ざらない。閉じて開き直しても残る', async () => {
  const f1 = new IDBFactory();
  const f2 = new IDBFactory();
  const a = await openDb({ factory: f1 });
  const b = await openDb({ factory: f2 });
  await a.put('packs', { id: 'p' });
  assert.equal(await b.count('packs'), 0);
  a.close();
  b.close();
  const a2 = await openDb({ factory: f1 });
  assert.deepEqual(await a2.get('packs', 'p'), { id: 'p' });
  a2.close();
  await deleteDb({ factory: f1 });
  const a3 = await openDb({ factory: f1 });
  assert.equal(await a3.count('packs'), 0);
  a3.close();
  await assert.rejects(openDb({ factory: null }), /IndexedDB が使えません/);
});
