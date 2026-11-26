import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { makeTheme } from '../src/theme.ts';

const launchColors = JSON.parse(readFileSync(new URL(
  '../../flutter/ios/Runner/Assets.xcassets/TempoLaunchBackground.colorset/Contents.json',
  import.meta.url,
), 'utf8')).colors;

for (const mode of ['light', 'dark']) {
  test(`${mode}: cards share one opaque surface and the app canvas matches launch`, () => {
    const theme = makeTheme(mode);
    const { components } = launchColors.find(({ appearances }) =>
      mode === 'dark' ? appearances?.some(({ value }) => value === 'dark') : !appearances,
    ).color;
    const nativeCanvas = '#' + ['red', 'green', 'blue'].map((channel) =>
      Math.round(Number(components[channel]) * 255).toString(16).padStart(2, '0'),
    ).join('').toUpperCase();
    assert.equal(theme.background, nativeCanvas);
    assert.equal(theme.groupedBackground, theme.background);
    assert.equal(theme.groupedSurface, theme.surface);
    assert.match(theme.surface, /^#[0-9A-F]{6}$/);
    assert.notEqual(theme.surface, theme.background);
    assert.equal(theme.accent, '#339CFF');
  });
}
