// 同期（設計書 21）を画面につなぐ：ログイン・同期のタイミング・状態の表示。通信は js/drive.js、1回の流れは js/sync-run.js
//
// タイミング：①開いたとき（起動後の最初のタップでトークンを取ってから）・画面に戻ったとき ②解いた回の終わり
//            ③裏に回るとき（トークンがあれば。間に合わなければ次回）④設定の「いま同期」。同時には走らせない（sync-run.js の createSyncer）
// トークン（案1。設計書 21「フェーズA の結果」の「決定」）：開いたときは操作がないので取れない。起動後の最初のタップの中で、
//   アカウントのヒント（メール）つきで静かに取る（窓が一瞬開いて閉じる）。取れなければ黙って次のタップに回し、3回失敗したら「ログインし直してください」
// 同期の失敗で、解く画面を止めない（例外は外に出さない。ダイアログも出さない。設定と今日タブに状態を出すだけ）
import { createDrive, createGoogleAuth, DriveError, SCOPE } from './drive.js';
import { syncOnce, createSyncer, RESULT_TEXT } from './sync-run.js';
import { loadSyncState, saveSyncState, ensureDeviceId, cleanDeviceName, touchSettings, addTombstone } from './sync.js';
import { CLIENT_ID } from './sync-config.js';

const MAX_SILENT_FAILS = 3;
const SILENT_GAP_MS = 15 * 1000; // 静かな取り直しを試す間隔（失敗したとき、タップのたびに窓が出ないように）
const RUN_END_DELAY_MS = 1500; // 解き終わり：続けて閉じる操作をまとめて1回に
const SETTLE_FRESH_MS = 30 * 1000; // 模試を始めるとき：これより前に同期していたら、同期し直す（設計書 22）
const SETTLE_TIMEOUT_MS = 6 * 1000; // 模試を始めるとき：同期を待つのはここまで

/**
 * @param {object} p
 * @param {() => object} p.getDb
 * @param {() => object} p.getSettings
 * @param {(patch: object) => object} p.setSettings 同期で目標・区切りが変わったときに保存する（更新時刻は変えない）
 * @param {string} p.appVersion
 * @param {(info: { changed: boolean }) => void} p.onUpdate 状態が変わった・記録が増えたとき（画面を描き直す）
 * @param {(keys: string[]) => void} [p.onMocks] 同期で模試の途中保存が変わったとき（解いている模試を置き換える・閉じる。設計書 22）
 * @param {ReturnType<typeof createGoogleAuth>} [p.auth] ログイン（今夜のパック＝設計書 26 と共用するときに渡す）
 */
export function createSyncControl({ getDb, getSettings, setSettings, appVersion, onUpdate, onMocks, clientId = CLIENT_ID, auth = createGoogleAuth({ clientId }) }) {
  // 同期に使えるトークン：アプリ専用の場所（drive.appdata）の許可があるものだけ（今夜のパックの許可だけのトークンは使わない）
  const syncToken = () => (auth.hasScope(SCOPE) ? auth.token() : null);
  const drive = createDrive({ getToken: () => syncToken(), onAuthError: () => auth.clear() });
  const syncer = createSyncer({
    run: async () => {
      notify(false);
      return syncOnce({ db: getDb(), drive, getSettings, setSettings, appVersion, onMocks });
    },
  });
  let silentFails = 0;
  let lastSilentAt = 0;
  let lastReadyAt = 0;
  let runEndTimer = 0;
  let started = false;

  const enabled = () => loadSyncState().enabled;

  function notify(changed) {
    try {
      onUpdate({ changed });
    } catch {
      /* 画面の描き直しの失敗で、同期を止めない */
    }
  }

  /** 同期する（トークンがなければ何もしない＝次のタップで取ってから）。結果を返す（失敗も例外にしない） */
  async function request(reason) {
    if (!enabled() || !syncToken()) return null;
    const r = await syncer.request(reason);
    if (r) notify(!!r.changed);
    return r;
  }

  // ---- 起動後の最初のタップで、静かにトークンを取る ----
  function onTap(e) {
    const s = loadSyncState();
    if (!s.enabled || !s.accountHint || syncToken() || auth.isPending() || silentFails >= MAX_SILENT_FAILS) return;
    const t = e.target instanceof Element ? e.target : null;
    // 入力欄（キーボードが閉じてしまう）と、自分でログインするボタンでは取らない
    if (t?.closest('input, textarea, select, label, [data-sync-self]')) return;
    if (!auth.isReady()) {
      // 圏外で開いたなどで、ログインの準備ができていない → やり直す（窓は出ない）。できたら、次のタップでトークンを取る
      if (Date.now() - lastReadyAt < SILENT_GAP_MS) return;
      lastReadyAt = Date.now();
      auth.ready().catch(() => {});
      return;
    }
    if (Date.now() - lastSilentAt < SILENT_GAP_MS) return;
    lastSilentAt = Date.now();
    auth.request({ hint: s.accountHint, timeoutMs: 60 * 1000 }).then(
      () => {
        silentFails = 0;
        request('token');
      },
      () => {
        silentFails += 1;
        notify(false);
      },
    );
  }

  function runEnded() {
    if (!enabled()) return;
    clearTimeout(runEndTimer);
    runEndTimer = setTimeout(() => request('run-end'), RUN_END_DELAY_MS);
  }

  function start() {
    if (started) return;
    started = true;
    document.addEventListener('click', onTap, true);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) request('hidden');
      else request('visible');
    });
    if (enabled()) auth.ready().catch(() => notify(false)); // 同期が有効な起動のときだけ、Google のスクリプトを読み込む
  }

  /** タップの中から：トークンを取る（ヒントがあれば静かに） */
  async function getToken() {
    await auth.ready();
    if (syncToken()) return;
    await auth.request({ hint: loadSyncState().accountHint || '' });
    silentFails = 0;
  }

  return {
    start,

    /** 同期をオンにする（設定の「ログインしてオンにする」のタップの中から）。失敗は DriveError で投げる */
    async enable(name) {
      ensureDeviceId();
      saveSyncState({ deviceName: cleanDeviceName(name) });
      await auth.ready();
      await auth.request({ required: [SCOPE] }); // はじめてはアカウントの選択と許可
      const email = await drive.email();
      saveSyncState({ enabled: true, accountHint: email, lastResult: null, devices: [] });
      silentFails = 0;
      notify(false);
      return request('manual');
    },

    /** ログインし直す（設定の「ログイン」） */
    async login() {
      await auth.ready();
      auth.clear();
      await auth.request({ hint: loadSyncState().accountHint || '', required: [SCOPE] });
      const email = await drive.email();
      saveSyncState({ accountHint: email });
      silentFails = 0;
      return request('manual');
    },

    /** いま同期（設定のボタン）。トークンがなければ、静かに取ってから */
    async syncNow() {
      if (!syncToken()) await getToken();
      return request('manual');
    },

    /** 同期をオフにする：ヒントも消す・トークンを捨てる。端末ID・端末名は残す（オンに戻したとき同じファイルを使う） */
    disable() {
      saveSyncState({ enabled: false, accountHint: null, lastResult: null, devices: [] });
      auth.clear();
      silentFails = 0;
      notify(false);
    },

    rename(name) {
      saveSyncState({ deviceName: cleanDeviceName(name) });
      notify(false);
      request('manual');
    },

    /** 解いた回が終わった（練習・復習・模試。模試の中断も）。少し待ってまとめて1回 */
    runEnded,

    /**
     * 模試を始める前に、ほかの端末の途中保存を入れておく（設計書 22）。同期が走っていれば終わるのを待つ。
     * 少し前（30秒）から同期していなければ、同期する。待つのは最長6秒（だめなら手元の途中保存で始める）。
     * 同期がオフ・トークンがないときは、すぐ返す
     * @param {{ onWait?: () => void }} [p] 待つことになったとき（トーストを出す）
     * @returns {Promise<boolean>} 待ったか
     */
    async settle({ onWait } = {}) {
      if (!enabled() || !syncToken()) return false;
      let job = syncer.current();
      if (!job) {
        const last = syncer.lastStartedAt();
        if (last != null && Date.now() - last < SETTLE_FRESH_MS) return false;
        job = request('mock-open');
      }
      onWait?.();
      let t = 0;
      await Promise.race([job.catch(() => null), new Promise((ok) => (t = setTimeout(ok, SETTLE_TIMEOUT_MS)))]);
      clearTimeout(t);
      return true;
    },

    /** 設定で目標・区切りを変えた（同期の合体で、新しい方が勝つように時刻を残す） */
    touchSettings: (keys) => touchSettings(keys),

    /** パックを削除した（墓標。同期がオフなら残さない） */
    packDeleted(tombstone) {
      addTombstone(tombstone);
      runEnded();
    },

    isRunning: () => syncer.isRunning(),
    hasToken: () => !!syncToken(),

    /**
     * 画面に出す状態。オフなら null
     * @returns {null|{ running: boolean, needLogin: boolean, error: boolean, text: string, state: object }}
     */
    view() {
      const s = loadSyncState();
      if (!s.enabled) return null;
      const running = syncer.isRunning();
      const needLogin = !s.accountHint || (silentFails >= MAX_SILENT_FAILS && !syncToken());
      const r = s.lastResult;
      const info = r ? RESULT_TEXT[r.code] : null;
      let text;
      let error = false;
      if (running) text = '同期しています…';
      else if (needLogin) {
        text = 'ログインし直してください';
        error = true;
      } else if (info?.error) {
        text = info.text;
        error = true;
      } else if (r?.code === 'offline') text = '通信できませんでした（次の機会に同期します）';
      else text = s.lastSyncAt ? '同期済み' : 'まだ同期していません';
      return { running, needLogin, error, text, state: s };
    },
  };
}

export { DriveError, RESULT_TEXT };
