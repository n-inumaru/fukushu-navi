// 「模試」タブ：パックごとの模試セットの一覧 → セットの画面（始める・続きから・最初から・結果の履歴）→ 解く（js/mock-exam.js）
// 数えるのは js/mock.js。ここでは並べるだけ

import { answeredCount, clockText, fitProgress, isBlankProgress, loadAllProgress, mockSets, passCount, progressKey, pruneProgress, remainingSec, saveProgress } from '../mock.js';
import { dateTimeText, esc, num, pct } from '../format.js';
import { icon } from '../icons.js';
import { confirmDialog, openSheet, closeSheet, sheetHead, toast } from '../ui.js';
import { addGone } from '../mock-sync.js';
import { effectiveValues, loadMockConfig, pruneMockConfig, resetOverride, saveMockConfig, setOverride } from '../mock-config.js';

export function createMockView(ctx) {
  let sel = null; // 開いているセット { packId, setName }（null ＝一覧）

  async function load() {
    const [packs, questions, runs] = await Promise.all([ctx.db.getAll('packs'), ctx.db.getAll('questions'), ctx.db.getAll('runs')]);
    packs.sort((a, b) => a.importedAt - b.importedAt || a.title.localeCompare(b.title, 'ja'));
    pruneProgress(packs.map((p) => p.id)); // 削除したパックの途中保存を消す
    pruneMockConfig(packs.map((p) => p.id)); // 削除したパックの模試の設定も消す（設計書 24）
    const config = loadMockConfig();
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
      sets: mockSets({ pack, questions, runs, config }).map((s) => {
        const raw = progress[progressKey(pack.id, s.name)];
        const fitted = raw ? fitProgress(raw, byQid) : null;
        // 制限時間は、いま効いている値（画面で変えた値が途中の模試にも効く。開くときもこの値＝js/mock-exam.js の beginNow）
        return { ...s, progress: fitted ? { ...fitted, limitSec: s.limitSec } : null };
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

  const examLine = (s) => {
    const parts = [`${num(s.qids.length)}問`, s.limitSec ? `${num(Math.round(s.limitSec / 60))}分` : '時間制限なし'];
    if (passCount(s.qids.length, s.pass) != null) parts.push(`合格の目安 ${Math.round(s.pass * 100)}%`);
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
        : examLine(s);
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
    const need = passCount(s.qids.length, s.pass);
    const changed = '<small class="muted">（変更済み）</small>';
    const info = [
      ['問題', `${num(s.qids.length)}問`],
      ['制限時間', `${s.limitSec ? `${num(Math.round(s.limitSec / 60))}分` : 'なし'}${s.overrideLimit ? changed : ''}`],
      ['合格の目安', `${need != null ? `${Math.round(s.pass * 100)}%（${num(s.qids.length)}問中${num(need)}問）` : 'なし'}${s.overridePass ? changed : ''}`],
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
        ${pack.exam.passNote && need != null && s.pass === pack.exam.pass ? `<p class="hint">合格の目安：${esc(pack.exam.passNote)}</p>` : ''}
        <button type="button" class="btn btn-sm mt-12" data-action="mock-config">時間と目安を変える</button>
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

  // ---- 時間と目安を変える（シート。設計書 24） ----

  /** いま開いているシートの { pack, set, none: { limit, pass } }（閉じたら null） */
  let cfg = null;
  const cfgEl = () => document.querySelector('#sheet .sheet-inner');

  async function openConfig() {
    if (!sel) return;
    const data = await load();
    const found = data.list.find((x) => x.pack.id === sel.packId);
    const set = found?.sets.find((s) => s.name === sel.setName);
    if (!set) return;
    const pack = found.pack;
    const packLimit = set.packLimitMin != null ? `${num(set.packLimitMin)}分` : 'なし';
    const packPass = set.packPass != null ? `${Math.round(set.packPass * 100)}%` : 'なし';
    cfg = { pack, set, none: { limit: set.limitMin == null, pass: set.pass == null } };
    const limitVal = set.limitMin ?? set.packLimitMin;
    const passVal = set.pass ?? set.packPass;
    const toggle = (field, label) => `<button type="button" class="btn btn-sm cfg-none" data-action="cfg-none" data-field="${field}" aria-pressed="${cfg.none[field]}">${label}</button>`;
    openSheet(`
      ${sheetHead('時間と目安を変える')}
      <p class="hint cfg-lead">「${esc(set.name)}」だけの設定です。ほかの模試や、パックそのものは変わりません。過去の結果の判定も、解いたときのままです。</p>
      <div class="field">
        <span class="field-label">制限時間</span>
        <div class="cfg-line">
          <input id="cfg-limit" class="input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" enterkeyhint="done" aria-label="制限時間（分）" value="${limitVal != null ? Math.round(limitVal) : ''}">
          <span class="cfg-unit">分</span>
          ${toggle('limit', '時間制限なし')}
        </div>
        <span class="field-hint">パックの値：${packLimit}</span>
      </div>
      <div class="field">
        <span class="field-label">合格の目安（正答率）</span>
        <div class="cfg-line">
          <input id="cfg-pass" class="input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" enterkeyhint="done" aria-label="合格の目安（%）" value="${passVal != null ? Math.round(passVal * 100) : ''}">
          <span class="cfg-unit">%</span>
          ${toggle('pass', '目安なし')}
        </div>
        <span class="field-hint">パックの値：${packPass}</span>
      </div>
      <p class="cfg-msg" id="cfg-msg" role="alert"></p>
      <div class="btn-col">
        <button type="button" class="btn btn-primary btn-block" id="cfg-save" data-action="cfg-save">保存</button>
        <button type="button" class="btn btn-block" id="cfg-reset" data-action="cfg-reset" ${set.overrideLimit || set.overridePass ? '' : 'disabled'}>パックの値に戻す</button>
      </div>`);
    const el = cfgEl();
    el.addEventListener('input', cfgRefresh);
    for (const input of el.querySelectorAll('input')) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          input.blur();
        }
      });
    }
    document.getElementById('sheet').addEventListener('close', () => (cfg = null), { once: true });
    cfgRefresh();
  }

  /** 入力を読む。{ limit, pass }：それぞれ { none: true } か { n } か { error } */
  function cfgRead() {
    const el = cfgEl();
    const one = (id, none, max, what) => {
      if (none) return { none: true };
      const t = el.querySelector(id).value.normalize('NFKC').trim();
      if (!t) return { error: `${what}を入れてください` };
      if (!/^\d+$/.test(t) || Number(t) < 1 || Number(t) > max) return { error: `${what}は 1〜${max} の整数で入れてください` };
      return { n: Number(t) };
    };
    return { limit: one('#cfg-limit', cfg.none.limit, 1440, '制限時間（分）'), pass: one('#cfg-pass', cfg.none.pass, 100, '合格の目安（%）') };
  }

  function cfgRefresh() {
    const el = cfgEl();
    if (!cfg || !el) return;
    for (const f of ['limit', 'pass']) {
      el.querySelector(`#cfg-${f}`).disabled = cfg.none[f];
      el.querySelector(`.cfg-none[data-field="${f}"]`).setAttribute('aria-pressed', String(cfg.none[f]));
    }
    const r = cfgRead();
    const error = r.limit.error || r.pass.error || '';
    el.querySelector('#cfg-msg').textContent = error;
    el.querySelector('#cfg-save').disabled = !!error;
  }

  function cfgToggle(field) {
    if (!cfg || !(field in cfg.none)) return;
    cfg.none[field] = !cfg.none[field];
    cfgRefresh();
  }

  /** 保存する（reset ＝パックの値に戻す）。パックの値と同じ値は、上書きとして残さない */
  async function cfgSave(reset) {
    if (!cfg || !sel) return;
    const { pack, set } = cfg;
    const now = Date.now();
    const before = loadMockConfig();
    let next;
    if (reset) next = resetOverride(before, pack.id, set.name, now);
    else {
      const r = cfgRead();
      if (r.limit.error || r.pass.error) return;
      const patch = {
        limitMin: r.limit.none ? (set.packLimitMin == null ? null : 0) : set.packLimitMin != null && Math.round(set.packLimitMin) === r.limit.n ? null : r.limit.n,
        pass: r.pass.none ? (set.packPass == null ? null : 0) : set.packPass != null && Math.round(set.packPass * 100) === r.pass.n ? null : r.pass.n / 100,
      };
      next = setOverride(before, pack.id, set.name, patch, now);
    }
    const after = effectiveValues(pack, set.name, next);
    if (after.limitMin === set.limitMin && after.pass === set.pass) {
      closeSheet(); // 効く値が変わらない（何もしない）
      return;
    }
    // 途中の模試があって、短くした結果、残り時間が 0 以下になるときは、保存の前に確かめる
    const p = set.progress;
    if (p && after.limitSec != null && after.limitMin !== set.limitMin && after.limitSec - p.usedMs / 1000 <= 0) {
      const yes = await confirmDialog({
        title: '制限時間を変えますか？',
        message: '続きから開くと、すぐに採点されます。変えますか？',
        okLabel: '変える',
        danger: true,
      });
      if (!yes) return;
    }
    if (!saveMockConfig(next)) {
      toast('保存できませんでした。端末の空き容量を確認してください');
      return;
    }
    closeSheet();
    toast(reset ? 'パックの値に戻しました' : '保存しました');
    ctx.runEnded?.(); // 同期がオンなら、ほかの端末にも渡す
    ctx.render();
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
      case 'mock-config':
        await openConfig();
        break;
      case 'cfg-none':
        cfgToggle(btn.dataset.field);
        break;
      case 'cfg-save':
        await cfgSave(false);
        break;
      case 'cfg-reset':
        await cfgSave(true);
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
