// 日付の道具のテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  dateTimeToMs,
  diffDays,
  fromDays,
  isValidISO,
  msToDateTime,
  normalizeDayStartHour,
  studyDay,
  studyToday,
  toDays,
  toISO,
  weekday,
} from '../js/dates.js';
import { at } from './fixtures.mjs';

test('実在する日付だけを正しいと判定する', () => {
  for (const ok of ['2026-12-03', '2028-02-29', '2000-02-29', '1900-01-01']) assert.equal(isValidISO(ok), true, ok);
  for (const ng of ['2026-02-30', '2027-02-29', '1900-02-29', '2026-13-01', '2026/12/03', '2026-1-1', '', null, 20261203, '9999-12-31']) {
    assert.equal(isValidISO(ng), false, String(ng));
  }
});

test('日数・曜日が、JavaScript の Date（UTC）と2000〜2100年の毎日で一致する', () => {
  let day = Date.UTC(2000, 0, 1);
  const base = toDays('2000-01-01');
  for (let n = 0; n <= 100 * 366; n += 1, day += 86400000) {
    const d = new Date(day);
    const iso = toISO(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    assert.equal(toDays(iso), base + n, iso);
    assert.equal(weekday(iso), d.getUTCDay(), iso);
    assert.equal(fromDays(base + n), iso);
  }
});

test('日付の足し算は、月末・年末・うるう日をまたげる', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2026-12-03', 180), '2027-06-01');
  assert.equal(diffDays('2026-12-03', '2027-06-01'), 180);
  assert.throws(() => addDays('2026-02-30', 1), RangeError);
});

test('1日の区切りは午前4時：4時前は前の日として数える', () => {
  assert.equal(studyDay(at(2026, 12, 3, 3, 59)), '2026-12-02');
  assert.equal(studyDay(at(2026, 12, 3, 4, 0)), '2026-12-03');
  assert.equal(studyDay(at(2026, 12, 3, 23, 59)), '2026-12-03');
  assert.equal(studyDay(at(2026, 12, 4, 0, 30)), '2026-12-03');
  // 年・月・うるう日をまたぐ
  assert.equal(studyDay(at(2027, 1, 1, 1, 0)), '2026-12-31');
  assert.equal(studyDay(at(2028, 3, 1, 2, 0)), '2028-02-29');
  // Date のままでも渡せる
  assert.equal(studyDay(new Date(2026, 11, 3, 3, 0)), '2026-12-02');
  assert.throws(() => studyDay(Number.NaN), RangeError);
});

test('1日の区切りの時は変えられる（0〜12）。おかしな値は4時にする', () => {
  assert.equal(studyDay(at(2026, 12, 3, 0, 30), 0), '2026-12-03');
  assert.equal(studyDay(at(2026, 12, 3, 5, 59), 6), '2026-12-02');
  assert.equal(studyDay(at(2026, 12, 3, 3, 0), 99), '2026-12-02');
  assert.deepEqual([0, 4, 12, -1, 13, 4.5, '4', null].map(normalizeDayStartHour), [0, 4, 12, 4, 4, 4, 4, 4]);
  assert.equal(studyToday(at(2026, 12, 3, 3, 0)), '2026-12-02');
});

test('CSV の日時（ローカル時刻）を読む', () => {
  assert.equal(dateTimeToMs('2026-12-01 21:05'), at(2026, 12, 1, 21, 5));
  assert.equal(dateTimeToMs(' 2026-12-01T09:30 '), at(2026, 12, 1, 9, 30));
  assert.equal(dateTimeToMs('2026-12-01 9:30'), at(2026, 12, 1, 9, 30));
  assert.equal(dateTimeToMs('2026-12-01 21:05:30'), at(2026, 12, 1, 21, 5) + 30000);
  for (const ng of ['2026-02-30 10:00', '2026-12-01 24:00', '2026-12-01 10:60', '2026/12/01 10:00', '2026-12-01', '', null]) {
    assert.equal(dateTimeToMs(ng), null, String(ng));
  }
  assert.equal(msToDateTime(at(2026, 12, 1, 9, 5)), '2026-12-01 09:05');
});
