// 出題画面の道具のパネル（設計書 27）：画面の下から出る「電卓」（フェーズ2 で「メモ」も入る）。
// 練習・今日の復習（js/quiz.js）と模試（js/mock-exam.js）が1つずつ作って使う（同時に出題することはない）。
//
//   - 上のバーのボタン（barHtml）で開く／閉じる。開いた状態は、問題を移っても保つ。回が終わる（end）と閉じて、電卓の値も消す
//   - パネルは body の直下に置く（出題画面の描き直しで消えない）。答え合わせ・次へのボタン（.quiz-actions）の上に乗せ、
//     キーボードが出たときは var(--kb) の上に。問題の領域の下には、パネルの高さぶんの余白（css の --tools-h）
//   - 上のつまみ（と見出しの段）を上下に引くと高さが変わる（Pointer Events）。最後の高さは端末ごとに覚える（localStorage study-navi:tools）
//   - 電卓の計算は js/calc.js（純粋）、キーの対応は js/keys.js の calcKey
import { calcAnswerText, calcDisplay, calcInit, calcPress, OP_SYMBOL } from './calc.js';
import { calcKey } from './keys.js';
import { icon } from './icons.js';
import { esc } from './format.js';

const STORE_KEY = 'study-navi:tools';
/** 電卓の高さ：最小（ボタンが約 40px）と、初め（中身がちょうど入る＝ボタン約 48px） */
export const CALC_MIN = 260;
export const CALC_INIT = 290;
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

/**
 * @returns 出題画面が使う道具のパネル
 */
export function createToolsPanel() {
  let kind = null; // 開いている道具（'calc'）。null＝閉じている
  let calc = calcInit(); // 電卓の状態（その回のあいだ残す）
  let answerable = false; // 「答えに入れる」を出すか（記述式で、答え合わせ・採点の前）
  let el = null; // パネルの要素
  let want = CALC_INIT; // 選んだ高さ（画面が小さいときは、収まる高さで出す）
  let height = 0; // いまの高さ
  let drag = null; // 引いている間：{ id, y, h }

  const root = () => document.documentElement;

  // ---- 高さ ----

  function limits() {
    const bar = document.querySelector('.quiz-bar');
    const actions = document.querySelector('.quiz-actions');
    const kb = parseFloat(getComputedStyle(root()).getPropertyValue('--kb')) || 0;
    return { min: CALC_MIN, viewH: window.innerHeight, kb, actionsH: actions?.offsetHeight ?? 0, barH: bar?.offsetHeight ?? 0 };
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
    el.setAttribute('aria-label', '電卓');
    el.innerHTML = `
      <div class="tools-drag" role="separator" aria-orientation="horizontal" aria-label="パネルの高さ（上下に引いて変える）" aria-valuemin="${CALC_MIN}">
        <span class="tools-grip" aria-hidden="true"></span>
        <div class="tools-head">
          <h2 class="tools-title">電卓</h2>
          <p class="calc-expr" aria-hidden="true"></p>
          <span class="calc-mem" aria-label="メモリーあり">M</span>
          <button type="button" class="icon-btn tools-close" data-action="tool-close" aria-label="電卓を閉じる">${icon('close')}</button>
        </div>
      </div>
      <div class="calc">
        <output class="calc-value" aria-live="polite"></output>
        <div class="calc-keys">${calcKeysHtml()}</div>
      </div>`;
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
    setHeight(loadTools().calcH ?? CALC_INIT);
    paint();
    paintBar();
  }

  function close() {
    if (!kind) return;
    kind = null;
    drag = null;
    el?.remove();
    el = null;
    document.body.classList.remove('tools-open');
    root().style.removeProperty('--tools-h');
    window.removeEventListener('resize', onResize);
    window.visualViewport?.removeEventListener('resize', onResize);
    paintBar();
  }

  /** 回が終わった（結果の画面・やめる・中断）：閉じて、電卓の値・式も消す（メモリーも。回をまたいで残さない） */
  function end() {
    close();
    calc = calcInit();
    answerable = false;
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
    saveTools({ calcH: height });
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
    for (const b of document.querySelectorAll('[data-action="tool-calc"]')) b.setAttribute('aria-pressed', String(kind === 'calc'));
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

  // ---- 出題画面から呼ぶもの ----

  return {
    /** 上のバーに置くボタン（電卓）。フェーズ1 ではメモのボタンは出さない */
    barHtml: () =>
      `<button type="button" class="icon-btn tool-btn" data-action="tool-calc" aria-pressed="${kind === 'calc'}" aria-label="電卓">${icon('calc')}</button>`,

    /** 出題画面を描き直したあと：「答えに入れる」を出すか、下のボタンの高さ（パネルの位置） */
    update({ answerable: a = false } = {}) {
      answerable = !!a;
      if (!kind) return;
      setHeight();
      paint();
    },

    /** パネル・バーのボタン。処理したら true */
    onAction(btn) {
      const a = btn.dataset.action;
      if (a === 'tool-calc') {
        if (kind === 'calc') close();
        else open('calc');
        btn.blur?.(); // Enter が「次へ」に効くように（フォーカスしたボタンを押し直さない）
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

    /** パソコンのキー（calcKey）。電卓が使ったら true（呼んだ側は、ほかのキー操作をしない） */
    onKeydown(e, inInput) {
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
