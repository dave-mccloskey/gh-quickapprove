import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createReadQueue} from '../dist/extension/read-queue.js';

test('four tickets run at once, then resume in order and skip expired requests', async () => {
  const acquire = createReadQueue();
  const signal = new AbortController().signal;
  const active = await Promise.all(Array.from({length: 4}, () => acquire(signal)));
  const canceled = new AbortController();
  const expired = assert.rejects(acquire(canceled.signal), {name: 'AbortError'});
  const order = [];
  const pending = [1, 2].map(async (n) => {
    const release = await acquire(signal);
    order.push(n);
    return release;
  });
  canceled.abort();
  await expired;
  assert.deepEqual(order, []);
  active[0]();
  const release = await pending[0];
  assert.deepEqual(order, [1]);
  release();
  await pending[1];
  assert.deepEqual(order, [1, 2]);
});

test('at most ten reads start in a rolling second', async (t) => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: 10000});
  const acquire = createReadQueue();
  const signal = new AbortController().signal;
  for (let n = 0; n < 10; n++) {
    (await acquire(signal))();
    t.mock.timers.tick(50);
  }
  let started = false;
  const pending = acquire(signal).then(() => {
    started = true;
  });
  t.mock.timers.tick(499);
  await Promise.resolve();
  assert.equal(started, false);
  t.mock.timers.tick(1);
  await pending;
  assert.equal(started, true);
});
