// スタディナビ：画面の組み立てと操作（タブの切り替え・戻る・テーマ）。
// 計算は js/ の関数（grade・practice・today・srs・stats・packs）を呼ぶだけにして、ここには書かない

import { openDb } from './db.js';
import { importPack } from './packs.js';
import { loadSettings, saveSettings, APP_NAME } from './settings.js';
import { esc } from './format.js';
import { icon } from './icons.js';
import { setupDialogs, closeFigure, closeSheet, showFigure, alertDialog, toast } from './ui.js';
import { createTodayView } from './views/today.js';
import { createQuestionsView } from './views/questions.js';
import { createSettingsView } from './views/settings.js';
import { createMockView } from './views/mock.js';
import { createStatsView } from './views/stats.js';
import { createQuiz } from './quiz.js';
import { createMockExam } from './mock-exam.js';
import { createSyncControl } from './sync-control.js';
import { createTonightControl, googleScopes } from './tonight-control.js';
import { createGoogleAuth } from './drive.js';
import { CLIENT_ID } from './sync-config.js';

export const APP_VERSION = '0.19.1'; // sw.js の VERSION と一緒に上げる
const TAB_KEY = 'study-navi:tab';
const TABS = { today: '今日', questions: '問題', mock: '模試', stats: '分析', settings: '設定' };
const THEME_COLORS = { light: '#f9f9f7', dark: '#0d0d0d' };

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  db: null,
  settings: loadSettings(),
  tab: TABS[readTab()] ? readTab() : 'today', // 最後に開いていたタブから始める
};

function readTab() {
  try {
    return localStorage.getItem(TAB_KEY);
  } catch {
    return null;
  }
}

let shownLevel = null; // いまいる履歴の段（「戻る」のとき、どの段から戻ったかを見分ける）

/** 画面の部品に渡す道具 */
const ctx = {
  get db() {
    return state.db;
  },
  get settings() {
    return state.settings;
  },
  setSettings(patch) {
    state.settings = saveSettings(patch);
    applyTheme(state.settings.theme);
    return state.settings;
  },
  render: () => render(),
  /** 戻るボタン（スマホの「戻る」も）で1つ前の画面に戻れるように、履歴を1段積む */
  pushLevel(level) {
    history.pushState({ level }, '');
    shownLevel = level;
  },
  /** 積んだ段から戻る（積んでいなければ、すぐ閉じる） */
  popLevel(level, close) {
    if (history.state?.level === level) history.back();
    else {
      close();
      render();
    }
  },
  startQuiz: (opts) => quiz.start(opts),
  startQueue: (opts) => quiz.startQueue(opts),
  startMock: (opts) => exam.begin(opts),
  showMockResult: (runId) => exam.showResult(runId),
  importPackText,
  requestPersist,
  appVersion: APP_VERSION,
  /** 解いた回が終わった（練習・復習・模試）→ 同期（オンのときだけ） */
  runEnded: () => sync.runEnded(),
  /** 模試を始める前に、ほかの端末の途中保存を入れておく（同期がオンのときだけ。設計書 22） */
  syncSettle: (opts) => sync.settle(opts),
};

// Google のログイン（同期と今夜のパックで共用。トークンはメモリだけ）。求める範囲は、オンにしているものの分だけ：
// 同期＝drive.appdata、今夜のパック＝drive.readonly（設計書 26。オンにしたときだけ求める）
const auth = createGoogleAuth({ clientId: CLIENT_ID, scopes: () => googleScopes() });

// 同期（設計書 21）。オフなら何もしない（Google のスクリプトも読み込まない＝外部との通信なし）
const sync = createSyncControl({
  auth,
  getDb: () => state.db,
  getSettings: () => state.settings,
  // 同期で目標・区切りが変わったとき（ほかの端末で変えた値）。更新時刻は合体の結果のまま（touchSettings しない）
  setSettings: (patch) => (state.settings = saveSettings(patch)),
  appVersion: APP_VERSION,
  onUpdate: () => {
    refreshAfterSync();
    tonight?.check('visible'); // 同期のときに、今夜のパックも確かめる（間引きは同期と同じ。オフなら何もしない）
  },
  // 模試の途中保存が変わった → 解いている模試を置き換える・閉じる（設計書 22）
  onMocks: (keys) => exam.onSynced(keys),
});
ctx.sync = sync;

// 今夜のパック（設計書 26）。オフなら何もしない（権限も求めない・Google と通信しない）。取り込んだら、同期がオンならほかの端末へ送る
const tonight = createTonightControl({
  auth,
  getDb: () => state.db,
  onUpdate: () => refreshAfterSync(),
  onImported: () => sync.runEnded(),
});
ctx.tonight = tonight;

/**
 * 同期の状態が変わった・記録が入ったら、いまの画面を描き直す。
 * 解いている間（出題・模試）と、入力欄を使っている間は描き直さない（解く画面を邪魔しない。次に描くときに反映される）
 */
function refreshAfterSync() {
  if (!state.db || fullscreen()) return;
  const a = document.activeElement;
  if (a && a.closest('#view') && a.matches('input, textarea, select')) return;
  render();
}

const todayView = createTodayView(ctx);
const questionsView = createQuestionsView(ctx);
const settingsView = createSettingsView(ctx);
const mockView = createMockView(ctx);
const statsView = createStatsView(ctx);
const quiz = createQuiz(ctx);
const exam = createMockExam(ctx);

/** 画面いっぱいに出しているもの（練習・今日の復習の出題、模試）。なければ null */
const fullscreen = () => (quiz.isActive() ? quiz : exam.isActive() ? exam : null);

// =====================================================================
// 画面の描き分け
// =====================================================================

let renderSeq = 0;

async function render() {
  const seq = ++renderSeq;
  const full = fullscreen();
  document.body.classList.toggle('in-quiz', !!full);
  if (full) {
    full.render($('#view'));
    return;
  }
  for (const b of $$('.tabbar [data-tab]')) {
    if (b.dataset.tab === state.tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  let screen;
  try {
    if (state.tab === 'today') screen = await todayView.screen();
    else if (state.tab === 'questions') screen = await questionsView.screen();
    else if (state.tab === 'mock') screen = await mockView.screen();
    else if (state.tab === 'settings') screen = await settingsView.screen();
    else if (state.tab === 'stats') screen = await statsView.screen();
  } catch (e) {
    console.error(e);
    screen = { title: TABS[state.tab], html: `<div class="warn">${icon('alert')}<span>読み込めませんでした。アプリを開き直してください。</span></div>` };
  }
  if (seq !== renderSeq || fullscreen()) return; // 読み込みの間に、別の画面に切り替わった
  $('#page-title').textContent = screen.title || state.settings.appName;
  $('.topbar-back').hidden = !screen.back;
  $('#view').innerHTML = screen.html;
  screen.after?.($('#view')); // グラフは、画面に出してから（幅が決まってから）描く
}

function switchTab(tab) {
  if (!TABS[tab]) return;
  state.tab = tab;
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    /* 覚えられなくても動く */
  }
  window.scrollTo({ top: 0 });
  render();
}

// =====================================================================
// テーマ（設定の theme：system ＝端末に合わせる／light／dark）
// =====================================================================

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;
  // アドレスバー・タスク切り替えの色
  for (const m of $$('meta[name="theme-color"]')) {
    const own = m.media.includes('dark') ? 'dark' : 'light';
    m.content = THEME_COLORS[theme === 'light' || theme === 'dark' ? theme : own];
  }
}

// =====================================================================
// 問題パックの取り込み（設定のファイル・問題タブのサンプル）
// =====================================================================

/**
 * パックの JSON を取り込んで、結果をダイアログで知らせる
 * @returns {Promise<boolean>} 取り込めたか
 */
async function importPackText(text) {
  let r;
  try {
    r = await importPack(state.db, text);
  } catch (e) {
    console.error(e);
    await alertDialog({ title: '取り込めませんでした', message: '保存できませんでした。端末の空き容量を確認してください。' });
    return false;
  }
  if (!r.ok) {
    const shown = r.errors.slice(0, 8);
    const more = r.errors.length - shown.length;
    await alertDialog({
      title: '取り込めませんでした',
      html: `<p class="modal-text">問題パックの中身に、次のまちがいがあります。</p>
        <ul class="modal-errors">${shown.map((m) => `<li>${esc(m)}</li>`).join('')}${more > 0 ? `<li>ほか ${more}件</li>` : ''}</ul>`,
    });
    return false;
  }
  requestPersist();
  const lines = r.isUpdate
    ? [
        ['新しい問題', r.added],
        ['中身が変わった問題', r.updated],
        ['変わらない問題', r.unchanged],
        ['パックから消えた問題', r.removed],
      ]
    : [['問題', r.total]];
  await alertDialog({
    title: r.isUpdate ? 'パックを更新しました' : 'パックを取り込みました',
    html: `<p class="modal-text">「${esc(r.title)}」</p>
      <ul class="modal-list">${lines.map(([k, v]) => `<li><span>${esc(k)}</span><b>${v}問</b></li>`).join('')}</ul>
      ${r.isUpdate ? '<p class="hint">解いた記録は、そのまま引き継ぎます。パックから消えた問題も、記録は残します。</p>' : ''}
      ${sync.view() ? '<p class="hint">同期がオンなので、ほかの端末にも次の同期でこのパックが入ります（同じパックは、版の新しい方になります）。</p>' : ''}
      ${r.warnings.length ? `<p class="hint">${r.warnings.map(esc).join('<br>')}</p>` : ''}`,
  });
  sync.runEnded(); // 同期がオンなら、取り込んだパックをドライブに送る（オフなら何もしない）
  return true;
}

/** 保存したデータを、ブラウザが勝手に消さないように頼む（容量が足りないときに消される対象から外す） */
function requestPersist() {
  navigator.storage?.persist?.().catch(() => {});
}

// =====================================================================
// 操作
// =====================================================================

async function onClick(e) {
  const t = e.target;
  if (!state.db) return;
  const zoom = t.closest('[data-zoom]'); // 問題の図を大きく見る（練習・模試・解説で共通）
  if (zoom) {
    showFigure(zoom.closest('[data-fig]')?.querySelector('.fig-img'));
    return;
  }
  const full = fullscreen();
  if (full) {
    const b = t.closest('[data-action]');
    if (b) full.onAction(b);
    return;
  }
  const tab = t.closest('.tabbar [data-tab]');
  if (tab) {
    switchTab(tab.dataset.tab);
    return;
  }
  const go = t.closest('[data-goto]');
  if (go) {
    closeSheet();
    switchTab(go.dataset.goto);
    return;
  }
  const btn = t.closest('[data-action]');
  if (!btn || btn.getAttribute('aria-disabled') === 'true') return;
  if (btn.dataset.action === 'close-sheet') closeSheet();
  else if (btn.dataset.action === 'back') (state.tab === 'mock' ? mockView : questionsView).back();
  else if (state.tab === 'today') todayView.onAction(btn);
  else if (state.tab === 'questions') questionsView.onAction(btn);
  else if (state.tab === 'mock') mockView.onAction(btn);
  else if (state.tab === 'stats') statsView.onAction(btn);
  else if (state.tab === 'settings') settingsView.onAction(btn);
}

function onChange(e) {
  const t = e.target;
  if (t.id === 'pack-file') {
    const file = t.files?.[0];
    t.value = '';
    if (file) settingsView.onFile(file);
  } else if (t.id === 'csv-file') {
    const file = t.files?.[0];
    t.value = '';
    if (file) settingsView.onCsv(file);
  } else if (t.id === 'backup-file') {
    const file = t.files?.[0];
    t.value = '';
    if (file) settingsView.onBackup(file);
  } else if (t.id === 'day-start') settingsView.onDayStart(t.value);
  else if (t.id === 'stats-pack') statsView.onPack(t.value);
}

/** スマホの「戻る」：積んだ段（パックの中・模試のセット・出題中・模試を解いている間）から1つ戻る */
function onPopState() {
  closeFigure();
  const level = history.state?.level ?? null;
  const from = shownLevel;
  shownLevel = level;
  if (quiz.isActive() && level !== 'quiz') {
    quiz.close();
    sync.runEnded(); // スマホの「戻る」でやめた → 解いた分を同期（オンのときだけ）
  }
  if (exam.isActive() && level !== 'mock') exam.close();
  // パックの中・模試のセットは、その段から出たときに閉じる（両方の段が積んであるとき、戻った先の段を見るだけでは閉じられない）。
  // 出題（quiz・mock）へ進んだときは開いたまま
  const leftTo = (own) => !level || (from === own && level !== own && level !== 'quiz' && level !== 'mock');
  if (leftTo('pack')) questionsView.closePack();
  if (leftTo('mock-set')) mockView.closeSet();
  render();
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('service worker', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) toast('新しいバージョンになりました。次に開いたときから使えます');
  });
}

async function init() {
  for (const el of $$('[data-icon]')) el.innerHTML = icon(el.dataset.icon);
  // 開き直したとき、ブラウザは前の履歴の段（パックの中・模試のセットなど）を覚えているが、画面は一覧から始まる。
  // 段が残っていると「戻る」で一覧に戻れないので、消しておく
  if (history.state?.level) history.replaceState(null, '');
  applyTheme(state.settings.theme);
  setupDialogs();
  document.addEventListener('click', onClick);
  document.addEventListener('change', onChange);
  document.addEventListener('input', (e) => fullscreen()?.onInput(e));
  document.addEventListener('keydown', (e) => fullscreen()?.onKeydown(e));
  document.addEventListener('focusin', (e) => fullscreen()?.onFocusIn(e));
  window.addEventListener('popstate', onPopState);
  document.addEventListener('visibilitychange', () => {
    // 模試の時間は、アプリを開いている間だけ進める（離れたら止めて、途中保存）
    exam.onVisibility(document.hidden);
    // 開いたまま日付が変わったとき（ホーム画面から戻ったとき）に、今日タブを数え直す
    if (!document.hidden && state.db && state.tab === 'today' && !fullscreen()) render();
  });
  window.addEventListener('pagehide', () => exam.onVisibility(true));
  // 画面の幅が変わったら（向きを変えたとき）、分析のグラフを描き直す
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.tab === 'stats' && state.db && !fullscreen()) statsView.redraw();
    }, 150);
  });
  registerServiceWorker();
  $('#app').hidden = false;
  try {
    state.db = await openDb();
  } catch (e) {
    console.error(e);
    $('#page-title').textContent = APP_NAME;
    $('#view').innerHTML = `<div class="warn">${icon('alert')}<span>データを保存する場所（IndexedDB）が使えません。プライベートモードでないか確認して、開き直してください。</span></div>`;
    return;
  }
  sync.start();
  tonight.start();
  render();
}

init();
