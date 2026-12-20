// A pretend Spotify Web API that lives in memory, for testing without a real account.
// It follows the February 2026 API: /items paths (the old /tracks paths answer 404),
// songs under "item", counts under "items.total", 100 songs max per write.

export function memoryStorage() {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
    dump: () => Object.fromEntries(m),
  };
}

function response(status, body, headers = {}) {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    status, ok: status >= 200 && status < 300, statusText: String(status),
    headers: { get: k => headers[k] ?? headers[k.toLowerCase()] ?? null },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

export function fakeSpotify(opts = {}) {
  const me = 'me123';
  const state = {
    playlists: new Map(),   // id -> { id, name, owner, collaborative, entries: [{uri,is_local}] }
    log: [],                // every request: "METHOD path"
    tokens: { access: 'A1', refresh: 'R1' },
    rateLimitNext: opts.rateLimitNext || 0,   // answer 429 this many times
    failWriteAfter: opts.failWriteAfter ?? null, // throw a 500 forever after this many writes
    writes: 0,
    expireAccessOnce: !!opts.expireAccessOnce,
    useOldTrackField: !!opts.useOldTrackField,
    liked: [],              // Liked Songs, newest first: [{uri,is_local}]
    likedForbidden: !!opts.likedForbidden,   // answer 403 on /me/tracks (sign-in lacks the scope)
    scope: opts.scope ?? null,               // "scope" to send with tokens (null = leave it out)
    nextId: 1,
  };

  function setLiked(uris, local = 0) {
    state.liked = uris.map(uri => ({ uri, is_local: false }));
    for (let i = 0; i < local; i++) state.liked.splice(Math.min(i * 5, state.liked.length), 0, { uri: `spotify:local:a:b:liked${i}:180`, is_local: true });
  }

  function addPlaylist(name, uris, { owner = me, collaborative = false, local = 0 } = {}) {
    const id = `pl${state.nextId++}`;
    const entries = uris.map(uri => ({ uri, is_local: false }));
    for (let i = 0; i < local; i++) entries.splice(Math.min(i * 3, entries.length), 0, { uri: `spotify:local:artist:album:song${i}:200`, is_local: true });
    state.playlists.set(id, { id, name, owner, collaborative, entries });
    return id;
  }

  function entryJson(e) {
    const song = { uri: e.uri, type: 'track', name: e.uri };
    return state.useOldTrackField ? { is_local: e.is_local, track: song } : { is_local: e.is_local, item: song };
  }

  async function fetchImpl(url, init = {}) {
    const method = (init.method || 'GET').toUpperCase();
    const u = new URL(url);
    state.log.push(`${method} ${u.pathname}${u.search}`);

    if (u.host === 'accounts.spotify.com' && u.pathname === '/api/token') {
      const f = new URLSearchParams(init.body);
      if (f.get('client_id') !== 'df053e2805ce4b6f83952109da8ad550') return response(400, { error: 'invalid_client' });
      if (f.get('grant_type') === 'authorization_code') {
        if (f.get('code') !== 'GOODCODE' || !f.get('code_verifier')) return response(400, { error: 'invalid_grant' });
        return response(200, { access_token: state.tokens.access, refresh_token: state.tokens.refresh, expires_in: 3600 });
      }
      if (f.get('grant_type') === 'refresh_token') {
        if (f.get('refresh_token') !== state.tokens.refresh) return response(400, { error: 'invalid_grant', error_description: 'Refresh token revoked' });
        state.tokens = { access: `A${state.nextId++}`, refresh: `R${state.nextId++}` };   // rotate like Spotify does
        return response(200, { access_token: state.tokens.access, refresh_token: state.tokens.refresh, expires_in: 3600, ...(state.scope != null && { scope: state.scope }) });
      }
      return response(400, { error: 'unsupported_grant_type' });
    }

    if (u.host !== 'api.spotify.com') return response(404, {});
    if (state.rateLimitNext > 0) { state.rateLimitNext--; return response(429, { error: { message: 'slow down' } }, { 'Retry-After': '0' }); }
    const auth = (init.headers || {}).Authorization;
    if (state.expireAccessOnce) { state.expireAccessOnce = false; return response(401, { error: { status: 401, message: 'The access token expired' } }); }
    if (auth !== `Bearer ${state.tokens.access}`) return response(401, { error: { status: 401, message: 'Invalid access token' } });

    const path = u.pathname.replace(/^\/v1/, '');
    const q = u.searchParams;
    const body = init.body ? JSON.parse(init.body) : null;

    if (method === 'GET' && path === '/me') return response(200, { id: me, display_name: 'Tester' });

    if (method === 'GET' && path === '/me/tracks') {
      if (state.likedForbidden) return response(403, { error: { status: 403, message: 'Insufficient client scope' } });
      const limit = Math.min(+q.get('limit') || 20, 50), offset = +q.get('offset') || 0;
      if ((+q.get('limit') || 20) > 50) return response(400, { error: { message: 'Invalid limit' } });
      const items = state.liked.slice(offset, offset + limit).map(e => ({ added_at: '2026-01-01T00:00:00Z', is_local: e.is_local, track: { uri: e.uri, type: 'track', name: e.uri } }));
      const next = offset + limit < state.liked.length ? `https://api.spotify.com/v1/me/tracks?offset=${offset + limit}&limit=${limit}` : null;
      return response(200, { items, next, total: state.liked.length });
    }

    if (path === '/me/playlists' && method === 'GET') {
      const limit = Math.min(+q.get('limit') || 20, 50), offset = +q.get('offset') || 0;
      const all = [...state.playlists.values()];
      const items = all.slice(offset, offset + limit).map(p => ({
        id: p.id, name: p.name, owner: { id: p.owner }, collaborative: p.collaborative,
        images: [], items: { href: '', total: p.entries.length },
      }));
      const next = offset + limit < all.length ? `https://api.spotify.com/v1/me/playlists?limit=${limit}&offset=${offset + limit}` : null;
      return response(200, { items, next, total: all.length });
    }
    if (path === '/me/playlists' && method === 'POST') {
      if (!body?.name) return response(400, { error: { message: 'name required' } });
      const id = addPlaylist(body.name, []);
      Object.assign(state.playlists.get(id), { description: body.description, public: body.public });
      return response(201, { id, name: body.name });
    }

    const m = path.match(/^\/playlists\/([^/]+)\/(items|tracks)$/);
    if (m) {
      if (m[2] === 'tracks') return response(404, { error: { message: 'Removed endpoint' } });
      const p = state.playlists.get(m[1]);
      if (!p) return response(404, { error: { message: 'Not found' } });
      if (method === 'GET') {
        const limit = Math.min(+q.get('limit') || 100, 100), offset = +q.get('offset') || 0;
        const items = p.entries.slice(offset, offset + limit).map(entryJson);
        const next = offset + limit < p.entries.length
          ? `https://api.spotify.com/v1/playlists/${p.id}/items?offset=${offset + limit}&limit=${limit}&additional_types=track,episode` : null;
        return response(200, { items, next, total: p.entries.length });
      }
      if (p.owner !== me && !p.collaborative) return response(403, { error: { message: 'You cannot modify this playlist' } });
      if (method === 'PUT' || method === 'POST') {
        const uris = body?.uris || [];
        if (uris.length > 100) return response(400, { error: { message: 'Too many uris (max 100)' } });
        if (uris.some(x => x.startsWith('spotify:local:'))) return response(400, { error: { message: 'Local uris not allowed' } });
        if (state.failWriteAfter != null && state.writes >= state.failWriteAfter) return response(500, { error: { message: 'boom' } });
        state.writes++;
        const add = uris.map(uri => ({ uri, is_local: false }));
        p.entries = method === 'PUT' ? add : p.entries.concat(add);
        return response(method === 'PUT' ? 200 : 201, { snapshot_id: `s${state.writes}` });
      }
    }
    return response(404, { error: { message: `No such endpoint: ${method} ${path}` } });
  }

  const uris = p => state.playlists.get(p).entries.map(e => e.uri);
  return { fetch: fetchImpl, state, addPlaylist, setLiked, uris, me };
}

export const songList = (prefix, n) => Array.from({ length: n }, (_, i) => `spotify:track:${prefix}${String(i).padStart(4, '0')}`);
