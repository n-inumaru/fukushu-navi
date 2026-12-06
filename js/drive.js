// Google ドライブのアプリ専用領域（appDataFolder）の薄いラッパーと、Google のログイン（トークン方式）。設計書 21・同期フェーズC
//
// - 通信（fetch）とトークンの取り方は引数で渡す（テストでは偽物に差し替える）
// - 範囲（スコープ）は drive.appdata だけ（アプリ専用の隠しフォルダー。ふつうのドライブのファイルは見えない・触れない）
// - トークンはメモリだけに持つ（localStorage・IndexedDB に保存しない）。約1時間で切れる
// - Google のスクリプト（GSI）は、同期をオンにするとき／同期が有効な起動のときだけ読み込む（loadScript を呼んだときだけ）
// - 失敗は DriveError の kind で見分ける：
//     offline（通信できない）／login（トークンがない・切れた＝取り直しが要る）／denied（ログインを断った・窓を閉じた）／
//     popup（ログインの窓が開けなかった＝タップの中でないと開けない）／notfound（ファイルがない）／http（そのほかの失敗）／bad（返事が読めない）

export const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
export const GSI_URL = 'https://accounts.google.com/gsi/client';
export const API = 'https://www.googleapis.com/drive/v3';
export const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const TOKEN_MARGIN_MS = 60 * 1000; // 期限の1分前には切れたものとして扱う（通信の途中で切れないように）
const MAX_PAGES = 20;

export class DriveError extends Error {
  /** @param {'offline'|'login'|'denied'|'popup'|'notfound'|'http'|'bad'} kind */
  constructor(kind, message, status = 0) {
    super(message);
    this.name = 'DriveError';
    this.kind = kind;
    this.status = status;
  }
}

// ---------------------------------------------------------------- ドライブ

/**
 * Drive API（appDataFolder）
 * @param {{ fetch?: typeof fetch, getToken: () => (string|null|Promise<string|null>), onAuthError?: () => void }} p
 *   getToken：いま使えるトークン（なければ null）。onAuthError：401 が返ったとき（トークンを捨てる）
 */
export function createDrive({ fetch: f = (...a) => globalThis.fetch(...a), getToken, onAuthError = () => {} }) {
  async function call(url, init = {}) {
    const token = await getToken();
    if (!token) throw new DriveError('login', 'ログインが必要です');
    let res;
    try {
      res = await f(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
    } catch {
      throw new DriveError('offline', '通信できませんでした');
    }
    if (res.status === 401) {
      onAuthError();
      throw new DriveError('login', 'ログインが切れました', 401);
    }
    if (res.status === 404) throw new DriveError('notfound', 'ファイルがありません', 404);
    if (!res.ok) throw new DriveError('http', `ドライブがエラーを返しました（${res.status}）`, res.status);
    return res;
  }

  async function json(res) {
    try {
      return await res.json();
    } catch {
      throw new DriveError('bad', 'ドライブの返事が読めません');
    }
  }

  const fileUrl = (id) => `${API}/files/${encodeURIComponent(id)}`;

  return {
    /** appDataFolder のファイルの一覧 [{ id, name, modifiedTime }] */
    async list() {
      const files = [];
      let pageToken = '';
      for (let i = 0; i < MAX_PAGES; i++) {
        const q = `spaces=appDataFolder&fields=${encodeURIComponent('nextPageToken,files(id,name,modifiedTime)')}&pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
        const body = await json(await call(`${API}/files?${q}`));
        if (!body || !Array.isArray(body.files)) throw new DriveError('bad', 'ドライブの一覧が読めません');
        files.push(...body.files.filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string'));
        pageToken = typeof body.nextPageToken === 'string' ? body.nextPageToken : '';
        if (!pageToken) break;
      }
      return files;
    },

    /** ファイルの中身（文字列） */
    async read(id) {
      const res = await call(`${fileUrl(id)}?alt=media`);
      try {
        return await res.text();
      } catch {
        throw new DriveError('offline', '読んでいる途中で通信が切れました');
      }
    },

    /** appDataFolder に新しく作る。{ id, modifiedTime } */
    async create(name, text) {
      const boundary = `studynavi${Math.random().toString(36).slice(2)}`;
      const meta = { name, parents: ['appDataFolder'], mimeType: 'application/json' };
      const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${text}\r\n--${boundary}--`;
      const res = await call(`${UPLOAD}/files?uploadType=multipart&fields=id,modifiedTime`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
      const out = await json(res);
      if (!out || typeof out.id !== 'string') throw new DriveError('bad', '作ったファイルの id が返りません');
      return out;
    },

    /** 中身を上書きする。{ id, modifiedTime } */
    async update(id, text) {
      const res = await call(`${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=media&fields=id,modifiedTime`, { method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: text });
      return json(res);
    },

    /** 消す（もうなければ何もしない） */
    async remove(id) {
      try {
        await call(fileUrl(id), { method: 'DELETE' });
      } catch (e) {
        if (e.kind !== 'notfound') throw e;
      }
    },

    /** ログインしているアカウントのメールアドレス（アカウントのヒント。この端末の localStorage にだけ置く） */
    async email() {
      const body = await json(await call(`${API}/about?fields=${encodeURIComponent('user(emailAddress)')}`));
      const email = body?.user?.emailAddress;
      if (typeof email !== 'string' || !email.includes('@')) throw new DriveError('bad', 'アカウントが読めません');
      return email;
    },
  };
}

// ---------------------------------------------------------------- ログイン（Google Identity Services のトークン方式）

/** script 要素で読み込む（読み込めなければ reject） */
export function injectScript(src, doc = globalThis.document) {
  return new Promise((resolve, reject) => {
    const s = doc.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      s.remove();
      reject(new Error('script'));
    };
    doc.head.append(s);
  });
}

/**
 * Google のログイン。トークンはメモリだけ
 * @param {{ clientId: string, loadScript?: (src: string) => Promise<void>, getGoogle?: () => any, now?: () => number }} p
 */
export function createGoogleAuth({ clientId, loadScript = injectScript, getGoogle = () => globalThis.google, now = () => Date.now() }) {
  let client = null;
  let loading = null;
  let token = null;
  let expiresAt = 0;
  let pending = null; // { resolve, reject, timer, promise }

  const oauth2 = () => getGoogle()?.accounts?.oauth2;

  function settle(fn) {
    const p = pending;
    pending = null;
    if (!p) return;
    clearTimeout(p.timer);
    fn(p);
  }

  function onToken(resp) {
    settle((p) => {
      if (!resp || resp.error || !resp.access_token) {
        const denied = resp?.error === 'access_denied';
        p.reject(new DriveError(denied ? 'denied' : 'login', denied ? 'ログインが取り消されました' : 'ログインできませんでした'));
        return;
      }
      const o = oauth2();
      if (o?.hasGrantedAllScopes && !o.hasGrantedAllScopes(resp, SCOPE)) {
        p.reject(new DriveError('denied', 'ドライブ（アプリ専用の場所）の許可がありません'));
        return;
      }
      token = resp.access_token;
      expiresAt = now() + (Number(resp.expires_in) > 0 ? Number(resp.expires_in) : 3600) * 1000;
      p.resolve(token);
    });
  }

  function onError(err) {
    settle((p) => {
      const type = err?.type;
      if (type === 'popup_failed_to_open') p.reject(new DriveError('popup', 'ログインの窓を開けませんでした'));
      else if (type === 'popup_closed') p.reject(new DriveError('denied', 'ログインの窓が閉じられました'));
      else p.reject(new DriveError('login', 'ログインできませんでした'));
    });
  }

  return {
    /** Google のスクリプトを読み込んで準備する（1回だけ。失敗したら次に呼んだときにやり直す） */
    ready() {
      if (client) return Promise.resolve();
      if (!loading) {
        loading = (async () => {
          try {
            if (!oauth2()) await loadScript(GSI_URL);
          } catch {
            throw new DriveError('offline', 'Google のログインの準備ができませんでした（通信できません）');
          }
          const o = oauth2();
          if (!o?.initTokenClient) throw new DriveError('offline', 'Google のログインの準備ができませんでした');
          client = o.initTokenClient({ client_id: clientId, scope: SCOPE, callback: onToken, error_callback: onError });
        })().finally(() => {
          loading = null;
        });
      }
      return loading;
    },
    isReady: () => !!client,
    /** 要求中（ログインの窓が開いている）か */
    isPending: () => !!pending,

    /**
     * トークンを取る。タップ（ユーザーの操作）の中から呼ぶこと（そうでないと窓が開けない＝popup）。
     * hint（メール）を渡すと、アカウントの選択なしで静かに取れる（窓が一瞬開いて閉じる）。要求中なら、その結果を待つ
     */
    request({ hint = '', timeoutMs = 3 * 60 * 1000 } = {}) {
      if (!client) return Promise.reject(new DriveError('login', 'ログインの準備ができていません'));
      if (pending) return pending.promise;
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      const timer = setTimeout(() => settle((p) => p.reject(new DriveError('login', 'ログインの窓から戻りませんでした'))), timeoutMs);
      pending = { resolve, reject, timer, promise };
      try {
        client.requestAccessToken(hint ? { prompt: '', hint, login_hint: hint } : { prompt: '' });
      } catch {
        settle((p) => p.reject(new DriveError('popup', 'ログインの窓を開けませんでした')));
      }
      return promise;
    },

    /** いま使えるトークン（切れていれば null） */
    token: () => (token && now() < expiresAt - TOKEN_MARGIN_MS ? token : null),
    /** トークンを捨てる（401 が返ったとき・ログアウト） */
    clear() {
      token = null;
      expiresAt = 0;
    },
  };
}
