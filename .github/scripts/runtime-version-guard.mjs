// OTA updates reach every installed app with the same runtime version. A pull
// request that changes the runtime's dependencies can bring native code the
// installed apps don't have, so it must raise apps/ios-runtime/runtime-version.txt
// (or say "[ota-only]" in a commit subject when the package is pure JavaScript).
//
// Usage: node .github/scripts/runtime-version-guard.mjs <base-sha>
import { execFileSync } from 'node:child_process';

const base = process.argv[2];
if (!base) throw new Error('usage: runtime-version-guard.mjs <base-sha>');

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const show = (revision, path) => {
  try { return git('show', `${revision}:${path}`); } catch { return undefined; }
};

const versionFile = 'apps/ios-runtime/runtime-version.txt';
const before = show(base, versionFile)?.trim();
const after = show('HEAD', versionFile)?.trim();
if (before !== after) {
  console.log(`Runtime version ${before ?? '(none)'} -> ${after}.`);
  process.exit(0);
}

const packageFile = 'apps/ios-runtime/package.json';
const dependencies = (revision) => JSON.parse(show(revision, packageFile) ?? '{}').dependencies ?? {};
const old = dependencies(base);
const now = dependencies('HEAD');
const changed = [...new Set([...Object.keys(old), ...Object.keys(now)])]
  .filter((name) => old[name] !== now[name])
  .map((name) => `  ${name}: ${old[name] ?? '(added)'} -> ${now[name] ?? '(removed)'}`);

if (changed.length === 0) {
  console.log(`Runtime version ${after}; no runtime dependency changed.`);
  process.exit(0);
}
if (git('log', '--format=%s', `${base}..HEAD`).includes('[ota-only]')) {
  console.log(`Dependencies changed, marked [ota-only]; runtime version stays ${after}:\n${changed.join('\n')}`);
  process.exit(0);
}
console.error([
  `Runtime dependencies changed but ${versionFile} is still ${after}:`,
  ...changed,
  'Raise the runtime version so OTA updates skip apps built without these packages,',
  'or put [ota-only] in a commit subject if every change is pure JavaScript.',
].join('\n'));
process.exit(1);
