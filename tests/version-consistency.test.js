#!/usr/bin/env node
'use strict';

// Version consistency guard: check the real tree and verify that
// scripts/set-version.js updates every location used by check-version.js.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');

function run(script, env) {
  return spawnSync(process.execPath, [path.join(repoRoot, 'scripts', script)], {
    encoding: 'utf8',
    env: { ...process.env, ...(env || {}) },
  });
}

let result = run('check-version.js');
assert.equal(result.status, 0, result.stderr || result.stdout);
console.log('ok - current tree version references agree');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-version-test-'));
try {
  const files = [
    'module.prop', 'update.json', 'customize.sh', 'webroot/index.html',
    'share/root-bridge-prompt.js', 'lib/worker-sync.sh', 'README.md', 'README_EN.md',
  ];
  for (const rel of files) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, rel), path.join(tmp, rel));
  }

  result = run('set-version.js', { DSH_REPO_ROOT: tmp });
  assert.notEqual(result.status, 0, 'set-version without arguments should fail');

  const child = spawnSync(process.execPath, [
    path.join(repoRoot, 'scripts', 'set-version.js'), 'v9.8.7', '987',
  ], {
    encoding: 'utf8',
    env: { ...process.env, DSH_REPO_ROOT: tmp },
  });
  assert.equal(child.status, 0, child.stderr || child.stdout);

  result = run('check-version.js', { DSH_REPO_ROOT: tmp });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(fs.readFileSync(path.join(tmp, 'module.prop'), 'utf8'), /version=v9\.8\.7/);
  assert.match(fs.readFileSync(path.join(tmp, 'webroot/index.html'), 'utf8'), /style\.css\?v=9\.8\.7/);
  assert.match(fs.readFileSync(path.join(tmp, 'lib/worker-sync.sh'), 'utf8'), /dsh-root-bridge:v9\.8\.7:prompt/);
  assert.match(fs.readFileSync(path.join(tmp, 'README.md'), 'utf8'), /当前版本：v9\.8\.7/);

  fs.writeFileSync(path.join(tmp, 'module.prop'),
    fs.readFileSync(path.join(tmp, 'module.prop'), 'utf8').replace('version=v9.8.7', 'version=v1.0.0'));
  result = run('check-version.js', { DSH_REPO_ROOT: tmp });
  assert.notEqual(result.status, 0, 'mismatched module.prop must be rejected');
  console.log('ok - set-version updates all locations and mismatches are rejected');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('passed version consistency checks');
