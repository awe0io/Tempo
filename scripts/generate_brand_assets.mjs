#!/usr/bin/env node
// Render every iOS icon size from the two vector masters in assets/branding.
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

const at = (path) => join(repo, path);
const catalog = 'apps/apple/Resources/Assets.xcassets';

render(masters.dark, 1024, at('assets/tempo-icon.png'));
render(masters.light, 1024, at('assets/tempo-icon-light.png'));
copyFileSync(join(branding, 'tempo-icon-dark.svg'), at('assets/tempo-icon.svg'));
render(masters.dark, 160, at('docs/public/tempo-icon-dark.png'));
render(masters.light, 160, at('docs/public/tempo-icon-light.png'));

// Xcode derives device sizes from the universal masters; iOS 18+ picks the
// dark variant on the Home Screen.
render(masters.light, 1024, at(`${catalog}/AppIcon.appiconset/Icon-App-1024x1024@1x.png`));
render(masters.dark, 1024, at(`${catalog}/AppIcon.appiconset/Icon-App-1024x1024-dark.png`));

// Static launch mark for anything that shows an image before the native
// animation takes over.
for (const [scale, size] of [['1x', 160], ['2x', 320], ['3x', 480]]) {
  render(masters.dark, size, at(`${catalog}/TempoLaunchMark.imageset/TempoLaunchMark@${scale}.png`));
  render(masters.light, size, at(`${catalog}/TempoLaunchMark.imageset/TempoLaunchMark-Light@${scale}.png`));
}

rmSync(work, { recursive: true, force: true });
console.log(`Rendered ${counter} images with ${chrome}`);
