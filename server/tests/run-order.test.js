'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { orderByIds, insertMissingProducers, compareCaseNumber } = require('../engine/run-order');

const token = { id: 'token', seq: 90, title: 'Guest token', endpoint: '/oauth2/token', extract: [{ var: 'access_token' }] };
const dining = { id: 'dining', seq: 10, title: 'Dining', endpoint: '/dining', headers: { Authorization: 'Bearer {{access_token}}' } };
const other = { id: 'other', seq: 20, title: 'Other', endpoint: '/other' };

test('the default order is the test case number, including unpadded numbers', () => {
  const rows = [{ id: 'TC-00010' }, { id: 'TC-00002' }, { id: 'TC-9' }];
  rows.sort(compareCaseNumber);
  assert.deepEqual(rows.map((t) => t.id), ['TC-00002', 'TC-9', 'TC-00010']);
});

test('orderByIds keeps the requested sequence and appends tests that were not listed', () => {
  const ordered = orderByIds([dining, token, other], ['other', 'dining']);
  assert.deepEqual(ordered.map((t) => t.id), ['other', 'dining', 'token']);
});

test('a manual sequence stays put when the setup case is already in the list', () => {
  const producers = { access_token: token };
  const ordered = insertMissingProducers([dining, other, token], producers);
  assert.deepEqual(ordered.map((t) => t.id), ['dining', 'other', 'token']);
});

test('a setup case missing from the manual sequence is inserted before the first case that needs it', () => {
  const producers = { access_token: token };
  const ordered = insertMissingProducers([other, dining], producers);
  assert.deepEqual(ordered.map((t) => t.id), ['other', 'token', 'dining']);
});
