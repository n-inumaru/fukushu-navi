// 今夜のパック（設計書 26）の通しテスト。Google への通信は、すべて偽物に差し替える（本物の Google にはつながない）：
//   https://accounts.google.com/gsi/client → 偽物のログイン（tests/fake-drive.mjs の fakeGsiScript）
//   https://www.googleapis.com/…          → 偽物のドライブ（createFakeDrive。マイドライブに「DS ＞ 復習 ＞ 今夜のパック.json」と紛らわしいファイルを置く）
// 確かめること：オフなら外部への通信 0件 → オンにする（readonly を求める）→ 取り込み → 今日タブのカード → 解く →
//   開き直して最初のタップで新しいパック → 壊れたファイル → 同期といっしょ → オフ。ドライブへの通信は、すべて許した形（isTonightUrl）だけ
// 実行：npm run e2e（e2e.mjs・sync.mjs のあとに続けて動く）。単体では node tests/e2e/tonight.mjs
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, PREFIX } from './serve.mjs';
import { createFakeDrive, fakeGsiScript, FAKE_EMAIL } from '../fake-drive.mjs';
import { tonightPackText } from '../fixtures.mjs';
import { isTonightUrl, SCOPE, SCOPE_READONLY, TONIGHT_FILE } from '../../js/drive.js';

const OUT = process.argv[2] || join(tmpdir(), 'study-e2e', 'tonight');
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.E2E_TONIGHT_PORT) || 8136;
const server = await startServer(PORT);
const BASE = `http://localhost:${PORT}${PREFIX}`;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SAMPLE = fileURLToPath(new URL('../../samples/sample-pack.json', import.meta.url));
const DEVICE = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' };
const TONIGHT_KEY = 'study-navi:tonight';
console.log(`スクリーンショット：${OUT}`);

// 偽物のドライブ：DS ＞ 復習 ＞ 今夜のパック.json と、読まれてはいけない紛らわしいもの
const fake = createFakeDrive();
const ds = fake.putMy({ name: 'DS', folder: true });
const review = fake.putMy({ name: '復習', folder: true, parent: ds });
const FILE = fake.putMy({ name: TONIGHT_FILE, parent: review, content: tonightPackText({ day: '2026-12-13', n: 3 }) });
const other = fake.putMy({ name: 'ほかのフォルダー', folder: true });
const DECOYS = [
  fake.putMy({ name: TONIGHT_FILE, parent: other, content: tonightPackText({ day: '2099-01-01', n: 9 }) }),
  fake.putMy({ name: TONIGHT_FILE, parent: review, content: tonightPackText({ day: '2099-01-02', n: 9 }), trashed: true }),
  fake.putMy({ name: TONIGHT_FILE, parent: review, content: tonightPackText({ day: '2099-01-03', n: 9 }), owned: false }),
  fake.putMy({ name: '間違いノート.md', parent: review, content: 'ないしょのメモ' }),
];

const browser = await chromium.launch({ executablePath: CHROME });
const problems = [];
let n = 0;
const step = (s) => console.log(`\n▶ ${s}`);
const ok = (cond, msg) => {
  if (!cond) throw new Error(`NG: ${msg}`);
  console.log(`  ✓ ${msg}`);
};
const until = async (fn, msg, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > end) throw new Error(`NG（時間切れ）: ${msg}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

/** 1台の端末（別の保存場所）。Google への通信は偽物に回し、外部への通信とドライブへの通信（メソッドつき）を記録する */
async function newDevice(label, iso) {
  const c = await browser.newContext(DEVICE);
  const dev = { label, c, p: null, net: [], drive: [] };
  c.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(`http://localhost:${PORT}/`) && !/^(data|blob):/.test(u)) dev.net.push(u);
  });
  await c.route('https://accounts.google.com/**', (route) =>
    route.request().url().startsWith('https://accounts.google.com/gsi/client')
      ? route.fulfill({ status: 200, contentType: 'text/javascript', body: fakeGsiScript })
      : route.fulfill({ status: 404, body: '' }),
  );
  await c.route('https://www.googleapis.com/**', async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    dev.drive.push({ method: req.method(), url: req.url() });
    const r = await fake.handle({ method: req.method(), url: req.url(), headers: req.headers(), body: req.postData() ?? '' });
    return route.fulfill({ status: r.status, headers: { ...r.headers, ...cors }, body: r.body });
  });
  const p = await c.newPage();
  dev.p = p;
  await p.clock.setFixedTime(new Date(iso));
  p.on('pageerror', (e) => problems.push(`pageerror(${label}): ${e.message}`));
  p.on('console', (m) => {
    if ((m.type() === 'error' || m.type() === 'warning') && !m.text().startsWith('Failed to load resource')) problems.push(`${m.type()}(${label}): ${m.text()}`);
  });
  await p.goto(BASE);
  await p.waitForSelector('#app:not([hidden])');
  return dev;
}

const shot = async (dev, name, full = true) => {
  n += 1;
  await dev.p.waitForTimeout(300);
  await dev.p.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: full });
};
const text = (dev, sel) => dev.p.locator(sel).first().innerText();
const modalOpen = (dev) => dev.p.waitForFunction(() => document.getElementById('modal').open);
const answer = async (dev, yes) => {
  await modalOpen(dev);
  await dev.p.click(`#modal [data-answer="${yes ? 'yes' : 'no'}"]`);
  await dev.p.waitForFunction(() => !document.getElementById('modal').open);
};
const idb = (dev, store) =>
  dev.p.evaluate(
    (s) =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('study-navi');
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const g = r.result.transaction(s).objectStore(s).getAll();
          g.onsuccess = () => {
            resolve(g.result);
            r.result.close();
          };
        };
      }),
    store,
  );
const tonightState = (dev) => dev.p.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), TONIGHT_KEY);
const gsiScopes = (dev) => dev.p.evaluate(() => window.__gsiScopes || []);
const tonightSets = async (dev) => (await idb(dev, 'packs')).find((p) => p.id === 'tonight')?.sets.map((s) => s.name) ?? [];
const openSettings = async (dev) => {
  await dev.p.click('[data-tab="settings"]');
  await dev.p.waitForSelector('#tonight-sec');
};
const openToday = async (dev) => {
  await dev.p.click('[data-tab="today"]');
  await dev.p.waitForSelector('.today-goal, .empty');
};

/** ドライブへの通信が、すべて今夜のパックで許した形か（同期のぶん＝appDataFolder・アップロードは allowSync のときだけ認める） */
function auditDrive(dev, label, { allowSync = false } = {}) {
  const known = new Set([FILE]);
  const bad = dev.drive.filter(({ method, url }) => {
    if (isTonightUrl(url, method, known)) return false;
    if (!allowSync) return true;
    const u = new URL(url);
    return !(u.searchParams.get('spaces') === 'appDataFolder' || u.pathname.startsWith('/upload/') || /\/files\/f\d+/.test(u.pathname) || u.pathname.endsWith('/about'));
  });
  ok(bad.length === 0, `${label}：ドライブへの通信は、決めた形だけ${bad.length ? `（${bad.map((b) => `${b.method} ${decodeURIComponent(b.url)}`).join(' / ')}）` : ''}`);
  const readIds = dev.drive.filter((d) => d.url.includes('alt=media')).map((d) => new URL(d.url).pathname.split('/').pop());
  ok(DECOYS.every((id) => !readIds.includes(id)), `${label}：紛らわしいファイル（別の場所・ごみ箱・共有・ほかのファイル）は読まない`);
}

async function auditOk(dev, label) {
  const a = await dev.p.evaluate(() => {
    const out = { unnamed: [], small: [] };
    const visible = (e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[hidden]') && !e.disabled;
    };
    for (const e of document.querySelectorAll('button, select, input:not([type=hidden]), a[href]')) {
      if (!visible(e)) continue;
      const modal = document.querySelector('dialog[open]');
      if (modal && !modal.contains(e)) continue;
      const name = (e.getAttribute('aria-label') || e.innerText || '').trim() || (e.labels?.[0]?.innerText.trim() ?? '');
      const id = `${e.tagName.toLowerCase()}${e.dataset.action ? `[${e.dataset.action}]` : ''}`;
      if (!name) out.unnamed.push(id);
      const r = e.getBoundingClientRect();
      if (r.width < 44 || r.height < 44) out.small.push(`${id} ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    return out;
  });
  ok(a.unnamed.length === 0, `${label}：ボタン・入力欄に名前がある${a.unnamed.length ? `（${a.unnamed.join(', ')}）` : ''}`);
  ok(a.small.length === 0, `${label}：タップの大きさが44px以上${a.small.length ? `（${a.small.join(', ')}）` : ''}`);
  const w = await dev.p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  ok(w[0] <= w[1], `${label}：横にはみ出さない`);
}

// ---------------------------------------------------------------
step('今夜のパックがオフの間は、外部への通信が1つもない（権限も求めない）');
const A = await newDevice('A', '2026-12-13T21:00:00+09:00');
await A.p.click('[data-tab="settings"]');
await A.p.setInputFiles('#pack-file', SAMPLE);
await answer(A, true);
await openToday(A);
ok((await A.p.locator('#tonight-card').count()) === 0, '今夜のパックがないので、今日タブにカードはない');
await openSettings(A);
const offText = await text(A, '#tonight-sec');
ok(offText.includes('DS ＞ 復習 ＞ 今夜のパック.json') && offText.includes('Google でログインしてオンにする'), '設定に「今夜のパック」の節（オフ）。読む場所を書いてある');
ok(A.net.length === 0, `外部への通信 0件${A.net.length ? `（${A.net.join(', ')}）` : ''}`);
ok((await A.p.evaluate(() => typeof window.google)) === 'undefined', 'Google のスクリプトを読み込んでいない');
await auditOk(A, '設定（今夜のパック・オフ）');
await shot(A, 'settings-tonight-off');

step('オンにする：確認 → ログイン（drive.readonly だけを求める）→ すぐ取り込む');
await A.p.click('[data-action="tonight-enable"]');
await modalOpen(A);
ok((await text(A, '#modal')).includes('今夜のパック.json」だけ'), '確認のダイアログに、読むのは1ファイルだけと書いてある');
await shot(A, 'tonight-enable-confirm', false);
await A.p.click('#modal [data-answer="yes"]');
await A.p.waitForFunction(() => document.querySelector('#modal .modal-title')?.innerText === '今夜のパックをオンにしました');
ok((await text(A, '#modal')).includes('取り込みました（2026-12-13・3問）'), '取り込んだセットと問題の数を出す');
await answer(A, true);
ok(JSON.stringify(await gsiScopes(A)) === JSON.stringify([SCOPE_READONLY]), '求めた範囲は drive.readonly だけ（同期がオフなので appdata は求めない）');
const st = await tonightState(A);
ok(st.enabled && st.accountHint === FAKE_EMAIL && st.setName === '2026-12-13' && st.count === 3, '状態：オン・ヒント・取り込んだセット（この端末の localStorage）');
ok(!JSON.stringify(st).includes('tok-'), 'トークンは保存しない（メモリだけ）');
ok(JSON.stringify(await tonightSets(A)) === '["2026-12-13"]', '問題パック tonight が入った');
ok(A.net.every((u) => u.startsWith('https://www.googleapis.com/') || u.startsWith('https://accounts.google.com/gsi/client')), '通信先は Google のログインとドライブだけ');
auditDrive(A, 'オンにしたとき');
ok(A.drive.every((d) => d.method === 'GET'), 'ドライブへの通信は GET だけ（書かない・消さない）');
ok((await text(A, '#tonight-sec')).includes(FAKE_EMAIL), '設定にアカウント');
await auditOk(A, '設定（今夜のパック・オン）');
await shot(A, 'settings-tonight-on');

step('今日タブ：「今夜のパック（3問）」のカード → 押すと、そのセットだけを解く');
await openToday(A);
await A.p.waitForSelector('#tonight-card');
ok((await text(A, '#tonight-card')).includes('今夜のパック（3問）') && (await text(A, '#tonight-card')).includes('2026-12-13'), 'カードに問題の数と日付');
ok((await text(A, '#tonight-card')).includes('まだ解いていない問題 3問'), 'まだ解いていない数');
await auditOk(A, '今日タブ（カード）');
await shot(A, 'today-tonight-card');
await A.p.click('[data-action="today-tonight"]');
await A.p.waitForSelector('.quiz');
ok((await text(A, '.quiz-count')).includes('3'), `出題は今夜のセットの3問（${await text(A, '.quiz-count')}）`);
await A.p.click('[data-action="dont-know"]');
await A.p.waitForSelector('.explain');
await shot(A, 'tonight-quiz');
await A.p.click('[data-action="quiz-exit"]');
await A.p.waitForFunction(() => !document.body.classList.contains('in-quiz'));
await openToday(A);
ok((await text(A, '#tonight-card')).includes('まだ解いていない問題 2問'), '1問解くと、残りが2問');
const att = await idb(A, 'attempts');
ok(att.length === 1 && att[0].qid === 'tonight:20261213-001', '記録は今夜のパックの問題として残る');

step('開き直す → オンなので Google のスクリプトを読み込む。最初のタップで静かにトークンを取り、新しい今夜のパックを取り込む');
fake.touchMy(FILE, tonightPackText({ day: '2026-12-14', n: 2 }));
await A.p.clock.setFixedTime(new Date('2026-12-14T21:00:00+09:00'));
A.drive.length = 0;
await A.p.reload();
await A.p.waitForSelector('#app:not([hidden])');
await A.p.waitForFunction(() => typeof window.google === 'object');
ok(A.drive.length === 0, 'タップの前は、ドライブと通信しない（トークンがない）');
await openToday(A);
await until(async () => JSON.stringify(await tonightSets(A)) === '["2026-12-14"]', '最初のタップのあと、新しい今夜のパックが入る');
ok((await A.p.evaluate(() => window.__gsiRequests)).includes(FAKE_EMAIL), 'ヒントつきで静かにトークンを取った');
await until(async () => (await A.p.locator('#tonight-card').count()) && (await text(A, '#tonight-card')).includes('今夜のパック（2問）'), 'カードが新しいセット（2問）になる');
ok((await idb(A, 'attempts')).length === 1, '前の日の記録は残る');
ok((await idb(A, 'questions')).filter((q) => q.packId === 'tonight' && q.removed).length === 3, '前の日の問題は removed（履歴ごと残す）');
auditDrive(A, '開き直したとき');

step('変わっていなければ、読み直さない（「いま確かめる」）');
const reads = () => A.drive.filter((d) => d.url.includes('alt=media')).length;
const r0 = reads();
await openSettings(A);
await A.p.click('[data-action="tonight-check"]');
await until(async () => (await text(A, '#tonight-result')).includes('新しい今夜のパックはまだありません'), '結果：新しいものはない');
ok(reads() === r0, '中身は取りに行かない（更新時刻で判断）');

step('壊れたファイル：前のパックのまま、理由を出す。今日タブに知らせる');
fake.touchMy(FILE, '{"format":1,"id":"tonight","title":"今夜のパック"');
await A.p.click('[data-action="tonight-check"]');
await until(async () => (await A.p.locator('#tonight-result.is-error').count()) > 0, '設定の結果がエラーになる');
ok((await text(A, '#tonight-sec')).includes('JSON として読めません'), '壊れている理由を出す');
ok(JSON.stringify(await tonightSets(A)) === '["2026-12-14"]', '前のパックのまま');
await shot(A, 'settings-tonight-bad');
await openToday(A);
ok((await text(A, '.sync-alert')).includes('今夜のパック'), '今日タブの上に、今夜のパックの知らせ');
ok((await A.p.locator('#tonight-card').count()) === 1, 'カードは前のセットのまま出す');
await shot(A, 'today-tonight-alert');
fake.touchMy(FILE, tonightPackText({ day: '2026-12-15', n: 4 }));
await openSettings(A);
await A.p.click('[data-action="tonight-check"]');
await until(async () => (await text(A, '#tonight-result')).includes('取り込みました（2026-12-15・4問）'), '直ったら取り込む');
auditDrive(A, '確かめ直したとき');

step('同期といっしょ：端末B で同期をオンにしてから今夜のパックをオンにすると、両方の範囲を求め、取り込んだパックは同期でドライブ（アプリ専用の場所）へ');
const B = await newDevice('B', '2026-12-15T21:30:00+09:00');
await B.p.click('[data-tab="settings"]');
await B.p.waitForSelector('#sync-sec');
await B.p.click('[data-action="sync-enable"]');
await modalOpen(B);
await B.p.click('#modal [data-name="スマホ"]');
await B.p.click('#modal [data-answer="yes"]');
await B.p.waitForFunction(() => document.querySelector('#modal .modal-title')?.innerText === '同期をオンにしました');
await answer(B, true);
ok(JSON.stringify(await gsiScopes(B)) === JSON.stringify([SCOPE]), '同期だけのときは appdata だけを求める');
await B.p.click('[data-action="tonight-enable"]');
await B.p.click('#modal [data-answer="yes"]');
await B.p.waitForFunction(() => document.querySelector('#modal .modal-title')?.innerText === '今夜のパックをオンにしました');
await answer(B, true);
ok((await gsiScopes(B))[1] === `${SCOPE} ${SCOPE_READONLY}`, '今夜のパックをオンにするとき、appdata と readonly を求める');
ok(JSON.stringify(await tonightSets(B)) === '["2026-12-15"]', 'B にも今夜のパックが入った');
await until(() => [...fake.files.values()].some((f) => f.name.startsWith('pack-tonight.')), '取り込んだパックを、同期でアプリ専用の場所へ送る');
await B.p.click('[data-action="sync-now"]');
await until(async () => !(await B.p.locator('[data-action="sync-now"][aria-disabled="true"]').count()) && (await text(B, '#sync-result')).includes('同期しました'), 'いま同期できる（同期はそのまま動く）');
auditDrive(B, '同期といっしょ', { allowSync: true });

step('オフにする：開き直すと、外部への通信が1つもない。取り込んだ問題と記録は残る');
await openSettings(A);
await A.p.click('[data-action="tonight-disable"]');
await answer(A, true);
const offSt = await tonightState(A);
ok(offSt.enabled === false && offSt.accountHint === null, 'オフ・アカウントのヒントを消した');
await until(async () => (await text(A, '#tonight-sec')).includes('Google でログインしてオンにする'), '設定はオフの表示に戻る');
A.net.length = 0;
await A.p.reload();
await A.p.waitForSelector('#app:not([hidden])');
await openToday(A);
await A.p.click('[data-tab="settings"]');
await A.p.click('[data-tab="today"]');
await A.p.waitForTimeout(800);
ok(A.net.length === 0, `開き直したあと、外部への通信 0件${A.net.length ? `（${A.net.join(', ')}）` : ''}`);
ok((await A.p.evaluate(() => typeof window.google)) === 'undefined', 'Google のスクリプトを読み込まない');
ok((await A.p.locator('#tonight-card').count()) === 1, '取り込んだ今夜のパックは残り、カードも出る');
ok((await A.p.locator('.sync-alert').count()) === 0, 'オフなので、今夜のパックの知らせは出さない');

console.log('\n---- コンソールのエラー・警告 ----');
console.log(problems.length ? problems.join('\n') : '（なし）');
ok(problems.length === 0, 'コンソールにエラー・警告なし');
await browser.close();
server.close();
console.log('\nALL DONE（今夜のパック）');
