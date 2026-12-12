// 偽物の Google ドライブ（appDataFolder と、今夜のパック＝設計書 26 用の「マイドライブ」）と、偽物の Google のログイン（GSI）。
// 単体テスト（drive.test.mjs・tonight.test.mjs）と e2e（tests/e2e/sync.mjs・tonight.mjs）で使う。
// 本物の Google には一切つながない。アカウントは架空（test@example.com）
import { API, UPLOAD } from '../js/drive.js';

export const FAKE_EMAIL = 'test@example.com';

/**
 * 偽物のドライブ
 * - handle({ method, url, headers, body }) → { status, headers, body }（e2e の route から呼ぶ）
 * - fetch(url, init)（単体テストで createDrive に渡す）
 * - offline = true で通信できない（fetch が投げる）。isValid(token) で使えるトークンを決める（既定：'tok-' で始まり、revoked にない）
 */
export function createFakeDrive({ email = FAKE_EMAIL, pageSize = 1000 } = {}) {
  const files = new Map(); // id → { id, name, modifiedTime, content }（appDataFolder）
  const myFiles = new Map(); // id → { id, name, mimeType, parents, trashed, owned, modifiedTime, content }（マイドライブ。今夜のパック用）
  let seq = 0;
  let clock = Date.UTC(2026, 11, 1);
  const drive = {
    files,
    calls: [],
    offline: false,
    revoked: new Set(),
    isValid: (t) => typeof t === 'string' && t.startsWith('tok-') && !drive.revoked.has(t),
    /** 次の1回だけ、この HTTP の状態を返す（http のエラーを試す） */
    failNext: 0,
    /** 一覧を返す前に待つ（同時同期の確かめ） */
    hold: null,

    /** テストから直接ファイルを置く */
    put(name, content, modifiedTime) {
      seq += 1;
      clock += 1000;
      const id = `f${String(seq).padStart(4, '0')}`;
      files.set(id, { id, name, modifiedTime: new Date(modifiedTime ?? clock).toISOString(), content });
      return id;
    },
    byName: (name) => [...files.values()].filter((f) => f.name === name),
    myFiles,

    /** マイドライブにフォルダー・ファイルを置く（今夜のパックのテスト）。id を返す */
    putMy({ name, parent = null, folder = false, content = '', trashed = false, owned = true, modifiedTime, mimeType }) {
      seq += 1;
      clock += 1000;
      const id = `m${String(seq).padStart(4, '0')}`;
      myFiles.set(id, {
        id, name, trashed, owned, content,
        mimeType: mimeType ?? (folder ? FOLDER_MIME : 'application/json'),
        parents: parent ? [parent] : ['root'],
        modifiedTime: new Date(modifiedTime ?? clock).toISOString(),
      });
      return id;
    },
    /** マイドライブのファイルを書き換える（PC が毎晩上書きするのと同じ。id は変わらない） */
    touchMy(id, content, modifiedTime) {
      const f = myFiles.get(id);
      clock += 1000;
      f.content = content;
      f.modifiedTime = new Date(modifiedTime ?? clock).toISOString();
    },
    json: (name) => JSON.parse(drive.byName(name)[0].content),

    async handle({ method, url, headers = {}, body = '' }) {
      const u = new URL(url);
      const path = `${u.origin}${u.pathname}`;
      const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
      drive.calls.push({ method, path, query: u.search });
      const out = (status, data, type = 'application/json') => ({ status, headers: { 'content-type': type }, body: data == null ? '' : typeof data === 'string' ? data : JSON.stringify(data) });
      const token = (h.authorization || '').replace(/^Bearer /, '');
      if (!drive.isValid(token)) return out(401, { error: { code: 401, message: 'Invalid Credentials' } });
      if (drive.failNext) {
        const s = drive.failNext;
        drive.failNext = 0;
        return out(s, { error: { code: s, message: 'fake error' } });
      }
      if (method === 'GET' && path === `${API}/files` && u.searchParams.get('spaces') === 'drive') {
        if (drive.hold) await drive.hold;
        const match = parseQuery(u.searchParams.get('q') || '');
        if (!match) return out(400, { error: { message: `q: ${u.searchParams.get('q')}` } });
        const size = Math.min(1000, Number(u.searchParams.get('pageSize') || 100));
        const fields = u.searchParams.get('fields') || '';
        const keys = /files\(([^)]*)\)/.exec(fields)?.[1].split(',') ?? ['id'];
        const hit = [...myFiles.values()].filter(match).slice(0, size).map((f) => Object.fromEntries(keys.map((k) => [k, k === 'size' ? String(Buffer.byteLength(f.content)) : f[k]])));
        return out(200, { files: hit });
      }
      if (method === 'GET' && path === `${API}/files`) {
        if (u.searchParams.get('spaces') !== 'appDataFolder') return out(400, { error: { message: 'spaces' } });
        if (drive.hold) await drive.hold;
        const all = [...files.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
        const start = Number(u.searchParams.get('pageToken') || 0);
        const size = Math.min(pageSize, Number(u.searchParams.get('pageSize') || 100));
        const page = all.slice(start, start + size).map(({ id, name, modifiedTime }) => ({ id, name, modifiedTime }));
        return out(200, { files: page, ...(start + size < all.length ? { nextPageToken: String(start + size) } : {}) });
      }
      if (method === 'GET' && path === `${API}/about`) return out(200, { user: { emailAddress: email } });
      const m = /\/files\/([^/]+)$/.exec(u.pathname);
      if (method === 'GET' && m && path.startsWith(API) && u.searchParams.get('alt') === 'media') {
        const f = files.get(decodeURIComponent(m[1])) ?? myFiles.get(decodeURIComponent(m[1]));
        return f ? out(200, f.content) : out(404, { error: { code: 404 } });
      }
      if (method === 'DELETE' && m && path.startsWith(API)) {
        const id = decodeURIComponent(m[1]);
        if (!files.has(id)) return out(404, { error: { code: 404 } });
        files.delete(id);
        return { status: 204, headers: {}, body: '' };
      }
      if (method === 'POST' && path === `${UPLOAD}/files` && u.searchParams.get('uploadType') === 'multipart') {
        const boundary = /boundary=([^;]+)/.exec(h['content-type'] || '')?.[1];
        if (!boundary) return out(400, { error: { message: 'boundary' } });
        const parts = String(body).split(`--${boundary}`).slice(1, -1).map((p) => p.replace(/^\r\n/, '').replace(/\r\n$/, ''));
        const [meta, content] = parts.map((p) => p.slice(p.indexOf('\r\n\r\n') + 4));
        const md = JSON.parse(meta);
        if (!Array.isArray(md.parents) || md.parents[0] !== 'appDataFolder') return out(400, { error: { message: 'parents' } });
        const id = drive.put(md.name, content);
        return out(200, { id, modifiedTime: files.get(id).modifiedTime });
      }
      if (method === 'PATCH' && m && path.startsWith(UPLOAD) && u.searchParams.get('uploadType') === 'media') {
        const f = files.get(decodeURIComponent(m[1]));
        if (!f) return out(404, { error: { code: 404 } });
        clock += 1000;
        f.content = String(body);
        f.modifiedTime = new Date(clock).toISOString();
        return out(200, { id: f.id, modifiedTime: f.modifiedTime });
      }
      return out(400, { error: { message: `unknown ${method} ${path}` } });
    },

    /** fetch の代わり（単体テスト用） */
    async fetch(url, init = {}) {
      if (drive.offline) throw new TypeError('Failed to fetch');
      const r = await drive.handle({ method: init.method || 'GET', url: String(url), headers: init.headers || {}, body: init.body ?? '' });
      return new Response(r.status === 204 ? null : r.body, { status: r.status, headers: r.headers });
    },
  };
  return drive;
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';

/**
 * 検索の条件（Drive の q）を読む。今夜のパックで使う形だけ分かる（それ以外は null ＝ 400 を返す）：
 *   name = '…' ／ mimeType = '…' ／ mimeType != '…' ／ trashed = false ／ 'me' in owners ／ ('id' in parents or …)  を and でつないだもの
 */
function parseQuery(q) {
  const tests = [];
  let rest = q.trim();
  const take = (re) => {
    const m = re.exec(rest);
    if (!m) return null;
    rest = rest.slice(m[0].length).replace(/^ and /, '');
    return m;
  };
  while (rest) {
    let m;
    if ((m = take(/^name = '([^']*)'/))) {
      const v = m[1];
      tests.push((f) => f.name === v);
    } else if ((m = take(/^mimeType (=|!=) '([^']*)'/))) {
      const [, op, v] = m;
      tests.push((f) => (op === '=' ? f.mimeType === v : f.mimeType !== v));
    } else if (take(/^trashed = false/)) tests.push((f) => !f.trashed);
    else if (take(/^'me' in owners/)) tests.push((f) => f.owned);
    else if ((m = take(/^\(((?:'[^']+' in parents(?: or )?)+)\)/))) {
      const ids = [...m[1].matchAll(/'([^']+)' in parents/g)].map((x) => x[1]);
      tests.push((f) => f.parents.some((p) => ids.includes(p)));
    } else return null;
  }
  return (f) => tests.every((t) => t(f));
}

/**
 * 偽物の Google のログイン（window.google.accounts.oauth2）。mode：'ok'（トークンを返す）／'deny'（窓を閉じた）／'popup'（窓が開けない）／'access_denied'
 * e2e では、この関数の中身を文字列にしてページに読み込ませる（fakeGsiScript）
 */
export function fakeGoogle({ mode = () => 'ok', onRequest = () => {}, delay = 0, scopeOk = true } = {}) {
  // scopeOk：true／false か、範囲ごとに決める関数 (scope) => boolean（許可の画面で範囲のチェックを外したとき）
  const grants = typeof scopeOk === 'function' ? scopeOk : () => scopeOk;
  let n = 0;
  return {
    accounts: {
      oauth2: {
        initTokenClient(cfg) {
          return {
            requestAccessToken(opts = {}) {
              onRequest(opts);
              const m = mode();
              setTimeout(() => {
                if (m === 'deny') cfg.error_callback?.({ type: 'popup_closed' });
                else if (m === 'popup') cfg.error_callback?.({ type: 'popup_failed_to_open' });
                else if (m === 'access_denied') cfg.callback({ error: 'access_denied' });
                else if (m === 'hang') {
                  /* 戻らない */
                } else cfg.callback({ access_token: `tok-${(n += 1)}`, expires_in: 3599, scope: opts.scope ?? cfg.scope });
              }, delay);
            },
          };
        },
        hasGrantedAllScopes: (resp, ...sc) => sc.every((x) => String(resp.scope || '').split(' ').includes(x) && grants(x)),
      },
    },
  };
}

/**
 * e2e 用：ページに読み込ませる偽物の GSI のスクリプト（https://accounts.google.com/gsi/client の代わり）。
 * localStorage 'e2e:gsi-mode' で振る舞いを変え、要求されたヒントを 'e2e:gsi-hints' に記録する（テストの中だけ。本物のメールではない）
 */
export const fakeGsiScript = `(() => {
  let n = 0;
  window.__gsiRequests = [];
  window.google = { accounts: { oauth2: {
    initTokenClient(cfg) {
      return { requestAccessToken(opts = {}) {
        window.__gsiRequests.push(opts.hint || '');
        window.__gsiScopes = window.__gsiScopes || [];
        window.__gsiScopes.push(opts.scope || cfg.scope || '');
        const mode = localStorage.getItem('e2e:gsi-mode') || 'ok';
        setTimeout(() => {
          if (mode === 'deny') cfg.error_callback && cfg.error_callback({ type: 'popup_closed' });
          else if (mode === 'popup') cfg.error_callback && cfg.error_callback({ type: 'popup_failed_to_open' });
          else cfg.callback({ access_token: 'tok-' + (localStorage.getItem('e2e:gsi-prefix') || 'x') + '-' + (++n), expires_in: 3599, scope: opts.scope || cfg.scope });
        }, 30);
      } };
    },
    hasGrantedAllScopes: (resp, ...sc) => sc.every((x) => String(resp.scope || '').split(' ').includes(x)),
  } } };
})();`;
