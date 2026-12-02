// 模試の結果 CSV の取り込み（設計書 7.3）
//
// CSV は html5-lv2-mock（mock-exam-builder の模試）の「結果を Claude に渡す」で書き出したもの。
// 先頭の行：模試,モード,日時,問題番号,問題ID,分野,小分類,形式,結果,あなたの回答,正解,見直し,問題文,コード,選択肢
// - 「問題ID」は「模試の番号-問題の番号」（例 1-23。並べ替え前の、セットの中の番号）。
//   「模試」（セットの名前）＋ この番号 で、パックの問題（setName・no）に結びつける。
//   問題ID が読めない行だけ「問題番号」を使う（「間違えた問題」の練習では、問題番号は解いた順なので使わない）
// - 結果：正解・○ → ok、不正解・× → ng。未回答は、本番では ng（採点で不正解と同じ）、練習では取り込まない
// - 同じ日時・同じ qid の記録は重複させない（同じ CSV を2回取り込んでも増えない）
// - 自信（conf）は CSV にないので null。取り込んだ問題は、その問題の全部の履歴から間隔反復の状態を作り直す
import { DEFAULT_DAY_START_HOUR, dateTimeToMs } from './dates.js';
import { replay } from './srs.js';

export const REQUIRED_COLUMNS = ['模試', 'モード', '日時', '結果'];
const OK_WORDS = new Set(['正解', '○', '〇', '◯', 'o', 'ok', 'true', '1']);
const NG_WORDS = new Set(['不正解', '×', '✕', '✖', 'x', 'ng', 'false', '0']);
const BLANK_WORDS = new Set(['未回答', '']);

/** CSV の文字列 → 行の配列（各行はセルの配列）。"..." の中の , ・改行・"" に対応。先頭の BOM は外す */
export function parseCsv(text) {
  const s = String(text).replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

/** 結果のセル → 'ok' | 'ng' | 'blank' | null（読めない） */
export function resultOf(cell) {
  const v = String(cell ?? '').trim().toLowerCase();
  if (OK_WORDS.has(v)) return 'ok';
  if (NG_WORDS.has(v)) return 'ng';
  if (BLANK_WORDS.has(v)) return 'blank';
  return null;
}

/** モードのセル → 'mock'（本番）| 'practice'（練習） */
export const modeOf = (cell) => (String(cell ?? '').trim().startsWith('本番') ? 'mock' : 'practice');

/** 「本番（12:34・時間切れ）」→ 使った秒数（754）。書いていなければ null */
export function usedSecOf(cell) {
  const m = /（(\d+):(\d{2})/.exec(String(cell ?? ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * 取り込みの計画（保存はしない。純粋な関数）
 * @param {string} text CSV の中身
 * @param {object} p
 * @param {object[]} p.questions 保存してある問題 { qid, packId, setName, no, q }
 * @param {object[]} [p.attempts] 保存してある履歴（重複の確認と、間隔反復の作り直しに使う）
 * @param {object[]} [p.runs] 保存してある runs（同じ回を2回入れないため）
 * @param {string} [p.packId] 結びつけるパックを1つに決める（なければ、セットの名前で全部のパックから探す）
 * @param {number} [p.dayStartHour] 1日の区切り（時）
 */
export function planCsvImport(text, { questions, attempts = [], runs = [], packId = null, dayStartHour = DEFAULT_DAY_START_HOUR }) {
  const rows = parseCsv(text);
  const head = (rows[0] || []).map((h) => h.trim());
  const col = Object.fromEntries(head.map((h, i) => [h, i]));
  const missing = REQUIRED_COLUMNS.filter((c) => !(c in col));
  if (!('問題ID' in col || '問題番号' in col)) missing.push('問題ID');
  if (missing.length) {
    return { ok: false, errors: [`模試の結果 CSV ではありません（先頭の行に ${missing.join('・')} がない）`] };
  }

  // セットの名前＋番号 → 問題（同じ名前のセットが複数のパックにあれば「決められない」）
  const index = new Map();
  for (const q of questions) {
    if (packId && q.packId !== packId) continue;
    const key = `${q.setName}\u0000${q.no}`;
    index.set(key, index.has(key) ? 'ambiguous' : q);
  }

  const seen = new Set(attempts.map((a) => `${a.qid}\u0000${a.ts}`));
  const knownRuns = new Set(runs.map((r) => r.runId));
  const get = (r, name) => (name in col ? String(r[col[name]] ?? '').trim() : '');

  const newAttempts = [];
  const newRuns = new Map();
  const skipped = [];
  const warnings = [];
  let duplicates = 0;

  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const skip = (reason) => skipped.push({ line, reason });
    const setName = get(r, '模試');
    const modeText = get(r, 'モード');
    const mode = modeOf(modeText);
    const ts = dateTimeToMs(get(r, '日時'));
    if (ts == null) return skip('日時が読めません');
    const result = resultOf(get(r, '結果'));
    if (!result) return skip(`結果「${get(r, '結果')}」が読めません`);
    if (result === 'blank' && mode === 'practice') return skip('練習で未回答の問題（解いていないので取り込まない）');

    const idMatch = /^\s*\d+\s*-\s*(\d+)\s*$/.exec(get(r, '問題ID'));
    let no = idMatch ? Number(idMatch[1]) : null;
    if (no == null && !modeText.includes('間違えた') && /^\d+$/.test(get(r, '問題番号'))) no = Number(get(r, '問題番号'));
    if (no == null) return skip('問題ID が読めません');
    const q = index.get(`${setName}\u0000${no}`);
    if (!q) return skip(`「${setName}」の${no}問目が、取り込んだパックにありません`);
    if (q === 'ambiguous') return skip(`「${setName}」が複数のパックにあり、どれの問題か決められません`);
    if ('問題文' in col && get(r, '問題文') && q.q && get(r, '問題文') !== q.q.trim()) {
      warnings.push(`${line}行目：「${setName}」の${no}問目の問題文が、パックと違います（パックが更新された可能性）`);
    }

    const key = `${q.qid}\u0000${ts}`;
    if (seen.has(key)) {
      duplicates += 1;
      return;
    }
    seen.add(key);

    const runId = `csv:${q.packId}:${setName}:${ts}`;
    newAttempts.push({ qid: q.qid, ts, mode, result: result === 'ok' ? 'ok' : 'ng', conf: null, answer: get(r, 'あなたの回答'), ms: null, runId, source: 'csv' });
    if (!knownRuns.has(runId)) {
      if (!newRuns.has(runId)) {
        const used = usedSecOf(modeText);
        newRuns.set(runId, { runId, packId: q.packId, setName, mode, startedAt: used != null ? ts - used * 1000 : ts, endedAt: ts, score: 0, total: 0, source: 'csv' });
      }
      const run = newRuns.get(runId);
      run.total += 1;
      if (result === 'ok') run.score += 1;
    }
  });

  // 取り込んだ問題の、間隔反復の状態を作り直す（保存してある履歴＋取り込む履歴を古い順に）
  const touched = new Set(newAttempts.map((a) => a.qid));
  const byQid = new Map([...touched].map((qid) => [qid, []]));
  for (const a of [...attempts, ...newAttempts]) if (byQid.has(a.qid)) byQid.get(a.qid).push(a);
  const srs = [...byQid].map(([qid, list]) => ({ qid, ...replay(list, dayStartHour) }));

  return {
    ok: true,
    attempts: newAttempts,
    runs: [...newRuns.values()],
    srs,
    summary: { rows: rows.length - 1, imported: newAttempts.length, duplicates, skipped, warnings, runs: newRuns.size, questions: touched.size },
  };
}

/**
 * CSV を取り込む（IndexedDB から読んで、計画して、まとめて書く）
 * @param {object} db db.js の openDb の戻り値
 */
export async function importCsv(db, text, { packId = null, dayStartHour = DEFAULT_DAY_START_HOUR } = {}) {
  const [questions, attempts, runs] = await Promise.all([db.getAll('questions'), db.getAll('attempts'), db.getAll('runs')]);
  const plan = planCsvImport(text, { questions, attempts, runs, packId, dayStartHour });
  if (!plan.ok) return plan;
  if (plan.attempts.length) {
    await db.write(['attempts', 'runs', 'srs'], (tx) => {
      for (const a of plan.attempts) tx.put('attempts', a);
      for (const r of plan.runs) tx.put('runs', r);
      for (const s of plan.srs) tx.put('srs', s);
    });
  }
  return { ok: true, ...plan.summary };
}
