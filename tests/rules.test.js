'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'html', 'rules.js'), 'utf8');
const { classifyAircraft, isRareAircraft, radarRangeFromOutline } =
  vm.runInNewContext(src + '\n;({ classifyAircraft, isRareAircraft, radarRangeFromOutline })');

const cls = a => classifyAircraft(a);

test('police and rescue callsigns count as einsatz', () => {
  for (const flight of ['POLI03', 'POL1', 'POL2', 'POLICE4', 'BPO441', 'CHX31', 'RESQ63', 'NHC01']) {
    assert.strictEqual(cls({ flight, t: 'EC35', category: 'A7' }), 'einsatz', flight);
  }
});

test('callsign is trimmed and case-insensitive', () => {
  assert.strictEqual(cls({ flight: ' chx31  ' }), 'einsatz');
});

test('airline callsigns starting with POL stay airliners', () => {
  assert.strictEqual(cls({ flight: 'POLLOT1', t: 'B738', category: 'A3' }), 'airliner');
  assert.strictEqual(cls({ flight: 'DLH4AB', t: 'A320', category: 'A3' }), 'airliner');
});

test('einsatz wins over the military database flag', () => {
  assert.strictEqual(cls({ flight: 'RESQ63', dbFlags: 1 }), 'einsatz');
});

test('military by database flag, navy callsign or type', () => {
  assert.strictEqual(cls({ dbFlags: 1, t: 'A320' }), 'militaer');
  assert.strictEqual(cls({ flight: 'GNY12', t: 'EC35', category: 'A7' }), 'militaer');
  assert.strictEqual(cls({ t: 'C17' }), 'militaer');
});

test('a Cessna 172 is not a C-17', () => {
  assert.strictEqual(cls({ t: 'C172', category: 'A1' }), 'propeller');
});

test('rotorcraft category', () => {
  assert.strictEqual(cls({ flight: 'DHXFA', t: 'EC45', category: 'A7' }), 'helikopter');
});

test('rare aircraft', () => {
  assert.strictEqual(isRareAircraft({ t: 'A388' }), true);
  assert.strictEqual(isRareAircraft({ flight: 'NASA941' }), true);
  assert.strictEqual(isRareAircraft({ t: 'A320' }), false);
});

test('radar range follows the range outline', () => {
  assert.strictEqual(radarRangeFromOutline({ 0: 182.5, 5: 60 }, 150), 210);
  assert.strictEqual(radarRangeFromOutline({ 0: 2 }, 150), 20);
});

test('radar range keeps the fallback without data', () => {
  assert.strictEqual(radarRangeFromOutline({}, 150), 150);
  assert.strictEqual(radarRangeFromOutline(undefined, 150), 150);
});
