# Moj fitness

An English, offline-first gym log for entering one workout per calendar day after training. No account, analytics, backend, or sync. This repository does not deploy the app.

## Run and test locally

```sh
python3 -m http.server 8000
node --test tests/*.test.mjs
```

Open `http://localhost:8000/` in a browser. A service worker needs localhost or HTTPS. After the worker installs, reload once so it controls the tab before testing with the network disconnected. For an update, bump `CACHE` in `sw.js` whenever a cached app file changes; the update waits for old tabs to close so it cannot interrupt a draft.

The PR workflow also runs Chromium integration tests (Python + Playwright), including three mobile viewport sizes and a synthetic upgrade from the previously deployed v5 commit. Full Git history is needed for that upgrade test:
```sh
python -m pip install playwright
python -m playwright install chromium
python -m unittest discover -s tests -p 'test_browser.py' -v
```

## Workouts and backups

- Select an exercise on the Add exercise screen, then confirm its values in the separate editor. Sets, reps and weight are optional; previous values are informative only. Cancel leaves the draft unchanged. Remove an exercise only after confirmation. Favorites and custom exercises are managed separately in the catalog.
- Save a workout as a whole. Opening an existing date edits that entry. History supports confirmed deletion. Exercise names and notes are rendered as text.
- IndexedDB stores the workout log, custom exercises, and pins in this browser. A revision check prevents edits in a stale tab from overwriting newer data. If a write fails, an unsaved workout stays in the editor.
- Export JSON regularly. Restore validates a versioned backup, shows what it will replace, and requires confirmation. It replaces rather than merges the log. Removing browser data or changing host does not transfer the log. Backups can contain private data; do not commit them.
