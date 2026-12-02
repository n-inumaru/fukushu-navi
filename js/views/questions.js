// 「問題」タブ：パックの一覧 → パックの中（全部・分野・模試セット。間違えた問題だけ）→ 練習モードで解く（js/quiz.js）
// 数えるのは js/practice.js の packOverview。ここでは並べるだけ

import { packOverview } from '../practice.js';
import { esc, num, pct } from '../format.js';
import { icon } from '../icons.js';
import { toast } from '../ui.js';

export function createQuestionsView(ctx) {
  let packId = null; // 開いているパック（null ＝一覧）
  let onlyWrong = false; // 「間違えた問題だけ」に切り替えているか

  async function load() {
    const [packs, questions, attempts] = await Promise.all([ctx.db.getAll('packs'), ctx.db.getAll('questions'), ctx.db.getAll('attempts')]);
    packs.sort((a, b) => a.importedAt - b.importedAt || a.title.localeCompare(b.title, 'ja'));
    return { packs, questions, attempts };
  }

  async function screen() {
    const data = await load();
    const pack = packId ? data.packs.find((p) => p.id === packId) : null;
    if (packId && !pack) packId = null; // 削除された
    if (pack) return { title: pack.title, back: true, html: packHtml(pack, packOverview({ pack, ...data })) };
    return { title: '問題', back: false, html: listHtml(data) };
  }

  // ---- パックの一覧 ----

  function listHtml({ packs, questions, attempts }) {
    if (!packs.length) {
      return `
        <div class="empty">
          <div class="empty-icon">${icon('book')}</div>
          <h2>問題パックがありません</h2>
          <p>問題は「問題パック」（.json のファイル）で取り込みます。設定から、ファイルを選んでください。</p>
          <div class="btn-col">
            <button type="button" class="btn btn-primary" data-goto="settings">${icon('upload')}設定でパックを取り込む</button>
            <button type="button" class="btn" data-action="import-sample">サンプル（架空の10問）で試す</button>
          </div>
        </div>`;
    }
    return packs
      .map((pack) => {
        const o = packOverview({ pack, questions, attempts });
        const done = o.total ? Math.round((o.solved / o.total) * 100) : 0;
        return `
        <button type="button" class="card pack-card" data-action="open-pack" data-id="${esc(pack.id)}">
          <span class="pack-main">
            <span class="pack-title">${esc(pack.title)}</span>
            <span class="pack-sub">${num(o.total)}問・解いた ${num(o.solved)}問${o.wrong ? `・<span class="critical-text">間違えた ${num(o.wrong)}問</span>` : ''}</span>
            <span class="meter" aria-hidden="true"><span style="width:${done}%"></span></span>
          </span>
          ${icon('chevron-right')}
        </button>`;
      })
      .join('');
  }

  // ---- パックの中 ----

  function packHtml(pack, o) {
    const n = (x) => (onlyWrong ? x.wrong : x.total);
    const row = (attrs, name, x) => {
      const count = n(x);
      const sub = `${num(x.total)}問・解いた ${num(x.solved)}${x.wrong ? `・間違えた ${num(x.wrong)}` : ''}`;
      return `
        <button type="button" class="row-btn" data-action="start" ${attrs} ${count ? '' : 'aria-disabled="true"'}>
          <span class="row-main"><span class="row-name">${esc(name)}</span><span class="row-sub">${sub}</span></span>
          <span class="row-count">${count ? `${num(count)}問` : 'なし'}</span>
          ${icon('chevron-right')}
        </button>`;
    };
    const total = n(o);
    return `
      <section class="card">
        <p class="card-sub">${num(o.total)}問・解いた ${num(o.solved)}問（${pct(o.solved, o.total)}）・間違えた ${num(o.wrong)}問</p>
        <div class="segmented" role="group" aria-label="解く問題">
          <button type="button" data-action="filter" data-v="all" aria-pressed="${!onlyWrong}">すべて</button>
          <button type="button" data-action="filter" data-v="wrong" aria-pressed="${onlyWrong}">間違えた問題だけ<small>${num(o.wrong)}問</small></button>
        </div>
        <button type="button" class="btn btn-primary btn-block mt-12" data-action="start" data-scope="all" ${total ? '' : 'aria-disabled="true"'}>
          ${icon('play')}${onlyWrong ? `間違えた問題（${num(total)}問）を解く` : `全部（${num(total)}問）を順に解く`}
        </button>
        ${onlyWrong && !o.wrong ? '<p class="hint">間違えた問題はありません。最後に解いたときに間違えた問題が、ここに入ります。</p>' : ''}
      </section>
      <h2 class="section-title">分野</h2>
      <div class="card list-card">${o.areas.map((a) => row(`data-scope="area" data-id="${esc(a.id)}"`, a.name, a)).join('')}</div>
      ${
        o.sets.length > 1
          ? `<h2 class="section-title">セット</h2>
      <div class="card list-card">${o.sets.map((s) => row(`data-scope="set" data-id="${esc(s.name)}"`, s.name, s)).join('')}</div>`
          : ''
      }
      <p class="hint">練習モード：1問ずつ答え合わせをして、解説を読みます。正解したら「自信あり」「あやふや」を選ぶと、次に出す日（間隔反復）が決まります。</p>`;
  }

  async function onAction(btn) {
    if (btn.getAttribute('aria-disabled') === 'true') return;
    switch (btn.dataset.action) {
      case 'open-pack':
        packId = btn.dataset.id;
        onlyWrong = false;
        ctx.pushLevel('pack');
        window.scrollTo({ top: 0 });
        ctx.render();
        break;
      case 'filter':
        onlyWrong = btn.dataset.v === 'wrong';
        ctx.render();
        break;
      case 'start': {
        const kind = btn.dataset.scope;
        const scope = kind === 'set' ? { kind, name: btn.dataset.id } : kind === 'area' ? { kind, id: btn.dataset.id } : { kind: 'all' };
        ctx.startQuiz({ packId, scope, onlyWrong });
        break;
      }
      case 'import-sample':
        await importSample();
        break;
      default:
        break;
    }
  }

  async function importSample() {
    let text;
    try {
      const res = await fetch('./samples/sample-pack.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(String(res.status));
      text = await res.text();
    } catch {
      text = null;
    }
    if (text == null) {
      toast('サンプルを読み込めませんでした。電波のあるところで開き直してください');
      return;
    }
    if (await ctx.importPackText(text)) ctx.render();
  }

  return {
    screen,
    onAction,
    /** 一覧に戻る（スマホの「戻る」） */
    closePack() {
      packId = null;
      onlyWrong = false;
    },
    /** 上のバーの「戻る」 */
    back() {
      ctx.popLevel('pack', () => {
        packId = null;
        onlyWrong = false;
      });
    },
  };
}
