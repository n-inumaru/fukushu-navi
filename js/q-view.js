// 問題の表示の部品（練習の出題画面 js/quiz.js と、模試 js/mock-exam.js で同じものを使う）
import { answerKeyboard, isAnswered, kindLabel, LETTERS, lettersOf } from './grade.js';
import { esc, richText } from './format.js';
import { icon } from './icons.js';

/** 問題の上の印（形式・パック・小分類）。extra は先頭に足すタグの HTML */
export function metaHtml(q, { pack = null, showPack = false, extra = '' } = {}) {
  const topic = pack?.exam.topics?.[q.t];
  return `<div class="q-meta">${extra}<span class="tag accent">${esc(kindLabel(q))}</span>${showPack && pack ? `<span class="tag">${esc(pack.title)}</span>` : ''}<span class="tag">${esc(q.t)}${topic ? ` ${esc(topic)}` : ''}</span></div>`;
}

/** 図を大きく見るボタンの印（押すと js/app.js が showFigure を呼ぶ。画像は、同じ枠（data-fig）の中の img） */
const figImg = (fig) => `<img class="fig-img" src="${esc(fig.src)}" alt="${esc(fig.alt)}">`;

/** 問題文の図（図そのものが、大きく見るボタン） */
const figsHtml = (figs) =>
  figs?.length
    ? `<div class="q-figs">${figs.map((x) => `<button type="button" class="q-fig" data-zoom data-fig aria-label="図を大きく見る：${esc(x.alt)}">${figImg(x)}<span class="fig-hint" aria-hidden="true">タップで拡大</span></button>`).join('')}</div>`
    : '';

/** 選択肢の図：選択肢を押すと選ぶので、大きく見るボタンは横に別に置く（ボタンの中にボタンは入れられない） */
const withFig = (q, j, p, html) =>
  q.of?.[j] ? `<div class="choice-fig" data-fig>${html}<button type="button" class="btn btn-sm fig-zoom-btn" data-zoom aria-label="${LETTERS[p]}の図を大きく見る">拡大</button></div>` : html;
const choiceFig = (q, j) => (q.of?.[j] ? figImg(q.of[j]) : '');

/** 問題文・コード・図 */
export const stemHtml = (q) => `
  <p class="q-text">${richText(q.q)}</p>
  ${q.c ? `<pre class="q-code" tabindex="0" aria-label="コード"><code>${esc(q.c)}</code></pre>` : ''}
  ${figsHtml(q.f)}`;

/** 記述の入力欄 */
export function writtenHtml(q, ans, disabled = false) {
  const latin = answerKeyboard(q) === 'latin';
  return `
    <label class="field written">
      <span class="field-label">答え${latin ? '（半角）' : ''}</span>
      <input id="written" class="input input-text" type="text" ${latin ? 'inputmode="email"' : ''} autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" value="${esc(ans ?? '')}" ${disabled ? 'disabled' : ''}>
      ${latin ? '<span class="field-hint">大文字・小文字は区別します</span>' : ''}
    </label>`;
}

/**
 * 選択肢のボタン1つ。j＝元の番号、p＝表示の位置。checked なら正解・誤りの印をつけて押せなくする
 */
export function choiceHtml(q, j, p, ans, checked) {
  const picked = Array.isArray(ans) && ans.includes(j);
  let cls = picked ? ' is-picked' : '';
  let mark = '';
  if (checked) {
    if (q.a.includes(j)) {
      cls += ' is-right';
      mark = picked ? '正解（選んだ）' : '正解';
    } else if (picked) {
      cls += ' is-wrong';
      mark = '選んだ（誤り）';
    }
  }
  return withFig(q, j, p, `
    <button type="button" class="choice${cls}" data-action="pick" data-ch="${j}" aria-pressed="${picked}" ${checked ? 'aria-disabled="true"' : ''}>
      <span class="choice-letter">${LETTERS[p]}</span>
      <span class="choice-text">${richText(q.o[j])}${choiceFig(q, j)}</span>
      ${mark ? `<span class="choice-mark">${mark}</span>` : ''}
    </button>`);
}

/** 選択肢の並び（order＝表示の順の元の番号） */
export const choicesHtml = (q, order, ans, checked) =>
  `<div class="choices${q.k === 'm' ? ' is-multi' : ''}" role="group" aria-label="選択肢">${order.map((j, p) => choiceHtml(q, j, p, ans, checked)).join('')}</div>`;

/** 採点のあとの選択肢（押せない。正解・誤りの印つき） */
export const reviewChoicesHtml = (q, order, ans) =>
  `<div class="choices is-review${q.k === 'm' ? ' is-multi' : ''}">${order
    .map((j, p) => {
      const picked = Array.isArray(ans) && ans.includes(j);
      const right = q.a.includes(j);
      const cls = right ? ' is-right' : picked ? ' is-wrong' : '';
      const mark = right ? (picked ? '正解（選んだ）' : '正解') : picked ? '選んだ（誤り）' : '';
      return withFig(q, j, p, `<div class="choice${cls}${picked ? ' is-picked' : ''}"><span class="choice-letter">${LETTERS[p]}</span><span class="choice-text">${richText(q.o[j])}${choiceFig(q, j)}</span>${mark ? `<span class="choice-mark">${mark}</span>` : ''}</div>`);
    })
    .join('')}</div>`;

/** 正誤・正解・あなたの答え・解説・選択肢ごとの解説・補足 */
export function explainHtml(q, order, answer, result) {
  const ok = result === 'ok';
  const none = '<span class="muted">答えなし</span>';
  const yours = !isAnswered(q, answer) ? none : q.k === 'w' ? `<code>${esc(answer)}</code>` : lettersOf(answer, order);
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
