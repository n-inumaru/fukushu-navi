// 出題画面：1問ずつ「答える → 答え合わせ → 正誤と解説 → 自信（正解のとき）→ 次へ」。
// 2つの入口：start（問題タブの練習。1つのパック＋範囲）と startQueue（今日タブ。いくつかのパックにまたがる qid の並び。記録の mode は 'review'）
// 答え合わせのたびに attempts・srs・runs を保存する（途中でやめても、解いた分は残る）。
// 採点・記録・次の状態の計算は js/grade.js・js/practice.js・js/today.js を呼ぶだけ

import { practiceList, practiceRun, recordAnswer, scopeLabel, sessionSummary } from './practice.js';
import { answerKeyboard, isAnswered, kindLabel, LETTERS, lettersOf, optionOrder, toggleChoice } from './grade.js';
import { esc, num, richText } from './format.js';
import { icon } from './icons.js';
import { toast } from './ui.js';
import { reviewRun } from './today.js';

const coarse = () => window.matchMedia?.('(pointer: coarse)').matches;

export function createQuiz(ctx) {
  let S = null; // 出題中の回（null ＝出題していない）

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

  /** 練習を始める。qids を渡さなければ、範囲（scope）と「間違えた問題だけ」から決める */
  async function start({ packId, scope, onlyWrong = false }) {
    const [pack, questions, attempts] = await Promise.all([ctx.db.get('packs', packId), ctx.db.getAllByIndex('questions', 'packId', packId), ctx.db.getAll('attempts')]);
    if (!pack) return;
    const qids = practiceList({ pack, questions, attempts, scope, onlyWrong });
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
  }

  function barHtml(right) {
    return `
      <header class="quiz-bar">
        <button type="button" class="icon-btn" data-action="quiz-exit" aria-label="やめる">${icon('close')}</button>
        <div class="quiz-title"><span class="quiz-label">${esc(S.label)}</span><span class="quiz-mode">${S.kind === 'review' ? '今日' : `${esc(S.pack.title)}・練習`}</span></div>
        <span class="quiz-count">${right}</span>
      </header>`;
  }

  function questionHtml() {
    const { qid, q } = current();
    const order = orderOf(q);
    const ans = S.answers.get(qid);
    const chk = S.checks.get(qid) || null;
    const pack = S.packs.get(q.packId);
    const topic = pack?.exam.topics?.[q.t];
    const total = S.qids.length;
    let body;
    if (q.k === 'w') {
      const latin = answerKeyboard(q) === 'latin';
      body = `
        <label class="field written">
          <span class="field-label">答え${latin ? '（半角）' : ''}</span>
          <input id="written" class="input input-text" type="text" ${latin ? 'inputmode="email"' : ''} autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" value="${esc(ans ?? '')}" ${chk ? 'disabled' : ''}>
          ${latin ? '<span class="field-hint">大文字・小文字は区別します</span>' : ''}
        </label>`;
    } else {
      body = `<div class="choices${q.k === 'm' ? ' is-multi' : ''}" role="group" aria-label="選択肢">${order.map((j, p) => choiceHtml(q, j, p, ans, chk)).join('')}</div>`;
    }
    return `
      <div class="quiz">
        ${barHtml(`${S.idx + 1} / ${total}`)}
        <div class="quiz-meter" aria-hidden="true"><span style="width:${Math.round((S.results.size / total) * 100)}%"></span></div>
        <article class="q-card" data-qid="${esc(qid)}">
          <div class="q-meta"><span class="tag accent">${esc(kindLabel(q))}</span>${S.kind === 'review' && S.packs.size > 1 && pack ? `<span class="tag">${esc(pack.title)}</span>` : ''}<span class="tag">${esc(q.t)}${topic ? ` ${esc(topic)}` : ''}</span></div>
          <p class="q-text">${richText(q.q)}</p>
          ${q.c ? `<pre class="q-code" tabindex="0" aria-label="コード"><code>${esc(q.c)}</code></pre>` : ''}
          ${body}
        </article>
        ${chk ? explainHtml(q, order, chk) : ''}
      </div>
      ${actionsHtml(q, ans, chk)}`;
  }

  function choiceHtml(q, j, p, ans, chk) {
    const picked = Array.isArray(ans) && ans.includes(j);
    let cls = picked ? ' is-picked' : '';
    let mark = '';
    if (chk) {
      if (q.a.includes(j)) {
        cls += ' is-right';
        mark = picked ? '正解（選んだ）' : '正解';
      } else if (picked) {
        cls += ' is-wrong';
        mark = '選んだ（誤り）';
      }
    }
    return `
      <button type="button" class="choice${cls}" data-action="pick" data-ch="${j}" aria-pressed="${picked}" ${chk ? 'aria-disabled="true"' : ''}>
        <span class="choice-letter">${LETTERS[p]}</span>
        <span class="choice-text">${richText(q.o[j])}</span>
        ${mark ? `<span class="choice-mark">${mark}</span>` : ''}
      </button>`;
  }

  function explainHtml(q, order, chk) {
    const ok = chk.result === 'ok';
    const none = '<span class="muted">答えなし</span>';
    const yours = !isAnswered(q, chk.answer) ? none : q.k === 'w' ? `<code>${esc(chk.answer)}</code>` : lettersOf(chk.answer, order);
    const correct = q.k === 'w' ? q.a.map((x) => `<code>${esc(x)}</code>`).join(' ／ ') : lettersOf(q.a, order);
    return `
      <section class="explain ${ok ? 'is-ok' : 'is-ng'}" aria-live="polite">
        <p class="verdict">${icon(ok ? 'check' : 'close')}${ok ? '正解' : '不正解'}</p>
        <dl class="answer-pair">
          <div><dt>正解</dt><dd>${correct}</dd></div>
          <div><dt>あなたの答え</dt><dd>${yours}</dd></div>
        </dl>
        ${q.e ? `<p class="explain-text">${richText(q.e)}</p>` : ''}
        ${
          q.w
            ? `<h3 class="explain-head">選択肢ごとの解説</h3>
        <ul class="per-choice">${order
          .map((j, p) => `<li class="${q.a.includes(j) ? 'is-right' : ''}"><b class="per-letter">${LETTERS[p]}</b><span>${q.a.includes(j) ? '<span class="tag good">正解</span> ' : ''}${richText(q.w[j])}</span></li>`)
          .join('')}</ul>`
            : ''
        }
        ${q.n ? `<h3 class="explain-head">補足</h3><p class="explain-text">${richText(q.n)}</p>` : ''}
      </section>`;
  }

  function actionsHtml(q, ans, chk) {
    if (!chk) {
      return `
        <div class="quiz-actions">
          <button type="button" class="btn btn-ghost" data-action="dont-know">わからない</button>
          <button type="button" class="btn btn-primary" data-action="check" ${isAnswered(q, ans) ? '' : 'aria-disabled="true"'}>答え合わせ</button>
        </div>`;
    }
    if (chk.result === 'ok') {
      return `
        <div class="quiz-actions has-prompt">
          <p class="quiz-prompt">正解！ 自信はありましたか？</p>
          <button type="button" class="btn" data-action="conf" data-v="unsure">あやふや</button>
          <button type="button" class="btn btn-primary" data-action="conf" data-v="sure">自信あり</button>
        </div>`;
    }
    const last = S.idx === S.qids.length - 1;
    return `
      <div class="quiz-actions">
        <button type="button" class="btn btn-primary" data-action="next">${last ? '結果を見る' : '次へ'}${icon('chevron-right')}</button>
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
    if (!S || S.busy) return;
    const a = btn.dataset.action;
    if (a === 'quiz-exit' || a === 'to-list') {
      exit();
      return;
    }
    if (S.done) {
      if (a === 'retry-wrong') retryWrong();
      return;
    }
    if (btn.getAttribute('aria-disabled') === 'true') return;
    if (a === 'pick') pick(Number(btn.dataset.ch));
    else if (a === 'check') await check(false);
    else if (a === 'dont-know') await check(true);
    else if (a === 'conf') await setConf(btn.dataset.v);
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

  /** 正解したときの「自信あり／あやふや」。記録の自信と、間隔反復の次の状態を直して、次の問題へ */
  async function setConf(conf) {
    const { qid, q } = current();
    const c = S.checks.get(qid);
    if (!c || c.result !== 'ok') return;
    S.busy = true;
    try {
      const rec = recordAnswer({ q, answer: c.answer, conf, prev: c.prev, now: c.now, ms: c.ms, runId: S.runId, mode: mode(), dayStartHour: ctx.settings.dayStartHour });
      await ctx.db.write(['attempts', 'srs'], (tx) => {
        if (c.attemptId != null) tx.put('attempts', { ...rec.attempt, id: c.attemptId });
        tx.put('srs', rec.state);
      });
      c.conf = conf;
    } catch (e) {
      console.error(e);
      toast('保存できませんでした。端末の空き容量を確認してください');
      return;
    } finally {
      S.busy = false;
    }
    next();
  }

  function next() {
    if (S.idx >= S.qids.length - 1) S.done = true;
    else S.idx += 1;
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
    if (!S.done && S.results.size) toast(`解いた${S.results.size}問の記録は保存しました`);
    ctx.popLevel('quiz', close);
  }

  function close() {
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

  function onKeydown(e) {
    if (!S || S.done || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
    if (e.target.tagName === 'INPUT') {
      // Enter はキーボードを閉じるだけ（答え合わせはボタンで。日本語の変換を確定する Enter では何もしない）
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.target.blur();
      }
      return;
    }
    // パソコン：A〜J のキーで選ぶ
    const k = e.key.length === 1 ? e.key.toUpperCase() : '';
    const p = k ? LETTERS.indexOf(k) : -1;
    if (p < 0) return;
    const { q } = current();
    if (q.k === 'w') return;
    const order = orderOf(q);
    if (p < order.length) {
      e.preventDefault();
      pick(order[p]);
    }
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
