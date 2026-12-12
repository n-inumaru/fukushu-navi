// 模試の設定（設計書 24）：セット（＝模試）ごとの制限時間・合格の目安。画面に依存しない（保存先は引数で渡せる）
//
// 値の決まり方（上から順に、最初にあるもの）：
//   ①画面で上書きした値（localStorage `study-navi:mock-config`）→ ②パックの sets[].limitMin・pass → ③パックの exam.limitMin・pass → ④なし
// 保存の形：{ "[packId, setName] の JSON": { limitMin?, pass?, updatedAt } }
//   limitMin：1〜1440 の数、または 0＝時間制限なし。項目がない＝パックの値を使う
//   pass：0 より大きく 1 以下の割合、または 0＝目安と比べない。項目がない＝パックの値を使う
//   「パックの値に戻す」は項目を消して updatedAt だけ残す（同期で、ほかの端末の古い上書きが生き返らないように）
// 同期：自分のファイルの `mockConfig`。キーごとに updatedAt の新しい方が勝つ（同じなら JSON の文字列で大きい方）

export const MOCK_CONFIG_KEY = 'study-navi:mock-config';
/** ほかの端末のファイル・保存してあるものから読む数の上限（壊れた・大きすぎるファイルの用心） */
export const MAX_CONFIG_ENTRIES = 1000;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** 模試の設定のキー（パック＋セット。途中保存のキーと同じ形） */
export const configKey = (packId, setName) => JSON.stringify([packId, setName]);

const okLimit = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1440;
const okPass = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

function keyParts(key) {
  try {
    const a = JSON.parse(key);
    return Array.isArray(a) && a.length === 2 && a.every((x) => typeof x === 'string' && x) ? a : null;
  } catch {
    return null;
  }
}

/** 設定1件を調べる（壊れていたら null。おかしい項目だけ落とす。キーの順は limitMin → pass → updatedAt に固定） */
export function cleanEntry(raw) {
  if (!isObj(raw) || !Number.isFinite(raw.updatedAt) || raw.updatedAt < 0) return null;
  const out = {};
  if (okLimit(raw.limitMin)) out.limitMin = raw.limitMin;
  if (okPass(raw.pass)) out.pass = raw.pass;
  out.updatedAt = raw.updatedAt;
  return out;
}

/** 設定の全部を調べる（壊れた項目は落とす。キーの順に並べる） */
export function cleanMockConfig(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const k of Object.keys(raw).sort().slice(0, MAX_CONFIG_ENTRIES)) {
    if (!keyParts(k)) continue;
    const e = cleanEntry(raw[k]);
    if (e) out[k] = e;
  }
  return out;
}

/** @param {Storage} [storage] */
export function loadMockConfig(storage = globalThis.localStorage) {
  try {
    return cleanMockConfig(JSON.parse(storage.getItem(MOCK_CONFIG_KEY) || 'null'));
  } catch {
    return {};
  }
}

/** 保存する（空なら消す）。保存できなかったら false */
export function saveMockConfig(cfg, storage = globalThis.localStorage) {
  try {
    const clean = cleanMockConfig(cfg);
    if (Object.keys(clean).length) storage.setItem(MOCK_CONFIG_KEY, JSON.stringify(clean));
    else storage.removeItem(MOCK_CONFIG_KEY);
    return true;
  } catch {
    return false;
  }
}

/** a が b より新しい設定か（updatedAt → 同じなら JSON の文字列で大きい方＝どの端末でも同じ結果） */
export function newerEntry(a, b) {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt;
  return JSON.stringify(a) > JSON.stringify(b);
}

/** 設定を合体する（純粋）。キーごとに新しい方。渡す順に依らない */
export function mergeMockConfig(...configs) {
  const out = {};
  for (const cfg of configs) {
    for (const [k, e] of Object.entries(cleanMockConfig(cfg))) {
      if (!out[k] || newerEntry(e, out[k])) out[k] = e;
    }
  }
  return Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]));
}

/**
 * 画面での上書きを書く（純粋。元の設定は変えない）
 * @param {object} cfg
 * @param {string} packId
 * @param {string} setName
 * @param {{ limitMin?: number|null, pass?: number|null }} patch 数＝上書き（0＝なし）、null＝パックの値に戻す。書かなければ、いまのまま
 * @param {number} now updatedAt は max(now, 前の updatedAt + 1)＝時計が戻っていても、同期で必ず新しい方になる
 */
export function setOverride(cfg, packId, setName, patch, now = Date.now()) {
  const k = configKey(packId, setName);
  const prev = cfg[k];
  const next = {};
  for (const f of ['limitMin', 'pass']) {
    const v = f in patch ? patch[f] : prev?.[f];
    if (v == null) continue;
    if (f === 'limitMin' ? okLimit(v) : okPass(v)) next[f] = v;
  }
  next.updatedAt = Math.max(now, (prev?.updatedAt ?? -1) + 1);
  return { ...cfg, [k]: next };
}

/** 「パックの値に戻す」：項目を消して updatedAt だけ残す */
export const resetOverride = (cfg, packId, setName, now = Date.now()) => setOverride(cfg, packId, setName, { limitMin: null, pass: null }, now);

/** 取り込んでいないパックの設定を落とす（パックを削除したあと）。落とした数を足した { config, removed } */
export function pruneConfig(cfg, packIds) {
  const keep = new Set(packIds);
  const out = {};
  let removed = 0;
  for (const [k, e] of Object.entries(cfg)) {
    if (keep.has(keyParts(k)?.[0])) out[k] = e;
    else removed += 1;
  }
  return { config: out, removed };
}

/** 保存してある設定から、取り込んでいないパックのものを消す。消した数 */
export function pruneMockConfig(packIds, storage = globalThis.localStorage) {
  const { config, removed } = pruneConfig(loadMockConfig(storage), packIds);
  if (removed) saveMockConfig(config, storage);
  return removed;
}

const posNum = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : null);

/** パックに書いてある値（上書きなし）：セットの値 → パック全体の値 → なし(null) */
export function packValues(pack, setName) {
  const set = (pack.sets || []).find((s) => s.name === setName);
  const limitMin = posNum(set?.limitMin, 1440) ?? posNum(pack.exam?.limitMin, 1440);
  const pass = posNum(set?.pass, 1) ?? posNum(pack.exam?.pass, 1);
  return { limitMin, pass };
}

/**
 * いま効いている制限時間・合格の目安（上書き → セット → パック全体 → なし）
 * @returns {{ limitMin: number|null, limitSec: number|null, pass: number|null,
 *             packLimitMin: number|null, packPass: number|null, overrideLimit: boolean, overridePass: boolean }}
 *   packLimitMin・packPass＝上書きがないときの値（「パックの値」として画面に出す）
 */
export function effectiveValues(pack, setName, cfg = {}) {
  const base = packValues(pack, setName);
  const o = cfg[configKey(pack.id, setName)];
  const overrideLimit = o?.limitMin !== undefined;
  const overridePass = o?.pass !== undefined;
  const limitMin = overrideLimit ? (o.limitMin > 0 ? o.limitMin : null) : base.limitMin;
  const pass = overridePass ? (o.pass > 0 ? o.pass : null) : base.pass;
  return {
    limitMin,
    limitSec: limitMin != null ? Math.round(limitMin * 60) : null,
    pass,
    packLimitMin: base.limitMin,
    packPass: base.pass,
    overrideLimit,
    overridePass,
  };
}

/**
 * 同期の「模試の設定」の段：この端末の設定と、ほかの端末のファイルの mockConfig を、キーごとに新しい方で合わせて保存する。
 * この端末にないパックの設定は入れない（この端末の分も落とす。パックを削除したあと、同期で戻ってこないように）。
 * await をはさまずに使う（同期の通信の間に、この端末で変えた分を上書きしないため。読み直してから合わせる）
 * @param {{ remotes: { mockConfig?: object }[], packIds: Iterable<string>, storage?: Storage }} p
 * @returns {{ config: object, changed: boolean }}
 */
export function syncMockConfig({ remotes, packIds, storage = globalThis.localStorage }) {
  const local = loadMockConfig(storage);
  const merged = pruneConfig(mergeMockConfig(local, ...remotes.map((f) => f?.mockConfig ?? {})), packIds).config;
  const changed = JSON.stringify(local) !== JSON.stringify(merged);
  if (changed) saveMockConfig(merged, storage);
  return { config: merged, changed };
}
