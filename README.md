# Moj fitness

An English, offline-first gym log for entering one workout per calendar day after training. No account, analytics, backend, or sync. This repository does not deploy the app.

## Run and test locally

```sh
python3 -m http.server 8000
node --test tests/*.test.mjs
```

Open `http://localhost:8000/` in a browser. A service worker needs localhost or HTTPS. After the worker installs, reload once so it controls the tab before testing with the network disconnected. For an update, bump `CACHE` in `sw.js` whenever a cached app file changes; the update waits for old tabs to close so it cannot interrupt a draft.

The PR workflow also runs Chromium integration tests (Python + Playwright), including three mobile viewport sizes and synthetic upgrades from the previously deployed v5, v6, v7, v7.1 and v7.2 commits. Full Git history is needed for those upgrade tests:
```sh
python -m pip install playwright
python -m playwright install chromium
python -m unittest discover -s tests -p 'test_browser.py' -v
```

## Workouts and backups

- Select an exercise on the Add exercise screen using Favorites or All exercises grouped by category. Search matches the entire library in either mode. Select, tap Add to workout, then confirm its values in the separate editor. Sets, reps and weight are optional; previous values are informative only. Cancel leaves the draft unchanged. Remove an exercise only after confirmation. Favorites are managed in the catalog; the same custom exercise form is available from the catalog and Add exercise. Creating a custom exercise never adds it to the workout.
- Save a workout as a whole. Opening an existing date edits that entry. History offers Edit workout; permanent deletion is available only when editing an existing saved workout and always requires confirmation. Exercise names and notes are rendered as text.
- IndexedDB stores the workout log, custom exercises, and pins in this browser. A revision check prevents edits in a stale tab from overwriting newer data. If a write fails, an unsaved workout stays in the editor.
- Glutes has two built-in exercises: Cable Glute Kickback and Frog Pumps. Existing exercises are not moved or renamed. In Exercise catalog, Manage custom exercise can change the category or reference, or delete an unused custom exercise with confirmation. Names must remain unique within each category; deletion is blocked for history and current draft references. A permitted deletion removes the favorite in the same transaction. Earlier JSON backups are accepted. App versions from before the Glutes category cannot read records that use its new category or built-ins.
- Export JSON regularly. Restore validates a versioned backup, shows what it will replace, and requires confirmation. It replaces rather than merges the log. Removing browser data or changing host does not transfer the log. Backups can contain private data; do not commit them.

## Exercise Guide

Every built-in exercise has a Guide in Exercise catalog. Local guides show starting and finishing illustrations. External guides show a link when online and a connection message when offline. The app opens the external source only when you tap its link.
[Exercise data by RepDB (repdb.co)](https://repdb.co) · [Free Tier License v1.0](https://github.com/RepDB/exercise-dataset/blob/main/LICENSE-DATA.md).
The 14 original 512 × 512 WebP files come from `https://exercise-dataset.com/images/flat/<filename>`.
File names and SHA-256 checksums are listed in [the asset manifest](guides/repdb/SHA256SUMS).
The bodyweight Hip Thrust reference opens the external Muscle & Strength page on request.

Under Manage custom exercise, attach or remove an offline guide or HTTPS link. References are kept with the existing exercise ID and included in local backups. IndexedDB stays at version 1. Reading a v1 log leaves it untouched. The first saved reference or restored v2 backup promotes the snapshot and subsequent exports to format v2, including after the last reference is removed. Original v8 cannot open a v2 snapshot or backup. When rolling back, use a build with a v2 reader to retain all later workouts and references.
