'use strict';
// The classification lists exist twice: in html/rules.js and in radar-stats'
// stats-service.py. A list changed on one side only makes the map and the
// statistics disagree. Expects easyradar-stats next to this repository, or
// STATS_SERVICE pointing at stats-service.py.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const statsPath = process.env.STATS_SERVICE ||
  path.join(__dirname, '..', '..', 'easyradar-stats', 'stats-service.py');
const js = fs.readFileSync(path.join(__dirname, '..', 'html', 'rules.js'), 'utf8');

function list(src, name) {
  const m = src.match(new RegExp(`^(?:const )?${name} = \\[([\\s\\S]*?)\\]`, 'm'));
  assert.ok(m, `${name} not found`);
  return [...m[1].matchAll(/'([^']*)'/g)].map(x => x[1]).sort();
}

for (const [jsName, pyName] of [
  ['EINSATZ_CALLSIGN_PREFIXES', 'EINSATZ_CALLSIGN_PREFIXES'],
  ['MIL_CALLSIGN_PREFIXES', 'MIL_CALLSIGN_PREFIXES'],
  ['MIL_TYPES', 'MIL_TYPES'],
  ['BIZ_TYPES', 'BUSINESS_TYPES'],
]) {
  test(`${jsName} is the same in frontend and stats service`, () => {
    assert.deepStrictEqual(list(js, jsName), list(fs.readFileSync(statsPath, 'utf8'), pyName));
  });
}
