// 「今日」タブ：今日の達成（◯／目標）・連続日数・今日やること（復習＋新しい問題）、「始める」「10分で終わる分」。
// 数えるのは js/today.js の todayPlan。ここでは並べるだけ。解くのは js/quiz.js の startQueue（記録の mode は 'review'）
// 今夜のパック（設計書 26）：取り込んだ今夜のセットがあるときだけカードを出す（押すとそのセットだけを練習で）。開くたびに確かめる（オンのときだけ）

import { todayPlan, SHORT_MINUTES } from '../today.js';
import { tonightCard } from '../tonight.js';
import { esc, num, dayText, dateTimeText } from '../format.js';
import { icon } from '../icons.js';

export function createTodayView(ctx) {
  let plan = null; // 最後に表示した計画（ボタンを押したときに、同じ並びで始める）
  let tonight = null; // 最後に表示した今夜のパックのカード

  async function screen() {
    const [packs, questions, srs, attempts] = await Promise.all([ctx.db.getAll('packs'), ctx.db.getAll('questions'), ctx.db.getAll('srs'), ctx.db.getAll('attempts')]);
    packs.sort((a, b) => a.importedAt - b.importedAt || a.title.localeCompare(b.title, 'ja'));
    plan = todayPlan({ packs, questions, srs, attempts, goal: ctx.settings.dailyGoal, packFilter: ctx.settings.todayPack, dayStartHour: ctx.settings.dayStartHour, now: Date.now() });
    tonight = tonightCard({ packs, questions, attempts });
    ctx.tonight?.check('visible'); // 今日タブを開いたら、新しい今夜のパックがないか確かめる（オフ・30秒以内なら何もしない。待たない）
    const sync = syncStatus();
    return { title: ctx.settings.appName, back: false, html: `${sync.alert}${tonightAlert()}${plan.hasQuestions ? html(plan) : emptyHtml()}${sync.line}` };
  }

  /** 今夜のパックの取り込みで、見てほしいことがあるとき（オンで、エラーのときだけ）。押すと設定へ */
  function tonightAlert() {
    const v = ctx.tonight?.view();
    if (!v?.error) return '';
    return `<button type="button" class="sync-alert" data-goto="settings">${icon('alert')}<span>今夜のパック：${esc(v.text)}</span>${icon('chevron-right')}</button>`;
  }

  /** 今夜のパックのカード（取り込んだ今夜のセットがあるときだけ） */
  function tonightHtml(t) {
    if (!t) return '';
    const left = t.count - t.solved;
    return `
      <section class="card today-tonight" id="tonight-card">
        <h2 class="card-title">${icon('moon')}今夜のパック（${num(t.count)}問）</h2>
        <p class="card-sub">${esc(t.setName)}・${left > 0 ? `まだ解いていない問題 ${num(left)}問` : '全部解きました'}</p>
        <button type="button" class="btn btn-block${left > 0 ? ' btn-primary' : ''}" data-action="today-tonight">${icon('play')}${left > 0 ? '解く' : 'もう一度解く'}（${num(t.count)}問）</button>
      </section>`;
  }

  /** 同期の小さな状態（オンのときだけ）。エラーのときだけ上に目立たせて出し、押すと設定へ */
  function syncStatus() {
    const v = ctx.sync?.view();
    if (!v) return { alert: '', line: '' };
    if (v.error) return { alert: `<button type="button" class="sync-alert" data-goto="settings">${icon('alert')}<span>同期：${esc(v.text)}</span>${icon('chevron-right')}</button>`, line: '' };
    const when = !v.running && v.state.lastSyncAt ? `（${dateTimeText(v.state.lastSyncAt)}）` : '';
    return { alert: '', line: `<p class="sync-line" id="sync-line">${icon('sync')}<span>${esc(v.text)}${esc(when)}</span></p>` };
  }

  function emptyHtml() {
    return `
      ${tonightHtml(tonight)}
      <div class="empty">
        <div class="empty-icon">${icon('sun')}</div>
        <h2>問題パックがありません</h2>
        <p>問題パックを取り込むと、ここに「今日の復習」と「新しい問題」が毎日出ます。まずは「問題」タブから、サンプル（架空の10問）でも試せます。</p>
        <button type="button" class="btn btn-primary" data-goto="questions">${icon('book')}問題タブへ</button>
      </div>`;
  }

  function html(p) {
    const ratio = p.goal ? Math.min(1, p.done / p.goal) : 0;
    const s = p.streak;
    const streakSub = s.todayDone ? '今日も解きました' : s.days ? '今日解くと続きます' : '今日解くと1日目';
    return `
      <section class="card today-goal${p.goalMet ? ' is-met' : ''}">
        <div class="today-head">
          <div class="today-done">
            <span class="kicker">今日の達成</span>
            <p class="today-count"><b>${num(p.done)}</b><span>／${num(p.goal)}問</span></p>
          </div>
          <div class="streak" aria-label="連続 ${s.days}日">
            <span class="kicker">連続</span>
            <p class="streak-num"><b>${num(s.days)}</b><span>日</span></p>
            <span class="streak-sub">${streakSub}</span>
          </div>
        </div>
        <span class="meter today-meter" role="progressbar" aria-label="今日の達成" aria-valuemin="0" aria-valuemax="${p.goal}" aria-valuenow="${Math.min(p.done, p.goal)}"><span style="width:${Math.round(ratio * 100)}%"></span></span>
        <p class="today-note">${p.goalMet ? `${icon('check')}今日の目標を達成しました` : `目標まで あと${num(p.goal - p.done)}問`}</p>
      </section>
      ${filterHtml(p)}
      ${tonightHtml(tonight)}
      ${p.items.length ? queueHtml(p) : p.goalMet ? metHtml(p) : restHtml(p)}
      ${p.next ? `<p class="hint today-next">次の復習：${esc(dayText(p.next.day))}（${num(p.next.count)}問）</p>` : ''}`;
  }

  /** パックの切り替え（使えるパックが2つ以上あるときだけ）。選んだパックだけで今日やることを作る。達成・連続は全パックの合計 */
  function filterHtml(p) {
    if (p.packs.length < 2) return '';
    const chip = (id, name, due) =>
      `<button type="button" class="chip" role="radio" aria-checked="${p.packFilter === id}" data-action="today-pack" data-id="${esc(id)}"><span class="chip-name">${esc(name)}</span>${due > 0 ? `<span class="chip-due">復習${num(due)}</span>` : ''}</button>`;
    return `
      <div class="pack-filter" role="radiogroup" aria-label="今日解くパック">
        ${chip('all', 'すべて', 0)}
        ${p.packs.map((k) => chip(k.id, k.title, k.due)).join('')}
      </div>`;
  }

  function queueHtml(p) {
    const short = p.short.length;
    return `
      <section class="card">
        <h2 class="card-title">今日やること</h2>
        <div class="today-split">
          <div class="today-stat" data-k="due"><span class="today-stat-label">復習</span><p><b>${num(p.dueCount)}</b>問</p><small>期限が来た問題</small></div>
          <div class="today-stat" data-k="new"><span class="today-stat-label">新しい問題</span><p><b>${num(p.newCount)}</b>問</p><small>弱い分野から</small></div>
        </div>
        <div class="btn-col">
          <button type="button" class="btn btn-primary btn-block" data-action="today-start">${icon('play')}始める（${num(p.items.length)}問）</button>
          ${
            short < p.items.length
              ? `<button type="button" class="btn btn-block" data-action="today-short">${icon('timer')}${SHORT_MINUTES}分で終わる分（${num(short)}問）</button>`
              : ''
          }
        </div>
        ${p.dueLeft > 0 ? `<p class="hint">期限が来た問題は、ほかに${num(p.dueLeft)}問あります。目標を達成したあと「もう少し解く」で出ます。</p>` : ''}
      </section>`;
  }

  function metHtml(p) {
    return `
      <section class="card">
        <h2 class="card-title">おつかれさまでした</h2>
        <p class="card-sub">${
          p.extra.length
            ? p.dueLeft > 0
              ? `期限が来た問題が、まだ${num(p.dueLeft)}問あります。余裕があれば、もう少し解けます。`
              : '余裕があれば、新しい問題をもう少し解けます。'
            : '今日やることは、もうありません。'
        }</p>
        ${p.extra.length ? `<button type="button" class="btn btn-block" data-action="today-extra">${icon('play')}もう少し解く（${num(p.extra.length)}問）</button>` : ''}
      </section>`;
  }

  /** 目標に届いていないが、出す問題がない（全部解いて、期限もまだ） */
  function restHtml() {
    return `
      <section class="card">
        <h2 class="card-title">今日の復習はありません</h2>
        <p class="card-sub">期限が来た問題も、新しい問題もありません。問題タブで、好きな範囲を練習できます。</p>
        <button type="button" class="btn btn-block" data-goto="questions">${icon('book')}問題タブで練習する</button>
      </section>`;
  }

  async function onAction(btn) {
    if (!plan) return;
    const a = btn.dataset.action;
    if (a === 'today-pack') {
      ctx.setSettings({ todayPack: btn.dataset.id });
      await ctx.render();
      return;
    }
    if (a === 'today-tonight') {
      if (tonight) await ctx.startQuiz({ packId: tonight.packId, scope: { kind: 'set', name: tonight.setName } });
      return;
    }
    let items = null;
    let label = '';
    if (a === 'today-start') {
      items = plan.items;
      label = '今日の復習';
    } else if (a === 'today-short') {
      items = plan.short;
      label = `${SHORT_MINUTES}分で終わる分`;
    } else if (a === 'today-extra') {
      items = plan.extra;
      label = 'もう少し解く';
    }
    if (items?.length) await ctx.startQueue({ qids: items.map((x) => x.qid), label });
  }

  return { screen, onAction };
}
