// 復習ナビの通しテスト（フェーズ2：アプリの殻・パックの取り込みと削除・練習モード／フェーズ3：今日タブ・日付を進めた復習・設定）。架空のパックだけを使う
// 実行：npm run e2e（インストール済みの Chrome を使う。スクリーンショットは引数のフォルダー、なければ一時フォルダーの study-e2e）
import { chromium } from 'playwright-core';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, PREFIX } from './serve.mjs';

const OUT = process.argv[2] || join(tmpdir(), 'study-e2e', 'main');
mkdirSync(OUT, { recursive: true });
const PORT = 8134;
const server = await startServer(PORT);
const BASE = `http://localhost:${PORT}${PREFIX}`;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SAMPLE = fileURLToPath(new URL('../../samples/sample-pack.json', import.meta.url));
const NOW = new Date('2026-12-03T21:00:00+09:00'); // 平日の夜（4時の区切りより後）
console.log(`スクリーンショット：${OUT}`);

const browser = await chromium.launch({ executablePath: CHROME });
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
ok((await page.title()) === '復習ナビ', 'タイトルは「復習ナビ」');
ok((await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', '初めて開くとダーク（端末がライトでも）');
ok((await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(13, 13, 13)', 'ダークの背景');
ok((await page.locator('meta[name="theme-color"]').evaluateAll((ms) => ms.map((m) => m.content))).every((c) => c === '#0d0d0d'), 'アドレスバーの色もダーク');
ok((await page.locator('.tabbar [data-tab]').allInnerTexts()).map((s) => s.trim()).join('/') === '今日/問題/模試/分析/設定', 'タブは 今日・問題・模試・分析・設定');
ok((await text('.empty h2')) === '問題パックがありません', '今日タブ：パックがないときの案内');
await auditOk('今日タブ（空）');
await shot('today-empty');
for (const [tab, title] of [
  ['mock', '模試'],
  ['stats', '分析'],
]) {
  await page.click(`[data-tab="${tab}"]`);
  await page.waitForFunction((t) => document.getElementById('page-title').textContent === t, title);
  ok((await text('.empty h2')) === '準備中', `${title}タブは「準備中」`);
}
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

console.log('\n---- コンソールのエラー・警告 ----');
console.log(problems.length ? problems.join('\n') : '（なし）');
ok(problems.length === 0, 'コンソールにエラー・警告なし');
await browser.close();
server.close();
console.log('\nALL DONE');
