// 日付の道具（画面にも端末のタイムゾーンにも依存しない）
//
// 日付は 'YYYY-MM-DD' の文字列で扱う。new Date('YYYY-MM-DD') は UTC として解釈されて
// 日本では前日にずれることがあるので使わない。ここでは整数の計算だけで、暦を扱う。
// 「今日」だけは端末の時計が必要なので、studyDay()（1日の区切り＝午前4時）で求める。
// （完済ナビ App\js\dates.js と同じやり方。studyDay・dateTimeToMs・msToDateTime を足した）

export const MIN_YEAR = 1900;
export const MAX_YEAR = 2200;

/** 1日の区切り（時）。夜中をまたいで勉強しても、4時前は前の日として数える */
export const DEFAULT_DAY_START_HOUR = 4;

const pad = (n, w = 2) => String(n).padStart(w, '0');
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const isLeapYear = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export function daysInMonth(y, m) {
  return m === 2 && isLeapYear(y) ? 29 : MONTH_DAYS[m - 1];
}

/** 'YYYY-MM-DD' → { y, m, d }。暦に実在する日付（4けたの年）でなければ null */
export function parseISO(s) {
  if (typeof s !== 'string') return null;
  const m = ISO_RE.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo) ? { y, m: mo, d } : null;
}

/** 保存してよい日付か：実在する 'YYYY-MM-DD' で、年が MIN_YEAR〜MAX_YEAR */
export function isValidISO(s) {
  const p = parseISO(s);
  return p !== null && p.y >= MIN_YEAR && p.y <= MAX_YEAR;
}

export const toISO = (y, m, d) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

// 1970-01-01 からの日数（Howard Hinnant の civil 日付アルゴリズム）
function daysFromCivil(y, m, d) {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(n) {
  const z = n + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return { y, m, d };
}

/** 'YYYY-MM-DD' → 1970-01-01 からの日数 */
export function toDays(iso) {
  const p = parseISO(iso);
  if (!p) throw new RangeError(`日付が正しくありません: ${iso}`);
  return daysFromCivil(p.y, p.m, p.d);
}

export function fromDays(n) {
  const { y, m, d } = civilFromDays(n);
  return toISO(y, m, d);
}

export const addDays = (iso, n) => fromDays(toDays(iso) + n);

/** b − a（日数）。a と b は 'YYYY-MM-DD' */
export const diffDays = (a, b) => toDays(b) - toDays(a);

/** 曜日（0＝日 … 6＝土） */
export const weekday = (iso) => (((toDays(iso) + 4) % 7) + 7) % 7;

/** 1日の区切りの時（0〜12 の整数）。おかしな値は 4 にする */
export function normalizeDayStartHour(h) {
  return Number.isInteger(h) && h >= 0 && h <= 12 ? h : DEFAULT_DAY_START_HOUR;
}

/**
 * 勉強の「日付」：時刻（ミリ秒 または Date）を、端末のローカル時刻で 'YYYY-MM-DD' にする。
 * dayStartHour 時より前は前の日として扱う（初期値 4 時：2026-12-03 03:59 → '2026-12-02'）。
 * 時間を引き算せず「日付から1日戻す」ので、夏時間のある地域でもずれない。
 */
export function studyDay(time, dayStartHour = DEFAULT_DAY_START_HOUR) {
  const d = time instanceof Date ? time : new Date(time);
  if (Number.isNaN(d.getTime())) throw new RangeError(`時刻が正しくありません: ${time}`);
  const iso = toISO(d.getFullYear(), d.getMonth() + 1, d.getDate());
  return d.getHours() < normalizeDayStartHour(dayStartHour) ? addDays(iso, -1) : iso;
}

/** 勉強の「今日」 */
export const studyToday = (now = Date.now(), dayStartHour = DEFAULT_DAY_START_HOUR) => studyDay(now, dayStartHour);

const DT_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** 'YYYY-MM-DD HH:mm'（秒は省略可）→ ローカル時刻のミリ秒。正しくなければ null（模試の CSV の「日時」用） */
export function dateTimeToMs(s) {
  if (typeof s !== 'string') return null;
  const m = DT_RE.exec(s.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, se] = [m[1], m[2], m[3], m[4], m[5], m[6] || '0'].map(Number);
  if (!isValidISO(toISO(y, mo, d)) || h > 23 || mi > 59 || se > 59) return null;
  return new Date(y, mo - 1, d, h, mi, se).getTime();
}

/** ミリ秒 → 'YYYY-MM-DD HH:mm'（ローカル時刻） */
export function msToDateTime(ms) {
  const d = new Date(ms);
  return `${toISO(d.getFullYear(), d.getMonth() + 1, d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
