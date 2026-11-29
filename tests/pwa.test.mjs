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
test('worker installs the complete app shell, serves it offline, and preserves unrelated caches', async () => {
  const events = new Map(), cached = new Map();
  const deleted = [];
  const scope = 'https://example.test/moj-fitness/';
  const cache = {
    async addAll(requests) {
      for (const {url} of requests) {
        assert.ok(url.startsWith(scope));
        const body = await readFile(file(url.slice(scope.length)));
        cached.set(url, new Response(body));
      }
    },
    async match(url) { return cached.get(url); }
  };
  const self = {registration: {scope}, addEventListener: (event, handler) => events.set(event,handler)};
  const caches = {
    open: async () => cache,
    keys: async () => ['moj-fitness-shell-v1', 'moj-fitness-old', 'moj-balans-v1', 'moj-ritam-v1'],
    delete: async name => deleted.push(name)
  };
  runInNewContext(await readFile(file('sw.js'), 'utf8'), {
    self,caches,URL,Request,Response,fetch: async () => { throw new Error('synthetic offline'); }
  });
  const wait = name => new Promise(resolve => events.get(name)({waitUntil: resolve}));
  await wait('install');
  assert.equal(cached.size, 10);
  await wait('activate');
  assert.deepEqual(deleted, ['moj-fitness-old']);
  function request(path, mode = 'navigate', method = 'GET') {
    let response;
    events.get('fetch')({request: {url: 'https://example.test' + path, mode, method}, respondWith: result => { response = result; }});
    return response;
  }
  const html = await request('/moj-fitness/?source=home');
  assert.match(await html.text(), /<title>Moj fitness<\/title>/);
  assert.ok(await request('/moj-fitness/app.mjs', 'cors'));
  assert.equal(request('/moj-balans/'), undefined);
  assert.equal(request('/moj-fitness/index.html', 'navigate', 'POST'), undefined);
});
