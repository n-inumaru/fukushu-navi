// 問題の図（設計書 28）の通しテスト：取り込み → 練習・模試で図が出る → 大きく見る → 選択肢の選択とまざらない。架空の図だけを使う
// 実行：node tests/e2e/figures.mjs [スクリーンショットのフォルダー] [パックのファイル（省くと架空のパック）]
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, PREFIX } from './serve.mjs';

const OUT = process.argv[2] || join(tmpdir(), 'study-e2e', 'figures');
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.E2E_FIG_PORT) || 8137;
const server = await startServer(PORT);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
const ok = (cond, msg) => {
  if (!cond) throw new Error(`NG: ${msg}`);
  console.log(`  ✓ ${msg}`);
};
const problems = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ja-JP' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
  await page.goto(`http://localhost:${PORT}${PREFIX}`);
  await page.waitForSelector('#app:not([hidden])');

  const png = (label) =>
    page.evaluate((s) => {
      const c = Object.assign(document.createElement('canvas'), { width: 500, height: 320 });
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, 500, 320);
      g.fillStyle = '#000';
      g.font = '40px sans-serif';
      g.fillText(s, 40, 170);
      g.strokeRect(20, 20, 460, 280);
      return c.toDataURL('image/png');
    }, label);
  const fig = async (s) => ({ src: await png(s), alt: `架空の図 ${s}` });
  const pack = process.argv[3]
    ? readFileSync(process.argv[3], 'utf8')
    : JSON.stringify({
        format: 2, id: 'figs', title: '図のテスト', version: '1',
        exam: { areas: [['1', '図']], topics: { 1.1: '図' } },
        sets: [{ name: 'セット1', qs: [{ id: 'figs:1-001', t: '1.1', k: 's', q: '図を選べ。', f: [await fig('Q')], o: ['図①', '図②', '図③'], of: [await fig('1'), await fig('2'), null], a: [1], fix: true, w: ['×', '正解。', '×'] }] }],
      });
  await page.setInputFiles('#pack-file', { name: 'p.json', mimeType: 'application/json', buffer: Buffer.from(pack) });
  await page.waitForFunction(() => document.getElementById('modal').open);
  await page.screenshot({ path: join(OUT, '00-import.png') });
  await page.click('#modal [data-answer="yes"]');

  if (process.argv[3]) {
    // 本物のパックの見た目：アプリの表示の部品で全問をならべて撮る
    const n = await page.evaluate(async (text) => {
      const { stemHtml, choicesHtml, explainHtml } = await import('./js/q-view.js');
      const p = JSON.parse(text);
      const qs = p.sets.flatMap((s) => s.qs);
      document.getElementById('view').innerHTML = qs
        .map((q) => {
          const order = q.o ? q.o.map((_, i) => i) : [];
          return `<div class="quiz shot"><article class="q-card">${stemHtml(q)}${q.o ? choicesHtml(q, order, q.a, true) : ''}</article>${explainHtml(q, order, q.a, 'ok')}</div>`;
        })
        .join('');
      await Promise.all([...document.images].map((i) => i.decode()));
      return qs.length;
    }, pack);
    for (let i = 0; i < n; i += 1) await page.locator('.shot').nth(i).screenshot({ path: join(OUT, `q${String(i + 1).padStart(2, '0')}.png`) });
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${n}問：画面の横にはみ出さない`);
  } else {
    const zoomCheck = async (sel, name) => {
      await page.click(sel);
      await page.waitForFunction(() => document.getElementById('figure').open);
      ok(await page.locator('.figure-body img').evaluate((i) => i.complete && i.naturalWidth === 500 && i.getBoundingClientRect().width > innerWidth), `${name}：画面より大きく出る`);
      await page.screenshot({ path: join(OUT, `zoom-${name}.png`) });
      await page.click('.figure-close');
      await page.waitForFunction(() => !document.getElementById('figure').open && !document.getElementById('figure').innerHTML);
    };
    await page.click('[data-tab="questions"]');
    await page.click('.view [data-action="open-pack"], .view [data-pack]');
    await page.waitForSelector('[data-action="start"], [data-action="start-all"]');
    await page.click('[data-action="start"], [data-action="start-all"]');
    await page.waitForSelector('.q-fig img');
    ok((await page.locator('.choice .fig-img').count()) === 2, '練習：選択肢の図は2つ（図のない選択肢には出ない）');
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '練習：横にはみ出さない');
    await page.screenshot({ path: join(OUT, 'practice.png'), fullPage: true });
    await zoomCheck('.q-fig', '問題の図');
    await zoomCheck('.fig-zoom-btn >> nth=0', '選択肢の図');
    ok((await page.locator('.choice.is-picked').count()) === 0, '大きく見ても、選択肢は選ばれない');
    const small = await page.$$eval('.q-fig, .fig-zoom-btn', (b) => b.filter((x) => x.getBoundingClientRect().height < 44).length);
    ok(small === 0, 'ボタンは 44px 以上');
    await page.click('.choice[data-ch="1"] .fig-img');
    ok((await page.locator('.choice.is-picked[data-ch="1"]').count()) === 1, '選択肢の図を押すと、選べる');
    await page.click('[data-action="check"]');
    await page.waitForSelector('.explain.is-ok');
    await zoomCheck('.fig-zoom-btn >> nth=1', '答え合わせのあと');
    const review = await page.evaluate(async () => {
      const { reviewChoicesHtml } = await import('./js/q-view.js');
      const d = document.createElement('div');
      d.innerHTML = reviewChoicesHtml({ k: 's', o: ['a', 'b'], a: [0], of: [{ src: 'data:image/png;base64,AA==', alt: 'x"<b>' }, null] }, [0, 1], [1]);
      return [d.querySelectorAll('.fig-img').length, d.querySelector('.fig-img').alt, d.querySelectorAll('[data-zoom]').length];
    });
    ok(review.join() === '1,x"<b>,1', '模試の解説：選択肢の図と拡大ボタンが出る（説明の文字は無害にする）');
    await page.click('.q-fig');
    await page.waitForFunction(() => document.getElementById('figure').open);
    await page.goBack();
    await page.waitForTimeout(300);
    ok(!(await page.evaluate(() => document.getElementById('figure').open)), '図を開いたまま戻っても、図は残らない');
  }
  ok(problems.length === 0, `コンソールにエラーなし ${problems.join(' / ')}`);
  console.log('ALL DONE（図）');
} finally {
  await browser.close();
  server.close();
}
