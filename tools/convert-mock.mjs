// html5-lv2-mock（mock-exam-builder の Web 模試）→ 問題パック JSON（設計書 7.2）
//
// 使い方：
//   npm run convert-mock                         … 既定の場所から読んで、OS の一時フォルダーに出す
//   npm run convert-mock -- --src <模試のフォルダー> --out <出力ファイル> --id html5-lv2 --version 2026-12-02
//
// - 模試のフォルダーの config.js（window.EXAM）と data*.js（window.SETS）を、Node の vm で読む（模試のファイルは変えない）
// - 問題ID（qid）は「<パックID>:<模試の番号>-<問題の番号(3桁)>」（例 html5-lv2:1-023）
// - 出力先は Study\ の外だけ（本物の問題はリポジトリに入れない）。Study\ の中を指定するとエラー
// - 出す前に packs.js の validatePack で検証する。通らなければ出さない
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { validatePack } from '../js/packs.js';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_SRC = resolve(REPO_ROOT, '..', 'html5-lv2-mock');
export const DEFAULT_OUT = join(tmpdir(), 'study-navi', 'html5-lv2.pack.json');

const EXAM_KEYS = ['title', 'subtitle', 'limitMin', 'pass', 'passNote', 'areas', 'topics', 'weights', 'distNote'];
const Q_KEYS = ['t', 'k', 'q', 'c', 'o', 'a', 'e', 'w', 'n', 'fix'];

const pad3 = (n) => String(n).padStart(3, '0');
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** 模試のフォルダーの data*.js（data1.js, data2.js …。番号順） */
export function dataFiles(srcDir) {
  return readdirSync(srcDir)
    .filter((f) => /^data\d+\.js$/.test(f))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
}

/** config.js と data*.js を読んで { EXAM, SETS } を返す（window だけの小さな箱で実行する） */
export function loadMock(srcDir) {
  const files = ['config.js', ...dataFiles(srcDir)];
  if (!existsSync(join(srcDir, 'config.js'))) throw new Error(`config.js がありません：${srcDir}`);
  const window = {};
  const ctx = vm.createContext({ window });
  for (const f of files) vm.runInContext(readFileSync(join(srcDir, f), 'utf8'), ctx, { filename: f, timeout: 5000 });
  if (!window.EXAM || !window.SETS) throw new Error('window.EXAM か window.SETS が見つかりません');
  // vm の中で作られた配列は、外の Array と別物（instanceof が効かない）なので、JSON で外の世界の値にする
  return { EXAM: JSON.parse(JSON.stringify(window.EXAM)), SETS: JSON.parse(JSON.stringify(window.SETS)), files };
}

/**
 * 模試 → 問題パック（オブジェクト）
 * @param {string} srcDir 模試のフォルダー
 * @param {{ id?: string, version?: string }} [opts] version を省くと、読んだファイルのいちばん新しい更新日
 */
export function convertMock(srcDir, { id = 'html5-lv2', version } = {}) {
  const { EXAM, SETS, files } = loadMock(srcDir);
  const exam = {};
  for (const k of EXAM_KEYS) if (EXAM[k] !== undefined) exam[k] = EXAM[k];
  const nums = Object.keys(SETS).map(Number).sort((a, b) => a - b);
  const sets = nums.map((n) => ({
    name: SETS[n].name,
    qs: SETS[n].qs.map((q, i) => {
      const out = { id: `${id}:${n}-${pad3(i + 1)}` };
      for (const k of Q_KEYS) if (q[k] !== undefined) out[k] = q[k];
      return out;
    }),
  }));
  const newest = Math.max(...files.map((f) => statSync(join(srcDir, f)).mtimeMs));
  return { format: 1, id, title: EXAM.title || id, version: version || ymd(new Date(newest)), exam, sets };
}

/** p が dir の中（dir 自身を含む）か */
export function isInside(p, dir) {
  const rel = relative(resolve(dir), resolve(p));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const [k, v] = [argv[i], argv[i + 1]];
    if (!['--src', '--out', '--id', '--version'].includes(k) || v === undefined) throw new Error(`知らない指定です：${k}`);
    opts[k.slice(2)] = v;
    i += 1;
  }
  return opts;
}

/** コマンドとして動かしたとき。成功したら出力先のパスを返す */
export function main(argv = process.argv.slice(2), log = console.log) {
  const opts = parseArgs(argv);
  const src = resolve(opts.src || DEFAULT_SRC);
  const out = resolve(opts.out || DEFAULT_OUT);
  if (isInside(out, REPO_ROOT)) throw new Error(`出力先が Study の中です（本物の問題はリポジトリに入れない）：${out}`);
  const pack = convertMock(src, { id: opts.id, version: opts.version });
  const v = validatePack(pack);
  if (!v.ok) throw new Error(`検証を通りませんでした：\n- ${v.errors.join('\n- ')}`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(v.pack, null, 1)}\n`, 'utf8');
  const total = v.pack.sets.reduce((s, x) => s + x.qs.length, 0);
  log(`変換しました：${v.pack.title}（${v.pack.sets.length}セット・${total}問、version ${v.pack.version}）`);
  for (const s of v.pack.sets) log(`  ${s.name}：${s.qs.length}問`);
  for (const w of v.warnings) log(`  注意：${w}`);
  log(`出力：${out}`);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
