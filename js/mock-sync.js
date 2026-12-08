// 模試の途中保存の同期（設計書 22）。画面に依存しない（localStorage の保存先は引数で渡せる）
//
// - 途中保存（js/mock.js。localStorage `study-navi:mock`）を、端末のファイル（records-<端末ID>.json）の `mocks` に入れて広める
// - パック＋セットごとに、この端末と全部の端末の途中保存から、editedAt（最後に答え・印・移動をした時刻）の新しいものを1つ選ぶ。
//   同じなら使った時間の多い方、それも同じなら runId の大きい方（どの端末でも同じ結果）
// - 採点した回（runs に runId がある）と、捨てた回（「最初からやり直す」。印 gone）の途中保存は、どの端末でも消す
// - この端末にないパックの途中保存は入れない（この端末の分も消す。模試タブの pruneProgress と同じ）
import { loadAllProgress, progressKey, sanitizeProgress, saveAllProgress } from './mock.js';

export const MOCK_GONE_KEY = 'study-navi:mock-gone';
/** 捨てた回の印を持つ期間と数 */
export const GONE_KEEP_MS = 180 * 24 * 60 * 60 * 1000;
export const GONE_MAX = 500;
/** ほかの端末のファイルから読む途中保存の数の上限（壊れた・大きすぎるファイルの用心） */
const MAX_PROGRESS = 200;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// ---------------------------------------------------------------- 捨てた回の印

/** 印の一覧をそろえる：runId で1つ（時刻は新しい方）・古いもの（now から 180日より前）を落とす・新しい順で 500件まで・runId の順に並べる */
export function cleanGone(list, now = Date.now()) {
  const by = new Map();
  for (const g of Array.isArray(list) ? list : []) {
    if (!isObj(g) || typeof g.runId !== 'string' || !g.runId || g.runId.length > 100 || !Number.isFinite(g.at) || g.at < 0) continue;
    if (now - g.at > GONE_KEEP_MS) continue;
    const prev = by.get(g.runId);
    if (!prev || g.at > prev.at) by.set(g.runId, { runId: g.runId, at: g.at });
  }
  return [...by.values()]
    .sort((a, b) => b.at - a.at || (a.runId < b.runId ? -1 : 1))
    .slice(0, GONE_MAX)
    .sort((a, b) => (a.runId < b.runId ? -1 : 1));
}

/** @param {Storage} [storage] */
export function loadGone(storage = globalThis.localStorage, now = Date.now()) {
  try {
    return cleanGone(JSON.parse(storage.getItem(MOCK_GONE_KEY) || 'null'), now);
  } catch {
    return [];
  }
}

export function saveGone(list, storage = globalThis.localStorage, now = Date.now()) {
  const next = cleanGone(list, now);
  try {
    if (next.length) storage.setItem(MOCK_GONE_KEY, JSON.stringify(next));
    else storage.removeItem(MOCK_GONE_KEY);
  } catch {
    /* 保存できなくても動く（次の同期で、捨てた回が戻ってくることがあるだけ） */
  }
  return next;
}

/** 回を捨てた（「最初からやり直す」）。ほかの端末に残っている同じ回の途中保存も、次の同期で消える */
export function addGone(runId, { storage = globalThis.localStorage, now = Date.now() } = {}) {
  if (typeof runId !== 'string' || !runId) return loadGone(storage, now);
  return saveGone([...loadGone(storage, now), { runId, at: now }], storage, now);
}

// ---------------------------------------------------------------- ファイルの中身

/**
 * 端末のファイルの `mocks` を調べる（壊れたものは落とす）。なければ空
 * @returns {{ progress: object[], gone: { runId: string, at: number }[] }}
 */
export function cleanMockSync(raw, now = Date.now()) {
  const m = isObj(raw) ? raw : {};
  const progress = [];
  const seen = new Set();
  for (const x of Array.isArray(m.progress) ? m.progress.slice(0, MAX_PROGRESS) : []) {
    const p = sanitizeProgress(x);
    if (!p) continue;
    const k = progressKey(p.packId, p.setName);
    if (seen.has(k)) continue; // 1つのファイルには、セットごとに1つだけ
    seen.add(k);
    progress.push(p);
  }
  return { progress, gone: cleanGone(m.gone, now) };
}

/** 自分のファイルに入れる `mocks`（途中保存はキーの順に並べる） */
export function mockSyncPayload(all, gone) {
  return {
    progress: Object.keys(all)
      .sort()
      .map((k) => all[k]),
    gone,
  };
}

// ---------------------------------------------------------------- 合体

/** a が b より新しい途中保存か（editedAt → 使った時間 → runId） */
export function newerProgress(a, b) {
  if (a.editedAt !== b.editedAt) return a.editedAt > b.editedAt;
  if (a.usedMs !== b.usedMs) return a.usedMs > b.usedMs;
  return a.runId > b.runId;
}

/**
 * 合体の計画（保存しない。純粋）
 * @param {object} p
 * @param {Record<string, object>} p.local この端末の途中保存（loadAllProgress の戻り値）
 * @param {object[]} p.localGone この端末の捨てた回の印
 * @param {{ mocks?: { progress: object[], gone: object[] } }[]} p.remotes ほかの端末のファイル（parseSyncFile の file）
 * @param {Iterable<string>} p.runIds 採点した回の runId（合体したあとの runs）
 * @param {Iterable<string>} p.packIds この端末にあるパック
 * @param {number} [p.now]
 * @returns {{ progress: Record<string, object>, gone: object[], changedKeys: string[], adopted: number, changed: boolean }}
 *   changedKeys＝この端末の途中保存が変わった（入った・置き換わった・消えた）キー。adopted＝ほかの端末から入った・置き換わった数
 */
export function planMockSync({ local, localGone = [], remotes = [], runIds = [], packIds = [], now = Date.now() }) {
  const gone = cleanGone([...localGone, ...remotes.flatMap((f) => f?.mocks?.gone ?? [])], now);
  const dead = new Set([...gone.map((g) => g.runId), ...runIds]);
  const packs = new Set(packIds);
  const ok = (p) => p && !dead.has(p.runId) && packs.has(p.packId);

  const best = new Map();
  const consider = (p) => {
    if (!ok(p)) return;
    const k = progressKey(p.packId, p.setName);
    const cur = best.get(k);
    if (!cur || newerProgress(p, cur)) best.set(k, p);
  };
  for (const p of Object.values(local)) consider(p);
  for (const f of remotes) for (const p of f?.mocks?.progress ?? []) consider(p);

  const progress = Object.fromEntries([...best.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
  const keys = new Set([...Object.keys(local), ...Object.keys(progress)]);
  const changedKeys = [];
  let adopted = 0;
  for (const k of [...keys].sort()) {
    const before = local[k];
    const after = progress[k];
    if (before === after) continue;
    if (before && after && JSON.stringify(before) === JSON.stringify(after)) continue;
    changedKeys.push(k);
    if (after) adopted += 1;
  }
  const goneChanged = JSON.stringify(cleanGone(localGone, now)) !== JSON.stringify(gone);
  return { progress, gone, changedKeys, adopted, changed: changedKeys.length > 0 || goneChanged };
}

/**
 * 同期の「模試の途中保存」の段（await をはさまずに、読み直し → 合体 → 保存）。同期の通信の間に、この端末で解き進めた分を上書きしないため
 * @returns {ReturnType<typeof planMockSync>}
 */
export function syncMockProgress({ remotes, runIds, packIds, storage = globalThis.localStorage, now = Date.now() }) {
  const plan = planMockSync({ local: loadAllProgress(storage), localGone: loadGone(storage, now), remotes, runIds, packIds, now });
  if (plan.changedKeys.length) saveAllProgress(plan.progress, storage);
  saveGone(plan.gone, storage, now);
  return plan;
}
