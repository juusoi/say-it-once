// Guards the application version string: the format asserted here is the one
// README.md documents and the page footer shows.
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert');

const { APP_VERSION } = require('../js/version.js');

test('APP_VERSION is a semantic version', () => {
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/, 'expected MAJOR.MINOR.PATCH');
});

test('APP_VERSION has no leading zeroes', () => {
  for(const part of APP_VERSION.split('.')){
    assert.equal(String(Number(part)), part, `"${part}" has a leading zero`);
  }
});

test('version documented in README.md and TESTING.md matches APP_VERSION line and is not ahead', () => {
  const root = path.join(__dirname, '..');
  const [appMajor, appMinor, appPatch] = APP_VERSION.split('.').map(Number);
  for(const doc of ['README.md', 'TESTING.md']){
    const text = fs.readFileSync(path.join(root, doc), 'utf8');
    const matches = [...text.matchAll(/Versio (\d+\.\d+\.\d+)/g)];
    assert.ok(matches.length > 0, `expected "Versio X.Y.Z" in ${doc}`);
    for(const match of matches){
      const [docMajor, docMinor, docPatch] = match[1].split('.').map(Number);
      assert.equal(docMajor, appMajor, `${doc} lists major ${docMajor} but APP_VERSION is ${APP_VERSION}`);
      assert.equal(docMinor, appMinor, `${doc} lists minor ${docMinor} but APP_VERSION is ${APP_VERSION}`);
      assert.ok(docPatch <= appPatch, `${doc} lists ${match[1]} ahead of APP_VERSION ${APP_VERSION}`);
    }
  }
});
