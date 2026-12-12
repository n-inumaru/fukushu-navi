// 設定（localStorage。設計書 6）：{ dailyGoal, theme, dayStartHour, appName, todayPack, statsPack }
// アプリの名前は APP_NAME の1か所だけに置く。変えるときは、ここと index.html の title・h1、manifest.webmanifest の name・short_name も合わせる
// 2026-12-04 に「スタディナビ」に決定（その前は「弱点ナビ」、仮称は「復習ナビ」）。保存データの名前（study-navi）は変えない
import { normalizeDayStartHour, DEFAULT_DAY_START_HOUR } from './dates.js';

export const APP_NAME = 'スタディナビ';
export const SETTINGS_KEY = 'study-navi:settings'; // js/theme-boot.js も同じキーを読む
export const THEMES = ['system', 'light', 'dark'];
// テーマの初期値はダーク（夜に使うことが多いため。2026-12-03 ユーザーが決定）。js/theme-boot.js の初期値も合わせる
export const DEFAULT_SETTINGS = Object.freeze({ dailyGoal: 20, theme: 'dark', dayStartHour: DEFAULT_DAY_START_HOUR, appName: APP_NAME, todayPack: 'all', statsPack: 'all' });
export const MAX_DAILY_GOAL = 500;

/** 保存してある設定を、正しい形にそろえる（おかしな値は初期値にする） */
export function sanitizeSettings(raw) {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    dailyGoal: Number.isInteger(s.dailyGoal) && s.dailyGoal >= 1 && s.dailyGoal <= MAX_DAILY_GOAL ? s.dailyGoal : DEFAULT_SETTINGS.dailyGoal,
    theme: THEMES.includes(s.theme) ? s.theme : DEFAULT_SETTINGS.theme,
    dayStartHour: normalizeDayStartHour(s.dayStartHour),
    // 名前は画面で変えられないので、保存してある値（前の名前の「弱点ナビ」「復習ナビ」など）は使わず、いつも APP_NAME
    appName: APP_NAME,
    // 今日タブで選んだパック（'all' か packId）。消えたパックかどうかは、表示のたびに todayPlan が確かめる（設計書 18）
    todayPack: typeof s.todayPack === 'string' && s.todayPack.trim() ? s.todayPack : DEFAULT_SETTINGS.todayPack,
    // 分析タブで選んだパック（'all' か packId。今日タブの todayPack とは別。端末ごと＝バックアップにも同期にも入れない。設計書 25）。消えたパックかどうかは、表示のたびに analyze が確かめる
    statsPack: typeof s.statsPack === 'string' && s.statsPack.trim() ? s.statsPack : DEFAULT_SETTINGS.statsPack,
  };
}

/** @param {Storage} [storage] テストでは差し替える */
export function loadSettings(storage = globalThis.localStorage) {
  try {
    return sanitizeSettings(JSON.parse(storage.getItem(SETTINGS_KEY) || 'null'));
  } catch {
    return sanitizeSettings(null);
  }
}

/** 変える項目だけ渡す。保存した設定を返す（保存できなくても、画面はその設定で動かす） */
export function saveSettings(patch, storage = globalThis.localStorage) {
  const next = sanitizeSettings({ ...loadSettings(storage), ...patch });
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    /* 保存できない（容量・プライベートモード）。今の画面だけ変わる */
  }
  return next;
}

/** 1日の目標の「−」「＋」で選べる数 */
export const GOAL_STEPS = Object.freeze([5, 10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 150, 200]);
export const goalSteps = () => GOAL_STEPS;

/**
 * 「−」「＋」を押したときの次の目標。いまの値が GOAL_STEPS にないとき（前の版で保存した値など）は、
 * その値より小さい／大きい、いちばん近い数にする。端なら、そのまま
 * @param {number} goal いまの目標
 * @param {number} dir -1（減らす）か 1（増やす）
 */
export function stepGoal(goal, dir) {
  if (dir > 0) return GOAL_STEPS.find((v) => v > goal) ?? goal;
  if (dir < 0) return [...GOAL_STEPS].reverse().find((v) => v < goal) ?? goal;
  return goal;
}

/** 1日の区切りの時刻の選択肢（午前0時〜12時。dates.js の normalizeDayStartHour と同じ範囲） */
export const DAY_START_CHOICES = Object.freeze(Array.from({ length: 13 }, (_, h) => h));

/** 区切りの時刻の表示：0 →「午前0時」、12 →「正午」 */
export const dayStartLabel = (h) => (h === 12 ? '正午' : `午前${h}時`);
