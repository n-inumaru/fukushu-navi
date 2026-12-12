// 「設定」タブ：1日の目標・1日の区切りの時刻、PC とスマホの同期（設計書 21）、今夜のパック（設計書 26）、問題パック（取り込み・一覧・削除）、模試の結果 CSV の取り込み、
// バックアップ（書き出し・読み込み）、テーマ、このアプリについて

import { deletePack, packFootprint } from '../packs.js';
import { importCsv } from '../csv-import.js';
import { buildBackup, backupFileName, parseBackup, restoreBackup, MAX_BACKUP_BYTES } from '../backup.js';
import { loadMockConfig, saveMockConfig, pruneMockConfig } from '../mock-config.js';
import { esc, num, dateText, dateTimeText } from '../format.js';
import { icon } from '../icons.js';
import { confirmDialog, alertDialog, toast } from '../ui.js';
import { goalSteps, stepGoal, dayStartLabel, DAY_START_CHOICES } from '../settings.js';
import { cleanDeviceName, MAX_DEVICE_NAME, STALE_DAYS } from '../sync.js';
import { RESULT_TEXT } from '../sync-run.js';

const MAX_FILE_BYTES = 30 * 1024 * 1024; // 問題パックの大きさの上限（数千問でも数MB）
const MAX_CSV_BYTES = 20 * 1024 * 1024; // 模試の結果 CSV の大きさの上限（1回45問なら数十KB）
const LAST_BACKUP_KEY = 'study-navi:last-backup';
const MAX_SHOWN = 5; // 取り込めなかった理由を並べる数

const lastBackupAt = () => {
  try {
    const v = Number(localStorage.getItem(LAST_BACKUP_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
};

/** ファイルの文字を読む。UTF-8 でなければ Shift_JIS（Excel で保存し直した CSV）として読む */
async function readText(file) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('shift_jis').decode(buf);
  }
}

const listHtml = (rows) => `<ul class="modal-list">${rows.map(([k, v]) => `<li><span>${esc(k)}</span><b>${esc(v)}</b></li>`).join('')}</ul>`;
const NAME_PICKS = ['PC', 'スマホ', 'タブレット'];
const DAY_MS = 24 * 60 * 60 * 1000;

/** はじめに出す端末名（変えられる） */
const guessDeviceName = () => (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 'スマホ' : 'PC');

/** 前回の結果（設定に出す文） */
function resultText(r) {
  if (!r) return 'まだ同期していません';
  const base = RESULT_TEXT[r.code]?.text ?? '';
  if (r.code !== 'ok') return base;
  if (!r.files) return '同期しました（ほかの端末はまだありません）';
  const parts = [r.added ? `ほかの端末から ${num(r.added)}件の記録を入れました` : 'ほかの端末から入れる記録はありませんでした'];
  if (r.packsIn) parts.push(`問題パック ${num(r.packsIn)}個を受け取りました`);
  if (r.packsGone) parts.push(`ほかの端末で削除した問題パック ${num(r.packsGone)}個を消しました`);
  if (r.mocksIn) parts.push(`模試の途中保存 ${num(r.mocksIn)}個がほかの端末の続きになりました`);
  if (r.removed) parts.push(`削除したパックの記録 ${num(r.removed)}件を消しました`);
  return `同期しました（${parts.join('。')}）`;
}

const THEME_LABELS = [
  ['system', '端末に合わせる'],
  ['light', 'ライト'],
  ['dark', 'ダーク'],
];

export function createSettingsView(ctx) {
  let busy = false;

  async function screen() {
    const packs = await ctx.db.getAll('packs');
    packs.sort((a, b) => a.importedAt - b.importedAt || a.title.localeCompare(b.title, 'ja'));
    const [attempts, srs, runs] = await Promise.all([ctx.db.count('attempts'), ctx.db.count('srs'), ctx.db.count('runs')]);
    return { title: '設定', back: false, html: html(packs, { attempts, srs, runs }) };
  }

  function html(packs, counts) {
    const theme = ctx.settings.theme;
    const packRows = packs
      .map((p) => {
        const count = (p.sets || []).reduce((s, x) => s + x.count, 0);
        return `
        <li class="pack-row">
          <div class="pack-row-main">
            <span class="pack-row-title">${esc(p.title)}</span>
            <span class="pack-row-sub">${num(count)}問・版 ${esc(p.version)}・${esc(dateText(p.importedAt))}に取り込み</span>
          </div>
          <button type="button" class="btn btn-danger btn-sm" data-action="delete-pack" data-id="${esc(p.id)}" aria-label="「${esc(p.title)}」を削除">${icon('trash')}削除</button>
        </li>`;
      })
      .join('');
    const goal = ctx.settings.dailyGoal;
    const steps = goalSteps();
    return `
      <div class="card">
        <section class="set-sec">
          <h2 class="set-title">${icon('sun')}1日の目標</h2>
          <p class="set-text">「今日」タブで、1日に解く問題の数です。期限が来た復習の問題から先に入ります。</p>
          <div class="stepper" role="group" aria-label="1日の目標">
            <button type="button" class="btn stepper-btn" data-action="goal" data-dir="-1" aria-label="目標を減らす" ${goal <= steps[0] ? 'aria-disabled="true"' : ''}>${icon('minus')}</button>
            <output class="stepper-value" id="goal-value" aria-live="polite"><b>${num(goal)}</b>問</output>
            <button type="button" class="btn stepper-btn" data-action="goal" data-dir="1" aria-label="目標を増やす" ${goal >= steps[steps.length - 1] ? 'aria-disabled="true"' : ''}>${icon('plus')}</button>
          </div>
        </section>
        <section class="set-sec">
          <h2 class="set-title">${icon('moon')}1日の区切り</h2>
          <p class="set-text">この時刻より前に解いた問題は、前の日の分として数えます（夜中をまたいで勉強しても、1日が途中で切れないように）。</p>
          <label class="field field-tight">
            <span class="field-label">1日が始まる時刻</span>
            <select id="day-start" class="input select">
              ${DAY_START_CHOICES.map((h) => `<option value="${h}" ${h === ctx.settings.dayStartHour ? 'selected' : ''}>${dayStartLabel(h)}${h === 4 ? '（はじめの設定）' : h === 0 ? '（日付どおり）' : ''}</option>`).join('')}
            </select>
          </label>
        </section>
        ${syncHtml()}
        ${tonightHtml()}
        <section class="set-sec">
          <h2 class="set-title">${icon('book')}問題パック</h2>
          <p class="set-text">問題パック（.json のファイル）を選んで取り込みます。同じパックをもう一度取り込むと「更新」になり、解いた記録はそのまま引き継ぎます。</p>
          <button type="button" class="btn btn-primary btn-block" data-action="import-pack" ${busy ? 'aria-disabled="true"' : ''}>${icon('upload')}ファイルから取り込む</button>
          ${packs.length ? `<ul class="pack-rows">${packRows}</ul>` : '<p class="hint">まだパックがありません。「問題」タブからサンプル（架空の10問）も試せます。</p>'}
        </section>
        <section class="set-sec">
          <h2 class="set-title">${icon('file')}模試の結果（CSV）</h2>
          <p class="set-text">html5-lv2-mock の模試で書き出した結果の CSV を取り込みます。先に、その模試の問題パックを取り込んでおいてください。同じ結果を2回取り込んでも、重複しません。</p>
          <button type="button" class="btn btn-block" data-action="import-csv">${icon('upload')}CSVを取り込む</button>
        </section>
        <section class="set-sec">
          <h2 class="set-title">${icon('history')}バックアップ</h2>
          <p class="set-text">解いた記録・復習の予定・模試の結果をファイルに書き出して、あとで読み込めます（端末を替えるときや、念のために）。問題パックは含みません（元のファイルから取り込み直せます）。</p>
          <ul class="modal-list backup-now">
            <li><span>解いた記録</span><b>${num(counts.attempts)}件</b></li>
            <li><span>復習の予定</span><b>${num(counts.srs)}問</b></li>
            <li><span>模試・練習の回</span><b>${num(counts.runs)}回</b></li>
            <li><span>前回の書き出し</span><b id="last-backup">${lastBackupAt() ? esc(dateTimeText(lastBackupAt())) : 'まだ書き出していません'}</b></li>
          </ul>
          <div class="btn-col">
            <button type="button" class="btn btn-primary btn-block" data-action="export-backup">${icon('download')}書き出す</button>
            <button type="button" class="btn btn-block" data-action="import-backup">${icon('upload')}読み込む</button>
          </div>
          <p class="hint">読み込むと、いまの記録は、バックアップの記録に置き換わります。</p>
        </section>
        <section class="set-sec">
          <h2 class="set-title">${icon('contrast')}画面の明るさ</h2>
          <div class="segmented" role="group" aria-label="画面の明るさ">
            ${THEME_LABELS.map(([v, label]) => `<button type="button" data-action="theme" data-v="${v}" aria-pressed="${theme === v}">${label}</button>`).join('')}
          </div>
        </section>
        <section class="set-sec">
          <h2 class="set-title">${icon('info')}このアプリについて</h2>
          <ul class="set-list">
            <li>解いた記録・問題は、<strong>この端末の中だけ</strong>に保存します。外部には送りません。</li>
            <li>例外：「同期」をオンにしたときだけ、解いた記録と問題パックを<strong>あなたの Google ドライブのアプリ専用の場所</strong>に送ります。それ以外（ほかのサーバー・解析・広告）には送りません。</li>
            <li>「今夜のパック」をオンにしたときだけ、あなたの Google ドライブの「DS ＞ 復習 ＞ 今夜のパック.json」を<strong>読みます</strong>（ほかのファイルは読みません。ドライブには何も書きません）。</li>
            <li>消えると困るので、ときどき「バックアップ」で書き出しておくと安心です。</li>
          </ul>
        </section>
      </div>
      <p class="version">${esc(ctx.settings.appName)} v${esc(ctx.appVersion)}</p>`;
  }

  /** PC とスマホの同期（設計書 21） */
  function syncHtml() {
    const v = ctx.sync.view();
    const head = `<h2 class="set-title">${icon('sync')}PC とスマホの同期</h2>`;
    if (!v) {
      return `
        <section class="set-sec" id="sync-sec">
          ${head}
          <p class="set-text">解いた記録と問題パックを、PC とスマホなどの間で合わせます。オンにすると、それらを<strong>あなたの Google ドライブのアプリ専用の場所</strong>（ドライブのふつうのファイルからは見えない場所）に置きます。ほかには送りません。</p>
          <ul class="set-list">
            <li>合わせるもの：解いた記録・模試と練習の回・1日の目標・1日の区切り・問題パック・中断した模試（ほかの端末の「続きから」で続けられます。最後に解いた方になります）</li>
            <li>問題パックは、1台で取り込めば、ほかの端末にも入ります（同じパックは新しい版に。送るのは中身が変わったときだけ）</li>
            <li>はじめて同期すると、両方の端末の記録が合わさります（どちらも消えません）</li>
          </ul>
          <button type="button" class="btn btn-primary btn-block mt-12" data-action="sync-enable" data-sync-self ${busy ? 'aria-disabled="true"' : ''}>${icon('sync')}Google でログインしてオンにする</button>
        </section>`;
    }
    const s = v.state;
    const r = s.lastResult;
    const showLogin = v.needLogin || (r && (r.code === 'login' || r.code === 'denied' || r.code === 'popup'));
    const now = Date.now();
    const devices = [{ deviceId: s.deviceId, name: s.deviceName, lastSyncAt: s.lastSyncAt, self: true }, ...s.devices];
    const deviceRows = devices
      .map((d) => {
        const stale = d.lastSyncAt != null && now - d.lastSyncAt >= STALE_DAYS * DAY_MS;
        const sub = [
          d.lastSyncAt ? `最後の同期 ${dateTimeText(d.lastSyncAt)}` : 'まだ同期していません',
          stale ? `${STALE_DAYS}日以上同期していません` : '',
          d.unreadable ? 'ファイルを読めません' : '',
        ].filter(Boolean);
        return `
          <li class="device-row${stale ? ' is-stale' : ''}${d.unreadable ? ' is-bad' : ''}">
            <span class="device-name">${esc(d.name || '名前なし')}${d.self ? '<small>（この端末）</small>' : ''}</span>
            <span class="device-sub">${esc(sub.join('・'))}</span>
          </li>`;
      })
      .join('');
    return `
      <section class="set-sec" id="sync-sec">
        ${head}
        <ul class="modal-list sync-info">
          <li><span>アカウント</span><b>${esc(s.accountHint || '—')}</b></li>
          <li><span>この端末の名前</span><b>${esc(s.deviceName || '名前なし')}</b></li>
          <li><span>最後の同期</span><b id="sync-last">${s.lastSyncAt ? esc(dateTimeText(s.lastSyncAt)) : 'まだ'}</b></li>
        </ul>
        <p class="sync-result${v.error ? ' is-error' : ''}" id="sync-result">${v.error ? icon('alert') : ''}<span>${v.running ? '同期しています…' : v.needLogin ? 'ログインし直してください（「ログイン」を押してください）' : esc(resultText(r))}${!v.running && r && r.code !== 'ok' ? `<small>（${esc(dateTimeText(r.at))}）</small>` : ''}</span></p>
        <div class="btn-col">
          ${showLogin ? `<button type="button" class="btn btn-primary btn-block" data-action="sync-login" data-sync-self>${icon('sync')}ログイン</button>` : ''}
          <button type="button" class="btn ${showLogin ? '' : 'btn-primary '}btn-block" data-action="sync-now" data-sync-self ${v.running || busy ? 'aria-disabled="true"' : ''}>${icon('sync')}いま同期</button>
          <button type="button" class="btn btn-block" data-action="sync-rename">端末の名前を変える</button>
        </div>
        <h3 class="set-sub">同期している端末</h3>
        <ul class="device-rows">${deviceRows}</ul>
        <p class="hint">問題パックも同期します。1台で取り込む・更新する・削除すると、ほかの端末にも次の同期で反映されます（同じパックは版の新しい方になります）。</p>
        <button type="button" class="btn btn-danger btn-block mt-12" data-action="sync-disable">同期をオフにする</button>
      </section>`;
  }

  /** 今夜のパック（設計書 26）：オン／オフは端末ごと（バックアップ・同期には入れない） */
  function tonightHtml() {
    const v = ctx.tonight.view();
    const head = `<h2 class="set-title">${icon('moon')}今夜のパック</h2>`;
    if (!v) {
      return `
        <section class="set-sec" id="tonight-sec">
          ${head}
          <p class="set-text">毎晩 PC で作られる「今夜のパック」を、Google ドライブから自動で取り込みます（この端末だけの設定です）。</p>
          <ul class="set-list">
            <li>読むのは、あなたのドライブの<strong>「DS ＞ 復習 ＞ 今夜のパック.json」だけ</strong>です。ほかのファイルは探しません・読みません・書きません</li>
            <li>オンにすると、Google の画面で「ドライブのファイルの表示」の許可を求めます（Google の仕組み上、許可の範囲はドライブ全体の読み取りになります）</li>
            <li>今日タブを開いたときと同期のときに確かめて、ファイルが前回より新しいときだけ取り込みます。取り込んだ問題は、今日タブの「今夜のパック」から解けます</li>
          </ul>
          <button type="button" class="btn btn-primary btn-block mt-12" data-action="tonight-enable" data-sync-self ${busy ? 'aria-disabled="true"' : ''}>${icon('moon')}Google でログインしてオンにする</button>
        </section>`;
    }
    const s = v.state;
    const r = s.lastResult;
    const showLogin = v.needLogin || (r && (r.code === 'login' || r.code === 'denied'));
    const errs = !v.running && r?.code === 'bad' && r.errors?.length ? `<ul class="modal-errors">${r.errors.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : '';
    return `
      <section class="set-sec" id="tonight-sec">
        ${head}
        <ul class="modal-list sync-info">
          <li><span>アカウント</span><b>${esc(s.accountHint || '—')}</b></li>
          <li><span>取り込んだセット</span><b id="tonight-set">${s.setName ? `${esc(s.setName)}（${num(s.count)}問）` : 'まだ'}</b></li>
          <li><span>取り込んだ時刻</span><b>${s.importedAt ? esc(dateTimeText(s.importedAt)) : 'まだ'}</b></li>
        </ul>
        <p class="sync-result${v.error ? ' is-error' : ''}" id="tonight-result">${v.error ? icon('alert') : ''}<span>${esc(v.text)}${!v.running && r ? `<small>（${esc(dateTimeText(r.at))}に確認）</small>` : ''}</span></p>
        ${errs}
        <div class="btn-col">
          ${showLogin ? `<button type="button" class="btn btn-primary btn-block" data-action="tonight-login" data-sync-self>${icon('moon')}ログイン</button>` : ''}
          <button type="button" class="btn ${showLogin ? '' : 'btn-primary '}btn-block" data-action="tonight-check" data-sync-self ${v.running || busy ? 'aria-disabled="true"' : ''}>${icon('retry')}いま確かめる</button>
        </div>
        <p class="hint">読むのは「DS ＞ 復習 ＞ 今夜のパック.json」だけです。オフにすると、この端末はドライブを読みに行かなくなります（取り込んだ問題と解いた記録は残ります）。Google に与えた許可そのものを取り消すときは、Google アカウントの「サードパーティ製のアプリとサービス」から行えます。</p>
        <button type="button" class="btn btn-danger btn-block mt-12" data-action="tonight-disable">今夜のパックをオフにする</button>
      </section>`;
  }

  /** 今夜のパックの結果を知らせる（設定のボタンを押したときだけ） */
  function tonightToast(r) {
    if (!r) return;
    if (r.code === 'ok') toast(`今夜のパックを取り込みました（${r.setName}・${r.count}問）`);
    else if (r.code === 'same') toast('新しい今夜のパックはまだありません');
  }

  async function enableTonight() {
    const yes = await confirmDialog({
      title: '今夜のパックをオンにする',
      html: `<p class="modal-text">次に Google のログインの画面が開きます。</p>
        <p class="hint">「Google はこのアプリを確認していません」と出たら「続行」を、「Google ドライブのすべてのファイルの表示とダウンロード」の許可は「許可」を押してください（自分専用のテスト中のアプリのため）。アプリが読むのは「DS ＞ 復習 ＞ 今夜のパック.json」だけです。</p>`,
      okLabel: 'ログインへ進む',
    });
    if (!yes) return;
    busy = true;
    ctx.render();
    try {
      const r = await ctx.tonight.enable();
      await alertDialog({
        title: '今夜のパックをオンにしました',
        html: `<p class="modal-text">${esc(ctx.tonight.view()?.text || 'ログインしました。')}</p>
          <p class="hint">これからは、今日タブを開いたときと同期のときに、新しい今夜のパックがないか確かめます。${r?.code === 'none' ? 'PC が今夜のパックを JSON で作るようになると、取り込めるようになります。' : ''}</p>`,
      });
    } catch (e) {
      await syncFailed(e, '今夜のパックをオンにできませんでした');
    } finally {
      busy = false;
      ctx.render();
    }
  }

  async function tonightNow(login) {
    if (busy || ctx.tonight.isRunning()) return;
    busy = true;
    const p = login ? ctx.tonight.login() : ctx.tonight.checkNow();
    ctx.render();
    try {
      tonightToast(await p);
    } catch (e) {
      await syncFailed(e, login ? 'ログインできませんでした' : '確かめられませんでした');
    } finally {
      busy = false;
      ctx.render();
    }
  }

  async function disableTonight() {
    const yes = await confirmDialog({
      title: '今夜のパックをオフにしますか？',
      html: `<p class="modal-text">取り込んだ問題と、解いた記録は消えません。</p>
        <p class="hint">この端末は、ドライブの今夜のパックを読みに行かなくなります。この端末に保存していたアカウントの情報も消します。</p>`,
      okLabel: 'オフにする',
    });
    if (!yes) return;
    ctx.tonight.disable();
    toast('今夜のパックをオフにしました');
    ctx.render();
  }

  /** 端末の名前を聞く（入力欄に勝手にフォーカスしない。Enter はキーボードを閉じるだけ）。やめたら null */
  async function askDeviceName({ title, okLabel, lead = '' }) {
    const current = ctx.sync.view()?.state.deviceName || '';
    const start = current || guessDeviceName();
    const p = confirmDialog({
      title,
      html: `<p class="modal-text">ほかの端末と見分けるための名前です。</p>
        <div class="name-picks" role="group" aria-label="よく使う名前">${NAME_PICKS.map((n) => `<button type="button" class="chip" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>
        <label class="field field-tight mt-12"><span class="field-label">この端末の名前（${MAX_DEVICE_NAME}文字まで）</span>
          <input id="sync-name" class="input" type="text" maxlength="${MAX_DEVICE_NAME}" autocomplete="off" enterkeyhint="done" value="${esc(start)}"></label>
        ${lead}`,
      okLabel,
    });
    const modal = document.getElementById('modal');
    const input = modal.querySelector('#sync-name');
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        input.blur();
      }
    });
    for (const b of modal.querySelectorAll('[data-name]')) b.addEventListener('click', () => (input.value = b.dataset.name));
    const yes = await p;
    if (!yes) return null;
    return cleanDeviceName(input.value) || start;
  }

  /** 失敗をダイアログで知らせる（設定のボタンを押したときだけ。自動の同期では出さない） */
  async function syncFailed(e, title = '同期できませんでした') {
    const kind = e?.kind;
    const msg =
      kind === 'denied'
        ? 'Google のログインが取り消されました。もう一度試すときは、ボタンを押して、Google の画面で許可してください。'
        : kind === 'popup'
          ? 'ログインの窓を開けませんでした。もう一度ボタンを押してください。'
          : kind === 'offline'
            ? '通信できませんでした。電波のある所で、もう一度試してください。'
            : 'うまくいきませんでした。少し待って、もう一度試してください。';
    await alertDialog({ title, message: msg });
  }

  async function enableSync() {
    const name = await askDeviceName({
      title: '同期をオンにする',
      okLabel: 'ログインへ進む',
      lead: '<p class="hint">次に Google のログインの画面が開きます。「Google はこのアプリを確認していません」と出たら「続行」を、ドライブの許可（このアプリのデータの保存）は「許可」を押してください（自分専用のテスト中のアプリのため）。</p>',
    });
    if (!name) return;
    busy = true;
    ctx.render();
    try {
      const r = await ctx.sync.enable(name);
      await alertDialog({
        title: '同期をオンにしました',
        html: `<p class="modal-text">${esc(r ? resultText(ctx.sync.view()?.state.lastResult) : 'ログインしました。')}</p>
          <p class="hint">これからは、開いたとき・解き終わったとき・アプリを閉じるときに、自動で同期します。ほかの端末でも、設定の「同期」をオンにしてください（同じ Google アカウントで）。</p>`,
      });
    } catch (e) {
      await syncFailed(e, '同期をオンにできませんでした');
    } finally {
      busy = false;
      ctx.render();
    }
  }

  async function syncNow(login) {
    if (busy || ctx.sync.isRunning()) return;
    busy = true;
    const p = login ? ctx.sync.login() : ctx.sync.syncNow();
    ctx.render();
    try {
      const r = await p;
      if (r && ['ok', 'partial', 'newer', 'pack'].includes(r.code)) toast(r.packsChanged ? '同期しました（問題パックが変わりました）' : r.changed ? '同期しました（記録が増えました）' : '同期しました');
    } catch (e) {
      await syncFailed(e, login ? 'ログインできませんでした' : '同期できませんでした');
    } finally {
      busy = false;
      ctx.render();
    }
  }

  async function disableSync() {
    const yes = await confirmDialog({
      title: '同期をオフにしますか？',
      html: `<p class="modal-text">この端末の記録は消えません。</p>
        <p class="hint">ドライブに置いた、この端末の記録のファイルは残ります（ほかの端末は、それまでの記録で同期を続けます）。この端末に保存していたアカウントの情報は消します。オンに戻すと、また記録が合わさります。</p>`,
      okLabel: 'オフにする',
    });
    if (!yes) return;
    ctx.sync.disable();
    toast('同期をオフにしました');
    ctx.render();
  }

  async function onAction(btn) {
    switch (btn.dataset.action) {
      case 'sync-enable':
        if (!busy) await enableSync();
        break;
      case 'tonight-enable':
        if (!busy) await enableTonight();
        break;
      case 'tonight-check':
        await tonightNow(false);
        break;
      case 'tonight-login':
        await tonightNow(true);
        break;
      case 'tonight-disable':
        await disableTonight();
        break;
      case 'sync-now':
        await syncNow(false);
        break;
      case 'sync-login':
        await syncNow(true);
        break;
      case 'sync-rename': {
        const name = await askDeviceName({ title: '端末の名前を変える', okLabel: '変える' });
        if (name) {
          ctx.sync.rename(name);
          toast(`端末の名前を「${name}」にしました`);
          ctx.render();
        }
        break;
      }
      case 'sync-disable':
        await disableSync();
        break;
      case 'import-pack':
        document.getElementById('pack-file').click();
        break;
      case 'delete-pack':
        await removePack(btn.dataset.id);
        break;
      case 'import-csv':
        document.getElementById('csv-file').click();
        break;
      case 'import-backup':
        document.getElementById('backup-file').click();
        break;
      case 'export-backup':
        await exportBackup();
        break;
      case 'goal': {
        const next = stepGoal(ctx.settings.dailyGoal, Number(btn.dataset.dir));
        if (next !== ctx.settings.dailyGoal) {
          ctx.setSettings({ dailyGoal: next });
          ctx.sync.touchSettings(['dailyGoal']); // 同期で、新しい方の値が勝つように
          ctx.render();
        }
        break;
      }
      case 'theme':
        ctx.setSettings({ theme: btn.dataset.v });
        ctx.render();
        break;
      default:
        break;
    }
  }

  async function onFile(file) {
    if (busy) return;
    if (file.size > MAX_FILE_BYTES) {
      await alertDialog({ title: '取り込めませんでした', message: `ファイルが大きすぎます（${Math.round(MAX_FILE_BYTES / 1024 / 1024)}MB まで）。問題パックのファイルか確認してください。` });
      return;
    }
    busy = true;
    try {
      const text = await file.text();
      await ctx.importPackText(text);
    } catch (e) {
      console.error(e);
      await alertDialog({ title: '取り込めませんでした', message: 'ファイルを読めませんでした。' });
    } finally {
      busy = false;
      ctx.render();
    }
  }

  // ---- 模試の結果 CSV ----

  async function onCsv(file) {
    if (busy) return;
    if (file.size > MAX_CSV_BYTES) {
      await alertDialog({ title: '取り込めませんでした', message: `ファイルが大きすぎます（${Math.round(MAX_CSV_BYTES / 1024 / 1024)}MB まで）。模試の結果の CSV か確認してください。` });
      return;
    }
    busy = true;
    try {
      if (!(await ctx.db.count('packs'))) {
        await alertDialog({ title: '先に問題パックを取り込んでください', message: 'CSV の結果は、問題パックの問題に結びつけて取り込みます。その模試の問題パックを取り込んでから、もう一度どうぞ。' });
        return;
      }
      const r = await importCsv(ctx.db, await readText(file), { dayStartHour: ctx.settings.dayStartHour });
      if (!r.ok) {
        await alertDialog({ title: '取り込めませんでした', html: `<ul class="modal-errors">${r.errors.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` });
        return;
      }
      ctx.requestPersist();
      const shown = r.skipped.slice(0, MAX_SHOWN);
      const more = r.skipped.length - shown.length;
      await alertDialog({
        title: r.imported ? '模試の結果を取り込みました' : '新しく取り込む記録はありませんでした',
        html: `${listHtml([
          ['CSVの行', `${num(r.rows)}行`],
          ['取り込んだ記録', `${num(r.imported)}件`],
          ['重複でスキップ', `${num(r.duplicates)}件`],
          ['読み取れず飛ばした', `${num(r.skipped.length)}件`],
        ])}
        ${r.imported ? `<p class="hint">${num(r.runs)}回分・${num(r.questions)}問に結びつけました。復習の予定も、この記録から作り直しました。</p>` : ''}
        ${r.duplicates ? '<p class="hint">「重複」は、すでに取り込んである（同じ問題・同じ日時の）記録です。</p>' : ''}
        ${shown.length ? `<p class="hint">飛ばした理由：</p><ul class="modal-errors">${shown.map((x) => `<li>${num(x.line)}行目：${esc(x.reason)}</li>`).join('')}${more > 0 ? `<li>ほか ${num(more)}件</li>` : ''}</ul>` : ''}
        ${r.warnings.length ? `<p class="hint">${esc(r.warnings[0])}${r.warnings.length > 1 ? `（ほか ${num(r.warnings.length - 1)}件）` : ''}</p>` : ''}`,
      });
    } catch (e) {
      console.error(e);
      await alertDialog({ title: '取り込めませんでした', message: 'ファイルを読めなかったか、保存できませんでした。' });
    } finally {
      busy = false;
      ctx.render();
    }
  }

  // ---- バックアップ ----

  async function exportBackup() {
    try {
      const now = Date.now();
      const backup = await buildBackup(ctx.db, { settings: ctx.settings, appVersion: ctx.appVersion, now, mockConfig: loadMockConfig() });
      const url = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = backupFileName(now);
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      try {
        localStorage.setItem(LAST_BACKUP_KEY, String(now));
      } catch {
        /* 覚えられなくても書き出しはできている */
      }
      toast(`書き出しました（解いた記録 ${num(backup.attempts.length)}件）`);
      ctx.render();
    } catch (e) {
      console.error(e);
      toast('書き出せませんでした');
    }
  }

  async function onBackup(file) {
    if (busy) return;
    if (file.size > MAX_BACKUP_BYTES) {
      await alertDialog({ title: '読み込めませんでした', message: 'ファイルが大きすぎます。バックアップのファイルか確認してください。' });
      return;
    }
    busy = true;
    try {
      const parsed = parseBackup(await readText(file));
      if (!parsed.ok) {
        await alertDialog({ title: '読み込めませんでした', html: `<ul class="modal-errors">${parsed.errors.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` });
        return;
      }
      const b = parsed.backup;
      const [attempts, srs, runs] = await Promise.all([ctx.db.count('attempts'), ctx.db.count('srs'), ctx.db.count('runs')]);
      const syncOn = !!ctx.sync.view();
      const yes = await confirmDialog({
        title: 'バックアップを読み込みますか？',
        html: `<p class="modal-text">${b.exportedAt ? `${esc(dateTimeText(b.exportedAt))} に書き出したバックアップです。` : 'バックアップのファイルです。'}いまの記録は消えて、次の中身に置き換わります。</p>
          <ul class="modal-list backup-compare">
            <li><span></span><b>いま → バックアップ</b></li>
            <li><span>解いた記録</span><b>${num(attempts)} → ${num(b.attempts.length)}件</b></li>
            <li><span>復習の予定</span><b>${num(srs)} → ${num(b.srs.length)}問</b></li>
            <li><span>模試・練習の回</span><b>${num(runs)} → ${num(b.runs.length)}回</b></li>
          </ul>
          ${parsed.dropped.attempts + parsed.dropped.srs + parsed.dropped.runs ? `<p class="hint">壊れていて読めない行は、飛ばします（記録 ${num(parsed.dropped.attempts)}・予定 ${num(parsed.dropped.srs)}・回 ${num(parsed.dropped.runs)}）。</p>` : ''}
          <p class="hint">元に戻せません。いまの記録を残したいときは、先に「書き出す」をしてください。</p>
          ${
            syncOn
              ? `<p class="hint sync-note">${icon('sync')}<span><b>同期がオンです。</b>読み込んだ記録が、この端末の同期の記録になります。ただし、ほかの端末で解いた記録は、次の同期で戻ってきます（同期は記録を足し合わせるため）。戻したくないときは、先に同期をオフにしてから読み込んでください。</span></p>`
              : '<p class="hint">同期はオフです。あとで同期をオンにすると、読み込んだ記録と、ほかの端末の記録が合わさります。</p>'
          }`,
        okLabel: '置き換える',
        danger: true,
      });
      if (!yes) return;
      const now = Date.now();
      const r = await restoreBackup(ctx.db, b);
      if (b.settings.dailyGoal != null || b.settings.dayStartHour != null) {
        ctx.setSettings(b.settings);
        ctx.sync.touchSettings(['dailyGoal', 'dayStartHour'].filter((k) => b.settings[k] != null));
      }
      if (b.mockConfig) {
        // 模試の設定（設計書 24）：バックアップのもので置き換える（書いていない古いバックアップは、いまのまま）。
        // 更新時刻は「いま」にして、同期で、ほかの端末の古い上書きに負けないようにする（1日の目標・区切りと同じ）
        saveMockConfig(Object.fromEntries(Object.entries(b.mockConfig).map(([k, e]) => [k, { ...e, updatedAt: Math.max(now, e.updatedAt) }])));
      }
      ctx.requestPersist();
      ctx.runEnded(); // 同期がオンなら、置き換えた記録を自分のファイルにする
      await alertDialog({
        title: 'バックアップを読み込みました',
        html: `${listHtml([
          ['解いた記録', `${num(r.attempts)}件`],
          ['復習の予定', `${num(r.srs)}問`],
          ['模試・練習の回', `${num(r.runs)}回`],
        ])}
        ${r.orphans ? `<p class="hint">問題が取り込まれていない記録が ${num(r.orphans)}件あります。${r.missingPacks.length ? `パック（${esc(r.missingPacks.join('、'))}）` : '該当する問題パック'}を取り込むと、使えるようになります。</p>` : ''}`,
      });
    } catch (e) {
      console.error(e);
      await alertDialog({ title: '読み込めませんでした', message: 'ファイルを読めなかったか、保存できませんでした。いまの記録は変わっていません。' });
    } finally {
      busy = false;
      ctx.render();
    }
  }

  async function removePack(id) {
    const pack = await ctx.db.get('packs', id);
    if (!pack) return;
    const f = await packFootprint(ctx.db, id);
    const yes = await confirmDialog({
      title: `「${pack.title}」を削除しますか？`,
      html: `<ul class="modal-list">
          <li><span>問題</span><b>${num(f.questions)}問</b></li>
          <li><span>解いた記録</span><b>${num(f.attemptKeys.length)}件</b></li>
        </ul>
        <p class="hint">間隔反復の予定も消えます。元に戻せません（パックは、元のファイルから取り込み直せます。解いた記録は戻りません）。</p>
        ${ctx.sync.view() ? '<p class="hint">同期がオンなので、ほかの端末からも、このパックとその記録が次の同期で消えます。</p>' : ''}`,
      okLabel: '削除する',
      danger: true,
    });
    if (!yes) return;
    try {
      const r = await deletePack(ctx.db, id, { tombstone: true });
      ctx.sync.packDeleted(r.tombstone); // 同期がオンなら墓標を残して、ほかの端末でもパックと記録を消す（オフなら何もしない）
      pruneMockConfig((await ctx.db.getAll('packs')).map((p) => p.id)); // そのパックの模試の設定も消す（設計書 24）
      toast(`「${pack.title}」を削除しました`);
    } catch (e) {
      console.error(e);
      toast('削除できませんでした');
    }
    ctx.render();
  }

  /** 1日の区切りの時刻（select） */
  function onDayStart(value) {
    ctx.setSettings({ dayStartHour: Number(value) });
    ctx.sync.touchSettings(['dayStartHour']);
    toast(`1日の区切りを${dayStartLabel(ctx.settings.dayStartHour)}にしました`);
  }

  return { screen, onAction, onFile, onCsv, onBackup, onDayStart };
}
