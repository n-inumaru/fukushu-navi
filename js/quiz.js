// 出題画面：1問ずつ「答える → 答え合わせ → 正誤と解説 → 自信（正解のとき）→ 次へ」。
// 2つの入口：start（問題タブの練習。1つのパック＋範囲）と startQueue（今日タブ。いくつかのパックにまたがる qid の並び。記録の mode は 'review'）
// 答え合わせのたびに attempts・srs・runs を保存する（途中でやめても、解いた分は残る）。
// 採点・記録・次の状態の計算は js/grade.js・js/practice.js・js/today.js を呼ぶだけ

import { changeConf, practiceList, practiceRun, recordAnswer, scopeLabel, sessionSummary } from './practice.js';
import { isAnswered, optionOrder, toggleChoice } from './grade.js';
import { esc, num } from './format.js';
import { choicesHtml, explainHtml, metaHtml, stemHtml, writtenHtml } from './q-view.js';
import { icon } from './icons.js';
import { closeSheet, toast } from './ui.js';
import { reviewRun } from './today.js';
import { createResultShare, exportButtonHtml } from './result-share.js';
import { KEY_LABELS, keyHint, quizKey } from './keys.js';
import { createToolsPanel } from './tools-panel.js';

const coarse = () => window.matchMedia?.('(pointer: coarse)').matches;

export function createQuiz(ctx) {
  let S = null; // 出題中の回（null ＝出題していない）
  const share = createResultShare(ctx); // 結果の書き出し（設計書 23）
  const tools = createToolsPanel(); // 電卓・メモのパネル（設計書 27）

  /**
   * @param {{ kind: 'practice'|'review', pack?: object, packs: Map<string,object>, questions: object[], scope?: object,
   *           onlyWrong?: boolean, qids: string[], label?: string }} p pack・scope は練習のとき、label は今日の復習のとき
   */
  function newSession({ kind, pack = null, packs, questions, scope = null, onlyWrong = false, qids, label }) {
    const now = Date.now();
    return {
      kind,
      pack,
      packs,
      scope,
      onlyWrong,
      label: kind === 'review' ? label : scopeLabel(pack, scope, onlyWrong),
      runId: `${kind}:${now}:${Math.random().toString(36).slice(2, 8)}`,
      startedAt: now,
      qids,
      byQid: new Map(questions.map((q) => [q.qid, q])),
      idx: 0,
      orders: new Map(), // qid → 表示する選択肢の順番（元の番号）
      answers: new Map(), // qid → いまの答え
      checks: new Map(), // qid → 答え合わせの結果 { result, answer, prev, now, ms, attemptId, conf }
      results: new Map(), // qid → 'ok' | 'ng'
      shownAt: now,
      done: false,
      busy: false,
    };
  }

  /**
   * 練習を始める。qids を渡さなければ、範囲（scope）と「間違えた問題だけ」から決める。
   * qids を渡すと、その問題（パックから消えた問題は除く）をその順に出す（模試の結果の「間違えた問題を練習で解き直す」）
   */
  async function start({ packId, scope, onlyWrong = false, qids: given = null }) {
    const [pack, questions, attempts] = await Promise.all([ctx.db.get('packs', packId), ctx.db.getAllByIndex('questions', 'packId', packId), ctx.db.getAll('attempts')]);
    if (!pack) return;
    const active = new Set(questions.filter((q) => !q.removed).map((q) => q.qid));
    const qids = given ? given.filter((qid) => active.has(qid)) : practiceList({ pack, questions, attempts, scope, onlyWrong });
    if (!qids.length) {
      toast('解く問題がありません');
      return;
    }
    S = newSession({ kind: 'practice', pack, packs: new Map([[pack.id, pack]]), questions, scope, onlyWrong, qids });
    open();
  }

  /** 今日の復習：qid の並び（js/today.js の todayPlan の items）をそのまま出す。label は「今日の復習」など */
  async function startQueue({ qids, label }) {
    const [packs, questions] = await Promise.all([ctx.db.getAll('packs'), ctx.db.getAll('questions')]);
    const byQid = new Map(questions.map((q) => [q.qid, q]));
    const list = qids.filter((qid) => byQid.has(qid) && !byQid.get(qid).removed);
    if (!list.length) {
      toast('解く問題がありません');
      return;
    }
    S = newSession({ kind: 'review', packs: new Map(packs.map((p) => [p.id, p])), questions: list.map((qid) => byQid.get(qid)), qids: list, label });
    open();
  }

  function open() {
    if (history.state?.level !== 'quiz') ctx.pushLevel('quiz');
    window.scrollTo({ top: 0 });
    ctx.render();
  }

  const mode = () => (S.kind === 'review' ? 'review' : 'practice');

  const current = () => {
    const qid = S.qids[S.idx];
    return { qid, q: S.byQid.get(qid) };
  };

  function orderOf(q) {
    if (!S.orders.has(q.qid)) S.orders.set(q.qid, optionOrder(q));
    return S.orders.get(q.qid);
  }

  // =====================================================================
  // 画面
  // =====================================================================

  function render(view) {
    view.innerHTML = S.done ? doneHtml() : questionHtml();
    if (!S.done) {
      // 「答えに入れる」は、記述式で答え合わせの前だけ。メモは問題ごと（設計書 27）
      const { qid, q } = current();
      tools.update({ answerable: q.k === 'w' && !S.checks.has(qid), qid }); // メモは問題ごと
    }
  }

  /** 上のバー。withTools＝電卓・メモのボタンを出す（解いている間だけ。結果の画面には出さない） */
  function barHtml(right, withTools = false) {
    return `
      <header class="quiz-bar">
        <button type="button" class="icon-btn" data-action="quiz-exit" aria-label="やめる">${icon('close')}</button>
        <div class="quiz-title"><span class="quiz-label">${esc(S.label)}</span><span class="quiz-mode">${S.kind === 'review' ? '今日' : `${esc(S.pack.title)}・練習`}</span></div>
        ${withTools ? `<div class="quiz-tools">${tools.barHtml()}</div>` : ''}
        <span class="quiz-count">${right}</span>
      </header>`;
  }

  function questionHtml() {
    const { qid, q } = current();
    const order = orderOf(q);
    const ans = S.answers.get(qid);
    const chk = S.checks.get(qid) || null;
    const pack = S.packs.get(q.packId);
    const total = S.qids.length;
    const body = q.k === 'w' ? writtenHtml(q, ans, !!chk) : choicesHtml(q, order, ans, !!chk);
    return `
      <div class="quiz">
        ${barHtml(`${S.idx + 1} / ${total}`, true)}
        <div class="quiz-meter" aria-hidden="true"><span style="width:${Math.round((S.results.size / total) * 100)}%"></span></div>
        <article class="q-card" data-qid="${esc(qid)}">
          ${metaHtml(q, { pack, showPack: S.kind === 'review' && S.packs.size > 1 })}
          ${stemHtml(q)}
          ${body}
        </article>
        ${chk ? explainHtml(q, order, chk.answer, chk.result) : ''}
      </div>
      ${actionsHtml(q, ans, chk)}`;
  }

  function actionsHtml(q, ans, chk) {
    // 前の問題へ戻るボタン（誤タップで進んだときに、解説を読み直せる。答えた問題は直せない）
    const back = S.idx > 0 ? `<button type="button" class="btn btn-side" data-action="prev">${icon('chevron-left')}前へ${keyHint(KEY_LABELS.prev)}</button>` : '';
    if (!chk) {
      return `
        <div class="quiz-actions">
          ${back}
          <button type="button" class="btn btn-ghost" data-action="dont-know">わからない${keyHint(KEY_LABELS.dontKnow)}</button>
          <button type="button" class="btn btn-primary" data-action="check" ${isAnswered(q, ans) ? '' : 'aria-disabled="true"'}>答え合わせ${keyHint(KEY_LABELS.check)}</button>
        </div>`;
    }
    if (chk.result === 'ok' && !chk.conf) {
      return `
        <div class="quiz-actions has-prompt">
          <p class="quiz-prompt">正解！ 自信はありましたか？</p>
          ${back}
          <button type="button" class="btn" data-action="conf" data-v="unsure">あやふや${keyHint(KEY_LABELS.unsure)}</button>
          <button type="button" class="btn btn-primary" data-action="conf" data-v="sure">自信あり${keyHint(KEY_LABELS.sure)}</button>
        </div>`;
    }
    const last = S.idx === S.qids.length - 1;
    // 正解した問題（前へで戻ったとき）は、自信を切り替えられる（設計書 24。誤答には出さない）
    const confNote =
      chk.result === 'ok'
        ? `<p class="quiz-prompt">自信：${chk.conf === 'sure' ? '自信あり' : 'あやふや'}（押すと切り替え）</p>
        <div class="conf-switch">
          <button type="button" class="btn" data-action="conf" data-v="unsure" aria-pressed="${chk.conf === 'unsure'}">あやふや${keyHint(KEY_LABELS.unsure)}</button>
          <button type="button" class="btn" data-action="conf" data-v="sure" aria-pressed="${chk.conf === 'sure'}">自信あり${keyHint(KEY_LABELS.sure)}</button>
        </div>`
        : '';
    return `
      <div class="quiz-actions${confNote ? ' has-prompt' : ''}">
        ${confNote}
        ${back}
        <button type="button" class="btn btn-primary" data-action="next">${last ? '結果を見る' : '次へ'}${keyHint(KEY_LABELS.next)}${icon('chevron-right')}</button>
      </div>`;
  }

  function doneHtml() {
    const sum = sessionSummary(S.qids, S.results);
    const plain = (s) => String(s).replace(/\*\*|`/g, '');
    const items = S.qids
      .map((qid, i) => {
        const r = S.results.get(qid);
        if (!r) return '';
        const q = S.byQid.get(qid);
        return `<li class="${r === 'ok' ? 'is-ok' : 'is-ng'}"><span class="result-mark">${icon(r === 'ok' ? 'check' : 'close')}<span>${r === 'ok' ? '正解' : '不正解'}</span></span><span class="result-q"><b>${i + 1}.</b> ${esc(plain(q.q))}</span></li>`;
      })
      .join('');
    return `
      <div class="quiz">
        ${barHtml('結果')}
        <div class="quiz-meter" aria-hidden="true"><span style="width:100%"></span></div>
        <section class="card result-card">
          <p class="result-score"><b>${num(sum.correct)}</b><span>／${num(sum.total)}問 正解</span></p>
          <p class="card-sub">${
            S.kind === 'review'
              ? `解いた結果は保存しました。${sum.wrong.length ? '間違えた問題は、明日もう一度出ます。' : '全問正解です。'}次に出る日は、正解したときの自信で決まります。`
              : sum.wrong.length
                ? `解いた結果は保存しました。間違えた${num(sum.wrong.length)}問は、パックの「間違えた問題だけ」からもいつでも解き直せます。`
                : '全問正解です。解いた結果は保存しました。'
          }</p>
        </section>
        ${exportButtonHtml()}
        <ol class="result-list">${items}</ol>
      </div>
      <div class="quiz-actions">
        <button type="button" class="btn btn-side" data-action="to-list">戻る</button>
        ${sum.wrong.length ? `<button type="button" class="btn btn-primary" data-action="retry-wrong">${icon('retry')}間違えた${num(sum.wrong.length)}問をもう一度</button>` : ''}
      </div>`;
  }

  // =====================================================================
  // 操作
  // =====================================================================

  async function onAction(btn) {
    if (!S) return;
    if (!S.done && tools.onAction(btn)) return; // 電卓・メモ（設計書 27）
    if (S.busy) return;
    const a = btn.dataset.action;
    if (a === 'quiz-exit' || a === 'to-list') {
      exit();
      return;
    }
    if (a === 'close-sheet') {
      closeSheet();
      return;
    }
    if (S.done && a === 'result-export') {
      await share.open(S.runId);
      return;
    }
    if (S.done && share.onAction(a)) return;
    if (S.done) {
      if (a === 'retry-wrong') retryWrong();
      return;
    }
    if (btn.getAttribute('aria-disabled') === 'true') return;
    if (a === 'pick') pick(Number(btn.dataset.ch));
    else if (a === 'check') await check(false);
    else if (a === 'dont-know') await check(true);
    else if (a === 'conf') await setConf(btn.dataset.v);
    else if (a === 'prev') prev();
    else if (a === 'next') next();
  }

  function pick(j) {
    const { qid, q } = current();
    if (S.checks.has(qid) || q.k === 'w' || !(j >= 0 && j < q.o.length)) return;
    S.answers.set(qid, toggleChoice(q, S.answers.get(qid), j));
    ctx.render();
  }

  /** 答え合わせ（わからない＝答えなしで不正解）。記録を保存してから、正誤と解説を出す */
  async function check(dontKnow) {
    const { qid, q } = current();
    if (S.checks.has(qid)) return;
    const empty = q.k === 'w' ? '' : [];
    const answer = dontKnow ? empty : (S.answers.get(qid) ?? empty);
    if (!dontKnow && !isAnswered(q, answer)) return;
    document.activeElement?.blur?.(); // キーボードを閉じる
    S.busy = true;
    try {
      const prev = (await ctx.db.get('srs', qid)) ?? null;
      const now = Date.now();
      const ms = now - S.shownAt;
      const rec = recordAnswer({ q, answer, prev, now, ms, runId: S.runId, mode: mode(), dayStartHour: ctx.settings.dayStartHour });
      const results = new Map(S.results).set(qid, rec.result);
      const run =
        S.kind === 'review'
          ? reviewRun({ runId: S.runId, label: S.label, packIds: [...results.keys()].map((k) => S.byQid.get(k).packId), startedAt: S.startedAt, now, results })
          : practiceRun({ runId: S.runId, pack: S.pack, scope: S.scope, onlyWrong: S.onlyWrong, startedAt: S.startedAt, now, results });
      let attemptId = null;
      await ctx.db.write(['attempts', 'srs', 'runs'], (tx) => {
        tx.put('attempts', rec.attempt).then((k) => {
          attemptId = k;
        });
        tx.put('srs', rec.state);
        tx.put('runs', run);
      });
      S.results = results;
      S.answers.set(qid, answer);
      S.checks.set(qid, { result: rec.result, answer, prev, now, ms, attemptId, conf: null });
    } catch (e) {
      console.error(e);
      toast('保存できませんでした。端末の空き容量を確認してください');
    } finally {
      S.busy = false;
    }
    ctx.render();
    revealExplain();
  }

  /** 正誤が画面の下のほうに出たら、見える位置までスクロールする */
  function revealExplain() {
    const el = document.querySelector('.explain');
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    if (top > window.innerHeight * 0.55) window.scrollBy({ top: top - window.innerHeight * 0.3, behavior: 'smooth' });
  }

  /**
   * 正解したときの「自信あり／あやふや」（設計書 24）。
   * 初めて選ぶとき：記録の自信を入れて、次の問題へ。「前へ」で戻った問題で選び直すとき：記録の自信を変えて、その場に留まる。
   * どちらも、記録（attempts）の conf と confAt（選んだ時刻。同期で新しい方を採る）を直し、
   * 間隔反復（srs）は、その問題の全部の記録から作り直す（あとに別の記録があっても正しくなる）
   */
  async function setConf(conf) {
    const { qid } = current();
    const c = S.checks.get(qid);
    if (!c || c.result !== 'ok' || (conf !== 'sure' && conf !== 'unsure') || c.conf === conf) return;
    const first = !c.conf;
    S.busy = true;
    try {
      const list = await ctx.db.getAllByIndex('attempts', 'qid', qid);
      const hit = changeConf({
        attempts: list,
        match: (a) => (c.attemptId != null ? a.id === c.attemptId : a.ts === c.now && a.mode === mode()),
        conf,
        now: Date.now(),
        dayStartHour: ctx.settings.dayStartHour,
      });
      if (hit) {
        await ctx.db.write(['attempts', 'srs'], (tx) => {
          tx.put('attempts', hit.attempt);
          tx.put('srs', hit.state);
        });
      }
      c.conf = conf;
    } catch (e) {
      console.error(e);
      toast('保存できませんでした。端末の空き容量を確認してください');
      return;
    } finally {
      S.busy = false;
    }
    if (first) next();
    else ctx.render();
  }

  /** 1つ前の問題へ。答えた問題は答え・解説を見るだけ（答え合わせ済みなので選び直せない） */
  function prev() {
    if (S.idx <= 0) return;
    S.idx -= 1;
    window.scrollTo({ top: 0 });
    ctx.render();
  }

  function next() {
    if (!S.checks.has(current().qid)) return; // 答え合わせの前は進めない
    if (S.idx >= S.qids.length - 1) {
      S.done = true;
      tools.end(); // 回が終わった → 電卓・メモを閉じて、値・メモも消す
      ctx.runEnded?.(); // 解き終わり → 同期（オンのときだけ）
    } else S.idx += 1;
    S.shownAt = Date.now();
    window.scrollTo({ top: 0 });
    ctx.render();
  }

  /** 結果の画面から：この回で間違えた問題だけで、もう一度 */
  function retryWrong() {
    const { wrong } = sessionSummary(S.qids, S.results);
    if (!wrong.length) return;
    S = newSession({ kind: S.kind, pack: S.pack, packs: S.packs, questions: [...S.byQid.values()], scope: S.scope, onlyWrong: true, qids: wrong, label: S.kind === 'review' ? `${S.label.replace(/（間違えた問題）$/, '')}（間違えた問題）` : undefined });
    window.scrollTo({ top: 0 });
    ctx.render();
  }

  /** やめる（解いた分は保存済み）。積んだ履歴から戻ると、app.js の onPopState が close を呼ぶ */
  function exit() {
    if (!S.done && S.results.size) {
      toast(`解いた${S.results.size}問の記録は保存しました`);
      ctx.runEnded?.(); // 途中でやめた → 解いた分を同期（オンのときだけ）
    }
    ctx.popLevel('quiz', close);
  }

  function close() {
    closeSheet();
    tools.end();
    S = null;
  }

  // ---- 記述の入力欄・キーボード ----

  function onInput(e) {
    if (!S || S.done || e.target.id !== 'written') return;
    const { qid, q } = current();
    if (S.checks.has(qid)) return;
    S.answers.set(qid, e.target.value);
    const btn = document.querySelector('[data-action="check"]');
    if (btn) {
      if (isAnswered(q, e.target.value)) btn.removeAttribute('aria-disabled');
      else btn.setAttribute('aria-disabled', 'true');
    }
  }

  /** 入力欄・ボタンなど、Enter を自分で処理するもの（下のボタンの段の外のボタンは、Enter でそのボタンを押す） */
  const ownsEnter = (t) => !!t.closest?.('button, summary, a, select') && !t.closest('.quiz-actions');

  /** パソコンのキー操作（対応表は js/keys.js。ここは、返ってきた操作に今のボタンの処理を呼ぶだけ） */
  function onKeydown(e) {
    if (!S || S.done || S.busy || document.querySelector('dialog[open]')) return;
    const inInput = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    if (tools.onKeydown(e, inInput)) return; // 電卓：数字・演算子などは電卓へ／文字のメモ：キーは全部文字の入力（設計書 27）
    const { qid, q } = current();
    const chk = S.checks.get(qid) || null;
    const act = quizKey(e, {
      inInput,
      coarse: !!coarse(),
      checked: !!chk,
      result: chk?.result ?? null,
      conf: chk?.conf ?? null,
      answered: isAnswered(q, S.answers.get(qid)),
      optionCount: q.k === 'w' ? 0 : q.o.length,
      first: S.idx === 0,
      last: S.idx === S.qids.length - 1,
    });
    if (!act || (e.key === 'Enter' && !e.ctrlKey && ownsEnter(e.target))) return;
    e.preventDefault(); // Enter・矢印：フォーカスのあるボタンのクリック・スクロールと二重に動かない
    if (act === 'blur') e.target.blur?.();
    else if (act === 'check') check(false);
    else if (act === 'dont-know') check(true);
    else if (act === 'conf-sure') setConf('sure');
    else if (act === 'conf-unsure') setConf('unsure');
    else if (act === 'prev') prev();
    else if (act === 'next') next();
    else if (act.startsWith('pick:')) pick(orderOf(q)[Number(act.slice(5))]);
  }

  /** スマホ：入力欄を選んだら、キーボードと下のボタンに隠れない高さまで上げておく（問題文は上に少し見える） */
  function onFocusIn(e) {
    if (!S || e.target.id !== 'written' || !coarse()) return;
    const target = Math.round(window.innerHeight * 0.25);
    const d = e.target.getBoundingClientRect().top - target;
    if (d > 8) window.scrollBy(0, d);
  }

  return {
    isActive: () => !!S,
    start,
    startQueue,
    render,
    onAction,
    onInput,
    onKeydown,
    onFocusIn,
    close,
  };
}
