// 1回分の結果の書き出し（設計書 23。純粋）。Claude に分析を頼むとき、バックアップ（全部の記録）ではなく、その回の分だけを渡すための JSON
//
// - 作るもとは DB に保存した記録（runs の1件と、その runId の attempts）。画面のメモリからは作らない
// - 全問に「番号・qid・正誤・選んだ答え・自信・時間」。不正解とあやふや（正解で自信が unsure）の問題にだけ、問題文・コード・選択肢・正解・分野・小分類を添える
//   解説（e・w・n）は入れない。パックから消えた問題・手元にない問題は qid と正誤だけ
// - 選択肢の記号は元の並び（A＝o[0]）。形式名は study-navi-result（バックアップの study-navi-backup とは別。バックアップの読み込みでは拒む）
import { LETTERS } from './grade.js';
import { areaOf } from './stats.js';

export const RESULT_FORMAT = 'study-navi-result';
export const RESULT_VERSION = 1;
const NOTE =
  'スタディナビの1回分の結果。answer・correct・choices の記号は元の選択肢の並び（A から）。answer が null は未回答（わからない）。conf：sure＝自信あり、unsure＝あやふや。不正解とあやふやの問題だけ問題文つき';

const pad = (n) => String(n).padStart(2, '0');

/** 端末の時刻帯つきの ISO 文字列（2026-12-10T21:30:00+09:00） */
export function isoLocal(ms) {
  const d = new Date(ms);
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** 書き出すファイル名：studynavi-result-20261210-2130-mock.json（日時は回の終わった時刻＝端末のローカル時刻） */
export function resultFileName(run) {
  const d = new Date(Number.isFinite(run?.endedAt) ? run.endedAt : Date.now());
  const mode = ['mock', 'practice', 'review'].includes(run?.mode) ? run.mode : 'run';
  return `studynavi-result-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}-${mode}.json`;
}

const letters = (idx) => [...idx].filter((j) => Number.isInteger(j) && j >= 0).map((j) => LETTERS[j] ?? String(j + 1));

/** 記録の答え → 書き出す答え。選択は記号の配列、記述は文字列、答えなし（未回答・わからない）は null */
function answerOf(a) {
  if (Array.isArray(a)) return a.length ? letters(a) : null;
  const s = typeof a === 'string' ? a : '';
  return s.trim() ? s : null;
}

/** 同じ回の記録を、問題ごとに最新の1件にする（ふつうは1問1件。同じ時刻なら配列の後ろ） */
function latestPerQid(attempts) {
  const map = new Map();
  for (const a of attempts) {
    const cur = map.get(a.qid);
    if (!cur || a.ts >= cur.ts) map.set(a.qid, a);
  }
  return map;
}

/** 出す順：模試は回の qids の順、そのほかは解いた順（時刻 → 記録の連番） */
function orderedAttempts(run, mine) {
  const byQid = latestPerQid(mine);
  const out = [];
  const used = new Set();
  if (Array.isArray(run.qids)) {
    for (const qid of run.qids) {
      if (byQid.has(qid) && !used.has(qid)) {
        used.add(qid);
        out.push(byQid.get(qid));
      }
    }
  }
  const rest = [...byQid.values()].filter((a) => !used.has(a.qid)).sort((a, b) => a.ts - b.ts || (a.id ?? 0) - (b.id ?? 0));
  return [...out, ...rest];
}

/** 問題文つきで書き出す問題か：不正解、またはあやふや（正解で自信が unsure） */
const wantsText = (a) => a.result === 'ng' || a.conf === 'unsure';

/**
 * 1回分の結果を作る（保存・整形はしない）
 * @param {object} p
 * @param {object} p.run runs ストアの1件
 * @param {object[]} p.attempts attempts（全部渡してよい。この回の runId の分だけ使う）
 * @param {Map<string, object>|object[]} p.byQid 問題（qid → 問題。配列でもよい）
 * @param {Map<string, object>|object[]} p.packs パック（id → パック。配列でもよい）
 * @param {string} [p.appVersion]
 * @param {number} [p.now] 書き出した時刻
 */
export function buildRunResult({ run, attempts, byQid, packs, appVersion = '', now = Date.now() }) {
  const qmap = byQid instanceof Map ? byQid : new Map((byQid || []).map((q) => [q.qid, q]));
  const pmap = packs instanceof Map ? packs : new Map((packs || []).map((p) => [p.id, p]));
  const mine = orderedAttempts(
    run,
    attempts.filter((a) => a.runId === run.runId),
  );
  const flagged = new Set(run.flagged || []);
  const known = (qid) => {
    const q = qmap.get(qid);
    return q && !q.removed ? q : null; // パックから消えた問題は、問題文を出さない
  };

  const items = mine.map((a, i) => {
    const q = known(a.qid);
    const it = { no: i + 1, qid: a.qid, result: a.result, conf: a.result === 'ok' ? (a.conf === 'sure' || a.conf === 'unsure' ? a.conf : null) : null, answer: answerOf(a.answer) };
    if (flagged.has(a.qid)) it.flag = true;
    if (Number.isFinite(a.ms) && a.ms >= 0) it.sec = Math.round(a.ms / 1000);
    if (q && wantsText(it)) {
      const pack = pmap.get(q.packId);
      const area = pack ? areaOf(q.t, pack.exam.areas) : null;
      const topicName = pack?.exam.topics?.[q.t];
      if (area) it.area = area[1];
      it.topic = topicName ? `${q.t} ${topicName}` : q.t;
      it.kind = q.k;
      it.q = q.q;
      if (q.c) it.code = q.c;
      if (q.f) it.figures = q.f.map((x) => x.alt); // 図は大きいので、説明の文だけ
      if (q.of) it.choiceFigures = q.of.map((x) => x?.alt ?? null);
      if (q.k === 'w') it.correct = [...q.a];
      else {
        it.choices = q.o.map((o, j) => `${LETTERS[j]}. ${o}`);
        it.correct = letters(q.a);
      }
    }
    return it;
  });

  // この回で使ったパック：回の記録 → 解いた問題のパック、の順（重複なし）
  const ids = [...(run.packIds?.length ? run.packIds : run.packId ? [run.packId] : [])];
  for (const a of mine) {
    const pid = known(a.qid)?.packId ?? qmap.get(a.qid)?.packId;
    if (pid && !ids.includes(pid)) ids.push(pid);
  }
  const packList = ids.map((id) => {
    const p = pmap.get(id);
    return p ? { id, title: p.title, version: p.version } : { id };
  });

  // 分野別（パックごと。パックの exam.areas の順。解いた問題がある分野だけ）
  const areas = [];
  for (const id of ids) {
    const pack = pmap.get(id);
    if (!pack) continue;
    for (const [aid, name] of pack.exam.areas || []) {
      const inArea = mine.filter((a) => {
        const q = known(a.qid);
        return q && q.packId === id && areaOf(q.t, pack.exam.areas)?.[0] === aid;
      });
      if (inArea.length) areas.push({ pack: id, area: name, correct: inArea.filter((a) => a.result === 'ok').length, total: inArea.length });
    }
  }

  const score = Number.isFinite(run.score) ? run.score : items.filter((x) => x.result === 'ok').length;
  const total = Number.isFinite(run.total) ? run.total : items.length;
  const r = { mode: run.mode, label: run.label ?? '' };
  if (run.setName) r.setName = run.setName;
  r.packs = packList;
  if (Number.isFinite(run.startedAt)) r.startedAt = isoLocal(run.startedAt);
  if (Number.isFinite(run.endedAt)) r.endedAt = isoLocal(run.endedAt);
  r.score = score;
  r.total = total;
  if (run.mode === 'mock') {
    if (typeof run.pass === 'number') {
      r.pass = run.pass;
      if (typeof run.passed === 'boolean') r.passed = run.passed;
    }
    if (Number.isFinite(run.usedSec)) r.usedSec = run.usedSec;
    if (Number.isFinite(run.limitSec)) r.limitSec = run.limitSec;
    if (typeof run.timeUp === 'boolean') r.timeUp = run.timeUp;
  }

  return { format: RESULT_FORMAT, version: RESULT_VERSION, appVersion, exportedAt: isoLocal(now), note: NOTE, run: r, areas, items };
}

/** 問題文つきの問題の数（シートの説明に出す） */
export const detailCount = (result) => result.items.filter((it) => 'q' in it).length;

/**
 * 整形：全体は字下げ2。run は1行、areas と items は1つ1行（字下げの空白でトークンを使わないため）。JSON.parse で読める
 * @param {object} obj buildRunResult の戻り値
 */
export function resultJson(obj) {
  const lines = Object.entries(obj).map(([k, v]) => {
    const key = JSON.stringify(k);
    if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === 'object')) {
      return `  ${key}: [\n${v.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]`;
    }
    return `  ${key}: ${JSON.stringify(v)}`;
  });
  return `{\n${lines.join(',\n')}\n}\n`;
}
