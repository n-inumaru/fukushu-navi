// 同期1回の流れと、間引き（設計書 21「しくみ」・同期フェーズC）。画面には依存しない（db・drive・保存先は引数で渡す）
//
// 同期1回：①ドライブの一覧 → ②ほかの端末のファイルを読む → ③合体の計画（js/sync.js）→ ④⑤ IndexedDB に入れて srs を作り直す
//         → 問題パック（js/pack-sync.js。フェーズD）：墓標で消えたパックを消す・新しい版を受け取る・この端末にしかない版を送る・いらないファイルを消す
//         → 模試の途中保存（js/mock-sync.js。設計書 22）：セットごとに最後に操作した途中保存を選ぶ・採点した／捨てた回は消す
//         → ⑥自分のファイル（記録と、持っているパックの一覧・模試の途中保存）を、合体したあとの端末の中身で上書き。
// 読めないファイル（壊れている・新しすぎる版）は飛ばして、ほかのファイルで続ける。自分のファイルは壊さない
import {
  pickDeviceFiles, parseSyncFile, planSync, applySyncPlan, buildSyncFile, syncDevices, syncFileName,
  loadSyncState, saveSyncState, ensureDeviceId, localSyncSettings, SYNCED_SETTINGS,
} from './sync.js';
import { DriveError } from './drive.js';
import { planPackSync, localPackList, parsePackFile, adoptPack, removeLocalPack, packFileText, packFileName } from './pack-sync.js';
import { syncMockProgress, mockSyncPayload } from './mock-sync.js';
import { syncMockConfig } from './mock-config.js';

/** 前回の結果の文（設定・今日タブに出す）。error が true なら目立たせる */
export const RESULT_TEXT = Object.freeze({
  ok: { text: '同期しました', error: false },
  partial: { text: '一部の端末のファイルを読めませんでした（ほかの端末とは同期しました）', error: true },
  pack: { text: '一部の問題パックのファイルを読めませんでした（記録は同期しました）。次の機会にやり直します', error: true },
  newer: { text: 'ほかの端末が新しい版のアプリで書いています。このアプリを新しくしてください（閉じて開き直すと、新しくなります）。読めたものは同期しました', error: true },
  offline: { text: '通信できませんでした。電波のある所で、次の機会に同期します', error: false },
  login: { text: 'ログインが切れました。「ログイン」を押してください', error: true },
  denied: { text: 'ログインが取り消されました', error: true },
  popup: { text: 'ログインの窓を開けませんでした。「ログイン」を押してください', error: true },
  error: { text: '同期できませんでした（ドライブの返事がおかしい）。次の機会にやり直します', error: true },
  save: { text: 'この端末に保存できませんでした。端末の空き容量を確認してください', error: true },
});

/** 失敗 → 前回の結果の種類 */
export function failureCode(e) {
  if (e instanceof DriveError) {
    if (e.kind === 'offline' || e.kind === 'login' || e.kind === 'denied' || e.kind === 'popup') return e.kind;
    return 'error';
  }
  return 'save'; // IndexedDB・localStorage の失敗
}

/**
 * 同期1回
 * @param {object} p
 * @param {object} p.db js/db.js の openDb の戻り値
 * @param {object} p.drive js/drive.js の createDrive の戻り値
 * @param {() => object} p.getSettings いまの設定（dailyGoal・dayStartHour）
 * @param {(patch: object) => object} p.setSettings 設定を保存する（同期で目標・区切りが変わったとき）
 * @param {string} [p.appVersion]
 * @param {Storage} [p.storage] 同期の状態の保存先（テストでは差し替える）
 * @param {() => number} [p.now]
 * @param {(keys: string[]) => void} [p.onMocks] 模試の途中保存が変わったとき（解いている模試を置き換える・閉じる）。保存した直後に、同じ流れの中で呼ぶ
 * @returns {Promise<{ code: string, changed: boolean, summary?: object, skipped?: object[], error?: Error }>}
 */
export async function syncOnce({ db, drive, getSettings, setSettings, appVersion = '', storage = globalThis.localStorage, now = () => Date.now(), onMocks = null }) {
  let state = ensureDeviceId(storage);
  if (!state.enabled) return { code: 'off', changed: false };
  const selfId = state.deviceId;
  try {
    // ① 一覧
    const listed0 = await drive.list();
    const { files, extras } = pickDeviceFiles(listed0);
    const mine = files.find((f) => f.deviceId === selfId) ?? null;

    // ② ほかの端末のファイルを読む（読めないものは飛ばす）
    const remotes = [];
    const skipped = [];
    for (const f of files) {
      if (f.deviceId === selfId) continue;
      let text;
      try {
        text = await drive.read(f.id);
      } catch (e) {
        if (e instanceof DriveError && e.kind === 'notfound') continue; // 一覧のあとで消えた
        throw e;
      }
      const r = parseSyncFile(text);
      if (r.ok && r.file.deviceId === f.deviceId) remotes.push(r.file);
      else skipped.push({ deviceId: f.deviceId, modifiedAt: f.modifiedAt, reason: r.ok ? 'device' : r.reason });
    }

    // ③ 合体の計画 → ④⑤ IndexedDB に入れて srs を作り直す
    const [attempts, runs] = await Promise.all([db.getAll('attempts'), db.getAll('runs')]);
    const settings = getSettings();
    const plan = planSync({ selfId, local: { attempts, runs, settings: localSyncSettings(settings, state), tombstones: state.tombstones }, remotes });
    await applySyncPlan(db, plan);
    const patch = {};
    for (const k of SYNCED_SETTINGS) if (plan.settings[k] !== undefined && plan.settings[k] !== settings[k]) patch[k] = plan.settings[k];
    const nextSettings = Object.keys(patch).length ? setSettings(patch) : settings;
    state = saveSyncState({ tombstones: plan.tombstones, settingsUpdatedAt: { ...state.settingsUpdatedAt, ...plan.settings.updatedAt } }, storage);

    // 問題パック：墓標で消えたものを消す → 新しい版を受け取る → この端末の版を送る（ドライブにないときだけ）→ いらないファイルを消す
    const packPlan = planPackSync({ local: await localPackList(db), remotes, files: listed0, tombstones: plan.tombstones, now: now() });
    const packs = { received: 0, removed: 0, sent: 0, bad: [] };
    for (const id of packPlan.removeLocal) {
      await removeLocalPack(db, id);
      packs.removed += 1;
    }
    for (const d of packPlan.download) {
      let text2;
      try {
        text2 = await drive.read(d.fileId);
      } catch (e) {
        if (e instanceof DriveError && e.kind === 'notfound') continue; // 一覧のあとで消えた（次の機会に）
        throw e;
      }
      const r = parsePackFile(text2, d);
      if (!r.ok) {
        packs.bad.push({ packId: d.packId, reason: r.reason });
        continue;
      }
      await adoptPack(db, r);
      packs.received += 1;
    }
    for (const u of packPlan.upload) {
      const body = await packFileText(db, u.packId);
      if (!body) continue;
      await drive.create(packFileName(u.packId, u.hash), body);
      packs.sent += 1;
    }
    for (const id of packPlan.removeFiles) {
      try {
        await drive.remove(id);
      } catch {
        /* 次回 */
      }
    }

    // ⑥ 自分のファイルを上書き（合体したあとの DB の中身で。この間に解いた記録も入る）
    const [attempts2, runs2] = await Promise.all([db.getAll('attempts'), db.getAll('runs')]);
    const packList = await localPackList(db);
    // 模試の途中保存：ここから自分のファイルを作るまで await をはさまない（この端末で解き進めた分を上書きしないように、読み直してから合わせる）
    const at = now();
    const mockPlan = syncMockProgress({ remotes, runIds: runs2.map((r) => r.runId), packIds: packList.map((x) => x.packId), storage, now: at });
    // 模試ごとの制限時間・合格の目安（画面で上書きした値）：キーごとに新しい方（設計書 24）
    const cfgPlan = syncMockConfig({ remotes, packIds: packList.map((x) => x.packId), storage });
    if (mockPlan.changedKeys.length && onMocks) {
      try {
        onMocks(mockPlan.changedKeys);
      } catch {
        /* 画面の失敗で、同期を止めない */
      }
    }
    const file = buildSyncFile({
      deviceId: selfId, deviceName: state.deviceName, appVersion, now: at,
      attempts: attempts2, runs: runs2, settings: localSyncSettings(nextSettings, state), tombstones: state.tombstones,
      packs: packList, mocks: mockSyncPayload(mockPlan.progress, mockPlan.gone), mockConfig: cfgPlan.config,
    });
    const text = JSON.stringify(file);
    let wrote = false;
    if (mine) {
      try {
        await drive.update(mine.id, text);
        wrote = true;
      } catch (e) {
        if (!(e instanceof DriveError && e.kind === 'notfound')) throw e;
      }
    }
    if (!wrote) await drive.create(syncFileName(selfId), text);
    // 自分の端末の、同じ名前の古いファイル（Drive は同じ名前を何個でも作れる）は消す。失敗しても次回でよい
    for (const x of extras) {
      if (x.deviceId !== selfId) continue;
      try {
        await drive.remove(x.id);
      } catch {
        /* 次回 */
      }
    }

    // 同期している端末の一覧（設定に出す）。読めなかった端末も、印をつけて出す
    const listed = syncDevices(
      [...remotes, ...skipped.filter((s) => !remotes.some((r) => r.deviceId === s.deviceId)).map((s) => ({ deviceId: s.deviceId, deviceName: '', updatedAt: s.modifiedAt }))],
      { selfId, selfName: state.deviceName, lastSyncAt: at, now: at },
    );
    const unreadable = new Set(skipped.map((s) => s.deviceId));
    const devices = listed.filter((d) => !d.self).map((d) => ({ deviceId: d.deviceId, name: d.name, lastSyncAt: d.lastSyncAt, unreadable: unreadable.has(d.deviceId) }));
    const code = skipped.some((s) => s.reason === 'newer') || packs.bad.some((b) => b.reason === 'newer') ? 'newer' : skipped.length ? 'partial' : packs.bad.length ? 'pack' : 'ok';
    saveSyncState(
      {
        lastSyncAt: at,
        devices,
        lastResult: {
          at, code, added: plan.summary.addedAttempts, removed: plan.summary.removedAttempts, files: plan.summary.files, skipped: skipped.length,
          packsIn: packs.received, packsGone: packs.removed, mocksIn: mockPlan.adopted,
        },
      },
      storage,
    );
    const packsChanged = packs.received > 0 || packs.removed > 0;
    return {
      code, changed: plan.changed || packsChanged || mockPlan.changedKeys.length > 0 || cfgPlan.changed, packsChanged, configChanged: cfgPlan.changed, mocksChanged: mockPlan.changedKeys,
      settingsChanged: Object.keys(patch).length > 0, summary: plan.summary, packs, skipped,
    };
  } catch (e) {
    const code = failureCode(e);
    saveSyncState({ lastResult: { at: now(), code } }, storage);
    return { code, changed: false, error: e };
  }
}

/**
 * 同期の間引き：同時に2回は走らせない（走っている間に頼まれたら、終わったあとに1回だけ続けて走らせる）。
 * 開いたとき・戻ったとき（'open'・'visible'）は、前回から minGapMs 以内なら走らせない
 * @param {{ run: (reason: string) => Promise<{ code: string }>, now?: () => number, minGapMs?: number }} p
 */
export function createSyncer({ run, now = () => Date.now(), minGapMs = 30 * 1000 }) {
  let running = null;
  let again = false;
  let lastStart = null;
  const SOFT = new Set(['open', 'visible']);

  function request(reason = 'manual') {
    if (running) {
      if (!SOFT.has(reason)) again = true;
      return running;
    }
    if (SOFT.has(reason) && lastStart != null && now() - lastStart < minGapMs) return Promise.resolve(null);
    running = (async () => {
      let r;
      let why = reason;
      for (let i = 0; i < 3; i++) {
        again = false;
        lastStart = now();
        r = await run(why);
        // 走っている間に頼まれた分（解き終わった記録など）を、続けて1回送る。失敗したときは次の機会に回す
        if (!again || !['ok', 'partial', 'newer', 'pack'].includes(r.code)) break;
        why = 'again';
      }
      return r;
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    request,
    isRunning: () => !!running,
    /** 走っている同期（なければ null） */
    current: () => running,
    /** 前回の同期を始めた時刻（まだなら null） */
    lastStartedAt: () => lastStart,
  };
}
