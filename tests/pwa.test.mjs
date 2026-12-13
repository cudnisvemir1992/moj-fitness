import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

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
    keys: async () => ['moj-fitness-shell-v1', 'moj-fitness-shell-v2', 'moj-fitness-shell-v3', 'moj-fitness-shell-v4', 'moj-fitness-shell-v5', 'moj-fitness-shell-v6', 'moj-fitness-shell-v7', 'moj-fitness-shell-v7.1', 'moj-fitness-shell-v7.2', 'moj-fitness-shell-v8', 'moj-fitness-shell-v8-guide', 'moj-fitness-old', 'moj-balans-v1', 'moj-ritam-v1'],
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
  assert.deepEqual(deleted, ['moj-fitness-shell-v1', 'moj-fitness-shell-v2', 'moj-fitness-shell-v3', 'moj-fitness-shell-v4', 'moj-fitness-shell-v5', 'moj-fitness-shell-v6', 'moj-fitness-shell-v7', 'moj-fitness-shell-v7.1', 'moj-fitness-shell-v7.2', 'moj-fitness-shell-v8', 'moj-fitness-old']);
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
  assert.deepEqual(new Set(opened), new Set(['moj-fitness-shell-v8-guide']));
  assert.equal(request('/moj-balans/'), undefined);
  assert.equal(request('/moj-fitness/index.html', 'navigate', 'POST'), undefined);
});
