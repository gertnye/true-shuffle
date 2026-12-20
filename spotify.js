// True Shuffle for Spotify — the logic (no screen code here).
// Same steps and safety rules as the PC version, TrueShuffle.ps1.
// Everything runs in the phone's browser: no server, no client secret.
// Sign-in tokens are kept only in this browser's localStorage.

export const CLIENT_ID = 'df053e2805ce4b6f83952109da8ad550';
export const SCOPES = 'playlist-read-private playlist-read-collaborative playlist-modify-public playlist-modify-private user-library-read';
export const LIKED_NAME = 'Liked Songs (True Shuffle)';
const API = 'https://api.spotify.com/v1';
const ACCOUNTS = 'https://accounts.spotify.com';
const KEY = {
  token: 'ts_token',         // { access, refresh, expiresAt }
  verifier: 'ts_verifier',   // PKCE code verifier, only during sign-in
  state: 'ts_state',
  backups: 'ts_backups',     // [{ id, playlistId, name, date, uris }]
  pending: 'ts_pending',     // a write that has started but not finished
  liked: 'ts_liked_playlist', // id of the "Liked Songs (True Shuffle)" playlist
};
const MAX_BACKUPS = 15;

// ------------------------------------------------------------------ helpers

function base64Url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(byteCount = 64) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);   // 64 bytes -> 86 characters, within Spotify's 43-128 limit
}

export async function codeChallenge(verifier) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(hash));
}

// A fair random whole number from 0 to max-1 (no bias), using the
// browser's cryptographic random numbers.
export function randomInt(max) {
  if (max <= 1) return 0;
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % max;
  }
}

// Fisher-Yates shuffle: every possible order is equally likely.
// Returns a new list; the original is not touched.
export function shuffled(list, rand = randomInt) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function chunks(list, size = 100) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// Joins lists in order, keeping only the first copy of any song.
export function uniqueJoin(lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) for (const u of list) if (!seen.has(u)) { seen.add(u); out.push(u); }
  return out;
}

function sameOrder(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// ------------------------------------------------------------------ the client

// env lets the tests swap in a fake Spotify:
//   { fetch, storage, redirectUri, sleep, navigate, onWait }
export function createClient(env) {
  const store = env.storage;
  const sleep = env.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const readJson = (k, fallback) => {
    try { const v = store.getItem(k); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
  };
  const writeJson = (k, v) => store.setItem(k, JSON.stringify(v));

  // ---------------- sign-in (Authorization Code with PKCE)

  async function startSignIn() {
    const verifier = randomString();
    const state = randomString(16);
    store.setItem(KEY.verifier, verifier);
    store.setItem(KEY.state, state);
    const q = new URLSearchParams({
      client_id: CLIENT_ID,
      response_type: 'code',
      redirect_uri: env.redirectUri,
      code_challenge_method: 'S256',
      code_challenge: await codeChallenge(verifier),
      state,
      scope: SCOPES,
    });
    env.navigate(`${ACCOUNTS}/authorize?${q}`);
  }

  async function requestToken(fields) {
    const res = await env.fetch(`${ACCOUNTS}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error(data.error_description || data.error || `sign-in error ${res.status}`);
      e.signIn = true;
      throw e;
    }
    const old = readJson(KEY.token, {});
    const token = {
      access: data.access_token,
      refresh: data.refresh_token || old.refresh,   // Spotify may send a new one; keep the old if not
      expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
      scope: data.scope ?? old.scope ?? null,       // what this sign-in is allowed to do
    };
    writeJson(KEY.token, token);
    return token;
  }

  // Call this when the page loads with ?code=... or ?error=... in its address.
  // Returns true if it finished a sign-in.
  async function finishSignIn(search) {
    const q = new URLSearchParams(search);
    if (!q.has('code') && !q.has('error')) return false;
    const verifier = store.getItem(KEY.verifier);
    const state = store.getItem(KEY.state);
    store.removeItem(KEY.verifier);
    store.removeItem(KEY.state);
    if (q.get('error')) throw new Error(`Spotify sign-in did not finish (${q.get('error')}).`);
    if (!verifier || q.get('state') !== state) {
      throw new Error('Sign-in failed a safety check. Please tap "Sign in with Spotify" again.');
    }
    await requestToken({
      grant_type: 'authorization_code',
      code: q.get('code'),
      redirect_uri: env.redirectUri,
      client_id: CLIENT_ID,
      code_verifier: verifier,
    });
    return true;
  }

  function isSignedIn() { return !!readJson(KEY.token, null)?.refresh; }

  // False only when Spotify told us this sign-in lacks the scope
  // (sign-ins from before Liked Songs support never asked for it).
  function hasScope(name) {
    const s = readJson(KEY.token, null)?.scope;
    return s == null || s.split(' ').includes(name);
  }
  function signOut() { store.removeItem(KEY.token); }

  async function refresh() {
    const t = readJson(KEY.token, null);
    if (!t?.refresh) { const e = new Error('Please sign in again.'); e.signIn = true; throw e; }
    try {
      return await requestToken({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: CLIENT_ID });
    } catch (e) {
      if (e.signIn) { signOut(); e.message = 'Your Spotify sign-in expired. Please sign in again.'; }
      throw e;
    }
  }

  async function accessToken() {
    const t = readJson(KEY.token, null);
    if (t?.access && t.expiresAt > Date.now() + 60000) return t.access;
    return (await refresh()).access;
  }

  // ---------------- Web API

  async function call(method, path, body) {
    const url = path.startsWith('https://') ? path : API + path;
    let refreshed = false;
    for (let attempt = 1; attempt <= 8; attempt++) {
      const headers = { Authorization: `Bearer ${await accessToken()}` };
      const opts = { method, headers };
      if (body !== undefined) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
      let res;
      try {
        res = await env.fetch(url, opts);
      } catch (netErr) {
        if (attempt < 6) { await sleep(2000 * attempt); continue; }
        throw new Error('No internet connection, or Spotify could not be reached. Try again.');
      }
      if (res.status === 429) {
        const after = parseInt(res.headers.get('Retry-After'), 10);
        const wait = (Number.isFinite(after) && after >= 0 ? after : 5) + 1;
        env.onWait?.(wait);
        await sleep(wait * 1000);
        continue;
      }
      if (res.status === 401 && !refreshed) { refreshed = true; await refresh(); continue; }
      if (res.status >= 500 && attempt < 6) { await sleep(2000 * attempt); continue; }
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (res.ok) return data;
      const detail = data?.error?.message || (typeof data === 'string' ? data : '') || res.statusText;
      if (res.status === 403) {
        throw new Error(`Spotify said no (403). You can only change playlists you own, and the developer app owner needs Premium. Details: ${detail}`);
      }
      throw new Error(`Spotify request failed (${res.status}). Details: ${detail}`);
    }
    throw new Error('Spotify kept saying "slow down". Try again in a few minutes.');
  }

  async function allPages(first) {
    const out = [];
    let next = first;
    while (next) {
      const page = await call('GET', next);
      for (const e of page?.items || []) if (e) out.push(e);
      next = page?.next || null;
    }
    return out;
  }

  // Your playlists (ones you own, plus collaborative ones).
  async function myPlaylists() {
    const me = await call('GET', '/me');
    const all = await allPages('/me/playlists?limit=50');
    return all
      .filter(p => p.owner?.id === me.id || p.collaborative)
      .map(p => ({
        id: p.id,
        name: p.name,
        count: p.items?.total ?? p.tracks?.total ?? null,
        image: p.images?.[p.images.length - 1]?.url || p.images?.[0]?.url || null,
      }));
  }

  // The playlist's songs in their current order, plus how many local files were skipped.
  async function playlistUris(id) {
    const entries = await allPages(`/playlists/${id}/items?limit=100&additional_types=track,episode`);
    const uris = [];
    let localCount = 0;
    for (const e of entries) {
      const song = e.item || e.track;
      if (e.is_local || !song || !song.uri || song.uri.startsWith('spotify:local:')) { localCount++; continue; }
      uris.push(song.uri);
    }
    return { uris, localCount };
  }

  // Your Liked Songs, newest first, plus how many local files were skipped.
  async function likedUris() {
    const entries = await allPages('/me/tracks?limit=50');
    const uris = [];
    let localCount = 0;
    for (const e of entries) {
      const song = e.item || e.track;
      if (e.is_local || !song || !song.uri || song.uri.startsWith('spotify:local:')) { localCount++; continue; }
      uris.push(song.uri);
    }
    return { uris: uniqueJoin([uris]), localCount };
  }

  // Replaces the whole playlist with uris, in that order.
  async function writeUris(id, uris, progress) {
    const parts = chunks(uris, 100);
    const path = `/playlists/${id}/items`;
    await call('PUT', path, { uris: parts[0] || [] });
    progress?.(Math.min(100, uris.length), uris.length);
    for (let i = 1; i < parts.length; i++) {
      await call('POST', path, { uris: parts[i] });
      progress?.(Math.min((i + 1) * 100, uris.length), uris.length);
    }
  }

  async function matches(id, expected) {
    return sameOrder((await playlistUris(id)).uris, expected);
  }

  // ---------------- backups (kept in this browser)

  function backups() { return readJson(KEY.backups, []); }

  function saveBackup(playlistId, name, uris) {
    const b = { id: randomString(9), playlistId, name, date: new Date().toISOString(), uris };
    let list = [b, ...backups()];
    for (;;) {
      try { writeJson(KEY.backups, list.slice(0, MAX_BACKUPS)); break; }
      catch (e) {
        // Storage full: drop the oldest backups, but never the one we just made.
        if (list.length <= 1) throw new Error('This phone has no room to save a backup, so nothing was changed.');
        list = list.slice(0, list.length - 1);
      }
    }
    return b;
  }

  function deleteBackup(id) { writeJson(KEY.backups, backups().filter(b => b.id !== id)); }

  function pending() { return readJson(KEY.pending, null); }
  function clearPending() { store.removeItem(KEY.pending); }

  // ---------------- the jobs

  // Step 1 of a shuffle: read it, so the screen can warn about local files.
  async function prepareShuffle(playlist) {
    const current = await playlistUris(playlist.id);
    return { playlist, uris: current.uris, localCount: current.localCount };
  }

  // Step 2: back up, write the new order, read it back to check.
  async function runShuffle(prep, progress) {
    const { playlist, uris } = prep;
    if (uris.length < 2) return { status: 'too-small', count: uris.length };
    const backup = saveBackup(playlist.id, playlist.name, uris);
    const order = shuffled(uris);
    writeJson(KEY.pending, { playlistId: playlist.id, name: playlist.name, backupId: backup.id, date: backup.date });
    await writeUris(playlist.id, order, progress);
    const ok = await matches(playlist.id, order);
    clearPending();
    return { status: ok ? 'done' : 'mismatch', count: order.length, backupId: backup.id };
  }

  async function merge(playlists, name, progress) {
    if (playlists.length < 2) throw new Error('Pick at least 2 playlists to merge.');
    const lists = [];
    let songTotal = 0, localTotal = 0;
    for (const p of playlists) {
      progress?.({ step: 'read', name: p.name });
      const r = await playlistUris(p.id);
      lists.push(r.uris);
      songTotal += r.uris.length;
      localTotal += r.localCount;
    }
    const all = uniqueJoin(lists);
    if (all.length === 0) throw new Error('Those playlists have no songs that can be copied.');
    const order = shuffled(all);
    const names = playlists.map(p => p.name.trim());
    const description = `Every song from ${names.join(' and ')}, in a true random order. Play with shuffle OFF.`;
    progress?.({ step: 'create', name });
    const created = await call('POST', '/me/playlists', { name, description, public: false });
    if (!created?.id) throw new Error('Spotify did not return the new playlist.');
    await writeUris(created.id, order, (done, total) => progress?.({ step: 'write', done, total }));
    progress?.({ step: 'check' });
    const ok = await matches(created.id, order);
    return { status: ok ? 'done' : 'mismatch', id: created.id, count: order.length, dupes: songTotal - all.length, localTotal };
  }

  // Liked Songs can't be reordered by any program, so this copies them into
  // one playlist of your own, "Liked Songs (True Shuffle)", in a random order.
  // The first run creates it; later runs re-copy (picking up new likes) and
  // reshuffle that same playlist, after backing it up. Liked Songs itself is
  // never changed.
  async function shuffleLiked(progress) {
    const askAgain = text => { const e = new Error(text); e.needsScope = true; return e; };
    if (!hasScope('user-library-read')) {
      throw askAgain('True Shuffle needs permission to read your Liked Songs. Tap "Sign in again" to give it (one time only).');
    }
    progress?.({ step: 'read' });
    let liked;
    try { liked = await likedUris(); }
    catch (e) {
      if (/\(403\)/.test(e.message)) throw askAgain('Spotify would not share your Liked Songs. Tap "Sign in again" to give True Shuffle permission.');
      throw e;
    }
    if (liked.uris.length === 0) throw new Error('Your Liked Songs has no songs that can be copied.');

    // Find our playlist from last time: by the saved id, or else by its name.
    progress?.({ step: 'find' });
    const mine = await myPlaylists();
    const savedId = store.getItem(KEY.liked);
    let target = mine.find(p => p.id === savedId) || mine.find(p => p.name === LIKED_NAME) || null;

    const order = shuffled(liked.uris);
    let created = false;
    let backupId = null;
    if (target) {
      const old = await playlistUris(target.id);
      if (old.uris.length) {
        const b = saveBackup(target.id, target.name, old.uris);
        backupId = b.id;
        writeJson(KEY.pending, { playlistId: target.id, name: target.name, backupId: b.id, date: b.date });
      }
    } else {
      progress?.({ step: 'create' });
      const made = await call('POST', '/me/playlists', {
        name: LIKED_NAME,
        description: 'A copy of my Liked Songs in a true random order. Play with shuffle OFF. Made by True Shuffle.',
        public: false,
      });
      if (!made?.id) throw new Error('Spotify did not return the new playlist.');
      target = { id: made.id, name: LIKED_NAME };
      created = true;
    }
    store.setItem(KEY.liked, target.id);
    await writeUris(target.id, order, (done, total) => progress?.({ step: 'write', done, total }));
    progress?.({ step: 'check' });
    const ok = await matches(target.id, order);
    clearPending();
    return { status: ok ? 'done' : 'mismatch', id: target.id, count: order.length, created, backupId, localCount: liked.localCount };
  }

  async function restore(backupId, progress) {
    const b = backups().find(x => x.id === backupId);
    if (!b) throw new Error('That backup is gone.');
    await writeUris(b.playlistId, b.uris, progress);
    const ok = await matches(b.playlistId, b.uris);
    const p = pending();
    if (p && p.playlistId === b.playlistId) clearPending();
    return { status: ok ? 'done' : 'mismatch', count: b.uris.length };
  }

  return {
    startSignIn, finishSignIn, isSignedIn, signOut, hasScope,
    call, myPlaylists, playlistUris, likedUris, writeUris,
    backups, deleteBackup, pending, clearPending,
    prepareShuffle, runShuffle, merge, shuffleLiked, restore,
  };
}
