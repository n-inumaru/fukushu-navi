// Google ドライブのアプリ専用領域（appDataFolder）の薄いラッパーと、Google のログイン（トークン方式）。設計書 21・同期フェーズC
//
// - 通信（fetch）とトークンの取り方は引数で渡す（テストでは偽物に差し替える）
// - 範囲（スコープ）は、同期では drive.appdata（アプリ専用の隠しフォルダー。ふつうのドライブのファイルは見えない・触れない）。
//   「今夜のパックを自動で取り込む」（設計書 26）をオンにしたときだけ drive.readonly を足す。読むのは createTonightDrive の
//   「自分が持ち主の DS ＞ 復習 ＞ 今夜のパック.json」だけ（それ以外の検索・読み取りの URL は作らない。isTonightUrl で毎回確かめる）
// - トークンはメモリだけに持つ（localStorage・IndexedDB に保存しない）。約1時間で切れる
// - Google のスクリプト（GSI）は、同期をオンにするとき／同期が有効な起動のときだけ読み込む（loadScript を呼んだときだけ）
// - 失敗は DriveError の kind で見分ける：
//     offline（通信できない）／login（トークンがない・切れた＝取り直しが要る）／denied（ログインを断った・窓を閉じた）／
//     popup（ログインの窓が開けなかった＝タップの中でないと開けない）／notfound（ファイルがない）／http（そのほかの失敗）／bad（返事が読めない）／
//     big（今夜のパックのファイルが大きすぎる）

export const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
export const SCOPE_READONLY = 'https://www.googleapis.com/auth/drive.readonly';
export const GSI_URL = 'https://accounts.google.com/gsi/client';
export const API = 'https://www.googleapis.com/drive/v3';
export const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const TOKEN_MARGIN_MS = 60 * 1000; // 期限の1分前には切れたものとして扱う（通信の途中で切れないように）
const MAX_PAGES = 20;

export class DriveError extends Error {
  /** @param {'offline'|'login'|'denied'|'popup'|'notfound'|'http'|'bad'|'big'} kind */
  constructor(kind, message, status = 0) {
    super(message);
    this.name = 'DriveError';
    this.kind = kind;
    this.status = status;
  }
}

// ---------------------------------------------------------------- ドライブ

/** トークンをつけて通信し、失敗を DriveError にする（createDrive と createTonightDrive で共用） */
function makeCaller({ fetch: f, getToken, onAuthError }) {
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
  return { call, json };
}

/**
 * Drive API（appDataFolder）
 * @param {{ fetch?: typeof fetch, getToken: () => (string|null|Promise<string|null>), onAuthError?: () => void }} p
 *   getToken：いま使えるトークン（なければ null）。onAuthError：401 が返ったとき（トークンを捨てる）
 */
export function createDrive({ fetch: f = (...a) => globalThis.fetch(...a), getToken, onAuthError = () => {} }) {
  const { call, json } = makeCaller({ fetch: f, getToken, onAuthError });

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

// ---------------------------------------------------------------- 今夜のパック（設計書 26。drive.readonly）
//
// drive.readonly はドライブ全体を読める広い権限なので、ここで触れるものを固く絞る（2026-12-13 ユーザーの指示「厳格に制限」）：
//   ① 探すのは、名前・種類・ごみ箱・持ち主を決め打ちにした検索だけ：
//      「自分が持ち主の、ごみ箱にないフォルダー DS」→ その中の「フォルダー 復習」→ その中の「ファイル 今夜のパック.json」
//      （共有ドライブ・共有されたファイルは見ない＝corpora=user と 'me' in owners）。返してもらう項目も id・名前・更新時刻・大きさだけ
//   ② 中身を読むのは、①で見つけたファイルの id だけ（ほかの id は読まない）。大きさは MAX_TONIGHT_BYTES まで
//   ③ 送る通信はすべて GET。作る・書く・消すはしない。通信の前に isTonightUrl で URL を確かめ、外れていたら送らない
// トークン・ログインは createGoogleAuth と共用（同期と同じアカウント）

export const TONIGHT_FILE = '今夜のパック.json';
export const TONIGHT_FOLDERS = Object.freeze(['DS', '復習']); // ドライブの「マイドライブ」の中の場所（PC の ClaudeWorkSpace\DS\復習 が同期されている）
export const MAX_TONIGHT_BYTES = 1024 * 1024;
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const MAX_HITS = 10; // 同じ名前のフォルダー・ファイルが複数あっても、見るのはここまで
const FOLDER_FIELDS = 'files(id)';
const FILE_FIELDS = 'files(id,name,modifiedTime,size)';

/** 検索の条件（Drive の q）。name はこのファイルの定数だけ・parents は id の形を確かめたものだけを入れる */
export function tonightQuery({ name, folder, parents = null }) {
  const parts = [`name = '${name}'`, `mimeType ${folder ? '=' : '!='} '${FOLDER_MIME}'`, 'trashed = false', "'me' in owners"];
  if (parents) parts.push(`(${parents.map((id) => `'${id}' in parents`).join(' or ')})`);
  return parts.join(' and ');
}

const searchUrl = (q, fields) =>
  `${API}/files?q=${encodeURIComponent(q)}&spaces=drive&corpora=user&fields=${encodeURIComponent(fields)}&pageSize=${MAX_HITS}`;

const ALLOWED_NAMES = [...TONIGHT_FOLDERS, TONIGHT_FILE];
const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const QUERY_RE = new RegExp(
  `^name = '(${ALLOWED_NAMES.map(escRe).join('|')})' and mimeType (=|!=) '${escRe(FOLDER_MIME)}' and trashed = false and 'me' in owners` +
    `( and \\('[A-Za-z0-9_-]{1,200}' in parents( or '[A-Za-z0-9_-]{1,200}' in parents){0,${MAX_HITS - 1}}\\))?$`,
);

/**
 * 今夜のパックのために送ってよい通信か（それ以外は送らない）。
 * ① 決め打ちの検索 ② knownIds（①で見つけたファイル）の中身 ③ アカウントのメールアドレス。どれも GET だけ
 */
export function isTonightUrl(url, method = 'GET', knownIds = new Set()) {
  if (method !== 'GET') return false;
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const keys = [...u.searchParams.keys()].sort().join(',');
  const path = `${u.origin}${u.pathname}`;
  if (path === `${API}/files`) {
    const q = u.searchParams.get('q') || '';
    const m = QUERY_RE.exec(q);
    if (!m || keys !== 'corpora,fields,pageSize,q,spaces') return false;
    const isFolder = m[2] === '=';
    // フォルダーの名前はフォルダーとして、ファイルの名前はファイルとしてだけ探す。親の指定がないのは、いちばん上（DS）だけ
    const level = ALLOWED_NAMES.indexOf(m[1]);
    if (isFolder !== level < TONIGHT_FOLDERS.length) return false;
    if ((level === 0) !== !m[3]) return false;
    return u.searchParams.get('spaces') === 'drive' && u.searchParams.get('corpora') === 'user' && u.searchParams.get('pageSize') === String(MAX_HITS) && u.searchParams.get('fields') === (isFolder ? FOLDER_FIELDS : FILE_FIELDS);
  }
  const file = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
  if (file && u.origin === new URL(API).origin) return keys === 'alt' && u.searchParams.get('alt') === 'media' && knownIds.has(decodeURIComponent(file[1]));
  if (path === `${API}/about`) return keys === 'fields' && u.searchParams.get('fields') === 'user(emailAddress)';
  return false;
}

/**
 * 今夜のパックを探して読む（drive.readonly のトークンで）。できることは find・read・email の3つだけ
 * @param {{ fetch?: typeof fetch, getToken: () => (string|null|Promise<string|null>), onAuthError?: () => void }} p
 */
export function createTonightDrive({ fetch: f = (...a) => globalThis.fetch(...a), getToken, onAuthError = () => {} }) {
  const known = new Set(); // find で見つけたファイルの id（read で読めるのはこれだけ）
  const guarded = (url, init) => {
    if (!isTonightUrl(url, init?.method || 'GET', known)) throw new Error(`今夜のパックで使わない通信です：${url}`);
    return f(url, init);
  };
  const { call, json } = makeCaller({ fetch: guarded, getToken, onAuthError });

  async function search(q, fields) {
    const body = await json(await call(searchUrl(q, fields)));
    if (!body || !Array.isArray(body.files)) throw new DriveError('bad', 'ドライブの検索の結果が読めません');
    return body.files.filter((x) => x && typeof x.id === 'string' && ID_RE.test(x.id)).slice(0, MAX_HITS);
  }

  return {
    /**
     * 「DS ＞ 復習 ＞ 今夜のパック.json」を探す。いちばん新しい1つ { id, modifiedTime, size }。なければ null
     * （DS・復習のフォルダーが複数あれば、そのどれかの中にあるもの）
     */
    async find() {
      let parents = null;
      for (const name of TONIGHT_FOLDERS) {
        const hits = await search(tonightQuery({ name, folder: true, parents }), FOLDER_FIELDS);
        if (!hits.length) return null;
        parents = hits.map((x) => x.id);
      }
      const files = (await search(tonightQuery({ name: TONIGHT_FILE, folder: false, parents }), FILE_FIELDS)).filter(
        (x) => x.name === TONIGHT_FILE && typeof x.modifiedTime === 'string' && Number.isFinite(Date.parse(x.modifiedTime)),
      );
      if (!files.length) return null;
      files.sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime));
      const top = files[0];
      known.add(top.id);
      return { id: top.id, modifiedTime: new Date(Date.parse(top.modifiedTime)).toISOString(), size: Number(top.size) };
    },

    /** find で見つけたファイルの中身（文字列）。大きすぎたら big */
    async read(file) {
      if (!file || !known.has(file.id)) throw new DriveError('bad', '探したファイルではありません');
      if (!(file.size > 0) || file.size > MAX_TONIGHT_BYTES) throw new DriveError('big', 'ファイルが大きすぎます');
      const res = await call(`${API}/files/${encodeURIComponent(file.id)}?alt=media`);
      let text;
      try {
        text = await res.text();
      } catch {
        throw new DriveError('offline', '読んでいる途中で通信が切れました');
      }
      if (text.length > MAX_TONIGHT_BYTES) throw new DriveError('big', 'ファイルが大きすぎます');
      return text;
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
 * @param {{ clientId: string, scopes?: () => string[], loadScript?: (src: string) => Promise<void>, getGoogle?: () => any, now?: () => number }} p
 *   scopes：いま要る範囲（同期がオンなら drive.appdata、今夜のパックがオンなら drive.readonly。設計書 26）。
 *   要求のたびに読む。空なら drive.appdata だけ
 */
export function createGoogleAuth({ clientId, scopes = () => [SCOPE], loadScript = injectScript, getGoogle = () => globalThis.google, now = () => Date.now() }) {
  let client = null;
  let loading = null;
  let token = null;
  let granted = new Set(); // いまのトークンで許可された範囲
  let expiresAt = 0;
  let pending = null; // { resolve, reject, timer, promise, requested, required }
  const listeners = new Set();

  const wanted = (required = []) => {
    const list = [...new Set([...(scopes() || []), ...required])];
    return list.length ? list : [SCOPE];
  };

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
      // 許可の画面で、範囲ごとにチェックを外せる。許可された範囲だけを覚える（なにも許可されなければ失敗）
      const ok = p.requested.filter((sc) => !o?.hasGrantedAllScopes || o.hasGrantedAllScopes(resp, sc));
      const missing = p.required.filter((sc) => !ok.includes(sc));
      if (!ok.length || missing.length) {
        p.reject(new DriveError('denied', missing.includes(SCOPE_READONLY) ? 'ドライブのファイルを読む許可がありません' : 'ドライブ（アプリ専用の場所）の許可がありません'));
        return;
      }
      token = resp.access_token;
      granted = new Set(ok);
      expiresAt = now() + (Number(resp.expires_in) > 0 ? Number(resp.expires_in) : 3600) * 1000;
      p.resolve(token);
      for (const fn of listeners) {
        try {
          fn();
        } catch {
          /* 聞き手の失敗で、ログインを止めない */
        }
      }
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
          client = o.initTokenClient({ client_id: clientId, scope: wanted().join(' '), callback: onToken, error_callback: onError });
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
     * hint（メール）を渡すと、アカウントの選択なしで静かに取れる（窓が一瞬開いて閉じる）。要求中なら、その結果を待つ。
     * 範囲は scopes() と required を合わせたもの。required のどれかが許可されなければ denied（はじめて範囲を足すときは、許可の画面が出る）
     */
    request({ hint = '', timeoutMs = 3 * 60 * 1000, required = [] } = {}) {
      if (!client) return Promise.reject(new DriveError('login', 'ログインの準備ができていません'));
      if (pending) return pending.promise;
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      const timer = setTimeout(() => settle((p) => p.reject(new DriveError('login', 'ログインの窓から戻りませんでした'))), timeoutMs);
      const requested = wanted(required);
      pending = { resolve, reject, timer, promise, requested, required };
      const scope = requested.join(' ');
      try {
        client.requestAccessToken(hint ? { prompt: '', hint, login_hint: hint, scope } : { prompt: '', scope });
      } catch {
        settle((p) => p.reject(new DriveError('popup', 'ログインの窓を開けませんでした')));
      }
      return promise;
    },

    /** いま使えるトークン（切れていれば null） */
    token: () => (token && now() < expiresAt - TOKEN_MARGIN_MS ? token : null),
    /** いまのトークンで、この範囲が許可されているか（トークンが切れていれば false） */
    hasScope(sc) {
      return !!(token && now() < expiresAt - TOKEN_MARGIN_MS && granted.has(sc));
    },
    /** 新しいトークンが取れたときに呼ぶ（今夜のパックが、同期のタップで取れたトークンでも確かめに行けるように）。外すときは戻り値を呼ぶ */
    onToken(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** トークンを捨てる（401 が返ったとき・ログアウト） */
    clear() {
      token = null;
      granted = new Set();
      expiresAt = 0;
    },
  };
}
