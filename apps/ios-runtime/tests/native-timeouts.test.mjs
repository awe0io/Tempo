import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_TIMEOUT_MS, defaultTimeoutFor } from '../src/native/timeouts.ts';

test('model calls outlast the shell\'s 60 s model timeout', () => {
  for (const action of ['ai.plan', 'ai.test', 'rss.summarize', 'rss.translate']) {
    assert.ok(defaultTimeoutFor(action) > 60_000, action);
  }
});

test('network actions get a minute and local actions keep the short default', () => {
  assert.equal(defaultTimeoutFor('rss.refresh'), 60_000);
  assert.equal(defaultTimeoutFor('sync.now'), 60_000);
  assert.equal(defaultTimeoutFor('task.toggle'), DEFAULT_TIMEOUT_MS);
});
