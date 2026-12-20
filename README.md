# True Shuffle (phone version)

A small web page that puts your own Spotify playlists in a truly random order,
from your iPhone, with no PC involved. Add it to your home screen and it
works like an app.

- **Shuffle**: puts a playlist in a new random order (like shuffling a deck
  of cards once) and saves that order in Spotify. Play it with Spotify's
  shuffle **OFF**: every song plays once before any repeats.
- **Liked Songs** (top of the Shuffle tab): Spotify doesn't let any app
  reorder Liked Songs, so this copies all of them into one private playlist,
  "Liked Songs (True Shuffle)", in a random order. Tap it again any time to
  reshuffle that playlist and pick up new likes (the old order is backed up
  first). Liked Songs itself is never changed. The first time, it asks you to
  sign in again so Spotify lets it read your Liked Songs.
- **Merge**: combines 2 or more playlists into a NEW private playlist, with
  every song once (no doubles), in random order. The originals aren't changed.
- **Undo**: before every shuffle, the old order is saved on the phone. Tap
  Restore to put a playlist back.

It's the same idea as the PC version (`TrueShuffle.ps1`) and uses the same
Spotify developer app ("True Shuffle").

## How it works (in plain words)
- Everything runs inside the phone's web browser. There is no server and no
  password or secret in these files. The Client ID in `spotify.js` is
  public by design.
- Your Spotify sign-in is kept only on your phone (in the browser's storage
  for this page). "Sign out" erases it.
- Spotify only sends people back to addresses listed on the developer app.
  This page's address must be in the app's **Redirect URIs** list, exactly,
  including the `/` at the end.

## Files
- `index.html`, `style.css`, `app.js`: the screen
- `spotify.js`: talking to Spotify (sign-in, reading, shuffling, merging, backups)
- `manifest.webmanifest`, `icon-*.png`: make "Add to Home Screen" look like an app
- `tests/tests.html`: automatic tests against a pretend Spotify (open it through
  a local web server, and it should say "29 of 29 passed")
- `tests/demo.html`: the real screen wired to a pretend Spotify, for trying
  things safely

## Good to know
- It can only change playlists you own (or collaborative ones).
- Shuffling resets each song's "date added".
- Local files (songs added from a computer) can't be put back by any program.
  It asks before shuffling a playlist that has them.
- Keep the screen open until it says **Done**. If it gets interrupted, the page
  shows a "Put it back" button next time.
- Backups live on the phone only. Deleting the home-screen app (or clearing
  Safari's website data) deletes them.
