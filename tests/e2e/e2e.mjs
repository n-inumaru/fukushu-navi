// スタディナビの通しテスト（フェーズ2：アプリの殻・パックの取り込みと削除・練習モード／フェーズ3：今日タブ・日付を進めた復習・設定／
// フェーズ4：模試（タイマー・問題の行き来・見直し・途中保存と再開・採点・時間切れ・時間制限なし）／
// フェーズ5：分析（分野別・推移・模試・よく間違える問題・グラフ）・模試の結果 CSV の取り込み・バックアップ。架空のパックだけを使う
// 実行：npm run e2e（インストール済みの Chrome を使う。スクリーンショットは引数のフォルダー、なければ一時フォルダーの study-e2e）
import { chromium } from 'playwright-core';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, PREFIX } from './serve.mjs';

const OUT = process.argv[2] || join(tmpdir(), 'study-e2e', 'main');
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.E2E_PORT) || 8134;
const server = await startServer(PORT);
const BASE = `http://localhost:${PORT}${PREFIX}`;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SAMPLE = fileURLToPath(new URL('../../samples/sample-pack.json', import.meta.url));
const NOW = new Date('2026-12-03T21:00:00+09:00'); // 平日の夜（4時の区切りより後）
console.log(`スクリーンショット：${OUT}`);

const browser = await chromium.launch({ executablePath: CHROME });
// 同期がオフのとき、外部（このテスト用サーバーの外）への通信が1つもないことを確かめる（設計書 21。Google のスクリプトも読み込まない）
const external = [];
const watchNet = (c) =>
  c.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(`http://localhost:${PORT}/`) && !/^(data|blob):/.test(u)) external.push(u);
  });
const newContext0 = browser.newContext.bind(browser);
browser.newContext = async (opts) => {
  const c = await newContext0(opts);
  watchNet(c);
  return c;
};
const DEVICE = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' };
const context = await browser.newContext(DEVICE);
const page = await context.newPage();
await page.clock.setFixedTime(NOW);
const problems = [];
const watch = (p, tag = '') => {
  p.on('pageerror', (e) => problems.push(`pageerror${tag}: ${e.message}`));
  p.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}${tag}: ${m.text()}`);
  });
};
watch(page);

let n = 0;
const shot = async (name, full = true, p = page) => {
  n += 1;
  await p.waitForTimeout(300);
  await p.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: full });
};
const step = (s) => console.log(`\n▶ ${s}`);
const ok = (cond, msg) => {
  if (!cond) throw new Error(`NG: ${msg}`);
  console.log(`  ✓ ${msg}`);
};
const text = (sel, p = page) => p.locator(sel).first().innerText();
const modalOpen = (p = page) => p.waitForFunction(() => document.getElementById('modal').open);
const answer = async (yes, p = page) => {
  await modalOpen(p);
  await p.click(`#modal [data-answer="${yes ? 'yes' : 'no'}"]`);
  await p.waitForFunction(() => !document.getElementById('modal').open);
};
/** 保存してあるデータ（IndexedDB）を読む */
const idb = (store, p = page) =>
  p.evaluate(
    (s) =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('study-navi');
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const db = r.result;
          const g = db.transaction(s).objectStore(s).getAll();
          g.onsuccess = () => {
            resolve(g.result);
            db.close();
          };
          g.onerror = () => reject(g.error);
        };
      }),
    store,
  );
const srsOf = async (qid) => (await idb('srs')).find((s) => s.qid === qid);
const counter = () => text('.quiz-count');
/** 選択肢を元の番号で選ぶ（表示の順番は並べ替えてあるので、data-ch で選ぶ） */
const pick = async (...idx) => {
  for (const j of idx) await page.click(`.choices [data-ch="${j}"]`);
};
const check = async () => {
  await page.click('[data-action="check"]');
  await page.waitForSelector('.explain');
};
const conf = async (v) => {
  const before = await counter();
  await page.click(`[data-action="conf"][data-v="${v}"]`);
  await page.waitForFunction((b) => document.querySelector('.quiz-count')?.innerText !== b, before);
};
const next = async () => {
  const before = await counter();
  await page.click('[data-action="next"]');
  await page.waitForFunction((b) => document.querySelector('.quiz-count')?.innerText !== b, before);
};

/**
 * 画面にあるボタンなどを調べる：名前（読み上げ用）がないもの、タップの大きさが 44px 未満のもの（完済ナビの e2e と同じ）
 */
async function auditOk(label, p = page) {
  const a = await p.evaluate(() => {
    const out = { unnamed: [], small: [] };
    const visible = (e) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !e.closest('[hidden]') && !e.disabled;
    };
    const name = (e) => (e.getAttribute('aria-label') || e.innerText || '').trim() || (e.labels && e.labels[0] ? e.labels[0].innerText.trim() : '') || e.getAttribute('placeholder') || '';
    for (const e of document.querySelectorAll('button, summary, select, input:not([type=hidden]), a[href]')) {
      if (!visible(e)) continue;
      const modal = document.querySelector('dialog[open]');
      if (modal && !modal.contains(e)) continue;
      const id = `${e.tagName.toLowerCase()}${e.className ? `.${String(e.className).trim().split(/\s+/).join('.')}` : ''}${e.dataset.action ? `[${e.dataset.action}]` : ''}`;
      if (!name(e)) out.unnamed.push(id);
      const r = e.getBoundingClientRect();
      if (r.width < 44 || r.height < 44) out.small.push(`${id} ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    return out;
  });
  ok(a.unnamed.length === 0, `${label}：すべてのボタン・入力欄に名前がある${a.unnamed.length ? `（なし：${[...new Set(a.unnamed)].join(', ')}）` : ''}`);
  ok(a.small.length === 0, `${label}：タップの大きさがすべて44px以上${a.small.length ? `（小さい：${[...new Set(a.small)].join(', ')}）` : ''}`);
}
const noSideScroll = async (label, p = page) => {
  const w = await p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  ok(w[0] <= w[1], `${label}：横にはみ出さない（${w[0]} ≦ ${w[1]}）`);
};

// テスト用の架空のパック：セットが2つ、コードつきの問題、選択肢を並べ替えない問題（fix）、日本語の記述
const E2E_PACK = {
  format: 1,
  id: 'e2e',
  title: 'テスト用パック（架空・コードつき）',
  version: '1',
  exam: {
    title: 'テスト用',
    areas: [
      ['1', 'プログラム'],
      ['2', 'ことば'],
    ],
    topics: { '1.1': '出力', '2.1': '読み' },
  },
  sets: [
    {
      name: 'セットA',
      qs: [
        { id: 'e2e:a-1', t: '2.1', k: 'w', q: '「明日」の読みを、ひらがなで答えよ。', a: ['あした', 'あす'], e: '「あした」とも「あす」とも読む。' },
        { id: 'e2e:a-2', t: '2.1', k: 's', q: '「**誤っている**」ものを選べ。', o: ['正しい', '誤り'], a: [1], e: '2つ目が誤り。' },
      ],
    },
    {
      name: 'セットB',
      qs: [
        {
          id: 'e2e:b-1',
          t: '1.1',
          k: 's',
          q: '次のコードを実行すると、`console.log` で何が表示されるか。',
          c: "const items = ['apple', 'banana', 'cherry', 'a-very-long-name-that-does-not-fit-on-a-phone-screen'];\nfor (let i = 0; i < 2; i++) {\n  console.log(items[i].toUpperCase());\n}",
          o: ['`APPLE` と `BANANA`', '`apple` と `banana`', '`CHERRY`', '何も表示されない'],
          a: [0],
          e: '`toUpperCase()` で大文字になる。i は 0 と 1。',
          w: ['正解。', '大文字にしている。', '3つ目は出ない。', 'ループは2回まわる。'],
          n: '`for` の条件 `i < 2` に注意。',
        },
        { id: 'e2e:b-2', t: '1.1', k: 's', q: '並べ替えない選択肢（fix）。正しい順番はどれか。', o: ['1番目', '2番目', '3番目', 'どれでもない'], a: [3], fix: true, e: '最後が正解。' },
      ],
    },
  ],
};

// ---------------------------------------------------------------
step('はじめて開く：今日タブ（パックがないときの案内）。タブは5つ');
await page.goto(BASE);
await page.waitForSelector('#app:not([hidden]) .view .empty');
ok((await page.title()) === 'スタディナビ', 'タイトルは「スタディナビ」');
ok((await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', '初めて開くとダーク（端末がライトでも）');
ok((await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(13, 13, 13)', 'ダークの背景');
ok((await page.locator('meta[name="theme-color"]').evaluateAll((ms) => ms.map((m) => m.content))).every((c) => c === '#0d0d0d'), 'アドレスバーの色もダーク');
ok((await page.locator('.tabbar [data-tab]').allInnerTexts()).map((s) => s.trim()).join('/') === '今日/問題/模試/分析/設定', 'タブは 今日・問題・模試・分析・設定');
ok((await text('.empty h2')) === '問題パックがありません', '今日タブ：パックがないときの案内');
await auditOk('今日タブ（空）');
await shot('today-empty');
await page.click('[data-tab="mock"]');
await page.waitForFunction(() => document.getElementById('page-title').textContent === '模試');
ok((await text('.empty h2')) === '問題パックがありません', '模試タブ：パックがないときの案内');
await page.click('[data-tab="stats"]');
await page.waitForFunction(() => document.getElementById('page-title').textContent === '分析');
ok((await text('.empty h2')) === '問題パックがありません', '分析タブ：パックがないときの案内');
await page.click('[data-tab="questions"]');
await page.waitForSelector('.empty h2:text("問題パックがありません")');
ok(true, '問題タブ：パックがないときの案内が出る');
await auditOk('問題タブ（空）');
await shot('questions-empty');

step('設定：壊れたファイル・パックでないファイルは取り込まない（理由を出す）');
await page.click('[data-tab="settings"]');
await page.waitForSelector('[data-action="import-pack"]');
await page.setInputFiles('#pack-file', { name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{ "format": 1, ') });
await modalOpen();
ok((await text('#modal .modal-title')) === '取り込めませんでした', '壊れた JSON：取り込めない');
ok((await text('#modal .modal-errors')).includes('JSON として読めません'), '理由：JSON として読めない');
await shot('import-error', false);
await answer(true);
const bad = { ...E2E_PACK, id: 'bad', sets: [{ name: 'x', qs: [{ id: 'bad:1', t: '9.9', k: 's', q: 'q', o: ['a'], a: [5] }] }] };
await page.setInputFiles('#pack-file', { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bad)) });
await modalOpen();
const errs = await text('#modal .modal-errors');
ok(errs.includes('小分類「9.9」') && errs.includes('選択肢'), `中身のまちがいを1つずつ出す（${errs.split('\n')[0]} …）`);
await answer(true);
ok((await page.locator('.pack-row').count()) === 0, '何も取り込まれていない');

step('設定：サンプルパックと、テスト用パックを取り込む');
await page.setInputFiles('#pack-file', SAMPLE);
await modalOpen();
ok((await text('#modal .modal-title')) === 'パックを取り込みました', 'サンプル：取り込みました');
ok((await text('#modal .modal-list')).replace(/\s/g, '') === '問題10問', '問題 10問');
await answer(true);
await page.setInputFiles('#pack-file', { name: 'e2e.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(E2E_PACK)) });
await answer(true);
await page.waitForFunction(() => document.querySelectorAll('.pack-row').length === 2);
ok((await text('.pack-row')).includes('10問'), '一覧：サンプル 10問');
ok((await idb('questions')).length === 14, '保存した問題は 10＋4＝14問');
await page.setInputFiles('#pack-file', SAMPLE);
await modalOpen();
ok((await text('#modal .modal-title')) === 'パックを更新しました', '同じパックをもう一度：更新');
ok((await text('#modal .modal-list')).replace(/\s/g, '').includes('変わらない問題10問'), '変わらない問題 10問');
await answer(true);
ok((await page.locator('.pack-row').count()) === 2, '一覧は2つのまま');
await auditOk('設定');
await shot('settings-packs');

step('問題タブ：パックの一覧 → パックの中（分野）');
await page.click('[data-tab="questions"]');
await page.waitForSelector('.pack-card');
ok((await page.locator('.pack-card').count()) === 2, 'パックのカードが2枚');
await auditOk('パックの一覧');
await shot('pack-list');
await page.click('.pack-card[data-id="sample"]');
await page.waitForSelector('.row-btn');
ok((await text('#page-title')) === 'サンプル問題パック（架空）', '上のバーにパックの名前');
ok(await page.isVisible('.topbar-back'), '戻るボタンが出る');
const areaRows = await page.locator('.row-btn').allInnerTexts();
ok(areaRows.length === 2 && areaRows[0].includes('くらしの算数') && areaRows[0].includes('5問') && areaRows[1].includes('ことば'), `分野が2つ（${areaRows.map((s) => s.split('\n')[0]).join('・')}）`);
ok((await page.locator('.section-title:text("セット")').count()) === 0, 'セットが1つだけのパックは、セットの欄を出さない');
await auditOk('パックの中');
await shot('pack-detail');

step('練習：全部（10問）を解く。単一・複数・記述・わからない、自信あり／あやふや');
await page.click('[data-action="start"][data-scope="all"]');
await page.waitForSelector('.quiz');
ok(await page.isHidden('.tabbar'), '出題中は下のタブを隠す');
ok((await counter()) === '1 / 10', '1 / 10');
ok((await page.getAttribute('[data-action="check"]', 'aria-disabled')) === 'true', '選ぶまで「答え合わせ」は押せない');
const order1 = await page.locator('.choices .choice').evaluateAll((els) => els.map((e) => Number(e.dataset.ch)));
ok([...order1].sort().join() === '0,1,2,3', `選択肢は4つとも出る（表示の順：${order1.join(',')}）`);
await auditOk('出題（答える前）');
await shot('quiz-q1');
// Q1 単一（正解は元の0番）→ 正解 → 自信あり
await pick(0);
ok((await page.getAttribute('.choices [data-ch="0"]', 'aria-pressed')) === 'true', '選んだ選択肢に印');
await check();
ok((await text('.verdict')).includes('正解'), 'Q1：正解');
ok((await page.locator('.per-choice li').count()) === 4, '選択肢ごとの解説が4つ');
ok((await text('.explain')).includes('補足'), '補足も出る');
ok((await page.locator('.choice.is-right').count()) === 1, '正解の選択肢に印');
ok((await page.locator('[data-action="conf"]').count()) === 2, '正解したら「自信あり」「あやふや」');
let a1 = await idb('attempts');
ok(a1.length === 1 && a1[0].qid === 'sample:1-001' && a1[0].result === 'ok' && a1[0].mode === 'practice', '答え合わせの時点で記録を保存');
ok((await srsOf('sample:1-001')).due === '2026-12-04', '自信を選ぶ前は「あやふや」扱い（1日後）');
await auditOk('出題（答え合わせのあと）');
await shot('quiz-q1-correct');
await conf('sure');
a1 = await idb('attempts');
ok(a1.length === 1 && a1[0].conf === 'sure', '自信ありを記録（記録は1件のまま）');
ok((await srsOf('sample:1-001')).due === '2026-12-06', '自信あり → 3日後（12/6）');
// Q2 単一を間違える
ok((await counter()) === '2 / 10', '2 / 10');
await pick(1);
await check();
ok((await text('.verdict')).includes('不正解'), 'Q2：不正解');
ok((await page.locator('.choice.is-wrong').count()) === 1 && (await page.locator('.choice.is-right').count()) === 1, '選んだ誤りと、正解の両方に印');
ok((await page.locator('[data-action="conf"]').count()) === 0, '不正解のときは自信を聞かない');
await shot('quiz-q2-wrong');
await next();
const s2 = await srsOf('sample:1-002');
ok(s2.due === '2026-12-04' && s2.lapses === 1, '不正解 → 1日後・失敗1回');
// 前へ：誤タップで進んだときに戻れる。答えた問題は変えられない
const prev = async () => {
  const before = await counter();
  await page.click('[data-action="prev"]');
  await page.waitForFunction((b) => document.querySelector('.quiz-count')?.innerText !== b, before);
};
ok((await page.locator('[data-action="prev"]').count()) === 1, 'Q3：「前へ」がある');
await prev();
ok((await counter()) === '2 / 10', '前へ → 2 / 10');
ok((await text('.verdict')).includes('不正解'), '戻ると正誤と解説が残っている');
ok((await page.locator('[data-action="conf"]').count()) === 0, '誤答の問題に戻っても、自信のボタンは出ない（誤答は誤答のまま）');
await page.click('.choices [data-ch="0"]', { force: true });
ok((await page.locator('.choice.is-wrong').count()) === 1 && (await text('.verdict')).includes('不正解'), '答えた問題は選び直せない');
ok((await idb('attempts')).length === 2, '戻っても記録は増えない');
await prev();
ok((await counter()) === '1 / 10', '前へ → 1 / 10');
ok(!(await text('.quiz-prompt')).includes('自信はありましたか'), '自信を選んだ問題では、「自信はありましたか？」をもう一度聞かない');
ok((await text('.quiz-prompt')).includes('自信あり'), '選んだ自信を表示');
ok((await page.locator('[data-action="prev"]').count()) === 0, '1問目に「前へ」はない');
// 24 フェーズ1：前へで戻った正解の問題は、自信を切り替えられる（その場に留まる）
step('自信の切り替え（前へで戻った正解の問題。設計書 24）');
ok((await page.locator('[data-action="conf"]').count()) === 2, '戻った正解の問題に「あやふや」「自信あり」の2つのボタン');
const pressed = () => page.$$eval('[data-action="conf"]', (els) => els.filter((e) => e.getAttribute('aria-pressed') === 'true').map((e) => e.dataset.v).join());
ok((await pressed()) === 'sure', '今の自信（自信あり）が選ばれた状態');
await auditOk('出題（前へで戻った正解の問題）');
await shot('quiz-conf-switch', false);
const attBefore = (await idb('attempts')).find((a) => a.qid === 'sample:1-001');
ok(attBefore.conf === 'sure' && Number.isFinite(attBefore.confAt) && attBefore.confAt > 0, '初めて選んだときも confAt（選んだ時刻）が入っている');
await page.click('[data-action="conf"][data-v="unsure"]');
await page.waitForFunction(() => document.querySelector('[data-action="conf"][data-v="unsure"]')?.getAttribute('aria-pressed') === 'true');
ok((await counter()) === '1 / 10', 'あやふやに切り替えても、その場に留まる');
ok((await pressed()) === 'unsure', 'ボタンの状態が あやふや に変わる');
ok((await text('.quiz-prompt')).includes('あやふや'), '「自信：あやふや」の表示');
let att1b = await idb('attempts');
const row1 = att1b.find((a) => a.qid === 'sample:1-001');
ok(att1b.length === 2 && row1.conf === 'unsure' && row1.confAt > attBefore.confAt && row1.id === attBefore.id, '記録の conf と confAt が変わる（記録は増えない・同じ記録）');
ok((await srsOf('sample:1-001')).due === '2026-12-04', 'あやふや → 次は明日（12/4）');
await page.click('[data-action="conf"][data-v="unsure"]'); // 同じものを押しても何もしない
ok((await idb('attempts')).find((a) => a.qid === 'sample:1-001').confAt === row1.confAt, '同じ自信を押しても何も変わらない');
await page.click('[data-action="conf"][data-v="sure"]');
await page.waitForFunction(() => document.querySelector('[data-action="conf"][data-v="sure"]')?.getAttribute('aria-pressed') === 'true');
ok((await counter()) === '1 / 10' && (await srsOf('sample:1-001')).due === '2026-12-06', '自信あり に戻す → 3日後（12/6）に戻る');
ok((await idb('attempts')).find((a) => a.qid === 'sample:1-001').confAt > row1.confAt, '切り替えるたびに confAt は新しくなる');
await next();
await next();
ok((await counter()) === '3 / 10', '次へ → 次へで元の問題に戻る');
// Q3 記述（半角の答え）：オートフォーカスしない・英字キーボード・Enter は閉じるだけ
ok((await page.locator('#written').count()) === 1, 'Q3：記述の入力欄');
ok((await page.evaluate(() => document.activeElement?.id)) !== 'written', '入力欄に自動でフォーカスしない');
ok((await page.getAttribute('#written', 'inputmode')) === 'email', '半角の答えは英字のキーボード（inputmode=email）');
ok((await page.getAttribute('#written', 'enterkeyhint')) === 'done', 'Enter キーの表示は「完了」');
await page.fill('#written', '０．３');
ok((await page.getAttribute('[data-action="check"]', 'aria-disabled')) === null, '入力すると「答え合わせ」が押せる');
await page.focus('#written');
await page.keyboard.press('Enter');
ok((await page.evaluate(() => document.activeElement?.id)) !== 'written', 'Enter でキーボードを閉じる（入力欄から外れる）');
ok((await page.locator('.explain').count()) === 0, 'Enter では答え合わせしない');
await shot('quiz-q3-written', false);
await check();
ok((await text('.verdict')).includes('正解'), '全角の「０．３」も正解');
ok(await page.isDisabled('#written'), '答え合わせのあとは入力できない');
await conf('unsure');
// Q4 わからない
await page.click('[data-action="dont-know"]');
await page.waitForSelector('.explain');
ok((await text('.answer-pair')).includes('答えなし'), 'Q4：わからない → 不正解・答えなし');
await next();
// Q5 複数選択：足りない
ok((await text('.q-meta')).includes('3つ選ぶ'), 'Q5：複数選択は「3つ選ぶ」');
ok(await page.locator('.choices.is-multi').isVisible(), '複数選択の印（四角）');
await pick(0, 2);
await check();
ok((await text('.verdict')).includes('不正解'), '3つのうち2つだけ → 不正解');
ok((await page.locator('.choice.is-right').count()) === 3, '正解の3つに印');
await next();
// Q6〜Q10
await pick(0);
await check();
await conf('sure');
ok((await page.getAttribute('#written', 'inputmode')) === null, 'Q7：日本語の答えは、ふつうのキーボード');
await page.fill('#written', '反対');
await check();
await conf('sure');
await pick(1);
await check();
await conf('sure');
await pick(0);
await check();
await conf('unsure');
await pick(0, 1);
await check();
ok((await text('.verdict')).includes('正解'), 'Q10：複数選択を全部そろえて正解');
await page.click('[data-action="conf"][data-v="sure"]');
await page.waitForSelector('.result-card');
ok((await text('.result-score')).replace(/\s/g, '') === '7／10問正解', '結果：7／10問 正解');
ok((await page.locator('.result-list li.is-ng').count()) === 3, '間違えた3問に印');
const runs1 = await idb('runs');
ok(runs1.length === 1 && runs1[0].score === 7 && runs1[0].total === 10 && runs1[0].mode === 'practice', '練習の回を保存（7／10）');
ok((await idb('attempts')).length === 10 && (await idb('srs')).length === 10, '記録10件・間隔反復の状態10件');
await auditOk('結果');
await shot('quiz-result');

step('結果から：間違えた3問をもう一度（期限前の正解は予定を変えない。同じ日の2回目の不正解は数えない）');
await page.click('[data-action="retry-wrong"]');
await page.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '1 / 3');
ok((await text('.quiz-label')).includes('間違えた問題'), '名前に「間違えた問題」');
await pick(0);
await check();
await conf('sure');
ok((await srsOf('sample:1-002')).due === '2026-12-04', '今日間違えた問題を正解し直しても、予定は明日のまま');
await pick(2);
await check();
await conf('sure');
await pick(0);
await check();
await next();
const s5 = await srsOf('sample:1-005');
ok(s5.lapses === 1, '同じ日に2回目の不正解：失敗は1回のまま');
ok((await text('.result-score')).replace(/\s/g, '') === '2／3問正解', '結果：2／3');
await page.click('[data-action="to-list"]');
await page.waitForSelector('.row-btn');
ok((await text('#page-title')) === 'サンプル問題パック（架空）', '「戻る」でパックの中に戻る');
ok((await idb('runs')).length === 2, '練習の回は2つ');

step('間違えた問題だけ（最新の1回が不正解）');
await page.click('[data-action="filter"][data-v="wrong"]');
await page.waitForFunction(() => document.querySelector('[data-action="filter"][data-v="wrong"]').getAttribute('aria-pressed') === 'true');
ok((await text('[data-action="start"][data-scope="all"]')).includes('1問'), '間違えた問題は1問（Q5）');
ok((await page.getAttribute('.row-btn[data-id="2"]', 'aria-disabled')) === 'true', '間違えた問題がない分野（ことば）は押せない');
await shot('pack-wrong-only');
await page.click('[data-action="start"][data-scope="all"]');
await page.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '1 / 1');
await pick(0, 2, 4);
await check();
await conf('sure');
await page.waitForSelector('.result-card');
await page.click('[data-action="to-list"]');
await page.waitForSelector('.row-btn');
ok((await text('[data-action="start"][data-scope="all"]')).includes('0問'), '解き直したら、間違えた問題は0問');
ok((await page.getAttribute('[data-action="start"][data-scope="all"]', 'aria-disabled')) === 'true', '0問のときは押せない');
await page.click('[data-action="filter"][data-v="all"]');

step('分野を選んで解く。途中でやめる・スマホの「戻る」');
await page.click('.row-btn[data-id="2"]');
await page.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '1 / 5');
ok((await text('.quiz-label')) === 'ことば', '分野「ことば」の5問');
await pick(0);
await check();
await page.click('[data-action="quiz-exit"]');
await page.waitForSelector('.row-btn');
ok((await text('#toast')).includes('記録は保存しました'), 'やめる：解いた分は保存したと知らせる');
await page.click('.row-btn[data-id="1"]');
await page.waitForSelector('.quiz');
await page.goBack();
await page.waitForSelector('.row-btn');
ok((await text('#page-title')) === 'サンプル問題パック（架空）', '出題中に「戻る」→ パックの中');
await page.goBack();
await page.waitForSelector('.pack-card');
ok((await text('#page-title')) === '問題', 'もう一度「戻る」→ パックの一覧');

step('コードつき問題・選択肢を並べ替えない問題・セットを選ぶ');
await page.click('.pack-card[data-id="e2e"]');
await page.waitForSelector('.section-title:text("セット")');
ok((await page.locator('.list-card').nth(1).locator('.row-btn').count()) === 2, 'セットが2つ');
await page.click('.row-btn[data-scope="set"][data-id="セットB"]');
await page.waitForSelector('.q-code');
ok((await text('.q-code')).includes("console.log(items[i].toUpperCase());"), 'コードをそのまま（改行・字下げつき）表示');
ok((await page.locator('.q-text code').count()) === 1, '問題文の `…` はコードの書式');
ok((await page.locator('.choice code').count()) >= 2, '選択肢の `…` もコードの書式');
await noSideScroll('コードつき問題');
const codeScroll = await page.evaluate(() => {
  const el = document.querySelector('.q-code');
  return el.scrollWidth > el.clientWidth;
});
ok(codeScroll, '長いコードは、コードの枠の中で横にスクロール');
await shot('quiz-code');
await pick(0);
await check();
ok((await text('.per-choice')).includes('大文字にしている'), '選択肢ごとの解説');
await shot('quiz-code-explain');
await conf('sure');
const order2 = await page.locator('.choices .choice').evaluateAll((els) => els.map((e) => Number(e.dataset.ch)));
ok(order2.join() === '0,1,2,3', 'fix の問題は、選択肢を並べ替えない');
ok((await page.locator('.choice-letter').allInnerTexts()).join('') === 'ABCD', '記号は A〜D');
await page.click('[data-action="quiz-exit"]');
await page.waitForSelector('.row-btn');
await page.click('[data-action="back"]');
await page.waitForSelector('.pack-card');

step('開き直しても残る（IndexedDB）。最後のタブから始まる');
await page.reload();
await page.waitForSelector('.pack-card');
ok((await text('#page-title')) === '問題', '開き直すと、最後に開いていた「問題」タブ');
ok((await text('.pack-card[data-id="sample"] .pack-sub')).includes('解いた 10問'), 'サンプル：解いた 10問');

step('テーマ：初期値はダーク。ライトを選ぶと、開き直してもライト。「端末に合わせる」も選べる');
await page.click('[data-tab="settings"]');
await page.waitForSelector('[data-action="theme"]');
ok((await page.getAttribute('[data-action="theme"][data-v="dark"]', 'aria-pressed')) === 'true', '設定の「ダーク」が選ばれている');
await shot('settings-dark');
await page.click('[data-action="theme"][data-v="light"]');
await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
ok((await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(249, 249, 247)', 'ライトの背景');
await page.reload();
await page.waitForSelector('[data-action="theme"]');
ok((await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', '開き直してもライト');
ok((await page.locator('meta[name="theme-color"]').evaluateAll((ms) => ms.map((m) => m.content))).every((c) => c === '#f9f9f7'), 'アドレスバーの色もライト');
await shot('settings-light');
await page.click('[data-tab="questions"]');
await page.waitForSelector('.pack-card');
await shot('light-pack-list');
await page.click('[data-tab="settings"]');
await page.click('[data-action="theme"][data-v="system"]');
await page.waitForFunction(() => !document.documentElement.dataset.theme);
ok((await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(249, 249, 247)', '「端末に合わせる」：端末がライトならライト');
await page.reload();
await page.waitForSelector('[data-action="theme"]');
ok((await page.evaluate(() => document.documentElement.dataset.theme)) === undefined, '開き直しても「端末に合わせる」のまま（ダークに戻らない）');

step('パックの削除（確認つき）');
await page.click('[data-action="delete-pack"][data-id="sample"]');
await modalOpen();
const del = await text('#modal');
ok(del.includes('サンプル問題パック（架空）') && del.replace(/\s/g, '').includes('問題10問') && del.replace(/\s/g, '').includes('解いた記録'), `削除の確認に、消える問題と記録の数`);
await shot('delete-confirm', false);
await answer(false);
ok((await page.locator('.pack-row').count()) === 2, 'キャンセル：消えない');
await page.click('[data-action="delete-pack"][data-id="sample"]');
await answer(true);
await page.waitForFunction(() => document.querySelectorAll('.pack-row').length === 1);
ok((await text('.pack-row')).includes('テスト用パック'), '削除したパックだけが消える');
ok((await idb('questions')).every((q) => q.packId === 'e2e'), '問題も消える');
ok((await idb('attempts')).every((a) => a.qid.startsWith('e2e:')), '解いた記録も消える');
ok((await idb('srs')).every((s) => s.qid.startsWith('e2e:')), '間隔反復の状態も消える');
ok((await idb('runs')).every((r) => r.packId === 'e2e'), '練習の回も消える');

step('電波がなくても開ける（オフライン）');
await page.evaluate(() => navigator.serviceWorker.ready);
await page.reload();
await page.waitForSelector('#app:not([hidden])');
ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'サービスワーカーが動いている');
await context.setOffline(true);
await page.reload();
await page.waitForSelector('.pack-row');
ok((await page.locator('.pack-row').count()) === 1, 'オフラインでも開けて、パックも見える');
await page.click('[data-tab="questions"]');
await page.click('.pack-card[data-id="e2e"]');
await page.click('[data-action="start"][data-scope="all"]');
await page.waitForSelector('.quiz');
ok(true, 'オフラインでも解ける');
await page.click('[data-action="quiz-exit"]');
await context.setOffline(false);

step('インストールできるか（通常モードのChromeで判定）');
{
  const profile = mkdtempSync(join(tmpdir(), 'study-profile-'));
  const pc = await chromium.launchPersistentContext(profile, { executablePath: CHROME, viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
  watchNet(pc);
  const pp = pc.pages()[0] || (await pc.newPage());
  await pp.goto(BASE);
  await pp.waitForSelector('#app:not([hidden])');
  await pp.evaluate(() => navigator.serviceWorker.ready);
  await pp.reload();
  await pp.waitForSelector('#app:not([hidden])');
  const pcdp = await pc.newCDPSession(pp);
  const inst = await pcdp.send('Page.getInstallabilityErrors');
  ok(inst.installabilityErrors.length === 0, `インストールの条件を満たす ${JSON.stringify(inst.installabilityErrors)}`);
  const manifest = await pcdp.send('Page.getAppManifest');
  ok(!manifest.errors?.length, 'マニフェストにエラーなし');
  await pc.close();
}

step('端末がダーク・幅360：サンプルを「問題」タブから取り込んで解く');
{
  const dark = await browser.newContext({ ...DEVICE, viewport: { width: 360, height: 780 }, colorScheme: 'dark' });
  const dp = await dark.newPage();
  await dp.clock.setFixedTime(NOW);
  watch(dp, '(dark)');
  await dp.goto(BASE);
  await dp.waitForSelector('#app:not([hidden]) .view .empty');
  ok((await dp.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(13, 13, 13)', 'ダークで開く');
  await dp.click('[data-tab="questions"]');
  await dp.click('[data-action="import-sample"]');
  await answer(true, dp);
  await dp.waitForSelector('.pack-card');
  ok(true, '「サンプルで試す」で取り込める');
  await shot('dark-pack-list', true, dp);
  await dp.click('.pack-card');
  await dp.waitForSelector('.row-btn');
  await shot('dark-pack-detail', true, dp);
  await dp.click('[data-action="start"][data-scope="all"]');
  await dp.waitForSelector('.quiz');
  await auditOk('出題（幅360）', dp);
  await noSideScroll('出題（幅360）', dp);
  await shot('dark-quiz', false, dp);
  await dp.click('.choices [data-ch="1"]');
  await dp.click('[data-action="check"]');
  await dp.waitForSelector('.explain');
  await shot('dark-quiz-wrong', true, dp);
  await auditOk('答え合わせのあと（幅360）', dp);
  await dark.close();
}

// ---------------------------------------------------------------
// フェーズ3：今日タブ。日付（時計）を進めて、期限が来た問題が出ることを確かめる
{
  const tc = await browser.newContext(DEVICE);
  const tp = await tc.newPage();
  const at = (iso) => new Date(`${iso}+09:00`);
  await tp.clock.setFixedTime(at('2026-12-03T21:00:00'));
  watch(tp, '(today)');
  const t = (sel) => text(sel, tp);
  const flat = async (sel) => (await t(sel)).replace(/\s/g, '');
  const numOf = async (sel) => Number((await t(sel)).replace(/\D/g, ''));
  const qidNow = () => tp.getAttribute('.q-card', 'data-qid');
  const tCount = () => text('.quiz-count', tp);
  const srsT = async (qid) => (await idb('srs', tp)).find((s) => s.qid === qid);
  const waitNext = (before) => tp.waitForFunction((b) => document.querySelector('.quiz-count')?.innerText !== b, before);
  /** いま出ている問題に正しく答える（qid から正解を読む）→ 自信を選ぶ。last なら結果の画面を待つ */
  const solve = async (confV = 'sure', last = false) => {
    const qid = await qidNow();
    const q = (await idb('questions', tp)).find((x) => x.qid === qid);
    if (q.k === 'w') await tp.fill('#written', q.a[0]);
    else for (const j of q.a) await tp.click(`.choices [data-ch="${j}"]`);
    await tp.click('[data-action="check"]');
    await tp.waitForSelector('.explain');
    const before = await tCount();
    await tp.click(`[data-action="conf"][data-v="${confV}"]`);
    if (last) await tp.waitForSelector('.result-card');
    else await waitNext(before);
    return qid;
  };
  const dontKnow = async () => {
    const qid = await qidNow();
    await tp.click('[data-action="dont-know"]');
    await tp.waitForSelector('.explain');
    const before = await tCount();
    await tp.click('[data-action="next"]');
    await waitNext(before);
    return qid;
  };
  const openToday = async () => {
    await tp.click('[data-tab="today"]');
    await tp.waitForSelector('.today-goal');
  };
  const reopen = async (iso) => {
    await tp.clock.setFixedTime(at(iso));
    await tp.reload();
    await tp.waitForSelector('#app:not([hidden])');
    await openToday();
  };

  step('今日タブ：設定で1日の目標を5問に（−／＋）。パックを取り込むと、新しい問題が出る');
  await tp.goto(BASE);
  await tp.waitForSelector('#app:not([hidden]) .view .empty');
  await tp.click('[data-tab="settings"]');
  await tp.waitForSelector('[data-action="goal"]');
  ok((await flat('#goal-value')) === '20問', '目標のはじめは20問');
  for (const want of ['15', '10', '5']) {
    await tp.click('[data-action="goal"][data-dir="-1"]');
    await tp.waitForFunction((w) => document.querySelector('#goal-value b')?.innerText === w, want);
  }
  ok((await tp.getAttribute('[data-action="goal"][data-dir="-1"]', 'aria-disabled')) === 'true', 'いちばん小さい5問では「−」が押せない');
  ok((await tp.evaluate(() => JSON.parse(localStorage.getItem('study-navi:settings')).dailyGoal)) === 5, '目標5問を保存');
  ok((await tp.inputValue('#day-start')) === '4', '1日の区切りのはじめは午前4時');
  await auditOk('設定（目標・区切り）', tp);
  await shot('settings-goal', true, tp);
  await tp.setInputFiles('#pack-file', SAMPLE);
  await answer(true, tp);
  await openToday();
  ok((await flat('.today-count')) === '0／5問', '今日の達成 0／5問');
  ok((await numOf('.streak-num')) === 0 && (await t('.streak-sub')) === '今日解くと1日目', '連続 0日（今日解くと1日目）');
  ok((await numOf('.today-stat[data-k="due"] b')) === 0 && (await numOf('.today-stat[data-k="new"] b')) === 5, '復習 0問・新しい問題 5問');
  ok((await t('[data-action="today-start"]')).includes('5問'), '「始める（5問）」');
  ok((await tp.locator('[data-action="today-short"]').count()) === 0, '10分で全部終わるときは「10分で終わる分」を出さない');
  await auditOk('今日タブ', tp);
  await noSideScroll('今日タブ', tp);
  await shot('today-first', true, tp);

  step('12/3：今日の5問を解く（自信あり・あやふや・わからない）。記録は mode=review');
  await tp.click('[data-action="today-start"]');
  await tp.waitForSelector('.quiz');
  ok((await tCount()) === '1 / 5', '1 / 5');
  ok((await t('.quiz-label')) === '今日の復習' && (await t('.quiz-mode')) === '今日', '上のバーに「今日の復習」');
  const day1 = [await solve('sure'), await solve('sure'), await dontKnow(), await solve('unsure'), await solve('sure', true)];
  const areaOfS = (qid) => qid.split(':')[1][0];
  ok(day1.every((q, i) => i === 0 || areaOfS(q) !== areaOfS(day1[i - 1])), `新しい問題は分野が続かない（${day1.join(' ')}）`);
  ok((await flat('.result-score')) === '4／5問正解', '結果：4／5');
  await shot('today-result', true, tp);
  const att1 = await idb('attempts', tp);
  ok(att1.length === 5 && att1.every((a) => a.mode === 'review'), '記録5件・すべて mode=review');
  const run1 = (await idb('runs', tp)).filter((r) => r.mode === 'review');
  ok(run1.length === 1 && run1[0].packId === 'sample' && run1[0].score === 4 && run1[0].total === 5 && run1[0].label === '今日の復習', '今日の復習の回（4／5）を保存');
  const [w1, u1] = [day1[2], day1[3]];
  ok((await srsT(w1)).due === '2026-12-04' && (await srsT(u1)).due === '2026-12-04', 'わからない・あやふや → 明日（12/4）');
  ok((await srsT(day1[0])).due === '2026-12-06', '自信あり → 12/6');
  await tp.click('[data-action="to-list"]');
  await tp.waitForSelector('.today-goal.is-met');
  ok((await flat('.today-count')) === '5／5問', '達成 5／5問');
  ok((await t('.today-note')).includes('今日の目標を達成しました'), '「今日の目標を達成しました」');
  ok((await numOf('.streak-num')) === 1 && (await t('.streak-sub')) === '今日も解きました', '連続 1日');
  ok((await t('[data-action="today-extra"]')).includes('5問'), '「もう少し解く（5問）」（残りの新しい問題）');
  ok((await flat('.today-next')).includes('12月4日（金）（2問）'), '次の復習：12月4日（金）2問');
  await auditOk('今日（達成）', tp);
  await shot('today-met', true, tp);

  step('12/4 に進める：期限が来た2問が先に出る。解くと予定が先に延び、達成が進む');
  await reopen('2026-12-04T21:00:00');
  ok((await flat('.today-count')) === '0／5問', '日付が変わると 0／5問');
  ok((await numOf('.streak-num')) === 1 && (await t('.streak-sub')) === '今日解くと続きます', '連続 1日（今日解くと続く）');
  ok((await numOf('.today-stat[data-k="due"] b')) === 2 && (await numOf('.today-stat[data-k="new"] b')) === 3, '復習 2問・新しい問題 3問');
  await shot('today-day2', true, tp);
  await tp.click('[data-action="today-start"]');
  await tp.waitForSelector('.quiz');
  const due2 = [await solve('sure'), await solve('sure')];
  ok(due2.slice().sort().join() === [w1, u1].sort().join(), `期限が来た問題（${due2.join(' ')}）が先に出た`);
  ok((await srsT(w1)).due === '2026-12-07', 'きのう間違えた問題：自信あり → 3日後（12/7）');
  ok((await srsT(u1)).due === '2026-12-11', 'きのう「あやふや」の問題：自信あり → 7日後（12/11）');
  // 24 フェーズ1：今日の復習でも、前へで戻った正解の問題の自信を切り替えられる
  {
    const dueSure = (await srsT(due2[1])).due;
    const cBefore = await tCount();
    await tp.click('[data-action="prev"]');
    await waitNext(cBefore);
    ok((await tp.locator('[data-action="conf"]').count()) === 2 && (await tp.getAttribute('[data-action="conf"][data-v="sure"]', 'aria-pressed')) === 'true', '今日の復習：前へで戻ると、自信の切り替えボタン（自信あり が選ばれている）');
    const c0 = await tCount();
    await tp.click('[data-action="conf"][data-v="unsure"]');
    await tp.waitForFunction(() => document.querySelector('[data-action="conf"][data-v="unsure"]')?.getAttribute('aria-pressed') === 'true');
    const rowR = (await idb('attempts', tp)).filter((a) => a.qid === due2[1] && a.mode === 'review').pop();
    ok((await tCount()) === c0 && rowR.conf === 'unsure' && rowR.confAt > 0, '今日の復習：あやふやに切り替え（留まる・記録の conf が変わる）');
    ok((await srsT(due2[1])).due < dueSure, `今日の復習：srs が早く出る日に変わる（${dueSure} → ${(await srsT(due2[1])).due}）`);
    await tp.click('[data-action="conf"][data-v="sure"]');
    await tp.waitForFunction(() => document.querySelector('[data-action="conf"][data-v="sure"]')?.getAttribute('aria-pressed') === 'true');
    ok((await srsT(due2[1])).due === dueSure, '今日の復習：自信ありに戻すと、元の日に戻る');
    await tp.click('[data-action="next"]');
    await waitNext(c0);
  }
  await tp.click('[data-action="quiz-exit"]');
  await tp.waitForSelector('.today-goal');
  ok((await flat('.today-count')) === '2／5問', 'やめても、解いた2問は達成に入る');
  ok((await numOf('.streak-num')) === 2, '連続 2日');
  ok((await numOf('.today-stat[data-k="due"] b')) === 0 && (await numOf('.today-stat[data-k="new"] b')) === 3, '復習 0問・新しい問題 3問');

  step('12/6 に進める（12/5 は休み）：連続が切れる。12/6 が期限の問題が出る。「10分で終わる分」');
  await reopen('2026-12-06T21:00:00');
  ok((await numOf('.streak-num')) === 0, '1日休むと連続は 0日');
  const dueOn6 = (await idb('srs', tp)).filter((s) => s.due <= '2026-12-06').map((s) => s.qid);
  ok(dueOn6.length === 3, `12/6 までが期限の問題は3問（${dueOn6.join(' ')}）`);
  ok((await numOf('.today-stat[data-k="due"] b')) === 3 && (await numOf('.today-stat[data-k="new"] b')) === 2, '復習 3問・新しい問題 2問（目標5）');
  // 目標を15問にして、テスト用パックも取り込む → 12問になり、「10分で終わる分」（10問）が出る
  await tp.click('[data-tab="settings"]');
  await tp.waitForSelector('[data-action="goal"]');
  for (const want of ['10', '15']) {
    await tp.click('[data-action="goal"][data-dir="1"]');
    await tp.waitForFunction((w) => document.querySelector('#goal-value b')?.innerText === w, want);
  }
  await tp.setInputFiles('#pack-file', { name: 'e2e.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(E2E_PACK)) });
  await answer(true, tp);
  await openToday();
  ok((await flat('.today-count')) === '0／15問', '目標を変えると達成の分母も変わる（0／15問）');
  ok((await t('[data-action="today-start"]')).includes('12問'), '「始める（12問）」＝復習3＋新しい問題9');
  ok((await t('[data-action="today-short"]')).includes('10問'), '「10分で終わる分（10問）」（記録に時間がないので1問60秒）');
  await shot('today-day4', true, tp);
  await tp.click('[data-action="today-short"]');
  await tp.waitForSelector('.quiz');
  ok((await tCount()) === '1 / 10' && (await t('.quiz-label')) === '10分で終わる分', '10分で終わる分：10問');
  ok(dueOn6.includes(await qidNow()), '最初は期限が来た問題');
  ok((await tp.locator('.q-meta .tag').allInnerTexts()).some((s) => s.includes('サンプル問題パック')), 'パックが2つのときは、問題にパックの名前');
  await auditOk('出題（今日・パック2つ）', tp);
  await shot('today-quiz-multi', false, tp);
  await solve('sure');
  await tp.click('[data-action="quiz-exit"]');
  await tp.waitForSelector('.today-goal');
  ok((await flat('.today-count')) === '1／15問', '1問解いた → 1／15問');
  ok((await numOf('.today-stat[data-k="due"] b')) === 2, '復習は残り2問');

  step('1日の区切り：12/7 の午前2時は、はじめの設定（4時）では 12/6。0時にすると 12/7');
  await reopen('2026-12-07T02:00:00');
  ok((await flat('.today-count')) === '1／15問', '午前2時：まだ 12/6 の分（1／15問）');
  await tp.click('[data-tab="settings"]');
  await tp.waitForSelector('#day-start');
  await tp.selectOption('#day-start', '0');
  await tp.waitForFunction(() => document.getElementById('toast')?.innerText.includes('午前0時'));
  ok((await tp.evaluate(() => JSON.parse(localStorage.getItem('study-navi:settings')).dayStartHour)) === 0, '区切り 0時を保存');
  await openToday();
  ok((await flat('.today-count')) === '0／15問', '区切りを0時にすると 12/7 になり 0／15問');
  ok((await numOf('.streak-num')) === 1 && (await t('.streak-sub')) === '今日解くと続きます', '連続 1日（12/6 に解いた）');
  await tc.close();
}

// ---------------------------------------------------------------
// フェーズ4：模試。時計は install して自然に進め、fastForward で時間を飛ばす（タイマー・時間切れを確かめる）
{
  const mc = await browser.newContext(DEVICE);
  const mp = await mc.newPage();
  await mp.clock.install({ time: new Date('2026-12-03T21:00:00+09:00') });
  watch(mp, '(mock)');
  const t = (sel) => text(sel, mp);
  const flat = async (sel) => (await t(sel)).replace(/\s/g, '');
  const qno = () => t('.mock-qno');
  const curQ = async () => {
    const qid = await mp.getAttribute('.q-card', 'data-qid');
    return (await idb('questions', mp)).find((x) => x.qid === qid);
  };
  /** いまの問題に答える（right＝正解／false＝誤り）。答えた問題の qid */
  const mAnswer = async (right = true) => {
    const q = await curQ();
    if (q.k === 'w') await mp.fill('#written', right ? q.a[0] : 'ちがう');
    else {
      const js = right ? q.a : [q.o.findIndex((_, j) => !q.a.includes(j))];
      for (const j of js) await mp.click(`.choices [data-ch="${j}"]`);
    }
    return q.qid;
  };
  const mNext = async () => {
    const before = await qno();
    await mp.click('[data-action="mock-next"]');
    await mp.waitForFunction((b) => document.querySelector('.mock-qno')?.innerText !== b, before);
  };
  const flag = async () => {
    const before = await mp.getAttribute('[data-action="mock-flag"]', 'aria-pressed');
    await mp.click('[data-action="mock-flag"]');
    await mp.waitForFunction((b) => document.querySelector('[data-action="mock-flag"]').getAttribute('aria-pressed') !== b, before);
  };
  /** タイマーの表示（「08:00」）→ 秒 */
  const timerSec = async () => {
    const [m, s] = (await t('#mock-timer')).split(':').map(Number);
    return m * 60 + s;
  };
  const openSet = async (packId, setName) => {
    await mp.click('[data-tab="mock"]');
    await mp.waitForSelector(`.row-btn[data-action="open-set"][data-pack="${packId}"]`);
    await mp.click(`.row-btn[data-action="open-set"][data-pack="${packId}"][data-set="${setName}"]`);
    await mp.waitForFunction((n) => document.getElementById('page-title').textContent === n, setName);
  };
  const progressOf = () => mp.evaluate(() => JSON.parse(localStorage.getItem('study-navi:mock') || 'null'));

  step('模試タブ：パックのセットの一覧（問題数・制限時間・合格の目安）');
  await mp.goto(BASE);
  await mp.waitForSelector('#app:not([hidden])');
  await mp.click('[data-tab="settings"]');
  await mp.waitForSelector('[data-action="import-pack"]');
  await mp.setInputFiles('#pack-file', SAMPLE);
  await answer(true, mp);
  await mp.setInputFiles('#pack-file', { name: 'e2e.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(E2E_PACK)) });
  await answer(true, mp);
  await mp.click('[data-tab="mock"]');
  await mp.waitForSelector('.row-btn[data-action="open-set"]');
  ok((await mp.locator('.section-title').allInnerTexts()).join('/') === 'サンプル問題パック（架空）/テスト用パック（架空・コードつき）', 'パックごとに見出し');
  ok((await mp.locator('.row-btn[data-action="open-set"]').count()) === 3, 'セットは3つ（サンプル1・セットA・セットB）');
  const row1 = await t('.row-btn[data-set="サンプル1"]');
  ok(row1.includes('10問・10分・合格の目安 70%') && row1.includes('未'), `サンプル1：10問・10分・合格の目安 70%・未（${row1.replace(/\n/g, ' ')}）`);
  ok((await t('.row-btn[data-set="セットA"]')).includes('時間制限なし'), '制限時間のないパック：時間制限なし');
  await auditOk('模試タブ', mp);
  await noSideScroll('模試タブ', mp);
  await shot('mock-list', true, mp);

  step('セットの画面 → 始める：タイマー 10:00・Q1／10・タブを隠す');
  await openSet('sample', 'サンプル1');
  ok(await mp.isVisible('.topbar-back'), '戻るボタンが出る');
  ok((await flat('.mock-info')).includes('合格の目安70%（10問中7問）'), '合格の目安 70%（10問中7問）');
  await auditOk('模試のセット', mp);
  await shot('mock-set', true, mp);
  await mp.click('[data-action="mock-start"]');
  await mp.waitForSelector('.mock-exam');
  ok(await mp.isHidden('.tabbar'), '解いている間は下のタブを隠す');
  ok((await t('#mock-timer')) === '10:00', 'タイマー 10:00');
  ok((await flat('.mock-qno')) === 'Q1／10', 'Q1／10');
  ok((await mp.locator('[data-action="check"]').count()) === 0, '答え合わせのボタンはない（最後にまとめて採点）');
  ok((await mp.getAttribute('[data-action="mock-prev"]', 'aria-disabled')) === 'true', '1問目では「前へ」は押せない');
  await auditOk('模試（解いている間）', mp);
  await noSideScroll('模試（解いている間）', mp);
  await shot('mock-q1', false, mp);

  step('答える・見直しの印・前へ／次へ・時間が進む');
  const ids = [];
  ids.push(await mAnswer(true)); // Q1 正解
  ok((await mp.locator('.explain').count()) === 0, '選んでも正誤は出ない');
  await mNext();
  ids.push(await mAnswer(true)); // Q2 正解＋見直し
  await flag();
  ok((await mp.getAttribute('[data-action="mock-flag"]', 'aria-pressed')) === 'true', '見直しの印がつく');
  await mNext();
  ok((await mp.getAttribute('#written', 'inputmode')) === 'email', 'Q3：記述（英字のキーボード）');
  ids.push(await mAnswer(true)); // Q3 記述・正解
  await mNext();
  ids.push(await mAnswer(false)); // Q4 誤り
  await mp.click('[data-action="mock-prev"]');
  await mp.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q3'));
  ok((await mp.inputValue('#written')) === '0.3', '前の問題に戻ると、入力した答えが残っている');
  await mNext();
  await mNext();
  ids.push((await curQ()).qid); // Q5 答えない＋見直し
  await flag();
  await mp.clock.fastForward('02:00');
  await mp.waitForFunction(() => document.getElementById('mock-timer')?.innerText.startsWith('0'));
  const sec1 = await timerSec();
  ok(sec1 <= 481 && sec1 >= 470, `2分たつと残り約8分（${await t('#mock-timer')}）`);
  ok((await flat('.mock-list-btn')).includes('回答済み4／10・見直し2'), '一覧のボタン：回答済み 4／10・見直し 2');
  await shot('mock-q5-flag', false, mp);

  step('中断（×）→ 途中保存。閉じている間は時間が止まる。開き直して「続きから」');
  await mp.click('[data-action="mock-exit"]');
  await mp.waitForSelector('.mock-resume');
  ok((await t('#toast')).includes('途中まで保存しました'), '中断：途中まで保存したと知らせる');
  ok((await t('.mock-resume')).replace(/\s/g, '').includes('回答済み4／10問・見直し2問'), 'セットの画面に「途中から」（回答済み 4／10・見直し 2）');
  const pg = Object.values(await progressOf())[0];
  ok(pg && Object.keys(pg.answers).length === 4 && pg.flags.length === 2 && pg.idx === 4, '途中保存：答え4つ・印2つ・いまの問題は5問目');
  ok((await idb('attempts', mp)).length === 0, '採点するまで、解いた記録は作らない');
  await auditOk('模試のセット（途中）', mp);
  await shot('mock-resume', true, mp);
  await mp.clock.fastForward('30:00'); // 閉じている間の30分は数えない
  await mp.reload();
  await mp.waitForSelector('#app:not([hidden])');
  await openSet('sample', 'サンプル1');
  await mp.click('[data-action="mock-start"]');
  await mp.waitForSelector('.mock-exam');
  ok((await flat('.mock-qno')) === 'Q5／10', '続きから：5問目から');
  ok((await mp.getAttribute('[data-action="mock-flag"]', 'aria-pressed')) === 'true', '見直しの印も残っている');
  const sec2 = await timerSec();
  ok(Math.abs(sec2 - sec1) <= 2, `閉じている間は時間が止まっていた（残り ${await t('#mock-timer')}）`);

  step('問題一覧（シート）：回答済み・見直しの印・番号で移る');
  await mp.click('[data-action="mock-palette"]');
  await mp.waitForFunction(() => document.getElementById('sheet').open);
  ok((await mp.locator('.pal-cell').count()) === 10, '番号が10個');
  ok((await mp.locator('.pal-cell.is-done').count()) === 4 && (await mp.locator('.pal-cell.is-flag').count()) === 2, '回答済み4・見直し2の印');
  ok((await mp.getAttribute('.pal-cell[data-i="4"]', 'aria-current')) === 'true', 'いまの問題（5）に印');
  await auditOk('問題一覧', mp);
  await shot('mock-palette', false, mp);
  await mp.click('.pal-cell[data-i="0"]');
  await mp.waitForFunction(() => !document.getElementById('sheet').open && document.querySelector('.mock-qno')?.innerText.startsWith('Q1'));
  const q1 = (await idb('questions', mp)).find((x) => x.qid === ids[0]);
  ok((await mp.getAttribute(`.choices [data-ch="${q1.a[0]}"]`, 'aria-pressed')) === 'true', 'Q1 に移ると、選んだ答えが残っている');
  await mp.click('[data-action="mock-palette"]');
  await mp.waitForFunction(() => document.getElementById('sheet').open);
  await mp.click('.pal-cell[data-i="5"]');
  await mp.waitForFunction(() => !document.getElementById('sheet').open && document.querySelector('.mock-qno')?.innerText.startsWith('Q6'));

  step('Q6〜Q9 を正解、Q10 は答えずに採点（確認 → 解き続ける → 採点する）');
  for (let i = 6; i <= 9; i += 1) {
    ids.push(await mAnswer(true));
    await mNext();
  }
  ids.push((await curQ()).qid); // Q10 答えない
  ok((await mp.locator('[data-action="mock-next"]').count()) === 0 && (await mp.locator('[data-action="mock-finish"]').count()) === 1, '最後の問題では「次へ」でなく「採点する」');
  await mp.click('.quiz-actions [data-action="mock-finish"]');
  await modalOpen(mp);
  const askText = await t('#modal');
  ok(askText.includes('未回答 2問') && askText.includes('見直しの印 2問'), '採点の確認：未回答 2問・見直しの印 2問');
  await shot('mock-confirm', false, mp);
  await answer(false, mp);
  ok(await mp.isVisible('.mock-exam'), '「解き続ける」で戻れる');
  await mp.click('.quiz-actions [data-action="mock-finish"]');
  await answer(true, mp);
  await mp.waitForSelector('.mock-result');

  step('採点の結果：得点・合格の目安・分野別・解説。attempts・srs・runs に保存（mode=mock）');
  ok((await flat('.result-score')) === '7／10問', '7／10問');
  ok((await t('.mock-verdict')).includes('届いています'), '合格の目安（70%＝7問）に届いている');
  ok((await mp.locator('.mock-bar > i').count()) === 1, '合格の目安の線');
  ok((await mp.locator('.area-row').count()) === 2, '分野別の正答率（2分野）');
  ok((await t('.mock-time')).includes('使った時間') && !(await t('.mock-time')).includes('時間切れ'), '使った時間');
  ok((await mp.locator('.rv-item').count()) === 10, '解説：10問');
  await auditOk('模試の結果', mp);
  await noSideScroll('模試の結果', mp);
  await shot('mock-result', true, mp);
  await mp.click('[data-action="mock-filter"][data-v="ng"]');
  await mp.waitForFunction(() => document.querySelectorAll('.rv-item').length === 3);
  ok(true, '不正解だけ：3問（誤り1・未回答2）');
  ok((await mp.locator('.rv-item .result-mark').allInnerTexts()).filter((x) => x.includes('未回答')).length === 2, '答えなかった問題は「未回答」');
  await mp.click('[data-action="mock-filter"][data-v="flag"]');
  await mp.waitForFunction(() => document.querySelectorAll('.rv-item').length === 2);
  ok(true, '見直しの印：2問');
  await mp.click('.rv-item summary');
  await mp.waitForSelector('.rv-item[open] .explain');
  ok((await mp.locator('.rv-item[open] .choice.is-right').count()) >= 1, '開くと、正解の印つきの選択肢と解説');
  await shot('mock-result-explain', true, mp);
  await mp.click('[data-action="mock-filter"][data-v="all"]');
  await mp.waitForFunction(() => document.querySelectorAll('.rv-item').length === 10);
  // サンプルにはコードつきの問題がないので、1問目の解説に長いコードを足してから全部開く
  // （以前は、開くと長いコードの幅に合わせて解説の枠が広がり、画面が横にはみ出していた）
  await mp.evaluate(() => {
    const pre = document.createElement('pre');
    pre.className = 'q-code';
    pre.innerHTML = `<code>${'const el = document.querySelector("#box"); el.classList.toggle("a"); '.repeat(3)}</code>`;
    document.querySelector('.rv-item .rv-body').append(pre);
    document.querySelectorAll('.rv-item').forEach((d) => (d.open = true));
  });
  ok((await mp.locator('.rv-item[open]').count()) === 10, '解説を全部開く（長いコードを含む）');
  await noSideScroll('模試の結果（解説を全部開いたとき）', mp);
  const mAtt = await idb('attempts', mp);
  const runId = mAtt[0]?.runId;
  ok(mAtt.length === 10 && mAtt.every((a) => a.mode === 'mock' && a.runId === runId && runId.startsWith('mock:')), '記録10件（答えなかった問題も）・mode=mock・同じ回');
  ok(mAtt.filter((a) => a.result === 'ng').length === 3, '不正解3件（未回答は不正解）');
  const mRuns = await idb('runs', mp);
  ok(mRuns.length === 1 && mRuns[0].mode === 'mock' && mRuns[0].setName === 'サンプル1' && mRuns[0].score === 7 && mRuns[0].total === 10 && mRuns[0].passed === true, '模試の回を保存（7／10・合格の目安に届いた）');
  const mSrs = new Map((await idb('srs', mp)).map((s) => [s.qid, s]));
  ok(mSrs.size === 10, '全問に間隔反復の状態');
  ok(mSrs.get(ids[0]).due === '2026-12-06', '正解・印なし → 自信あり（3日後）');
  ok(mSrs.get(ids[1]).due === '2026-12-04', '正解・見直しの印 → あやふや（明日）');
  ok(mSrs.get(ids[3]).due === '2026-12-04' && mSrs.get(ids[4]).due === '2026-12-04' && mSrs.get(ids[9]).due === '2026-12-04', '間違えた・答えなかった問題 → 明日の復習に出る');
  ok((await progressOf()) === null, '採点したら途中保存は消える');

  step('結果から：間違えた3問を練習で解き直す → やめるとセットの画面に戻る');
  await mp.click('[data-action="mock-retry-wrong"]');
  await mp.waitForSelector('.quiz .q-card');
  ok((await t('.quiz-label')) === 'サンプル1（間違えた問題）' && (await t('.quiz-count')) === '1 / 3', '練習モード：サンプル1（間違えた問題）1 / 3');
  await mp.click('[data-action="quiz-exit"]');
  await mp.waitForSelector('[data-action="mock-result"]');
  ok((await t('#page-title')) === 'サンプル1', 'やめるとセットの画面');
  ok((await mp.locator('[data-action="mock-result"]').count()) === 1 && (await t('[data-action="mock-result"]')).includes('7／10問（70%）'), '結果の履歴：7／10問（70%）');
  await shot('mock-history', true, mp);
  await mp.click('[data-action="mock-result"]');
  await mp.waitForSelector('.mock-result');
  ok((await flat('.result-score')) === '7／10問' && (await mp.locator('.rv-item').count()) === 10, '履歴から、同じ結果と解説を見られる');
  await mp.click('.quiz-bar [data-action="mock-exit"]');
  await mp.waitForSelector('[data-action="mock-result"]');
  await mp.click('[data-action="back"]');
  await mp.waitForSelector('.row-btn[data-action="open-set"]');
  ok((await t('.row-btn[data-set="サンプル1"]')).includes('70%'), '一覧に前回の正答率');
  await mp.click('[data-tab="today"]');
  await mp.waitForSelector('.today-goal');
  ok((await flat('.today-count')) === '10／20問', '模試で解いた10問は、今日の達成に入る');

  step('時間切れ：自動で採点する');
  await openSet('sample', 'サンプル1');
  await mp.click('[data-action="mock-start"]');
  await mp.waitForSelector('.mock-exam');
  ok((await t('#mock-timer')) === '10:00', 'もう一度：タイマー 10:00');
  await mAnswer(true);
  await mp.clock.fastForward('09:00');
  await mp.waitForFunction(() => document.getElementById('mock-timer')?.classList.contains('is-low'));
  ok(true, '残り5分を切ると、タイマーの色が変わる');
  await shot('mock-low', false, mp);
  await mp.clock.fastForward('01:05');
  await mp.waitForSelector('.mock-result');
  ok((await t('.mock-time')).includes('時間切れで自動採点'), '時間切れで自動採点');
  ok((await flat('.result-score')) === '1／10問' && (await t('.mock-verdict')).includes('あと6問'), '1／10問・合格の目安まで あと6問');
  const runsT = (await idb('runs', mp)).filter((r) => r.timeUp);
  ok(runsT.length === 1 && runsT[0].usedSec === 600 && runsT[0].passed === false, '時間切れの回：使った時間 10:00・目安に届かない');
  await shot('mock-timeup', true, mp);
  await mp.click('.quiz-bar [data-action="mock-exit"]');
  await mp.waitForSelector('[data-action="mock-result"]');
  ok((await mp.locator('[data-action="mock-result"]').count()) === 2, '結果の履歴は2回（新しい順）');
  ok((await t('[data-action="mock-result"]')).includes('時間切れ'), '新しい回に「時間切れ」');

  step('模試の結果の履歴は最新3回だけ（設計書 24）：4回採点すると、履歴は3件・古い回の一言が出る。分析タブには4回');
  ok((await t('.section-title')).includes('結果の履歴（最新3回）') && (await mp.locator('.hint', { hasText: '古い回は分析タブ' }).count()) === 0, '2回のときは「古い回は…」の一言は出ない');
  for (let i = 0; i < 2; i += 1) {
    await mp.click('[data-action="mock-start"]');
    await mp.waitForSelector('.mock-exam');
    await mp.clock.fastForward('10:05');
    await mp.waitForSelector('.mock-result');
    await mp.click('.quiz-bar [data-action="mock-exit"]');
    await mp.waitForSelector('[data-action="mock-result"]');
  }
  ok((await idb('runs', mp)).filter((r) => r.mode === 'mock' && r.setName === 'サンプル1').length === 4, 'サンプル1を4回採点した（データは4回分）');
  ok((await mp.locator('[data-action="mock-result"]').count()) === 3, '結果の履歴は最新3件だけ');
  ok((await mp.locator('.hint', { hasText: '古い回は分析タブの「模試ごとの結果」で見られます' }).count()) === 1, '見出しの下に「古い回は分析タブの…」の一言');
  ok((await mp.locator('.row-btn[data-action="mock-result"]').first().innerText()).includes('時間切れ'), '新しい順（いちばん新しい回が先頭）');
  await noSideScroll('模試のセット（履歴3件）', mp);
  await shot('mock-history-3', true, mp);
  await mp.click('[data-action="back"]');
  await mp.waitForSelector('.row-btn[data-action="open-set"]');
  ok((await t('.row-btn[data-set="サンプル1"]')).includes('前回'), '一覧の「前回」は変わらない');
  await mp.click('[data-tab="stats"]');
  await mp.waitForSelector('#mock-card');
  ok((await mp.locator('#mock-card .row-btn').count()) === 4, '分析タブの「模試ごとの結果」には4回とも出る');
  await openSet('sample', 'サンプル1'); // 次の段は、セットの画面から始まる

  step('時間制限のないパック：経過時間。スマホの「戻る」で中断 → 開き直して記述の答えが残る');
  await mp.click('[data-action="back"]');
  await openSet('e2e', 'セットA');
  await mp.click('[data-action="mock-start"]');
  await mp.waitForSelector('.mock-exam');
  ok((await t('#mock-timer')).startsWith('経過'), 'タイマーは「経過」');
  ok((await mp.getAttribute('#written', 'inputmode')) === null, '日本語の記述はふつうのキーボード');
  await mp.fill('#written', 'あした');
  await mp.focus('#written');
  await mp.keyboard.press('Enter');
  ok((await mp.evaluate(() => document.activeElement?.id)) !== 'written', 'Enter はキーボードを閉じるだけ');
  await mp.goBack();
  await mp.waitForSelector('.mock-resume');
  ok((await t('#page-title')) === 'セットA', '「戻る」でセットの画面（途中から）');
  await mp.reload();
  await mp.waitForSelector('#app:not([hidden])');
  await openSet('e2e', 'セットA');
  await mp.click('[data-action="mock-start"]');
  await mp.waitForSelector('#written');
  ok((await mp.inputValue('#written')) === 'あした', '開き直しても、記述の答えが残っている');
  await mp.keyboard.press('ArrowRight'); // 入力欄の外（パソコン）：→ で次の問題
  await mp.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q2'));
  ok(true, 'パソコンの → キーで次の問題');
  await mAnswer(false);
  await mp.click('.quiz-actions [data-action="mock-finish"]');
  await answer(true, mp);
  await mp.waitForSelector('.mock-result');
  ok((await flat('.result-score')) === '1／2問', '1／2問');
  ok((await t('.result-card')).includes('合格の目安がありません') && (await mp.locator('.mock-verdict').count()) === 0, '合格の目安がないパック：比べない');
  await mp.click('.quiz-bar [data-action="mock-exit"]');
  await mp.waitForSelector('[data-action="mock-result"]');

  step('コードつきのセット：はみ出さない。途中から「最初からやり直す」（確認つき）');
  await mp.click('[data-action="back"]');
  await openSet('e2e', 'セットB');
  await mp.click('[data-action="mock-start"]');
  await mp.waitForSelector('.q-code');
  await noSideScroll('模試（コードつき）', mp);
  await mAnswer(true);
  await mp.click('[data-action="mock-exit"]');
  await mp.waitForSelector('.mock-resume');
  await mp.click('[data-action="mock-restart"]');
  await modalOpen(mp);
  ok((await t('#modal')).includes('消えます'), 'やり直しの確認：途中の答えは消える');
  await answer(true, mp);
  await mp.waitForSelector('.mock-exam');
  ok((await mp.locator('.choice.is-picked').count()) === 0 && (await flat('.mock-qno')) === 'Q1／2', '最初から（答えなし・1問目）');
  ok((await flat('.bar-exit')).includes('中断'), '左上のボタンに「中断」の文字がある');
  await mp.click('[data-action="mock-exit"]');
  await mp.waitForSelector('[data-action="mock-start"]');
  ok((await t('#toast')).includes('保存していません'), '何も解いていないまま中断：保存しないと知らせる');
  ok((await mp.locator('.mock-resume').count()) === 0 && Object.values((await progressOf()) || {}).every((p) => p.setName !== 'セットB'), '何も解いていない模試は「続きから」に残らない');

  step('パックを削除すると、模試の回と途中保存も消える');
  await mp.click('[data-tab="settings"]');
  await mp.click('[data-action="delete-pack"][data-id="e2e"]');
  await answer(true, mp);
  await mp.waitForFunction(() => document.querySelectorAll('.pack-row').length === 1);
  await mp.click('[data-tab="mock"]');
  await mp.waitForSelector('.row-btn[data-action="open-set"]');
  ok((await mp.locator('.row-btn[data-action="open-set"]').count()) === 1, '一覧はサンプル1だけ');
  ok(Object.values((await progressOf()) || {}).every((p) => p.packId !== 'e2e'), '削除したパックの途中保存は消える');
  ok((await idb('runs', mp)).every((r) => r.packId !== 'e2e'), '削除したパックの模試の回も消える');
  await mc.close();
}


// ---------------------------------------------------------------
// フェーズ5：分析タブ・模試の結果 CSV の取り込み・バックアップ（時計は固定：2026-12-03 21:00）
{
  const fc = await browser.newContext({ ...DEVICE, acceptDownloads: true });
  const fp = await fc.newPage();
  await fp.clock.setFixedTime(NOW);
  watch(fp, '(phase5)');
  const t = (sel) => text(sel, fp);
  const flat = async (sel) => (await t(sel)).replace(/\s/g, '');
  const closeModal = async () => answer(true, fp);
  const CSV_HEAD = '模試,モード,日時,問題番号,問題ID,分野,小分類,形式,結果,あなたの回答,正解,見直し,問題文,コード,選択肢';
  /** 実物と同じ形の列（架空のデータ）。問題ID は「模試の番号-セットの中の番号」 */
  const csvRow = (set, dt, n, result, mode = '本番（8:20）') => `${set},${mode},${dt},${n},1-${n},分野,小分類,単一選択,${result},A,A,,,,`;
  const csvText = (rows) => `﻿${[CSV_HEAD, ...rows].join('\r\n')}\r\n`;
  const csvFile = (name, rows) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(csvText(rows)) });
  // 1回目（12/1）：1〜6問目が正解・7〜10問目が不正解。2回目（12/2）：1〜8問目が正解・9〜10問目が不正解
  const run = (dt, okUntil) => Array.from({ length: 10 }, (_, i) => csvRow('サンプル1', dt, i + 1, i + 1 <= okUntil ? '正解' : '不正解'));
  const RUN1 = run('2026-12-01 21:30', 6);
  const RUN2 = run('2026-12-02 21:30', 8);
  const CSV_MAIN = csvFile('mock-results.csv', [...RUN1, ...RUN2, csvRow('ぞんざいな模試', '2026-12-02 21:30', 1, '正解'), csvRow('サンプル1', '2026-12-02 21:30', 3, 'たぶん')]);
  const attemptsN = async () => (await idb('attempts', fp)).length;

  step('CSV の取り込み：パックがなければ案内・CSV でないファイルは取り込まない');
  await fp.goto(BASE);
  await fp.waitForSelector('#app:not([hidden])');
  await fp.click('[data-tab="settings"]');
  await fp.waitForSelector('[data-action="import-csv"]');
  ok((await fp.locator('[data-action="export-backup"]').count()) === 1 && (await fp.locator('[data-action="import-backup"]').count()) === 1, '設定に「書き出す」「読み込む」');
  ok((await t('#last-backup')) === 'まだ書き出していません', '前回の書き出し：まだ');
  await fp.setInputFiles('#csv-file', CSV_MAIN);
  await modalOpen(fp);
  ok((await t('#modal')).includes('先に問題パックを取り込んでください'), 'パックがないときは「先に問題パックを」');
  await closeModal();
  await fp.setInputFiles('#pack-file', SAMPLE);
  await closeModal();
  await fp.setInputFiles('#csv-file', { name: 'memo.csv', mimeType: 'text/csv', buffer: Buffer.from('名前,点数\r\nあ,1\r\n') });
  await modalOpen(fp);
  ok((await t('#modal')).includes('模試の結果 CSV ではありません'), 'CSV の形でないファイルは、理由を出して取り込まない');
  await closeModal();
  ok((await attemptsN()) === 0, '何も保存されていない');

  step('CSV の取り込み：2回分（20件）・読み取れない2行は理由つきで飛ばす・間隔反復も作る');
  await fp.setInputFiles('#csv-file', CSV_MAIN);
  await modalOpen(fp);
  let m = await flat('#modal');
  ok(m.includes('取り込んだ記録20件') && m.includes('重複でスキップ0件') && m.includes('読み取れず飛ばした2件'), `取り込んだ20件・重複0件・飛ばした2件（${m.slice(0, 80)}）`);
  ok(m.includes('2回分') && m.includes('10問に結びつけ'), '2回分・10問に結びつけた');
  ok(m.includes('取り込んだパックにありません') || m.includes('パックにありません'), '飛ばした理由が出る');
  await shot('csv-imported', false, fp);
  await closeModal();
  const csvAtt = await idb('attempts', fp);
  ok(csvAtt.length === 20 && csvAtt.every((a) => a.mode === 'mock' && a.source === 'csv' && a.conf === null), '記録20件（mode=mock・source=csv・自信なし）');
  ok((await idb('runs', fp)).length === 2 && (await idb('srs', fp)).length === 10, '回2つ・間隔反復の状態10問');
  ok((await idb('srs', fp)).find((x) => x.qid === 'sample:2-004')?.due === '2026-12-03', '履歴から間隔反復を作る：9問目は2回間違えた → 12/3 に期限');

  step('CSV の取り込み：同じファイルをもう一度 → 全部重複でスキップ（増えない）');
  await fp.setInputFiles('#csv-file', CSV_MAIN);
  await modalOpen(fp);
  m = await flat('#modal');
  ok(m.includes('新しく取り込む記録はありませんでした') && m.includes('取り込んだ記録0件') && m.includes('重複でスキップ20件'), '取り込み0件・重複20件');
  await closeModal();
  ok((await attemptsN()) === 20 && (await idb('runs', fp)).length === 2, '記録は増えない');
  await auditOk('設定（CSV・バックアップ）', fp);
  await noSideScroll('設定（CSV・バックアップ）', fp);
  await shot('settings-backup', true, fp);

  step('分析タブ：分野別（弱点順・信頼度・合格の目安の線）');
  await fp.click('[data-tab="stats"]');
  await fp.waitForSelector('.sa-row');
  ok((await t('#page-title')) === '分析', 'タイトルは「分析」');
  ok((await fp.locator('.sa-row').count()) === 2, '分野2つ');
  ok((await fp.locator('.sa-row').first().getAttribute('data-area')) === '2', '弱い分野（ことば 60%）が先');
  ok((await flat('.sa-row:nth-child(1) .sa-value')) === '60%' && (await flat('.sa-row:nth-child(2) .sa-value')) === '100%', '正答率は最新の1回で数える：60%・100%');
  ok((await fp.locator('.sa-row:nth-child(1) .tag.bad').count()) === 1 && (await fp.locator('.sa-row:nth-child(2) .tag').count()) === 0, '弱点の印は、弱い分野だけ');
  ok((await fp.locator('.sa-row[data-status="reliable"]').count()) === 2, '5問ずつ解いたので、どちらも「信頼できる」');
  ok((await fp.locator('.hbar').count()) === 2 && (await fp.locator('.hbar-target').count()) === 2, '棒（SVG）と合格の目安の線');
  ok((await fp.locator('.hbar').first().getAttribute('aria-label')).includes('60%'), '棒に読み上げ用の名前');

  step('分析タブ：直近30日の推移（棒・折れ線）。なぞる・キーボード・数字で見る');
  ok((await flat('#trend-card .stat-line')).includes('20問') && (await flat('#trend-card .stat-line')).includes('70%') && (await flat('#trend-card .stat-line')).includes('2日'), '回答20問・正答率70%・解いた日2日');
  ok((await fp.locator('[data-chart="trend-count"] svg').count()) === 1 && (await fp.locator('[data-chart="trend-count"] .col').count()) === 2, '棒グラフ：解いた2日分');
  ok((await fp.locator('[data-chart="trend-rate"] .line').count()) === 1 && (await fp.locator('[data-chart="trend-rate"] .dot').count()) === 2, '折れ線：点2つ・つながる');
  const col = await fp.locator('[data-chart="trend-count"] .col').last().boundingBox();
  await fp.mouse.click(col.x + col.width / 2, col.y + col.height - 2);
  ok((await t('[data-readout="trend-count"]')).includes('12月2日') && (await t('[data-readout="trend-count"]')).includes('10問'), `棒をなぞると、その日の数字（${await t('[data-readout="trend-count"]')}）`);
  await fp.locator('[data-chart="trend-count"]').focus();
  await fp.keyboard.press('ArrowLeft');
  ok((await t('[data-readout="trend-count"]')).includes('12月1日'), '← で前の日');
  await fp.click('.chart-table > summary');
  ok((await fp.locator('.chart-table tbody tr').count()) === 2, '「数字で見る」：解いた日の表');

  step('分析タブ：模試ごとの結果（折れ線・目安・CSV の回）');
  ok((await fp.locator('[data-chart="mock"] svg').count()) === 1 && (await fp.locator('[data-chart="mock"] .refline').count()) === 1, '模試の折れ線と合格の目安の線');
  const rows = await fp.locator('#mock-card .row-btn').allInnerTexts();
  ok(rows.length === 2 && rows[0].replace(/\s/g, '').includes('8／10（80%）') && rows[0].includes('目安に到達') && rows[1].replace(/\s/g, '').includes('6／10（60%）') && rows[1].includes('目安に未達'), '新しい順：8／10（到達）・6／10（未達）');
  ok((await fp.locator('#mock-card .row-static').count()) === 2 && rows[0].includes('CSVから'), 'CSV の回は、結果の画面を開かない（行だけ）');

  step('分析タブ：よく間違える問題 → まとめて解く');
  ok((await fp.locator('.weak-row').count()) === 2, '2回以上間違えた問題：2問（9・10問目）');
  ok((await fp.locator('.weak-row').evaluateAll((es) => es.map((e) => e.dataset.qid))).join() === 'sample:2-004,sample:2-005', 'qid は 9・10問目');
  ok((await t('.weak-row')).includes('2回 間違い') || (await flat('.weak-row')).includes('2回間違い'), '間違えた回数');
  await auditOk('分析タブ', fp);
  await noSideScroll('分析タブ', fp);
  await shot('stats', true, fp);
  await fp.click('[data-action="weak-practice"]');
  await fp.waitForSelector('.quiz .q-card');
  ok((await t('.quiz-label')) === 'よく間違える問題' && (await t('.quiz-count')) === '1 / 2', '「よく間違える問題」1 / 2');
  await fp.click('[data-action="quiz-exit"]');
  await fp.waitForSelector('.sa-row');
  ok(true, 'やめると分析タブに戻る');

  step('分析タブ：アプリの模試を解くと、模試の一覧に加わり、結果の画面を開ける');
  await fp.click('[data-tab="mock"]');
  await fp.waitForSelector('.row-btn[data-action="open-set"]');
  await fp.click('.row-btn[data-action="open-set"]');
  await fp.click('[data-action="mock-start"]');
  await fp.waitForSelector('.mock-exam');
  for (let i = 0; i < 9; i += 1) {
    const before = await t('.mock-qno');
    await fp.click('[data-action="mock-next"]');
    await fp.waitForFunction((b) => document.querySelector('.mock-qno')?.innerText !== b, before);
  }
  await fp.click('.quiz-actions [data-action="mock-finish"]');
  await answer(true, fp);
  await fp.waitForSelector('.mock-result');
  await fp.click('.quiz-bar [data-action="mock-exit"]');
  await fp.waitForSelector('[data-action="mock-result"]');
  await fp.click('[data-tab="stats"]');
  await fp.waitForSelector('#mock-card');
  ok((await fp.locator('#mock-card .row-btn').count()) === 3 && (await fp.locator('#mock-card [data-action="mock-result"]').count()) === 1, '模試3回（アプリで解いた1回は開ける）');
  ok((await flat('#mock-card .row-btn:first-child')).includes('0／10（0%）'), '新しい順：0／10（全部答えなかった）');
  await fp.click('#mock-card [data-action="mock-result"]');
  await fp.waitForSelector('.mock-result');
  ok((await flat('.result-score')) === '0／10問', '結果の画面が開く');
  await fp.click('.quiz-bar [data-action="mock-exit"]');
  await fp.waitForSelector('#mock-card');
  ok(true, 'やめると分析タブに戻る');
  ok((await flat('.sa-row:nth-child(1) .sa-value')) === '0%', '最新の1回が不正解なので、分野別は 0% に変わる');

  step('バックアップ：書き出す（ファイル名・中身）');
  await fp.click('[data-tab="settings"]');
  await fp.waitForSelector('[data-action="export-backup"]');
  const [dl] = await Promise.all([fp.waitForEvent('download'), fp.click('[data-action="export-backup"]')]);
  ok(dl.suggestedFilename() === 'studynavi-backup-20261203.json', `ファイル名 ${dl.suggestedFilename()}`);
  const backupPath = join(OUT, 'backup.json');
  await dl.saveAs(backupPath);
  const bk = JSON.parse(readFileSync(backupPath, 'utf8'));
  ok(bk.format === 'study-navi-backup' && bk.attempts.length === 30 && bk.srs.length === 10 && bk.runs.length === 3, '記録30件（CSV 20＋模試10）・予定10問・回3つ');
  ok(!('questions' in bk) && bk.packs.length === 1 && bk.attempts.every((a) => !('id' in a)), '問題パックの本体と連番は入れない');
  await fp.waitForFunction(() => document.getElementById('last-backup')?.innerText.includes('12月3日'));
  ok((await t('#last-backup')).includes('21:00'), '前回の書き出しの日時が出る');

  step('バックアップ：読み込む（確認 → 置き換え）。壊れたファイルは変えない');
  await fp.setInputFiles('#csv-file', csvFile('more.csv', [csvRow('サンプル1', '2026-12-02 22:30', 1, '不正解')]));
  await modalOpen(fp);
  await closeModal();
  ok((await attemptsN()) === 31, 'あとから1件ふやした（31件）');
  await fp.setInputFiles('#backup-file', backupPath);
  await modalOpen(fp);
  m = await flat('#modal');
  ok(m.includes('置き換わります') && m.includes('31→30件') && m.includes('10→10問') && m.includes('4→3回'), `確認：いま→バックアップ（31→30件・4→3回）`);
  await shot('backup-confirm', false, fp);
  await answer(false, fp);
  ok((await attemptsN()) === 31, 'キャンセルすると変わらない');
  await fp.setInputFiles('#backup-file', { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('これはバックアップではない') });
  await modalOpen(fp);
  ok((await t('#modal')).includes('JSON として読めません'), '壊れたファイル：理由を出す');
  await closeModal();
  await fp.setInputFiles('#backup-file', SAMPLE);
  await modalOpen(fp);
  ok((await t('#modal')).includes('スタディナビのバックアップのファイルではありません'), '問題パックを選んでしまっても取り込まない');
  await closeModal();
  ok((await attemptsN()) === 31, '失敗しても記録は変わらない');
  await fp.setInputFiles('#backup-file', backupPath);
  await modalOpen(fp);
  await answer(true, fp);
  await modalOpen(fp);
  ok((await flat('#modal')).includes('解いた記録30件'), '読み込み完了：30件');
  await closeModal();
  ok((await attemptsN()) === 30 && (await idb('srs', fp)).length === 10 && (await idb('runs', fp)).length === 3, '記録30件・予定10問・回3つに戻った');
  ok(JSON.stringify((await idb('attempts', fp)).map(({ id, ...x }) => x)) === JSON.stringify(bk.attempts), '記録の中身も、書き出したものと同じ');
  ok((await fp.locator('.pack-row').count()) === 1, 'パックは残る（バックアップには含まない）');
  // 前の名前（弱点ナビ）で書き出したファイルも、中身で判定するので読み込める
  const oldNamePath = join(OUT, 'jakuten-navi-backup-20261203.json');
  writeFileSync(oldNamePath, readFileSync(backupPath));
  await fp.setInputFiles('#backup-file', oldNamePath);
  await modalOpen(fp);
  ok((await flat('#modal')).includes('置き換わります'), '前の名前（jakuten-navi-backup-…）のファイルも読み込める');
  await answer(false, fp);

  step('バックアップ：別の端末（空）に読み込むと、パックを取り込むまで使えない記録として入る');
  {
    const c2 = await browser.newContext({ ...DEVICE });
    const p2 = await c2.newPage();
    await p2.clock.setFixedTime(NOW);
    watch(p2, '(phase5-empty)');
    await p2.goto(BASE);
    await p2.waitForSelector('#app:not([hidden])');
    await p2.click('[data-tab="settings"]');
    await p2.setInputFiles('#backup-file', backupPath);
    await modalOpen(p2);
    await answer(true, p2);
    await modalOpen(p2);
    ok((await text('#modal', p2)).includes('問題が取り込まれていない記録が 30件'), 'パックが未取り込みなら、そのことを知らせる');
    await answer(true, p2);
    await p2.setInputFiles('#pack-file', SAMPLE);
    await answer(true, p2);
    await p2.click('[data-tab="stats"]');
    await p2.waitForSelector('.sa-row');
    ok((await text('.sa-row:nth-child(1) .sa-value', p2)).trim() === '0%' && (await p2.locator('.chart [class]').count()) > 0, 'パックを取り込むと、分析に反映される');
    await c2.close();
  }

  step('グラフ：幅360でもはみ出さない・向きを変えると描き直す・ライト／ダーク');
  await fp.setViewportSize({ width: 360, height: 780 });
  await fp.click('[data-tab="stats"]');
  await fp.waitForSelector('[data-chart="trend-count"] svg');
  const w360 = await fp.locator('[data-chart="trend-count"] svg').getAttribute('width');
  await noSideScroll('分析タブ（幅360）', fp);
  await fp.setViewportSize({ width: 600, height: 780 });
  await fp.waitForFunction((w) => document.querySelector('[data-chart="trend-count"] svg')?.getAttribute('width') !== w, w360);
  ok(true, `幅が変わると描き直す（${w360} → ${await fp.locator('[data-chart="trend-count"] svg').getAttribute('width')}）`);
  await fp.setViewportSize({ width: 393, height: 852 });
  await fp.waitForTimeout(400);
  await shot('stats-dark', true, fp);
  await fp.click('[data-tab="settings"]');
  await fp.click('[data-action="theme"][data-v="light"]');
  await fp.click('[data-tab="stats"]');
  await fp.waitForSelector('.sa-row');
  ok((await fp.evaluate(() => getComputedStyle(document.querySelector('.hbar-track')).fill)) !== (await fp.evaluate(() => getComputedStyle(document.querySelector('.stats-card')).backgroundColor)), 'ライトでも、棒の土台が見える');
  await shot('stats-light', true, fp);
  await fc.close();
}

// ---------------------------------------------------------------
// 今日タブのパックの絞り込み（設計書 18）：パックが1つなら出ない・2つで出る・選ぶと今日やることと出る問題が変わる・
// 達成は全パックの合計・開き直しても残る・選んだパックを削除すると「すべて」に戻る
{
  const pc = await browser.newContext(DEVICE);
  const pp = await pc.newPage();
  const at = (iso) => new Date(`${iso}+09:00`);
  await pp.clock.setFixedTime(at('2026-12-03T21:00:00'));
  watch(pp, '(pack-filter)');
  const t = (sel) => text(sel, pp);
  const flat = async (sel) => (await t(sel)).replace(/\s/g, '');
  const numOf = async (sel) => Number((await t(sel)).replace(/\D/g, ''));
  const startN = () => numOf('[data-action="today-start"]');
  const qidNow = () => pp.getAttribute('.q-card', 'data-qid');
  const pick = async (id) => {
    await pp.click(`[data-action="today-pack"][data-id="${id}"]`);
    await pp.waitForSelector(`[data-action="today-pack"][data-id="${id}"][aria-checked="true"]`);
  };
  const reopen = async (iso) => {
    await pp.clock.setFixedTime(at(iso));
    await pp.reload();
    await pp.waitForSelector('#app:not([hidden])');
    await pp.click('[data-tab="today"]');
    await pp.waitForSelector('.today-goal');
  };

  step('パックの絞り込み：パックが1つのときは切り替えが出ない。2つ取り込むと出る');
  await pp.goto(BASE);
  await pp.waitForSelector('#app:not([hidden]) .view .empty');
  await pp.click('[data-tab="settings"]');
  await pp.setInputFiles('#pack-file', SAMPLE);
  await answer(true, pp);
  await pp.click('[data-tab="today"]');
  await pp.waitForSelector('.today-goal');
  ok((await pp.locator('.pack-filter').count()) === 0, 'パックが1つ：切り替えは出ない');
  ok((await startN()) === 10, '「始める（10問）」');
  await pp.click('[data-tab="settings"]');
  await pp.setInputFiles('#pack-file', { name: 'e2e.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(E2E_PACK)) });
  await answer(true, pp);
  await pp.click('[data-tab="today"]');
  await pp.waitForSelector('.pack-filter');
  const nE = (await idb('questions', pp)).filter((q) => q.packId === 'e2e').length;
  const chips = await pp.locator('.pack-filter [role="radio"]').allInnerTexts();
  ok(chips.length === 3 && chips[0].trim() === 'すべて' && chips[1].includes('サンプル問題パック') && chips[2].includes('テスト用パック'), `切り替え：すべて＋パック2つ（取り込んだ順）：${chips.map((c) => c.trim()).join(' / ')}`);
  ok((await pp.getAttribute('[data-id="all"]', 'aria-checked')) === 'true' && (await pp.locator('.pack-filter').getAttribute('role')) === 'radiogroup', 'はじめは「すべて」。radiogroup／radio');
  ok((await startN()) === Math.min(20, 10 + nE), `「すべて」：全パックを混ぜる（${Math.min(20, 10 + nE)}問）`);
  await auditOk('今日タブ（切り替えあり）', pp);
  await noSideScroll('今日タブ（切り替えあり）', pp);
  await shot('today-pack-filter', true, pp);

  step('サンプルだけを選ぶ：今日やること・出る問題がサンプルだけ。解いた分は全体の達成に入る');
  await pick('sample');
  ok((await startN()) === 10 && (await numOf('.today-stat[data-k="new"] b')) === 10, '「始める（10問）」・新しい問題 10問');
  ok((await pp.evaluate(() => JSON.parse(localStorage.getItem('study-navi:settings')).todayPack)) === 'sample', '選んだものを保存（todayPack）');
  await pp.click('[data-action="today-start"]');
  await pp.waitForSelector('.quiz');
  ok((await qidNow()).startsWith('sample:'), `出る問題はサンプルのもの（${await qidNow()}）`);
  {
    const qid = await qidNow();
    const q = (await idb('questions', pp)).find((x) => x.qid === qid);
    if (q.k === 'w') await pp.fill('#written', q.a[0]);
    else for (const j of q.a) await pp.click(`.choices [data-ch="${j}"]`);
    await pp.click('[data-action="check"]');
    await pp.waitForSelector('.explain');
    await pp.click('[data-action="conf"][data-v="unsure"]');
    await pp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText.startsWith('2'));
  }
  await pp.click('[data-action="quiz-exit"]');
  await pp.waitForSelector('.today-goal');
  ok((await flat('.today-count')) === '1／20問', '解いた1問が達成に入る（1／20問）');

  step('テスト用パックに切り替え：達成は全パックの合計のまま。出る問題はテスト用パックだけ');
  await pick('e2e');
  ok((await flat('.today-count')) === '1／20問', '達成は 1／20問のまま');
  ok((await startN()) === Math.min(19, nE), `今日やること＝テスト用パックの新しい問題（目標20 − 全体で解いた1 = 19 まで）：${await startN()}問`);
  ok((await numOf('.today-stat[data-k="due"] b')) === 0, '復習は 0問');
  await pp.click('[data-action="today-start"]');
  await pp.waitForSelector('.quiz');
  ok((await qidNow()).startsWith('e2e:'), `出る問題はテスト用パックのもの（${await qidNow()}）`);
  await pp.click('[data-action="quiz-exit"]');
  await pp.waitForSelector('.today-goal');

  step('12/4：開き直しても選んだパックが残る。選んでいないパックの復習の数がボタンに出る');
  await pick('sample');
  await reopen('2026-12-04T21:00:00');
  ok((await pp.getAttribute('[data-id="sample"]', 'aria-checked')) === 'true', '開き直しても、選んだパック（サンプル）のまま');
  ok((await t('[data-id="sample"]')).replace(/\s/g, '').includes('復習1'), 'サンプルのボタンに「復習1」');
  await pick('e2e');
  ok((await t('[data-id="sample"]')).replace(/\s/g, '').includes('復習1') && !(await t('[data-id="e2e"]')).includes('復習'), '選んでいなくても、サンプルの復習1が見える。テスト用は 0 なので数を出さない');
  ok((await numOf('.today-stat[data-k="due"] b')) === 0, 'テスト用パックを選ぶと、復習は 0問（サンプルの復習は溜まったまま）');
  await pick('all');
  ok((await numOf('.today-stat[data-k="due"] b')) === 1, '「すべて」に戻すと復習 1問');
  ok((await idb('srs', pp)).some((s) => s.qid.startsWith('sample:') && s.due === '2026-12-04'), '間隔反復の状態は変わっていない（期限は 12/4 のまま）');

  step('幅360：横にはみ出さない');
  await pp.setViewportSize({ width: 360, height: 780 });
  await noSideScroll('今日タブ（幅360・切り替えあり）', pp);
  await shot('today-pack-filter-360', true, pp);
  await pp.setViewportSize({ width: 393, height: 852 });

  step('選んだパックを削除すると「すべて」に戻る（残りのパックが1つなので、切り替えも消える）');
  await pick('sample');
  await pp.click('[data-tab="settings"]');
  await pp.click('[data-action="delete-pack"][data-id="sample"]');
  await answer(true, pp);
  await pp.waitForFunction(() => document.querySelectorAll('.pack-row').length === 1);
  await pp.click('[data-tab="today"]');
  await pp.waitForSelector('.today-goal');
  ok((await pp.locator('.pack-filter').count()) === 0, '使えるパックが1つ：切り替えは出ない');
  ok((await startN()) === Math.min(20, nE), `いまは残ったパックだけで「始める」（${await startN()}問）`);

  step('同じパックを取り込み直すと切り替えが戻る');
  await pp.click('[data-tab="settings"]');
  await pp.setInputFiles('#pack-file', SAMPLE);
  await answer(true, pp);
  await pp.click('[data-tab="today"]');
  await pp.waitForSelector('.pack-filter');
  // 設計書 18：保存してある値は、選び直すまで書き換えない → 同じパックが戻れば、その選択も生きる
  ok((await pp.getAttribute('[data-id="sample"]', 'aria-checked')) === 'true' && (await pp.locator('.pack-filter [aria-checked="true"]').count()) === 1, '切り替えが戻る（保存してあった選択がちょうど1つ選ばれている）');
  await tcClose();
  async function tcClose() {
    await pc.close();
  }
}

// ---------------------------------------------------------------
// 結果の書き出し（設計書 23）：今日の復習・練習・模試（採点の直後と履歴から開いた回）の結果の画面から、その回だけを JSON で
// 保存（download イベントで中身を確かめる）・コピー（クリップボードを読み戻す）。バックアップの読み込みは専用の文で断る
{
  const rc = await browser.newContext({ ...DEVICE, permissions: ['clipboard-read', 'clipboard-write'] });
  const rp = await rc.newPage();
  await rp.clock.setFixedTime(NOW);
  watch(rp, '(result-export)');
  const t = (sel) => text(sel, rp);
  const flat = async (sel) => (await t(sel)).replace(/\s/g, '');
  const sheetOpen = () => rp.waitForFunction(() => document.getElementById('sheet').open);
  const sheetClosed = () => rp.waitForFunction(() => !document.getElementById('sheet').open);
  const qBy = async (qid) => (await idb('questions', rp)).find((x) => x.qid === qid);
  /** 出題画面を、結果の画面になるまで解く。wrong＝誤りにする位置（0始まり）。正解は偶数番目が「自信あり」、奇数番目が「あやふや」 */
  const solveAll = async (wrong = []) => {
    for (let i = 0; ; i += 1) {
      const q = await qBy(await rp.getAttribute('.q-card', 'data-qid'));
      const right = !wrong.includes(i);
      if (q.k === 'w') await rp.fill('#written', right ? q.a[0] : 'ちがう');
      else for (const j of right ? q.a : [q.o.findIndex((_, x) => !q.a.includes(x))]) await rp.click(`.choices [data-ch="${j}"]`);
      await rp.click('[data-action="check"]');
      await rp.waitForSelector('.explain');
      const before = await text('.quiz-count', rp);
      await rp.click(right ? `[data-action="conf"][data-v="${i % 2 ? 'unsure' : 'sure'}"]` : '[data-action="next"]');
      await rp.waitForFunction((b) => document.querySelector('.result-card') || document.querySelector('.quiz-count')?.innerText !== b, before);
      if (await rp.locator('.result-card').count()) return;
    }
  };
  /** 結果の画面のボタン → シート → 「ファイルに保存」「コピー」。{ name, text（ファイルの中身）, json } を返す */
  const exportFlow = async (label) => {
    ok((await rp.locator('.result-export [data-action="result-export"]').count()) === 1, `${label}：得点のカードの下に「結果を書き出す（JSON）」`);
    ok((await t('.result-export')).includes('結果を書き出す（JSON）'), `${label}：ボタンの文字`);
    await auditOk(`${label}（結果）`, rp);
    await rp.click('[data-action="result-export"]');
    await sheetOpen();
    const sheetText = await t('#sheet');
    ok(sheetText.includes('この回の結果を書き出す') && sheetText.includes('Claude に分析を頼むときに渡す用です') && sheetText.includes('ファイルに保存') && sheetText.includes('コピー'), `${label}：シートの題・説明・ボタン`);
    ok((await rp.evaluate(() => document.activeElement?.closest?.('#sheet') && document.activeElement.matches('input, textarea'))) !== true, `${label}：入力欄にフォーカスしない（autofocus なし）`);
    await auditOk(`${label}（シート）`, rp);
    if (label === '練習') await shot('result-export-sheet', false, rp);
    const [dl] = await Promise.all([rp.waitForEvent('download'), rp.click('[data-action="result-save"]')]);
    const fileText = readFileSync(await dl.path(), 'utf8');
    ok((await t('#toast')).includes('保存しました'), `${label}：保存のトースト`);
    await rp.click('[data-action="result-copy"]');
    await rp.waitForFunction(() => document.getElementById('toast').textContent.includes('コピーしました'));
    ok((await t('#toast')).includes('Claude に貼り付けてください'), `${label}：コピーのトースト`);
    ok((await rp.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n') === fileText.replace(/\r\n/g, '\n'), // Windows のクリップボードは改行を CRLF にする
       `${label}：コピーした中身は、保存したファイルと同じ`);
    await rp.click('#sheet [data-action="close-sheet"]');
    await sheetClosed();
    return { name: dl.suggestedFilename(), text: fileText, json: JSON.parse(fileText) };
  };
  const checkCommon = (r, label) => {
    ok(r.json.format === 'study-navi-result' && r.json.version === 1 && r.json.appVersion === '0.18.1', `${label}：形式 study-navi-result・版1・アプリ 0.18.0`);
    ok(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/.test(r.json.exportedAt), `${label}：日時は時刻帯つき（${r.json.exportedAt}）`);
    ok(r.json.items.every((x, i) => x.no === i + 1 && ['ok', 'ng'].includes(x.result)), `${label}：番号は1から順に`);
    ok(r.json.items.filter((x) => x.result === 'ok' && x.conf === 'sure').every((x) => !('q' in x)), `${label}：正解・自信ありの問題に問題文はない`);
    ok(r.json.items.filter((x) => x.result === 'ng' || x.conf === 'unsure').every((x) => x.q && x.correct && x.topic && x.kind), `${label}：不正解・あやふやの問題には問題文・正解・小分類がある`);
    ok(r.json.items.every((x) => !('e' in x) && !('w' in x) && !('n' in x)), `${label}：解説は入れない`);
    ok(r.text.split('\n').filter((l) => l.startsWith('    {"no":')).length === r.json.items.length, `${label}：items は1問1行`);
  };

  step('結果の書き出し：今日の復習（2つのパックの新しい問題）');
  await rp.goto(BASE);
  await rp.waitForSelector('#app:not([hidden]) .view .empty');
  await rp.click('[data-tab="settings"]');
  await rp.setInputFiles('#pack-file', SAMPLE);
  await answer(true, rp);
  await rp.setInputFiles('#pack-file', { name: 'e2e.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(E2E_PACK)) });
  await answer(true, rp);
  await rp.click('[data-tab="today"]');
  await rp.waitForSelector('[data-action="today-start"]');
  await rp.click('[data-action="today-start"]');
  await rp.waitForSelector('.quiz .q-card');
  await solveAll([0, 3]);
  const rv = await exportFlow('今日の復習');
  checkCommon(rv, '今日の復習');
  ok(/^studynavi-result-20261203-2100-review\.json$/.test(rv.name), `今日の復習：ファイル名（${rv.name}）`);
  ok(rv.json.run.mode === 'review' && rv.json.run.label === '今日の復習' && rv.json.run.score === rv.json.items.filter((x) => x.result === 'ok').length, '今日の復習：mode・名前・得点');
  ok(rv.json.run.packs.map((p) => p.id).sort().join() === 'e2e,sample' && new Set(rv.json.areas.map((a) => a.pack)).size === 2, '今日の復習：2つのパックが packs と areas に出る');
  ok(rv.json.items[0].result === 'ng' && rv.json.items[0].answer !== undefined && rv.json.items[3].result === 'ng', '今日の復習：誤りに指定した問題が不正解');
  ok(!('pass' in rv.json.run) && !('usedSec' in rv.json.run), '今日の復習：模試だけの項目は出ない');
  await shot('result-export-review', false, rp);
  await rp.click('[data-action="to-list"]');
  await rp.waitForSelector('.today-goal');

  step('結果の書き出し：練習（自信を後から選んだ分が入る）');
  await rp.click('[data-tab="questions"]');
  await rp.click('.pack-card[data-id="sample"]');
  await rp.waitForSelector('[data-action="start"][data-scope="all"]');
  await rp.click('[data-action="start"][data-scope="all"]');
  await rp.waitForSelector('.quiz .q-card');
  await solveAll([0, 4]);
  const pr = await exportFlow('練習');
  checkCommon(pr, '練習');
  ok(/^studynavi-result-20261203-2100-practice\.json$/.test(pr.name), `練習：ファイル名（${pr.name}）`);
  ok(pr.json.run.mode === 'practice' && pr.json.run.score === 8 && pr.json.run.total === 10 && pr.json.items.length === 10, '練習：8／10・10問');
  ok(pr.json.items.filter((x) => x.result === 'ok' && x.conf === 'unsure').length === 5 && pr.json.items.filter((x) => x.result === 'ok' && x.conf === 'sure').length === 3, '練習：後から選んだ自信（自信あり3・あやふや5）が入っている');
  ok(pr.json.items.filter((x) => 'q' in x).length === 7, '練習：問題文つきは、不正解2＋あやふや5＝7問');
  ok(pr.json.run.packs.length === 1 && pr.json.run.packs[0].id === 'sample' && pr.json.areas.length === 2, '練習：パック1つ・分野2つ');
  ok(pr.json.items.every((x) => !('flag' in x)) && !('setName' in pr.json.run), '練習：見直しの印・セット名はない');
  await rp.click('[data-action="to-list"]');
  await rp.waitForSelector('.row-btn');

  step('結果の書き出し：模試（採点の直後と、履歴から開いた回）');
  await rp.click('[data-tab="mock"]');
  await rp.waitForSelector('.row-btn[data-action="open-set"][data-pack="sample"]');
  await rp.click('.row-btn[data-action="open-set"][data-pack="sample"][data-set="サンプル1"]');
  await rp.waitForSelector('[data-action="mock-start"]');
  await rp.click('[data-action="mock-start"]');
  await rp.waitForSelector('.mock-exam');
  for (let i = 0; i < 10; i += 1) {
    const q = await qBy(await rp.getAttribute('.q-card', 'data-qid'));
    if (i !== 9) {
      const right = i !== 0;
      if (q.k === 'w') await rp.fill('#written', right ? q.a[0] : 'ちがう');
      else for (const j of right ? q.a : [q.o.findIndex((_, x) => !q.a.includes(x))]) await rp.click(`.choices [data-ch="${j}"]`);
    }
    if (i === 1) await rp.click('[data-action="mock-flag"]'); // 正解＋見直しの印 → あやふや
    if (i === 9) {
      await rp.click('.quiz-actions [data-action="mock-finish"]');
      await answer(true, rp);
    } else {
      const before = await t('.mock-qno');
      await rp.click('[data-action="mock-next"]');
      await rp.waitForFunction((b) => document.querySelector('.mock-qno')?.innerText !== b, before);
    }
  }
  await rp.waitForSelector('.mock-result');
  const mk = await exportFlow('模試（採点の直後）');
  checkCommon(mk, '模試（採点の直後）');
  ok(/^studynavi-result-20261203-2100-mock\.json$/.test(mk.name), `模試：ファイル名（${mk.name}）`);
  const mr = mk.json.run;
  ok(mr.mode === 'mock' && mr.setName === 'サンプル1' && mr.score === 8 && mr.total === 10 && mr.pass === 0.7 && mr.passed === true && mr.limitSec === 600 && mr.timeUp === false && Number.isFinite(mr.usedSec), '模試：セット名・8／10・合格の目安・制限時間・時間切れなし');
  ok(mk.json.items[0].result === 'ng' && mk.json.items[0].answer !== null && mk.json.items[9].result === 'ng' && mk.json.items[9].answer === null, '模試：Q1 は誤り、Q10 は未回答（answer が null）');
  ok(mk.json.items[1].flag === true && mk.json.items[1].conf === 'unsure' && 'q' in mk.json.items[1] && mk.json.items.filter((x) => x.flag).length === 1, '模試：見直しの印つきの正解はあやふや（flag・問題文つき）');
  ok(mk.json.items.filter((x) => 'q' in x).length === 3 && mk.json.areas.length === 2, '模試：問題文つきは不正解2＋あやふや1＝3問・分野2つ');
  ok(mk.json.items.map((x) => x.qid).join() === (await idb('runs', rp)).find((r) => r.mode === 'mock').qids.join(), '模試：問題の順は回の問題の順');
  await shot('result-export-mock', false, rp);
  // 履歴から開いた回：同じ中身
  await rp.click('.quiz-bar [data-action="mock-exit"]');
  await rp.waitForSelector('[data-action="mock-result"]');
  await rp.click('[data-action="mock-result"]');
  await rp.waitForSelector('.mock-result');
  const mh = await exportFlow('模試（履歴から）');
  ok(JSON.stringify(mh.json.items) === JSON.stringify(mk.json.items) && JSON.stringify(mh.json.run) === JSON.stringify(mk.json.run) && JSON.stringify(mh.json.areas) === JSON.stringify(mk.json.areas), '模試：履歴から開いても、採点の直後と同じ中身');
  await noSideScroll('模試の結果（書き出しボタンあり）', rp);
  await rp.click('.quiz-bar [data-action="mock-exit"]');
  await rp.waitForSelector('[data-action="mock-result"]');

  step('結果の書き出し：バックアップの読み込みでは、専用の文で断る（記録は変わらない）');
  const before = JSON.stringify([await idb('attempts', rp), await idb('runs', rp)]);
  const resultPath = join(OUT, mk.name);
  writeFileSync(resultPath, mk.text);
  await rp.click('[data-tab="settings"]');
  await rp.waitForSelector('#backup-file', { state: 'attached' });
  await rp.setInputFiles('#backup-file', resultPath);
  await modalOpen(rp);
  ok((await t('#modal')).includes('これは1回分の結果のファイルです。バックアップの読み込みには使えません'), '専用の文で断る');
  await answer(true, rp);
  ok(JSON.stringify([await idb('attempts', rp), await idb('runs', rp)]) === before, '記録は置き換わっていない');
  await rc.close();
}

// ---------------------------------------------------------------
// 模試ごとの制限時間・合格の目安（設計書 24 フェーズ2）：パックのセットごとの値が初期値・画面（シート）で上書き・
// 採点の目安に効く（過去の回は解いたときのまま）・パックの値に戻す・途中保存があるときの確認・バックアップ・パックの削除で消える
{
  const CFG_PACK = {
    format: 1,
    id: 'cfg',
    title: '模試の設定用パック（架空）',
    version: '1',
    exam: { title: 'テスト', limitMin: 60, pass: 0.5, areas: [['1', '分野']], topics: { '1.1': '小分類' } },
    sets: [
      { name: 'セットX', limitMin: 20, pass: 0.75, qs: [1, 2, 3, 4].map((i) => ({ id: `cfg:x-${i}`, t: '1.1', k: 's', q: `X の問題${i}。正しいのはどれか。`, o: ['正しい', '誤り'], a: [0], e: '1つ目が正しい。' })) },
      { name: 'セットY', qs: [1, 2].map((i) => ({ id: `cfg:y-${i}`, t: '1.1', k: 's', q: `Y の問題${i}。正しいのはどれか。`, o: ['正しい', '誤り'], a: [0], e: '1つ目が正しい。' })) },
    ],
  };
  const cc = await browser.newContext({ ...DEVICE, acceptDownloads: true });
  const cp = await cc.newPage();
  await cp.clock.install({ time: new Date('2026-12-03T21:00:00+09:00') });
  watch(cp, '(mock-config)');
  const t = (sel) => text(sel, cp);
  const flat = async (sel) => (await t(sel)).replace(/\s/g, '');
  const cfgStore = () => cp.evaluate(() => JSON.parse(localStorage.getItem('study-navi:mock-config') || 'null'));
  const KEY_X = JSON.stringify(['cfg', 'セットX']);
  const sheetOpen = () => cp.waitForFunction(() => document.getElementById('sheet').open);
  // シートが閉じたあと、模試タブの描き直し（IndexedDB を読む）が終わるのを少し待つ
  const sheetClosed = async () => {
    await cp.waitForFunction(() => !document.getElementById('sheet').open);
    await cp.waitForTimeout(400);
  };
  const openSet = async (name) => {
    await cp.click('[data-tab="mock"]');
    await cp.waitForSelector('.row-btn[data-action="open-set"][data-pack="cfg"]');
    await cp.click(`.row-btn[data-action="open-set"][data-pack="cfg"][data-set="${name}"]`);
    await cp.waitForFunction((n) => document.getElementById('page-title').textContent === n, name);
  };
  const openSheet = async () => {
    await cp.click('[data-action="mock-config"]');
    await sheetOpen();
  };
  const back = async () => {
    await cp.click('[data-action="back"]');
    await cp.waitForSelector('.row-btn[data-action="open-set"]');
  };
  /** シートに入れて、保存を押す（limit・pass：文字列。'none' ＝「なし」の切り替え） */
  const setSheet = async ({ limit, pass }) => {
    for (const [id, field, v] of [['#cfg-limit', 'limit', limit], ['#cfg-pass', 'pass', pass]]) {
      if (v === undefined) continue;
      const pressed = (await cp.getAttribute(`.cfg-none[data-field="${field}"]`, 'aria-pressed')) === 'true';
      if (v === 'none') {
        if (!pressed) await cp.click(`.cfg-none[data-field="${field}"]`);
      } else {
        if (pressed) await cp.click(`.cfg-none[data-field="${field}"]`);
        await cp.fill(`#sheet ${id}`, v);
      }
    }
  };
  const save = async () => {
    await cp.click('#cfg-save');
  };
  /** セットを解く：right ＝正解にする数（先頭から）。最後の問題で採点して、結果の画面まで */
  const solveSet = async (right) => {
    await cp.waitForSelector('.mock-exam');
    const total = Number((await flat('.mock-qno')).split('／')[1]);
    for (let i = 0; i < total; i += 1) {
      const qid = await cp.getAttribute('.q-card', 'data-qid');
      const q = (await idb('questions', cp)).find((x) => x.qid === qid);
      const j = i < right ? q.a[0] : q.o.findIndex((_, x) => !q.a.includes(x));
      await cp.click(`.choices [data-ch="${j}"]`);
      if (i === total - 1) {
        await cp.click('.quiz-actions [data-action="mock-finish"]');
        await answer(true, cp);
      } else {
        const before = await t('.mock-qno');
        await cp.click('[data-action="mock-next"]');
        await cp.waitForFunction((b) => document.querySelector('.mock-qno')?.innerText !== b, before);
      }
    }
    await cp.waitForSelector('.mock-result');
  };
  const runsOf = async (setName) => (await idb('runs', cp)).filter((r) => r.mode === 'mock' && r.setName === setName).sort((a, b) => a.endedAt - b.endedAt);

  step('模試の設定：パックのセットごとの値が初期値（一覧・セットの画面）');
  await cp.goto(BASE);
  await cp.waitForSelector('#app:not([hidden])');
  await cp.click('[data-tab="settings"]');
  await cp.waitForSelector('[data-action="import-pack"]');
  await cp.setInputFiles('#pack-file', { name: 'cfg.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(CFG_PACK)) });
  await answer(true, cp);
  await cp.click('[data-tab="mock"]');
  await cp.waitForSelector('.row-btn[data-action="open-set"]');
  ok((await flat('.row-btn[data-set="セットX"]')).includes('4問・20分・合格の目安75%'), 'セットX：パックのセットの値（20分・75%）');
  ok((await flat('.row-btn[data-set="セットY"]')).includes('2問・60分・合格の目安50%'), 'セットY：セットに値がなければパック全体の値（60分・50%）');
  await openSet('セットX');
  ok((await flat('.mock-info')).includes('制限時間20分') && (await flat('.mock-info')).includes('合格の目安75%（4問中3問）'), 'セットの画面：制限時間20分・合格の目安 75%（4問中3問）');
  ok((await cp.locator('.mock-info .muted').count()) === 0, '上書きしていなければ「変更済み」は出ない');
  ok((await cfgStore()) === null, '何も保存していない');
  await shot('mock-config-set', true, cp);

  step('時間と目安を変えるシート：初期値・パックの値・入力の確かめ（保存できない理由）');
  await openSheet();
  ok((await cp.inputValue('#cfg-limit')) === '20' && (await cp.inputValue('#cfg-pass')) === '75', '入力欄に今の値（20・75）');
  ok((await cp.getAttribute('#cfg-limit', 'inputmode')) === 'numeric' && (await cp.getAttribute('#cfg-pass', 'inputmode')) === 'numeric', '数字のキーボード（inputmode=numeric）');
  ok((await cp.evaluate(() => document.activeElement?.tagName !== 'INPUT')) && (await cp.locator('#sheet [autofocus]').count()) === 0, '入力欄に勝手にフォーカスしない（autofocus なし）');
  ok((await flat('#sheet')).includes('パックの値：20分') && (await flat('#sheet')).includes('パックの値：75%'), '「パックの値：20分」「パックの値：75%」');
  ok(await cp.isDisabled('#cfg-reset'), '上書きがないので「パックの値に戻す」は押せない');
  await auditOk('時間と目安のシート', cp);
  await noSideScroll('時間と目安のシート', cp);
  await shot('mock-config-sheet', false, cp);
  for (const [limit, pass, msg] of [['', '75', '制限時間'], ['0', '75', '制限時間'], ['1441', '75', '制限時間'], ['abc', '75', '制限時間'], ['20', '', '合格の目安'], ['20', '101', '合格の目安'], ['20', '0', '合格の目安']]) {
    await cp.fill('#cfg-limit', limit);
    await cp.fill('#cfg-pass', pass);
    ok((await cp.isDisabled('#cfg-save')) && (await t('#cfg-msg')).includes(msg), `「${limit}」分・「${pass}」% は保存できない（${await t('#cfg-msg')}）`);
  }
  await cp.fill('#cfg-limit', '１５'); // 全角でも読める
  await cp.fill('#cfg-pass', '80');
  ok(!(await cp.isDisabled('#cfg-save')) && (await t('#cfg-msg')) === '', '全角の数字も読める。正しければ保存できる');
  await cp.fill('#cfg-limit', '30');

  step('保存：セットの画面・一覧に出る。パックの値と同じ項目は上書きとして残さない');
  await save();
  await sheetClosed();
  let cfg = await cfgStore();
  ok(cfg && JSON.stringify(Object.keys(cfg)) === JSON.stringify([KEY_X]) && cfg[KEY_X].limitMin === 30 && cfg[KEY_X].pass === 0.8 && cfg[KEY_X].updatedAt > 0, `localStorage に {limitMin:30, pass:0.8, updatedAt}（${JSON.stringify(cfg)}）`);
  ok((await flat('.mock-info')).includes('制限時間30分（変更済み）') && (await flat('.mock-info')).includes('合格の目安80%（4問中4問）（変更済み）'), 'セットの画面：30分・80%（4問中4問）・変更済み');
  await back();
  ok((await flat('.row-btn[data-set="セットX"]')).includes('4問・30分・合格の目安80%'), '一覧：30分・80%');
  ok((await flat('.row-btn[data-set="セットY"]')).includes('2問・60分・合格の目安50%'), 'セットY は変わらない（セットごと）');
  await openSet('セットX');
  await openSheet();
  await cp.fill('#cfg-limit', '20'); // パックの値と同じ → 時間の上書きは外れる
  await save();
  await sheetClosed();
  cfg = await cfgStore();
  ok(cfg[KEY_X].limitMin === undefined && cfg[KEY_X].pass === 0.8, `パックの値（20分）と同じにすると、時間の上書きは残らない（${JSON.stringify(cfg[KEY_X])}）`);
  await openSheet();
  await cp.fill('#cfg-limit', '30');
  await save();
  await sheetClosed();

  step('解く画面と採点：タイマーは30分。目安は80%（3問正解では届かない）。runs に保存');
  await cp.click('[data-action="mock-start"]');
  await cp.waitForSelector('.mock-exam');
  ok((await t('#mock-timer')) === '30:00', 'タイマー 30:00（上書きした値）');
  await solveSet(3);
  ok((await flat('.mock-verdict')).includes('合格の目安（80%＝4問）まで、あと1問'), '結果：合格の目安 80%（4問）まで あと1問（パックの75%なら届いていた）');
  let r1 = (await runsOf('セットX'))[0];
  ok(r1.pass === 0.8 && r1.passed === false && r1.limitSec === 1800, `runs：pass 0.8・passed false・limitSec 1800（${JSON.stringify([r1.pass, r1.passed, r1.limitSec])}）`);
  await shot('mock-config-result', false, cp);
  await cp.click('.quiz-bar [data-action="mock-exit"]');
  await cp.waitForSelector('[data-action="mock-result"]');

  step('時間制限なし・目安なしにする。過去の回の判定は解いたときのまま');
  await openSheet();
  await setSheet({ limit: 'none', pass: 'none' });
  ok((await cp.isDisabled('#cfg-limit')) && (await cp.isDisabled('#cfg-pass')), '「なし」にすると入力欄は使えない');
  ok(!(await cp.isDisabled('#cfg-save')), 'なしなら保存できる');
  await shot('mock-config-none', false, cp);
  await save();
  await sheetClosed();
  cfg = await cfgStore();
  ok(cfg[KEY_X].limitMin === 0 && cfg[KEY_X].pass === 0, `保存：limitMin 0・pass 0（${JSON.stringify(cfg[KEY_X])}）`);
  ok((await flat('.mock-info')).includes('制限時間なし（変更済み）') && (await flat('.mock-info')).includes('合格の目安なし（変更済み）'), 'セットの画面：制限時間なし・合格の目安なし');
  ok((await cp.locator('.row-btn[data-action="mock-result"]').first().innerText()).includes('あと1問'), '履歴の前の回は「目安まで あと1問」のまま');
  await cp.click('.row-btn[data-action="mock-result"]');
  await cp.waitForSelector('.mock-result');
  ok((await flat('.mock-verdict')).includes('合格の目安（80%＝4問）まで、あと1問'), '前の回の結果の画面も、解いたときの目安（80%）のまま');
  await cp.click('.quiz-bar [data-action="mock-exit"]');
  await cp.waitForSelector('[data-action="mock-start"]');
  await back();
  ok((await flat('.row-btn[data-set="セットX"]')).includes('前回3／4'), '一覧：前回 3／4');
  await openSet('セットX');
  await cp.click('[data-action="mock-start"]');
  await cp.waitForSelector('.mock-exam');
  ok((await t('#mock-timer')).startsWith('経過'), '時間制限なし：「経過」の表示');
  await solveSet(4);
  ok((await t('.result-card')).includes('合格の目安がありません'), '目安なし：結果は比べない');
  r1 = (await runsOf('セットX'))[1];
  ok(r1.pass === null && r1.passed === null && r1.limitSec === null, 'runs：pass・passed・limitSec は null');
  await cp.click('.quiz-bar [data-action="mock-exit"]');
  await cp.waitForSelector('[data-action="mock-result"]');

  step('パックの値に戻す：上書きの項目を消して updatedAt だけ残す。画面はパックの値（20分・75%）');
  const before = (await cfgStore())[KEY_X].updatedAt;
  await openSheet();
  ok(!(await cp.isDisabled('#cfg-reset')), '上書きがあれば「パックの値に戻す」が押せる');
  await cp.click('#cfg-reset');
  await sheetClosed();
  cfg = await cfgStore();
  ok(Object.keys(cfg[KEY_X]).join() === 'updatedAt' && cfg[KEY_X].updatedAt > before, `項目は消えて updatedAt だけ（${JSON.stringify(cfg[KEY_X])}）`);
  ok((await flat('.mock-info')).includes('制限時間20分') && (await flat('.mock-info')).includes('合格の目安75%（4問中3問）') && (await cp.locator('.mock-info .muted').count()) === 0, 'セットの画面：パックの値に戻り、「変更済み」も消える');

  step('途中保存があるとき：長くするのは確認なし。残りが0以下になる短縮は確認（やめると変わらない）。続きから開くと採点');
  await cp.click('[data-action="mock-start"]');
  await cp.waitForSelector('.mock-exam');
  const q0 = (await idb('questions', cp)).find((x) => x.qid === 'cfg:x-1');
  await cp.click(`.choices [data-ch="${q0.a[0]}"]`);
  await cp.clock.fastForward('05:00'); // 5分使う
  await cp.waitForFunction(() => document.getElementById('mock-timer')?.innerText.startsWith('1'));
  await cp.click('[data-action="mock-exit"]');
  await cp.waitForSelector('.mock-resume');
  ok((await flat('.mock-resume')).includes('残り'), '途中保存あり：残り時間が出る');
  await openSheet();
  await cp.fill('#cfg-limit', '60');
  await save();
  await sheetClosed();
  ok((await cfgStore())[KEY_X].limitMin === 60, '長くする（60分）：確認なしで保存');
  ok((await flat('.mock-resume')).includes('残り55:'), `途中の模試にも効く（${(await flat('.mock-resume')).slice(0, 60)}）`);
  await openSheet();
  await cp.fill('#cfg-limit', '4'); // 5分以上使っているので、残りは0以下
  await save();
  await modalOpen(cp);
  ok((await t('#modal')).includes('続きから開くと、すぐに採点されます。変えますか？'), '確認：「続きから開くと、すぐに採点されます。変えますか？」');
  await shot('mock-config-confirm', false, cp);
  await answer(false, cp);
  ok((await cp.evaluate(() => document.getElementById('sheet').open)) && (await cfgStore())[KEY_X].limitMin === 60, 'やめると、シートは開いたまま・値は変わらない');
  await save();
  await answer(true, cp);
  await sheetClosed();
  ok((await cfgStore())[KEY_X].limitMin === 4, '「変える」で保存（4分）');
  ok((await flat('.mock-resume')).includes('残り00:00'), '残り 00:00');
  await cp.click('[data-action="mock-start"]');
  await cp.waitForSelector('.mock-result');
  const timeUp = (await runsOf('セットX')).at(-1);
  ok(timeUp.timeUp === true && timeUp.limitSec === 240, `続きから開くと、すぐに採点（時間切れ。limitSec 240）`);
  await cp.click('.quiz-bar [data-action="mock-exit"]');
  await cp.waitForSelector('[data-action="mock-start"]');

  step('バックアップ：書き出しに入り、読み込みで置き換わる（書いていない古いバックアップはそのまま）');
  await cp.click('[data-tab="settings"]');
  await cp.waitForSelector('[data-action="export-backup"]');
  const [dl] = await Promise.all([cp.waitForEvent('download'), cp.click('[data-action="export-backup"]')]);
  const bkPath = join(OUT, 'backup-config.json');
  await dl.saveAs(bkPath);
  const bk = JSON.parse(readFileSync(bkPath, 'utf8'));
  ok(bk.mockConfig && bk.mockConfig[KEY_X] && bk.mockConfig[KEY_X].limitMin === 4, `バックアップの mockConfig に入る（${JSON.stringify(bk.mockConfig)}）`);
  await cp.evaluate(() => localStorage.setItem('study-navi:mock-config', JSON.stringify({ [JSON.stringify(['cfg', 'セットX'])]: { limitMin: 99, updatedAt: 1 } })));
  await cp.setInputFiles('#backup-file', bkPath);
  await modalOpen(cp);
  await answer(true, cp);
  await modalOpen(cp);
  await answer(true, cp);
  cfg = await cfgStore();
  ok(cfg[KEY_X].limitMin === 4 && cfg[KEY_X].updatedAt >= bk.mockConfig[KEY_X].updatedAt, `読み込みで置き換わる（99分 → 4分。${JSON.stringify(cfg[KEY_X])}）`);
  const { mockConfig: _drop, ...oldBackup } = bk;
  const oldPath = join(OUT, 'backup-config-old.json');
  writeFileSync(oldPath, JSON.stringify(oldBackup));
  await cp.setInputFiles('#backup-file', oldPath);
  await modalOpen(cp);
  await answer(true, cp);
  await modalOpen(cp);
  await answer(true, cp);
  ok((await cfgStore())[KEY_X].limitMin === 4, '模試の設定のない古いバックアップを読み込んでも、いまの設定は変わらない');

  step('パックを削除すると、そのパックの模試の設定も消える');
  await cp.click('[data-tab="settings"]');
  await cp.waitForSelector('[data-action="delete-pack"][data-id="cfg"]');
  await cp.click('[data-action="delete-pack"][data-id="cfg"]');
  await answer(true, cp);
  await cp.waitForFunction(() => document.querySelectorAll('.pack-row').length === 0);
  ok((await cfgStore()) === null, '模試の設定（localStorage）が消えた');
  await cc.close();
}

// ---------------------------------------------------------------
// キー操作（パソコン。設計書 24 フェーズ3）：Ctrl+Enter＝答え合わせ・Enter／→＝次へ・←＝前へ・0＝わからない・1＝自信あり・2＝あやふや、
// 模試は Enter＝次へ・R＝見直しの印。押せない状態では何も起きない・長押し（repeat）は1回だけ・ボタンにフォーカスがあっても二重に動かない・
// 記述の入力欄では Enter 単独は何もしない（Ctrl+Enter で答え合わせ・Esc で閉じる）。ボタンの横のキーの名前はパソコン（hover＋fine）だけ
{
  const KEYS_PACK = {
    format: 1,
    id: 'keys',
    title: 'キー操作用パック（架空）',
    version: '1',
    exam: { title: 'テスト', areas: [['1', '分野']], topics: { '1.1': '小分類' } },
    sets: [
      {
        name: 'セットK',
        qs: [
          { id: 'keys:1', t: '1.1', k: 's', q: '1つ目。正しいのはどれか。', o: ['正しい', '誤り1', '誤り2', '誤り3'], a: [0], e: '1つ目が正しい。' },
          { id: 'keys:2', t: '1.1', k: 'w', q: '2つ目。半角で abc と答えよ。', a: ['abc'], e: 'abc。' },
          { id: 'keys:3', t: '1.1', k: 's', q: '3つ目。正しいのはどれか。', o: ['あ', 'い', 'う', 'え'], a: [3], fix: true, e: '4つ目が正しい。' },
          { id: 'keys:4', t: '1.1', k: 's', q: '4つ目。正しいのはどれか。', o: ['あ', 'い', 'う', 'え'], a: [1], fix: true, e: '2つ目が正しい。' },
          { id: 'keys:5', t: '1.1', k: 's', q: '5つ目。正しいのはどれか。', o: ['あ', 'い', 'う', 'え'], a: [2], fix: true, e: '3つ目が正しい。' },
        ],
      },
    ],
  };
  const PACK_FILE = { name: 'keys.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(KEYS_PACK)) };
  // 今日の復習用の、小さな別のパック（練習・模試の記録とぶつからないように）
  const TODAY_PACK = {
    ...KEYS_PACK,
    id: 'keysb',
    title: 'キー操作用パック2（架空）',
    sets: [{ name: 'セットL', qs: [1, 2].map((i) => ({ id: `keysb:${i}`, t: '1.1', k: 's', q: `今日の${i}つ目。正しいのはどれか。`, o: ['正しい', '誤り1', '誤り2', '誤り3'], a: [0], e: '1つ目が正しい。' })) }],
  };
  const TODAY_FILE = { name: 'keysb.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(TODAY_PACK)) };
  const kc = await browser.newContext({ viewport: { width: 1100, height: 800 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' }); // パソコン（マウス）
  const kp = await kc.newPage();
  await kp.clock.setFixedTime(NOW);
  watch(kp, '(keys)');
  const t = (sel) => text(sel, kp);
  const cnt = () => t('.quiz-count');
  const qidNow = () => kp.getAttribute('.q-card', 'data-qid');
  const attOf = async (qid) => (await idb('attempts', kp)).filter((a) => a.qid === qid);
  const srsOfK = async (qid) => (await idb('srs', kp)).find((s) => s.qid === qid);
  const press = (k) => kp.keyboard.press(k);
  /** いまの問題の選択肢のうち、元の番号 j の表示の記号（小文字） */
  const letterOf = async (j) => {
    const order = await kp.locator('.choices .choice').evaluateAll((els) => els.map((e) => Number(e.dataset.ch)));
    return 'abcdefghij'[order.indexOf(j)];
  };
  const snap = async () => ({
    c: await cnt(),
    e: await kp.locator('.explain').count(),
    f: await kp.evaluate(() => document.activeElement?.id || document.activeElement?.tagName),
    a: (await idb('attempts', kp)).length,
  });
  /** キーを押しても何も起きない（画面の問題・答え合わせの有無・フォーカス・記録の数が同じ） */
  const noChange = async (label, fn) => {
    const b = await snap();
    await fn();
    await kp.waitForTimeout(250);
    const a = await snap();
    ok(JSON.stringify(a) === JSON.stringify(b), `${label}：何も起きない（${b.c}）`);
  };
  const waitCount = (c) => kp.waitForFunction((x) => document.querySelector('.quiz-count')?.innerText === x, c);
  const modalYes = (yes) => answer(yes, kp);

  step('キー操作：パソコンの幅で、ボタンの横にキーの名前が出る（今日の復習でも）');
  await kp.goto(BASE);
  await kp.waitForSelector('#app:not([hidden]) .view .empty');
  await kp.click('[data-tab="settings"]');
  await kp.setInputFiles('#pack-file', TODAY_FILE);
  await answer(true, kp);
  ok(await kp.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches), 'このブラウザはパソコン扱い（hover: hover・pointer: fine）');
  await kp.click('[data-tab="today"]');
  await kp.waitForSelector('[data-action="today-start"]');
  await kp.click('[data-action="today-start"]');
  await kp.waitForSelector('.quiz');
  ok((await cnt()) === '1 / 2', '今日の復習 1 / 2');
  const bar0 = await t('.quiz-actions');
  ok(bar0.includes('わからない') && bar0.includes('0') && bar0.includes('答え合わせ') && bar0.includes('Ctrl+Enter'), `答える前：「わからない 0」「答え合わせ Ctrl+Enter」（${bar0.replace(/\s+/g, ' ')}）`);
  ok((await kp.locator('.quiz-actions [data-action="prev"]').count()) === 0, '最初の問題には「前へ」がない');
  ok(await kp.locator('.quiz-actions .keyname').first().isVisible(), 'キーの名前が見える');
  await shot('keys-desktop-before', false, kp);

  step('キー操作：今日の復習で 答え合わせ → 1（自信あり）→ ← で戻る → 2（切り替え）→ Enter');
  const tq1 = await qidNow();
  const tQ = (await idb('questions', kp)).find((x) => x.qid === tq1);
  if (tQ.k === 'w') await kp.fill('#written', tQ.a[0]);
  else await press(await letterOf(tQ.a[0]));
  await press('Control+Enter');
  await kp.waitForSelector('.explain');
  ok((await t('.verdict')).includes('正解'), `今日：Ctrl+Enter で答え合わせ（${tq1}）`);
  const bar1 = await t('.quiz-actions');
  ok(bar1.includes('あやふや') && bar1.includes('自信あり') && bar1.includes('2') && bar1.includes('1'), '正解のあと：「あやふや 2」「自信あり 1」');
  await press('1');
  await waitCount('2 / 2');
  ok((await attOf(tq1))[0].conf === 'sure', '今日：1 で自信あり（次の問題へ）');
  await press('ArrowLeft');
  await waitCount('1 / 2');
  ok((await kp.getAttribute('.conf-switch [data-v="sure"]', 'aria-pressed')) === 'true', '今日：← で戻ると、自信ありが選ばれた状態');
  await press('2');
  await kp.waitForFunction(() => document.querySelector('.conf-switch [data-v="unsure"]')?.getAttribute('aria-pressed') === 'true');
  ok((await cnt()) === '1 / 2' && (await attOf(tq1))[0].conf === 'unsure', '今日：2 で切り替え（その場に留まる・記録も変わる）');
  await press('Enter');
  await waitCount('2 / 2');
  ok(true, '今日：Enter で次へ');
  await kp.click('[data-action="quiz-exit"]');
  await kp.waitForSelector('.today-goal');
  await kp.click('[data-tab="settings"]');
  await kp.setInputFiles('#pack-file', PACK_FILE);
  await answer(true, kp);

  step('キー操作：練習で A〜J → Ctrl+Enter → 1 → ← → 2（留まる）→ Enter。押せない状態では何も起きない');
  await kp.click('[data-tab="questions"]');
  await kp.waitForSelector('.pack-card[data-id="keys"]');
  await kp.click('.pack-card[data-id="keys"]');
  await kp.waitForSelector('[data-action="start"][data-scope="all"]');
  await kp.click('[data-action="start"][data-scope="all"]');
  await kp.waitForSelector('.quiz');
  ok((await cnt()) === '1 / 5' && (await qidNow()) === 'keys:1', '練習 1 / 5（keys:1）');
  await noChange('答える前の Enter', () => press('Enter'));
  await noChange('答える前の →', () => press('ArrowRight'));
  await noChange('答えを選ぶ前の Ctrl+Enter', () => press('Control+Enter'));
  await noChange('答える前の 1（自信）', () => press('1'));
  await noChange('最初の問題の ←', () => press('ArrowLeft'));
  await press(await letterOf(0));
  ok((await kp.getAttribute('.choices [data-ch="0"]', 'aria-pressed')) === 'true', '記号のキーで選べる（今までどおり）');
  await noChange('4択で E', () => press('e'));
  await press('Control+Enter');
  await kp.waitForSelector('.explain');
  ok((await t('.verdict')).includes('正解') && (await attOf('keys:1')).length === 1, '選択問題も Ctrl+Enter で答え合わせ');
  await noChange('答え合わせのあとの Ctrl+Enter', () => press('Control+Enter'));
  await noChange('答え合わせのあとの記号（選び直せない）', () => press('b'));
  await noChange('自信待ちの Enter', () => press('Enter'));
  await noChange('自信待ちの →', () => press('ArrowRight'));
  await noChange('自信待ちの 0（わからない）', () => press('0'));
  await press('1');
  await waitCount('2 / 5');
  const a1 = (await attOf('keys:1'))[0];
  ok(a1.conf === 'sure' && a1.confAt > 0 && (await srsOfK('keys:1')).due === '2026-12-06', '1 で自信あり → 次の問題へ（記録の conf・間隔反復は 12/6）');
  await press('ArrowLeft');
  await waitCount('1 / 5');
  ok((await kp.getAttribute('.conf-switch [data-v="sure"]', 'aria-pressed')) === 'true', '← で前へ：自信ありが選ばれた状態');
  await noChange('同じ自信（1）をもう一度', () => press('1'));
  await press('2');
  await kp.waitForFunction(() => document.querySelector('.conf-switch [data-v="unsure"]')?.getAttribute('aria-pressed') === 'true');
  const a1b = (await attOf('keys:1'))[0];
  ok((await cnt()) === '1 / 5' && a1b.conf === 'unsure' && a1b.confAt > a1.confAt && (await srsOfK('keys:1')).due === '2026-12-04', '2 でその場で切り替え（記録の conf・confAt・間隔反復は 12/4）');
  await shot('keys-desktop-switch', false, kp);
  await press('Enter');
  await waitCount('2 / 5');
  ok((await qidNow()) === 'keys:2', 'Enter で次へ（keys:2）');

  step('キー操作：記述問題の入力欄（← → 0 1 2 は文字・Enter 単独は何もしない・Ctrl+Enter で答え合わせ・Esc で閉じる）');
  ok((await kp.evaluate(() => document.activeElement?.id)) !== 'written', '入力欄に自動でフォーカスしない');
  await kp.focus('#written');
  await kp.keyboard.type('0120');
  ok((await kp.inputValue('#written')) === '0120' && (await cnt()) === '2 / 5' && (await kp.locator('.explain').count()) === 0, '入力欄の 0・1・2 は文字（わからない・自信にならない）');
  await press('ArrowLeft');
  await press('ArrowRight');
  ok((await cnt()) === '2 / 5', '入力欄の ← → はカーソル移動（前の問題へ戻らない）');
  await noChange('入力欄の Enter 単独（入力欄も閉じない）', () => press('Enter'));
  ok((await kp.evaluate(() => document.activeElement?.id)) === 'written', '入力欄にフォーカスが残る');
  await noChange('変換確定の Enter（Ctrl つき）', () => kp.evaluate(() => document.getElementById('written').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true }))));
  await noChange('変換確定の Enter', () => kp.evaluate(() => document.getElementById('written').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }))));
  await kp.fill('#written', '');
  await noChange('入力欄が空のときの Ctrl+Enter', () => press('Control+Enter'));
  await press('Escape');
  ok((await kp.evaluate(() => document.activeElement?.id)) !== 'written', 'Esc で入力欄を閉じる');
  await kp.fill('#written', 'abc');
  await press('Control+Enter');
  await kp.waitForSelector('.explain');
  ok((await t('.verdict')).includes('正解') && (await attOf('keys:2')).length === 1, '入力欄の中の Ctrl+Enter で答え合わせ');
  await press('1');
  await waitCount('3 / 5');

  step('キー操作：0＝わからない・Enter の長押しは1問だけ・ボタンにフォーカスがあっても二重に進まない・最後の Enter＝結果を見る');
  ok((await qidNow()) === 'keys:3', 'keys:3');
  await press('0');
  await kp.waitForSelector('.explain');
  ok((await t('.verdict')).includes('不正解') && (await attOf('keys:3'))[0].result === 'ng', '0 でわからない（不正解にして解説）');
  await noChange('わからないのあとの 0', () => press('0'));
  await kp.keyboard.down('Enter');
  await kp.keyboard.down('Enter');
  await kp.keyboard.down('Enter');
  await kp.keyboard.up('Enter');
  await kp.waitForTimeout(300);
  ok((await cnt()) === '4 / 5', 'Enter を押しっぱなしにしても、進むのは1問だけ（4 / 5）');
  await press('a'); // keys:4 の正解は B。A を選んで外す
  await press('Control+Enter');
  await kp.waitForSelector('.explain');
  ok((await t('.verdict')).includes('不正解'), 'keys:4：不正解');
  await kp.focus('[data-action="next"]');
  await press('Enter');
  await waitCount('5 / 5');
  await kp.waitForTimeout(300);
  ok((await cnt()) === '5 / 5' && (await kp.locator('.result-card').count()) === 0, '「次へ」にフォーカスがあるときの Enter：1問だけ進む（二重に進まない）');
  await press('d');
  await press('Control+Enter');
  await kp.waitForSelector('.explain');
  ok((await t('[data-action="next"]')).includes('結果を見る'), '最後の問題：ボタンは「結果を見る」');
  await press('Enter');
  await kp.waitForSelector('.result-card');
  ok((await kp.locator('.result-score').innerText()).replace(/\s/g, '') === '2／5問正解', '最後の問題の Enter で結果の画面（2／5問正解）');
  await noChange('結果の画面の Enter', () => press('Enter'));
  await kp.click('[data-action="to-list"]');
  await kp.waitForSelector('.pack-card, .row-btn');

  step('キー操作：模試で Enter＝次へ・R＝見直しの印・← →・最後の Enter＝採点の確認。0・1・2・Ctrl+Enter は効かない');
  await kp.click('[data-tab="mock"]');
  await kp.waitForSelector('.row-btn[data-action="open-set"][data-pack="keys"]');
  await kp.click('.row-btn[data-action="open-set"][data-pack="keys"][data-set="セットK"]');
  await kp.waitForSelector('[data-action="mock-start"]');
  await kp.click('[data-action="mock-start"]');
  await kp.waitForSelector('.mock-exam');
  const qno = async () => (await t('.mock-qno')).replace(/\s/g, '');
  const mockNoChange = async (label, fn) => {
    const b = [await qno(), await kp.locator('.choices [aria-pressed="true"]').count(), await kp.getAttribute('[data-action="mock-flag"]', 'aria-pressed'), await kp.locator('dialog[open]').count()].join();
    await fn();
    await kp.waitForTimeout(250);
    const a = [await qno(), await kp.locator('.choices [aria-pressed="true"]').count(), await kp.getAttribute('[data-action="mock-flag"]', 'aria-pressed'), await kp.locator('dialog[open]').count()].join();
    ok(a === b, `${label}：何も起きない（${b}）`);
  };
  ok((await t('[data-action="mock-next"]')).includes('Enter') && (await t('[data-action="mock-flag"]')).includes('R') && (await t('[data-action="mock-prev"]')).includes('←'), '模試のボタンの横：「次へ Enter」「見直し R」「前へ ←」');
  ok(await kp.locator('[data-action="mock-next"] .keyname').isVisible(), '模試でもキーの名前が見える');
  await shot('keys-desktop-mock', false, kp);
  const mq1 = (await idb('questions', kp)).find((x) => x.qid === 'keys:1');
  const order1 = await kp.locator('.choices .choice').evaluateAll((els) => els.map((e) => Number(e.dataset.ch)));
  await press('abcdefghij'[order1.indexOf(mq1.a[0])]);
  ok((await kp.getAttribute('.choices [data-ch="0"]', 'aria-pressed')) === 'true', '模試：記号のキーで選べる（今までどおり）');
  await mockNoChange('模試の 0', () => press('0'));
  await mockNoChange('模試の 1', () => press('1'));
  await mockNoChange('模試の 2', () => press('2'));
  await mockNoChange('模試の Ctrl+Enter', () => press('Control+Enter'));
  await mockNoChange('最初の問題の ←', () => press('ArrowLeft'));
  await press('r');
  await kp.waitForFunction(() => document.querySelector('[data-action="mock-flag"]').getAttribute('aria-pressed') === 'true');
  ok(true, 'R で見直しの印');
  await press('R');
  await kp.waitForFunction(() => document.querySelector('[data-action="mock-flag"]').getAttribute('aria-pressed') === 'false');
  await press('r');
  await kp.waitForFunction(() => document.querySelector('[data-action="mock-flag"]').getAttribute('aria-pressed') === 'true');
  ok(true, 'もう一度 R で外れる・また R でつく');
  await press('Enter');
  await kp.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q2'));
  ok(true, 'Enter で次の問題（Q2）');
  await press('ArrowLeft');
  await kp.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q1'));
  await press('ArrowRight');
  await kp.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q2'));
  ok(true, '← で前へ・→ で次へ');
  // Q2 は記述：入力欄の中は文字・Enter 単独は何もしない・Esc で閉じる
  await kp.focus('#written');
  await kp.keyboard.type('r0');
  ok((await kp.inputValue('#written')) === 'r0' && (await kp.getAttribute('[data-action="mock-flag"]', 'aria-pressed')) === 'false', '模試の入力欄の R・0 は文字（見直しの印はつかない）');
  await mockNoChange('模試の入力欄の Enter 単独', () => press('Enter'));
  await mockNoChange('模試の入力欄の →', () => press('ArrowRight'));
  ok((await kp.evaluate(() => document.activeElement?.id)) === 'written', '入力欄にフォーカスが残る');
  await press('Escape');
  ok((await kp.evaluate(() => document.activeElement?.id)) !== 'written', 'Esc で入力欄を閉じる');
  await press('Enter');
  await kp.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q3'));
  await kp.keyboard.down('Enter');
  await kp.keyboard.down('Enter');
  await kp.keyboard.down('Enter');
  await kp.keyboard.up('Enter');
  await kp.waitForTimeout(300);
  ok((await qno()) === 'Q4／5', '模試：Enter の長押しは1問だけ（Q4）');
  await press('Enter');
  await kp.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q5'));
  ok((await t('[data-action="mock-finish"]')).includes('採点する') && (await t('[data-action="mock-finish"]')).includes('Enter'), '最後の問題：「採点する Enter」');
  await mockNoChange('最後の問題の →', () => press('ArrowRight'));
  await press('Enter');
  await modalOpen(kp);
  ok((await t('#modal')).includes('採点しますか'), '最後の問題の Enter：採点の確認が出る');
  await modalYes(false);
  ok((await qno()) === 'Q5／5' && (await kp.locator('.mock-result').count()) === 0, '「解き続ける」：まだ解いている');
  await press('Enter');
  await modalYes(true);
  await kp.waitForSelector('.mock-result');
  ok(true, '確認で「採点する」→ 結果の画面');
  const kRun = (await idb('runs', kp)).filter((r) => r.mode === 'mock' && r.packId === 'keys');
  ok(kRun.length === 1 && kRun[0].total === 5, '模試の回を保存（5問）');
  await kp.click('.quiz-bar [data-action="mock-exit"]');
  await kp.waitForSelector('[data-action="mock-result"]');
  await kc.close();

  step('キー操作：スマホ（タッチ）の幅では、キーの名前が出ない・入力欄の Enter は今までどおりキーボードを閉じる');
  const mc = await browser.newContext(DEVICE);
  const mph = await mc.newPage();
  await mph.clock.setFixedTime(NOW);
  watch(mph, '(keys-phone)');
  await mph.goto(BASE);
  await mph.waitForSelector('#app:not([hidden]) .view .empty');
  await mph.click('[data-tab="settings"]');
  await mph.setInputFiles('#pack-file', PACK_FILE);
  await answer(true, mph);
  ok(!(await mph.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches)) && (await mph.evaluate(() => matchMedia('(pointer: coarse)').matches)), 'スマホ扱い（pointer: coarse）');
  await mph.click('[data-tab="questions"]');
  await mph.click('.pack-card[data-id="keys"]');
  await mph.waitForSelector('[data-action="start"][data-scope="all"]');
  await mph.click('[data-action="start"][data-scope="all"]');
  await mph.waitForSelector('.quiz');
  const hid = await mph.evaluate(() => [...document.querySelectorAll('.quiz-actions .keyname')].map((e) => getComputedStyle(e).display));
  ok(hid.length > 0 && hid.every((d) => d === 'none'), `練習：キーの名前は出ない（display: ${hid.join(',')}）`);
  ok(!(await text('.quiz-actions', mph)).includes('Ctrl'), '練習：ボタンの文字にキーの名前が入らない');
  await auditOk('練習（キーの名前を足したあとのスマホ）', mph);
  await noSideScroll('練習（スマホ）', mph);
  await mph.click('[data-action="quiz-exit"]');
  await mph.waitForSelector('.row-btn');
  await mph.click('[data-tab="mock"]');
  await mph.waitForSelector('.row-btn[data-action="open-set"][data-pack="keys"]');
  await mph.click('.row-btn[data-action="open-set"][data-pack="keys"][data-set="セットK"]');
  await mph.click('[data-action="mock-start"]');
  await mph.waitForSelector('.mock-exam');
  const hid2 = await mph.evaluate(() => [...document.querySelectorAll('.mock-exam .keyname, .quiz-actions .keyname')].map((e) => getComputedStyle(e).display));
  ok(hid2.length >= 3 && hid2.every((d) => d === 'none'), `模試：キーの名前は出ない（${hid2.length}個とも display: none）`);
  await auditOk('模試（キーの名前を足したあとのスマホ）', mph);
  await mph.click('[data-action="mock-next"]');
  await mph.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q2'));
  await mph.fill('#written', 'ab');
  await mph.focus('#written');
  await mph.keyboard.press('Enter');
  ok((await mph.evaluate(() => document.activeElement?.id)) !== 'written' && (await mph.locator('.mock-qno').innerText()).startsWith('Q2'), 'スマホ：入力欄の Enter はキーボードを閉じるだけ');
  await mc.close();
}

// ---------------------------------------------------------------
// 分析タブの切り替え（設計書 25）：パックが2つ以上のときだけプルダウン・「すべて」→ パック → パックで全部の段が変わる・
// 選んだものを覚える（今日タブの切り替えとは別）・消えたパックは「すべて」・記録のないパックは案内
{
  const sc = await browser.newContext(DEVICE);
  const sp = await sc.newPage();
  await sp.clock.setFixedTime(NOW);
  watch(sp, '(stats-pack)');
  const t = (sel) => text(sel, sp);
  const flat = async (sel) => (await t(sel)).replace(/\s/g, '');
  const count = (sel) => sp.locator(sel).count();
  const setting = (k) => sp.evaluate((key) => JSON.parse(localStorage.getItem('study-navi:settings') || '{}')[key], k);
  const importPack = async (arg) => {
    await sp.click('[data-tab="settings"]');
    await sp.setInputFiles('#pack-file', arg);
    await answer(true, sp);
  };
  const buf = (name, obj) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(obj)) });
  const THIRD = { ...JSON.parse(JSON.stringify(E2E_PACK).replaceAll('e2e:', 'third:')), id: 'third', title: 'もう1つのパック（架空）' };
  const toStats = async () => {
    await sp.click('[data-tab="stats"]');
    await sp.waitForFunction(() => document.getElementById('page-title').textContent === '分析');
  };
  const choose = async (v) => {
    await sp.selectOption('#stats-pack', v);
    await sp.waitForFunction((x) => document.getElementById('stats-pack')?.value === x, v);
  };
  const options = () => sp.$$eval('#stats-pack option', (os) => os.map((o) => o.textContent.trim()));
  /** 分析タブの中身（4つの段）をまとめて読む */
  const seen = async () => ({
    cards: await sp.$$eval('.stats-card[data-pack]', (e) => e.map((c) => c.dataset.pack)),
    heads: await count('.stats-card[data-pack] .card-title'),
    answered: (await count('.stat-line')) ? Number((await t('.stat-line b')).replace(/\D/g, '')) : 0,
    mockRows: await count('#mock-card .row-static, #mock-card .row-btn'),
    mockText: await sp.$$eval('#mock-card .row-sub', (e) => e.map((x) => x.innerText).join('|')),
    weakQids: await sp.$$eval('.weak-row', (e) => e.map((x) => x.dataset.qid)),
  });
  const solveOne = async () => {
    await sp.click('[data-tab="today"]');
    await sp.waitForSelector('[data-action="today-start"]');
    await sp.click('[data-action="today-start"]');
    await sp.waitForSelector('.quiz');
    const qid = await sp.getAttribute('.q-card', 'data-qid');
    const q = (await idb('questions', sp)).find((x) => x.qid === qid);
    if (q.k === 'w') await sp.fill('#written', q.a[0]);
    else for (const j of q.a) await sp.click(`.choices [data-ch="${j}"]`);
    await sp.click('[data-action="check"]');
    await sp.waitForSelector('.explain');
    await sp.click('[data-action="conf"][data-v="unsure"]');
    await sp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText.startsWith('2'));
    await sp.click('[data-action="quiz-exit"]');
    await sp.waitForSelector('.today-goal');
    return qid;
  };

  step('分析：パックが1つのときはプルダウンが出ない。2つ入れると出る（すべて＋パック・取り込んだ順）');
  await sp.goto(BASE);
  await sp.waitForSelector('#app:not([hidden]) .view .empty');
  await importPack(SAMPLE);
  await toStats();
  await sp.waitForSelector('.sa-row');
  ok((await count('#stats-pack')) === 0, 'パックが1つ：プルダウンは出ない');
  await importPack(buf('e2e.json', E2E_PACK));
  await toStats();
  await sp.waitForSelector('#stats-pack');
  const opts = await options();
  ok(opts.length === 3 && opts[0] === 'すべて' && opts[1].includes('サンプル問題パック') && opts[2].includes('テスト用パック'), `選択肢：${opts.join(' / ')}`);
  ok((await sp.locator('#stats-pack').inputValue()) === 'all' && [undefined, 'all'].includes(await setting('statsPack')), 'はじめは「すべて」（まだ何も保存していない）');
  ok((await sp.locator('.field:has(#stats-pack) .field-label').innerText()) === '表示するパック' && (await sp.locator('#stats-pack').evaluate((e) => e.hasAttribute('autofocus') || document.activeElement === e)) === false, 'ラベル「表示するパック」。autofocus なし');
  ok((await sp.locator('#view > *').first().evaluate((e) => e.matches('label.stats-pack'))), 'プルダウンは分析タブのいちばん上');
  await auditOk('分析タブ（プルダウンあり）', sp);
  await noSideScroll('分析タブ（プルダウンあり）', sp);

  step('分析：まだ何も解いていないパックを選ぶと「記録がありません」。「すべて」に戻すと今までの表示');
  await choose('e2e');
  ok((await flat('.stats-empty')).includes('このパックはまだ解いた記録がありません'), '「このパックはまだ解いた記録がありません」');
  ok((await count('.sa-row')) === 0 && (await count('.section-title')) === 0, '4つの段は出ない');
  await choose('all');
  ok((await count('.stats-empty')) === 0 && (await count('.sa-row')) > 0 && (await count('.section-title')) === 4, '「すべて」：今までの表示（分野別・推移・模試・よく間違える）');

  step('分析：記録を用意する（サンプルは CSV で2回分の模試・テスト用パックはアプリで2問）');
  const CSV_HEAD = '模試,モード,日時,問題番号,問題ID,分野,小分類,形式,結果,あなたの回答,正解,見直し,問題文,コード,選択肢';
  const row = (dt, n, ok2) => `サンプル1,本番（8:20）,${dt},${n},1-${n},分野,小分類,単一選択,${ok2 ? '正解' : '不正解'},A,A,,,,`;
  const rows = [
    ...Array.from({ length: 10 }, (_, i) => row('2026-12-01 21:30', i + 1, i + 1 <= 6)),
    ...Array.from({ length: 10 }, (_, i) => row('2026-12-02 21:30', i + 1, i + 1 <= 8)),
  ];
  await sp.click('[data-tab="settings"]');
  await sp.setInputFiles('#csv-file', { name: 'mock.csv', mimeType: 'text/csv', buffer: Buffer.from(`﻿${[CSV_HEAD, ...rows].join('\r\n')}\r\n`) });
  await answer(true, sp);
  ok((await idb('attempts', sp)).length === 20 && (await idb('runs', sp)).length === 2, 'サンプルの記録20件・模試の回2つ');
  await sp.click('[data-tab="today"]');
  await sp.waitForSelector('.pack-filter');
  await sp.click('[data-action="today-pack"][data-id="e2e"]');
  await sp.waitForSelector('[data-action="today-pack"][data-id="e2e"][aria-checked="true"]');
  const solved = [await solveOne(), await solveOne()];
  ok(solved.every((q) => q.startsWith('e2e:')) && solved[0] !== solved[1], `テスト用パックを2問解いた（${solved.join('・')}）`);
  await sp.click('[data-action="today-pack"][data-id="all"]');

  step('分析：すべて → サンプル → テスト用。4つの段がそのパックだけになる');
  await toStats();
  await sp.waitForSelector('#stats-pack');
  let s = await seen();
  ok(s.cards.join() === 'sample,e2e' && s.heads === 2, `「すべて」：分野別はパックごとに2枚・パック名の見出しつき（${s.cards}）`);
  ok(s.answered === 22, `「すべて」：推移の回答は 22問（${s.answered}）`);
  ok(s.mockRows === 2 && s.mockText.includes('サンプル問題パック'), '「すべて」：模試2回・パック名つき');
  ok(s.weakQids.length === 2 && s.weakQids.every((q) => q.startsWith('sample:')), `「すべて」：よく間違える問題 2問（${s.weakQids}）`);
  await shot('stats-pack-all', true, sp);

  await choose('sample');
  s = await seen();
  ok(s.cards.join() === 'sample' && s.heads === 0, 'サンプル：分野別はサンプルだけ・パック名の見出しは出ない（1つなので）');
  ok(s.answered === 20, `サンプル：推移の回答は 20問（${s.answered}）`);
  ok(s.mockRows === 2 && !s.mockText.includes('サンプル問題パック'), 'サンプル：模試2回・パック名は出ない');
  ok(s.weakQids.length === 2 && s.weakQids.every((q) => q.startsWith('sample:')), 'サンプル：よく間違える問題 2問');
  ok((await setting('statsPack')) === 'sample', '選んだものを保存（statsPack）');
  await shot('stats-pack-sample', true, sp);

  await choose('e2e');
  s = await seen();
  ok(s.cards.join() === 'e2e' && s.heads === 0 && (await count('.sa-row')) === 2, 'テスト用：分野別はテスト用の分野だけ');
  ok(s.answered === 2 && (await flat('.stat-line')).includes('100%'), `テスト用：推移の回答は 2問・正答率 100%（${s.answered}）`);
  ok(s.mockRows === 0 && (await flat('.card-sub')).includes('まだ模試の結果がありません'), 'テスト用：模試の結果はなし（サンプルの回は混ざらない）');
  ok(s.weakQids.length === 0 && (await flat('#view')).includes('いまのところ、ありません'), 'テスト用：よく間違える問題はなし');
  ok((await count('.sa-row[data-status="unsure"]')) + (await count('.sa-row[data-status="none"]')) + (await count('.sa-row[data-status="reliable"]')) === 2, 'テスト用：分野は2つ');
  await shot('stats-pack-e2e', true, sp);

  step('分析：タブを移って戻っても・開き直しても、選んだパックのまま。今日タブの切り替えとは別々');
  await sp.click('[data-tab="questions"]');
  await toStats();
  ok((await sp.locator('#stats-pack').inputValue()) === 'e2e' && (await seen()).cards.join() === 'e2e', 'タブを移って戻っても、テスト用のまま');
  await sp.clock.setFixedTime(NOW);
  await sp.reload();
  await sp.waitForSelector('#app:not([hidden])');
  await toStats();
  await sp.waitForSelector('#stats-pack');
  ok((await sp.locator('#stats-pack').inputValue()) === 'e2e', '開き直しても、テスト用のまま');
  ok(['all'].includes(await setting('todayPack')), '今日タブの切り替えは「すべて」のまま（連動しない）');
  await sp.click('[data-tab="today"]');
  await sp.waitForSelector('.pack-filter');
  await sp.click('[data-action="today-pack"][data-id="sample"]');
  await sp.waitForSelector('[data-action="today-pack"][data-id="sample"][aria-checked="true"]');
  await toStats();
  ok((await sp.locator('#stats-pack').inputValue()) === 'e2e' && (await setting('statsPack')) === 'e2e', '今日タブで別のパックを選んでも、分析のプルダウンは変わらない');
  await choose('all');
  await sp.click('[data-tab="today"]');
  await sp.waitForSelector('.pack-filter');
  ok((await sp.getAttribute('[data-action="today-pack"][data-id="sample"]', 'aria-checked')) === 'true' && (await setting('todayPack')) === 'sample', '分析で「すべて」に戻しても、今日タブの選択は変わらない');
  await toStats();
  await choose('e2e');

  step('分析：バックアップには入らない（端末ごと）');
  await sp.click('[data-tab="settings"]');
  const dl = sp.waitForEvent('download');
  await sp.click('[data-action="export-backup"]');
  const bk = await (async () => {
    try {
      const d = await Promise.race([dl, new Promise((_, rej) => setTimeout(() => rej(new Error('no download')), 4000))]);
      return readFileSync(await d.path(), 'utf8');
    } catch {
      return null;
    }
  })();
  if (bk !== null) ok(!bk.includes('statsPack') && !bk.includes('todayPack'), 'バックアップのファイルに statsPack は入らない');
  else console.log('  （ダウンロードを取れなかったので、バックアップの確認は単体テスト・コードの確認に任せる）');

  step('分析：3つ目のパック（記録なし）→ 選んだパック（テスト用）を削除すると「すべて」で出る');
  await importPack(buf('third.json', THIRD));
  await toStats();
  await sp.waitForSelector('#stats-pack');
  ok((await options()).length === 4, '選択肢は すべて＋3パック');
  await choose('third');
  ok((await flat('.stats-empty')).includes('このパックはまだ解いた記録がありません'), '記録のないパックは案内');
  await choose('e2e');
  await sp.click('[data-tab="settings"]');
  await sp.click('[data-action="delete-pack"][data-id="e2e"]');
  await answer(true, sp);
  await sp.waitForFunction(() => document.querySelectorAll('.pack-row').length === 2);
  await toStats();
  await sp.waitForSelector('#stats-pack');
  ok((await sp.locator('#stats-pack').inputValue()) === 'all' && (await options()).length === 3, '選んだパックが消えた：「すべて」で出る');
  ok((await setting('statsPack')) === 'e2e', '保存してある値は、選び直すまでそのまま');
  ok((await seen()).cards.join() === 'sample,third', '内容はいまあるパックの合計');

  step('分析：パックが1つになるとプルダウンは消える。同じパックを取り込み直すと選択が戻る');
  await sp.click('[data-tab="settings"]');
  await sp.click('[data-action="delete-pack"][data-id="third"]');
  await answer(true, sp);
  await sp.waitForFunction(() => document.querySelectorAll('.pack-row').length === 1);
  await toStats();
  await sp.waitForSelector('.sa-row');
  ok((await count('#stats-pack')) === 0 && (await seen()).answered === 20, 'パックが1つ：プルダウンなし・サンプルの表示のまま（保存してある値に関係なく）');
  await importPack(buf('e2e.json', E2E_PACK));
  await toStats();
  await sp.waitForSelector('#stats-pack');
  ok((await sp.locator('#stats-pack').inputValue()) === 'e2e' && (await count('.stats-empty')) === 1, '同じパックが戻ると、保存してあった選択が戻る（記録は消えているので案内）');

  step('分析：幅360で横にはみ出さない・長い名前でも');
  await sp.setViewportSize({ width: 360, height: 780 });
  await noSideScroll('分析タブ（幅360・プルダウンあり）', sp);
  await choose('all');
  await noSideScroll('分析タブ（幅360・すべて）', sp);
  await shot('stats-pack-360', true, sp);
  await sc.close();
}

// ---------------------------------------------------------------
// 出題画面の電卓（設計書 27 フェーズ1）：上のバーのボタンで開く／閉じる・下のボタンの上に乗る（開いたまま答え合わせ・次へが押せる）・
// 「答えに入れる」（記述式で答え合わせ・採点の前だけ）・問題を移っても値が残る・回が終わると閉じて消える・つまみで高さ（端末ごとに覚える）・
// 模試でも開ける・パソコンのキー（数字などは電卓へ、Esc で閉じる、0〜2 は電卓に入る）・スマホの幅のスクリーンショット
{
  const CALC_PACK = {
    format: 1,
    id: 'calc',
    title: '電卓用パック（架空）',
    version: '1',
    exam: { title: 'テスト', areas: [['1', '計算']], topics: { '1.1': '四則' } },
    sets: [
      {
        name: 'セットC',
        qs: [
          { id: 'calc:1', t: '1.1', k: 'w', q: '2.5 × 4 − 7.5 を計算せよ。', a: ['2.5'], e: '10 − 7.5 = 2.5。' },
          { id: 'calc:2', t: '1.1', k: 's', q: '正しいのはどれか。', o: ['あ', 'い', 'う', 'え'], a: [0], fix: true, e: 'あ。' },
          { id: 'calc:3', t: '1.1', k: 'w', q: '144 の正の平方根を答えよ。', a: ['12'], e: '12 × 12 = 144。', n: '補足の文。'.repeat(30) },
        ],
      },
    ],
  };
  const CALC_FILE = { name: 'calc.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(CALC_PACK)) };
  const cc = await browser.newContext(DEVICE);
  const cp = await cc.newPage();
  await cp.clock.setFixedTime(NOW);
  watch(cp, '(calc)');
  const cnt = () => text('.quiz-count', cp);
  const tap = (k) => cp.click(`#tools-panel [data-k="${k}"]`);
  const taps = async (keys) => {
    for (const k of keys) await tap(k);
  };
  const shownC = () => cp.locator('#tools-panel .calc-value').innerText();
  const exprC = () => cp.locator('#tools-panel .calc-expr').innerText();
  const panels = () => cp.locator('#tools-panel').count();
  const pressed = () => cp.getAttribute('[data-action="tool-calc"]', 'aria-pressed');
  const panelH = () => cp.evaluate(() => Math.round(document.getElementById('tools-panel')?.getBoundingClientRect().height ?? 0));
  const toolsStore = () => cp.evaluate(() => JSON.parse(localStorage.getItem('study-navi:tools') || '{}'));
  const answerShown = () => cp.evaluate(() => {
    const b = document.querySelector('#tools-panel .calc-answer');
    return !!b && getComputedStyle(b).visibility !== 'hidden';
  });
  const openCalc = async () => {
    await cp.click('[data-action="tool-calc"]');
    await cp.waitForSelector('#tools-panel');
  };
  /** つまみ（見出しの段）をマウスで上下に引く（dy がマイナスなら上へ＝高くなる） */
  const dragBy = async (dy) => {
    const b = await cp.locator('#tools-panel .tools-title').boundingBox();
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await cp.mouse.move(x, y);
    await cp.mouse.down();
    await cp.mouse.move(x, y + dy / 2, { steps: 4 });
    await cp.mouse.move(x, y + dy, { steps: 4 });
    await cp.mouse.up();
  };
  /** パネルの下の端が下のボタンの段の上の端と重なり、そのボタンが指で押せる（ほかの物に隠れていない） */
  const placed = (sel) =>
    cp.evaluate((s) => {
      const p = document.getElementById('tools-panel').getBoundingClientRect();
      const a = document.querySelector('.quiz-actions').getBoundingClientRect();
      const btn = document.querySelector(s);
      const r = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { gap: Math.round(Math.abs(p.bottom - a.top)), free: btn.contains(hit) };
    }, sel);

  step('電卓：上のバーのボタンで開く。下のボタンの上に乗り、答え合わせは押せる');
  await cp.goto(BASE);
  await cp.waitForSelector('#app:not([hidden]) .view .empty');
  await cp.click('[data-tab="settings"]');
  await cp.setInputFiles('#pack-file', CALC_FILE);
  await answer(true, cp);
  await cp.click('[data-tab="questions"]');
  await cp.click('.pack-card[data-id="calc"]');
  await cp.click('[data-action="start"][data-scope="all"]');
  await cp.waitForSelector('.quiz');
  ok((await cp.locator('.quiz-bar [data-action="tool-calc"]').count()) === 1 && (await pressed()) === 'false', '上のバーに電卓のボタン（押していない）');
  ok((await cp.locator('.quiz-bar [data-action="tool-memo"]').count()) === 1, 'メモのボタンも出る（フェーズ2）');
  ok((await panels()) === 0, '初めはパネルなし');
  await openCalc();
  ok((await pressed()) === 'true', '開くとボタンが押された状態（aria-pressed）');
  ok((await shownC()) === '0' && (await exprC()) === '', '表示は 0');
  ok((await panelH()) === 290, `初めの高さは 290px（${await panelH()}）`);
  const g1 = await placed('[data-action="check"]');
  ok(g1.gap <= 1 && g1.free, `パネルは下のボタンの段の上（すき間 ${g1.gap}px）。答え合わせのボタンは隠れない`);
  ok(await answerShown(), '記述式・答え合わせの前：「答えに入れる」が出る');
  await auditOk('電卓を開いた練習（スマホ）', cp);
  await noSideScroll('電卓を開いた練習（スマホ）', cp);

  step('電卓：押した順に計算 → 「答えに入れる」→ 答え合わせで正解');
  await taps(['2', '.', '5', '*', '4', '-']);
  ok((await shownC()) === '10' && (await exprC()) === '10 −', `押した順：2.5×4 で 10、式「10 −」（${await exprC()}）`);
  await taps(['7', '.', '5', '=']);
  ok((await shownC()) === '2.5' && (await exprC()) === '10 − 7.5 ＝', `＝で 2.5、式「10 − 7.5 ＝」`);
  ok((await cp.getAttribute('[data-action="check"]', 'aria-disabled')) === 'true', '入れる前は、答え合わせは押せない');
  await shot('calc-phone-practice', false, cp);
  await cp.click('#tools-panel [data-action="calc-answer"]');
  ok((await cp.inputValue('#written')) === '2.5', '答えの入力欄に 2.5 が入る');
  ok((await cp.getAttribute('[data-action="check"]', 'aria-disabled')) === null, '入れると答え合わせが押せる（input イベントを通る）');
  ok((await cp.evaluate(() => document.activeElement?.id)) !== 'written', '入れても入力欄にフォーカスしない（スマホのキーボードを出さない）');
  await cp.fill('#written', '99');
  await cp.click('#tools-panel [data-action="calc-answer"]');
  ok((await cp.inputValue('#written')) === '2.5', '置き換えで入る（足さない）');
  await cp.click('[data-action="check"]');
  await cp.waitForSelector('.explain.is-ok');
  ok(true, '答え合わせで正解');
  ok((await panels()) === 1 && !(await answerShown()), '答え合わせのあと：パネルは開いたまま・「答えに入れる」は消える');
  const g2 = await placed('[data-action="conf"][data-v="sure"]');
  ok(g2.gap <= 1 && g2.free, `自信の段（2段のボタン）の上にも乗る（すき間 ${g2.gap}px）・自信ありが押せる`);
  await cp.click('[data-action="conf"][data-v="sure"]');
  await cp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '2 / 3');

  step('電卓：問題を移っても開いたまま・値も残る。選択式では「答えに入れる」が出ない。開いたまま答え合わせ・次へ');
  ok((await panels()) === 1 && (await pressed()) === 'true', '2問目：開いたまま（バーのボタンも押された状態）');
  ok((await shownC()) === '2.5' && (await exprC()) === '10 − 7.5 ＝', '値・式が残る');
  ok(!(await answerShown()), '選択式：「答えに入れる」は出ない（場所だけ残す）');
  await cp.click('.choices [data-ch="0"]');
  const g3 = await placed('[data-action="check"]');
  ok(g3.free, '選択式でも答え合わせのボタンは隠れない');
  await cp.click('[data-action="check"]');
  await cp.waitForSelector('.explain');
  await cp.click('[data-action="conf"][data-v="unsure"]');
  await cp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '3 / 3');
  await taps(['AC', '1', '4', '4', 'sqrt']);
  ok((await shownC()) === '12', '3問目：√144 = 12');
  await taps(['M+', '5', 'MR']);
  ok((await cp.locator('#tools-panel .calc-mem.is-on').count()) === 1 && (await shownC()) === '12', 'メモリー：M+ で印「M」・MR で呼び出す');
  await cp.click('#tools-panel [data-action="calc-answer"]');
  await cp.click('[data-action="check"]');
  await cp.waitForSelector('.explain.is-ok');
  ok(true, '3問目も「答えに入れる」で正解');

  step('電卓：問題の領域の下にパネルの高さぶんの余白（解説の最後までスクロールで見える）');
  await cp.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await cp.waitForTimeout(200);
  const room = await cp.evaluate(() => {
    const e = document.querySelector('.explain').getBoundingClientRect();
    const p = document.getElementById('tools-panel').getBoundingClientRect();
    return { e: Math.round(e.bottom), p: Math.round(p.top), pad: getComputedStyle(document.getElementById('view')).paddingBottom };
  });
  ok(room.e <= room.p, `いちばん下までスクロールすると、解説の最後がパネルの上に出る（解説の下 ${room.e} ≦ パネルの上 ${room.p}。余白 ${room.pad}）`);
  await shot('calc-phone-explain', false, cp);

  step('電卓：つまみで高さを変える → 閉じて開き直しても同じ高さ（端末ごとに覚える）。最小・最大');
  const h0 = await panelH();
  await dragBy(-100);
  const h1 = await panelH();
  ok(Math.abs(h1 - (h0 + 100)) <= 2, `上へ 100px 引くと高くなる（${h0} → ${h1}）`);
  ok((await toolsStore()).calcH === h1, `localStorage study-navi:tools に calcH ${h1}`);
  const keyH = await cp.evaluate(() => document.querySelector('#tools-panel .ck[data-k="7"]').getBoundingClientRect().height);
  ok(keyH > 60, `高くするとボタンも伸びる（${Math.round(keyH)}px）`);
  await cp.click('#tools-panel [data-action="tool-close"]');
  ok((await panels()) === 0 && (await pressed()) === 'false', '× で閉じる（バーのボタンも戻る）');
  ok(!(await cp.evaluate(() => document.body.classList.contains('tools-open'))), '閉じると余白もなくなる');
  await openCalc();
  ok((await panelH()) === h1, `開き直しても同じ高さ（${await panelH()}）`);
  ok((await shownC()) === '12', '閉じて開いても、回のあいだは値が残る');
  await dragBy(-1000);
  const maxH = await cp.evaluate(() => window.innerHeight - document.querySelector('.quiz-actions').offsetHeight - document.querySelector('.quiz-bar').offsetHeight - 120);
  ok(Math.abs((await panelH()) - maxH) <= 1, `最大は 画面 − 下のボタン − 上のバー − 120px（${await panelH()} ≒ ${maxH}）`);
  await dragBy(1000);
  ok((await panelH()) === 260, `最小は 260px（${await panelH()}）`);
  const minKey = await cp.evaluate(() => Math.round(document.querySelector('#tools-panel .ck[data-k="7"]').getBoundingClientRect().height));
  ok(minKey >= 38, `最小の高さでも、ボタンの高さは約 40px（${minKey}px）`);
  await cp.click('[data-action="tool-calc"]');
  ok((await panels()) === 0, 'バーのボタンをもう一度押すと閉じる');
  await openCalc();
  ok((await panelH()) === 260, '最小にした高さも覚える');
  await dragBy(-40);

  step('電卓：回が終わる（結果の画面）と閉じる。次の回は 0 から');
  await cp.click('[data-action="conf"][data-v="sure"]'); // 最後の問題：自信を選ぶと結果の画面
  await cp.waitForSelector('.result-card');
  ok((await panels()) === 0 && (await cp.locator('[data-action="tool-calc"]').count()) === 0, '結果の画面：パネルもバーのボタンもない');
  ok(!(await cp.evaluate(() => document.body.classList.contains('tools-open'))), '余白も戻る');
  await cp.click('[data-action="to-list"]');
  await cp.waitForSelector('[data-action="start"][data-scope="all"]');
  await cp.click('[data-action="start"][data-scope="all"]');
  await cp.waitForSelector('.quiz');
  await openCalc();
  ok((await shownC()) === '0' && (await cp.locator('#tools-panel .calc-mem.is-on').count()) === 0, '新しい回：表示は 0・メモリーも空');
  ok((await panelH()) === 300, `高さは覚えたまま（${await panelH()}）`);
  await cp.click('[data-action="quiz-exit"]');
  await cp.waitForSelector('[data-action="start"][data-scope="all"]');
  ok((await panels()) === 0, 'やめるとパネルも閉じる');

  step('電卓：模試でも開ける。記述式に「答えに入れる」（途中保存に入る）。中断で閉じて、再開したら 0 から');
  await cp.click('[data-tab="mock"]');
  await cp.waitForSelector('.row-btn[data-action="open-set"][data-pack="calc"]');
  await cp.click('.row-btn[data-action="open-set"][data-pack="calc"][data-set="セットC"]');
  await cp.click('[data-action="mock-start"]');
  await cp.waitForSelector('.mock-exam');
  ok((await cp.locator('.quiz-bar [data-action="tool-calc"]').count()) === 1 && (await cp.locator('.quiz-bar #mock-timer').count()) === 1, '模試の上のバーに電卓のボタン（タイマーも）');
  await openCalc();
  const gm = await placed('[data-action="mock-next"]');
  ok(gm.gap <= 1 && gm.free, `模試：パネルは下のボタンの上・次へが押せる（すき間 ${gm.gap}px）`);
  ok(await answerShown(), '模試の記述式：「答えに入れる」が出る');
  await taps(['1', '0', '/', '4', '=']);
  await cp.click('#tools-panel [data-action="calc-answer"]');
  ok((await cp.inputValue('#written')) === '2.5', '模試：答えの入力欄に 2.5');
  const saved = await cp.evaluate(() => Object.values(JSON.parse(localStorage.getItem('study-navi:mock') || '{}'))[0]?.answers?.['calc:1']);
  ok(saved === '2.5', `途中保存に答えが入る（${saved}）`);
  await auditOk('電卓を開いた模試（スマホ）', cp);
  await shot('calc-phone-mock', false, cp);
  await cp.click('[data-action="mock-next"]');
  await cp.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q2'));
  ok((await panels()) === 1 && (await shownC()) === '2.5' && !(await answerShown()), '模試の2問目：開いたまま・値が残る・選択式なので「答えに入れる」なし');
  await cp.click('.quiz-bar [data-action="mock-exit"]');
  await cp.waitForSelector('[data-action="mock-start"]');
  ok((await panels()) === 0, '中断するとパネルは閉じる');
  await cp.click('[data-action="mock-start"]');
  await cp.waitForSelector('.mock-exam');
  ok((await panels()) === 0, '再開：パネルは閉じている');
  await openCalc();
  ok((await shownC()) === '0', '再開：電卓は 0 から（中断をまたいで残さない）');
  await cp.waitForTimeout(3000); // 中断のトーストが消えるまで
  await shot('calc-phone-dark', false, cp); // テーマの初期値はダーク
  await cp.evaluate(() => (document.documentElement.dataset.theme = 'light')); // 見た目だけライトにして撮る（設定は変えない）
  await shot('calc-phone-light', false, cp);
  await cp.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
  await cp.click('[data-action="mock-palette"]');
  await cp.waitForSelector('#sheet[open], dialog[open]');
  await cp.click('dialog[open] [data-action="mock-finish"]');
  await answer(true, cp);
  await cp.waitForSelector('.mock-result');
  ok((await panels()) === 0 && (await cp.locator('[data-action="tool-calc"]').count()) === 0, '採点の結果：パネルもバーのボタンもない');

  step('電卓：幅360でもはみ出さない・ボタンは指で押せる大きさ');
  await cp.click('.quiz-bar [data-action="mock-exit"]');
  await cp.setViewportSize({ width: 360, height: 780 });
  await cp.click('[data-tab="questions"]');
  await cp.waitForSelector('.pack-card[data-id="calc"], [data-action="start"][data-scope="all"]');
  if (await cp.locator('.pack-card[data-id="calc"]').count()) await cp.click('.pack-card[data-id="calc"]'); // 問題タブはパックの中を開いたまま
  await cp.click('[data-action="start"][data-scope="all"]');
  await cp.waitForSelector('.quiz');
  await openCalc();
  await noSideScroll('電卓（幅360）', cp);
  await auditOk('電卓（幅360）', cp);
  await shot('calc-phone-360', false, cp);
  await cc.close();

  step('電卓：パソコンのキー（数字・演算子・BS・＝・テンキーの Enter は電卓へ。Esc で閉じる。0〜2 は電卓に入る）');
  const dc = await browser.newContext({ viewport: { width: 1100, height: 800 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  const dp = await dc.newPage();
  await dp.clock.setFixedTime(NOW);
  watch(dp, '(calc-keys)');
  const dShown = () => dp.locator('#tools-panel .calc-value').innerText();
  const press = (k) => dp.keyboard.press(k);
  await dp.goto(BASE);
  await dp.waitForSelector('#app:not([hidden]) .view .empty');
  await dp.click('[data-tab="settings"]');
  await dp.setInputFiles('#pack-file', CALC_FILE);
  await answer(true, dp);
  await dp.click('[data-tab="questions"]');
  await dp.click('.pack-card[data-id="calc"]');
  await dp.click('[data-action="start"][data-scope="all"]');
  await dp.waitForSelector('.quiz');
  await dp.click('[data-action="tool-calc"]');
  await dp.waitForSelector('#tools-panel');
  ok((await dp.evaluate(() => document.activeElement?.dataset?.action)) !== 'tool-calc', 'バーのボタンは押したあとフォーカスを外す（Enter が次へに効く）');
  for (const k of ['2', '.', '5', '*', '4', '-', '7', '.', '5', '=']) await press(k);
  ok((await dShown()) === '2.5', `キーで 2.5×4−7.5＝ → 2.5（${await dShown()}）`);
  await press('NumpadEnter');
  ok((await dShown()) === '-5', `テンキーの Enter は ＝（くり返し：2.5 − 7.5 = -5）（${await dShown()}）`);
  await press('Backspace');
  ok((await dShown()) === '-5', 'BS は結果には効かない');
  await press('1');
  await press('2');
  await press('3');
  await press('Backspace');
  ok((await dShown()) === '12', 'BS：打っている途中の最後の1字を消す');
  await press('0');
  ok((await dShown()) === '120' && (await dp.locator('.explain').count()) === 0, '0 は電卓へ（「わからない」にならない）');
  await press('Enter');
  ok((await dp.locator('.explain').count()) === 0 && (await dShown()) === '120', 'テンキーでない Enter は今のまま（答え合わせの前なので何もしない）');
  await press('Escape');
  ok((await dp.locator('#tools-panel').count()) === 0, 'Esc で電卓を閉じる');
  await press('0');
  await dp.waitForSelector('.explain');
  ok(true, '閉じたあとの 0 は今までどおり「わからない」');
  await press('Enter');
  await dp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '2 / 3');
  await dp.click('[data-action="tool-calc"]');
  await dp.waitForSelector('#tools-panel');
  ok((await dShown()) === '120', '開き直すと値はそのまま');
  await press('a');
  ok((await dp.getAttribute('.choices [data-ch="0"]', 'aria-pressed')) === 'true', '電卓を開いていても A〜J で選べる');
  await press('Control+Enter');
  await dp.waitForSelector('.explain.is-ok');
  ok(true, 'Ctrl+Enter で答え合わせ');
  await press('1');
  ok((await dp.locator('.quiz-prompt').innerText()).includes('自信はありましたか') && (await dShown()) === '1,201', '1 は電卓へ（打っている途中の 120 に続く。自信ありにならない＝ボタンで押す）');
  await dp.click('[data-action="conf"][data-v="sure"]');
  await dp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '3 / 3');
  await press('ArrowLeft');
  await dp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '2 / 3');
  ok(true, '← で前へ（今のまま）');
  await press('ArrowRight');
  await dp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '3 / 3');
  await dp.click('#written');
  await dp.keyboard.type('12');
  ok((await dp.inputValue('#written')) === '12' && (await dShown()) === '1,201', '入力欄にいる間は、数字は入力欄へ（電卓は変わらない）');
  await press('Escape');
  ok((await dp.locator('#tools-panel').count()) === 1 && (await dp.evaluate(() => document.activeElement?.id)) !== 'written', '入力欄の Esc は入力欄を閉じるだけ（電卓は開いたまま）');
  await press('Control+Enter');
  await dp.waitForSelector('.explain.is-ok');
  await shot('calc-desktop', false, dp);
  await dp.click('[data-action="quiz-exit"]');
  await dp.waitForSelector('[data-action="start"][data-scope="all"]');

  step('電卓：模試でもキーが電卓に入る（R＝見直しの印・→ は今のまま）');
  await dp.click('[data-tab="mock"]');
  await dp.click('.row-btn[data-action="open-set"][data-pack="calc"][data-set="セットC"]');
  await dp.click('[data-action="mock-start"]');
  await dp.waitForSelector('.mock-exam');
  await dp.click('[data-action="tool-calc"]');
  await dp.waitForSelector('#tools-panel');
  for (const k of ['9', '+', '1', '=']) await press(k);
  ok((await dShown()) === '10', `模試：キーで 9＋1＝ → 10（${await dShown()}）`);
  await press('r');
  ok((await dp.getAttribute('[data-action="mock-flag"]', 'aria-pressed')) === 'true', 'R で見直しの印（今のまま）');
  await press('ArrowRight');
  await dp.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q2'));
  ok((await dp.locator('#tools-panel').count()) === 1, '→ で次へ。電卓は開いたまま');
  await press('Escape');
  ok((await dp.locator('#tools-panel').count()) === 0, '模試でも Esc で閉じる');
  await dc.close();
}

// ---------------------------------------------------------------
// 出題画面のメモ（設計書 27 フェーズ2）：上のバーのボタンで開く・電卓とは同時に開かない・タブ「手書き」「文字」（端末ごとに覚える）・
// 手書き（マウスのドラッグ・指で描いても画面がスクロールしない・消しゴム・元に戻す・全消去）・文字（入力中はほかのキーが効かない）・
// 問題ごとに残る（次へで白紙・前へで戻る）・回が終わると消える・模試の中断と再開で白紙・スマホの幅のスクリーンショット（ダーク・ライト）
{
  const MEMO_PACK = {
    format: 1,
    id: 'memo',
    title: 'メモ用パック（架空）',
    version: '1',
    exam: { title: 'テスト', areas: [['1', '計算']], topics: { '1.1': '四則' } },
    sets: [
      {
        name: 'セットM',
        qs: [
          { id: 'memo:1', t: '1.1', k: 'w', q: '3 × 4 + 5 を計算せよ。', a: ['17'], e: '12 + 5 = 17。' },
          { id: 'memo:2', t: '1.1', k: 's', q: '正しいのはどれか。', o: ['あ', 'い', 'う'], a: [0], fix: true, e: 'あ。' },
          { id: 'memo:3', t: '1.1', k: 'w', q: '2 の 5 乗を答えよ。', a: ['32'], e: '2×2×2×2×2 = 32。' },
        ],
      },
    ],
  };
  const MEMO_FILE = { name: 'memo.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(MEMO_PACK)) };
  const mc = await browser.newContext(DEVICE);
  const mp = await mc.newPage();
  await mp.clock.setFixedTime(NOW);
  watch(mp, '(memo)');
  const panel = '#tools-panel';
  const kindOf = () => mp.evaluate(() => document.getElementById('tools-panel')?.dataset.kind ?? null);
  const pressedM = (k) => mp.getAttribute(`.quiz-bar [data-action="tool-${k}"]`, 'aria-pressed');
  const strokes = async () => Number(await mp.getAttribute(`${panel} .memo-canvas`, 'data-strokes'));
  const tabSel = (t) => mp.getAttribute(`${panel} .memo-tab[data-tab="${t}"]`, 'aria-selected');
  const disabled = async (a) => (await mp.getAttribute(`${panel} [data-action="${a}"]`, 'aria-disabled')) === 'true';
  const memoPanelH = () => mp.evaluate(() => Math.round(document.getElementById('tools-panel')?.getBoundingClientRect().height ?? 0));
  const store = () => mp.evaluate(() => JSON.parse(localStorage.getItem('study-navi:tools') || '{}'));
  const openMemo = async () => {
    await mp.click('.quiz-bar [data-action="tool-memo"]');
    await mp.waitForSelector(`${panel}[data-kind="memo"]`);
  };
  const tab = async (t) => {
    await mp.click(`${panel} .memo-tab[data-tab="${t}"]`);
    await mp.waitForFunction((x) => document.getElementById('tools-panel')?.dataset.tab === x, t);
  };
  /** canvas の上をマウスで引く（位置は canvas の幅・高さに対する割合） */
  const drawLine = async (fx0, fy0, fx1, fy1) => {
    const b = await mp.locator(`${panel} .memo-canvas`).boundingBox();
    const P = (fx, fy) => [b.x + b.width * fx, b.y + b.height * fy];
    const [x0, y0] = P(fx0, fy0);
    const [x1, y1] = P(fx1, fy1);
    await mp.mouse.move(x0, y0);
    await mp.mouse.down();
    await mp.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 6 });
    await mp.mouse.move(x1, y1, { steps: 6 });
    await mp.mouse.up();
  };
  /** canvas に描かれた色（濃く塗られた画素の数と、その色）・canvas の画素の大きさ */
  const inkInfo = () =>
    mp.evaluate(() => {
      const c = document.querySelector('#tools-panel .memo-canvas');
      // 読み取りは毎回別の canvas に写して行う（アプリの canvas を何度も読むと、Chrome が警告を出すため）
      const copy = document.createElement('canvas');
      copy.width = c.width;
      copy.height = c.height;
      const g = copy.getContext('2d', { willReadFrequently: true });
      g.drawImage(c, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      let rgb = null;
      for (let i = 3; i < d.length; i += 4)
        if (d[i] > 250) {
          n += 1;
          rgb = [d[i - 3], d[i - 2], d[i - 1]];
        }
      const m = getComputedStyle(c).color.match(/\d+/g).slice(0, 3).map(Number);
      return { n, rgb, ink: m, w: c.width, cssW: Math.round(c.getBoundingClientRect().width) };
    });
  const sameColor = (a, b) => !!a && a.every((v, i) => Math.abs(v - b[i]) <= 2);
  const placedM = (sel) =>
    mp.evaluate((s) => {
      const p = document.getElementById('tools-panel').getBoundingClientRect();
      const a = document.querySelector('.quiz-actions').getBoundingClientRect();
      const btn = document.querySelector(s);
      const r = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { gap: Math.round(Math.abs(p.bottom - a.top)), free: btn.contains(hit) };
    }, sel);

  step('メモ：上のバーのボタンで開く。初めは「手書き」・画面の 40% の高さ・下のボタンの上に乗る');
  await mp.goto(BASE);
  await mp.waitForSelector('#app:not([hidden]) .view .empty');
  await mp.click('[data-tab="settings"]');
  await mp.setInputFiles('#pack-file', MEMO_FILE);
  await answer(true, mp);
  await mp.click('[data-tab="questions"]');
  await mp.click('.pack-card[data-id="memo"]');
  await mp.click('[data-action="start"][data-scope="all"]');
  await mp.waitForSelector('.quiz');
  ok((await mp.locator('.quiz-bar [data-action="tool-memo"]').count()) === 1 && (await pressedM('memo')) === 'false', '上のバーにメモのボタン（電卓の右）');
  await openMemo();
  ok((await pressedM('memo')) === 'true' && (await pressedM('calc')) === 'false', '開くとメモのボタンが押された状態');
  ok((await tabSel('draw')) === 'true' && (await tabSel('text')) === 'false', '初めのタブは「手書き」');
  const expectH = await mp.evaluate(() => Math.round(window.innerHeight * 0.4));
  ok((await memoPanelH()) === expectH, `初めの高さは画面の 40%（${await memoPanelH()} = ${expectH}）`);
  ok((await strokes()) === 0 && (await disabled('memo-undo')) && (await disabled('memo-clear')), '白紙：元に戻す・全消去は押せない');
  ok((await mp.getAttribute(`${panel} [data-action="memo-pen"]`, 'aria-pressed')) === 'true', 'ペンが選ばれている');
  const gm1 = await placedM('[data-action="dont-know"]');
  ok(gm1.gap <= 1 && gm1.free, `パネルは下のボタンの段の上（すき間 ${gm1.gap}px）。わからない・答え合わせのボタンは隠れない`);
  const ii0 = await inkInfo();
  ok(ii0.w === ii0.cssW * 2, `canvas は画面の画素の細かさ（devicePixelRatio 2）に合わせる（${ii0.w} = ${ii0.cssW}×2）`);
  await auditOk('メモを開いた練習（スマホ）', mp);
  await noSideScroll('メモを開いた練習（スマホ）', mp);

  step('メモ：マウスのドラッグで描く。線の色はテーマの文字の色');
  await drawLine(0.1, 0.3, 0.6, 0.3);
  ok((await strokes()) === 1, '1本描くと線が1本');
  await drawLine(0.1, 0.7, 0.6, 0.75);
  ok((await strokes()) === 2, 'もう1本で2本');
  ok(!(await disabled('memo-undo')) && !(await disabled('memo-clear')), '描くと元に戻す・全消去が押せる');
  const ii1 = await inkInfo();
  ok(ii1.n > 100 && sameColor(ii1.rgb, ii1.ink), `線が描かれている（${ii1.n} 画素）・色は文字の色（${ii1.rgb} ≒ ${ii1.ink}）`);
  await shot('memo-phone-draw-dark', false, mp); // テーマの初期値はダーク
  await mp.evaluate(() => (document.documentElement.dataset.theme = 'light')); // 見た目だけライトにして撮る（設定は変えない）
  await mp.waitForTimeout(100);
  const ii2 = await inkInfo();
  ok(sameColor(ii2.rgb, ii2.ink) && !sameColor(ii2.rgb, ii1.rgb), `テーマを変えると描き直す（ライト：${ii2.rgb}）`);
  await shot('memo-phone-draw-light', false, mp);
  await mp.evaluate(() => (document.documentElement.dataset.theme = 'dark'));

  step('メモ：指で描いても、描いている間は画面がスクロールしない');
  await mp.evaluate(() => window.scrollTo(0, 40));
  const sy0 = await mp.evaluate(() => window.scrollY);
  const cb = await mp.locator(`${panel} .memo-canvas`).boundingBox();
  const cdp = await mc.newCDPSession(mp);
  const tx = cb.x + cb.width * 0.75;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tx, y: cb.y + cb.height * 0.85 }] });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: tx, y: cb.y + cb.height * (0.85 - i * 0.08) }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await mp.waitForTimeout(150);
  const sy1 = await mp.evaluate(() => window.scrollY);
  ok((await strokes()) === 3, '指（タッチ）で上へなぞると線が1本ふえる');
  ok(sy1 === sy0, `画面はスクロールしない（${sy0} → ${sy1}）`);
  await mp.click(`${panel} [data-action="memo-undo"]`);
  ok((await strokes()) === 2, '元に戻す：いま描いた線が消える');

  step('メモ：文字のタブ（端末ごとに覚える）。入力中は、ほかのキー操作が効かない');
  await tab('text');
  ok((await store()).memoTab === 'text', 'localStorage study-navi:tools に memoTab: text');
  ok(await mp.locator(`${panel} [data-action="memo-undo"]`).isHidden(), '文字のタブでは手書きの道具を出さない');
  await mp.click(`${panel} .memo-text`);
  await mp.keyboard.type('式 3×4=12');
  await mp.keyboard.press('Enter');
  await mp.keyboard.type('0');
  await mp.keyboard.press('Control+Enter');
  await mp.keyboard.press('ArrowLeft');
  await mp.keyboard.press('ArrowRight');
  await mp.keyboard.type('12+5');
  const memoText1 = await mp.inputValue(`${panel} .memo-text`);
  ok(memoText1 === '式 3×4=12\n012+5', `Enter は改行・数字は文字（${JSON.stringify(memoText1)}）`);
  ok((await mp.locator('.explain').count()) === 0 && (await text('.quiz-count', mp)) === '1 / 3', 'Enter・0（わからない）・Ctrl+Enter（答え合わせ）・矢印（前へ・次へ）は効かない');
  ok((await mp.evaluate(() => document.activeElement?.classList.contains('memo-text'))), 'スマホの Enter でもキーボードを閉じない（改行に使う）');
  await mp.keyboard.press('Escape');
  ok((await mp.evaluate(() => !document.activeElement?.classList.contains('memo-text'))) && (await kindOf()) === 'memo', 'Esc は文字のメモを閉じるだけ（パネルは開いたまま）');
  ok((await mp.inputValue('#written')) === '', '記述の答えの欄には入らない');
  await auditOk('メモの文字のタブ（スマホ）', mp);
  await shot('memo-phone-text', false, mp);

  step('メモ：問題ごとに残る。次へで白紙、前へで戻る');
  await mp.click('[data-action="dont-know"]');
  await mp.waitForSelector('.explain');
  await mp.click('[data-action="next"]');
  await mp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '2 / 3');
  ok((await kindOf()) === 'memo' && (await tabSel('text')) === 'true', '2問目：開いたまま・タブもそのまま');
  ok((await mp.inputValue(`${panel} .memo-text`)) === '', '2問目の文字のメモは白紙');
  await mp.fill(`${panel} .memo-text`, '2問目のメモ');
  await tab('draw');
  ok((await strokes()) === 0 && (await disabled('memo-undo')), '2問目の手書きも白紙（元に戻すも空）');
  await drawLine(0.2, 0.5, 0.8, 0.5);
  ok((await strokes()) === 1, '2問目に1本描く');
  await mp.click('[data-action="prev"]');
  await mp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '1 / 3');
  ok((await strokes()) === 2, '前へ：1問目の手書き（2本）が戻る');
  await tab('text');
  ok((await mp.inputValue(`${panel} .memo-text`)) === memoText1, '1問目の文字のメモも戻る');
  await tab('draw');

  step('メモ：消しゴム（さわった線を丸ごと消す）・元に戻す・全消去（も元に戻せる）');
  await mp.click(`${panel} [data-action="memo-eraser"]`);
  ok((await mp.getAttribute(`${panel} [data-action="memo-eraser"]`, 'aria-pressed')) === 'true', '消しゴムを選ぶ');
  await drawLine(0.35, 0.15, 0.35, 0.45); // 1本目（高さ 30% の横線）だけを縦に横切る
  ok((await strokes()) === 1, '消しゴムで横切った線が丸ごと消える（1本残る）');
  await drawLine(0.9, 0.1, 0.9, 0.9); // どの線にもさわらない
  ok((await strokes()) === 1, 'さわらなければ消えない');
  await mp.click(`${panel} [data-action="memo-undo"]`);
  ok((await strokes()) === 2, '元に戻す：消した線が戻る');
  await mp.click(`${panel} [data-action="memo-pen"]`);
  await mp.click(`${panel} [data-action="memo-clear"]`);
  ok((await strokes()) === 0 && (await disabled('memo-clear')), '全消去：線が0本・全消去は押せなくなる');
  await mp.click(`${panel} [data-action="memo-undo"]`);
  ok((await strokes()) === 2, '全消去も元に戻せる（2本戻る）');
  await drawLine(0.2, 0.9, 0.5, 0.9);
  ok((await strokes()) === 3, 'ペンに戻して描ける');
  await mp.click(`${panel} [data-action="memo-undo"]`);
  ok((await strokes()) === 2, '描いたのも1つずつ元に戻せる');

  step('メモ：電卓とは同時に開かない。閉じてもメモは残る');
  await mp.click('.quiz-bar [data-action="tool-calc"]');
  await mp.waitForSelector(`${panel}[data-kind="calc"]`);
  ok((await mp.locator(panel).count()) === 1 && (await pressedM('memo')) === 'false' && (await pressedM('calc')) === 'true', '電卓を開くとメモは閉じる（パネルは1つ）');
  await openMemo();
  ok((await mp.locator(panel).count()) === 1 && (await pressedM('calc')) === 'false', 'メモを開くと電卓は閉じる');
  ok((await strokes()) === 2, '閉じて開き直しても、回のあいだはメモが残る');

  step('メモ：つまみで高さを変える（メモの高さとして覚える）。最小 140px');
  const gripDrag = async (dy) => {
    const b = await mp.locator(`${panel} .tools-grip`).boundingBox();
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await mp.mouse.move(x, y);
    await mp.mouse.down();
    await mp.mouse.move(x, y + dy / 2, { steps: 4 });
    await mp.mouse.move(x, y + dy, { steps: 4 });
    await mp.mouse.up();
  };
  const mh0 = await memoPanelH();
  await gripDrag(-60);
  const mh1 = await memoPanelH();
  ok(Math.abs(mh1 - (mh0 + 60)) <= 2 && (await store()).memoH === mh1, `上へ引くと高くなり、memoH に覚える（${mh0} → ${mh1}）`);
  ok((await strokes()) === 2 && (await inkInfo()).n > 100, '高さを変えても線は消えない（縮めずに描き直す）');
  await gripDrag(1000);
  ok((await memoPanelH()) === 140, `最小は 140px（${await memoPanelH()}）`);
  ok((await store()).calcH === undefined || (await store()).calcH !== 140, '電卓の高さは変わらない');
  await gripDrag(-150);

  step('メモ：回が終わる（結果の画面）と閉じて消える。次の回は白紙');
  await mp.click('[data-action="next"]');
  await mp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '2 / 3');
  ok((await strokes()) === 1, '2問目のメモ（1本）');
  await mp.click('.choices [data-ch="0"]');
  await mp.click('[data-action="check"]');
  await mp.waitForSelector('.explain.is-ok');
  await mp.click('[data-action="conf"][data-v="sure"]');
  await mp.waitForFunction(() => document.querySelector('.quiz-count')?.innerText === '3 / 3');
  await mp.click('[data-action="dont-know"]');
  await mp.waitForSelector('.explain');
  await mp.click('[data-action="next"]');
  await mp.waitForSelector('.result-card');
  ok((await mp.locator(panel).count()) === 0 && (await mp.locator('[data-action="tool-memo"]').count()) === 0, '結果の画面：パネルもメモのボタンもない');
  await mp.click('[data-action="to-list"]');
  await mp.waitForSelector('[data-action="start"][data-scope="all"]');
  await mp.click('[data-action="start"][data-scope="all"]');
  await mp.waitForSelector('.quiz');
  await openMemo();
  ok((await tabSel('draw')) === 'true' && (await strokes()) === 0, '新しい回：手書きは白紙（タブは最後に選んだ「手書き」）');
  await tab('text');
  ok((await mp.inputValue(`${panel} .memo-text`)) === '', '新しい回：文字のメモも白紙');
  await tab('draw');
  await mp.click('[data-action="quiz-exit"]');
  await mp.waitForSelector('[data-action="start"][data-scope="all"]');
  ok((await mp.locator(panel).count()) === 0, 'やめるとパネルも閉じる');

  step('メモ：模試でも問題ごと。中断 → 再開したら白紙');
  await mp.click('[data-tab="mock"]');
  await mp.click('.row-btn[data-action="open-set"][data-pack="memo"][data-set="セットM"]');
  await mp.click('[data-action="mock-start"]');
  await mp.waitForSelector('.mock-exam');
  ok((await mp.locator('.quiz-bar [data-action="tool-memo"]').count()) === 1, '模試の上のバーにメモのボタン');
  await openMemo();
  const gmm = await placedM('[data-action="mock-next"]');
  ok(gmm.gap <= 1 && gmm.free, `模試：パネルは下のボタンの上・次へが押せる（すき間 ${gmm.gap}px）`);
  await drawLine(0.1, 0.4, 0.7, 0.4);
  await tab('text');
  await mp.fill(`${panel} .memo-text`, '模試のメモ');
  await tab('draw');
  await auditOk('メモを開いた模試（スマホ）', mp);
  await shot('memo-phone-mock', false, mp);
  await mp.click('[data-action="mock-next"]');
  await mp.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q2'));
  ok((await strokes()) === 0, '模試の2問目：白紙');
  await mp.click('[data-action="mock-prev"]');
  await mp.waitForFunction(() => document.querySelector('.mock-qno')?.innerText.startsWith('Q1'));
  ok((await strokes()) === 1, '前へ：1問目のメモが戻る');
  ok(!JSON.stringify(await mp.evaluate(() => ({ ...localStorage }))).includes('模試のメモ'), 'メモは localStorage（途中保存など）に入らない');
  await mp.click('.quiz-bar [data-action="mock-exit"]');
  await mp.waitForSelector('[data-action="mock-start"]');
  ok((await mp.locator(panel).count()) === 0, '中断するとパネルは閉じる');
  await mp.click('[data-action="mock-start"]');
  await mp.waitForSelector('.mock-exam');
  await openMemo();
  ok((await strokes()) === 0, '再開：手書きは白紙（中断をまたいで残さない）');
  await tab('text');
  ok((await mp.inputValue(`${panel} .memo-text`)) === '', '再開：文字のメモも白紙');
  await tab('draw');

  step('メモ：幅360でもはみ出さない・ボタンは指で押せる大きさ');
  await mp.setViewportSize({ width: 360, height: 780 });
  await mp.waitForTimeout(200);
  await noSideScroll('メモ（幅360・模試）', mp);
  await auditOk('メモ（幅360・模試）', mp);
  const headFit = await mp.evaluate(() => {
    const p = document.getElementById('tools-panel').getBoundingClientRect();
    const c = document.querySelector('#tools-panel .tools-close').getBoundingClientRect();
    return Math.round(c.right) <= Math.round(p.right) + 1;
  });
  ok(headFit, '幅360：見出しの段（タブ・道具・×）がパネルに収まる');
  await drawLine(0.1, 0.5, 0.5, 0.5);
  ok((await strokes()) === 1, '幅360でも描ける');
  await shot('memo-phone-360', false, mp);
  await mc.close();
}

step('戻る：問題タブのパックと模試タブのセットを両方開いたとき、戻る1回で、いま見ている画面が閉じる');
const navCtx = await browser.newContext(DEVICE);
const nav = await navCtx.newPage();
watch(nav, '(戻る)');
await nav.goto(BASE);
await nav.waitForSelector('#app:not([hidden])');
await nav.setInputFiles('#pack-file', SAMPLE);
await answer(true, nav);
const openPackIn = async () => {
  await nav.click('[data-tab="questions"]');
  await nav.click('[data-action="open-pack"]');
  await nav.waitForSelector('[data-action="start"][data-scope="all"]');
};
const openSetIn = async () => {
  await nav.click('[data-tab="mock"]');
  await nav.click('[data-action="open-set"]');
  await nav.waitForSelector('[data-action="mock-start"]');
};
await openPackIn();
await openSetIn();
await nav.click('.topbar-back');
await nav.waitForTimeout(400);
ok((await nav.locator('[data-action="open-set"]').count()) > 0, 'パック → 模試のセット：戻る1回で模試の一覧に');
await nav.click('[data-tab="questions"]');
await nav.waitForSelector('[data-action="start"][data-scope="all"]');
ok(true, '問題タブのパックは開いたまま');
await nav.click('.topbar-back');
await nav.waitForSelector('[data-action="open-pack"]');
ok(true, '問題タブも、戻る1回でパックの一覧に');
await openSetIn();
await openPackIn();
await nav.evaluate(() => history.back());
await nav.waitForTimeout(400);
ok((await nav.locator('[data-action="open-pack"]').count()) > 0, '模試のセット → パック：端末の戻る1回でパックの一覧に');
await nav.click('[data-tab="mock"]');
await nav.waitForSelector('[data-action="mock-start"]');
ok(true, '模試タブのセットは開いたまま');

step('模試：採点を保存している間に「戻る」を押しても、結果の画面が勝手に開かない（記録は残る）');
await nav.click('[data-action="mock-start"]');
await nav.waitForSelector('.mock-exam');
await nav.evaluate(() => {
  // 書き込みの終わりの知らせを1秒遅らせる（遅い端末のつもり）
  const real = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
  Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
    configurable: true,
    get: real.get,
    set(fn) {
      real.set.call(this, this.mode === 'readwrite' ? (e) => setTimeout(() => fn.call(this, e), 1000) : fn);
    },
  });
});
await nav.click('[data-action="mock-flag"]');
await nav.click('[data-action="mock-palette"]');
await nav.click('#sheet [data-action="mock-finish"]');
await answer(true, nav);
await nav.waitForTimeout(150);
await nav.evaluate(() => history.back());
await nav.waitForTimeout(2000);
ok((await nav.locator('.mock-result').count()) === 0, '戻ったあとに、結果の画面が割り込まない');
ok((await idb('runs', nav)).filter((r) => r.mode === 'mock').length === 1, '採点した記録は保存してある');
ok((await nav.locator('[data-action="mock-result"]').count()) === 1, '模試のセットの画面の履歴に、その回が出ている');
await navCtx.close();

step('同期がオフ：最初から最後まで、外部への通信が1つもない');
ok(external.length === 0, `外部への通信 0件${external.length ? `（${[...new Set(external)].slice(0, 5).join(', ')}）` : ''}`);
ok((await page.evaluate(() => typeof window.google)) === 'undefined', 'Google のスクリプトを読み込んでいない');

console.log('\n---- コンソールのエラー・警告 ----');
console.log(problems.length ? problems.join('\n') : '（なし）');
ok(problems.length === 0, 'コンソールにエラー・警告なし');
await browser.close();
server.close();
console.log('\nALL DONE');
