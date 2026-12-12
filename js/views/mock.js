// 「模試」タブ：パックごとの模試セットの一覧 → セットの画面（始める・続きから・最初から・結果の履歴）→ 解く（js/mock-exam.js）
// 数えるのは js/mock.js。ここでは並べるだけ

import { answeredCount, clockText, fitProgress, isBlankProgress, loadAllProgress, mockSets, passCount, progressKey, pruneProgress, remainingSec, saveProgress } from '../mock.js';
import { dateTimeText, esc, num, pct } from '../format.js';
import { icon } from '../icons.js';
import { confirmDialog } from '../ui.js';
import { addGone } from '../mock-sync.js';

export function createMockView(ctx) {
  let sel = null; // 開いているセット { packId, setName }（null ＝一覧）

  async function load() {
    const [packs, questions, runs] = await Promise.all([ctx.db.getAll('packs'), ctx.db.getAll('questions'), ctx.db.getAll('runs')]);
    packs.sort((a, b) => a.importedAt - b.importedAt || a.title.localeCompare(b.title, 'ja'));
    pruneProgress(packs.map((p) => p.id)); // 削除したパックの途中保存を消す
    const byQid = new Map(questions.map((q) => [q.qid, q]));
    const progress = loadAllProgress();
    for (const [k, p] of Object.entries(progress)) {
      if (isBlankProgress(p)) {
        saveProgress(p.packId, p.setName, null); // 何も解いていない途中保存（誤って開いたとき）は消す
        delete progress[k];
      }
    }
    const list = packs.map((pack) => ({
      pack,
      sets: mockSets({ pack, questions, runs }).map((s) => {
        const raw = progress[progressKey(pack.id, s.name)];
        return { ...s, progress: raw ? fitProgress(raw, byQid) : null };
      }),
    }));
    return { list, byQid };
  }

  async function screen() {
    const data = await load();
    const found = sel && data.list.find((x) => x.pack.id === sel.packId);
    const set = found && found.sets.find((s) => s.name === sel.setName);
    if (sel && !set) sel = null; // 削除された
    if (set) return { title: set.name, back: true, html: setHtml(found.pack, set, data.byQid) };
    return { title: '模試', back: false, html: listHtml(data.list, data.byQid) };
  }

  const examLine = (pack, s) => {
    const parts = [`${num(s.qids.length)}問`, s.limitSec ? `${num(Math.round(s.limitSec / 60))}分` : '時間制限なし'];
    const need = passCount(s.qids.length, pack.exam.pass);
    if (need != null) parts.push(`合格の目安 ${Math.round(pack.exam.pass * 100)}%`);
    return parts.join('・');
  };

  // ---- 一覧 ----

  function listHtml(list, byQid) {
    if (!list.length) {
      return `
        <div class="empty">
          <div class="empty-icon">${icon('timer')}</div>
          <h2>問題パックがありません</h2>
          <p>問題パックを取り込むと、パックの模試セットを本番形式（制限時間・採点）で解けます。まずは「問題」タブから、サンプル（架空の10問）でも試せます。</p>
          <button type="button" class="btn btn-primary" data-goto="questions">${icon('book')}問題タブへ</button>
        </div>`;
    }
    return `${list
      .map(({ pack, sets }) =>
        sets.length
          ? `
      <h2 class="section-title">${esc(pack.title)}</h2>
      <div class="card list-card">${sets.map((s) => rowHtml(pack, s, byQid)).join('')}</div>`
          : '',
      )
      .join('')}
      <p class="hint">模試：パックのセットを、本番と同じ形（制限時間・あとでまとめて採点）で解きます。途中でアプリを閉じても、続きから解けます。</p>`;
  }

  function rowHtml(pack, s, byQid) {
    const last = s.runs[0];
    let status;
    if (s.progress) status = `<span class="row-count is-doing">途中</span>`;
    else if (last) status = `<span class="row-count ${last.passed === false ? 'critical-text' : last.passed ? 'good-text' : ''}">${pct(last.score, last.total)}</span>`;
    else status = '<span class="row-count muted">未</span>';
    const sub = s.progress
      ? `途中：回答済み ${num(answeredCount(s.progress, byQid))}／${num(s.progress.qids.length)}`
      : last
        ? `前回 ${num(last.score)}／${num(last.total)}・${esc(dateTimeText(last.endedAt))}`
        : examLine(pack, s);
    return `
      <button type="button" class="row-btn" data-action="open-set" data-pack="${esc(pack.id)}" data-set="${esc(s.name)}">
        <span class="row-main"><span class="row-name">${esc(s.name)}</span><span class="row-sub">${sub}</span></span>
        ${status}
        ${icon('chevron-right')}
      </button>`;
  }

  // ---- セットの画面 ----

  function setHtml(pack, s, byQid) {
    const p = s.progress;
    const need = passCount(s.qids.length, pack.exam.pass);
    const info = [
      ['問題', `${num(s.qids.length)}問`],
      ['制限時間', s.limitSec ? `${num(Math.round(s.limitSec / 60))}分` : 'なし'],
      ['合格の目安', need != null ? `${Math.round(pack.exam.pass * 100)}%（${num(need)}問）` : 'なし'],
    ];
    const left = p ? remainingSec(p) : null;
    const startCard = p
      ? `
      <section class="card mock-resume">
        <h2 class="card-title">途中から</h2>
        <p class="card-sub">回答済み ${num(answeredCount(p, byQid))}／${num(p.qids.length)}問・見直し ${num(p.flags.length)}問・${left != null ? `残り ${clockText(Math.ceil(Math.max(0, left)))}` : `経過 ${clockText(p.usedMs / 1000)}`}</p>
        <div class="btn-col">
          <button type="button" class="btn btn-primary btn-block" data-action="mock-start">${icon('play')}続きから</button>
          <button type="button" class="btn btn-block" data-action="mock-restart">${icon('retry')}最初からやり直す</button>
        </div>
      </section>`
      : `<button type="button" class="btn btn-primary btn-block" data-action="mock-start">${icon('play')}始める</button>`;
    return `
      <section class="card">
        <p class="card-sub">${esc(pack.title)}</p>
        <ul class="modal-list mock-info">${info.map(([k, v]) => `<li><span>${k}</span><b>${v}</b></li>`).join('')}</ul>
        ${pack.exam.passNote && need != null ? `<p class="hint">合格の目安：${esc(pack.exam.passNote)}</p>` : ''}
      </section>
      ${startCard}
      <ul class="mock-rules hint">
        <li>答え合わせは最後にまとめて（採点するまで、正解は出ません）。</li>
        <li>${s.limitSec ? '時間になると、自動で採点します。' : '時間制限はありません（使った時間は記録します）。'}アプリを閉じている間は、時間が止まります。</li>
        <li>迷った問題には「見直し」の印。正解していても「あやふや」として、早めに復習に出ます。</li>
        <li>間違えた問題・答えなかった問題は、翌日の「今日の復習」に出ます。</li>
      </ul>
      ${s.runs.length ? historyHtml(s.runs) : ''}`;
  }

  /** 結果の履歴は最新3回だけ出す（古い回はデータに残る。分析タブの「模試ごとの結果」で見られる＝設計書 24） */
  const HISTORY_SHOWN = 3;

  function historyHtml(allRuns) {
    const runs = allRuns.slice(0, HISTORY_SHOWN); // runs は新しい順
    return `
      <h2 class="section-title">結果の履歴（最新${HISTORY_SHOWN}回）</h2>
      ${allRuns.length > HISTORY_SHOWN ? `<p class="hint">古い回は分析タブの「模試ごとの結果」で見られます。</p>` : ''}
      <div class="card list-card">${runs
        .map(
          (r) => `
        <button type="button" class="row-btn" data-action="mock-result" data-id="${esc(r.runId)}">
          <span class="row-main"><span class="row-name">${num(r.score)}／${num(r.total)}問（${pct(r.score, r.total)}）${r.passed === true ? ' <span class="tag good">目安に到達</span>' : r.passed === false ? ' <span class="tag bad">目安まで あと' + num(Math.max(0, passCount(r.total, r.pass) - r.score)) + '問</span>' : ''}</span>
          <span class="row-sub">${esc(dateTimeText(r.endedAt))}・使った時間 ${clockText(r.usedSec)}${r.timeUp ? '（時間切れ）' : ''}</span></span>
          ${icon('chevron-right')}
        </button>`,
        )
        .join('')}</div>`;
  }

  async function onAction(btn) {
    if (btn.getAttribute('aria-disabled') === 'true') return;
    switch (btn.dataset.action) {
      case 'open-set':
        sel = { packId: btn.dataset.pack, setName: btn.dataset.set };
        ctx.pushLevel('mock-set');
        window.scrollTo({ top: 0 });
        ctx.render();
        break;
      case 'mock-start':
        if (sel) await ctx.startMock({ ...sel });
        break;
      case 'mock-restart': {
        if (!sel) break;
        const yes = await confirmDialog({
          title: '最初からやり直しますか？',
          message: '途中の答え・見直しの印・使った時間は消えます。',
          okLabel: '最初からやり直す',
          danger: true,
        });
        if (yes) {
          // 捨てた回の印：ほかの端末に残っている同じ回の途中保存も、次の同期で消える（設計書 22）
          const old = loadAllProgress()[progressKey(sel.packId, sel.setName)];
          if (old) addGone(old.runId);
          saveProgress(sel.packId, sel.setName, null);
          await ctx.startMock({ ...sel, fresh: true });
        }
        break;
      }
      case 'mock-result':
        await ctx.showMockResult(btn.dataset.id);
        break;
      default:
        break;
    }
  }

  return {
    screen,
    onAction,
    /** 一覧に戻る（スマホの「戻る」） */
    closeSet() {
      sel = null;
    },
    /** 上のバーの「戻る」 */
    back() {
      ctx.popLevel('mock-set', () => {
        sel = null;
      });
    },
  };
}
