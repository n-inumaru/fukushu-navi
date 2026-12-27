// 画面の共通部品：下から出る画面（シート）、確認ダイアログ、お知らせ（トースト）、キーボードの高さ
// （完済ナビ App\js\ui.js から、この画面で使うものを写した。パスコードの数字キーは使わないので入れていない）

import { esc } from './format.js';
import { icon } from './icons.js';

const byId = (id) => document.getElementById(id);

/** ダイアログを一度だけ準備する */
export function setupDialogs() {
  const sheet = byId('sheet');
  // 背景をタップしたら閉じる
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) sheet.close();
  });
  // 閉じたら中身を消す（すぐ開き直したときは消さない）
  sheet.addEventListener('close', () => {
    if (!sheet.open) sheet.innerHTML = '';
  });
  const figure = byId('figure');
  figure.addEventListener('click', () => figure.close());
  figure.addEventListener('close', () => {
    if (!figure.open) figure.innerHTML = '';
  });
  trackKeyboard();
}

/**
 * 画面のキーボードの高さを、CSS の変数 --kb（px）に入れる。シートと、出題画面の下のボタンは、この高さだけ持ち上がる（style.css）。
 * Android の Chrome は、キーボードが出ても「画面の高さ」は変わらず、見える範囲（visualViewport）だけが小さくなる。
 * そのため、画面の下にあるものが、キーボードの裏に隠れてしまう。
 * 画面の高さも一緒に縮む環境では、差が0になるので、二重に持ち上げることはない。
 */
function trackKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  let frame = 0;
  const update = () => {
    frame = 0;
    // ピンチで拡大しているときは、見える範囲が小さいだけなので、キーボードとは見なさない
    const raw = vv.scale > 1.01 ? 0 : document.documentElement.clientHeight - vv.height - vv.offsetTop;
    const kb = raw > 100 ? Math.round(raw) : 0; // 100px 以下の差（アドレスバーの出入りなど）は、キーボードではない
    document.documentElement.style.setProperty('--kb', `${kb}px`);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  vv.addEventListener('resize', schedule);
  vv.addEventListener('scroll', schedule);
}

// ---- シート ----

export function openSheet(html) {
  const dlg = byId('sheet');
  dlg.innerHTML = `<div class="sheet-inner">${html}</div>`;
  if (!dlg.open) dlg.showModal();
  return dlg;
}

export function closeSheet() {
  const dlg = byId('sheet');
  if (dlg.open) dlg.close();
}

export function closeAllDialogs() {
  for (const id of ['modal', 'sheet', 'figure']) {
    const d = byId(id);
    if (d && d.open) d.close();
  }
}

// ---- 図を大きく見る ----

/** 問題の図を画面いっぱいに出す（スマホでは画面より広く出して、指で動かして見る）。どこを押しても閉じる */
export function showFigure(img) {
  const dlg = byId('figure');
  if (!img || dlg.open) return;
  dlg.innerHTML = `<div class="figure-body" tabindex="0"><img src="${esc(img.src)}" alt="${esc(img.alt)}"></div><button type="button" class="btn figure-close" autofocus>閉じる</button>`;
  dlg.showModal();
}

export function closeFigure() {
  const dlg = byId('figure');
  if (dlg.open) dlg.close();
}

/** シートの見出し（タイトルと閉じるボタン） */
export const sheetHead = (title) => `
  <div class="sheet-handle" aria-hidden="true"></div>
  <div class="sheet-head">
    <h2>${esc(title)}</h2>
    <button type="button" class="icon-btn" data-action="close-sheet" aria-label="閉じる">${icon('close')}</button>
  </div>`;

// ---- 確認ダイアログ ----

/** @returns {Promise<boolean>} */
export function confirmDialog({ title, message = '', html = '', okLabel = 'OK', cancelLabel = 'キャンセル', danger = false }) {
  return new Promise((resolve) => {
    const dlg = byId('modal');
    dlg.innerHTML = `
      <h2 class="modal-title">${esc(title)}</h2>
      ${message ? `<p class="modal-text">${esc(message)}</p>` : ''}
      ${html}
      <div class="modal-actions">
        ${cancelLabel ? `<button type="button" class="btn" data-answer="no">${esc(cancelLabel)}</button>` : ''}
        <button type="button" class="btn ${danger ? 'btn-danger-solid' : 'btn-primary'}" data-answer="yes">${esc(okLabel)}</button>
      </div>`;
    let answered = false;
    const finish = (v) => {
      if (answered) return;
      answered = true;
      dlg.removeEventListener('click', onClick);
      dlg.removeEventListener('close', onClose);
      if (dlg.open) dlg.close();
      resolve(v);
    };
    const onClick = (e) => {
      const b = e.target.closest('[data-answer]');
      if (b) finish(b.dataset.answer === 'yes');
      else if (e.target === dlg) finish(false);
    };
    // 前のダイアログの「閉じた」通知が遅れて届いても無視する
    const onClose = () => {
      if (!dlg.open) finish(false);
    };
    dlg.addEventListener('click', onClick);
    dlg.addEventListener('close', onClose);
    dlg.showModal();
  });
}

export function alertDialog({ title, message = '', html = '', okLabel = 'OK' }) {
  return confirmDialog({ title, message, html, okLabel, cancelLabel: '' });
}

// ---- お知らせ（トースト） ----

let toastSeq = 0;
export function toast(text, ms = 2800) {
  const el = byId('toast');
  const seq = ++toastSeq;
  el.textContent = text;
  el.classList.remove('show');
  try {
    if (el.matches(':popover-open')) el.hidePopover();
    el.showPopover(); // ダイアログより手前に出す
  } catch {
    /* popover 非対応 */
  }
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    if (seq !== toastSeq) return;
    el.classList.remove('show');
    setTimeout(() => {
      try {
        if (seq === toastSeq && el.matches(':popover-open')) el.hidePopover();
      } catch {
        /* 何もしない */
      }
    }, 250);
  }, ms);
}
