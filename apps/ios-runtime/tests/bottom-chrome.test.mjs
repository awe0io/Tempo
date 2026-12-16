import assert from 'node:assert/strict';
import test from 'node:test';
import { bottomChromeHeight, TAB_BAR_HEIGHT, TIMER_ACCESSORY_HEIGHT } from '../src/bottomChrome.ts';

const caps = ['tabBar.timerAccessory'];

test('pages leave room for the timer only while the shell shows it', () => {
  assert.equal(bottomChromeHeight(undefined), TAB_BAR_HEIGHT);
  assert.equal(bottomChromeHeight({ capabilities: caps, pomodoro: { status: 'idle' } }), TAB_BAR_HEIGHT);
  assert.equal(bottomChromeHeight({ capabilities: caps, pomodoro: { status: 'running' } }), TAB_BAR_HEIGHT + TIMER_ACCESSORY_HEIGHT);
  assert.equal(bottomChromeHeight({ capabilities: caps, pomodoro: { status: 'paused' } }), TAB_BAR_HEIGHT + TIMER_ACCESSORY_HEIGHT);
  // An older shell, or iOS before 26, has no accessory.
  assert.equal(bottomChromeHeight({ capabilities: [], pomodoro: { status: 'running' } }), TAB_BAR_HEIGHT);
});
