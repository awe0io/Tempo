import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { makeTheme } from '../src/theme.ts';

const launchColors = JSON.parse(readFileSync(new URL(
  '../../apple/Resources/Assets.xcassets/TempoLaunchBackground.colorset/Contents.json',
  import.meta.url,
), 'utf8')).colors;

function luminance(hex) {
  const [red, green, blue] = hex.slice(1).match(/../g).map(value => {
    const channel = Number.parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function contrast(foreground, background) {
  const a = luminance(foreground) + 0.05;
  const b = luminance(background) + 0.05;
  return Math.max(a, b) / Math.min(a, b);
}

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
    assert.equal(theme.background, mode === 'dark' ? '#000000' : '#F2F2F7');
    assert.equal(theme.surface, mode === 'dark' ? '#1C1C1E' : '#FFFFFF');
    assert.equal(theme.separator, mode === 'dark' ? '#38383A' : '#E7E7E8');
    assert.equal(theme.accentFill, mode === 'dark' ? '#0A84FF' : '#007AFF');
  });

  test(`${mode}: text and links stay readable on the new palette`, () => {
    const theme = makeTheme(mode);
    const text = [
      [theme.text, theme.background],
      [theme.secondary, theme.surface],
      [theme.tertiary, theme.surfaceMuted],
    ];
    for (const [foreground, background] of text) {
      assert.ok(contrast(foreground, background) >= 4.5, `${foreground} on ${background}`);
    }
    // iOS system blue is for controls, links and icons, not body copy, so it
    // meets the WCAG 3:1 bar for UI components (as it does in Apple's apps).
    const accent = [
      [theme.accent, theme.surface],
      [theme.accent, theme.accentSoft],
      [theme.onAccent, theme.accentFill],
    ];
    for (const [foreground, background] of accent) {
      assert.ok(contrast(foreground, background) >= 3, `${foreground} on ${background}`);
    }
  });

  test(`${mode}: older iOS hosts keep their original canvas with this OTA bundle`, () => {
    const theme = makeTheme(mode, 'legacy');
    assert.equal(theme.background, mode === 'dark' ? '#000000' : '#F2F2F7');
    assert.equal(theme.accentFill, '#339CFF');
  });
}
