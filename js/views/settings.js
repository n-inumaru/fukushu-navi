// 「設定」タブ：1日の目標・1日の区切りの時刻、問題パック（取り込み・一覧・削除）、模試の結果 CSV の取り込み、バックアップ（書き出し・読み込み）、テーマ、このアプリについて

import { deletePack, packFootprint } from '../packs.js';
import { importCsv } from '../csv-import.js';
import { buildBackup, backupFileName, parseBackup, restoreBackup, MAX_BACKUP_BYTES } from '../backup.js';
import { esc, num, dateText, dateTimeText } from '../format.js';
import { icon } from '../icons.js';
import { confirmDialog, alertDialog, toast } from '../ui.js';
import { goalSteps, stepGoal, dayStartLabel, DAY_START_CHOICES } from '../settings.js';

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
            <li>消えると困るので、ときどき「バックアップ」で書き出しておくと安心です。</li>
          </ul>
        </section>
      </div>
      <p class="version">${esc(ctx.settings.appName)} v${esc(ctx.appVersion)}</p>`;
  }

  async function onAction(btn) {
    switch (btn.dataset.action) {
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
      const backup = await buildBackup(ctx.db, { settings: ctx.settings, appVersion: ctx.appVersion, now });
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
          <p class="hint">元に戻せません。いまの記録を残したいときは、先に「書き出す」をしてください。</p>`,
        okLabel: '置き換える',
        danger: true,
      });
      if (!yes) return;
      const r = await restoreBackup(ctx.db, b);
      if (b.settings.dailyGoal != null || b.settings.dayStartHour != null) ctx.setSettings(b.settings);
      ctx.requestPersist();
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
        <p class="hint">間隔反復の予定も消えます。元に戻せません（パックは、元のファイルから取り込み直せます。解いた記録は戻りません）。</p>`,
      okLabel: '削除する',
      danger: true,
    });
    if (!yes) return;
    try {
      await deletePack(ctx.db, id);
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
    toast(`1日の区切りを${dayStartLabel(ctx.settings.dayStartHour)}にしました`);
  }

  return { screen, onAction, onFile, onCsv, onBackup, onDayStart };
}
