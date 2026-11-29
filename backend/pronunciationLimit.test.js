const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPronunciationLimit } = require('./pronunciationLimit');

test('permite 12 evaluări pe minut și reia după fereastră', () => {
  let time = 1_000_000;
  const allow = createPronunciationLimit({ now: () => time });
  for (let i = 0; i < 12; i += 1) assert.equal(allow('u1'), true);
  assert.equal(allow('u1'), false);
  assert.equal(allow('u2'), true);
  time += 60_001;
  assert.equal(allow('u1'), true);
});

test('limitează la 300 pe zi', () => {
  let time = 1_000_000;
  const allow = createPronunciationLimit({ now: () => time });
  for (let i = 0; i < 300; i += 1) { assert.equal(allow('u1'), true); time += 6_000; }
  assert.equal(allow('u1'), false);
  time += 24 * 60 * 60 * 1000;
  assert.equal(allow('u1'), true);
});

test('conturile de test nu sunt limitate', () => {
  const allow = createPronunciationLimit({ now: () => 1 });
  for (let i = 0; i < 50; i += 1) assert.equal(allow('u1', true), true);
});
