// 出題画面の道具のパネル（設計書 27）：画面の下から出る「電卓」と「メモ」（同時に開くのは1つだけ）。
// 練習・今日の復習（js/quiz.js）と模試（js/mock-exam.js）が1つずつ作って使う（同時に出題することはない）。
//
//   - 上のバーのボタン（barHtml）で開く／閉じる。開いた状態は、問題を移っても保つ。回が終わる（end）と閉じて、電卓の値・メモも消す
//   - パネルは body の直下に置く（出題画面の描き直しで消えない）。答え合わせ・次へのボタン（.quiz-actions）の上に乗せ、
//     キーボードが出たときは var(--kb) の上に。問題の領域の下には、パネルの高さぶんの余白（css の --tools-h）
//   - 上のつまみ（と見出しの段）を上下に引くと高さが変わる（Pointer Events）。最後の高さは端末ごとに覚える（localStorage study-navi:tools）
//   - 電卓の計算は js/calc.js（純粋）、キーの対応は js/keys.js の calcKey
//   - メモ（フェーズ2）：タブ「手書き」（canvas・Pointer Events）と「文字」（textarea）。問題ごとに別（update の qid）。
//     線の操作は js/memo.js（純粋）、キーは js/keys.js の memoKey。メモはこの中のメモリーだけ（保存・同期・バックアップ・書き出しには入れない）
import { calcAnswerText, calcDisplay, calcInit, calcPress, OP_SYMBOL } from './calc.js';
import { calcKey, memoKey } from './keys.js';
import { addPoint, memoAddStroke, memoClear, memoErase, memoFor, memoSetText, memoUndo, PEN_WIDTH } from './memo.js';
import { icon } from './icons.js';
import { esc } from './format.js';

const STORE_KEY = 'study-navi:tools';
/** 電卓の高さ：最小（ボタンが約 40px）と、初め（中身がちょうど入る＝ボタン約 48px） */
export const CALC_MIN = 260;
export const CALC_INIT = 290;
/** メモの高さ：最小と、初め（画面の高さの 40%） */
export const MEMO_MIN = 140;
export const MEMO_INIT_RATIO = 0.4;
/** 道具の名前（見出し・読み上げ） */
const TOOL_NAMES = { calc: '電卓', memo: 'メモ' };
/** 問題を見るために、上のバーとパネルの間に残す高さ */
export const KEEP_ABOVE = 120;

/** 端末ごとの設定（{ calcH, memoH, memoTab }）。壊れていたら空 */
export function parseTools(raw) {
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out = {};
    for (const k of ['calcH', 'memoH']) if (Number.isFinite(v[k]) && v[k] > 0) out[k] = Math.round(v[k]);
    if (v.memoTab === 'draw' || v.memoTab === 'text') out.memoTab = v.memoTab;
    return out;
  } catch {
    return {};
  }
}

function loadTools() {
  try {
    return parseTools(localStorage.getItem(STORE_KEY));
  } catch {
    return {};
  }
}

function saveTools(patch) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ ...loadTools(), ...patch }));
  } catch {
    /* 覚えられなくても動く */
  }
}

/**
 * パネルの高さを、最小〜最大に収める（純粋）。最大＝画面の高さ − キーボード − 下のボタン − 上のバー − KEEP_ABOVE。
 * 画面が小さくて最大が最小より小さいときは、最小
 */
export function clampHeight(h, { min, viewH, kb = 0, actionsH = 0, barH = 0 }) {
  const max = Math.max(min, viewH - kb - actionsH - barH - KEEP_ABOVE);
  return Math.round(Math.min(max, Math.max(min, h)));
}

/** 電卓のボタン（7 列 × 4 段。左から：メモリーと √ x²・数字・演算子・AC BS ±）。[キー, 表示, 種類] */
const CALC_ROWS = [
  [['MC', 'MC', 'fn'], ['MR', 'MR', 'fn'], ['7'], ['8'], ['9'], ['/', OP_SYMBOL['/'], 'op'], ['AC', 'AC', 'ac']],
  [['M+', 'M+', 'fn'], ['M-', 'M−', 'fn'], ['4'], ['5'], ['6'], ['*', OP_SYMBOL['*'], 'op'], ['BS', 'BS', 'fn']],
  [['sqrt', '√', 'fn'], ['sq', 'x²', 'fn'], ['1'], ['2'], ['3'], ['-', OP_SYMBOL['-'], 'op'], ['neg', '±', 'fn']],
  [null, ['0'], ['00'], ['.'], ['+', OP_SYMBOL['+'], 'op'], ['=', '＝', 'eq']],
];
/** 読み上げの名前 */
const CALC_NAMES = { MC: 'メモリー消去', MR: 'メモリー呼び出し', 'M+': 'メモリーに足す', 'M-': 'メモリーから引く', sqrt: 'ルート', sq: '2乗', neg: '符号を変える', BS: '1字消す', AC: 'すべて消す', '/': '割る', '*': '掛ける', '-': '引く', '+': '足す', '=': 'イコール', '.': '小数点' };

function calcKeysHtml() {
  return CALC_ROWS.map((row) =>
    row
      .map((k) => {
        if (!k) return '<button type="button" class="ck calc-answer is-off" data-action="calc-answer">答えに入れる</button>';
        const [key, label = key, kind = 'num'] = k;
        const name = CALC_NAMES[key];
        return `<button type="button" class="ck ck-${kind}" data-action="calc" data-k="${esc(key)}"${name ? ` aria-label="${name}"` : ''}>${esc(label)}</button>`;
      })
      .join(''),
  ).join('');
}

/** 初めの高さ（覚えた値がなければ）。メモは画面の高さの 40% */
export function initialHeight(k, saved, viewH) {
  const key = k === 'memo' ? 'memoH' : 'calcH';
  if (saved?.[key]) return saved[key];
  return k === 'memo' ? Math.round(viewH * MEMO_INIT_RATIO) : CALC_INIT;
}

/** メモのパネルの中身：タブ（手書き・文字）と手書きの道具は見出しの段に、下に canvas と textarea */
function memoHeadHtml() {
  const tool = (action, ic, label, extra = '') =>
    `<button type="button" class="icon-btn memo-tool" data-action="${action}" aria-label="${label}"${extra}>${icon(ic)}</button>`;
  return `
          <div class="memo-tabs" role="tablist" aria-label="メモの種類">
            <button type="button" class="memo-tab" role="tab" data-action="memo-tab" data-tab="draw" aria-selected="false">手書き</button>
            <button type="button" class="memo-tab" role="tab" data-action="memo-tab" data-tab="text" aria-selected="false">文字</button>
          </div>
          <div class="memo-tools" role="toolbar" aria-label="手書きの道具">
            ${tool('memo-pen', 'pen', 'ペン', ' aria-pressed="true"')}
            ${tool('memo-eraser', 'eraser', '消しゴム（さわった線を消す）', ' aria-pressed="false"')}
            ${tool('memo-undo', 'undo', '元に戻す')}
            ${tool('memo-clear', 'trash', '全消去')}
          </div>`;
}

const MEMO_BODY = `
      <div class="memo">
        <div class="memo-draw"><canvas class="memo-canvas" role="img" aria-label="手書きのメモ（指・マウス・ペンで描く）" data-strokes="0"></canvas></div>
        <textarea class="memo-text" aria-label="文字のメモ" placeholder="途中の式などを書けます（この問題だけのメモ）" spellcheck="false" autocomplete="off" hidden></textarea>
      </div>`;

/**
 * @returns 出題画面が使う道具のパネル
 */
export function createToolsPanel() {
  let kind = null; // 開いている道具（'calc' | 'memo'）。null＝閉じている
  let calc = calcInit(); // 電卓の状態（その回のあいだ残す）
  let answerable = false; // 「答えに入れる」を出すか（記述式で、答え合わせ・採点の前）
  let el = null; // パネルの要素
  let want = CALC_INIT; // 選んだ高さ（画面が小さいときは、収まる高さで出す）
  let height = 0; // いまの高さ
  let drag = null; // 引いている間：{ id, y, h }
  // メモ（フェーズ2）
  let book = new Map(); // 問題 ID → メモ（js/memo.js。その回のあいだだけ）
  let qid = null; // いまの問題
  let memoTab = loadTools().memoTab ?? 'draw'; // 'draw' | 'text'（端末ごとに覚える）
  let pen = 'pen'; // 'pen' | 'eraser'
  let ink = null; // 描いている間：{ id, pts }（ペン）／{ id, last, g }（消しゴム）
  let eraseSeq = 0; // 消しゴムのひと引きの番号（元に戻すをまとめる）
  let watchers = []; // メモを開いている間の見張り（大きさ・テーマ）の後片付け

  const root = () => document.documentElement;

  // ---- 高さ ----

  function limits() {
    const bar = document.querySelector('.quiz-bar');
    const actions = document.querySelector('.quiz-actions');
    const kb = parseFloat(getComputedStyle(root()).getPropertyValue('--kb')) || 0;
    return { min: kind === 'memo' ? MEMO_MIN : CALC_MIN, viewH: window.innerHeight, kb, actionsH: actions?.offsetHeight ?? 0, barH: bar?.offsetHeight ?? 0 };
  }

  function setHeight(h = want) {
    want = h;
    const lim = limits();
    height = clampHeight(h, lim);
    root().style.setProperty('--qa-h', `${lim.actionsH}px`);
    root().style.setProperty('--tools-h', `${height}px`);
    if (el) {
      el.style.height = `${height}px`;
      const grip = el.querySelector('.tools-drag');
      grip?.setAttribute('aria-valuenow', String(height));
      if (kind === 'memo') fitCanvas();
    }
  }

  const onResize = () => kind && setHeight();

  // ---- 開く・閉じる ----

  function open(k) {
    if (kind === k) return;
    close();
    kind = k;
    el = document.createElement('section');
    el.className = 'tools-panel';
    el.id = 'tools-panel';
    el.dataset.kind = k;
    el.setAttribute('aria-label', TOOL_NAMES[k]);
    const memo = k === 'memo';
    el.innerHTML = `
      <div class="tools-drag" role="separator" aria-orientation="horizontal" aria-label="パネルの高さ（上下に引いて変える）" aria-valuemin="${memo ? MEMO_MIN : CALC_MIN}">
        <span class="tools-grip" aria-hidden="true"></span>
        <div class="tools-head">
          <h2 class="tools-title">${TOOL_NAMES[k]}</h2>
          ${
            memo
              ? memoHeadHtml()
              : `<p class="calc-expr" aria-hidden="true"></p>
          <span class="calc-mem" aria-label="メモリーあり">M</span>`
          }
          <button type="button" class="icon-btn tools-close" data-action="tool-close" aria-label="${TOOL_NAMES[k]}を閉じる">${icon('close')}</button>
        </div>
      </div>
      ${
        memo
          ? MEMO_BODY
          : `<div class="calc">
        <output class="calc-value" aria-live="polite"></output>
        <div class="calc-keys">${calcKeysHtml()}</div>
      </div>`
      }`;
    // ボタンを押しても、フォーカスを動かさない（記述の入力欄のフォーカス・キー操作をそのままにする）
    el.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) e.preventDefault();
    });
    const grip = el.querySelector('.tools-drag');
    grip.addEventListener('pointerdown', onDragStart);
    grip.addEventListener('pointermove', onDragMove);
    grip.addEventListener('pointerup', onDragEnd);
    grip.addEventListener('pointercancel', onDragEnd);
    document.body.append(el);
    document.body.classList.add('tools-open');
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    if (memo) {
      memoTab = loadTools().memoTab ?? memoTab; // 練習と模試のパネルで同じタブ（端末ごと）
      setupMemo();
    }
    setHeight(initialHeight(k, loadTools(), window.innerHeight));
    if (memo) paintMemo();
    else paint();
    paintBar();
  }

  function close() {
    if (!kind) return;
    kind = null;
    drag = null;
    ink = null;
    for (const off of watchers) off();
    watchers = [];
    el?.remove();
    el = null;
    document.body.classList.remove('tools-open');
    root().style.removeProperty('--tools-h');
    window.removeEventListener('resize', onResize);
    window.visualViewport?.removeEventListener('resize', onResize);
    paintBar();
  }

  /** 回が終わった（結果の画面・やめる・中断）：閉じて、電卓の値・式も消す（メモリーも。回をまたいで残さない）。メモも全部消す */
  function end() {
    close();
    calc = calcInit();
    answerable = false;
    book = new Map();
    qid = null;
    pen = 'pen';
  }

  // ---- つまみで高さを変える ----

  function onDragStart(e) {
    if (e.target.closest('button') || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag = { id: e.pointerId, y: e.clientY, h: height };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    el.classList.add('is-dragging');
    e.preventDefault();
  }

  function onDragMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    setHeight(clampHeight(drag.h + (drag.y - e.clientY), limits()));
  }

  function onDragEnd(e) {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    el?.classList.remove('is-dragging');
    saveTools(kind === 'memo' ? { memoH: height } : { calcH: height });
  }

  // ---- 表示 ----

  function paint() {
    if (!el) return;
    const d = calcDisplay(calc);
    const value = el.querySelector('.calc-value');
    value.textContent = d.value;
    value.classList.toggle('is-err', d.err);
    value.classList.toggle('is-long', d.value.length > 13);
    el.querySelector('.calc-expr').textContent = d.expr;
    el.querySelector('.calc-mem').classList.toggle('is-on', d.mem);
    const ans = el.querySelector('.calc-answer');
    ans.classList.toggle('is-off', !answerable); // 出さないときも場所は残す（visibility: hidden）
    if (d.err) ans.setAttribute('aria-disabled', 'true');
    else ans.removeAttribute('aria-disabled');
  }

  /** 上のバーのボタンの押された状態（バーは出題画面の描き直しで作り直されるので、barHtml でも同じものを出す） */
  function paintBar() {
    for (const k of ['calc', 'memo']) for (const b of document.querySelectorAll(`[data-action="tool-${k}"]`)) b.setAttribute('aria-pressed', String(kind === k));
  }

  /** キーで押したときに、そのボタンを一瞬押した見た目にする */
  function flash(key) {
    const b = el?.querySelector(`[data-k="${CSS.escape(key)}"]`);
    if (!b) return;
    b.classList.add('is-pressed');
    setTimeout(() => b.classList.remove('is-pressed'), 120);
  }

  function press(key) {
    calc = calcPress(calc, key);
    paint();
  }

  /** 「答えに入れる」：表示の値を記述の入力欄に置き換えで入れる。キーを打ったときと同じ input イベントを通す */
  function insertAnswer() {
    const text = calcAnswerText(calc);
    const input = document.getElementById('written');
    if (text == null || !answerable || !input || input.disabled) return;
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // ---- メモ（フェーズ2） ----

  const curMemo = () => memoFor(book, qid ?? '');
  const setMemo = (m) => book.set(qid ?? '', m);
  const canvas = () => el?.querySelector('.memo-canvas');

  /** メモを開いたとき：描く・文字・大きさ・テーマの見張り */
  function setupMemo() {
    const cv = canvas();
    cv.addEventListener('pointerdown', onInkDown);
    cv.addEventListener('pointermove', onInkMove);
    cv.addEventListener('pointerup', onInkEnd);
    cv.addEventListener('pointercancel', onInkEnd);
    cv.addEventListener('lostpointercapture', onInkEnd);
    cv.addEventListener('contextmenu', (e) => e.preventDefault()); // 長押しのメニューを出さない
    const ta = el.querySelector('.memo-text');
    ta.addEventListener('input', () => setMemo(memoSetText(curMemo(), ta.value)));
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => fitCanvas());
      ro.observe(el.querySelector('.memo-draw'));
      watchers.push(() => ro.disconnect());
    }
    // 線の色はテーマの文字の色：テーマを変えたら描き直す（設定の data-theme・端末のダーク）
    const mo = new MutationObserver(() => drawInk());
    mo.observe(root(), { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    watchers.push(() => mo.disconnect());
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (mq?.addEventListener) {
      const onScheme = () => drawInk();
      mq.addEventListener('change', onScheme);
      watchers.push(() => mq.removeEventListener('change', onScheme));
    }
  }

  /** canvas の大きさを枠に合わせる（devicePixelRatio に合わせて、にじませない）。座標は CSS の px のまま（縮めない） */
  function fitCanvas() {
    const cv = canvas();
    if (!cv) return;
    const box = cv.parentElement;
    const w = box.clientWidth;
    const h = box.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    if (cv.width === bw && cv.height === bh) return;
    cv.width = bw;
    cv.height = bh;
    cv.style.width = `${w}px`;
    cv.style.height = `${h}px`;
    drawInk();
  }

  /** 線を全部描き直す（描いている途中の線も） */
  function drawInk() {
    const cv = canvas();
    if (!cv) return;
    const g = cv.getContext('2d');
    if (!g) return;
    const dpr = cv.width / Math.max(1, parseFloat(cv.style.width) || cv.width);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cv.width, cv.height);
    const color = getComputedStyle(cv).color;
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineWidth = PEN_WIDTH;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    const m = curMemo();
    const lines = m.strokes.map((s) => s.pts);
    if (ink?.pts) lines.push(ink.pts);
    for (const pts of lines) {
      if (pts.length === 1) {
        g.beginPath();
        g.arc(pts[0][0], pts[0][1], PEN_WIDTH / 2, 0, Math.PI * 2);
        g.fill();
        continue;
      }
      g.beginPath();
      g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
      g.stroke();
    }
    cv.dataset.strokes = String(m.strokes.length); // テストと読み上げの手がかり
  }

  /** タブ・道具の押せる／押せない・文字のメモの中身・線（問題を移ったとき・操作のたび） */
  function paintMemo() {
    if (!el || kind !== 'memo') return;
    const m = curMemo();
    for (const t of el.querySelectorAll('.memo-tab')) t.setAttribute('aria-selected', String(t.dataset.tab === memoTab));
    el.dataset.tab = memoTab;
    el.querySelector('.memo-tools').classList.toggle('is-off', memoTab !== 'draw'); // 場所は残す（× がずれない）
    el.querySelector('.memo-draw').hidden = memoTab !== 'draw';
    const ta = el.querySelector('.memo-text');
    ta.hidden = memoTab !== 'text';
    if (ta.value !== m.text) ta.value = m.text;
    el.querySelector('[data-action="memo-pen"]').setAttribute('aria-pressed', String(pen === 'pen'));
    el.querySelector('[data-action="memo-eraser"]').setAttribute('aria-pressed', String(pen === 'eraser'));
    el.querySelector('.memo-canvas').classList.toggle('is-eraser', pen === 'eraser');
    const off = (sel, v) => {
      const b = el.querySelector(sel);
      if (v) b.setAttribute('aria-disabled', 'true');
      else b.removeAttribute('aria-disabled');
    };
    off('[data-action="memo-undo"]', !m.undo.length);
    off('[data-action="memo-clear"]', !m.strokes.length);
    if (memoTab === 'draw') {
      fitCanvas();
      drawInk();
    }
  }

  const inkPos = (e) => {
    const r = canvas().getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  /** 描き始め：最初の指（またはマウス・ペン）だけ。描いている間は画面をスクロールさせない（css の touch-action: none も） */
  function onInkDown(e) {
    if (ink || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const p = inkPos(e);
    if (pen === 'eraser') {
      eraseSeq += 1;
      ink = { id: e.pointerId, last: p, g: eraseSeq };
      eraseTo(p);
    } else {
      ink = { id: e.pointerId, pts: addPoint([], p[0], p[1]) };
      drawInk();
    }
  }

  function onInkMove(e) {
    if (!ink || e.pointerId !== ink.id) return;
    e.preventDefault();
    const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const ev of list.length ? list : [e]) {
      const p = inkPos(ev);
      if (ink.pts) ink.pts = addPoint(ink.pts, p[0], p[1]);
      else eraseTo(p);
    }
    if (ink?.pts) drawInk();
  }

  function onInkEnd(e) {
    if (!ink || e.pointerId !== ink.id) return;
    const done = ink;
    ink = null;
    if (done.pts) setMemo(memoAddStroke(curMemo(), done.pts));
    paintMemo();
  }

  /** 消しゴム：前の位置から今の位置までにさわった線を丸ごと消す（ひと引きは、元に戻すで一緒に戻る） */
  function eraseTo(p) {
    const before = curMemo();
    const after = memoErase(before, ink.last, p, ink.g);
    ink.last = p;
    if (after !== before) {
      setMemo(after);
      drawInk();
    }
  }

  function memoAction(a, btn) {
    if (a === 'memo-tab') {
      const t = btn.dataset.tab === 'text' ? 'text' : 'draw';
      if (t !== memoTab) {
        memoTab = t;
        saveTools({ memoTab });
      }
    } else if (a === 'memo-pen') pen = 'pen';
    else if (a === 'memo-eraser') pen = 'eraser';
    else if (btn.getAttribute('aria-disabled') === 'true') return;
    else if (a === 'memo-undo') setMemo(memoUndo(curMemo()));
    else if (a === 'memo-clear') setMemo(memoClear(curMemo()));
    paintMemo();
  }

  // ---- 出題画面から呼ぶもの ----

  return {
    /** 上のバーに置くボタン（電卓・メモ） */
    barHtml: () =>
      `<button type="button" class="icon-btn tool-btn" data-action="tool-calc" aria-pressed="${kind === 'calc'}" aria-label="電卓">${icon('calc')}</button>` +
      `<button type="button" class="icon-btn tool-btn" data-action="tool-memo" aria-pressed="${kind === 'memo'}" aria-label="メモ">${icon('pen')}</button>`,

    /** 出題画面を描き直したあと：「答えに入れる」を出すか、いまの問題（メモは問題ごと）、下のボタンの高さ（パネルの位置） */
    update({ answerable: a = false, qid: q = null } = {}) {
      answerable = !!a;
      const moved = q !== qid;
      if (moved) {
        qid = q;
        ink = null; // 描いている途中に問題が変わったら、その線は捨てる
      }
      if (!kind) return;
      setHeight();
      if (kind === 'calc') paint();
      else if (moved) paintMemo();
    },

    /** パネル・バーのボタン。処理したら true */
    onAction(btn) {
      const a = btn.dataset.action;
      if (a === 'tool-calc' || a === 'tool-memo') {
        const k = a === 'tool-calc' ? 'calc' : 'memo';
        if (kind === k) close();
        else open(k); // もう片方が開いていたら閉じる（同時に開くのは1つだけ）
        btn.blur?.(); // Enter が「次へ」に効くように（フォーカスしたボタンを押し直さない）
        return true;
      }
      if (a?.startsWith('memo-')) {
        if (kind === 'memo') memoAction(a, btn);
        return true;
      }
      if (a === 'tool-close') {
        close();
        return true;
      }
      if (a === 'calc') {
        press(btn.dataset.k);
        return true;
      }
      if (a === 'calc-answer') {
        if (btn.getAttribute('aria-disabled') !== 'true') insertAnswer();
        return true;
      }
      return false;
    },

    /** パソコンのキー（memoKey・calcKey）。メモ・電卓が使ったら true（呼んだ側は、ほかのキー操作をしない） */
    onKeydown(e, inInput) {
      const inMemoText = kind === 'memo' && !!el?.contains(e.target) && e.target.tagName === 'TEXTAREA';
      const m = memoKey(e, { open: kind === 'memo', inInput, inMemoText });
      if (m === 'type') return true; // 文字のメモに入力中：キーは文字の入力に使う（既定の動きのまま。ほかの操作はしない）
      if (m === 'blur' || m === 'close') {
        e.preventDefault();
        if (m === 'blur') e.target.blur?.();
        else close();
        return true;
      }
      const k = calcKey(e, { open: kind === 'calc', inInput });
      if (!k) return false;
      e.preventDefault();
      if (k === 'close') close();
      else {
        press(k);
        flash(k);
      }
      return true;
    },

    isOpen: (k = 'calc') => kind === k,
    end,
    close,
  };
}
