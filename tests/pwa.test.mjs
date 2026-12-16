import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {exerciseReference, offlineGuides} from '../guides.mjs';
import {BUILT_INS} from '../model.mjs';

const file = name => new URL('../' + name, import.meta.url);
test('manifest offers separate valid local PNG asset sets and a relative app scope', async () => {
  const manifest = JSON.parse(await readFile(file('manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.scope, './');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.icons.length, 4);
  for (const purpose of ['any', 'maskable']) {
    assert.deepEqual(manifest.icons.filter(icon => icon.purpose === purpose).map(icon => icon.sizes), ['192x192','512x512']);
  }
  for (const icon of manifest.icons) {
    const png = await readFile(file(icon.src));
    assert.equal(png.subarray(12, 16).toString(), 'IHDR');
    assert.equal(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20), icon.sizes);
  }
});
test('worker refreshes the app shell, serves it offline, and preserves unrelated caches and IndexedDB', async () => {
  const events = new Map(), cached = new Map(), opened = [];
  const deleted = [];
  const scope = 'https://example.test/moj-fitness/';
  const cache = {
    async addAll(requests) {
      for (const {url, cache: cacheMode} of requests) {
        assert.ok(url.startsWith(scope));
        assert.equal(cacheMode, 'reload');
        const body = await readFile(file(url.slice(scope.length)));
        cached.set(url, new Response(body));
      }
    },
    async match(url) { return cached.get(url); }
  };
  const self = {registration: {scope}, addEventListener: (event, handler) => events.set(event,handler)};
  const caches = {
    open: async name => { opened.push(name); return cache; },
    keys: async () => ['moj-fitness-shell-v1', 'moj-fitness-shell-v2', 'moj-fitness-shell-v3', 'moj-fitness-shell-v4', 'moj-fitness-shell-v5', 'moj-fitness-shell-v6', 'moj-fitness-shell-v7', 'moj-fitness-shell-v7.1', 'moj-fitness-shell-v7.2', 'moj-fitness-shell-v8', 'moj-fitness-shell-v8-guide', 'moj-fitness-shell-v8-catalog-guides', 'moj-fitness-shell-v8-add-guide', 'moj-fitness-old', 'moj-balans-v1', 'moj-ritam-v1'],
    delete: async name => deleted.push(name)
  };
  const context = {self,caches,URL,Request,Response,fetch: async () => { throw new Error('synthetic offline'); }};
  for (const target of [self, context]) {
    Object.defineProperty(target, 'indexedDB', {get: () => assert.fail('Service worker must not access IndexedDB')});
  }
  runInNewContext(await readFile(file('sw.js'), 'utf8'), context);
  const wait = name => new Promise(resolve => events.get(name)({waitUntil: resolve}));
  await wait('install');
  assert.equal(cached.size, 25);
  await wait('activate');
  assert.deepEqual(deleted, ['moj-fitness-shell-v1', 'moj-fitness-shell-v2', 'moj-fitness-shell-v3', 'moj-fitness-shell-v4', 'moj-fitness-shell-v5', 'moj-fitness-shell-v6', 'moj-fitness-shell-v7', 'moj-fitness-shell-v7.1', 'moj-fitness-shell-v7.2', 'moj-fitness-shell-v8', 'moj-fitness-shell-v8-guide', 'moj-fitness-shell-v8-catalog-guides', 'moj-fitness-old']);
  function request(path, mode = 'navigate', method = 'GET') {
    let response;
    events.get('fetch')({request: {url: 'https://example.test' + path, mode, method}, respondWith: result => { response = result; }});
    return response;
  }
  const html = await request('/moj-fitness/?source=home');
  assert.match(await html.text(), /<title>Moj fitness<\/title>/);
  assert.ok(await request('/moj-fitness/app.mjs', 'cors'));
  const css = await request('/moj-fitness/styles.css', 'cors');
  assert.equal(await css.text(), await readFile(file('styles.css'), 'utf8'));
  const offlineManifest = await request('/moj-fitness/manifest.webmanifest', 'cors');
  const {icons} = await offlineManifest.json();
  assert.equal(icons.length, 4);
  for (const {src} of icons) {
    const icon = await request('/moj-fitness/' + src, 'cors');
    assert.deepEqual(Buffer.from(await icon.arrayBuffer()), await readFile(file(src)));
  }
  assert.deepEqual(new Set(opened), new Set(['moj-fitness-shell-v8-add-guide']));
  assert.equal(request('/moj-balans/'), undefined);
  assert.equal(request('/moj-fitness/index.html', 'navigate', 'POST'), undefined);
});

test('all built-in exercises have one guide and custom references stay independent', () => {
  const sources = new Map(BUILT_INS.map(exercise => [exercise.id, exerciseReference(exercise)]));
  const offline = [...sources].filter(([, reference]) => reference?.kind === 'offline');
  assert.deepEqual(offline.map(([id]) => id).sort(), [
    'cable-triceps-pushdown', 'dumbbell-shoulder-press', 'hammer-curl', 'leg-press', 'pec-deck', 'reverse-pec-deck'
  ]);
  assert.equal(offlineGuides.length, 7);
  const external = [...sources.values()].filter(reference => reference?.kind === 'external');
  assert.equal(external.length, 31);
  assert.equal(new Set(external.map(reference => reference.url)).size, 31);
  for (const {url} of external) {
    const target = new URL(url);
    assert.equal(target.protocol, 'https:');
    assert.equal(target.search, '');
    assert.ok(!target.username && !target.password);
  }
  assert.equal(sources.get('calf-raise').url, 'https://exercise-dataset.com/exercise/bodyweight-calf-raise/');
  assert.equal(sources.get('back-extension').url, 'https://exercise-dataset.com/exercise/machine-back-extension/');
  assert.equal(new URL(sources.get('treadmill').url).hash, '#page=23');

  const custom = {id:'custom-00000000-0000-4000-8000-000000000001', name:'Calf Raise'};
  assert.equal(exerciseReference(custom), undefined);
  const reference = {kind:'external', url:'https://example.test/guide'};
  assert.equal(exerciseReference({...custom, reference}), reference);
});
