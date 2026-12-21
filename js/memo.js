// 出題画面のメモの計算（設計書 27 フェーズ2。純粋な関数。画面に触らない）
//
//   - 1問ぶんのメモ：{ strokes, undo, text, seq }
//       strokes：線の配列。線は { id, pts: [[x, y], ...] }（座標は CSS の px。パネルの大きさが変わっても縮めない）
//       undo：元に戻すための記録（新しいものが後ろ）。{ t: 'add', id } ／ { t: 'erase', g, items: [{ s, i }] } ／ { t: 'clear', strokes }
//       text：文字のメモ
//   - 関数は、もとのメモを書き換えずに新しいメモを返す
//   - その回のあいだ、問題 ID ごとに Map に持つ（memoFor）。保存・同期・バックアップ・書き出しには入れない

/** 元に戻せる回数の上限（古いものから捨てる） */
export const UNDO_MAX = 100;
/** 線の太さ（CSS の px）。ペンの太さは1種類 */
export const PEN_WIDTH = 2.5;
/** 消しゴムの半径（CSS の px）。線から この距離＋線の太さの半分 までさわったら、その線を丸ごと消す */
export const ERASER_R = 10;
/** 点を間引く距離（前の点からこれより近い点は足さない） */
export const MIN_STEP = 1.5;

/** 白紙のメモ */
export function memoInit() {
  return { strokes: [], undo: [], text: '', seq: 0 };
}

/** 問題 ID のメモ（なければ白紙を作って Map に入れる） */
export function memoFor(book, qid) {
  if (!book.has(qid)) book.set(qid, memoInit());
  return book.get(qid);
}

const pushUndo = (undo, entry) => [...undo, entry].slice(-UNDO_MAX);

/** 描いている線に点を足す（前の点に近すぎる点は足さない）。新しい点の配列を返す */
export function addPoint(pts, x, y) {
  const p = [round(x), round(y)];
  const last = pts[pts.length - 1];
  if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < MIN_STEP) return pts;
  return [...pts, p];
}

const round = (v) => Math.round(v * 10) / 10;

/** 描き終わった線を足す（点がなければ何もしない） */
export function memoAddStroke(memo, pts) {
  if (!Array.isArray(pts) || !pts.length) return memo;
  const id = memo.seq + 1;
  return { ...memo, seq: id, strokes: [...memo.strokes, { id, pts: pts.map((p) => [p[0], p[1]]) }], undo: pushUndo(memo.undo, { t: 'add', id }) };
}

/** 点 p から線分 ab までの距離 */
export function pointSegDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** 線分 ab と cd の距離（交われば 0） */
export function segSegDist(a, b, c, d) {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(pointSegDist(a, c, d), pointSegDist(b, c, d), pointSegDist(c, a, b), pointSegDist(d, a, b));
}

/** 消しゴムの動き（線分 from → to。動いていなければ同じ点）が、線にさわるか */
export function strokeHit(stroke, from, to, r = ERASER_R) {
  const reach = r + PEN_WIDTH / 2;
  const pts = stroke.pts;
  if (pts.length === 1) return segSegDist(from, to, pts[0], pts[0]) <= reach;
  for (let i = 1; i < pts.length; i++) if (segSegDist(from, to, pts[i - 1], pts[i]) <= reach) return true;
  return false;
}

/**
 * 消しゴム：from → to の動きでさわった線を丸ごと消す。g（ひと続きの消しゴムの番号）が直前の記録と同じなら、
 * 元に戻すの記録を1つにまとめる（ひと引きで消した線は、元に戻すで一緒に戻る）。さわった線がなければ、もとのメモを返す
 */
export function memoErase(memo, from, to = from, g = 0, r = ERASER_R) {
  const items = [];
  memo.strokes.forEach((s, i) => {
    if (strokeHit(s, from, to, r)) items.push({ s, i });
  });
  if (!items.length) return memo;
  const gone = new Set(items.map((x) => x.s.id));
  const strokes = memo.strokes.filter((s) => !gone.has(s.id));
  const last = memo.undo[memo.undo.length - 1];
  let undo;
  if (last?.t === 'erase' && last.g === g) {
    // 同じひと引き：元の位置（消す前の並び）で記録しなおす
    const before = restoreErased(memo.strokes, last.items);
    const all = [...last.items.map((x) => x.s), ...items.map((x) => x.s)];
    const ids = new Set(all.map((s) => s.id));
    const merged = before.map((s, i) => ({ s, i })).filter((x) => ids.has(x.s.id));
    undo = [...memo.undo.slice(0, -1), { t: 'erase', g, items: merged }];
  } else undo = pushUndo(memo.undo, { t: 'erase', g, items });
  return { ...memo, strokes, undo };
}

/** 消した線を元の位置に戻した並び（items の i は、消す前の並びの位置。小さい順に入れる） */
function restoreErased(strokes, items) {
  const out = [...strokes];
  for (const { s, i } of [...items].sort((a, b) => a.i - b.i)) out.splice(Math.min(i, out.length), 0, s);
  return out;
}

/** 全消去（線がなければ何もしない）。元に戻すで全部戻る */
export function memoClear(memo) {
  if (!memo.strokes.length) return memo;
  return { ...memo, strokes: [], undo: pushUndo(memo.undo, { t: 'clear', strokes: memo.strokes }) };
}

/** 元に戻す（描く・消す・全消去を1つずつ）。戻すものがなければ、もとのメモを返す */
export function memoUndo(memo) {
  const last = memo.undo[memo.undo.length - 1];
  if (!last) return memo;
  const undo = memo.undo.slice(0, -1);
  if (last.t === 'add') return { ...memo, strokes: memo.strokes.filter((s) => s.id !== last.id), undo };
  if (last.t === 'erase') return { ...memo, strokes: restoreErased(memo.strokes, last.items), undo };
  if (last.t === 'clear') return { ...memo, strokes: [...last.strokes, ...memo.strokes], undo };
  return { ...memo, undo };
}

/** 文字のメモを書き換える */
export function memoSetText(memo, text) {
  return { ...memo, text: String(text ?? '') };
}

/** 何も書いていないか（線も文字もない） */
export const memoEmpty = (memo) => !memo.strokes.length && !memo.text;
