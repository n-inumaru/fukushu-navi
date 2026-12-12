// 「分析」タブ：分野別の正答率（弱点順・信頼度の印）、直近30日の推移、模試ごとの結果、よく間違える問題。
// 数えるのは js/analysis.js（と js/stats.js）、グラフを描くのは js/chart.js。ここでは並べるだけ

import { analyze, MOCK_CHART_MAX, MOCK_LIST_MAX, TREND_DAYS } from '../analysis.js';
import { studyToday } from '../dates.js';
import { dayText, dateTimeText, esc, num, pct } from '../format.js';
import { icon } from '../icons.js';
import { barHtml, drawColumns, drawLine } from '../chart.js';
import { MIN_SOLVED } from '../stats.js';

const mdMs = (ms) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

export function createStatsView(ctx) {
  let data = null;

  async function screen() {
    const [packs, questions, attempts, runs] = await Promise.all([ctx.db.getAll('packs'), ctx.db.getAll('questions'), ctx.db.getAll('attempts'), ctx.db.getAll('runs')]);
    const { dayStartHour } = ctx.settings;
    data = analyze({ packs, questions, attempts, runs, today: studyToday(Date.now(), dayStartHour), dayStartHour, packFilter: ctx.settings.statsPack });
    return { title: '分析', back: false, html: data.hasPacks ? `${filterHtml(data)}${data.packFilter !== 'all' && isEmpty(data) ? scopedEmptyHtml() : html(data)}` : emptyHtml(), after: draw };
  }

  function emptyHtml() {
    return `
      <div class="empty">
        <div class="empty-icon">${icon('chart')}</div>
        <h2>問題パックがありません</h2>
        <p>問題を解くと、分野ごとの正答率・弱点・この1か月の推移がここに出ます。まずは「問題」タブから、サンプル（架空の10問）でも試せます。</p>
        <button type="button" class="btn btn-primary" data-goto="questions">${icon('book')}問題タブへ</button>
      </div>`;
  }

  /** そのパックでまだ何も解いていない（記録も模試の結果もない） */
  const isEmpty = (d) => d.solvedTotal === 0 && d.mocks.length === 0;

  /** 表示するパックの選択（パックが2つ以上のときだけ。設計書 25）。パックを選ぶと、下の全部の段がそのパックだけになる */
  function filterHtml(d) {
    if (d.packs.length < 2) return '';
    return `
      <label class="field stats-pack">
        <span class="field-label">表示するパック</span>
        <select id="stats-pack" class="input select">
          <option value="all" ${d.packFilter === 'all' ? 'selected' : ''}>すべて</option>
          ${d.packs.map((p) => `<option value="${esc(p.id)}" ${d.packFilter === p.id ? 'selected' : ''}>${esc(p.title)}</option>`).join('')}
        </select>
      </label>`;
  }

  function scopedEmptyHtml() {
    return `
      <section class="card stats-empty"><p class="card-sub">このパックはまだ解いた記録がありません。解くと、分野ごとの正答率・この1か月の推移などがここに出ます。</p></section>`;
  }

  /** 選び直した → 覚えて、その場で描き直す（画面の上の位置はそのまま） */
  async function onPack(value) {
    ctx.setSettings({ statsPack: value });
    await ctx.render();
  }

  function html(d) {
    return `${areasHtml(d)}${trendHtml(d.trend)}${mocksHtml(d.mocks, d.sections.length > 1)}${weakHtml(d.weak)}`;
  }

  // ---- 分野別 ----

  function areasHtml(d) {
    const many = d.sections.length > 1;
    const sections = d.sections.filter((s) => s.rows.length);
    if (!sections.length) return '';
    return `
      <h2 class="section-title">分野別の正答率（弱点の順）</h2>
      ${sections
        .map(
          (s) => `
      <section class="card stats-card" data-pack="${esc(s.pack.id)}">
        ${many ? `<h3 class="card-title">${esc(s.pack.title)}</h3>` : ''}
        <ul class="sa-list">${s.rows.map(areaRow).join('')}</ul>
      </section>`,
        )
        .join('')}
      <p class="hint">正答率は、問題ごとの「最新の1回」の結果で数えます（昔の失敗がずっと残らないように）。解いた問題が${MIN_SOLVED}問に届かない分野は「まだわからない」（薄い棒）。棒の縦線は合格の目安です。</p>`;
  }

  function areaRow(r) {
    const rate = r.accuracy;
    const tag =
      r.status === 'none'
        ? '<span class="tag">未着手</span>'
        : r.status === 'unsure'
          ? '<span class="tag unsure">まだわからない</span>'
          : r.isWeak
            ? '<span class="tag bad">弱点</span>'
            : '';
    const value = r.status === 'none' ? '—' : pct(r.correct, r.solved);
    const label = r.status === 'none' ? `${r.name}：まだ解いていません` : `${r.name}：正答率 ${value}（${r.solved}問中${r.correct}問）`;
    return `
      <li class="sa-row" data-area="${esc(r.id)}" data-status="${r.status}">
        <div class="sa-head">
          <span class="sa-name">${esc(r.name)} ${tag}</span>
          <span class="sa-value">${value}</span>
        </div>
        ${barHtml(rate ?? 0, { target: r.target, dim: r.status !== 'reliable', label })}
        <span class="sa-sub">${r.status === 'none' ? `問題 ${num(r.total)}問・まだ解いていません` : `解いた ${num(r.solved)}／${num(r.total)}問・延べ ${num(r.attempts)}回`}</span>
      </li>`;
  }

  // ---- 推移 ----

  function trendHtml(t) {
    if (!t.answered) {
      return `
      <h2 class="section-title">この${TREND_DAYS}日の推移</h2>
      <section class="card"><p class="card-sub">この${TREND_DAYS}日間に解いた問題はありません。解くと、毎日の回答数と正答率がここに出ます。</p></section>`;
    }
    const days = t.rows.filter((r) => r.answered > 0);
    return `
      <h2 class="section-title">この${TREND_DAYS}日の推移</h2>
      <section class="card stats-card" id="trend-card">
        <div class="stat-line">
          <div><span class="kicker">回答</span><p><b>${num(t.answered)}</b>問</p></div>
          <div><span class="kicker">正答率</span><p><b>${pct(t.correct, t.answered)}</b></p></div>
          <div><span class="kicker">解いた日</span><p><b>${num(t.activeDays)}</b>日</p></div>
        </div>
        <h3 class="chart-title">1日に解いた問題の数</h3>
        <div class="chart" data-chart="trend-count" tabindex="0" aria-label="1日に解いた問題の数の棒グラフ。← → で日を移れます"></div>
        <p class="chart-readout" data-readout="trend-count" role="status">グラフをなぞると、その日の数字が出ます</p>
        <h3 class="chart-title">1日の正答率</h3>
        <div class="chart" data-chart="trend-rate" tabindex="0" aria-label="1日の正答率の折れ線グラフ。← → で日を移れます"></div>
        <p class="chart-readout" data-readout="trend-rate" role="status">解いていない日は、線がとぎれます</p>
        <details class="chart-table">
          <summary>数字で見る</summary>
          <table>
            <thead><tr><th>日</th><th>回答</th><th>正解</th><th>正答率</th></tr></thead>
            <tbody>${days.map((r) => `<tr><td>${esc(dayText(r.day))}</td><td>${num(r.answered)}</td><td>${num(r.correct)}</td><td>${pct(r.correct, r.answered)}</td></tr>`).join('')}</tbody>
          </table>
        </details>
      </section>`;
  }

  // ---- 模試 ----

  function mocksHtml(mocks, showPack) {
    if (!mocks.length) {
      return `
      <h2 class="section-title">模試ごとの結果</h2>
      <section class="card"><p class="card-sub">まだ模試の結果がありません。「模試」タブで解くか、設定から模試の結果（CSV）を取り込むと、ここに出ます。</p></section>`;
    }
    const list = [...mocks].reverse().slice(0, MOCK_LIST_MAX);
    return `
      <h2 class="section-title">模試ごとの結果</h2>
      <section class="card stats-card" id="mock-card">
        ${mocks.length >= 2 ? `<div class="chart" data-chart="mock" tabindex="0" aria-label="模試の正答率の折れ線グラフ（古い順）。← → で回を移れます"></div><p class="chart-readout" data-readout="mock" role="status">グラフをなぞると、その回の結果が出ます</p>` : ''}
        <div class="list-card mock-list">${list.map((m) => mockRow(m, showPack)).join('')}</div>
        ${mocks.length > list.length ? `<p class="hint">新しい${MOCK_LIST_MAX}回を表示しています（全部で${num(mocks.length)}回）。</p>` : ''}
      </section>`;
  }

  function mockRow(m, showPack) {
    const verdict =
      m.passed === true
        ? '<span class="tag good">目安に到達</span>'
        : m.passed === false
          ? '<span class="tag bad">目安に未達</span>'
          : '';
    const inner = `
      <span class="row-main">
        <span class="row-name">${esc(m.setName)} ${verdict}</span>
        <span class="row-sub">${showPack && m.packTitle ? `${esc(m.packTitle)}・` : ''}${esc(dateTimeText(m.endedAt))}${m.timeUp ? '・時間切れ' : ''}${m.fromCsv ? '・CSVから' : ''}</span>
      </span>
      <span class="row-count">${num(m.score)}／${num(m.total)}（${pct(m.score, m.total)}）</span>`;
    // CSV から取り込んだ回は、解いたときの詳しい記録（並び・見直しの印など）がないので、結果の画面は開かない
    return m.fromCsv
      ? `<div class="row-btn row-static" data-run="${esc(m.runId)}">${inner}</div>`
      : `<button type="button" class="row-btn" data-action="mock-result" data-id="${esc(m.runId)}">${inner}${icon('chevron-right')}</button>`;
  }

  // ---- よく間違える問題 ----

  function weakHtml(weak) {
    if (!weak.length) {
      return `
      <h2 class="section-title">よく間違える問題</h2>
      <section class="card"><p class="card-sub">同じ問題を2回以上間違えると、ここに出ます。いまのところ、ありません。</p></section>`;
    }
    return `
      <h2 class="section-title">よく間違える問題</h2>
      <section class="card stats-card" id="weak-card">
        <ul class="weak-list">${weak
          .map(
            (w) => `
          <li class="weak-row" data-qid="${esc(w.qid)}">
            <span class="weak-stem">${esc(w.stem) || '（問題文なし）'}</span>
            <span class="weak-sub">${esc(w.setName)} ${num(w.no)}問目・${num(w.total)}回中 <b>${num(w.ng)}回</b> 間違い ${w.latestOk ? '<span class="tag good">いまは正解</span>' : '<span class="tag bad">まだ間違い</span>'}</span>
          </li>`,
          )
          .join('')}</ul>
        <button type="button" class="btn btn-block" data-action="weak-practice">${icon('play')}この${num(weak.length)}問をまとめて解く</button>
      </section>`;
  }

  // ---- グラフ（画面に出してから描く。幅が要るので） ----

  function draw(root = document) {
    if (!data) return;
    const host = (k) => root.querySelector(`[data-chart="${k}"]`);
    const out = (k) => root.querySelector(`[data-readout="${k}"]`);
    const { rows } = data.trend;
    const n = rows.length;
    const weekly = rows.map((_, i) => i).filter((i) => (n - 1 - i) % 7 === 0);
    const dayLabel = (i) => (i === n - 1 ? '今日' : `${n - 1 - i}日前`);

    if (host('trend-count')) {
      drawColumns(
        host('trend-count'),
        out('trend-count'),
        rows.map((r) => ({ value: r.answered, text: r.answered ? `${dayText(r.day)}　${num(r.answered)}問（正解 ${num(r.correct)}問）` : `${dayText(r.day)}　解いていません` })),
        { labelIndexes: weekly, labelText: dayLabel },
      );
    }
    if (host('trend-rate')) {
      drawLine(
        host('trend-rate'),
        out('trend-rate'),
        rows.map((r) => ({ value: r.accuracy, text: r.answered ? `${dayText(r.day)}　正答率 ${pct(r.correct, r.answered)}（${num(r.answered)}問中 ${num(r.correct)}問）` : `${dayText(r.day)}　解いていません` })),
        { labelIndexes: weekly, labelText: dayLabel },
      );
    }
    if (host('mock')) {
      const last = data.mocks.slice(-MOCK_CHART_MAX);
      const refs = new Set(last.map((m) => m.passRate));
      const ref = refs.size === 1 && last[0].passRate != null ? last[0].passRate : null;
      const m = last.length;
      drawLine(
        host('mock'),
        out('mock'),
        last.map((x) => ({ value: x.rate, text: `${x.setName}　${num(x.score)}／${num(x.total)}問（${pct(x.score, x.total)}）・${dateTimeText(x.endedAt)}` })),
        { labelIndexes: [...new Set([0, m - 1])], labelText: (i) => mdMs(last[i].endedAt), ref },
      );
    }
  }

  async function onAction(btn) {
    const a = btn.dataset.action;
    if (a === 'mock-result') await ctx.showMockResult(btn.dataset.id);
    else if (a === 'weak-practice' && data?.weak.length) await ctx.startQueue({ qids: data.weak.map((w) => w.qid), label: 'よく間違える問題' });
  }

  return { screen, onAction, onPack, redraw: () => draw(document.getElementById('view') || document) };
}
