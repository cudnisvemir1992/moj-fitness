import {APP, SCHEMA_VERSION, emptyData, validateData} from './model.mjs';

const STORE = 'state';
const KEY = 'snapshot';
export class ConflictError extends Error {
  constructor() { super('Saved data changed in another tab. Nothing was overwritten.'); }
}

export function openDb(factory = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    if (!factory) { reject(new Error('Local storage is unavailable.')); return; }
    const request = factory.open(APP, 1);
    let blocked = false;
    request.onupgradeneeded = event => {
      if (event.oldVersion === 0) request.result.createObjectStore(STORE);
    };
    request.onblocked = () => { blocked = true; reject(new Error('Close other Moj fitness tabs and try again.')); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}
function validSnapshot(value) {
  if (value === undefined) return {revision: 0, data: emptyData()};
  if (!value || value.schemaVersion !== SCHEMA_VERSION || !Number.isSafeInteger(value.revision) || value.revision < 1) {
    throw new Error('Saved data has an unsupported format.');
  }
  return {revision: value.revision, data: validateData(value.data)};
}
export function readSnapshot(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).get(KEY);
    tx.onabort = () => reject(tx.error || new Error('Local reading was interrupted.'));
    tx.oncomplete = () => {
      try { resolve(validSnapshot(request.result)); }
      catch (error) { reject(error); }
    };
  });
}
export function writeSnapshot(db, expectedRevision, intendedData) {
  return new Promise((resolve, reject) => {
    const data = validateData(intendedData);
    // Compare and put inside the same read/write lock; check again after any confirmation.
    const tx = db.transaction(STORE, 'readwrite', {durability: 'strict'});
    const store = tx.objectStore(STORE);
    const read = store.get(KEY);
    let next, problem;
    tx.onabort = () => reject(problem || tx.error || new Error('Local writing was interrupted.'));
    tx.oncomplete = () => resolve(next);
    read.onsuccess = () => {
      try {
        const current = validSnapshot(read.result);
        if (current.revision !== expectedRevision) throw new ConflictError();
        if (current.revision >= Number.MAX_SAFE_INTEGER) throw new Error('The local revision limit was reached.');
        next = {revision: current.revision + 1, data};
        store.put({...next, schemaVersion: SCHEMA_VERSION}, KEY);
      } catch (error) {
        problem = error;
        tx.abort();
      }
    };
  });
}
