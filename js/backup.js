// バックアップ（設計書 3-8・フェーズ5）。書き出し・読み込み。
//
// - 書き出すもの：解いた記録（attempts）・間隔反復の状態（srs）・回（runs）・設定のうち1日の目標と区切り・
//   模試ごとの制限時間・合格の目安を画面で上書きした値（mockConfig。設計書 24）。
//   問題パック本体は含めない（元のファイルから取り込み直せる）。含めるのは、どのパックの記録かの目印（id・名前・版）だけ
// - 読み込み：いまの記録を**置き換える**（attempts・srs・runs を全部消して、バックアップのものにする）。1つのトランザクションなので、途中で失敗したらいまの記録は変わらない
//   ほかの端末の記録とまぜる読み込みは、やらない（間隔反復の状態がまざると、どちらが新しいか決められないため）
// - 中身は検証する（壊れた行は落として数える）。attempts の連番（id）は書き出さない（読み込むと付け直す）
import { normalizeDayStartHour } from './dates.js';
import { isValidState } from './srs.js';
import { RESULT_FORMAT } from './result-export.js';
import { cleanMockConfig } from './mock-config.js';

export const BACKUP_FORMAT = 'study-navi-backup';
export const BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
const MODES = new Set(['practice', 'review', 'mock']);
const pad = (n) => String(n).padStart(2, '0');

/** 書き出すファイル名：studynavi-backup-20261203.json（端末のローカル日付） */
export function backupFileName(now = Date.now()) {
  const d = new Date(now);
  return `studynavi-backup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.json`;
}

/**
 * バックアップを作る（保存はしない）
 * @param {object} db db.js の openDb の戻り値
 * @param {{ settings?: object, appVersion?: string, now?: number, mockConfig?: object }} [opts] mockConfig は js/mock-config.js の loadMockConfig の戻り値
 */
export async function buildBackup(db, { settings = {}, appVersion = '', now = Date.now(), mockConfig = {} } = {}) {
  const [packs, attempts, srs, runs] = await Promise.all([db.getAll('packs'), db.getAll('attempts'), db.getAll('srs'), db.getAll('runs')]);
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appVersion,
    exportedAt: now,
    settings: { dailyGoal: settings.dailyGoal, dayStartHour: settings.dayStartHour },
    packs: packs.map((p) => ({ id: p.id, title: p.title, version: p.version })),
    mockConfig: cleanMockConfig(mockConfig),
    attempts: attempts.map(({ id, ...rest }) => rest),
    srs,
    runs,
  };
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * 解いた記録1件を調べる（同期の js/sync.js も使う）。正しければ連番 id を除いた写し、壊れていれば null
 * 必須：qid（空でない文字列）・ts（数）・result（ok／ng）。mode はなくてもよい（あれば practice／review／mock）
 */
export function cleanAttempt(a) {
  if (!(isObj(a) && typeof a.qid === 'string' && a.qid && Number.isFinite(a.ts) && (a.result === 'ok' || a.result === 'ng') && (a.mode == null || MODES.has(a.mode)))) return null;
  const { id, confAt, ...rest } = a;
  // confAt＝自信を選んだ時刻（設計書 24。同期で新しい方を採る）。数でなければ落とす
  if (Number.isFinite(confAt) && confAt > 0) rest.confAt = confAt;
  return rest;
}

/**
 * バックアップのファイルの中身を調べる（純粋）。壊れた行は落とす
 * @returns {{ ok: true, backup: object, dropped: { attempts: number, srs: number, runs: number } } | { ok: false, errors: string[] }}
 */
export function parseBackup(text) {
  let raw;
  try {
    raw = JSON.parse(String(text).replace(/^﻿/, ''));
  } catch {
    return { ok: false, errors: ['JSON として読めません（バックアップのファイルではないようです）'] };
  }
  // 1回分の結果（設計書 23）は、読み込むと全部の記録がその1回分に置き換わってしまうので、専用の文で断る
  if (isObj(raw) && raw.format === RESULT_FORMAT) return { ok: false, errors: ['これは1回分の結果のファイルです。バックアップの読み込みには使えません（Claude に渡して分析してもらう用です）'] };
  if (!isObj(raw) || raw.format !== BACKUP_FORMAT) return { ok: false, errors: ['スタディナビのバックアップのファイルではありません'] };
  if (!Number.isInteger(raw.version) || raw.version < 1) return { ok: false, errors: ['バックアップの版が読めません'] };
  if (raw.version > BACKUP_VERSION) return { ok: false, errors: ['このアプリより新しい版のバックアップです。アプリを新しくしてから読み込んでください'] };
  for (const k of ['attempts', 'srs', 'runs']) if (!Array.isArray(raw[k])) return { ok: false, errors: [`バックアップの中身（${k}）が読めません`] };

  const attempts = [];
  for (const a of raw.attempts) {
    const clean = cleanAttempt(a);
    if (clean) attempts.push(clean);
  }
  const seen = new Set();
  const srs = [];
  for (const s of raw.srs) {
    if (isObj(s) && typeof s.qid === 'string' && s.qid && isValidState(s) && !seen.has(s.qid)) {
      seen.add(s.qid);
      srs.push(s);
    }
  }
  const runIds = new Set();
  const runs = [];
  for (const r of raw.runs) {
    if (isObj(r) && typeof r.runId === 'string' && r.runId && !runIds.has(r.runId)) {
      runIds.add(r.runId);
      runs.push(r);
    }
  }
  const s = isObj(raw.settings) ? raw.settings : {};
  const settings = {};
  if (Number.isInteger(s.dailyGoal) && s.dailyGoal >= 1 && s.dailyGoal <= 500) settings.dailyGoal = s.dailyGoal;
  if (Number.isInteger(s.dayStartHour)) settings.dayStartHour = normalizeDayStartHour(s.dayStartHour);
  return {
    ok: true,
    backup: {
      exportedAt: Number.isFinite(raw.exportedAt) ? raw.exportedAt : null,
      appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : '',
      settings,
      // 模試の設定（設計書 24）。書いていない古いバックアップは null＝いまのまま
      mockConfig: isObj(raw.mockConfig) ? cleanMockConfig(raw.mockConfig) : null,
      packs: Array.isArray(raw.packs) ? raw.packs.filter((p) => isObj(p) && typeof p.id === 'string').map((p) => ({ id: p.id, title: String(p.title ?? p.id), version: String(p.version ?? '') })) : [],
      attempts,
      srs,
      runs,
    },
    dropped: { attempts: raw.attempts.length - attempts.length, srs: raw.srs.length - srs.length, runs: raw.runs.length - runs.length },
  };
}

/**
 * 読み込む（いまの attempts・srs・runs を、バックアップのものに置き換える。1つのトランザクション）
 * @param {object} db
 * @param {object} backup parseBackup の backup
 * @returns {Promise<{ attempts: number, srs: number, runs: number, orphans: number, missingPacks: string[] }>}
 *   orphans＝記録はあるが、問題が（まだ）取り込まれていない記録の数。missingPacks＝取り込まれていないパックの名前
 */
export async function restoreBackup(db, backup) {
  const [questions, packs] = await Promise.all([db.getAll('questions'), db.getAll('packs')]);
  const qids = new Set(questions.map((q) => q.qid));
  await db.write(['attempts', 'srs', 'runs'], (tx) => {
    tx.clear('attempts');
    tx.clear('srs');
    tx.clear('runs');
    for (const a of backup.attempts) tx.put('attempts', a);
    for (const s of backup.srs) tx.put('srs', s);
    for (const r of backup.runs) tx.put('runs', r);
  });
  const have = new Set(packs.map((p) => p.id));
  return {
    attempts: backup.attempts.length,
    srs: backup.srs.length,
    runs: backup.runs.length,
    orphans: backup.attempts.filter((a) => !qids.has(a.qid)).length,
    missingPacks: backup.packs.filter((p) => !have.has(p.id)).map((p) => p.title),
  };
}
