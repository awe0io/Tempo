#!/usr/bin/env node
// Render every platform icon from the two vector masters in assets/branding.
//
// Each size is rasterized directly from SVG by headless Chromium, so small
// icons stay crisp instead of being downsampled from one large bitmap.
//
//   node scripts/generate_brand_assets.mjs            # finds Chromium itself
//   CHROME=/path/to/chrome node scripts/generate_brand_assets.mjs

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const branding = join(repo, 'assets/branding');
const masters = {
  dark: readFileSync(join(branding, 'tempo-icon-dark.svg'), 'utf8'),
  light: readFileSync(join(branding, 'tempo-icon-light.svg'), 'utf8'),
};

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  const playwright = join(homedir(), '.cache/ms-playwright');
  if (existsSync(playwright)) {
    for (const dir of readdirSync(playwright).filter((name) => /^chromium-\d+$/.test(name)).sort().reverse()) {
      for (const sub of ['chrome-linux', 'chrome-linux-arm64', 'chrome-mac/Chromium.app/Contents/MacOS']) {
        candidates.unshift(join(playwright, dir, sub, sub.endsWith('MacOS') ? 'Chromium' : 'chrome'));
      }
    }
  }
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error('Chromium not found; set CHROME to a Chrome or Chromium binary.');
  return found;
}

const chrome = findChrome();
const work = mkdtempSync(join(tmpdir(), 'tempo-brand-'));

// Android's adaptive icon crops to a circle or squircle: shrink the mark into
// the safe zone and keep the master's own background behind it.
function inset(svg, scale) {
  const offset = (120 * (1 - scale)) / 2;
  return svg.replace(/(<rect[^>]*\/>)([\s\S]*)(<\/svg>)/, `$1<g transform="translate(${offset} ${offset}) scale(${scale})">$2</g>$3`);
}

let counter = 0;
function render(svg, size, destination) {
  const id = counter++;
  const svgPath = join(work, `${id}.svg`);
  const htmlPath = join(work, `${id}.html`);
  writeFileSync(svgPath, svg);
  writeFileSync(htmlPath, `<html><body style="margin:0"><img src="${id}.svg" style="display:block;width:${size}px;height:${size}px"></body></html>`);
  mkdirSync(dirname(destination), { recursive: true });
  execFileSync(chrome, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    '--force-device-scale-factor=1', `--window-size=${size},${size}`,
    `--screenshot=${destination}`, `file://${htmlPath}`,
  ], { stdio: 'ignore' });
  if (!existsSync(destination)) throw new Error(`Render failed: ${destination}`);
}

// ICO files may embed PNG images directly (Windows Vista and later).
function writeIco(destination, pngPaths) {
  const images = pngPaths.map(({ size, path }) => ({ size, data: readFileSync(path) }));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });
  writeFileSync(destination, Buffer.concat([header, ...images.map(({ data }) => data)]));
}

const at = (path) => join(repo, path);

render(masters.dark, 1024, at('assets/tempo-icon.png'));
copyFileSync(join(branding, 'tempo-icon-dark.svg'), at('assets/tempo-icon.svg'));
render(masters.dark, 1024, at('apps/flutter/assets/branding/tempo-icon-master-black.png'));
render(masters.light, 1024, at('apps/flutter/assets/branding/tempo-icon-master-white.png'));
render(masters.dark, 1024, at('apps/android/assets/icon/app_icon.png'));
render(masters.dark, 160, at('docs/public/tempo-icon-dark.png'));
render(masters.light, 160, at('docs/public/tempo-icon-light.png'));

// Xcode derives device sizes from the universal masters; iOS 18+ picks the
// dark variant on the Home Screen.
const ios = 'apps/flutter/ios/Runner/Assets.xcassets/AppIcon.appiconset';
render(masters.light, 1024, at(`${ios}/Icon-App-1024x1024@1x.png`));
render(masters.dark, 1024, at(`${ios}/Icon-App-1024x1024-dark.png`));

for (const size of [16, 32, 64, 128, 256, 512, 1024]) {
  render(masters.dark, size, at(`apps/flutter/macos/Runner/Assets.xcassets/AppIcon.appiconset/app_icon_${size}.png`));
}

const adaptive = inset(masters.dark, 0.78);
for (const [density, legacy, foreground] of [
  ['mdpi', 48, 108], ['hdpi', 72, 162], ['xhdpi', 96, 216], ['xxhdpi', 144, 324], ['xxxhdpi', 192, 432],
]) {
  const res = `apps/android/android/app/src/main/res/mipmap-${density}`;
  render(masters.dark, legacy, at(`${res}/ic_launcher.png`));
  render(masters.dark, legacy, at(`${res}/ic_launcher_round.png`));
  render(adaptive, foreground, at(`${res}/ic_launcher_foreground.png`));
}

// Static launch mark for hosts that still show an image before the native
// animation takes over.
const launch = 'apps/flutter/ios/Runner/Assets.xcassets/TempoLaunchMark.imageset';
for (const [scale, size] of [['1x', 160], ['2x', 320], ['3x', 480]]) {
  render(masters.dark, size, at(`${launch}/TempoLaunchMark@${scale}.png`));
  render(masters.light, size, at(`${launch}/TempoLaunchMark-Light@${scale}.png`));
}

const icoParts = [16, 24, 32, 48, 64, 128, 256].map((size) => {
  const path = join(work, `ico-${size}.png`);
  render(masters.dark, size, path);
  return { size, path };
});
writeIco(at('apps/flutter/windows/runner/resources/app_icon.ico'), icoParts);

rmSync(work, { recursive: true, force: true });
console.log(`Rendered ${counter} images with ${chrome}`);
