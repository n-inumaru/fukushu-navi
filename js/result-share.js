// 結果の画面の「結果を書き出す（JSON）」（設計書 23）：シート（ファイルに保存／コピー）。
// 練習・今日の復習（js/quiz.js）と模試（js/mock-exam.js）で共用。外部への通信はしない（ダウンロードとクリップボードだけ）。
// 中身は js/result-export.js が DB の記録から作る

import { buildRunResult, detailCount, resultFileName, resultJson } from './result-export.js';
import { esc, num } from './format.js';
import { icon } from './icons.js';
import { openSheet, sheetHead, toast } from './ui.js';

/** 結果の画面の得点のカードの下に置くボタン */
export const exportButtonHtml = () =>
  `<div class="result-export"><button type="button" class="btn btn-sm" data-action="result-export">${icon('download')}結果を書き出す（JSON）</button></div>`;

export function createResultShare(ctx) {
  let pending = null; // いま開いているシートの { text, fileName }

  /** 回（runId）の結果を作って、シートを開く */
  async function open(runId) {
    try {
      const [run, attempts, questions, packs] = await Promise.all([ctx.db.get('runs', runId), ctx.db.getAllByIndex('attempts', 'runId', runId), ctx.db.getAll('questions'), ctx.db.getAll('packs')]);
      if (!run) throw new Error('run not found');
      const result = buildRunResult({ run, attempts, byQid: questions, packs, appVersion: ctx.appVersion, now: Date.now() });
      pending = { text: resultJson(result), fileName: resultFileName(run) };
      const detail = detailCount(result);
      openSheet(`
        ${sheetHead('この回の結果を書き出す')}
        <p class="hint">Claude に分析を頼むときに渡す用です。${num(result.items.length)}問の結果${detail ? `と、間違えた・あやふやな${num(detail)}問の問題文` : ''}が入ります。</p>
        <div class="btn-col">
          <button type="button" class="btn btn-primary btn-block" data-action="result-save">${icon('download')}ファイルに保存</button>
          <button type="button" class="btn btn-block" data-action="result-copy">${icon('copy')}コピー</button>
        </div>
        <p class="hint">${esc(pending.fileName)}</p>`);
    } catch (e) {
      console.error(e);
      toast('結果を書き出せませんでした');
    }
  }

  function save() {
    if (!pending) return;
    try {
      const url = URL.createObjectURL(new Blob([pending.text], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = pending.fileName;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast('保存しました');
    } catch (e) {
      console.error(e);
      toast('保存できませんでした');
    }
  }

  async function copy() {
    if (!pending) return;
    try {
      await navigator.clipboard.writeText(pending.text);
      toast('コピーしました。Claude に貼り付けてください');
    } catch (e) {
      console.warn('clipboard', e);
      toast('コピーできませんでした。ファイルに保存してください');
    }
  }

  /** シートのボタン。扱ったら true */
  function onAction(a) {
    if (a === 'result-save') save();
    else if (a === 'result-copy') copy();
    else return false;
    return true;
  }

  return { open, onAction };
}
