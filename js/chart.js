// 分析のグラフ（SVG。外部のライブラリは使わない。作り方は完済ナビ App\js\chart.js と同じ：
// 幅は置き場所（host）の幅に合わせて描き、指でなぞる（パソコンはマウスを動かす・← →）と、その日の値を上の欄（readout）に出す）
//
// 見た目の決まり（スキル dataviz）：1つのグラフは1系列＝色は青1色。軸は1本（回答数と正答率は別のグラフ）。
// 棒は太さ 24px まで・上の端だけ角を丸める。線は 2px・点は半径 4px で、まわりに背景色の輪をつける。
// 目盛りの線は細い実線（目立たせない）。値の文字は文字の色（系列の色にしない）。色は css/style.css の --series（ライト・ダーク両方）

const SVGNS = 'http://www.w3.org/2000/svg';
const PAD = { top: 10, right: 12, bottom: 24, left: 36 };
const MIN_WIDTH = 260;

function svgEl(tag, attrs = {}) {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

/** きりのよい目盛り（0, step, 2*step … yMax） */
export function niceScale(max, ticks = 3) {
  const raw = Math.max(1, max) / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  const step = Math.max(1, (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag);
  return { step, max: Math.max(step, Math.ceil(max / step - 1e-9) * step) };
}

/** 上の端だけ角を丸めた棒（根もとは四角） */
function columnPath(x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h);
  if (h <= 0) return '';
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

function frame(host, height) {
  host.replaceChildren();
  const width = Math.max(MIN_WIDTH, Math.floor(host.clientWidth || 320));
  const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, width, height, 'aria-hidden': 'true' });
  return { svg, width, iw: width - PAD.left - PAD.right, ih: height - PAD.top - PAD.bottom };
}

/** 縦軸の目盛り線とラベル */
function drawGrid(svg, { width, ih }, ticks, y, label) {
  const grid = svgEl('g', { class: 'grid' });
  for (const v of ticks) {
    if (v > 0) grid.append(svgEl('line', { x1: PAD.left, x2: width - PAD.right, y1: y(v), y2: y(v) }));
    const t = svgEl('text', { x: PAD.left - 6, y: y(v), class: 'tick', 'text-anchor': 'end', 'dominant-baseline': 'middle' });
    t.textContent = label(v);
    svg.append(t);
  }
  svg.prepend(grid);
  svg.append(svgEl('line', { x1: PAD.left, x2: width - PAD.right, y1: PAD.top + ih, y2: PAD.top + ih, class: 'baseline' }));
}

/** 横軸のラベル（indexes の位置だけ） */
function drawXLabels(svg, { width }, x, height, indexes, text) {
  for (const i of indexes) {
    const px = x(i);
    const anchor = px < PAD.left + 14 ? 'start' : px > width - PAD.right - 14 ? 'end' : 'middle';
    const t = svgEl('text', { x: px, y: height - 6, class: 'tick', 'text-anchor': anchor });
    t.textContent = text(i);
    svg.append(t);
  }
}

/** なぞった位置の、いちばん近い項目の番号 */
function bindPointer(host, svg, width, count, xOf, show, current) {
  const toIndex = (clientX) => {
    const r = svg.getBoundingClientRect();
    const px = ((clientX - r.left) / (r.width || width)) * width;
    let best = 0;
    for (let i = 1; i < count; i += 1) if (Math.abs(xOf(i) - px) < Math.abs(xOf(best) - px)) best = i;
    return best;
  };
  // 描き直しても二重にならないよう、プロパティで登録する
  host.onpointerdown = (e) => show(toIndex(e.clientX));
  host.onpointermove = (e) => {
    if (e.pointerType === 'mouse' || e.buttons) show(toIndex(e.clientX));
  };
  host.onkeydown = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const d = e.key === 'ArrowRight' ? 1 : -1;
    const cur = current();
    show(Math.max(0, Math.min(count - 1, cur == null ? (d > 0 ? 0 : count - 1) : cur + d)));
  };
}

/**
 * 棒グラフ（日ごとの回答数など）。値は 0 以上の数
 * @param {HTMLElement} host グラフを入れる場所
 * @param {HTMLElement} readout なぞった項目の説明を出す場所
 * @param {{ value: number, text: string }[]} items 古い順。text はなぞったときに出す説明
 * @param {{ labelIndexes: number[], labelText: (i: number) => string, valueLabel?: (v: number) => string, height?: number }} o
 */
export function drawColumns(host, readout, items, { labelIndexes, labelText, valueLabel = String, height = 150 }) {
  const f = frame(host, height);
  const { svg, iw, ih, width } = f;
  const n = Math.max(1, items.length);
  const { max: yMax, step } = niceScale(Math.max(1, ...items.map((it) => it.value)), 3);
  const slot = iw / n;
  const barW = Math.max(2, Math.min(24, slot - 2)); // 太さ 24px まで。となりとの間は 2px 以上あける
  const xc = (i) => PAD.left + slot * (i + 0.5);
  const y = (v) => PAD.top + ih - (v / yMax) * ih;
  const ticks = [];
  for (let v = 0; v <= yMax + 1e-9; v += step) ticks.push(v);
  drawGrid(svg, f, ticks, y, valueLabel);
  drawXLabels(svg, f, xc, height, labelIndexes, labelText);

  const bars = items.map((it, i) => {
    const h = (it.value / yMax) * ih;
    const p = svgEl('path', { d: columnPath(xc(i) - barW / 2, PAD.top + ih - h, barW, h, 4), class: 'col' });
    if (h > 0) svg.append(p);
    return p;
  });
  host.append(svg);

  let cur = null;
  const show = (i) => {
    cur = i;
    bars.forEach((b, j) => b.classList.toggle('is-hover', j === i));
    readout.textContent = items[i].text;
  };
  bindPointer(host, svg, width, items.length, xc, show, () => cur);
}

/**
 * 折れ線（正答率など。0〜1）。value が null の点は、線をとぎらせる
 * @param {{ value: number|null, text: string }[]} items 古い順
 * @param {{ labelIndexes: number[], labelText: (i: number) => string, ref?: number|null, height?: number }} o ref＝合格の目安の線（0〜1）
 */
export function drawLine(host, readout, items, { labelIndexes, labelText, ref = null, height = 150 }) {
  const f = frame(host, height);
  const { svg, iw, ih, width } = f;
  const n = Math.max(1, items.length);
  const xc = (i) => (n === 1 ? PAD.left + iw / 2 : PAD.left + (i / (n - 1)) * iw);
  const y = (v) => PAD.top + ih - v * ih;
  drawGrid(svg, f, [0, 0.5, 1], y, (v) => `${Math.round(v * 100)}%`);
  drawXLabels(svg, f, xc, height, labelIndexes, labelText);

  if (ref != null) {
    svg.append(svgEl('line', { x1: PAD.left, x2: width - PAD.right, y1: y(ref), y2: y(ref), class: 'refline' }));
    const t = svgEl('text', { x: width - PAD.right, y: y(ref) - 4, class: 'tick', 'text-anchor': 'end' });
    t.textContent = `目安 ${Math.round(ref * 100)}%`;
    svg.append(t);
  }

  // 値のある点をつなぐ（null でとぎれる）
  let run = [];
  const flush = () => {
    if (run.length > 1) svg.append(svgEl('polyline', { points: run.map((i) => `${xc(i).toFixed(1)},${y(items[i].value).toFixed(1)}`).join(' '), class: 'line' }));
    run = [];
  };
  items.forEach((it, i) => {
    if (it.value == null) flush();
    else run.push(i);
  });
  flush();
  const dots = items.map((it, i) => {
    if (it.value == null) return null;
    const c = svgEl('circle', { cx: xc(i), cy: y(it.value), r: 4, class: 'dot' });
    svg.append(c);
    return c;
  });
  host.append(svg);

  let cur = null;
  const show = (i) => {
    cur = i;
    dots.forEach((d, j) => d?.classList.toggle('is-hover', j === i));
    readout.textContent = items[i].text;
  };
  bindPointer(host, svg, width, items.length, xc, show, () => cur);
}

/**
 * 1本の横棒（分野別の正答率）。幅は %（SVG の中の長さ）なので、置き場所の幅が変わっても描き直さなくてよい
 * @param {number} ratio 0〜1
 * @param {{ target?: number|null, dim?: boolean, label?: string }} [o] target＝合格の目安の位置（0〜1）。dim＝まだ当てにならない（薄く描く）
 * @returns {string} HTML（SVG）
 */
export function barHtml(ratio, { target = null, dim = false, label = '' } = {}) {
  const w = Math.max(0, Math.min(1, ratio)) * 100;
  const tick = target != null ? `<rect class="hbar-target" x="${(Math.max(0, Math.min(1, target)) * 100).toFixed(2)}%" y="0" width="2" height="12" transform="translate(-1 0)"/>` : '';
  return `<svg class="hbar${dim ? ' is-dim' : ''}" width="100%" height="12" role="img" aria-label="${label.replace(/"/g, '&quot;')}"><rect class="hbar-track" width="100%" height="12" rx="6"/>${w > 0 ? `<rect class="hbar-fill" width="${w.toFixed(2)}%" height="12" rx="6"/>` : ''}${tick}</svg>`;
}
