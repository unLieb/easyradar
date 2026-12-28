'use strict';
// Consistency checks across the static files - the mistakes that would only show
// up in the browser after a deploy.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = path.join(__dirname, '..', 'html');
const read = f => fs.readFileSync(path.join(html, f), 'utf8');
const index = read('index.html');
const version = read('app.js').match(/const APP_VERSION = '([^']+)';/)[1];

test('scripts parse', () => {
  for (const f of ['app.js', 'rules.js', 'sw.js', 'countries.js', 'tar1090-shapes.js']) {
    assert.doesNotThrow(() => new vm.Script(read(f), { filename: f }), f);
  }
});

test('every local file referenced by index.html exists', () => {
  const refs = [...index.matchAll(/(?:src|href)="([^"#?:]+\.(?:js|css|png|json))(?:\?[^"]*)?"/g)].map(m => m[1]);
  assert.ok(refs.includes('app.js'));
  for (const ref of refs) {
    if (ref.replace(/^\//, '') === 'site-config.js') continue; // per installation, not in the repo
    assert.ok(fs.existsSync(path.join(html, ref)), ref);
  }
});

test('cache-busting versions match APP_VERSION', () => {
  for (const f of ['style.css', 'rules.js', 'app.js']) {
    assert.ok(index.includes(`"${f}?v=${version}"`), `${f} must be referenced with ?v=${version}`);
  }
});

test('both changelogs start with APP_VERSION', () => {
  for (const f of ['CHANGELOG.md', 'CHANGELOG.en.md']) {
    assert.strictEqual(read(f).match(/^## (\S+)/m)[1], version, f);
  }
});

test('third-party files are pinned and integrity-checked', () => {
  const tags = index.match(/<(?:script|link)[^>]+unpkg\.com[^>]*>/g);
  assert.ok(tags && tags.length >= 5);
  for (const tag of tags) {
    assert.match(tag, /@\d+\.\d+\.\d+\//, tag);
    assert.match(tag, /integrity="sha384-[A-Za-z0-9+/=]+"/, tag);
    assert.match(tag, /crossorigin="anonymous"/, tag);
  }
});

test('nginx does not forward cookies or login headers to third parties', () => {
  const conf = fs.readFileSync(path.join(__dirname, '..', 'nginx.conf'), 'utf8');
  for (const location of ['/external/', '/geocode/']) {
    const block = conf.split(`location ${location} {`)[1].split(/\r?\n    }/)[0];
    for (const header of ['Cookie', 'Authorization', 'X-Forwarded-User', 'X-Forwarded-Email']) {
      assert.ok(block.includes(`proxy_set_header ${header} "";`), `${location} ${header}`);
    }
  }
});

test('German and English translations have the same keys', () => {
  const keys = (obj, prefix = '') => Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [prefix + k]);
  assert.deepStrictEqual(
    keys(JSON.parse(read('locales/de.json'))).sort(),
    keys(JSON.parse(read('locales/en.json'))).sort());
});
