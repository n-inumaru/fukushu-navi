// 同期（設計書 21・同期フェーズC）の通しテスト。Google への通信は、すべて偽物に差し替える（本物の Google にはつながない）：
//   https://accounts.google.com/gsi/client → 偽物のログイン（tests/fake-drive.mjs の fakeGsiScript）
//   https://www.googleapis.com/…          → 偽物のドライブ（tests/fake-drive.mjs の createFakeDrive。テストの中のメモリだけ）
// 2つの「端末」＝別々のブラウザーの保存場所（context）で解いた記録が、同期で合体することを確かめる。アカウントは架空（test@example.com）
// 実行：npm run e2e（e2e.mjs のあとに続けて動く）。単体では node tests/e2e/sync.mjs
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, PREFIX } from './serve.mjs';
import { createFakeDrive, fakeGsiScript, FAKE_EMAIL } from '../fake-drive.mjs';
import { fileURLToPath } from 'node:url';

const OUT = process.argv[2] || join(tmpdir(), 'study-e2e', 'sync');
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.E2E_SYNC_PORT) || 8135;
const server = await startServer(PORT);
const BASE = `http://localhost:${PORT}${PREFIX}`;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SAMPLE = fileURLToPath(new URL('../../samples/sample-pack.json', import.meta.url));
const DEVICE = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' };
const SYNC_KEY = 'study-navi:sync';
console.log(`スクリーンショット：${OUT}`);

const fake = createFakeDrive();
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

/**
 * 1台の「端末」：別の保存場所（context）。Google への通信は偽物に回し、外部への通信を記録する
 * @param {string} label
 * @param {string} iso この端末の時計（解いた記録の時刻）
 */
async function newDevice(label, iso) {
  const c = await browser.newContext(DEVICE);
  const dev = { label, c, p: null, net: [], offline: false, hits: 0 };
  c.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(`http://localhost:${PORT}/`) && !/^(data|blob):/.test(u)) dev.net.push(u);
  });
  await c.route('https://accounts.google.com/**', (route) =>
    dev.gsiOff ? route.abort('internetdisconnected') : route.request().url().startsWith('https://accounts.google.com/gsi/client')
      ? route.fulfill({ status: 200, contentType: 'text/javascript', body: fakeGsiScript })
      : route.fulfill({ status: 404, body: '' }),
  );
  await c.route('https://www.googleapis.com/**', async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    dev.hits += 1;
    dev.lastHitAt = Date.now();
    if (dev.offline) return route.abort('internetdisconnected');
    const r = await fake.handle({ method: req.method(), url: req.url(), headers: req.headers(), body: req.postData() ?? '' });
    return route.fulfill({ status: r.status, headers: { ...r.headers, ...cors }, body: r.body });
  });
  const p = await c.newPage();
  dev.p = p;
  await p.clock.setFixedTime(new Date(iso));
  p.on('pageerror', (e) => problems.push(`pageerror(${label}): ${e.message}`));
  p.on('console', (m) => {
    // 偽物のドライブが返した 401・切った通信は、ブラウザーが「読み込めなかった」と出す（テストでわざと起こしているもの）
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
const syncState = (dev) => dev.p.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), SYNC_KEY);
const recKeys = async (dev) => (await idb(dev, 'attempts')).map((a) => `${a.qid}@${a.ts}`).sort();
const googleCalls = (dev) => dev.net.filter((u) => u.startsWith('https://www.googleapis.com/'));
const fileOf = async (dev) => fake.json(`records-${(await syncState(dev)).deviceId}.json`);

async function importSample(dev) {
  await dev.p.click('[data-tab="settings"]');
  await dev.p.setInputFiles('#pack-file', SAMPLE);
  await answer(dev, true);
}
/** 問題タブのサンプルを「わからない」で k問解いて、やめる（記録は k件） */
async function solve(dev, k) {
  await dev.p.click('[data-tab="questions"]');
  // 問題タブは、前に開いたパックの中のままのことがある
  await dev.p.waitForSelector('.pack-card[data-id="sample"], [data-action="start"][data-scope="all"]');
  if (await dev.p.locator('.pack-card[data-id="sample"]').count()) await dev.p.click('.pack-card[data-id="sample"]');
  await dev.p.click('[data-action="start"][data-scope="all"]');
  await dev.p.waitForSelector('.quiz');
  for (let i = 0; i < k; i++) {
    const before = await text(dev, '.quiz-count');
    await dev.p.click('[data-action="dont-know"]');
    await dev.p.waitForSelector('.explain');
    await dev.p.click('[data-action="next"]');
    await dev.p.waitForFunction((b) => document.querySelector('.quiz-count')?.innerText !== b, before);
  }
  await dev.p.click('[data-action="quiz-exit"]');
  await dev.p.waitForFunction(() => !document.body.classList.contains('in-quiz'));
}
const openSettings = async (dev) => {
  await dev.p.click('[data-tab="settings"]');
  await dev.p.waitForSelector('#sync-sec');
};
/** 設定の「同期をオンにする」→ 名前 → ログイン（偽物）→ 最初の同期 */
async function enableSync(dev, name, { pick = false } = {}) {
  await openSettings(dev);
  await dev.p.click('[data-action="sync-enable"]');
  await modalOpen(dev);
  if (pick) await dev.p.click(`#modal [data-name="${name}"]`);
  else await dev.p.fill('#sync-name', name);
  await dev.p.click('#modal [data-answer="yes"]');
}
async function syncNow(dev) {
  const hits = dev.hits;
  await dev.p.click('[data-action="sync-now"]');
  // 通信が始まり、0.6秒通信がなく、ボタンが押せる（同期が終わって描き直した）まで待つ
  await until(
    async () => dev.hits > hits && Date.now() - dev.lastHitAt > 600 && !(await dev.p.locator('[data-action="sync-now"][aria-disabled="true"]').count()),
    `${dev.label}：いま同期が終わる`,
  );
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
step('端末A（PC）：同期がオフの間は、外部への通信が1つもない');
const A = await newDevice('A', '2026-12-06T21:00:00+09:00');
await importSample(A);
await solve(A, 3);
await openSettings(A);
ok((await text(A, '#sync-sec')).includes('Google でログインしてオンにする'), '設定に「同期」の節（オフ）');
ok((await text(A, '#sync-sec')).includes('問題パック'), '同期の説明に、問題パックも合わせること');
ok((await idb(A, 'attempts')).length === 3, 'A で3問解いた');
ok(A.net.length === 0, `外部への通信 0件${A.net.length ? `（${A.net.join(', ')}）` : ''}`);
ok((await A.p.evaluate(() => typeof window.google)) === 'undefined', 'Google のスクリプトを読み込んでいない');
await auditOk(A, '設定（同期オフ）');
await shot(A, 'settings-sync-off');

step('端末A：同期をオンにする（名前 → ログイン → 最初の同期）。入力欄に勝手にフォーカスしない');
await A.p.evaluate(() => localStorage.setItem('e2e:gsi-prefix', 'a'));
await A.p.click('[data-action="sync-enable"]');
await modalOpen(A);
ok((await A.p.evaluate(() => document.activeElement?.id)) !== 'sync-name', '名前の入力欄に勝手にフォーカスしない（キーボードが出ない）');
ok(['PC', 'スマホ'].includes(await A.p.inputValue('#sync-name')), `はじめの名前は端末から推測（${await A.p.inputValue('#sync-name')}）`);
await A.p.click('#modal [data-name="PC"]');
ok((await A.p.inputValue('#sync-name')) === 'PC', '「PC」を押すと名前が PC に');
await A.p.focus('#sync-name');
await A.p.keyboard.press('Enter');
ok((await A.p.evaluate(() => document.getElementById('modal').open && document.activeElement?.id !== 'sync-name')), 'Enter はキーボードを閉じるだけ（ダイアログは閉じない）');
await auditOk(A, '名前のダイアログ');
await shot(A, 'sync-enable-name', false);
await A.p.click('#modal [data-answer="yes"]');
await A.p.waitForFunction(() => document.querySelector('#modal .modal-title')?.innerText === '同期をオンにしました');
ok((await text(A, '#modal')).includes('ほかの端末はまだありません'), 'はじめての同期：ほかの端末はまだない');
await answer(A, true);
const stA = await syncState(A);
ok(stA.enabled && stA.deviceName === 'PC' && stA.accountHint === FAKE_EMAIL, '同期の状態：オン・端末名 PC・アカウントのヒント（この端末の localStorage だけ）');
ok(!JSON.stringify(stA).includes('tok-'), 'トークンは保存しない（メモリだけ）');
ok((await A.p.evaluate(() => window.__gsiRequests.length)) === 1, 'ログインの窓は1回');
const fA = await fileOf(A);
ok(fA.format === 'study-navi-sync' && fA.attempts.length === 3 && fA.deviceName === 'PC', 'ドライブに A のファイル（記録3件）');
ok(!JSON.stringify(fA).includes(FAKE_EMAIL), '同期のファイルにメールアドレスを入れない');
ok((await text(A, '#sync-sec')).includes(FAKE_EMAIL) && (await text(A, '#sync-sec')).includes('PC（この端末）'), '設定にアカウントと「PC（この端末）」');
ok(A.net.every((u) => u.startsWith('https://www.googleapis.com/') || u.startsWith('https://accounts.google.com/gsi/client')), '通信先は Google のログインとドライブだけ');
await auditOk(A, '設定（同期オン）');
await shot(A, 'settings-sync-on');

step('端末B（スマホ）：別の保存場所で2問解いて、同期をオンにすると A の記録が入る');
const B = await newDevice('B', '2026-12-06T21:30:00+09:00');
await importSample(B);
await solve(B, 2);
await B.p.evaluate(() => localStorage.setItem('e2e:gsi-prefix', 'b'));
await enableSync(B, 'Pixel 9');
await B.p.waitForFunction(() => document.querySelector('#modal .modal-title')?.innerText === '同期をオンにしました');
ok((await text(B, '#modal')).includes('ほかの端末から 3件の記録を入れました'), 'B：「ほかの端末から 3件の記録を入れました」');
await answer(B, true);
ok((await idb(B, 'attempts')).length === 5, 'B の記録は 3＋2＝5件');
ok((await text(B, '#sync-sec')).includes('PC'), 'B の「同期している端末」に PC');
ok(fake.byName(`records-${(await syncState(B)).deviceId}.json`).length === 1, 'ドライブに B のファイル');

step('端末A：「いま同期」で B の記録が入り、両方が同じ中身・同じ復習の予定になる');
await openSettings(A);
await syncNow(A);
ok((await idb(A, 'attempts')).length === 5, 'A の記録も5件');
ok(JSON.stringify(await recKeys(A)) === JSON.stringify(await recKeys(B)), 'A と B の記録が同じ（問題と時刻）');
const srsSort = (l) => JSON.stringify(l.sort((x, y) => (x.qid < y.qid ? -1 : 1)));
ok(srsSort(await idb(A, 'srs')) === srsSort(await idb(B, 'srs')), 'A と B の間隔反復の予定が同じ（記録から作り直した）');
ok((await text(A, '#sync-result')).includes('ほかの端末から 2件'), '前回の結果：ほかの端末から2件');
ok((await text(A, '.device-rows')).includes('Pixel 9'), '「同期している端末」に Pixel 9');
await A.p.click('[data-tab="today"]');
await A.p.waitForSelector('#sync-line');
ok((await text(A, '#sync-line')).includes('同期済み（12月6日 21:00）'), '今日タブに小さく「同期済み（時刻）」');
ok((await A.p.locator('.sync-alert').count()) === 0, 'エラーでないときは目立たせない');
await shot(A, 'today-sync-line');

step('端末A：開き直す → 同期が有効なので Google のスクリプトを読み込む。最初のタップで、ヒントつきで静かにトークンを取って同期');
A.net.length = 0;
const listCalls = () => fake.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/drive/v3/files')).length;
const lists0 = listCalls();
await A.p.reload();
await A.p.waitForSelector('#sync-line');
await A.p.waitForFunction(() => !!window.google);
ok(A.net.some((u) => u.startsWith('https://accounts.google.com/gsi/client')), '起動時に Google のスクリプトを読み込む（同期が有効なときだけ）');
await A.p.waitForTimeout(500);
ok(googleCalls(A).length === 0, 'タップするまでは、ドライブと通信しない（トークンがない）');
await A.p.click('[data-tab="stats"]');
await until(() => listCalls() > lists0, '最初のタップのあとで同期する');
ok(JSON.stringify(await A.p.evaluate(() => window.__gsiRequests)) === JSON.stringify([FAKE_EMAIL]), '最初のタップで1回だけ、アカウントのヒントつきで取る');
await A.p.click('[data-tab="today"]');
ok((await A.p.evaluate(() => window.__gsiRequests.length)) === 1, '次のタップでは取らない（トークンがある）');

step('解き終わったら同期する（解く画面は止めない）');
await A.p.clock.setFixedTime(new Date('2026-12-06T21:10:00+09:00')); // 同じ問題を同じ時刻に解いた記録にならないように、時計を進める
await solve(A, 1);
await until(async () => (await fileOf(A)).attempts.length === 6, 'A のファイルが6件に（解き終わりの同期）');
ok(true, 'やめたあと、少し待って同期した');

step('トークン切れ（401）：記録は変わらず、エラーを目立たせる → もう一度「いま同期」で静かに取り直して同期');
const issued = await A.p.evaluate(() => window.__gsiRequests.length);
fake.isValid = (t) => typeof t === 'string' && t.startsWith('tok-') && !(t.startsWith('tok-a-') && Number(t.split('-')[2]) <= issued);
const before401 = await recKeys(A);
await openSettings(A);
await syncNow(A);
ok((await syncState(A)).lastResult.code === 'login', '前回の結果：ログインが切れた');
ok((await text(A, '#sync-result')).includes('ログインが切れました'), '設定にエラーの文');
ok((await A.p.locator('[data-action="sync-login"]').count()) === 1, '「ログイン」のボタンが出る');
ok(JSON.stringify(await recKeys(A)) === JSON.stringify(before401), '記録は変わらない');
// 次のタップで静かに取り直す。ここでは、静かな取り直しが失敗する（ログインを断った）場合を見る
await A.p.evaluate(() => localStorage.setItem('e2e:gsi-mode', 'deny'));
const silent0 = await A.p.evaluate(() => window.__gsiRequests.length);
await A.p.click('[data-tab="today"]');
await A.p.waitForSelector('.sync-alert');
ok((await A.p.evaluate(() => window.__gsiRequests.length)) === silent0 + 1, 'タップで1回、静かに取り直しを試した（失敗）');
ok((await text(A, '.sync-alert')).includes('ログインが切れました'), '今日タブの上に、目立つ同期のエラー（押すと設定へ）');
ok((await A.p.locator('.today-goal').count()) === 1, '今日タブ自体はふつうに使える');
await auditOk(A, '今日タブ（同期のエラー）');
await shot(A, 'today-sync-alert');
await A.p.click('.sync-alert');
await A.p.waitForSelector('#sync-sec');
await A.p.evaluate(() => localStorage.setItem('e2e:gsi-mode', 'ok'));
const hits401 = A.hits;
await A.p.click('[data-action="sync-login"]');
await until(async () => A.hits > hits401 && Date.now() - A.lastHitAt > 600 && (await syncState(A)).lastResult?.code === 'ok', '「ログイン」で取り直して同期できる');
ok((await A.p.evaluate(() => window.__gsiRequests.at(-1))) === FAKE_EMAIL, '取り直しもヒントつき');
await A.p.waitForFunction(() => !document.querySelector('[data-action="sync-login"]'));
ok(true, '「ログイン」のボタンは消える');
fake.isValid = (t) => typeof t === 'string' && t.startsWith('tok-');

step('オフライン：同期は黙って失敗し、解く画面は止まらない。電波が戻れば同期できる');
A.offline = true;
await syncNow(A);
ok((await syncState(A)).lastResult.code === 'offline', '前回の結果：通信できない');
ok(!(await A.p.evaluate(() => document.getElementById('modal').open)), 'ダイアログは出さない');
await A.p.clock.setFixedTime(new Date('2026-12-06T21:20:00+09:00'));
await solve(A, 1);
await A.p.waitForTimeout(2000);
ok((await idb(A, 'attempts')).length === 7, 'オフラインでも解けて、記録は端末に残る（7件）');
await A.p.click('[data-tab="today"]');
await A.p.waitForSelector('#sync-line');
ok((await A.p.locator('.sync-alert').count()) === 0 && (await text(A, '#sync-line')).includes('通信できませんでした'), '今日タブ：オフラインは目立たせない（小さく出す）');
A.offline = false;
await openSettings(A);
await syncNow(A);
ok((await syncState(A)).lastResult.code === 'ok' && (await fileOf(A)).attempts.length === 7, '電波が戻ると同期できる（A のファイル7件）');

step('壊れた相手のファイル：飛ばして同期し、自分の記録とファイルは壊さない');
const badId = fake.put('records-deadbeef0001.json', '{ broken json');
await syncNow(A);
ok((await syncState(A)).lastResult.code === 'partial', '前回の結果：一部読めない');
ok((await text(A, '#sync-result')).includes('一部の端末のファイルを読めませんでした'), '設定にエラーの文');
ok((await A.p.locator('.device-row.is-bad').count()) === 1, '読めない端末に印');
ok((await idb(A, 'attempts')).length === 7 && (await fileOf(A)).attempts.length === 7, '自分の記録・ファイルは7件のまま');
await shot(A, 'settings-sync-partial');
fake.files.delete(badId);
await syncNow(A);
ok((await syncState(A)).lastResult.code === 'ok', '壊れたファイルがなくなれば、元どおり');

step('ログイン拒否：端末C は同期がオンにならず、ドライブに何も書かない');
const C = await newDevice('C', '2026-12-06T22:00:00+09:00');
await C.p.evaluate(() => localStorage.setItem('e2e:gsi-mode', 'deny'));
const filesBefore = fake.files.size;
await enableSync(C, 'タブレット', { pick: true });
await C.p.waitForFunction(() => document.querySelector('#modal .modal-title')?.innerText === '同期をオンにできませんでした');
ok((await text(C, '#modal')).includes('ログインが取り消されました'), '「ログインが取り消されました」');
await answer(C, true);
ok((await syncState(C))?.enabled !== true, '同期はオフのまま');
ok(fake.files.size === filesBefore && googleCalls(C).length === 0, 'ドライブとは通信していない');
await C.p.evaluate(() => localStorage.setItem('e2e:gsi-mode', 'popup'));
await C.p.click('[data-action="sync-enable"]');
await answer(C, true);
await C.p.waitForFunction(() => document.querySelector('#modal .modal-title')?.innerText === '同期をオンにできませんでした');
ok((await text(C, '#modal')).includes('窓を開けませんでした'), '窓が開けない：「もう一度ボタンを押してください」');
await answer(C, true);
await C.c.close();

step('問題パックの同期：端末D は、パックを取り込まずに同期をオンにするだけで、パックと記録が入る');
const D = await newDevice('D', '2026-12-06T22:10:00+09:00');
await D.p.evaluate(() => localStorage.setItem('e2e:gsi-prefix', 'd'));
const packPosts0 = fake.calls.filter((c) => c.method === 'POST').length;
await enableSync(D, 'タブレット', { pick: true });
await D.p.waitForFunction(() => document.querySelector('#modal .modal-title')?.innerText === '同期をオンにしました');
ok((await text(D, '#modal')).includes('問題パック 1個を受け取りました'), 'D：「問題パック 1個を受け取りました」');
await answer(D, true);
ok((await idb(D, 'questions')).length === 10 && (await idb(D, 'packs'))[0]?.id === 'sample', 'D にサンプルのパックが入った');
ok((await idb(D, 'attempts')).length === 7, 'D に A・B の記録（7件）も入った');
await D.p.waitForSelector('.pack-rows');
ok((await text(D, '.pack-rows')).includes('サンプル'), '設定のパックの一覧に出る');
ok(fake.calls.filter((c) => c.method === 'POST').length === packPosts0 + 1, 'D が作ったのは自分の記録のファイルだけ（同じパックは送らない）');
const packNames = () => [...fake.files.values()].filter((f) => f.name.startsWith('pack-')).map((f) => f.name);
ok(packNames().length === 1, `ドライブのパックのファイルは1つ（${packNames().join(', ')}）`);
await solve(D, 1);
ok((await idb(D, 'attempts')).length === 8, 'D で受け取ったパックを解ける');
await shot(D, 'settings-pack-received');

step('問題パックの更新：A で新しい版を取り込むと、D も新しい版になる（古い版のファイルは消す）');
const v2 = JSON.parse(readFileSync(SAMPLE, 'utf8'));
v2.version = '2026-12-10';
v2.sets[0].qs[0].q += '（改訂）';
await A.p.clock.setFixedTime(new Date('2026-12-06T22:20:00+09:00'));
await A.p.click('[data-tab="settings"]');
await A.p.setInputFiles('#pack-file', { name: 'sample-v2.pack.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(v2)) });
await modalOpen(A);
ok((await text(A, '#modal')).includes('ほかの端末にも次の同期でこのパックが入ります'), '取り込みの結果に、同期で入ることを出す');
await answer(A, true);
await until(() => packNames().length === 1 && fake.json(packNames()[0]).pack.version === '2026-12-10', 'A が新しい版を送り、古い版のファイルを消す（取り込みのあとの同期）', 10000);
await openSettings(D);
await syncNow(D);
ok((await idb(D, 'packs'))[0].version === '2026-12-10', 'D のパックも新しい版に');
ok((await idb(D, 'questions')).find((q) => q.qid === 'sample:1-001').q.endsWith('（改訂）'), '問題の中身も新しい');
ok((await idb(D, 'attempts')).length === 8, 'D の記録はそのまま');
ok((await text(D, '.pack-rows')).includes('版 2026-12-10'), '設定のパックの一覧の版も新しい');
await D.c.close();

// ---------------------------------------------------------------
// 模試の途中保存の同期（設計書 22）
const flat = async (dev, sel) => (await text(dev, sel)).replace(/\s/g, '');
const mockStore = (dev) => dev.p.evaluate(() => Object.values(JSON.parse(localStorage.getItem('study-navi:mock') || '{}')));
const fileMocks = async (dev) => (await fileOf(dev)).mocks?.progress ?? [];
async function openMockSet(dev) {
  await dev.p.click('[data-tab="mock"]');
  await dev.p.waitForSelector('.row-btn[data-action="open-set"], [data-action="mock-start"]');
  if (!(await dev.p.locator('[data-action="mock-start"]').count())) await dev.p.click('.row-btn[data-action="open-set"][data-pack="sample"][data-set="サンプル1"]');
  await dev.p.waitForSelector('[data-action="mock-start"]');
}
async function mockNext(dev) {
  const before = await flat(dev, '.mock-qno');
  await dev.p.click('[data-action="mock-next"]');
  await dev.p.waitForFunction((b) => document.querySelector('.mock-qno')?.innerText.replace(/\s/g, '') !== b, before);
}
/** 画面に戻ったとき（visibilitychange）の同期を起こす。時計を進めて、間引き（30秒）に当たらないようにする */
async function comeBack(dev, iso) {
  await dev.p.clock.setFixedTime(new Date(iso));
  const hits = dev.hits;
  await dev.p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await until(async () => dev.hits > hits && Date.now() - dev.lastHitAt > 600, `${dev.label}：画面に戻ったときの同期が終わる`);
}

step('模試の途中保存：B は先に模試のセットを開いておく（トークンは 21:30 に取ったものが有効なので、タップでは同期しない）');
await B.p.clock.setFixedTime(new Date('2026-12-06T22:25:00+09:00'));
const hitsB0 = B.hits;
await openMockSet(B);
ok((await B.p.locator('.mock-resume').count()) === 0, 'B：まだ途中保存はない（「始める」）');

step('模試の途中保存：A で2問答えて中断 → 同期でドライブに載る');
await A.p.clock.setFixedTime(new Date('2026-12-06T22:30:00+09:00'));
await openMockSet(A);
await A.p.click('[data-action="mock-start"]');
await A.p.waitForSelector('.mock-exam');
await A.p.locator('.mock-exam [data-action="pick"]').first().click();
await mockNext(A);
await A.p.locator('.mock-exam [data-action="pick"]').first().click();
await mockNext(A);
ok((await flat(A, '.mock-list-btn')).includes('回答済み2／10'), 'A：回答済み 2／10');
await A.p.click('[data-action="mock-exit"]');
await A.p.waitForSelector('.mock-resume');
const runA = (await mockStore(A))[0].runId;
await until(async () => (await fileMocks(A)).some((p) => p.runId === runA && Object.keys(p.answers).length === 2), 'A：中断のあとの同期で、途中保存が A のファイルに入る');

step('B（スマホ）：開いたままの「始める」を押すと、同期を待って、A の続きから解ける');
await B.p.clock.setFixedTime(new Date('2026-12-06T22:28:00+09:00')); // 前の同期（21:30）から30秒より後。トークンはまだ有効
ok(B.hits === hitsB0 && (await B.p.locator('.mock-resume').count()) === 0, 'B：画面はまだ「始める」のまま（同期していない）');
await B.p.click('[data-action="mock-start"]');
await B.p.waitForSelector('.mock-exam');
ok((await text(B, '#toast')).includes('ほかの端末の途中保存を確かめています'), 'B：「ほかの端末の途中保存を確かめています…」');
ok((await mockStore(B))[0]?.runId === runA, 'B：A と同じ回');
ok((await flat(B, '.mock-qno')) === 'Q3／10', 'B：A で止めた問題（Q3）から');
ok((await flat(B, '.mock-list-btn')).includes('回答済み2／10'), 'B：A で答えた2問が入っている');
await shot(B, 'mock-resumed-from-A', false);
await B.p.click('[data-action="mock-flag"]');
await mockNext(B);
await B.p.locator('.mock-exam [data-action="pick"]').first().click();
ok((await flat(B, '.mock-list-btn')).includes('回答済み3／10・見直し1'), 'B：続きを解いた（回答済み 3・見直し 1）');
await B.p.click('[data-action="mock-exit"]');
await B.p.waitForSelector('.mock-resume');
await until(async () => (await fileMocks(B)).some((p) => p.runId === runA && Object.keys(p.answers).length === 3), 'B：中断のあとの同期で、B のファイルに入る');

step('A：いま同期 → 模試タブの「途中」が B の続きになる');
await openSettings(A);
await syncNow(A);
await A.p.click('[data-tab="mock"]');
await A.p.waitForSelector('.mock-resume');
ok((await flat(A, '.mock-resume')).includes('回答済み3／10問・見直し1問'), 'A：セットの画面に B の続き（回答済み 3・見直し 1）');

step('A で開いている間に、B で解き進める → A に戻ると、B の続きに置き換わる');
await A.p.click('[data-action="mock-start"]');
await A.p.waitForSelector('.mock-exam');
ok((await flat(A, '.mock-qno')) === 'Q4／10', 'A：B で止めた問題（Q4）から');
await B.p.clock.setFixedTime(new Date('2026-12-06T22:50:00+09:00'));
await B.p.click('[data-action="mock-start"]');
await B.p.waitForSelector('.mock-exam');
await mockNext(B);
await B.p.locator('.mock-exam [data-action="pick"]').first().click();
await B.p.click('[data-action="mock-exit"]');
await B.p.waitForSelector('.mock-resume');
await until(async () => (await fileMocks(B)).some((p) => Object.keys(p.answers).length === 4), 'B：4問目を答えて中断 → B のファイルに入る');
await comeBack(A, '2026-12-06T22:55:00+09:00');
await until(async () => (await flat(A, '.mock-list-btn')).includes('回答済み4／10'), 'A：開いていた模試が B の続き（回答済み 4）に置き換わる');
ok((await text(A, '#toast')).includes('ほかの端末で解いた続きを読み込みました'), 'A：「ほかの端末で解いた続きを読み込みました」');
ok((await flat(A, '.mock-qno')) === 'Q5／10', 'A：B で止めた問題（Q5）');
await shot(A, 'mock-replaced-by-B', false);

step('B で採点 → A で開いていた模試は閉じて、A の途中保存も消える');
await B.p.clock.setFixedTime(new Date('2026-12-06T23:00:00+09:00'));
await B.p.click('[data-action="mock-start"]');
await B.p.waitForSelector('.mock-exam');
await B.p.click('[data-action="mock-palette"]');
await B.p.click('#sheet [data-action="mock-finish"]');
await answer(B, true);
await B.p.waitForSelector('.mock-result');
await until(async () => (await fileOf(B)).runs.some((r) => r.runId === runA) && (await fileMocks(B)).length === 0, 'B：採点のあとの同期で、回が載り、途中保存が消える');
await comeBack(A, '2026-12-06T23:05:00+09:00');
await until(async () => !(await A.p.evaluate(() => document.body.classList.contains('in-quiz'))), 'A：開いていた模試が閉じる');
ok((await text(A, '#toast')).includes('採点（またはやり直し）したので、閉じました'), 'A：「ほかの端末でこの模試を採点（またはやり直し）したので、閉じました」');
ok((await mockStore(A)).length === 0, 'A：途中保存は消えた（閉じるときに書き戻さない）');
ok((await idb(A, 'runs')).some((r) => r.runId === runA), 'A：B で採点した回が入っている（結果の履歴）');
await A.p.waitForSelector('[data-action="mock-start"]');
ok((await A.p.locator('.mock-resume').count()) === 0, 'A：セットの画面は「始める」に戻る');
ok((await fileMocks(A)).length === 0, 'A のファイルにも途中保存はない（B に戻らない）');
await B.p.click('.quiz-bar [data-action="mock-exit"]');
await B.p.waitForSelector('[data-action="mock-start"]');

step('模試の設定の同期：A で変えた時間と目安が B に入る。B の新しい変更が A に入る。パックの値に戻すと、古い上書きは生き返らない（設計書 24）');
const CFG_KEY = JSON.stringify(['sample', 'サンプル1']);
const cfgOf = (dev) => dev.p.evaluate((k) => JSON.parse(localStorage.getItem('study-navi:mock-config') || 'null')?.[k] ?? null, CFG_KEY);
const fileCfg = async (dev) => (await fileOf(dev)).mockConfig?.[CFG_KEY] ?? null;
const sheetClosedOn = (dev) => dev.p.waitForFunction(() => !document.getElementById('sheet').open);
/** 模試のセットの画面で「時間と目安を変える」→ 入力 → 保存（reset ＝パックの値に戻す） */
async function changeConfig(dev, iso, { limit, pass, reset = false }) {
  await dev.p.clock.setFixedTime(new Date(iso));
  await openMockSet(dev);
  await dev.p.click('[data-action="mock-config"]');
  await dev.p.waitForFunction(() => document.getElementById('sheet').open);
  if (reset) await dev.p.click('#cfg-reset');
  else {
    if (limit !== undefined) await dev.p.fill('#cfg-limit', limit);
    if (pass !== undefined) await dev.p.fill('#cfg-pass', pass);
    await dev.p.click('#cfg-save');
  }
  await sheetClosedOn(dev);
}
await changeConfig(A, '2026-12-06T23:10:00+09:00', { limit: '25', pass: '80' });
const ca = await cfgOf(A);
ok(ca && ca.limitMin === 25 && ca.pass === 0.8, `A：25分・80% を保存（${JSON.stringify(ca)}）`);
await until(async () => (await fileCfg(A))?.limitMin === 25, 'A：変えたあとの同期で、A のファイルの mockConfig に入る');
await comeBack(B, '2026-12-06T23:11:00+09:00');
await until(async () => (await cfgOf(B))?.limitMin === 25, 'B：画面に戻ったときの同期で、A の設定が入る');
ok(JSON.stringify(await cfgOf(B)) === JSON.stringify(ca), 'B の設定は A と同じ（時刻も）');
await openMockSet(B);
ok((await flat(B, '.mock-info')).includes('制限時間25分（変更済み）') && (await flat(B, '.mock-info')).includes('合格の目安80%（10問中8問）（変更済み）'), 'B：セットの画面に 25分・80%（10問中8問）');
await shot(B, 'mock-config-synced', false);
await changeConfig(B, '2026-12-06T23:12:00+09:00', { pass: '60' });
await until(async () => (await fileCfg(B))?.pass === 0.6, 'B：目安を60%にして同期');
await comeBack(A, '2026-12-06T23:13:00+09:00');
await until(async () => (await cfgOf(A))?.pass === 0.6, 'A：B の新しい設定（60%）が入る');
ok((await cfgOf(A)).limitMin === 25, 'A：時間は 25分のまま（B の設定に両方の項目が入っているため）');
await changeConfig(A, '2026-12-06T23:14:00+09:00', { reset: true });
const reset = await cfgOf(A);
ok(Object.keys(reset).join() === 'updatedAt', `A：パックの値に戻した（項目なし・updatedAt だけ。${JSON.stringify(reset)}）`);
await until(async () => Object.keys((await fileCfg(A)) ?? {}).join() === 'updatedAt', 'A のファイルにも「戻した」印が載る');
await comeBack(B, '2026-12-06T23:15:00+09:00');
await until(async () => Object.keys((await cfgOf(B)) ?? {}).join() === 'updatedAt', 'B：戻した設定が伝わる（B の古い上書きは消える）');
await openMockSet(B);
ok((await flat(B, '.mock-info')).includes('制限時間10分') && (await flat(B, '.mock-info')).includes('合格の目安70%（10問中7問）') && (await B.p.locator('.mock-info .muted').count()) === 0, 'B：パックの値（10分・70%）に戻った');
await comeBack(A, '2026-12-06T23:16:00+09:00');
ok(Object.keys((await cfgOf(A)) ?? {}).join() === 'updatedAt', 'A：B のファイルの古い上書きが生き返らない');
ok(JSON.stringify(await cfgOf(A)) === JSON.stringify(await cfgOf(B)), 'A と B の設定が同じ');
ok(!JSON.stringify(await fileOf(A)).includes(FAKE_EMAIL), '同期のファイルにメールアドレスは入らない（mockConfig を足しても）');

step('バックアップの読み込み：同期がオンなら、確認ダイアログに同期との関係を出す');
await B.p.click('[data-tab="settings"]');
const backup = { format: 'study-navi-backup', version: 1, appVersion: '0.8.0', exportedAt: Date.parse('2026-12-01T12:00:00Z'), settings: { dailyGoal: 20, dayStartHour: 4 }, packs: [], attempts: [], srs: [], runs: [] };
await B.p.setInputFiles('#backup-file', { name: 'studynavi-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
await modalOpen(B);
ok((await text(B, '#modal')).includes('同期がオンです') && (await text(B, '#modal')).includes('次の同期で戻ってきます'), '「同期がオンです…ほかの端末で解いた記録は、次の同期で戻ってきます」');
await shot(B, 'backup-confirm-sync', false);
await answer(B, false);

step('パックの削除は、同期でほかの端末にも効く（墓標）');
await A.p.clock.setFixedTime(new Date('2026-12-06T23:30:00+09:00')); // 削除は、B が解いた（21:30。模試の採点は 23:00）よりあと
await openSettings(A);
await A.p.click('[data-action="delete-pack"][data-id="sample"]');
await modalOpen(A);
ok((await text(A, '#modal')).includes('ほかの端末からも、このパックとその記録が'), '削除の確認に、同期でほかの端末からも消えることを出す');
await answer(A, true);
await until(async () => (await fileOf(A)).tombstones.some((t) => t.packId === 'sample'), 'A のファイルに墓標が入る（削除のあとの同期）');
await openSettings(B);
await syncNow(B);
ok((await idb(B, 'attempts')).filter((a) => a.qid.startsWith('sample:')).length === 0, 'B のサンプルの記録も消えた（生き返らない）');
ok((await idb(B, 'questions')).length === 0 && (await idb(B, 'packs')).length === 0, 'B のパックも消えた');
ok(packNames().length === 0, 'ドライブのパックのファイルも消えた');

step('圏外で開いた：電波が戻ったら、開き直さなくても、次のタップで同期が始まる');
A.gsiOff = true; // Google のログインのスクリプトも読み込めない
A.offline = true;
await A.p.reload();
await A.p.waitForSelector('#app:not([hidden])');
await A.p.click('[data-tab="today"]');
await A.p.waitForTimeout(500);
ok((await A.p.evaluate(() => typeof window.google)) === 'undefined', '圏外：ログインの準備ができていない');
A.gsiOff = false;
A.offline = false;
await A.p.clock.setFixedTime(new Date('2026-12-06T23:40:00+09:00'));
const hitsBack = A.hits;
await A.p.click('[data-tab="questions"]'); // このタップで準備をやり直す
await A.p.waitForTimeout(500);
await A.p.click('[data-tab="today"]'); // 次のタップでトークンを取って同期
await until(async () => A.hits > hitsBack && Date.now() - A.lastHitAt > 600, '電波が戻ったあとのタップで同期する');
ok((await syncState(A)).lastResult.code === 'ok', '同期できた');

step('同期をオフにする：ヒントを消す。開き直すと、外部への通信が1つもない');
await openSettings(A);
await A.p.click('[data-action="sync-disable"]');
await answer(A, true);
const off = await syncState(A);
ok(off.enabled === false && off.accountHint === null, 'オフ・アカウントのヒントを消した');
ok(!!off.deviceId && off.deviceName === 'PC', '端末ID・端末名は残す（オンに戻すと同じファイルを使う）');
A.net.length = 0;
await A.p.reload();
await A.p.waitForSelector('#app:not([hidden])');
await A.p.click('[data-tab="today"]');
await A.p.click('[data-tab="settings"]');
await A.p.waitForTimeout(800);
ok(A.net.length === 0, `開き直したあと、外部への通信 0件${A.net.length ? `（${A.net.join(', ')}）` : ''}`);
ok((await A.p.evaluate(() => typeof window.google)) === 'undefined', 'Google のスクリプトを読み込まない');
ok((await A.p.locator('#sync-line, .sync-alert').count()) === 0, '今日タブにも同期の表示はない');

step('サービスワーカーは Google への通信をキャッシュしない');
await B.p.evaluate(() => navigator.serviceWorker.ready);
const cached = await B.p.evaluate(async () => {
  const urls = [];
  for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) urls.push(r.url);
  return urls;
});
ok(cached.length > 0 && cached.every((u) => u.startsWith(`http://localhost:${PORT}/`)), `キャッシュは自分のサイトのファイルだけ（${cached.length}件）`);

console.log('\n---- コンソールのエラー・警告 ----');
console.log(problems.length ? problems.join('\n') : '（なし）');
ok(problems.length === 0, 'コンソールにエラー・警告なし');
await browser.close();
server.close();
console.log('\nALL DONE（同期）');
