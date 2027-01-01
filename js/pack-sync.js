// 問題パックの同期（設計書 21・同期フェーズD）。計画は純粋な関数、DB に書くのは adoptPack・removeLocalPack・localPackList だけ
//
// しくみ：
// - パック本体は、ドライブの appDataFolder に `pack-<パックID>.<ハッシュ>.json` として置く（全端末で共用。ハッシュ＝中身の packHash）
// - 各端末の記録のファイル（records-<端末ID>.json）に、その端末が持っているパックの一覧 `packs: [{ packId, version, at, hash }]` を入れる
//   （at＝取り込んだ時刻。同期で受け取ったパックは、元の端末で取り込んだ時刻のまま）
// - 一覧（ファイル名）と、各端末のパックの一覧だけで「何を受け取る・何を送る」を決める → 中身が変わったときだけ、大きなファイルを送る・読む
// 決まり：
// - 同じ packId は、版（version。数字の部分は数として比べる）の新しい方 → 同じなら取り込んだ時刻の新しい方 → 同じならハッシュの大きい方
//   （どの端末でも同じ結果）。ドライブにファイルがない候補（まだ送っていない端末の分）は、その回は数えない
// - 削除は墓標（js/sync.js の { packId, at, qids }）：墓標の時刻より前に取り込んだパックは、どの端末でも消す。あとで取り込み直したものは有効
// - いらなくなったファイル（古い版・削除したパック・同じ名前の重複）はドライブから消す。どの端末の一覧にもないファイルは、
//   ほかの端末が送っている途中かもしれないので、1日たってから消す
import { validatePack, writePack, packHash, packFromRecords, PACK_FORMAT_FIGS } from './packs.js';

export const PACK_FILE_FORMAT = 'study-navi-pack';
export const PACK_FILE_VERSION = 1;
export const ORPHAN_FILE_MS = 24 * 60 * 60 * 1000;
const PACK_ID = '[a-z0-9][a-z0-9_-]{0,63}';
const PACK_ID_RE = new RegExp(`^${PACK_ID}$`);
const HASH_RE = /^[0-9a-f]{16}$/;
const FILE_RE = new RegExp(`^pack-(${PACK_ID})\\.([0-9a-f]{16})\\.json$`);
const MAX_PACKS = 500;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** パックのファイル名 */
export const packFileName = (packId, hash) => `pack-${packId}.${hash}.json`;

/** ファイル名 → { packId, hash }（パックのファイルでなければ null） */
export function parsePackFileName(name) {
  const m = FILE_RE.exec(String(name ?? ''));
  return m ? { packId: m[1], hash: m[2] } : null;
}

/** 版を比べる（数字の部分は数として：'1.10' > '1.9'、'2026-12-03' < '2026-12-10'）。a が新しければ正 */
export function compareVersion(a, b) {
  const A = String(a ?? '').match(/\d+|\D+/g) || [];
  const B = String(b ?? '').match(/\d+|\D+/g) || [];
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    if (A[i] === undefined) return -1;
    if (B[i] === undefined) return 1;
    const na = /^\d/.test(A[i]);
    const nb = /^\d/.test(B[i]);
    if (na && nb) {
      const x = A[i].replace(/^0+(?=\d)/, '');
      const y = B[i].replace(/^0+(?=\d)/, '');
      if (x.length !== y.length) return x.length - y.length;
      if (x !== y) return x < y ? -1 : 1;
    } else if (A[i] !== B[i]) return A[i] < B[i] ? -1 : 1;
  }
  return 0;
}

/** パックの一覧の1件をそろえる（おかしければ null） */
export function cleanPackEntry(e) {
  if (!isObj(e) || typeof e.packId !== 'string' || !PACK_ID_RE.test(e.packId) || typeof e.hash !== 'string' || !HASH_RE.test(e.hash)) return null;
  if (!Number.isFinite(e.at) || e.at < 0) return null;
  const version = typeof e.version === 'string' ? e.version.slice(0, 200) : typeof e.version === 'number' && Number.isFinite(e.version) ? String(e.version) : '';
  return { packId: e.packId, version, at: e.at, hash: e.hash };
}

/** パックの一覧（記録のファイルの packs）をそろえる。同じ packId は1つ（新しい方） */
export function cleanPackList(list) {
  const by = new Map();
  for (const raw of Array.isArray(list) ? list : []) {
    const e = cleanPackEntry(raw);
    if (!e) continue;
    const prev = by.get(e.packId);
    if (!prev || newer(e, prev) > 0) by.set(e.packId, e);
    if (by.size >= MAX_PACKS) break;
  }
  return [...by.values()].sort((a, b) => (a.packId < b.packId ? -1 : 1));
}

/** どちらが新しいか（a が新しければ正）：版 → 取り込んだ時刻 → ハッシュ */
export function newer(a, b) {
  return compareVersion(a.version, b.version) || a.at - b.at || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0);
}

/**
 * 何を受け取る・送る・消すかの計画（純粋）
 * @param {object} p
 * @param {{ packId, version, at, hash }[]} p.local この端末のパック（localPackList）
 * @param {{ packs?: object[] }[]} p.remotes ほかの端末の記録のファイル（parseSyncFile の file。packs はそろえてあるもの）
 * @param {{ id: string, name: string, modifiedTime?: string|number }[]} p.files ドライブの一覧（全部。パックのファイル以外は無視）
 * @param {{ packId: string, at: number }[]} p.tombstones 墓標（合体したあとのもの。js/sync.js の planSync の tombstones）
 * @param {number} [p.now]
 * @returns {{ download: { packId, hash, fileId, from: object }[], upload: { packId, hash }[], removeLocal: string[], removeFiles: string[] }}
 */
export function planPackSync({ local, remotes, files, tombstones = [], now = Date.now() }) {
  const tomb = new Map();
  for (const t of Array.isArray(tombstones) ? tombstones : []) {
    if (isObj(t) && typeof t.packId === 'string' && Number.isFinite(t.at)) tomb.set(t.packId, Math.max(t.at, tomb.get(t.packId) ?? -Infinity));
  }
  const dead = (e) => tomb.has(e.packId) && e.at < tomb.get(e.packId);

  // ドライブのパックのファイル：packId.hash → いちばん新しいもの。重複は消す
  const onDrive = new Map();
  const removeFiles = new Set();
  for (const f of Array.isArray(files) ? files : []) {
    const p = isObj(f) && typeof f.id === 'string' ? parsePackFileName(f.name) : null;
    if (!p) continue;
    const t = typeof f.modifiedTime === 'number' ? f.modifiedTime : Date.parse(f.modifiedTime ?? '');
    const item = { id: f.id, ...p, modifiedAt: Number.isFinite(t) ? t : 0 };
    const k = `${p.packId}.${p.hash}`;
    const prev = onDrive.get(k);
    if (!prev) onDrive.set(k, item);
    else {
      const keepNew = item.modifiedAt > prev.modifiedAt || (item.modifiedAt === prev.modifiedAt && item.id > prev.id);
      removeFiles.add(keepNew ? prev.id : item.id);
      if (keepNew) onDrive.set(k, item);
    }
  }
  const has = (packId, hash) => onDrive.has(`${packId}.${hash}`);

  const localBy = new Map(cleanPackList(local).map((e) => [e.packId, e]));
  const remoteEntries = remotes.flatMap((r) => cleanPackList(r?.packs));
  const known = new Map(); // packId → その packId で知っているハッシュ
  const remember = (e) => {
    if (!known.has(e.packId)) known.set(e.packId, new Set());
    known.get(e.packId).add(e.hash);
  };
  [...localBy.values(), ...remoteEntries].forEach(remember);

  const packIds = new Set([...localBy.keys(), ...remoteEntries.map((e) => e.packId)]);
  const download = [];
  const upload = [];
  const removeLocal = [];
  const winners = new Map();
  for (const packId of [...packIds].sort()) {
    const mine = localBy.get(packId) ?? null;
    if (mine && dead(mine)) removeLocal.push(packId);
    const cands = [mine, ...remoteEntries.filter((e) => e.packId === packId && has(e.packId, e.hash))].filter((e) => e && !dead(e));
    if (!cands.length) continue;
    const win = cands.reduce((a, b) => (newer(b, a) > 0 ? b : a));
    winners.set(packId, win);
    const holdsWin = mine && !dead(mine) && mine.hash === win.hash;
    if (holdsWin) {
      if (!has(packId, win.hash)) upload.push({ packId, hash: win.hash });
    } else download.push({ packId, hash: win.hash, fileId: onDrive.get(`${packId}.${win.hash}`).id, from: win });
  }

  // いらなくなったファイル
  for (const f of onDrive.values()) {
    const win = winners.get(f.packId);
    if (win && win.hash === f.hash) continue;
    const isKnown = known.get(f.packId)?.has(f.hash);
    const deadPack = tomb.has(f.packId) && !win;
    if ((isKnown && (win || deadPack)) || now - f.modifiedAt > ORPHAN_FILE_MS) removeFiles.add(f.id);
  }
  return { download, upload, removeLocal, removeFiles: [...removeFiles].sort() };
}

/** ドライブに置くパックのファイルの中身 */
export function buildPackFile({ pack, hash, at }) {
  return { format: PACK_FILE_FORMAT, version: PACK_FILE_VERSION, packId: pack.id, hash, at, pack };
}

/**
 * ドライブのパックのファイルを調べる（純粋）
 * @param {string} text
 * @param {{ packId: string, hash: string }} expect ファイル名から読んだもの（中身と合わなければ読まない）
 * @returns {{ ok: true, pack: object, at: number, hash: string } | { ok: false, reason: 'json'|'format'|'newer'|'body', errors: string[] }}
 */
export function parsePackFile(text, expect) {
  let raw;
  try {
    raw = JSON.parse(String(text).replace(/^﻿/, ''));
  } catch {
    return { ok: false, reason: 'json', errors: ['JSON として読めません'] };
  }
  if (!isObj(raw) || raw.format !== PACK_FILE_FORMAT || !Number.isInteger(raw.version) || raw.version < 1) return { ok: false, reason: 'format', errors: ['スタディナビのパックのファイルではありません'] };
  if (raw.version > PACK_FILE_VERSION) return { ok: false, reason: 'newer', errors: ['このアプリより新しい版で書かれたパックのファイルです'] };
  if (raw.packId !== expect.packId || raw.hash !== expect.hash || !Number.isFinite(raw.at) || raw.at < 0) return { ok: false, reason: 'body', errors: ['パックのファイルの中身が、名前と合いません'] };
  // パックの形式（format）が、このアプリの知っている番号より新しい → 壊れているのではなく、アプリが古い
  if (Number.isInteger(raw.pack?.format) && raw.pack.format > PACK_FORMAT_FIGS) return { ok: false, reason: 'newer', errors: ['このアプリより新しい形式の問題パックです'] };
  const v = validatePack(raw.pack);
  if (!v.ok || v.pack.id !== expect.packId) return { ok: false, reason: 'body', errors: v.ok ? ['パックID が違います'] : v.errors };
  return { ok: true, pack: v.pack, at: raw.at, hash: raw.hash };
}

/**
 * この端末のパックの一覧 [{ packId, version, at, hash }]。ハッシュがない（0.9.0 より前に取り込んだ）パックは、
 * 保存した問題から組み立て直してハッシュを計算し、保存しておく
 */
export async function localPackList(db) {
  const packs = await db.getAll('packs');
  const out = [];
  for (const p of packs) {
    let hash = p.hash;
    if (!hash) {
      const v = validatePack(packFromRecords(p, await db.getAllByIndex('questions', 'packId', p.id)));
      if (!v.ok) continue; // 組み立て直せない（ありえないはず）パックは同期しない
      hash = packHash(v.pack);
      await db.put('packs', { ...p, hash });
    }
    out.push({ packId: p.id, version: p.version, at: p.importedAt, hash });
  }
  return cleanPackList(out);
}

/** 送るパックのファイルの中身（文字列）。この端末に、そのパックがなければ null */
export async function packFileText(db, packId) {
  const p = await db.get('packs', packId);
  if (!p) return null;
  const v = validatePack(packFromRecords(p, await db.getAllByIndex('questions', 'packId', packId)));
  if (!v.ok) return null;
  return JSON.stringify(buildPackFile({ pack: v.pack, hash: p.hash || packHash(v.pack), at: p.importedAt }));
}

/** 受け取ったパックを保存する（取り込みと同じ：同じ qid の問題は上書き・消えた問題は removed で残す。記録はそのまま） */
export async function adoptPack(db, { pack, at, hash }) {
  return writePack(db, pack, { now: at, hash });
}

/** 墓標で消えたパックを、この端末から消す（パックと問題。記録・回・srs は、記録の合体の墓標がもう消している） */
export async function removeLocalPack(db, packId) {
  const qs = await db.getAllByIndex('questions', 'packId', packId);
  await db.write(['packs', 'questions'], (tx) => {
    tx.delete('packs', packId);
    for (const q of qs) tx.delete('questions', q.qid);
  });
  return qs.length;
}
