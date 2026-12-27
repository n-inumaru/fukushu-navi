// 問題パック（JSON）の検証と取り込み（設計書 6・7.1）
//
// パックの形：{ format: 1, id, title, version, exam: {...}, sets: [{ name, limitMin?, pass?, qs: [問題...] }] }
//   sets[].limitMin（制限時間・分）・sets[].pass（合格の目安の割合）は省略可。あれば exam の値より優先（設計書 24）
// 問題の形（html5-lv2-mock の window.SETS と同じ。設計書 5.1）：
//   { id: 'パックID:…', t: 小分類ID, k: 's'|'m'|'w', q: 問題文, c?: コード, o?: 選択肢, a: 正解,
//     e?: 解説, w?: 選択肢ごとの解説, n?: 補足, fix?: 選択肢を並べ替えない,
//     f?: 問題の図 [{ src, alt }], of?: 選択肢の図 [{ src, alt } か null]（選択肢と同じ数） }
//   図の src は data:image/png・jpeg・webp の base64 だけ（外の URL・SVG は受け付けない）。alt は図の説明（答えは書かない）
//   図があるパックは format: 2。図を知らない古い版（0.18.1 まで）が、図を落としたまま「同じ中身」として取り込むのを防ぐ
// - validatePack：検証して、知らない項目を落とした「きれいな」パックを返す。壊れていたら理由の一覧
// - planPackImport：保存してある問題と比べて、何を書くかを決める（純粋な関数）
// - importPack：検証 → 比べる → IndexedDB に書く（db は db.js の openDb の戻り値）
import { areaOf } from './stats.js';

export const PACK_FORMAT = 1;
export const PACK_FORMAT_FIGS = 2; // 図（f・of）があるパック
export const MAX_FIGS = 4; // 1問の問題文の図の数
export const MAX_FIG_CHARS = 400000; // 図1つの data: の長さ（約300KB）
export const MAX_QUESTIONS = 20000;
export const MAX_TEXT = 20000;
export const MAX_OPTIONS = 10;
const MAX_ERRORS = 30;

const PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const QUESTION_KEYS = ['id', 't', 'k', 'q', 'c', 'o', 'a', 'e', 'w', 'n', 'fix', 'f', 'of'];
const FIG_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const EXAM_TEXT_KEYS = ['title', 'subtitle', 'passNote', 'distNote'];
const EXAM_KEYS = [...EXAM_TEXT_KEYS, 'limitMin', 'pass', 'areas', 'topics', 'weights', 'key'];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v, { empty = false } = {}) => typeof v === 'string' && v.length <= MAX_TEXT && (empty || v.trim() !== '');

/**
 * パックを検証する。
 * @param {string|object} raw JSON の文字列か、読み込んだオブジェクト
 * @returns {{ ok: true, pack: object, warnings: string[] } | { ok: false, errors: string[], warnings: string[] }}
 */
export function validatePack(raw) {
  const errors = [];
  const warnings = [];
  const err = (m) => {
    if (errors.length < MAX_ERRORS) errors.push(m);
    else if (errors.length === MAX_ERRORS) errors.push('（ほかにもまちがいがあります）');
  };
  const fail = () => ({ ok: false, errors, warnings });

  let src = raw;
  if (typeof raw === 'string') {
    try {
      src = JSON.parse(raw.replace(/^﻿/, ''));
    } catch (e) {
      err(`JSON として読めません（${e.message}）`);
      return fail();
    }
  }
  if (!isObj(src)) {
    err('問題パックの形ではありません（いちばん外側が { } のオブジェクトではない）');
    return fail();
  }
  if (src.format !== PACK_FORMAT && src.format !== PACK_FORMAT_FIGS) err(`format が ${PACK_FORMAT} か ${PACK_FORMAT_FIGS} ではありません（${JSON.stringify(src.format)}）`);
  if (typeof src.id !== 'string' || !PACK_ID_RE.test(src.id)) err('id は、半角の小文字・数字・ - ・ _ で64文字まで（例 html5-lv2）');
  if (!isText(src.title) || src.title.length > 200) err('title（パックの名前）がないか、長すぎます');
  if (!(isText(src.version) || (typeof src.version === 'number' && Number.isFinite(src.version)))) err('version がありません（文字列か数）');
  const exam = validateExam(src.exam, err, warnings);
  if (!Array.isArray(src.sets) || !src.sets.length) err('sets（問題のセット）がありません');
  if (errors.length) return fail();

  const pack = { format: PACK_FORMAT, id: src.id, title: src.title.trim(), version: String(src.version), exam, sets: [] };
  const seenQid = new Set();
  const seenSet = new Set();
  const unknown = new Set();
  let total = 0;
  src.sets.forEach((set, si) => {
    const where = `セット${si + 1}`;
    if (!isObj(set) || !isText(set.name) || set.name.length > 200) return err(`${where}：name（セットの名前）がありません`);
    const name = set.name.trim();
    const setExam = validateSetExam(set, name, err);
    if (seenSet.has(name)) err(`${where}：セットの名前「${name}」が重複しています`);
    seenSet.add(name);
    if (!Array.isArray(set.qs) || !set.qs.length) return err(`「${name}」：qs（問題）がありません`);
    total += set.qs.length;
    if (total > MAX_QUESTIONS) return err(`問題が多すぎます（${MAX_QUESTIONS}問まで）`);
    const qs = [];
    set.qs.forEach((q, qi) => {
      const clean = validateQuestion(q, { packId: pack.id, exam, where: `「${name}」の${qi + 1}問目`, err, unknown });
      if (!clean) return;
      if (seenQid.has(clean.id)) err(`「${name}」の${qi + 1}問目：問題ID ${clean.id} が重複しています`);
      seenQid.add(clean.id);
      qs.push(clean);
    });
    pack.sets.push({ name, ...setExam, qs });
  });
  // 図があれば 2、なければ 1 にそろえる（同じ中身なら、どの端末でも同じハッシュになる）
  pack.format = formatOf(pack.sets.flatMap((s) => s.qs));
  if (pack.format === PACK_FORMAT_FIGS && src.format !== PACK_FORMAT_FIGS) err(`図（f・of）があるパックは、format を ${PACK_FORMAT_FIGS} にしてください`);
  if (unknown.size) warnings.push(`知らない項目を無視しました：${[...unknown].join('、')}`);
  return errors.length ? fail() : { ok: true, pack, warnings };
}

/** 図のある問題があれば 2、なければ 1 */
const formatOf = (qs) => (qs.some((q) => q.f || q.of) ? PACK_FORMAT_FIGS : PACK_FORMAT);

/** 図1つを検証する。正しければ { src, alt } だけにして返す。まちがいは null */
function cleanFig(v) {
  if (!isObj(v) || !isText(v.alt) || v.alt.length > 500) return null;
  if (typeof v.src !== 'string' || v.src.length > MAX_FIG_CHARS || !FIG_RE.test(v.src)) return null;
  return { src: v.src, alt: v.alt };
}
const FIG_HELP = `{ src, alt } にしてください（src は PNG・JPEG・WebP の data: で ${MAX_FIG_CHARS} 文字まで、alt は図の説明）`;

/** セットごとの制限時間・合格の目安（設計書 24）。正しい項目だけ返す。まちがいはどのセットの値かを添えて err に出す */
function validateSetExam(set, name, err) {
  const out = {};
  if (set.limitMin !== undefined) {
    if (typeof set.limitMin === 'number' && set.limitMin > 0 && set.limitMin <= 1440) out.limitMin = set.limitMin;
    else err(`セット「${name}」の limitMin（制限時間・分）は 1〜1440 の数にしてください`);
  }
  if (set.pass !== undefined) {
    if (typeof set.pass === 'number' && set.pass > 0 && set.pass <= 1) out.pass = set.pass;
    else err(`セット「${name}」の pass（合格の目安）は 0 より大きく 1 以下の数にしてください（例 0.7）`);
  }
  return out;
}

function validateExam(exam, err, warnings) {
  if (!isObj(exam)) {
    err('exam（試験の設定）がありません');
    return null;
  }
  const out = {};
  for (const k of EXAM_TEXT_KEYS) {
    if (exam[k] === undefined) continue;
    if (isText(exam[k], { empty: true })) out[k] = exam[k];
    else err(`exam.${k} は文字列にしてください`);
  }
  if (exam.limitMin !== undefined) {
    if (typeof exam.limitMin === 'number' && exam.limitMin > 0 && exam.limitMin <= 1440) out.limitMin = exam.limitMin;
    else err('exam.limitMin（制限時間・分）は 1〜1440 の数にしてください');
  }
  if (exam.pass !== undefined) {
    if (typeof exam.pass === 'number' && exam.pass > 0 && exam.pass <= 1) out.pass = exam.pass;
    else err('exam.pass（合格の目安）は 0 より大きく 1 以下の数にしてください（例 0.7）');
  }

  out.areas = [];
  if (!Array.isArray(exam.areas) || !exam.areas.length) err('exam.areas（大分類）がありません');
  else {
    const seen = new Set();
    exam.areas.forEach((a, i) => {
      if (!Array.isArray(a) || !isText(a[0]) || !isText(a[1]) || (a[2] !== undefined && typeof a[2] !== 'string')) {
        return err(`exam.areas の${i + 1}番目は [頭のID, 名前, 色(省略可)] にしてください`);
      }
      if (seen.has(a[0])) err(`exam.areas：頭のID「${a[0]}」が重複しています`);
      seen.add(a[0]);
      out.areas.push(a[2] === undefined ? [a[0], a[1]] : [a[0], a[1], a[2]]);
    });
  }

  out.topics = {};
  if (exam.topics !== undefined) {
    if (!isObj(exam.topics)) err('exam.topics（小分類）は { "ID": "名前" } にしてください');
    else {
      for (const [id, name] of Object.entries(exam.topics)) {
        if (!isText(name)) err(`exam.topics の「${id}」に名前がありません`);
        else if (out.areas.length && !areaOf(id, out.areas)) err(`exam.topics の「${id}」が、どの大分類にも入りません`);
        else out.topics[id] = name;
      }
    }
  }

  out.weights = {};
  if (exam.weights !== undefined) {
    if (!isObj(exam.weights)) err('exam.weights（重要度）は { "小分類ID": 数 } にしてください');
    else {
      for (const [id, w] of Object.entries(exam.weights)) {
        if (typeof w !== 'number' || !Number.isFinite(w) || w < 0) err(`exam.weights の「${id}」は 0 以上の数にしてください`);
        else if (Object.keys(out.topics).length && !(id in out.topics)) warnings.push(`exam.weights の「${id}」は小分類にないので、使いません`);
        else out.weights[id] = w;
      }
    }
  }
  for (const k of Object.keys(exam)) if (!EXAM_KEYS.includes(k)) warnings.push(`exam の知らない項目「${k}」を無視しました`);
  return out;
}

function validateQuestion(q, { packId, exam, where, err, unknown }) {
  if (!isObj(q)) {
    err(`${where}：問題の形ではありません`);
    return null;
  }
  const at = typeof q.id === 'string' ? `${where}（${q.id}）` : where;
  let bad = false;
  const e = (m) => {
    bad = true;
    err(`${at}：${m}`);
  };
  for (const k of Object.keys(q)) if (!QUESTION_KEYS.includes(k)) unknown.add(k);

  if (typeof q.id !== 'string' || !q.id.startsWith(`${packId}:`) || q.id.length <= packId.length + 1 || q.id.length > 200) {
    e(`id（問題ID）は「${packId}:」で始まる文字列にしてください`);
  }
  if (!isText(q.t)) e('t（小分類ID）がありません');
  else if (Object.keys(exam.topics).length && !(q.t in exam.topics)) e(`小分類「${q.t}」が exam.topics にありません`);
  else if (!areaOf(q.t, exam.areas)) e(`小分類「${q.t}」が、どの大分類にも入りません`);
  if (!['s', 'm', 'w'].includes(q.k)) e('k（形式）は s・m・w のどれか');
  if (!isText(q.q)) e('q（問題文）がありません');
  for (const k of ['c', 'e', 'n']) if (q[k] !== undefined && !isText(q[k], { empty: true })) e(`${k} は文字列にしてください`);
  if (q.fix !== undefined && typeof q.fix !== 'boolean') e('fix は true か false');

  const out = { id: q.id, t: q.t, k: q.k, q: q.q };
  if (q.c !== undefined) out.c = q.c;

  if (q.k === 's' || q.k === 'm') {
    const o = q.o;
    if (!Array.isArray(o) || o.length < 2 || o.length > MAX_OPTIONS || !o.every((x) => isText(x))) {
      e(`o（選択肢）は2〜${MAX_OPTIONS}個の文字列にしてください`);
    } else {
      out.o = o;
      const a = q.a;
      const okIdx = Array.isArray(a) && a.length > 0 && a.every((x) => Number.isInteger(x) && x >= 0 && x < o.length) && new Set(a).size === a.length;
      if (!okIdx) e('a（正解）は、選択肢の番号（0始まり）の配列にしてください（重複なし）');
      else if (q.k === 's' && a.length !== 1) e('単一選択（s）の正解は1つにしてください');
      else out.a = [...a].sort((x, y) => x - y);
      if (q.w !== undefined) {
        if (!Array.isArray(q.w) || q.w.length !== o.length || !q.w.every((x) => isText(x, { empty: true }))) e('w（選択肢ごとの解説）は、選択肢と同じ数の文字列にしてください');
        else out.w = q.w;
      }
    }
  } else if (q.k === 'w') {
    if (!Array.isArray(q.a) || !q.a.length || !q.a.every((x) => isText(x))) e('記述（w）の a（正解）は、受け付ける文字列の配列にしてください');
    else out.a = q.a;
  }

  if (q.e !== undefined) out.e = q.e;
  if (q.n !== undefined) out.n = q.n;
  if (q.fix !== undefined) out.fix = q.fix;
  if (q.f !== undefined) {
    const figs = Array.isArray(q.f) && q.f.length > 0 && q.f.length <= MAX_FIGS ? q.f.map(cleanFig) : [null];
    if (figs.includes(null)) e(`f（問題の図）は1〜${MAX_FIGS}個の配列で、それぞれ ${FIG_HELP}`);
    else out.f = figs;
  }
  if (q.of !== undefined) {
    const sized = q.k !== 'w' && Array.isArray(q.of) && Array.isArray(q.o) && q.of.length === q.o.length && q.of.some((x) => x !== null);
    const figs = sized ? q.of.map((x) => (x === null ? null : cleanFig(x) ?? undefined)) : [undefined];
    if (figs.includes(undefined)) e(`of（選択肢の図）は選択肢と同じ数の配列で、それぞれ null か ${FIG_HELP}`);
    else out.of = figs;
  }
  return bad ? null : out;
}

/** セットの limitMin・pass だけ取り出す（ないものは入れない。キーの順は limitMin → pass で固定＝ハッシュが端末で同じになる） */
const setExamOf = (s) => ({ ...(s.limitMin !== undefined ? { limitMin: s.limitMin } : {}), ...(s.pass !== undefined ? { pass: s.pass } : {}) });

/**
 * 検証済みのパック → 保存する形（packs ストアの1件と、questions ストアの問題）
 * @returns {{ pack: object, questions: object[] }}
 */
export function packToRecords(pack, { now = Date.now() } = {}) {
  const questions = [];
  for (const set of pack.sets) {
    set.qs.forEach((q, i) => {
      const { id, ...body } = q;
      questions.push({ qid: id, packId: pack.id, setName: set.name, no: i + 1, order: questions.length, removed: false, ...body });
    });
  }
  return {
    pack: {
      id: pack.id,
      title: pack.title,
      version: pack.version,
      importedAt: now,
      exam: pack.exam,
      sets: pack.sets.map((s) => ({ name: s.name, count: s.qs.length, ...setExamOf(s) })),
    },
    questions,
  };
}

/**
 * 取り込みの計画（保存はしない）。同じ qid の問題は中身だけ上書き（履歴はそのまま結びつく）。
 * パックから消えた問題は消さずに removed: true にする（履歴ごと残す）
 * @param {object} pack validatePack が返したパック
 * @param {object[]} existing 保存してある、同じ packId の問題
 */
export function planPackImport(pack, existing, { now = Date.now() } = {}) {
  const rec = packToRecords(pack, { now });
  const old = new Map(existing.map((q) => [q.qid, q]));
  const next = new Set(rec.questions.map((q) => q.qid));
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  for (const q of rec.questions) {
    const prev = old.get(q.qid);
    if (!prev) added += 1;
    else if (sameQuestion(prev, q)) unchanged += 1;
    else updated += 1;
  }
  const removedQs = existing.filter((q) => !next.has(q.qid)).map((q) => ({ ...q, removed: true }));
  return {
    pack: rec.pack,
    questions: [...rec.questions, ...removedQs],
    summary: { isUpdate: existing.length > 0, added, updated, unchanged, removed: removedQs.filter((q) => !old.get(q.qid).removed).length, total: rec.questions.length },
  };
}

// 中身が同じか（並び順・removed の印は比べない）
function sameQuestion(a, b) {
  const pick = (q) => JSON.stringify(QUESTION_KEYS.filter((k) => k !== 'id').map((k) => q[k]).concat([q.setName, q.no]));
  return pick(a) === pick(b) && !a.removed;
}

/**
 * パックを取り込む（検証 → IndexedDB に書く）
 * @param {object} db db.js の openDb の戻り値
 * @param {string|object} raw パックの JSON
 */
export async function importPack(db, raw, { now = Date.now() } = {}) {
  const v = validatePack(raw);
  if (!v.ok) return v;
  const summary = await writePack(db, v.pack, { now, hash: packHash(v.pack) });
  return { ok: true, packId: v.pack.id, title: v.pack.title, warnings: v.warnings, ...summary };
}

/**
 * 検証済みのパックを保存する（importPack と、同期で受け取ったパック＝js/pack-sync.js が使う）。
 * now は「取り込んだ時刻」（同期で受け取ったときは、元の端末で取り込んだ時刻）。hash は中身のハッシュ（packHash）
 */
export async function writePack(db, pack, { now = Date.now(), hash } = {}) {
  const existing = await db.getAllByIndex('questions', 'packId', pack.id);
  const plan = planPackImport(pack, existing, { now });
  if (hash) plan.pack.hash = hash;
  await db.write(['packs', 'questions'], (tx) => {
    tx.put('packs', plan.pack);
    for (const q of plan.questions) tx.put('questions', q);
  });
  return plan.summary;
}

/**
 * パックの中身のハッシュ（16進16文字。同期で「中身が変わったか」を見分ける。暗号用ではない）。
 * validatePack が返した「きれいな」パックに使う（同じ中身なら、どの端末でも同じ値）
 */
export function packHash(pack) {
  const s = JSON.stringify(pack);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

/**
 * 保存してあるパック（packs の1件と、その問題）から、パックの JSON を組み立て直す（同期でほかの端末へ送るため）。
 * パックから消えた問題（removed）は入れない。validatePack に通すと、取り込んだときと同じ「きれいな」パックになる
 */
export function packFromRecords(packRec, questions) {
  const bySet = new Map(packRec.sets.map((s) => [s.name, []]));
  for (const q of [...questions].filter((x) => !x.removed).sort((a, b) => a.order - b.order)) bySet.get(q.setName)?.push(q);
  return {
    format: formatOf(questions.filter((q) => !q.removed)),
    id: packRec.id,
    title: packRec.title,
    version: packRec.version,
    exam: packRec.exam,
    sets: packRec.sets.map((s) => ({
      name: s.name,
      ...setExamOf(s),
      qs: bySet.get(s.name).map(({ qid, packId, setName, no, order, removed, ...body }) => ({ id: qid, ...body })),
    })),
  };
}

/**
 * パックを削除したら消えるもの（パックの問題・その間隔反復の状態・解いた記録・回）。削除の確認に数を出すため
 * @param {object} db db.js の openDb の戻り値
 */
export async function packFootprint(db, packId) {
  const [questions, srs, attempts, runs] = await Promise.all([
    db.getAllByIndex('questions', 'packId', packId),
    db.getAll('srs'),
    db.getAll('attempts'),
    db.getAllByIndex('runs', 'packId', packId),
  ]);
  const qids = new Set(questions.map((q) => q.qid));
  return {
    qids: [...qids],
    srsKeys: srs.filter((s) => qids.has(s.qid)).map((s) => s.qid),
    attemptKeys: attempts.filter((a) => qids.has(a.qid)).map((a) => a.id),
    runKeys: runs.map((r) => r.runId),
    questions: questions.filter((q) => !q.removed).length,
  };
}

/**
 * パックを削除する（パック・問題・間隔反復の状態・解いた記録・回を、まとめて消す。元に戻せない）
 * @param {{ tombstone?: boolean, now?: number }} [opts] tombstone: true なら、返り値に同期の墓標
 *   `{ packId, at: now, qids }` を足す（設計書 21。保存するかは呼ぶ側が決める＝js/sync.js の addTombstone。同期がオフなら残さない）
 * @returns {{ questions: number, attempts: number, runs: number, tombstone?: { packId: string, at: number, qids: string[] } }} 消した数
 */
export async function deletePack(db, packId, { tombstone = false, now = Date.now() } = {}) {
  const f = await packFootprint(db, packId);
  await db.write(['packs', 'questions', 'srs', 'attempts', 'runs'], (tx) => {
    tx.delete('packs', packId);
    for (const k of f.qids) tx.delete('questions', k);
    for (const k of f.srsKeys) tx.delete('srs', k);
    for (const k of f.attemptKeys) tx.delete('attempts', k);
    for (const k of f.runKeys) tx.delete('runs', k);
  });
  const out = { questions: f.questions, attempts: f.attemptKeys.length, runs: f.runKeys.length };
  // 問題がない（ほかの端末から来た）記録は、ここでは消さない。墓標は「パックID:」で始まる qid にも効くので、次の同期で消える
  if (tombstone) out.tombstone = { packId, at: now, qids: [...f.qids].sort() };
  return out;
}
