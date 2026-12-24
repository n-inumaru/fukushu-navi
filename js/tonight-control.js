// 今夜のパック（設計書 26）を画面につなぐ：設定のオン／オフ・ログイン・取り込みのタイミング・状態の表示。
// 通信は js/drive.js の createTonightDrive（決めた1ファイルだけを探して読む）、1回の流れは js/tonight.js の tonightOnce
//
// - オフのとき：何もしない（Google のスクリプトも読み込まない・権限も求めない＝外部との通信なし）
// - オンにする：設定のボタンのタップの中で、drive.readonly の許可を求める（ログインは同期と共用。同期がオンなら同じアカウント）
// - タイミング（オンで、読む許可のあるトークンがあるときだけ）：トークンが取れたとき・今日タブを開いたとき・画面に戻ったとき・
//   同期のあと（間引きは同期と同じ 30秒。js/sync-run.js の createSyncer）・設定の「いま確かめる」
// - トークン：同期と同じく、起動後の最初のタップで、ヒント（メール）つきで静かに取る。3回失敗したら「ログインし直してください」
// - 失敗で解く画面を止めない（例外は外に出さない。設定と今日タブに状態を出すだけ）
import { createTonightDrive, SCOPE, SCOPE_READONLY } from './drive.js';
import { createSyncer } from './sync-run.js';
import { loadSyncState } from './sync.js';
import { tonightOnce, loadTonightState, saveTonightState, TONIGHT_TEXT } from './tonight.js';

/**
 * Google に求める範囲：オンにしているものの分だけ（同期＝drive.appdata、今夜のパック＝drive.readonly）。
 * どちらもオフなら空（ログインもしない）
 */
export function googleScopes(storage = globalThis.localStorage) {
  return [...(loadSyncState(storage).enabled ? [SCOPE] : []), ...(loadTonightState(storage).enabled ? [SCOPE_READONLY] : [])];
}

const MAX_SILENT_FAILS = 3;
const SILENT_GAP_MS = 15 * 1000;

/**
 * @param {object} p
 * @param {ReturnType<import('./drive.js').createGoogleAuth>} p.auth 同期と共用のログイン
 * @param {() => object} p.getDb
 * @param {() => void} p.onUpdate 状態が変わった・取り込んだとき（画面を描き直す）
 * @param {() => void} [p.onImported] 新しく取り込んだとき（同期がオンなら、ほかの端末へ送る）
 */
export function createTonightControl({ auth, getDb, onUpdate, onImported = () => {}, fetch: f, doc = globalThis.document }) {
  const drive = createTonightDrive({ ...(f ? { fetch: f } : {}), getToken: () => (auth.hasScope(SCOPE_READONLY) ? auth.token() : null), onAuthError: () => auth.clear() });
  const runner = createSyncer({
    run: async () => {
      notify();
      const r = await tonightOnce({ db: getDb(), drive });
      if (r.code === 'ok' && r.changed) {
        try {
          onImported();
        } catch {
          /* 同期の失敗で、取り込みを止めない */
        }
      }
      return r;
    },
  });
  let silentFails = 0;
  let lastSilentAt = 0;
  let lastReadyAt = 0;
  let started = false;

  const enabled = () => loadTonightState().enabled;
  const usable = () => !!auth.token() && auth.hasScope(SCOPE_READONLY);

  function notify() {
    try {
      onUpdate();
    } catch {
      /* 描き直しの失敗で止めない */
    }
  }

  /**
   * 確かめる（オンで、読む許可のあるトークンがあるときだけ）。結果を返す（失敗も例外にしない）
   * reason：'visible'（今日タブ・画面に戻った・同期のあと。30秒以内なら走らせない）／'token'・'manual'（すぐ）
   */
  async function check(reason = 'visible') {
    if (!enabled() || !usable() || !getDb()) return null;
    const r = await runner.request(reason);
    if (r) notify();
    return r;
  }

  // ---- 起動後の最初のタップで、静かにトークンを取る（同期がオンなら、同期の側が先に取ることが多い。どちらでも onToken で確かめる） ----
  function onTap(e) {
    const s = loadTonightState();
    if (!s.enabled || !s.accountHint || usable() || auth.isPending() || silentFails >= MAX_SILENT_FAILS) return;
    const t = e.target instanceof Element ? e.target : null;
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
      },
      () => {
        silentFails += 1;
        notify();
      },
    );
  }

  function start() {
    if (started) return;
    started = true;
    auth.onToken(() => {
      if (enabled() && usable()) {
        silentFails = 0;
        check('token');
      }
    });
    doc.addEventListener('click', onTap, true);
    doc.addEventListener('visibilitychange', () => {
      if (!doc.hidden) check('visible');
    });
    if (enabled()) auth.ready().catch(() => notify()); // オンの起動のときだけ、Google のスクリプトを読み込む
  }

  return {
    start,
    check,

    /** オンにする（設定のボタンのタップの中から）。読む許可を求めて、すぐ1回確かめる。失敗は DriveError で投げる */
    async enable() {
      await auth.ready();
      const hint = loadTonightState().accountHint || loadSyncState().accountHint || '';
      await auth.request({ hint, required: [SCOPE_READONLY] }); // はじめては、ドライブのファイルを読む許可の画面が出る
      const email = await drive.email();
      saveTonightState({ enabled: true, accountHint: email, lastResult: null, fileModified: null, badModified: null });
      silentFails = 0;
      notify();
      return check('manual');
    },

    /** ログインし直す（設定の「ログイン」） */
    async login() {
      await auth.ready();
      auth.clear();
      await auth.request({ hint: loadTonightState().accountHint || '', required: [SCOPE_READONLY] });
      silentFails = 0;
      return check('manual');
    },

    /** いま確かめる（設定のボタン）。トークンがなければ、静かに取ってから */
    async checkNow() {
      if (!usable()) {
        await auth.ready();
        await auth.request({ hint: loadTonightState().accountHint || '', required: [SCOPE_READONLY] });
        silentFails = 0;
      }
      return check('manual');
    },

    /**
     * オフにする：ヒントと前回の記録を消し、読む許可つきのトークンも捨てる（同期がオンなら、同期は次のタップで取り直す）。
     * 取り込んだパックと解いた記録は残す
     */
    disable() {
      saveTonightState({ enabled: false, accountHint: null, lastResult: null, fileModified: null, badModified: null });
      auth.clear();
      silentFails = 0;
      notify();
    },

    isRunning: () => runner.isRunning(),

    /**
     * 画面に出す状態。オフなら null
     * @returns {null|{ running: boolean, needLogin: boolean, error: boolean, text: string, state: object }}
     */
    view() {
      const s = loadTonightState();
      if (!s.enabled) return null;
      const running = runner.isRunning();
      const needLogin = !s.accountHint || (silentFails >= MAX_SILENT_FAILS && !usable());
      const r = s.lastResult;
      const info = r ? TONIGHT_TEXT[r.code] : null;
      let text;
      let error = false;
      if (running) text = '今夜のパックを確かめています…';
      else if (needLogin) {
        text = 'ログインし直してください';
        error = true;
      } else if (info) {
        text = r.code === 'ok' && s.setName ? `取り込みました（${s.setName}・${s.count}問）` : info.text;
        error = info.error;
      } else text = 'まだ確かめていません';
      return { running, needLogin, error, text, state: s };
    },
  };
}
