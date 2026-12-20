// True Shuffle — the screen. The Spotify logic lives in spotify.js.
import { createClient, LIKED_NAME } from './spotify.js';

// The address Spotify sends you back to: this page's folder, e.g.
// https://yourname.github.io/true-shuffle/  (must match the developer app exactly).
const redirectUri = new URL('./', location.href).href;

const env = window.TS_TEST_ENV || {
  fetch: (...a) => fetch(...a),
  storage: localStorage,
  redirectUri,
  navigate: url => { location.href = url; },
};
env.redirectUri ||= redirectUri;
env.onWait = secs => setBusy(`Spotify asked us to slow down. Waiting ${secs} seconds…`);
const sp = createClient(env);

const app = document.getElementById('app');
const busy = document.getElementById('busy');
const busyText = document.getElementById('busy-text');
const signoutBtn = document.getElementById('signout');

let tab = 'shuffle';
let playlists = null;
let message = null;           // { kind, text, link, actions }
let mergePicked = new Set();
let mergeName = '';
let mergeNameEdited = false;

// ------------------------------------------------------------ tiny helpers

function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else if (k in n && typeof v !== 'string') n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) n.append(c);
  return n;
}

const songs = n => (n == null ? '' : `${n} song${n === 1 ? '' : 's'}`);
const openLink = id => `https://open.spotify.com/playlist/${id}`;

let wakeLock = null;
function setBusy(text) {
  busyText.textContent = text;
  if (busy.hidden) {
    busy.hidden = false;
    navigator.wakeLock?.request('screen').then(l => { wakeLock = l; }).catch(() => {});
  }
}
function clearBusy() {
  busy.hidden = true;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

async function job(fn) {
  message = null;
  try { await fn(); }
  catch (e) {
    message = { kind: 'bad', text: e.message || String(e), signInAgain: !!e.needsScope };
    if (e.signIn) playlists = null;
  }
  finally { clearBusy(); render(); window.scrollTo(0, 0); }
}

// ------------------------------------------------------------ actions

async function loadPlaylists() {
  setBusy('Getting your playlists…');
  playlists = await sp.myPlaylists();
}

async function doShuffle(p) {
  await job(async () => {
    setBusy(`Reading “${p.name}”…`);
    const prep = await sp.prepareShuffle(p);
    if (prep.uris.length < 2) {
      message = { kind: 'warn', text: `“${p.name}” has fewer than 2 songs, so there is nothing to shuffle.` };
      return;
    }
    if (prep.localCount > 0) {
      clearBusy();
      const ok = confirm(
        `“${p.name}” has ${prep.localCount} local file(s) (songs stored on a device, not on Spotify).\n\n` +
        'Spotify does not let programs put those back, so shuffling would REMOVE them from the playlist.\n\n' +
        'Shuffle anyway and remove them?');
      if (!ok) { message = { kind: 'warn', text: `Skipped. “${p.name}” was not changed.` }; return; }
    }
    const total = prep.uris.length;
    setBusy(`Saving the new order of ${total} songs…`);
    const r = await sp.runShuffle(prep, (done, all) => setBusy(`Saving the new order… ${done} of ${all}`));
    p.count = r.count;
    message = r.status === 'done'
      ? { kind: 'good', text: `Done! “${p.name}” is now in a fresh random order. Open it in Spotify, turn shuffle OFF, and press play.`, link: openLink(p.id) }
      : { kind: 'warn', text: `Saved, but the check afterwards did not match exactly. Open the playlist to look, and use Undo if anything is missing.`, link: openLink(p.id) };
  });
}

async function doShuffleLiked() {
  await job(async () => {
    const r = await sp.shuffleLiked(s => {
      if (s.step === 'read') setBusy('Reading your Liked Songs…');
      else if (s.step === 'find') setBusy('Looking for your shuffled copy…');
      else if (s.step === 'create') setBusy(`Creating “${LIKED_NAME}”…`);
      else if (s.step === 'write') setBusy(`Adding songs in a random order… ${s.done} of ${s.total}`);
      else if (s.step === 'check') setBusy('Checking the result…');
    });
    const local = r.localCount > 0 ? ` ${r.localCount} local file(s) can't be copied and were left out.` : '';
    const what = r.created
      ? `Made “${LIKED_NAME}”, a private playlist with all ${r.count} of your Liked Songs in a true random order.`
      : `“${LIKED_NAME}” now has all ${r.count} of your Liked Songs (new likes included) in a fresh random order.`;
    message = r.status === 'done'
      ? { kind: 'good', text: `Done! ${what}${local} Your Liked Songs were not changed. Play the copy with shuffle OFF.`, link: openLink(r.id) }
      : { kind: 'warn', text: `Saved “${LIKED_NAME}”, but the check afterwards did not match exactly. Please look at the playlist.`, link: openLink(r.id) };
    await loadPlaylists();
  });
}

async function doMerge() {
  const picked = playlists.filter(p => mergePicked.has(p.id));
  const name = mergeName.trim() || suggestedName(picked);
  await job(async () => {
    const r = await sp.merge(picked, name, s => {
      if (s.step === 'read') setBusy(`Reading “${s.name}”…`);
      else if (s.step === 'create') setBusy(`Creating “${s.name}”…`);
      else if (s.step === 'write') setBusy(`Adding songs in a random order… ${s.done} of ${s.total}`);
      else if (s.step === 'check') setBusy('Checking the result…');
    });
    const extra = [];
    if (r.dupes > 0) extra.push(`${r.dupes} song(s) were in more than one playlist, so they're in once.`);
    if (r.localTotal > 0) extra.push(`${r.localTotal} local file(s) can't be copied and were left out.`);
    message = r.status === 'done'
      ? { kind: 'good', text: `Done! “${name}” has all ${r.count} songs in a true random order. ${extra.join(' ')} Your original playlists were not changed. Play it with shuffle OFF.`, link: openLink(r.id) }
      : { kind: 'warn', text: `Created “${name}”, but the check afterwards did not match exactly. Please look at the playlist.`, link: openLink(r.id) };
    mergePicked = new Set(); mergeName = ''; mergeNameEdited = false;
    tab = 'shuffle';
    await loadPlaylists();
  });
}

async function doRestore(b) {
  if (!confirm(`Put “${b.name}” back to the order from ${when(b.date)} (${songs(b.uris.length)})?`)) return;
  await job(async () => {
    setBusy(`Putting “${b.name}” back…`);
    const r = await sp.restore(b.id, (done, all) => setBusy(`Putting it back… ${done} of ${all}`));
    message = r.status === 'done'
      ? { kind: 'good', text: `Restored. “${b.name}” is back to its earlier order.`, link: openLink(b.playlistId) }
      : { kind: 'warn', text: 'Restored, but the check afterwards did not match exactly. Please look at the playlist.', link: openLink(b.playlistId) };
    if (playlists) await loadPlaylists();
  });
}

function suggestedName(picked) {
  return picked.length ? `${picked.map(p => p.name.trim()).join(' + ')} (True Shuffle)` : '';
}

function when(iso) {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// ------------------------------------------------------------ screens

function messageBox() {
  if (!message) return null;
  return el('div', { class: `notice ${message.kind}`, role: 'status' },
    el('p', {}, message.text),
    el('div', { class: 'actions' },
      message.signInAgain && el('button', { class: 'primary', onclick: () => sp.startSignIn() }, 'Sign in again'),
      message.link && el('a', { class: 'button primary', href: message.link, target: '_blank', rel: 'noopener' }, 'Open in Spotify'),
      el('button', { class: 'secondary', onclick: () => { message = null; render(); } }, 'OK')));
}

function pendingBox() {
  const p = sp.pending();
  if (!p) return null;
  const b = sp.backups().find(x => x.id === p.backupId);
  return el('div', { class: 'notice bad' },
    el('p', {}, `The last shuffle of “${p.name}” did not finish, so the playlist may be missing songs.`),
    el('div', { class: 'actions' },
      b && el('button', { class: 'primary', onclick: () => doRestore(b) }, 'Put it back'),
      el('button', { class: 'secondary', onclick: () => { sp.clearPending(); render(); } }, 'It looks fine')));
}

function signedOutScreen() {
  return el('div', { class: 'hero' },
    el('img', { src: 'icon-180.png', alt: '' }),
    el('h2', {}, 'A real shuffle for your playlists'),
    el('p', { class: 'muted' }, 'True Shuffle puts a playlist in a truly random order, once, and saves that order in Spotify. Then you play it with Spotify’s shuffle OFF, and every song plays once before any repeats.'),
    messageBox(),
    el('button', { class: 'primary wide', onclick: () => sp.startSignIn() }, 'Sign in with Spotify'),
    el('p', { class: 'muted small' }, 'Your sign-in stays on this phone only.'));
}

function tabs() {
  const t = (id, label) => el('button', {
    role: 'tab', 'aria-selected': String(tab === id),
    onclick: () => { tab = id; message = null; render(); },
  }, label);
  return el('div', { class: 'tabs', role: 'tablist' }, t('shuffle', 'Shuffle'), t('merge', 'Merge'), t('undo', 'Undo'));
}

function cover(p) {
  return p.image ? el('img', { src: p.image, alt: '', loading: 'lazy' }) : el('div', { class: 'noimg' });
}

function likedRow() {
  return [
    el('ul', { class: 'list' },
      el('li', { class: 'row liked' },
        el('div', { class: 'heart', 'aria-hidden': 'true' }, '♥'),
        el('div', { class: 'info' },
          el('div', { class: 'name' }, 'Liked Songs'),
          el('div', { class: 'sub' }, `Shuffled into “${LIKED_NAME}”`)),
        el('button', { class: 'primary', onclick: doShuffleLiked }, 'Shuffle'))),
    el('p', { class: 'muted small' }, 'Spotify doesn’t let any app reorder Liked Songs, so this copies them into one playlist of yours in a random order. Tap again any time to reshuffle it and add new likes.'),
  ];
}

function shuffleTab() {
  if (!playlists.length) return [...likedRow(), el('p', { class: 'muted' }, 'No playlists found that you own. True Shuffle can only reorder your own playlists.')];
  return [
    ...likedRow(),
    el('h2', {}, 'Your playlists'),
    el('p', { class: 'muted small' }, 'Tap Shuffle to put a playlist in a new random order. A backup of the old order is kept on this phone (see Undo).'),
    el('ul', { class: 'list' }, playlists.map(p =>
      el('li', { class: 'row' },
        cover(p),
        el('div', { class: 'info' }, el('div', { class: 'name' }, p.name), el('div', { class: 'sub' }, songs(p.count))),
        el('button', { class: 'primary', onclick: () => doShuffle(p) }, 'Shuffle')))),
  ];
}

function mergeTab() {
  const picked = playlists.filter(p => mergePicked.has(p.id));
  if (!mergeNameEdited) mergeName = suggestedName(picked);
  const nameInput = el('input', {
    type: 'text', value: mergeName, placeholder: 'Pick playlists first', autocomplete: 'off',
    oninput: e => { mergeName = e.target.value; mergeNameEdited = true; },
  });
  return [
    el('p', { class: 'muted small' }, 'Pick 2 or more playlists. True Shuffle makes a NEW private playlist with every song once (no doubles), in a random order. Your original playlists are not changed.'),
    el('ul', { class: 'list' }, playlists.map(p =>
      el('li', {},
        el('label', { class: 'row' },
          el('input', {
            type: 'checkbox', checked: mergePicked.has(p.id),
            onchange: e => { e.target.checked ? mergePicked.add(p.id) : mergePicked.delete(p.id); render(); },
          }),
          cover(p),
          el('div', { class: 'info' }, el('div', { class: 'name' }, p.name), el('div', { class: 'sub' }, songs(p.count))))))),
    el('div', { class: 'stickybar' },
      el('label', { class: 'field' }, el('span', {}, 'Name for the new playlist'), nameInput),
      el('button', { class: 'primary wide', disabled: picked.length < 2, onclick: doMerge },
        picked.length < 2 ? 'Pick at least 2 playlists' : `Merge ${picked.length} playlists`)),
  ];
}

function undoTab() {
  const list = sp.backups();
  if (!list.length) return el('p', { class: 'muted' }, 'No backups yet. Every time you shuffle, the old order is saved here first.');
  return [
    el('p', { class: 'muted small' }, 'Before every shuffle, the old order is saved on this phone. Tap Restore to put a playlist back.'),
    el('ul', { class: 'list' }, list.map(b =>
      el('li', { class: 'row' },
        el('div', { class: 'info' }, el('div', { class: 'name' }, b.name), el('div', { class: 'sub' }, `${when(b.date)} · ${songs(b.uris.length)}`)),
        el('button', { class: 'secondary', onclick: () => doRestore(b) }, 'Restore'),
        el('button', { class: 'danger', 'aria-label': `Delete backup of ${b.name}`, onclick: () => {
          if (confirm(`Delete this backup of “${b.name}”?`)) { sp.deleteBackup(b.id); render(); }
        } }, '✕')))),
  ];
}

function render() {
  const signedIn = sp.isSignedIn();
  signoutBtn.hidden = !signedIn;
  app.replaceChildren();
  if (!signedIn) { app.append(signedOutScreen()); return; }
  if (!playlists) {
    app.append(messageBox() || '', el('button', { class: 'primary wide', onclick: () => job(loadPlaylists) }, 'Load my playlists'));
    return;
  }
  const body = tab === 'merge' ? mergeTab() : tab === 'undo' ? undoTab() : shuffleTab();
  app.append(...[pendingBox(), tabs(), messageBox(), body].flat().filter(Boolean));
}

signoutBtn.addEventListener('click', () => {
  if (!confirm('Sign out of Spotify on this phone? (Your backups stay.)')) return;
  sp.signOut(); playlists = null; message = null; render();
});

// ------------------------------------------------------------ start

(async () => {
  try {
    if (await sp.finishSignIn(location.search)) {
      // Clean ?code=... out of the address so a reload doesn't reuse it.
      history.replaceState(null, '', redirectUri);
    }
  } catch (e) {
    history.replaceState(null, '', redirectUri);
    message = { kind: 'bad', text: e.message };
  }
  if (sp.isSignedIn()) await job(loadPlaylists);
  else render();
})();
