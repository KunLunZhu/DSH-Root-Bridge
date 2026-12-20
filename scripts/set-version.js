#!/usr/bin/env node
'use strict';

// Update every runtime/doc occurrence that must agree with module.prop.
// Usage: node scripts/set-version.js vX.Y.Z CODE
// Optional DSH_REPO_ROOT overrides the repository root (used by tests).

const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(process.env.DSH_REPO_ROOT || path.join(__dirname, '..'));
const version = process.argv[2];
const code = process.argv[3];
if (!version || !code) {
  console.error('usage: node scripts/set-version.js vX.Y.Z CODE');
  process.exit(2);
}
if (!/^v\d+\.\d+\.\d+$/.test(version)) {
  console.error('invalid version (expected vX.Y.Z): ' + version);
  process.exit(2);
}
if (!/^\d+$/.test(code)) {
  console.error('invalid versionCode: ' + code);
  process.exit(2);
}
const bare = version.slice(1);

function file(rel) {
  return path.join(repoRoot, rel);
}

function read(rel) {
  return fs.readFileSync(file(rel), 'utf8');
}

function write(rel, text) {
  fs.writeFileSync(file(rel), text);
}

function replaceRequired(rel, pattern, replacement, minCount) {
  const text = read(rel);
  const matches = text.match(pattern);
  const count = matches ? matches.length : 0;
  if (count < (minCount || 1)) {
    throw new Error(`expected at least ${minCount || 1} match(es) in ${rel}: ${pattern}`);
  }
  write(rel, text.replace(pattern, replacement));
}

function setModuleProp() {
  const rel = 'module.prop';
  const lines = read(rel).split('\n');
  let foundV = false;
  let foundC = false;
  const out = lines.map((line) => {
    if (line.startsWith('version=')) { foundV = true; return 'version=' + version; }
    if (line.startsWith('versionCode=')) { foundC = true; return 'versionCode=' + code; }
    return line;
  });
  if (!foundV || !foundC) throw new Error('module.prop missing version/versionCode');
  write(rel, out.join('\n'));
}

function setUpdateJson() {
  const rel = 'update.json';
  const data = JSON.parse(read(rel));
  data.version = version;
  data.versionCode = Number(code);
  data.zipUrl = `https://github.com/KunLunZhu/DSH-Root-Bridge/releases/download/${version}/DSH-Root-Bridge-${version}.zip`;
  write(rel, JSON.stringify(data, null, 2) + '\n');
}

setModuleProp();
setUpdateJson();
replaceRequired('customize.sh', /DSH Root Bridge v\d+\.\d+\.\d+: installing/g, `DSH Root Bridge ${version}: installing`);
replaceRequired('webroot/index.html', /id="versionBadge">v\d+\.\d+\.\d+</g, `id="versionBadge">${version}<`);
replaceRequired('webroot/index.html', /\?v=\d+\.\d+\.\d+/g, `?v=${bare}`, 2);
replaceRequired('share/root-bridge-prompt.js', /^\/\/ dsh-root-bridge:v\d+\.\d+\.\d+:prompt$/m, `// dsh-root-bridge:${version}:prompt`);
replaceRequired('lib/worker-sync.sh', /dsh-root-bridge:v\d+\.\d+\.\d+:prompt/g, `dsh-root-bridge:${version}:prompt`);
replaceRequired('README.md', /当前版本：v\d+\.\d+\.\d+/g, `当前版本：${version}`);
replaceRequired('README.md', /DSH-Root-Bridge-v\d+\.\d+\.\d+\.zip/g, `DSH-Root-Bridge-${version}.zip`);
replaceRequired('README_EN.md', /Current version: v\d+\.\d+\.\d+/g, `Current version: ${version}`);
replaceRequired('README_EN.md', /DSH-Root-Bridge-v\d+\.\d+\.\d+\.zip/g, `DSH-Root-Bridge-${version}.zip`);
console.log(`updated version references to ${version} (${code})`);
