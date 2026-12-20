#!/usr/bin/env node
'use strict';

// Verify that all version-bearing runtime/doc files agree with module.prop.
// Optional DSH_REPO_ROOT overrides the repository root (used by tests).

const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(process.env.DSH_REPO_ROOT || path.join(__dirname, '..'));
const errors = [];

function read(rel) {
  try {
    return fs.readFileSync(path.join(repoRoot, rel), 'utf8');
  } catch (err) {
    errors.push(`${rel}: cannot read (${err.message})`);
    return '';
  }
}

function expect(rel, label, actual, want) {
  if (actual !== want) errors.push(`${rel}: ${label} is ${JSON.stringify(actual)}, expected ${JSON.stringify(want)}`);
}

function expectIncludes(rel, label, text, needle) {
  if (!text.includes(needle)) errors.push(`${rel}: ${label} missing ${JSON.stringify(needle)}`);
}

const prop = read('module.prop');
const vm = prop.match(/^version=(.+)$/m);
const cm = prop.match(/^versionCode=(\d+)$/m);
const version = vm ? vm[1].trim() : '';
const code = cm ? Number(cm[1]) : NaN;
if (!/^v\d+\.\d+\.\d+$/.test(version)) errors.push(`module.prop: invalid version ${JSON.stringify(version)}`);
if (!Number.isInteger(code)) errors.push('module.prop: invalid versionCode');
if (!errors.length) {
  const bare = version.slice(1);
  const update = JSON.parse(read('update.json'));
  expect('update.json', 'version', update.version, version);
  expect('update.json', 'versionCode', update.versionCode, code);
  expect('update.json', 'zipUrl', update.zipUrl,
    `https://github.com/KunLunZhu/DSH-Root-Bridge/releases/download/${version}/DSH-Root-Bridge-${version}.zip`);

  const customize = read('customize.sh');
  expectIncludes('customize.sh', 'install banner', customize, `DSH Root Bridge ${version}: installing`);

  const index = read('webroot/index.html');
  expectIncludes('webroot/index.html', 'version badge', index, `id="versionBadge">${version}<`);
  expectIncludes('webroot/index.html', 'style cache-buster', index, `style.css?v=${bare}`);
  expectIncludes('webroot/index.html', 'script cache-buster', index, `app.js?v=${bare}`);

  const prompt = read('share/root-bridge-prompt.js');
  expectIncludes('share/root-bridge-prompt.js', 'prompt marker', prompt, `// dsh-root-bridge:${version}:prompt`);
  const sync = read('lib/worker-sync.sh');
  expectIncludes('lib/worker-sync.sh', 'prompt marker check', sync, `dsh-root-bridge:${version}:prompt`);

  const readme = read('README.md');
  expectIncludes('README.md', 'current version', readme, `当前版本：${version}`);
  expectIncludes('README.md', 'zip name', readme, `DSH-Root-Bridge-${version}.zip`);
  const readmeEn = read('README_EN.md');
  expectIncludes('README_EN.md', 'current version', readmeEn, `Current version: ${version}`);
  expectIncludes('README_EN.md', 'zip name', readmeEn, `DSH-Root-Bridge-${version}.zip`);
}

if (errors.length) {
  console.error('version consistency check FAILED:');
  for (const error of errors) console.error(' - ' + error);
  process.exit(1);
}
console.log(`version consistency ok: ${version} (${code})`);
