// 今夜のパック（設計書 26）：毎晩 PC で作られる問題パック tonight を、Google ドライブから取り込む
//
// - 検証：ふつうの問題パックの検証（packs.js の validatePack）に加えて、id が tonight・セットが1つだけ
// - 取り込み：packs.js の importPack を通す（同じ qid は上書き・消えた問題は removed で履歴ごと残す＝毎晩上書きしてよい）。
//   壊れていたら何も書かない（前のパックのまま）
// - 状態（localStorage `study-navi:tonight`）：端末ごと。バックアップ・同期には入れない（設定のオン／オフ・アカウントのヒント・
//   前回取り込んだファイルの更新時刻・前回の結果）
// - 1回の確かめ tonightOnce：探す → 前回より新しければ読む → 取り込む。通信は js/drive.js の createTonightDrive だけ
import { validatePack, importPack } from './packs.js';

export const TONIGHT_PACK_ID = 'tonight';
export const TONIGHT_KEY = 'study-navi:tonight';
const MAX_SHOWN_ERRORS = 5;

/** 前回の結果のコード */
export const TONIGHT_CODES = Object.freeze(['ok', 'same', 'none', 'bad', 'big', 'offline', 'login', 'denied', 'http']);

/** 前回の結果の文（error：目立たせて、設定を見てもらう） */
export const TONIGHT_TEXT = Object.freeze({
  ok: { text: '取り込みました', error: false },
  same: { text: '新しい今夜のパックはまだありません', error: false },
  none: { text: 'ドライブに「DS ＞ 復習 ＞ 今夜のパック.json」が見つかりません', error: false },
  bad: { text: '今夜のパックの中身にまちがいがあります（前のパックのままです）', error: true },
  big: { text: '今夜のパックのファイルが大きすぎます（1MB まで。前のパックのままです）', error: true },
  offline: { text: '通信できませんでした（次の機会に確かめます）', error: false },
  login: { text: 'ログインし直してください', error: true },
  denied: { text: 'ドライブのファイルを読む許可がありません（ログインし直して、許可してください）', error: true },
  http: { text: 'ドライブがエラーを返しました（少し待って、もう一度試してください）', error: true },
});

// ---------------------------------------------------------------- 検証と取り込み

/**
 * 今夜のパックとして正しいか（問題パックとして正しい＋ id が tonight＋セットが1つだけ）
 * @returns {{ ok: true, pack: object, warnings: string[] } | { ok: false, errors: string[], warnings: string[] }}
 */
export function checkTonightPack(raw) {
  const v = validatePack(raw);
  if (!v.ok) return v;
  const errors = [];
  // ほかのパック（stat2 など）をドライブのファイルで上書きしないように、id は tonight だけ受け付ける
  if (v.pack.id !== TONIGHT_PACK_ID) errors.push(`id が "${TONIGHT_PACK_ID}" ではありません（${v.pack.id}）`);
  if (v.pack.sets.length !== 1) errors.push(`セットは1つだけにしてください（今夜の分だけ。いまは${v.pack.sets.length}個）`);
  return errors.length ? { ok: false, errors, warnings: v.warnings } : v;
}

/**
 * 今夜のパックを取り込む（検証 → importPack）。壊れていたら何も書かない
 * @returns {Promise<{ ok: true, setName: string, count: number, added: number, updated: number, unchanged: number, removed: number, isUpdate: boolean, warnings: string[] } | { ok: false, errors: string[] }>}
 */
export async function importTonight(db, text, { now = Date.now() } = {}) {
  const v = checkTonightPack(text);
  if (!v.ok) return { ok: false, errors: v.errors };
  const r = await importPack(db, v.pack, { now });
  if (!r.ok) return { ok: false, errors: r.errors };
  const set = v.pack.sets[0];
  return { ...r, setName: set.name, count: set.qs.length };
}

// ---------------------------------------------------------------- 今日タブのカード

/**
 * 今日タブの「今夜のパック」カードの中身。取り込んだ今夜のセットがなければ null
 * @param {{ packs: object[], questions: object[], attempts: object[] }} p
 * @returns {null|{ packId: string, setName: string, count: number, solved: number }}
 */
export function tonightCard({ packs, questions, attempts }) {
  const pack = packs.find((p) => p.id === TONIGHT_PACK_ID);
  const set = pack?.sets?.[pack.sets.length - 1];
  if (!set) return null;
  const qids = new Set(questions.filter((q) => q.packId === TONIGHT_PACK_ID && q.setName === set.name && !q.removed).map((q) => q.qid));
  if (!qids.size) return null;
  const solved = new Set(attempts.filter((a) => qids.has(a.qid)).map((a) => a.qid)).size;
  return { packId: TONIGHT_PACK_ID, setName: set.name, count: qids.size, solved };
}

// ---------------------------------------------------------------- 端末に持つ状態（localStorage）

const DEFAULT_STATE = Object.freeze({
  enabled: false,
  accountHint: null, // ログインのヒント（メール）。この端末にだけ置く
  fileModified: null, // 前回取り込んだファイルの更新時刻（ISO）。これより新しいときだけ取り込む
  badModified: null, // 壊れていたファイルの更新時刻（同じファイルを何度も読みに行かない）
  importedAt: null,
  setName: null,
  count: 0,
  lastResult: null, // { code, at, errors? }
});

const isoOrNull = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);
const numOrNull = (v) => (Number.isFinite(v) && v > 0 ? v : null);

/** 保存してある状態を正しい形にそろえる */
export function sanitizeTonightState(raw) {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const r = s.lastResult;
  const lastResult =
    r && typeof r === 'object' && TONIGHT_CODES.includes(r.code) && numOrNull(r.at)
      ? { code: r.code, at: r.at, ...(Array.isArray(r.errors) ? { errors: r.errors.filter((x) => typeof x === 'string').slice(0, MAX_SHOWN_ERRORS) } : {}) }
      : null;
  return {
    enabled: s.enabled === true,
    accountHint: typeof s.accountHint === 'string' && s.accountHint.includes('@') ? s.accountHint : null,
    fileModified: isoOrNull(s.fileModified),
    badModified: isoOrNull(s.badModified),
    importedAt: numOrNull(s.importedAt),
    setName: typeof s.setName === 'string' && s.setName ? s.setName : null,
    count: Number.isInteger(s.count) && s.count > 0 ? s.count : 0,
    lastResult,
  };
}

export function loadTonightState(storage = globalThis.localStorage) {
  try {
    return sanitizeTonightState(JSON.parse(storage.getItem(TONIGHT_KEY) || 'null'));
  } catch {
    return sanitizeTonightState(null);
  }
}

/** 変える項目だけ渡す。保存した状態を返す */
export function saveTonightState(patch, storage = globalThis.localStorage) {
  const next = sanitizeTonightState({ ...loadTonightState(storage), ...patch });
  try {
    storage.setItem(TONIGHT_KEY, JSON.stringify(next));
  } catch {
    /* 保存できなくても、いまの画面は動かす */
  }
  return next;
}

/** ファイルが、前回取り込んだものより新しいか */
export const isNewerFile = (file, state) => !state.fileModified || Date.parse(file.modifiedTime) > Date.parse(state.fileModified);

// ---------------------------------------------------------------- 1回の確かめ

const KIND_CODE = { offline: 'offline', login: 'login', denied: 'denied', popup: 'login', big: 'big', bad: 'http', notfound: 'none', http: 'http' };

/**
 * 1回確かめる：探す → 前回より新しければ読む → 取り込む。結果は状態に保存して返す（失敗も例外にしない）
 * @param {{ db: object, drive: ReturnType<import('./drive.js').createTonightDrive>, storage?: Storage, now?: () => number }} p
 * @returns {Promise<{ code: string, at: number, errors?: string[], setName?: string, count?: number, added?: number }>}
 */
export async function tonightOnce({ db, drive, storage = globalThis.localStorage, now = () => Date.now() }) {
  const done = (r, patch = {}) => {
    const lastResult = { code: r.code, at: now(), ...(r.errors ? { errors: r.errors.slice(0, MAX_SHOWN_ERRORS) } : {}) };
    saveTonightState({ ...patch, lastResult }, storage);
    return { ...r, at: lastResult.at };
  };
  const failed = (e) => done({ code: KIND_CODE[e?.kind] || 'http' });
  const state = loadTonightState(storage);
  let file;
  try {
    file = await drive.find();
  } catch (e) {
    return failed(e);
  }
  if (!file) return done({ code: 'none' });
  if (!isNewerFile(file, state) || state.badModified === file.modifiedTime) {
    // 新しくない（または、前に壊れていたのと同じファイル）。前回の結果が「壊れていた」なら、それを出し続ける
    return state.badModified === file.modifiedTime ? { code: 'bad', at: state.lastResult?.at ?? now(), errors: state.lastResult?.errors } : done({ code: 'same' });
  }
  let text;
  try {
    text = await drive.read(file);
  } catch (e) {
    return failed(e);
  }
  const r = await importTonight(db, text, { now: now() });
  if (!r.ok) return done({ code: 'bad', errors: r.errors }, { badModified: file.modifiedTime });
  return done(
    { code: 'ok', setName: r.setName, count: r.count, added: r.added, changed: r.added + r.updated + r.removed > 0 || !r.isUpdate },
    { fileModified: file.modifiedTime, badModified: null, importedAt: now(), setName: r.setName, count: r.count },
  );
}
