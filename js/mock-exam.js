// 模試の画面：本番形式で解く（制限時間・問題の行き来・見直しの印・途中保存）→ 採点の結果（得点・合格の目安・分野別・解説）。
// 入口は begin（模試を始める／続きから）と showResult（保存した回の結果を見る）。
// 採点のときに attempts（mode 'mock'）・srs・runs をまとめて保存する。計算は js/mock.js を呼ぶだけ
// 同期がオンなら、途中保存はほかの端末とも合わせる（設計書 22）：始める前に同期を待つ・中断したら同期・
// 解いている間に同期で途中保存が変わったら、置き換える（ほかの端末で続きを解いた）か閉じる（ほかの端末で採点した）

import {
  addTime,
  answeredCount,
  clockText,
  edited,
  fitProgress,
  isBlankProgress,
  loadAllProgress,
  LOW_SEC,
  mockRecords,
  mockSets,
  newProgress,
  progressKey,
  rebuildGrade,
  remainingSec,
  saveProgress,
} from './mock.js';
import { newerProgress } from './mock-sync.js';
import { effectiveValues, loadMockConfig } from './mock-config.js';
import { isAnswered, optionOrder, toggleChoice } from './grade.js';
import { dateTimeText, esc, num, pct } from './format.js';
import { icon } from './icons.js';
import { closeAllDialogs, closeSheet, confirmDialog, openSheet, sheetHead, toast } from './ui.js';
import { choicesHtml, explainHtml, metaHtml, reviewChoicesHtml, stemHtml, writtenHtml } from './q-view.js';
import { createResultShare, exportButtonHtml } from './result-share.js';
import { KEY_LABELS, keyHint, mockKey } from './keys.js';
import { createToolsPanel } from './tools-panel.js';

const coarse = () => window.matchMedia?.('(pointer: coarse)').matches;
/** 途中保存を書く間隔（秒）。答え・印・移動のたびにも書く */
const SAVE_EVERY_SEC = 5;

export function createMockExam(ctx) {
  /**
   * 解いている間：{ mode: 'exam', pack, byQid, p（途中保存）, segAt（時間を数え始めた時刻。止まっていれば null）, finishing,
   *              dropped（ほかの端末で採点・やり直しをしたので閉じるところ。もう保存しない） }
   * 結果：{ mode: 'result', pack, byQid, run, grade, fresh（いま採点したか）, filter }
   */
  let S = null;
  let timer = 0;
  let sinceSave = 0;
  let starting = false; // 始める途中（同期を待っている間）に、もう一度押されても1回だけ
  const share = createResultShare(ctx); // 結果の書き出し（設計書 23）
  const tools = createToolsPanel(); // 電卓・メモのパネル（設計書 27。解いている間だけ。メモは中断・再開をまたがない）

  // =====================================================================
  // 入口
  // =====================================================================

  async function load(packId) {
    const [pack, questions] = await Promise.all([ctx.db.get('packs', packId), ctx.db.getAllByIndex('questions', 'packId', packId)]);
    return { pack, questions, byQid: new Map(questions.map((q) => [q.qid, q])) };
  }

  /**
   * 模試を始める。途中保存があれば続きから（fresh なら途中保存を消して、最初から）
   * @param {{ packId: string, setName: string, fresh?: boolean }} p
   */
  async function begin({ packId, setName, fresh = false }) {
    if (starting) return;
    starting = true;
    try {
      // ほかの端末で中断した途中保存を、先に入れておく（同期がオンのときだけ。最初からやり直すときは待たない）
      if (!fresh) await ctx.syncSettle?.({ onWait: () => toast('ほかの端末の途中保存を確かめています…') });
      await beginNow({ packId, setName, fresh });
    } finally {
      starting = false;
    }
  }

  async function beginNow({ packId, setName, fresh }) {
    const { pack, questions, byQid } = await load(packId);
    if (!pack) return;
    const set = mockSets({ pack, questions, config: loadMockConfig() }).find((s) => s.name === setName);
    if (!set) {
      toast('このセットには問題がありません');
      return;
    }
    let p = fresh ? null : loadAllProgress()[progressKey(packId, setName)] || null;
    if (p) p = fitProgress(p, byQid);
    if (!p) {
      const orders = Object.fromEntries(set.qids.map((qid) => [qid, optionOrder(byQid.get(qid))]));
      p = newProgress({ pack, setName, qids: set.qids, orders, now: Date.now(), limitSec: set.limitSec });
    }
    // 制限時間は、いま効いている値（画面で上書きした値 → セット → パック全体。パックを更新して・画面で変えて変わったときも。設計書 24）
    p = { ...p, limitSec: set.limitSec };
    saveProgress(packId, setName, isBlankProgress(p) ? null : p); // 何も解いていなければ残さない
    S = { mode: 'exam', pack, byQid, p, segAt: null, finishing: false };
    open();
    const left = remainingSec(p);
    if (left != null && left <= 0) await finish(true);
    else startClock();
  }

  /** 保存した模試の回の結果を見る */
  async function showResult(runId) {
    const run = await ctx.db.get('runs', runId);
    if (!run) return;
    const [{ pack, byQid }, attempts] = await Promise.all([load(run.packId), ctx.db.getAllByIndex('attempts', 'runId', runId)]);
    if (!pack) return;
    S = { mode: 'result', pack, byQid, run, grade: rebuildGrade({ run, attempts, byQid, exam: pack.exam }), fresh: false, filter: 'all' };
    open();
  }

  function open() {
    if (history.state?.level !== 'mock') ctx.pushLevel('mock');
    window.scrollTo({ top: 0 });
    ctx.render();
  }

  // =====================================================================
  // 時間（画面を開いている間だけ進む）
  // =====================================================================

  /** 数えていた分を、いまの問題と全体に足す */
  function commit(now = Date.now()) {
    if (!S || S.mode !== 'exam' || S.segAt == null) return;
    S.p = addTime(S.p, now - S.segAt, now);
    S.segAt = now;
  }

  function persist() {
    // 答えも見直しの印もないときは保存しない（誤って開いて閉じても、「続きから」が残らない）
    if (S?.mode === 'exam' && !S.dropped) saveProgress(S.p.packId, S.p.setName, isBlankProgress(S.p) ? null : S.p);
  }

  function startClock() {
    if (!S || S.mode !== 'exam' || S.finishing || document.hidden) return;
    if (S.segAt == null) S.segAt = Date.now();
    clearInterval(timer);
    sinceSave = 0;
    timer = setInterval(tick, 1000);
  }

  function stopClock() {
    clearInterval(timer);
    timer = 0;
    if (!S || S.mode !== 'exam') return;
    commit();
    S.segAt = null;
    persist();
  }

  function tick() {
    if (!S || S.mode !== 'exam') {
      clearInterval(timer);
      return;
    }
    commit();
    sinceSave += 1;
    if (sinceSave >= SAVE_EVERY_SEC) {
      sinceSave = 0;
      persist();
    }
    paintTimer();
    const left = remainingSec(S.p);
    if (left != null && left <= 0 && !S.finishing) finish(true);
  }

  function timerText() {
    const left = remainingSec(S.p);
    return left == null ? `経過 ${clockText(S.p.usedMs / 1000)}` : clockText(Math.ceil(left));
  }

  function paintTimer() {
    const el = document.getElementById('mock-timer');
    if (!el) return;
    const left = remainingSec(S.p);
    el.textContent = timerText();
    el.classList.toggle('is-low', left != null && left <= LOW_SEC);
  }

  /** アプリを離れたら止める・戻ったら動かす（app.js の visibilitychange・pagehide から） */
  function onVisibility(hidden) {
    if (!S || S.mode !== 'exam') return;
    if (hidden) stopClock();
    else startClock();
  }

  // =====================================================================
  // 画面
  // =====================================================================

  const current = () => {
    const qid = S.p.qids[S.p.idx];
    return { qid, q: S.byQid.get(qid) };
  };

  function render(view) {
    view.innerHTML = S.mode === 'exam' ? examHtml() : resultHtml();
    if (S.mode === 'exam') tools.update({ answerable: current().q.k === 'w', qid: current().qid }); // 「答えに入れる」は記述式で、採点の前。メモは問題ごと（設計書 27）
  }

  function barHtml(title, right = '') {
    return `
      <header class="quiz-bar">
        ${
          S.mode === 'exam'
            ? `<button type="button" class="bar-exit" data-action="mock-exit" aria-label="中断する">${icon('close')}<span>中断</span></button>`
            : `<button type="button" class="icon-btn" data-action="mock-exit" aria-label="閉じる">${icon('close')}</button>`
        }
        <div class="quiz-title"><span class="quiz-label">${esc(title)}</span><span class="quiz-mode">${esc(S.pack.title)}・模試</span></div>
        ${S.mode === 'exam' ? `<div class="quiz-tools">${tools.barHtml()}</div>` : ''}
        ${right}
      </header>`;
  }

  function examHtml() {
    const { qid, q } = current();
    const p = S.p;
    const ans = p.answers[qid];
    const total = p.qids.length;
    const answered = answeredCount(p, S.byQid);
    const flagged = p.flags.includes(qid);
    const left = remainingSec(p);
    const order = p.orders[qid] || (p.orders[qid] = optionOrder(q));
    const last = p.idx === total - 1;
    return `
      <div class="quiz mock-exam">
        ${barHtml(p.setName, `<span id="mock-timer" class="mock-timer${left != null && left <= LOW_SEC ? ' is-low' : ''}" role="timer" aria-label="${left == null ? '経過時間' : '残り時間'}">${timerText()}</span>`)}
        <div class="quiz-meter" aria-hidden="true"><span style="width:${Math.round((answered / total) * 100)}%"></span></div>
        <article class="q-card" data-qid="${esc(qid)}">
          <div class="mock-qhead">
            <p class="mock-qno"><b>Q${p.idx + 1}</b><span>／${total}</span></p>
            <button type="button" class="btn btn-sm flag-btn" data-action="mock-flag" aria-pressed="${flagged}">${icon('flag')}見直し${keyHint(KEY_LABELS.flag)}</button>
          </div>
          ${metaHtml(q, { pack: S.pack })}
          ${stemHtml(q)}
          ${q.k === 'w' ? writtenHtml(q, ans) : choicesHtml(q, order, ans, false)}
        </article>
        <button type="button" class="btn btn-block mock-list-btn" data-action="mock-palette">${icon('grid')}問題一覧<small>回答済み ${num(answered)}／${num(total)}・見直し ${num(p.flags.length)}</small></button>
      </div>
      <div class="quiz-actions">
        <button type="button" class="btn btn-side" data-action="mock-prev" ${p.idx === 0 ? 'aria-disabled="true"' : ''}>${icon('chevron-left')}前へ${keyHint(KEY_LABELS.prev)}</button>
        ${
          last
            ? `<button type="button" class="btn btn-primary" data-action="mock-finish">${icon('check')}採点する${keyHint(KEY_LABELS.next)}</button>`
            : `<button type="button" class="btn btn-primary" data-action="mock-next">次へ${keyHint(KEY_LABELS.next)}${icon('chevron-right')}</button>`
        }
      </div>`;
  }

  function paletteHtml() {
    const p = S.p;
    const total = p.qids.length;
    const answered = answeredCount(p, S.byQid);
    const cells = p.qids
      .map((qid, i) => {
        const done = isAnswered(S.byQid.get(qid), p.answers[qid]);
        const f = p.flags.includes(qid);
        const cls = `${done ? ' is-done' : ''}${f ? ' is-flag' : ''}${i === p.idx ? ' is-current' : ''}`;
        const label = `問題${i + 1}${done ? '（回答済み）' : '（未回答）'}${f ? '・見直し' : ''}`;
        return `<button type="button" class="pal-cell${cls}" data-action="mock-go" data-i="${i}" aria-label="${label}" ${i === p.idx ? 'aria-current="true"' : ''}>${i + 1}</button>`;
      })
      .join('');
    return `
      ${sheetHead('問題一覧')}
      <p class="pal-count"><span>回答済み <b>${num(answered)}</b>／${num(total)}</span><span>未回答 <b>${num(total - answered)}</b></span><span>見直し <b>${num(p.flags.length)}</b></span></p>
      <div class="pal-grid">${cells}</div>
      <p class="hint">塗りつぶし＝回答済み、右上の点＝見直しの印。番号を押すと、その問題へ移ります。</p>
      <button type="button" class="btn btn-primary btn-block mt-12" data-action="mock-finish">${icon('check')}採点する</button>`;
  }

  function resultHtml() {
    const { run, grade: g } = S;
    const filters = [
      ['all', 'すべて', g.items.length],
      ['ng', '不正解', g.items.filter((x) => x.result === 'ng').length],
      ['flag', '見直し', g.items.filter((x) => x.flagged).length],
    ];
    const shown = g.items.filter((x) => S.filter === 'all' || (S.filter === 'ng' ? x.result === 'ng' : x.flagged));
    const wrong = g.items.filter((x) => x.result === 'ng').length;
    const passPct = g.pass != null ? Math.round(g.pass * 100) : null;
    const time = run.limitSec ? `使った時間 ${clockText(run.usedSec)}／${clockText(run.limitSec)}` : `使った時間 ${clockText(run.usedSec)}`;
    return `
      <div class="quiz mock-result">
        ${barHtml(`${run.setName}の結果`)}
        <div class="quiz-meter" aria-hidden="true"><span style="width:100%"></span></div>
        <section class="card result-card">
          <p class="result-score"><b>${num(g.score)}</b><span>／${num(g.total)}問</span></p>
          <p class="mock-ratio">正答率 <b>${pct(g.score, g.total)}</b></p>
          ${
            g.pass != null
              ? `<p class="mock-verdict ${g.passed ? 'is-pass' : 'is-fail'}">${icon(g.passed ? 'check' : 'alert')}${
                  g.passed ? `合格の目安（${passPct}%＝${num(g.need)}問）に届いています` : `合格の目安（${passPct}%＝${num(g.need)}問）まで、あと${num(g.short)}問`
                }</p>
          <div class="mock-bar" role="img" aria-label="正答率 ${pct(g.score, g.total)}、合格の目安 ${passPct}%"><span style="width:${(g.ratio * 100).toFixed(1)}%"></span><i style="left:${passPct}%"></i></div>
          <p class="hint">縦の線＝合格の目安 ${passPct}%${S.pack.exam.passNote && g.pass === S.pack.exam.pass ? `（${esc(S.pack.exam.passNote)}）` : ''}</p>`
              : '<p class="hint">この模試には合格の目安がありません。</p>'
          }
          <p class="card-sub mock-time">${time}${run.timeUp ? '（時間切れで自動採点）' : ''}・${esc(dateTimeText(run.endedAt))}</p>
        </section>
        ${exportButtonHtml()}
        <h2 class="section-title">分野別の正答率</h2>
        <div class="card area-list">${g.areas
          .map((a) => {
            const r = a.total ? a.correct / a.total : 0;
            const low = g.pass != null && r < g.pass;
            return `<div class="area-row${low ? ' is-low' : ''}"><span class="area-name">${esc(a.name)}</span><span class="area-val">${num(a.correct)}／${num(a.total)}<small>${pct(a.correct, a.total)}</small></span><span class="area-track" aria-hidden="true"><span style="width:${(r * 100).toFixed(1)}%"></span></span></div>`;
          })
          .join('')}</div>
        ${g.pass != null ? `<p class="hint">赤い帯は、正答率が合格の目安（${passPct}%）より低い分野です。</p>` : ''}
        ${
          S.fresh
            ? `<p class="hint">結果を保存しました。間違えた問題・答えなかった問題は、明日の「今日の復習」に出ます。正解でも「見直し」の印をつけた問題は「あやふや」として扱い、早めに出します。</p>`
            : ''
        }
        <h2 class="section-title">正解と解説</h2>
        <div class="segmented seg-3" role="group" aria-label="表示する問題">${filters
          .map(([k, name, n]) => `<button type="button" data-action="mock-filter" data-v="${k}" aria-pressed="${S.filter === k}">${name}<small>${num(n)}問</small></button>`)
          .join('')}</div>
        <div class="rv-list">${shown.length ? shown.map(reviewItemHtml).join('') : '<p class="hint">当てはまる問題はありません。</p>'}</div>
      </div>
      <div class="quiz-actions">
        <button type="button" class="btn btn-side" data-action="mock-exit">戻る</button>
        ${wrong ? `<button type="button" class="btn btn-primary" data-action="mock-retry-wrong">${icon('retry')}間違えた${num(wrong)}問を練習で</button>` : ''}
      </div>`;
  }

  function reviewItemHtml(it) {
    const q = S.byQid.get(it.qid);
    const ok = it.result === 'ok';
    const plain = String(q.q).replace(/\*\*|`/g, '');
    const order = q.k === 'w' ? [] : q.o.map((_, i) => i); // 解説の記号は元の並び
    return `
      <details class="rv-item ${ok ? 'is-ok' : 'is-ng'}" data-qid="${esc(it.qid)}">
        <summary>
          <span class="result-mark">${icon(ok ? 'check' : 'close')}<span>${ok ? '正解' : it.answered ? '不正解' : '未回答'}</span></span>
          <span class="rv-sum"><span class="rv-head"><b>Q${it.no}</b>${it.flagged ? '<span class="tag flag-tag">見直し</span>' : ''}</span><span class="result-q">${esc(plain)}</span></span>
        </summary>
        <div class="rv-body">
          ${metaHtml(q, { pack: S.pack })}
          ${stemHtml(q)}
          ${q.k === 'w' ? '' : reviewChoicesHtml(q, order, it.answer)}
          ${explainHtml(q, order, it.answer, it.result)}
        </div>
      </details>`;
  }

  // =====================================================================
  // 操作
  // =====================================================================

  async function onAction(btn) {
    if (!S) return;
    if (S.dropped && btn.dataset.action !== 'mock-exit') return;
    if (S.mode === 'exam' && !S.finishing && tools.onAction(btn)) return; // 電卓・メモ（設計書 27）
    const a = btn.dataset.action;
    if (a === 'close-sheet') {
      closeSheet();
      return;
    }
    if (a === 'mock-exit') {
      exit();
      return;
    }
    if (btn.getAttribute('aria-disabled') === 'true') return;
    if (S.mode === 'result') {
      if (a === 'result-export') await share.open(S.run.runId);
      else if (share.onAction(a)) return;
      else if (a === 'mock-filter') {
        S.filter = btn.dataset.v;
        ctx.render();
      } else if (a === 'mock-retry-wrong') retryWrong();
      return;
    }
    if (S.finishing) return;
    switch (a) {
      case 'pick':
        pick(Number(btn.dataset.ch));
        break;
      case 'mock-flag':
        toggleFlag();
        break;
      case 'mock-prev':
        go(S.p.idx - 1);
        break;
      case 'mock-next':
        go(S.p.idx + 1);
        break;
      case 'mock-palette':
        openSheet(paletteHtml());
        break;
      case 'mock-go':
        closeSheet();
        go(Number(btn.dataset.i));
        break;
      case 'mock-finish':
        await askFinish();
        break;
      default:
        break;
    }
  }

  function pick(j) {
    const { qid, q } = current();
    if (q.k === 'w' || !(j >= 0 && j < q.o.length)) return;
    const next = toggleChoice(q, S.p.answers[qid], j);
    const answers = { ...S.p.answers };
    if (next.length) answers[qid] = next;
    else delete answers[qid];
    S.p = edited({ ...S.p, answers });
    persist();
    ctx.render();
  }

  function toggleFlag() {
    const { qid } = current();
    const flags = S.p.flags.includes(qid) ? S.p.flags.filter((x) => x !== qid) : [...S.p.flags, qid];
    S.p = edited({ ...S.p, flags });
    persist();
    ctx.render();
  }

  /** 問題を移る（いまの問題にかかった時間を先に足す） */
  function go(i) {
    if (!(i >= 0 && i < S.p.qids.length) || i === S.p.idx) return;
    document.activeElement?.blur?.();
    commit();
    S.p = edited({ ...S.p, idx: i });
    persist();
    window.scrollTo({ top: 0 });
    ctx.render();
  }

  async function askFinish() {
    const p = S.p;
    const total = p.qids.length;
    const blank = total - answeredCount(p, S.byQid);
    const notes = [blank ? `未回答 ${blank}問` : '', p.flags.length ? `見直しの印 ${p.flags.length}問` : ''].filter(Boolean);
    const yes = await confirmDialog({
      title: '採点しますか？',
      message: `${notes.length ? `${notes.join('、')}があります。` : 'すべて答えました。'}採点すると、この回は終わります。${blank ? '未回答の問題は不正解になります。' : ''}`,
      okLabel: '採点する',
      cancelLabel: '解き続ける',
    });
    closeSheet();
    if (yes && S?.mode === 'exam') await finish(false);
  }

  /** 採点して保存する（timeUp＝時間切れ） */
  async function finish(timeUp) {
    if (!S || S.mode !== 'exam' || S.finishing) return;
    S.finishing = true;
    clearInterval(timer);
    timer = 0;
    commit();
    S.segAt = null;
    persist();
    if (timeUp) {
      closeAllDialogs();
      document.activeElement?.blur?.();
    }
    const session = S; // 保存を待つ間に「戻る」で閉じたかを、あとで見分ける
    const { p, pack, byQid } = S;
    try {
      const prev = await Promise.all(p.qids.map((qid) => ctx.db.get('srs', qid)));
      const srs = new Map(prev.filter(Boolean).map((s) => [s.qid, s]));
      const now = Date.now();
      // 合格の目安は、採点した時点で効いている値（画面で上書きした値 → セット → パック全体。設計書 24）。runs に保存して、あとで変わっても判定は変えない
      const { pass } = effectiveValues(pack, p.setName, loadMockConfig());
      const rec = mockRecords({ progress: p, pack, byQid, srs, now, timeUp, dayStartHour: ctx.settings.dayStartHour, pass });
      await ctx.db.write(['attempts', 'srs', 'runs'], (tx) => {
        for (const x of rec.attempts) tx.put('attempts', x);
        for (const x of rec.states) tx.put('srs', x);
        tx.put('runs', rec.run);
      });
      saveProgress(p.packId, p.setName, null);
      ctx.requestPersist?.();
      if (S !== session) {
        // 保存を待つ間に閉じた：結果の画面は割り込ませない（記録は残っている。履歴から見られる）
        toast('採点しました。結果は模試の履歴から見られます');
        ctx.runEnded?.();
        if (!S) ctx.render();
        return;
      }
      tools.end(); // 回が終わった → 電卓・メモを閉じて、値・メモも消す
      S = { mode: 'result', pack, byQid, run: rec.run, grade: rec.grade, fresh: true, filter: 'all' };
      if (timeUp) toast('時間になりました。採点しました');
      ctx.runEnded?.(); // 採点した → 同期（オンのときだけ）
    } catch (e) {
      console.error(e);
      toast('保存できませんでした。端末の空き容量を確認して、もう一度「採点する」を押してください');
      if (S !== session) return; // もう閉じている（途中保存は残っている）
      S.finishing = false; // 途中保存は残っている。時間は止めたまま
    }
    window.scrollTo({ top: 0 });
    ctx.render();
  }

  /** 結果から：間違えた問題を練習モードで解き直す（模試の画面は閉じて、同じ履歴の段を練習に使う） */
  function retryWrong() {
    const qids = S.grade.items.filter((x) => x.result === 'ng').map((x) => x.qid);
    const { pack, run } = S;
    S = null;
    history.replaceState({ level: 'quiz' }, '');
    ctx.startQuiz({ packId: pack.id, scope: { kind: 'set', name: run.setName }, onlyWrong: true, qids });
  }

  /** 中断（途中まで保存）／結果を閉じる */
  function exit() {
    if (S.mode === 'exam' && S.finishing) return; // 採点を保存しているところ（すぐ結果の画面になる）
    if (S.mode === 'exam' && !S.dropped) {
      stopClock();
      toast(isBlankProgress(S.p) ? '何も解いていないので、保存していません' : '途中まで保存しました。模試タブの「続きから」で再開できます');
      if (!isBlankProgress(S.p)) ctx.runEnded?.(); // 中断した → 同期（オンのときだけ）。ほかの端末の「続きから」で続けられるように
    }
    ctx.popLevel('mock', close);
  }

  /**
   * 同期で途中保存が変わった（js/sync-run.js が、保存した直後に呼ぶ）。解いているセットなら：
   * ほかの端末の新しい途中保存 → それに置き換える／ほかの端末で採点・やり直しをして消えた → 保存せずに閉じる
   * @param {string[]} keys 変わった途中保存のキー
   */
  function onSynced(keys) {
    if (!S || S.mode !== 'exam' || S.finishing || S.dropped) return;
    const key = progressKey(S.p.packId, S.p.setName);
    if (!keys.includes(key)) return;
    const stored = loadAllProgress()[key] || null;
    if (stored) {
      if (stored.runId === S.p.runId && !newerProgress(stored, S.p)) return; // この端末の方が新しい（保存したものと同じ）
      const fitted = fitProgress(stored, S.byQid);
      if (!fitted) return;
      const running = S.segAt != null;
      S.p = { ...fitted, limitSec: S.p.limitSec };
      S.segAt = running ? Date.now() : null;
      closeSheet();
      document.activeElement?.blur?.();
      ctx.render();
      toast('ほかの端末で解いた続きを読み込みました');
      const left = remainingSec(S.p);
      if (left != null && left <= 0) finish(true);
    } else if (!isBlankProgress(S.p)) {
      S.dropped = true;
      clearInterval(timer);
      timer = 0;
      closeSheet();
      toast('ほかの端末でこの模試を採点（またはやり直し）したので、閉じました');
      ctx.popLevel('mock', close);
    }
  }

  function close() {
    if (S?.mode === 'exam') stopClock();
    clearInterval(timer);
    timer = 0;
    closeSheet();
    tools.end();
    S = null;
  }

  // ---- 記述の入力欄・キーボード ----

  function onInput(e) {
    if (!S || S.mode !== 'exam' || e.target.id !== 'written') return;
    const { qid } = current();
    const answers = { ...S.p.answers };
    if (e.target.value.trim()) answers[qid] = e.target.value;
    else delete answers[qid];
    S.p = edited({ ...S.p, answers });
    persist();
  }

  /** 入力欄・ボタンなど、Enter を自分で処理するもの（下のボタンの段の外のボタンは、Enter でそのボタンを押す） */
  const ownsEnter = (t) => !!t.closest?.('button, summary, a, select') && !t.closest('.quiz-actions');

  /** パソコンのキー操作（対応表は js/keys.js。ここは、返ってきた操作に今のボタンの処理を呼ぶだけ） */
  function onKeydown(e) {
    if (!S || S.mode !== 'exam' || S.finishing || S.dropped || document.querySelector('dialog[open]')) return;
    const inInput = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    if (tools.onKeydown(e, inInput)) return; // 電卓：数字・演算子などは電卓へ／文字のメモ：キーは全部文字の入力（設計書 27）
    const { qid, q } = current();
    const order = S.p.orders[qid] || [];
    const act = mockKey(e, {
      inInput,
      coarse: !!coarse(),
      optionCount: q.k === 'w' ? 0 : order.length,
      first: S.p.idx === 0,
      last: S.p.idx === S.p.qids.length - 1,
    });
    if (!act || (e.key === 'Enter' && ownsEnter(e.target))) return;
    e.preventDefault(); // Enter・矢印：フォーカスのあるボタンのクリック・スクロールと二重に動かない
    if (act === 'blur') e.target.blur?.();
    else if (act === 'prev') go(S.p.idx - 1);
    else if (act === 'next') go(S.p.idx + 1);
    else if (act === 'finish') askFinish();
    else if (act === 'flag') toggleFlag();
    else if (act.startsWith('pick:')) pick(order[Number(act.slice(5))]);
  }

  function onFocusIn(e) {
    if (!S || e.target.id !== 'written' || !coarse()) return;
    const target = Math.round(window.innerHeight * 0.25);
    const d = e.target.getBoundingClientRect().top - target;
    if (d > 8) window.scrollBy(0, d);
  }

  return {
    isActive: () => !!S,
    begin,
    showResult,
    render,
    onAction,
    onInput,
    onKeydown,
    onFocusIn,
    onVisibility,
    onSynced,
    close,
  };
}
