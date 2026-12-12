// 同期の合体の計算（設計書 21・同期フェーズB）。通信も画面もない純粋な関数（applySyncPlan だけ IndexedDB に書く）
//
// しくみ：端末ごとに自分のファイル records-<端末ID>.json を Google ドライブの appDataFolder に書き、ほかの端末のファイルは読むだけ。
//   ①一覧 → ②ほかの端末のファイルを読む（parseSyncFile）→ ③合体の計画（planSync）→ ④⑤ IndexedDB に入れて srs を作り直す（applySyncPlan）
//   → ⑥自分のファイルを、いまの端末の記録の全部で上書き（buildSyncFile）。①②⑥の通信はフェーズC（js/drive.js）
// 決まり：
// - 解いた記録（attempts）は和集合。同じ記録かどうかは qid + ts（CSV の取り込みと同じ）。すでにある記録が勝つ
//   ただし自信（conf）は、両方にあって違うとき confAt（自信を選んだ時刻。ないものは 0）の新しい方を採る（設計書 24。変わった問題は srs も作り直す）
// - 回（runs）は runId で和集合。すでにある回が勝つ
// - srs は送らない。記録が増えた／減った問題だけ、合体したあとの全部の記録から replay で作り直す
// - 設定（1日の目標・区切り）は項目ごとに、更新時刻の新しい方が勝つ（同じ時刻なら大きい値。どの端末でも同じ結果にするため）
// - 墓標（パックの削除）：{ packId, at, qids }。その時刻より前の、そのパックの記録（qid が qids にあるか「packId:」で始まる）と回は、
//   ほかの端末から入れない・この端末にあれば消す（削除した記録が同期で生き返らない）。時刻より後の記録（取り込み直してから解いた）は有効。
//   墓標は自分のファイルにも入れて広める（墓標を書いた端末のファイルがなくなっても効くように）
// - 自分の端末ID のファイルは合体に使わない（バックアップの読み込みで置き換えた記録が、そのまま自分のファイルになるように）
import { cleanAttempt } from './backup.js';
import { DEFAULT_DAY_START_HOUR, normalizeDayStartHour } from './dates.js';
import { replay } from './srs.js';
import { cleanPackList } from './pack-sync.js';
import { cleanMockSync } from './mock-sync.js';
import { cleanMockConfig } from './mock-config.js';

export const SYNC_FORMAT = 'study-navi-sync';
export const SYNC_VERSION = 1;
export const SYNC_STATE_KEY = 'study-navi:sync';
export const DEVICE_ID_RE = /^[a-z0-9][a-z0-9-]{7,63}$/;
export const MAX_DEVICE_NAME = 30;
export const STALE_DAYS = 30;
export const SYNCED_SETTINGS = Object.freeze(['dailyGoal', 'dayStartHour']);
const FILE_RE = /^records-([a-z0-9][a-z0-9-]{7,63})\.json$/;
const PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const key = (a) => `${a.qid}\u0000${a.ts}`;
const time = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);

// ---------------------------------------------------------------- 端末

/** 新しい端末ID（初回に1度だけ作って、その端末の localStorage に持つ）。16進24文字 */
export function newDeviceId(getRandomValues = (a) => globalThis.crypto.getRandomValues(a)) {
  return [...getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const isDeviceId = (v) => typeof v === 'string' && DEVICE_ID_RE.test(v);

/** 端末名をそろえる（前後の空白を取り、空白の続きは1つに、30文字まで） */
export const cleanDeviceName = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX_DEVICE_NAME) : '');

/** 端末のファイル名 */
export const syncFileName = (deviceId) => `records-${deviceId}.json`;

/** ファイル名 → 端末ID（端末のファイルでなければ null） */
export function deviceIdOfFileName(name) {
  const m = FILE_RE.exec(String(name ?? ''));
  return m ? m[1] : null;
}

/**
 * ドライブの一覧から、端末ごとに使うファイルを1つ選ぶ（Drive は同じ名前のファイルをいくつでも作れるため。設計書 21 のフェーズA の結果 4）
 * いちばん新しい（modifiedTime。同じならファイルの id の大きい方）を使い、残りは extras（消してよい候補）に入れる。端末のファイルでない名前は無視
 * @param {{ id: string, name: string, modifiedTime?: string|number }[]} list
 * @returns {{ files: { id, name, deviceId, modifiedAt }[], extras: { id, name, deviceId, modifiedAt }[] }}
 */
export function pickDeviceFiles(list) {
  const by = new Map();
  for (const f of Array.isArray(list) ? list : []) {
    const deviceId = isObj(f) ? deviceIdOfFileName(f.name) : null;
    if (!deviceId || typeof f.id !== 'string') continue;
    const t = typeof f.modifiedTime === 'number' ? f.modifiedTime : Date.parse(f.modifiedTime ?? '');
    const item = { id: f.id, name: f.name, deviceId, modifiedAt: Number.isFinite(t) ? t : 0 };
    if (!by.has(deviceId)) by.set(deviceId, []);
    by.get(deviceId).push(item);
  }
  const files = [];
  const extras = [];
  for (const deviceId of [...by.keys()].sort()) {
    const list2 = by.get(deviceId).sort((a, b) => b.modifiedAt - a.modifiedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    files.push(list2[0]);
    extras.push(...list2.slice(1));
  }
  return { files, extras };
}

/**
 * 「同期している端末」の一覧（設定に出す）。自分が先頭、ほかは最終同期の新しい順
 * @param {object[]} files parseSyncFile の file（ほかの端末のもの）
 * @param {{ selfId: string, selfName?: string, lastSyncAt?: number|null, now?: number }} self
 * @returns {{ deviceId, name, lastSyncAt: number|null, self: boolean, stale: boolean }[]} stale＝30日以上同期していない（読む対象には残す）
 */
export function syncDevices(files, { selfId, selfName = '', lastSyncAt = null, now = Date.now() }) {
  const stale = (t) => t != null && now - t >= STALE_DAYS * DAY_MS;
  const others = new Map();
  for (const f of files) {
    if (!f || f.deviceId === selfId) continue;
    const prev = others.get(f.deviceId);
    if (!prev || time(f.updatedAt) > prev.lastSyncAt) others.set(f.deviceId, { deviceId: f.deviceId, name: cleanDeviceName(f.deviceName), lastSyncAt: time(f.updatedAt) });
  }
  const list = [...others.values()]
    .sort((a, b) => b.lastSyncAt - a.lastSyncAt || (a.deviceId < b.deviceId ? -1 : 1))
    .map((d) => ({ ...d, self: false, stale: stale(d.lastSyncAt) }));
  return [{ deviceId: selfId, name: cleanDeviceName(selfName), lastSyncAt: lastSyncAt ?? null, self: true, stale: stale(lastSyncAt) }, ...list];
}

// ---------------------------------------------------------------- 墓標

function cleanTombstone(t) {
  if (!isObj(t) || typeof t.packId !== 'string' || !PACK_ID_RE.test(t.packId) || !Number.isFinite(t.at) || t.at < 0) return null;
  const qids = Array.isArray(t.qids) ? [...new Set(t.qids.filter((q) => typeof q === 'string' && q))].sort() : [];
  return { packId: t.packId, at: t.at, qids };
}

/** 墓標をまとめる：同じ packId は、時刻はいちばん新しいもの・qids は全部。packId の順に並べる */
export function mergeTombstones(...lists) {
  const by = new Map();
  for (const list of lists) {
    for (const raw of Array.isArray(list) ? list : []) {
      const t = cleanTombstone(raw);
      if (!t) continue;
      const prev = by.get(t.packId);
      if (!prev) by.set(t.packId, t);
      else by.set(t.packId, { packId: t.packId, at: Math.max(prev.at, t.at), qids: [...new Set([...prev.qids, ...t.qids])].sort() });
    }
  }
  return [...by.values()].sort((a, b) => (a.packId < b.packId ? -1 : 1));
}

/** 墓標の判定の道具を作る。dead(attempt)・deadRun(run) が true なら、その記録・回は消えたもの */
export function tombstoneJudge(tombstones) {
  const list = mergeTombstones(tombstones).map((t) => ({ ...t, prefix: `${t.packId}:`, set: new Set(t.qids) }));
  const byPack = new Map(list.map((t) => [t.packId, t]));
  return {
    dead: (a) => list.some((t) => a.ts < t.at && (t.set.has(a.qid) || a.qid.startsWith(t.prefix))),
    deadRun: (r) => {
      const t = byPack.get(r.packId);
      if (!t) return false;
      const at = Number.isFinite(r.endedAt) ? r.endedAt : Number.isFinite(r.startedAt) ? r.startedAt : 0;
      return at < t.at;
    },
  };
}

// ---------------------------------------------------------------- 設定

/** 同期する設定 { dailyGoal, dayStartHour, updatedAt: { dailyGoal, dayStartHour } } をそろえる。値がおかしい項目は落とす（updatedAt は 0） */
export function cleanSyncSettings(raw) {
  const s = isObj(raw) ? raw : {};
  const u = isObj(s.updatedAt) ? s.updatedAt : {};
  const out = { updatedAt: {} };
  if (Number.isInteger(s.dailyGoal) && s.dailyGoal >= 1 && s.dailyGoal <= 500) out.dailyGoal = s.dailyGoal;
  if (Number.isInteger(s.dayStartHour)) out.dayStartHour = normalizeDayStartHour(s.dayStartHour);
  for (const k of SYNCED_SETTINGS) if (k in out) out.updatedAt[k] = time(u[k]);
  return out;
}

/** 設定の合体：項目ごとに更新時刻の新しい方。同じ時刻なら大きい値（並べる順によらず同じ結果にする） */
export function mergeSettings(local, remotes = []) {
  const all = [cleanSyncSettings(local), ...remotes.map(cleanSyncSettings)];
  const out = { updatedAt: {} };
  for (const k of SYNCED_SETTINGS) {
    let best = null;
    for (const s of all) {
      if (!(k in s)) continue;
      const cand = { v: s[k], at: s.updatedAt[k] };
      if (!best || cand.at > best.at || (cand.at === best.at && cand.v > best.v)) best = cand;
    }
    if (best) {
      out[k] = best.v;
      out.updatedAt[k] = best.at;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 自分のファイル

/**
 * 自分のファイルの中身を作る（いまの端末の記録の全部。attempts の連番 id は入れない。srs は入れない）
 * @param {{ deviceId: string, deviceName?: string, appVersion?: string, now?: number,
 *   attempts: object[], runs: object[], settings: object, tombstones?: object[] }} p
 *   settings は { dailyGoal, dayStartHour, updatedAt: { dailyGoal, dayStartHour } }。
 *   packs は、この端末が持っている問題パックの一覧 [{ packId, version, at, hash }]（パックの同期＝js/pack-sync.js。フェーズD）。
 *   mocks は、模試の途中保存と捨てた回の印 { progress, gone }（js/mock-sync.js。設計書 22）。
 *   mockConfig は、模試ごとの制限時間・合格の目安を画面で上書きした値（js/mock-config.js。設計書 24）
 */
export function buildSyncFile({ deviceId, deviceName = '', appVersion = '', now = Date.now(), attempts, runs, settings, tombstones = [], packs = [], mocks = null, mockConfig = {} }) {
  if (!isDeviceId(deviceId)) throw new RangeError(`端末ID が正しくありません: ${deviceId}`);
  return {
    format: SYNC_FORMAT,
    version: SYNC_VERSION,
    appVersion,
    deviceId,
    deviceName: cleanDeviceName(deviceName),
    updatedAt: now,
    settings: cleanSyncSettings(settings),
    tombstones: mergeTombstones(tombstones),
    packs: cleanPackList(packs),
    mocks: cleanMockSync(mocks, now),
    mockConfig: cleanMockConfig(mockConfig),
    attempts: attempts.map(({ id, ...rest }) => rest),
    runs,
  };
}

/**
 * ほかの端末のファイルを調べる（純粋）。壊れた行は落として数える。形式不明・新しすぎる版は読まない（ok: false）
 * @param {string|object} text ファイルの中身（JSON の文字列か、読み込んだオブジェクト）
 * @returns {{ ok: true, file: object, dropped: { attempts: number, runs: number, tombstones: number } }
 *   | { ok: false, reason: 'json'|'format'|'version'|'newer'|'device'|'body', errors: string[] }}
 *   reason が 'newer' なら「このアプリより新しい版」（アプリの更新を促す）
 */
export function parseSyncFile(text) {
  let raw = text;
  if (typeof text === 'string') {
    try {
      raw = JSON.parse(text.replace(/^﻿/, ''));
    } catch {
      return { ok: false, reason: 'json', errors: ['JSON として読めません（同期のファイルではないようです）'] };
    }
  }
  if (!isObj(raw) || raw.format !== SYNC_FORMAT) return { ok: false, reason: 'format', errors: ['スタディナビの同期のファイルではありません'] };
  if (!Number.isInteger(raw.version) || raw.version < 1) return { ok: false, reason: 'version', errors: ['同期のファイルの版が読めません'] };
  if (raw.version > SYNC_VERSION) return { ok: false, reason: 'newer', errors: ['このアプリより新しい版で書かれた同期のファイルです。アプリを新しくしてください'] };
  if (!isDeviceId(raw.deviceId)) return { ok: false, reason: 'device', errors: ['同期のファイルの端末ID が読めません'] };
  for (const k of ['attempts', 'runs']) if (!Array.isArray(raw[k])) return { ok: false, reason: 'body', errors: [`同期のファイルの中身（${k}）が読めません`] };

  const attempts = [];
  const seen = new Set();
  for (const a of raw.attempts) {
    const clean = cleanAttempt(a);
    if (clean && !seen.has(key(clean))) {
      seen.add(key(clean));
      attempts.push(clean);
    }
  }
  const runIds = new Set();
  const runs = [];
  for (const r of raw.runs) {
    if (isObj(r) && typeof r.runId === 'string' && r.runId && !runIds.has(r.runId)) {
      runIds.add(r.runId);
      runs.push(r);
    }
  }
  const rawTomb = Array.isArray(raw.tombstones) ? raw.tombstones : [];
  const tombstones = mergeTombstones(rawTomb);
  const goodTomb = rawTomb.filter((t) => cleanTombstone(t)).length;
  return {
    ok: true,
    file: {
      deviceId: raw.deviceId,
      deviceName: cleanDeviceName(raw.deviceName),
      appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : '',
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : null,
      settings: cleanSyncSettings(raw.settings),
      tombstones,
      packs: cleanPackList(raw.packs),
      mocks: cleanMockSync(raw.mocks), // 前の版（0.9.x）のファイルにはない → 空
      mockConfig: cleanMockConfig(raw.mockConfig), // 前の版（0.12.x まで）のファイルにはない → 空
      attempts,
      runs,
    },
    dropped: { attempts: raw.attempts.length - attempts.length, runs: raw.runs.length - runs.length, tombstones: rawTomb.length - goodTomb },
  };
}

// ---------------------------------------------------------------- 合体

/** 自信（設計書 24）。正解の記録だけが持つ。sure／unsure 以外は「なし」。confAt＝選んだ時刻（ないものは 0） */
const confValue = (a) => (a.conf === 'sure' || a.conf === 'unsure' ? a.conf : null);

/**
 * 同じ記録（qid＋ts）の自信が両方で違うとき、どちらを採るか。confAt の大きい方（ないものは 0）。
 * 同じ時刻で自信が違えば、文字の大きい方（どの端末でも、どの順でも同じ結果にするため）。両方 0 なら、いまある方（from）のまま
 * @returns {boolean} cand を採るなら true
 */
function betterConf(cand, from) {
  const c = confValue(cand);
  if (!c || cand.result !== 'ok' || from.result !== 'ok') return false; // 自信のない記録・誤答では上書きしない
  const at = time(cand.confAt);
  const cur = time(from.confAt);
  if (at !== cur) return at > cur;
  return at > 0 && c !== confValue(from) && (confValue(from) == null || c > confValue(from));
}

/**
 * 合体の計画（保存はしない。純粋）。ほかの端末のファイルを並べる順によらず、同じ結果になる
 * @param {object} p
 * @param {string} p.selfId 自分の端末ID（このファイルは合体に使わない）
 * @param {{ attempts: object[], runs: object[], settings: object, tombstones?: object[] }} p.local
 *   この端末の記録（attempts は IndexedDB の連番 id つき）、同期する設定、この端末が持っている墓標
 * @param {object[]} p.remotes parseSyncFile の file（ほかの端末のもの）
 * @returns {{
 *   attempts: { add: object[], update: object[]（自信が変わる記録。連番 id つき）, removeIds: number[] }, runs: { add: object[], removeIds: string[] },
 *   srs: { put: object[], remove: string[] }, settings: object, settingsChanged: boolean,
 *   tombstones: object[], changed: boolean,
 *   summary: { files: number, addedAttempts: number, updatedAttempts: number, addedRuns: number, removedAttempts: number, removedRuns: number, deadSkipped: number, srs: number }
 * }}
 */
export function planSync({ selfId, local, remotes }) {
  const others = remotes.filter((f) => f && f.deviceId !== selfId).sort((a, b) => (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0));
  const tombstones = mergeTombstones(local.tombstones, ...others.map((f) => f.tombstones));
  const judge = tombstoneJudge(tombstones);
  const settings = mergeSettings(local.settings, others.map((f) => f.settings));
  const dayStartHour = settings.dayStartHour ?? DEFAULT_DAY_START_HOUR;

  // この端末の記録のうち、墓標で消えるもの
  const removeAttempts = local.attempts.filter((a) => judge.dead(a));
  const removeRuns = local.runs.filter((r) => judge.deadRun(r));
  const removedIds = new Set(removeAttempts.map((a) => a.id));

  // ほかの端末から足すもの（この端末にない qid + ts・runId だけ）
  const have = new Map(local.attempts.map((a) => [key(a), a]));
  const confBest = new Map(); // 両方にある記録のうち、自信を取り替えるもの：キー → { conf, confAt }（いちばん新しい自信）
  const haveRuns = new Set(local.runs.map((r) => r.runId));
  const addAttempts = new Map();
  const addRuns = new Map();
  let deadSkipped = 0;
  for (const f of others) {
    for (const a of f.attempts) {
      const k = key(a);
      if (have.has(k)) {
        // この端末にもある記録：自信は confAt の新しい方（ほかの項目は、この端末のものが勝つ）
        if (!judge.dead(a) && betterConf(a, confBest.get(k) ?? have.get(k))) confBest.set(k, a);
        continue;
      }
      if (addAttempts.has(k)) {
        if (betterConf(a, addAttempts.get(k))) addAttempts.set(k, { ...addAttempts.get(k), conf: a.conf, confAt: a.confAt });
        continue;
      }
      if (judge.dead(a)) {
        deadSkipped += 1;
        continue;
      }
      addAttempts.set(k, a);
    }
    for (const r of f.runs) {
      if (haveRuns.has(r.runId) || addRuns.has(r.runId) || judge.deadRun(r)) continue;
      addRuns.set(r.runId, r);
    }
  }
  const add = [...addAttempts.values()].sort((a, b) => a.ts - b.ts || (a.qid < b.qid ? -1 : a.qid > b.qid ? 1 : 0));

  // 自信が変わるこの端末の記録（墓標で消えるものは除く）
  const updated = new Map(); // 連番 id → 自信を入れ替えた記録
  for (const a of local.attempts) {
    const best = confBest.get(key(a));
    if (best && !removedIds.has(a.id)) updated.set(a.id, { ...a, conf: best.conf, confAt: best.confAt });
  }

  // 記録が増えた／減った／自信が変わった問題の srs を、合体したあとの全部の記録から作り直す
  const touched = new Set([...add, ...removeAttempts, ...updated.values()].map((a) => a.qid));
  const byQid = new Map([...touched].map((q) => [q, []]));
  for (const a of local.attempts) if (byQid.has(a.qid) && !removedIds.has(a.id)) byQid.get(a.qid).push(updated.get(a.id) ?? a);
  for (const a of add) byQid.get(a.qid).push(a);
  const put = [];
  const remove = [];
  for (const qid of [...touched].sort()) {
    const s = replay(byQid.get(qid), dayStartHour);
    if (s) put.push({ qid, ...s });
    else remove.push(qid);
  }

  const before = mergeSettings(local.settings);
  const settingsChanged = SYNCED_SETTINGS.some((k) => before[k] !== settings[k]);
  const tombChanged = JSON.stringify(mergeTombstones(local.tombstones)) !== JSON.stringify(tombstones);
  const runsAdd = [...addRuns.values()].sort((a, b) => (a.runId < b.runId ? -1 : 1));
  return {
    attempts: { add, update: [...updated.values()], removeIds: [...removedIds] },
    runs: { add: runsAdd, removeIds: removeRuns.map((r) => r.runId) },
    srs: { put, remove },
    settings,
    settingsChanged,
    tombstones,
    changed: add.length > 0 || updated.size > 0 || removeAttempts.length > 0 || runsAdd.length > 0 || removeRuns.length > 0 || settingsChanged || tombChanged,
    summary: {
      files: others.length,
      addedAttempts: add.length,
      updatedAttempts: updated.size,
      addedRuns: runsAdd.length,
      removedAttempts: removeAttempts.length,
      removedRuns: removeRuns.length,
      deadSkipped,
      srs: put.length + remove.length,
    },
  };
}

/**
 * 計画を IndexedDB に書く（attempts・runs・srs を1つのトランザクションで。途中で失敗したら何も変わらない）。
 * 設定と墓標は localStorage なので、呼ぶ側が保存する（saveSyncState・saveSettings）
 * @param {object} db db.js の openDb の戻り値
 */
export async function applySyncPlan(db, plan) {
  const { attempts, runs, srs } = plan;
  if (!attempts.add.length && !attempts.update?.length && !attempts.removeIds.length && !runs.add.length && !runs.removeIds.length && !srs.put.length && !srs.remove.length) return;
  await db.write(['attempts', 'runs', 'srs'], (tx) => {
    for (const id of attempts.removeIds) tx.delete('attempts', id);
    for (const r of runs.removeIds) tx.delete('runs', r);
    for (const a of attempts.add) tx.put('attempts', a);
    for (const a of attempts.update ?? []) tx.put('attempts', a);
    for (const r of runs.add) tx.put('runs', r);
    for (const q of srs.remove) tx.delete('srs', q);
    for (const s of srs.put) tx.put('srs', s);
  });
}

// ---------------------------------------------------------------- 端末に持つ同期の状態（localStorage）
// 保存するのは、オンの印・端末ID・端末名・最終同期の時刻・設定の更新時刻・墓標・前回の結果・同期している端末の一覧と、
// アカウントのヒント（メールアドレス。2026-12-06 案1で決定：この端末の localStorage にだけ置く。同期のファイル・バックアップには入れない）。
// トークンは入れない（メモリだけ）。バックアップには入れない（端末ごとのもの）

/** 前回の結果の種類（js/sync-run.js の RESULT_TEXT と合わせる） */
export const RESULT_CODES = Object.freeze(['ok', 'partial', 'pack', 'newer', 'offline', 'login', 'denied', 'popup', 'error', 'save']);
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const MAX_DEVICES = 50;
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

export const DEFAULT_SYNC_STATE = Object.freeze({
  enabled: false, deviceId: null, deviceName: '', lastSyncAt: null, settingsUpdatedAt: Object.freeze({ dailyGoal: 0, dayStartHour: 0 }), tombstones: Object.freeze([]),
  accountHint: null, lastResult: null, devices: Object.freeze([]),
});

function cleanResult(r) {
  if (!isObj(r) || !RESULT_CODES.includes(r.code) || !Number.isFinite(r.at)) return null;
  return { at: r.at, code: r.code, added: count(r.added), removed: count(r.removed), files: count(r.files), skipped: count(r.skipped), packsIn: count(r.packsIn), packsGone: count(r.packsGone), mocksIn: count(r.mocksIn) };
}

function cleanDevices(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const d of list) {
    if (!isObj(d) || !isDeviceId(d.deviceId) || seen.has(d.deviceId)) continue;
    seen.add(d.deviceId);
    out.push({ deviceId: d.deviceId, name: cleanDeviceName(d.name), lastSyncAt: Number.isFinite(d.lastSyncAt) && d.lastSyncAt > 0 ? d.lastSyncAt : null, unreadable: d.unreadable === true });
    if (out.length >= MAX_DEVICES) break;
  }
  return out;
}

export function sanitizeSyncState(raw) {
  const s = isObj(raw) ? raw : {};
  const u = isObj(s.settingsUpdatedAt) ? s.settingsUpdatedAt : {};
  return {
    enabled: s.enabled === true,
    deviceId: isDeviceId(s.deviceId) ? s.deviceId : null,
    deviceName: cleanDeviceName(s.deviceName),
    lastSyncAt: Number.isFinite(s.lastSyncAt) ? s.lastSyncAt : null,
    settingsUpdatedAt: { dailyGoal: time(u.dailyGoal), dayStartHour: time(u.dayStartHour) },
    tombstones: mergeTombstones(s.tombstones),
    accountHint: typeof s.accountHint === 'string' && EMAIL_RE.test(s.accountHint) ? s.accountHint : null,
    lastResult: cleanResult(s.lastResult),
    devices: cleanDevices(s.devices),
  };
}

/** @param {Storage} [storage] テストでは差し替える */
export function loadSyncState(storage = globalThis.localStorage) {
  try {
    return sanitizeSyncState(JSON.parse(storage.getItem(SYNC_STATE_KEY) || 'null'));
  } catch {
    return sanitizeSyncState(null);
  }
}

/** 変える項目だけ渡す。保存した状態を返す（保存できなくても、返した状態で動かす） */
export function saveSyncState(patch, storage = globalThis.localStorage) {
  const next = sanitizeSyncState({ ...loadSyncState(storage), ...patch });
  try {
    storage.setItem(SYNC_STATE_KEY, JSON.stringify(next));
  } catch {
    /* 保存できない（容量・プライベートモード） */
  }
  return next;
}

/** 端末ID がなければ作って保存する。いまの状態を返す */
export function ensureDeviceId(storage = globalThis.localStorage, getRandomValues) {
  const s = loadSyncState(storage);
  return s.deviceId ? s : saveSyncState({ deviceId: newDeviceId(getRandomValues) }, storage);
}

/**
 * パックの削除の墓標を残す（deletePack(db, id, { tombstone: true }) の返り値の tombstone）。
 * 同期がオフなら残さない（はじめて同期をオンにしたとき、両端末の記録はどちらも消えずに合体する＝設計書 21）
 */
export function addTombstone(tombstone, storage = globalThis.localStorage) {
  const s = loadSyncState(storage);
  if (!s.enabled || !tombstone) return s;
  return saveSyncState({ tombstones: mergeTombstones(s.tombstones, [tombstone]) }, storage);
}

/** 同期する設定（1日の目標・区切り）を変えたら、その項目の更新時刻を記録する */
export function touchSettings(keys, { now = Date.now(), storage = globalThis.localStorage } = {}) {
  const s = loadSyncState(storage);
  const u = { ...s.settingsUpdatedAt };
  for (const k of keys) if (SYNCED_SETTINGS.includes(k)) u[k] = now;
  return saveSyncState({ settingsUpdatedAt: u }, storage);
}

/** 画面の設定と同期の状態から、合体に渡す「同期する設定」を作る */
export const localSyncSettings = (settings, state) => ({ dailyGoal: settings.dailyGoal, dayStartHour: settings.dayStartHour, updatedAt: { ...state.settingsUpdatedAt } });
