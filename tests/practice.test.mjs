// 練習モード（出題の範囲・まとめ・記録）と、パックの削除・設定・書式のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePack, packToRecords, importPack, deletePack, packFootprint } from '../js/packs.js';
import { activeQuestions, changeConf, MAX_MS, packOverview, practiceList, practiceRun, recordAnswer, scopeLabel, sessionSummary, wrongQids } from '../js/practice.js';
import { answer, replay, review } from '../js/srs.js';
import { loadSettings, saveSettings, sanitizeSettings, DEFAULT_SETTINGS, SETTINGS_KEY, APP_NAME } from '../js/settings.js';
import { richText, pct } from '../js/format.js';
import { at, att, freshDb, samplePack, samplePackText } from './fixtures.mjs';

const loaded = () => {
  const v = validatePack(samplePack());
  const rec = packToRecords(v.pack, { now: 0 });
  return { pack: rec.pack, questions: rec.questions };
};

test('srs.answer：初めて・期限が来た問題は review と同じ。期限前の正解は変えない', () => {
  const day = '2026-12-03';
  assert.deepEqual(answer(null, { result: 'ok', conf: 'sure', day }), review(null, { result: 'ok', conf: 'sure', day }));
  const s = review(null, { result: 'ok', conf: 'sure', day }); // 12/6 が期限
  assert.equal(answer(s, { result: 'ok', conf: 'sure', day }), s, '同じ日にもう一度正解：変えない');
  assert.equal(answer(s, { result: 'ok', conf: 'sure', day: '2026-12-05' }), s, '期限前の正解：変えない');
  assert.deepEqual(answer(s, { result: 'ok', conf: 'sure', day: '2026-12-06' }), review(s, { result: 'ok', conf: 'sure', day: '2026-12-06' }), '期限の日は進む');
  assert.throws(() => answer(s, { result: 'x', day }), RangeError);
});

test('srs.answer：期限前の不正解はやり直し。今日すでに間違えた問題の2回目の不正解は数えない', () => {
  const day = '2026-12-03';
  const s = review(null, { result: 'ok', conf: 'sure', day });
  const failed = answer(s, { result: 'ng', day: '2026-12-04' });
  assert.deepEqual(failed, review(s, { result: 'ng', day: '2026-12-04' }));
  assert.equal(failed.lapses, 1);
  assert.equal(answer(failed, { result: 'ng', day: '2026-12-04' }), failed, '同じ日の2回目の不正解');
  assert.equal(answer(failed, { result: 'ok', conf: 'sure', day: '2026-12-04' }), failed, '同じ日に正解し直しても、予定は明日のまま');
  // 初めて解いて不正解 → 同じ日にもう一度不正解：lapses は1のまま
  const first = answer(null, { result: 'ng', day });
  assert.equal(answer(first, { result: 'ng', day }).lapses, 1);
});

test('replay も同じ決まりでたどる（画面で解いた状態と、作り直した状態が同じになる）', () => {
  const list = [att('x', 'ok', at(2026, 12, 3, 21), { conf: 'sure' }), att('x', 'ok', at(2026, 12, 3, 22), { conf: 'sure' }), att('x', 'ng', at(2026, 12, 4, 21))];
  let live = null;
  for (const a of list) live = answer(live, { result: a.result, conf: a.conf, day: a.ts < at(2026, 12, 4, 4) ? '2026-12-03' : '2026-12-04' });
  assert.deepEqual(replay(list), live);
  assert.equal(replay(list).interval, 1);
  assert.equal(replay(list).lapses, 1);
});

test('パックのまとめ：全体・分野・セットごとの 問題数・解いた数・間違えた数（最新の1回）', () => {
  const { pack, questions } = loaded();
  const attempts = [att('sample:1-001', 'ng', 1), att('sample:1-001', 'ok', 2), att('sample:1-002', 'ng', 3), att('sample:2-001', 'ok', 4), att('other:1', 'ng', 5)];
  const o = packOverview({ pack, questions, attempts });
  assert.deepEqual([o.total, o.solved, o.wrong], [10, 3, 1]);
  assert.deepEqual(
    o.areas.map((a) => [a.id, a.name, a.total, a.solved, a.wrong]),
    [
      ['1', 'くらしの算数', 5, 2, 1],
      ['2', 'ことば', 5, 1, 0],
    ],
  );
  assert.deepEqual(o.sets, [{ name: 'サンプル1', total: 10, solved: 3, wrong: 1 }]);
});

test('パックから消えた問題は、まとめにも出題にも入れない', () => {
  const { pack, questions } = loaded();
  questions[0].removed = true;
  assert.equal(activeQuestions(questions, 'sample').length, 9);
  assert.equal(packOverview({ pack, questions, attempts: [] }).total, 9);
  assert.equal(practiceList({ pack, questions, attempts: [], scope: { kind: 'all' } }).includes('sample:1-001'), false);
});

test('出題の範囲：全部・セット・分野。間違えた問題だけ（最新の1回が不正解）', () => {
  const { pack, questions } = loaded();
  const all = practiceList({ pack, questions, attempts: [], scope: { kind: 'all' } });
  assert.equal(all.length, 10);
  assert.equal(all[0], 'sample:1-001', 'パックの順番');
  assert.equal(practiceList({ pack, questions, attempts: [], scope: { kind: 'set', name: 'サンプル1' } }).length, 10);
  assert.deepEqual(practiceList({ pack, questions, attempts: [], scope: { kind: 'set', name: 'ない' } }), []);
  const area2 = practiceList({ pack, questions, attempts: [], scope: { kind: 'area', id: '2' } });
  assert.deepEqual(area2, ['sample:2-001', 'sample:2-002', 'sample:2-003', 'sample:2-004', 'sample:2-005']);
  const attempts = [att('sample:1-002', 'ng', 1), att('sample:2-003', 'ng', 2), att('sample:2-003', 'ok', 3), att('sample:2-004', 'ng', 4)];
  assert.deepEqual([...wrongQids(attempts)].sort(), ['sample:1-002', 'sample:2-004']);
  assert.deepEqual(practiceList({ pack, questions, attempts, scope: { kind: 'all' }, onlyWrong: true }), ['sample:1-002', 'sample:2-004']);
  assert.deepEqual(practiceList({ pack, questions, attempts, scope: { kind: 'area', id: '2' }, onlyWrong: true }), ['sample:2-004']);
});

test('範囲の名前', () => {
  const { pack } = loaded();
  assert.equal(scopeLabel(pack, { kind: 'all' }), '全部');
  assert.equal(scopeLabel(pack, { kind: 'set', name: 'サンプル1' }), 'サンプル1');
  assert.equal(scopeLabel(pack, { kind: 'area', id: '2' }, true), 'ことば（間違えた問題）');
});

test('1問の記録：正誤・自信（正解のときだけ）・時間（上限30分）と、次の状態', () => {
  const { questions } = loaded();
  const q = questions.find((x) => x.qid === 'sample:1-005'); // 複数選択 a = [0, 2, 4]
  const now = at(2026, 12, 3, 22);
  const r = recordAnswer({ q, answer: [4, 2, 0], conf: 'sure', now, ms: 12345.6, runId: 'r1' });
  assert.equal(r.result, 'ok');
  assert.deepEqual(r.attempt, { qid: 'sample:1-005', ts: now, mode: 'practice', result: 'ok', conf: 'sure', answer: [4, 2, 0], ms: 12346, runId: 'r1' });
  assert.deepEqual(r.state, { qid: 'sample:1-005', due: '2026-12-06', interval: 3, ease: 2.5, reps: 1, lapses: 0, last: '2026-12-03' });

  const wrong = recordAnswer({ q, answer: [0], conf: 'sure', now, ms: 99 * 60 * 1000 });
  assert.equal(wrong.result, 'ng');
  assert.equal(wrong.attempt.conf, null, '不正解に自信は付けない');
  assert.equal(wrong.attempt.ms, MAX_MS);

  // 自信を選び直す：同じ prev・now で呼び直すと、状態だけ変わる
  const unsure = recordAnswer({ q, answer: [0, 2, 4], conf: 'unsure', now });
  assert.equal(unsure.state.due, '2026-12-04');
  // 深夜（4時前）は前の日として数える
  const late = recordAnswer({ q, answer: [0, 2, 4], conf: 'sure', now: at(2026, 12, 4, 2) });
  assert.equal(late.state.last, '2026-12-03');
  // 記述の答えは文字列のまま残す
  const w = questions.find((x) => x.qid === 'sample:1-003');
  assert.equal(recordAnswer({ q: w, answer: '０．３', now }).attempt.answer, '０．３');
  assert.equal(recordAnswer({ q: w, answer: '０．３', now }).result, 'ok');
});

test('1問の記録：保存してある状態（qid つき）から進める。期限前の正解は変えない', () => {
  const { questions } = loaded();
  const q = questions.find((x) => x.qid === 'sample:1-001');
  const prev = { qid: q.qid, due: '2026-12-10', interval: 7, ease: 2.6, reps: 2, lapses: 0, last: '2026-12-03' };
  const r = recordAnswer({ q, answer: [0], conf: 'sure', prev, now: at(2026, 12, 5, 21) });
  assert.deepEqual(r.state, prev);
  const ng = recordAnswer({ q, answer: [1], prev, now: at(2026, 12, 5, 21) });
  assert.deepEqual([ng.state.interval, ng.state.reps, ng.state.lapses, ng.state.due], [1, 0, 1, '2026-12-06']);
});

test('練習の回と、終わりのまとめ', () => {
  const { pack } = loaded();
  const results = new Map([
    ['sample:1-001', 'ok'],
    ['sample:1-002', 'ng'],
    ['sample:1-003', 'ok'],
  ]);
  const run = practiceRun({ runId: 'r1', pack, scope: { kind: 'set', name: 'サンプル1' }, onlyWrong: false, startedAt: 10, now: 20, results });
  assert.deepEqual(run, { runId: 'r1', packId: 'sample', setName: 'サンプル1', mode: 'practice', label: 'サンプル1', startedAt: 10, endedAt: 20, score: 2, total: 3 });
  assert.deepEqual(sessionSummary(['sample:1-001', 'sample:1-002', 'sample:1-003', 'sample:1-004'], results), { total: 3, correct: 2, wrong: ['sample:1-002'], skipped: 1 });
});

test('パックの削除：問題・状態・記録・回をまとめて消す。ほかのパックは残る', async () => {
  const db = await freshDb();
  await importPack(db, samplePackText());
  const other = samplePack();
  other.id = 'other';
  other.sets[0].qs = other.sets[0].qs.slice(0, 2).map((q) => ({ ...q, id: q.id.replace('sample:', 'other:') }));
  await importPack(db, other);
  await db.write(['attempts', 'srs', 'runs'], (tx) => {
    tx.put('attempts', att('sample:1-001', 'ok', 1, { runId: 'r1' }));
    tx.put('attempts', att('sample:1-002', 'ng', 2, { runId: 'r1' }));
    tx.put('attempts', att('other:1-001', 'ok', 3));
    tx.put('srs', { qid: 'sample:1-001', due: '2026-12-04' });
    tx.put('srs', { qid: 'other:1-001', due: '2026-12-04' });
    tx.put('runs', { runId: 'r1', packId: 'sample' });
  });
  const f = await packFootprint(db, 'sample');
  assert.deepEqual([f.questions, f.attemptKeys.length, f.srsKeys.length, f.runKeys.length], [10, 2, 1, 1]);
  assert.deepEqual(await deletePack(db, 'sample'), { questions: 10, attempts: 2, runs: 1 });
  assert.equal(await db.get('packs', 'sample'), undefined);
  assert.deepEqual((await db.getAll('questions')).map((q) => q.packId), ['other', 'other']);
  assert.deepEqual((await db.getAll('attempts')).map((a) => a.qid), ['other:1-001']);
  assert.deepEqual((await db.getAll('srs')).map((s) => s.qid), ['other:1-001']);
  assert.equal(await db.count('runs'), 0);
  db.close();
});

test('設定：おかしな値は初期値。変える項目だけ保存できる', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);
  assert.deepEqual(sanitizeSettings({ dailyGoal: 0, theme: 'blue', dayStartHour: 13, appName: ' ' }), DEFAULT_SETTINGS);
  assert.equal(DEFAULT_SETTINGS.theme, 'dark', 'テーマの初期値はダーク');
  const s = saveSettings({ theme: 'light' }, storage);
  assert.equal(s.theme, 'light');
  assert.equal(JSON.parse(mem.get(SETTINGS_KEY)).theme, 'light');
  assert.equal(saveSettings({ dailyGoal: 30 }, storage).theme, 'light', 'ほかの項目は残る');
  mem.set(SETTINGS_KEY, '{壊れた');
  assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);
});

test('設定：アプリ名は保存してある値（仮称のころの名前）を使わず、いつも APP_NAME', () => {
  assert.equal(APP_NAME, 'スタディナビ');
  assert.equal(sanitizeSettings({ appName: '復習ナビ' }).appName, 'スタディナビ');
  assert.equal(sanitizeSettings({ appName: '弱点ナビ' }).appName, 'スタディナビ');
  const mem = new Map([[SETTINGS_KEY, JSON.stringify({ dailyGoal: 30, appName: '復習ナビ' })]]);
  const s = loadSettings({ getItem: (k) => mem.get(k) ?? null });
  assert.equal(s.appName, 'スタディナビ');
  assert.equal(s.dailyGoal, 30, 'ほかの設定は残る');
});

test('問題文の書式：コードと太字。ほかは無害にする', () => {
  assert.equal(richText('**すべて** 選べ'), '<b>すべて</b> 選べ');
  assert.equal(richText('`<canvas>` 要素'), '<code>&lt;canvas&gt;</code> 要素');
  assert.equal(richText('`a**b**c` と **x**'), '<code>a**b**c</code> と <b>x</b>');
  assert.equal(richText('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(pct(7, 10), '70%');
  assert.equal(pct(0, 0), '—');
});

test("設定：todayPack の既定は 'all'。文字列でない値・空は 'all'。選んだ値は保存される", () => {
  assert.equal(DEFAULT_SETTINGS.todayPack, 'all');
  assert.equal(sanitizeSettings({}).todayPack, 'all');
  for (const bad of [5, null, '', '  ', {}, ['x']]) assert.equal(sanitizeSettings({ todayPack: bad }).todayPack, 'all');
  assert.equal(sanitizeSettings({ todayPack: 'stat2' }).todayPack, 'stat2');
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  assert.equal(saveSettings({ todayPack: 'html5-lv2' }, storage).todayPack, 'html5-lv2');
  assert.equal(loadSettings(storage).todayPack, 'html5-lv2');
  assert.equal(saveSettings({ dailyGoal: 30 }, storage).todayPack, 'html5-lv2', 'ほかの項目を変えても残る');
});

// ---------------------------------------------------------------- 自信の切り替え（設計書 24）

const rec = (qid, result, ts, extra = {}) => ({ id: ts, qid, ts, mode: 'practice', result, conf: null, ...extra });

test('自信の切り替え：自信あり→あやふや・あやふや→自信あり。記録の conf・confAt と srs が変わる', () => {
  const t = at(2026, 12, 5, 21);
  const list = [rec('p:1', 'ok', t, { conf: 'sure' })];
  const before = replay(list, 4);
  const toUnsure = changeConf({ attempts: list, match: (a) => a.id === t, conf: 'unsure', now: t + 5000, dayStartHour: 4 });
  assert.equal(toUnsure.attempt.conf, 'unsure');
  assert.equal(toUnsure.attempt.confAt, t + 5000);
  assert.equal(toUnsure.attempt.id, t, '連番 id はそのまま（同じ記録を書き直す）');
  assert.equal(toUnsure.state.qid, 'p:1');
  assert.notEqual(toUnsure.state.due, before.due, 'あやふやは早く出る');
  assert.equal(list[0].conf, 'sure', '渡した記録は書き換えない');
  // 逆向き：あやふや → 自信あり で、元の状態に戻る
  const back = changeConf({ attempts: [toUnsure.attempt], match: (a) => a.id === t, conf: 'sure', now: t + 9000, dayStartHour: 4 });
  assert.equal(back.attempt.conf, 'sure');
  assert.equal(back.attempt.confAt, t + 9000);
  const { qid, ...state } = back.state;
  assert.deepEqual(state, before);
});

test('自信の切り替え：初めて選ぶ（conf なし）ときも confAt が入る。同じ自信・誤答・見つからない記録は何もしない', () => {
  const t = at(2026, 12, 5, 21);
  const first = changeConf({ attempts: [rec('p:1', 'ok', t)], match: (a) => a.ts === t, conf: 'sure', now: t + 10 });
  assert.equal(first.attempt.conf, 'sure');
  assert.equal(first.attempt.confAt, t + 10);
  assert.equal(changeConf({ attempts: [rec('p:1', 'ok', t, { conf: 'sure' })], match: () => true, conf: 'sure', now: t + 10 }), null, '同じ自信');
  assert.equal(changeConf({ attempts: [rec('p:1', 'ng', t)], match: () => true, conf: 'sure', now: t + 10 }), null, '誤答は誤答のまま');
  assert.equal(changeConf({ attempts: [rec('p:1', 'ok', t)], match: () => false, conf: 'sure', now: t + 10 }), null, '見つからない');
  assert.equal(changeConf({ attempts: [rec('p:1', 'ok', t)], match: () => true, conf: 'どちらでもない', now: t + 10 }), null, '知らない自信');
});

test('自信の切り替え：confAt は前の confAt より必ず新しくなる（時計が戻っていても）', () => {
  const t = at(2026, 12, 5, 21);
  const r = changeConf({ attempts: [rec('p:1', 'ok', t, { conf: 'sure', confAt: t + 100000 })], match: () => true, conf: 'unsure', now: t + 5 });
  assert.equal(r.attempt.confAt, t + 100001);
});

test('自信の切り替え：あとに別の記録があっても、srs は全部の記録から作り直す（replay と同じ）', () => {
  const day1 = at(2026, 12, 1, 21);
  const day9 = at(2026, 12, 9, 21);
  // 12/1 に正解（自信あり）→ 12/9 に不正解。12/1 の自信を あやふや に変える
  const list = [rec('p:1', 'ok', day1, { conf: 'sure' }), rec('p:1', 'ng', day9)];
  const r = changeConf({ attempts: list, match: (a) => a.ts === day1, conf: 'unsure', now: at(2026, 12, 10), dayStartHour: 4 });
  const expected = replay([{ ...list[0], conf: 'unsure', confAt: at(2026, 12, 10) }, list[1]], 4);
  const { qid, ...state } = r.state;
  assert.deepEqual(state, expected);
  assert.equal(state.reps, 0, '最後の不正解が残っている');
  assert.equal(state.last, '2026-12-09');
});

test('自信の切り替え：画面で解いたときの記録と srs が、あとから選んだ自信と同じ結果になる（recordAnswer と同じ）', () => {
  const v = validatePack(samplePack());
  const q = packToRecords(v.pack).questions[0];
  const now = at(2026, 12, 5, 21);
  const ans = (conf) => recordAnswer({ q, answer: [0], conf, prev: null, now, ms: 1000, runId: 'r', mode: 'practice', dayStartHour: 4 });
  const first = ans(null); // 答え合わせの時点（自信なし＝あやふや扱い）
  const viaChange = changeConf({ attempts: [{ ...first.attempt, id: 1 }], match: (a) => a.id === 1, conf: 'sure', now: now + 3000, dayStartHour: 4 });
  assert.deepEqual(viaChange.state, ans('sure').state);
  assert.equal(viaChange.attempt.conf, 'sure');
});

test("設定：statsPack の既定は 'all'。文字列でない値・空は 'all'。todayPack とは別に保存される（設計書 25）", () => {
  assert.equal(DEFAULT_SETTINGS.statsPack, 'all');
  assert.equal(sanitizeSettings({}).statsPack, 'all');
  for (const bad of [5, null, '', '  ', {}, ['x']]) assert.equal(sanitizeSettings({ statsPack: bad }).statsPack, 'all');
  assert.equal(sanitizeSettings({ statsPack: 'stat2' }).statsPack, 'stat2');
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  const s = saveSettings({ statsPack: 'html5-lv2' }, storage);
  assert.equal(s.statsPack, 'html5-lv2');
  assert.equal(s.todayPack, 'all', '今日タブの切り替えとは連動しない');
  assert.equal(saveSettings({ todayPack: 'stat2' }, storage).statsPack, 'html5-lv2');
  assert.equal(loadSettings(storage).todayPack, 'stat2');
  assert.equal(saveSettings({ dailyGoal: 30 }, storage).statsPack, 'html5-lv2', 'ほかの項目を変えても残る');
});
