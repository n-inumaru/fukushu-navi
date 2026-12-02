// 表示用の書式（完済ナビ App\js\format.js の考え方。この画面で使うものだけ）

import { parseISO, weekday } from './dates.js';

const nf = new Intl.NumberFormat('ja-JP');

/** HTMLに埋め込む文字を無害にする */
export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const num = (n) => nf.format(Math.round(n));

/**
 * 問題文・選択肢・解説の文字（html5-lv2-mock と同じ書き方）：
 * `...` はコード、**...** は太字。コードの中の ** は太字にしない。ほかの文字はすべて無害にする
 */
export function richText(s) {
  return esc(s)
    .split(/(`[^`]+`)/)
    .map((p, i) => (i % 2 ? `<code>${p.slice(1, -1)}</code>` : p.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')))
    .join('');
}

const pad = (n) => String(n).padStart(2, '0');

/** ミリ秒 → 「2026年12月3日」 */
export function dateText(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/** ミリ秒 → 「12月3日 22:15」 */
export function dateTimeText(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 割合 → 「70%」（分母が0なら「—」） */
export const pct = (part, total) => (total > 0 ? `${Math.round((part / total) * 100)}%` : '—');

const WEEKDAYS = '日月火水木金土';

/** 'YYYY-MM-DD' → 「12月5日（土）」（new Date('YYYY-MM-DD') は使わない） */
export function dayText(iso) {
  const d = parseISO(iso);
  if (!d) return '—';
  return `${d.m}月${d.d}日（${WEEKDAYS[weekday(iso)]}）`;
}
