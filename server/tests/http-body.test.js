'use strict';
const { EventEmitter } = require('node:events');
const test = require('node:test');
const assert = require('node:assert/strict');
const { readBody, HttpError, IMPORT_BODY_LIMIT } = require('../http');

function fakeReq(parts) {
  const req = new EventEmitter();
  req.pause = () => { req.paused = true; };
  process.nextTick(() => {
    for (const part of parts) req.emit('data', Buffer.from(part));
    if (!req.paused) req.emit('end');
  });
  return req;
}

test('Postman import accepts collections up to 256 MB', () => {
  assert.equal(IMPORT_BODY_LIMIT, 256 * 1024 * 1024);
});

test('readBody returns a JSON payload under the limit', async () => {
  const body = await readBody(fakeReq(['{"ok":true}']));
  assert.equal(body, '{"ok":true}');
});

test('readBody rejects an oversized upload with 413 and does not destroy the socket first', async () => {
  const req = fakeReq([Buffer.alloc(100), Buffer.alloc(100)]);
  req.destroy = () => { req.destroyed = true; };
  await assert.rejects(readBody(req, 50), (err) => {
    assert.ok(err instanceof HttpError);
    assert.equal(err.status, 413);
    assert.match(err.message, /exceeds/);
    assert.equal(req.destroyed, undefined);
    assert.equal(req.paused, true);
    return true;
  });
});
