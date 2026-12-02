// 「設定」タブ：問題パック（取り込み・一覧・削除）、テーマ、このアプリについて
// 1日の目標・1日の区切り（フェーズ3）、バックアップ・CSV の取り込み（フェーズ5）は、まだここにない

import { deletePack, packFootprint } from '../packs.js';
import { esc, num, dateText } from '../format.js';
import { icon } from '../icons.js';
import { confirmDialog, alertDialog, toast } from '../ui.js';

const MAX_FILE_BYTES = 30 * 1024 * 1024; // 問題パックの大きさの上限（数千問でも数MB）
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
    return { title: '設定', back: false, html: html(packs) };
  }

  function html(packs) {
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
    return `
      <div class="card">
        <section class="set-sec">
          <h2 class="set-title">${icon('book')}問題パック</h2>
          <p class="set-text">問題パック（.json のファイル）を選んで取り込みます。同じパックをもう一度取り込むと「更新」になり、解いた記録はそのまま引き継ぎます。</p>
          <button type="button" class="btn btn-primary btn-block" data-action="import-pack" ${busy ? 'aria-disabled="true"' : ''}>${icon('upload')}ファイルから取り込む</button>
          ${packs.length ? `<ul class="pack-rows">${packRows}</ul>` : '<p class="hint">まだパックがありません。「問題」タブからサンプル（架空の10問）も試せます。</p>'}
        </section>
        <section class="set-sec">
          <h2 class="set-title">${icon('moon')}画面の明るさ</h2>
          <div class="segmented" role="group" aria-label="画面の明るさ">
            ${THEME_LABELS.map(([v, label]) => `<button type="button" data-action="theme" data-v="${v}" aria-pressed="${theme === v}">${label}</button>`).join('')}
          </div>
        </section>
        <section class="set-sec">
          <h2 class="set-title">${icon('info')}このアプリについて</h2>
          <ul class="set-list">
            <li>解いた記録・問題は、<strong>この端末の中だけ</strong>に保存します。外部には送りません。</li>
            <li>1日の目標・バックアップは、これから追加します。</li>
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

  return { screen, onAction, onFile };
}
