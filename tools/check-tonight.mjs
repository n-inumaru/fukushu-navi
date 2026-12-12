// 今夜のパック（設計書 26）の JSON を、アプリと同じ検証（js/tonight.js の checkTonightPack）で確かめる。
// 毎晩のタスク（C:\dev\study-support\run_prep.ps1）が、パックを作ったあとに呼ぶ。結果はログに出すだけ（ファイルは変えない）
// 使い方：node tools/check-tonight.mjs <今夜のパック.json のパス>   → 正しければ終了コード 0、まちがいがあれば 1
import { readFileSync } from 'node:fs';
import { checkTonightPack } from '../js/tonight.js';

const path = process.argv[2];
if (!path) {
  console.error('使い方：node tools/check-tonight.mjs <今夜のパック.json のパス>');
  process.exit(2);
}
let text;
try {
  text = readFileSync(path, 'utf8');
} catch (e) {
  console.error(`NG: 読めません（${e.message}）`);
  process.exit(1);
}
const v = checkTonightPack(text);
if (!v.ok) {
  console.error(`NG: 今夜のパックにまちがいがあります（アプリは取り込みません）\n- ${v.errors.join('\n- ')}`);
  process.exit(1);
}
const set = v.pack.sets[0];
const kinds = set.qs.reduce((m, q) => ({ ...m, [q.k]: (m[q.k] || 0) + 1 }), {});
console.log(`OK: ${set.name}・${set.qs.length}問（選択 ${(kinds.s || 0) + (kinds.m || 0)}・記述 ${kinds.w || 0}）${v.warnings.length ? `\n注意：${v.warnings.join(' / ')}` : ''}`);
