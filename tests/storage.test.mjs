import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyData, emptyExercise, emptyWorkout, upsertWorkout} from '../model.mjs';
import {ConflictError, openDb, readSnapshot, writeSnapshot} from '../storage.mjs';

// A deterministic transaction adapter for revisions, completion and forced failures.
// Browser checks separately exercise real IndexedDB.
function memoryDb() {
  let value, tail = Promise.resolve(), failure = false, commits = 0;
  return {
    inspect: () => structuredClone(value),
    corrupt: next => { value = next; },
    failNext: () => { failure = true; },
    commits: () => commits,
    transaction(name, mode, options) {
      assert.equal(name, 'state');
      if (mode === 'readwrite') assert.equal(options.durability, 'strict');
      let completed, requested, intended, aborted = false;
      const done = new Promise(resolve => { completed = resolve; });
      const before = tail;
      tail = done;
      const tx = {
        abort() { aborted = true; },
        objectStore() { return {
          get(key) { assert.equal(key, 'snapshot'); return (requested = {}); },
          put(record, key) { assert.equal(key, 'snapshot'); intended = structuredClone(record); }
        }; }
      };
      void before.then(() => {
        try {
          requested.result = structuredClone(value);
          requested.onsuccess?.();
          if (failure && mode === 'readwrite') {
            failure = false;
            aborted = true;
            tx.error = new Error('synthetic quota error');
          }
          if (aborted) { tx.onabort(); return; }
          if (intended) { value = intended; commits++; }
          tx.oncomplete();
        } finally { completed(); }
      });
      return tx;
    }
  };
}
const workout = {...emptyWorkout('2024-02-29'), exercises: [emptyExercise('leg-press')]};
const data = upsertWorkout(emptyData(), workout);
test('read an empty log; successful write resolves only on commit', async () => {
  const db = memoryDb();
  assert.deepEqual(await readSnapshot(db), {revision: 0, data: emptyData()});
  assert.equal(db.commits(), 0);
  const promise = writeSnapshot(db, 0, data);
  assert.equal(db.commits(), 0);
  assert.deepEqual(await promise, {revision: 1, data});
  assert.equal(db.commits(), 1);
});
test('two clients using the same revision cannot overwrite one another', async () => {
  const db = memoryDb();
  const results = await Promise.allSettled([writeSnapshot(db, 0, data), writeSnapshot(db, 0, emptyData())]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].status, 'rejected');
  assert.ok(results[1].reason instanceof ConflictError);
  assert.deepEqual((await readSnapshot(db)).data, data);
});
test('aborted write/restore preserves the previous complete snapshot', async () => {
  const db = memoryDb();
  await writeSnapshot(db, 0, data);
  db.failNext();
  await assert.rejects(writeSnapshot(db, 1, emptyData()), /synthetic quota/);
  assert.deepEqual(await readSnapshot(db), {revision: 1, data});
  assert.equal(db.commits(), 1);
});
test('corrupt reads and unknown saved schema never write defaults', async () => {
  const db = memoryDb();
  const unreadable = {revision: 1, schemaVersion: 99, data};
  db.corrupt(unreadable);
  await assert.rejects(readSnapshot(db), /unsupported format/);
  await assert.rejects(writeSnapshot(db, 1, emptyData()), /unsupported format/);
  assert.deepEqual(db.inspect(), unreadable);
  await assert.rejects(openDb(null), /unavailable/);
});
