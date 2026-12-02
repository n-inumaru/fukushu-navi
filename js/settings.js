// 設定（localStorage。設計書 6）：{ dailyGoal, theme, dayStartHour, appName }
// アプリの名前（仮称）は APP_NAME の1か所だけに置く。変えるときは、ここと index.html の title・manifest.webmanifest の name も合わせる
import { normalizeDayStartHour, DEFAULT_DAY_START_HOUR } from './dates.js';

export const APP_NAME = '復習ナビ';
export const SETTINGS_KEY = 'study-navi:settings'; // js/theme-boot.js も同じキーを読む
export const THEMES = ['system', 'light', 'dark'];
// テーマの初期値はダーク（夜に使うことが多いため。2026-12-03 ユーザーが決定）。js/theme-boot.js の初期値も合わせる
export const DEFAULT_SETTINGS = Object.freeze({ dailyGoal: 20, theme: 'dark', dayStartHour: DEFAULT_DAY_START_HOUR, appName: APP_NAME });
export const MAX_DAILY_GOAL = 500;

/** 保存してある設定を、正しい形にそろえる（おかしな値は初期値にする） */
export function sanitizeSettings(raw) {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    dailyGoal: Number.isInteger(s.dailyGoal) && s.dailyGoal >= 1 && s.dailyGoal <= MAX_DAILY_GOAL ? s.dailyGoal : DEFAULT_SETTINGS.dailyGoal,
    theme: THEMES.includes(s.theme) ? s.theme : DEFAULT_SETTINGS.theme,
    dayStartHour: normalizeDayStartHour(s.dayStartHour),
    appName: typeof s.appName === 'string' && s.appName.trim() && s.appName.length <= 40 ? s.appName.trim() : APP_NAME,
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
