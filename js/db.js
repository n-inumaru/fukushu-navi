// IndexedDB の薄いラッパー（設計書 6）。保存先（IDBFactory）は引数で渡す：
//   アプリ：openDb()（ブラウザの indexedDB）
//   テスト：openDb({ factory: new IDBFactory() })（fake-indexeddb）
//
// ストア：
//   packs      キー id      パックの設定（exam）とセットの一覧
//   questions  キー qid     問題（packId の索引つき）。パックから消えた問題も removed: true で残す
//   srs        キー qid     間隔反復の状態 { qid, due, interval, ease, reps, lapses, last }
//   attempts   自動連番 id  1回解いた記録 { qid, ts, mode, result, conf, answer, ms, runId }
//   runs       キー runId   模試・練習の1回分 { runId, packId, setName, mode, startedAt, endedAt, score, total }

export const DB_NAME = 'study-navi';
export const DB_VERSION = 1;
export const STORE_NAMES = ['packs', 'questions', 'srs', 'attempts', 'runs'];

function upgrade(db) {
  if (!db.objectStoreNames.contains('packs')) db.createObjectStore('packs', { keyPath: 'id' });
  if (!db.objectStoreNames.contains('questions')) {
    db.createObjectStore('questions', { keyPath: 'qid' }).createIndex('packId', 'packId');
  }
  if (!db.objectStoreNames.contains('srs')) db.createObjectStore('srs', { keyPath: 'qid' }).createIndex('due', 'due');
  if (!db.objectStoreNames.contains('attempts')) {
    const s = db.createObjectStore('attempts', { keyPath: 'id', autoIncrement: true });
    s.createIndex('qid', 'qid');
    s.createIndex('ts', 'ts');
    s.createIndex('runId', 'runId');
  }
  if (!db.objectStoreNames.contains('runs')) db.createObjectStore('runs', { keyPath: 'runId' }).createIndex('packId', 'packId');
}

const done = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

// 書き込みの1件ごとの結果。失敗はトランザクション全体の失敗として write が投げるので、
// 1件ごとの Promise を使わなくても「処理されない reject」にならないようにしておく
const quiet = (req) => {
  const p = done(req);
  p.catch(() => {});
  return p;
};

const finished = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('保存を取り消しました'));
  });

/**
 * データベースを開く
 * @param {{ factory?: IDBFactory, name?: string }} [opts]
 */
export async function openDb({ factory = globalThis.indexedDB, name = DB_NAME } = {}) {
  if (!factory) throw new Error('この環境では IndexedDB が使えません');
  const req = factory.open(name, DB_VERSION);
  req.onupgradeneeded = () => upgrade(req.result);
  const db = await done(req);
  // ほかのタブで新しい版が開かれたら、閉じて道を譲る
  db.onversionchange = () => db.close();
  return wrap(db);
}

function wrap(db) {
  const read = async (store, fn) => {
    const tx = db.transaction(store, 'readonly');
    const result = await done(fn(tx.objectStore(store)));
    await finished(tx);
    return result;
  };

  return {
    raw: db,
    get: (store, key) => read(store, (s) => s.get(key)),
    getAll: (store) => read(store, (s) => s.getAll()),
    getAllByIndex: (store, index, value) => read(store, (s) => s.index(index).getAll(value)),
    count: (store) => read(store, (s) => s.count()),
    put: (store, value) => write1(store, (s) => s.put(value)),
    delete: (store, key) => write1(store, (s) => s.delete(key)),
    clear: (store) => write1(store, (s) => s.clear()),

    /** たくさん書く（1つのトランザクション）。書いたキーの配列を返す */
    putMany: async (store, values) => {
      const keys = [];
      await write(store, (tx) => {
        for (const v of values) tx.put(store, v).then((k) => keys.push(k), () => {});
      });
      return keys;
    },

    /**
     * 複数のストアに、まとめて書く。fn の中で tx.put / tx.delete / tx.clear を呼ぶ。
     * 途中で失敗したら、全部取り消される（IndexedDB のトランザクション）
     */
    write: (stores, fn) => write(stores, fn),
    close: () => db.close(),
  };

  async function write1(store, fn) {
    let out;
    await write(store, (tx) => {
      out = quiet(fn(tx.store(store)));
    });
    return out;
  }

  async function write(stores, fn) {
    const tx = db.transaction(stores, 'readwrite');
    const end = finished(tx);
    const api = {
      store: (name) => tx.objectStore(name),
      put: (name, value) => quiet(tx.objectStore(name).put(value)),
      delete: (name, key) => quiet(tx.objectStore(name).delete(key)),
      clear: (name) => quiet(tx.objectStore(name).clear()),
    };
    try {
      fn(api);
    } catch (e) {
      tx.abort();
      await end.catch(() => {});
      throw e;
    }
    await end;
  }
}

/** データベースを消す（テスト・「全部消す」用） */
export function deleteDb({ factory = globalThis.indexedDB, name = DB_NAME } = {}) {
  return done(factory.deleteDatabase(name));
}
