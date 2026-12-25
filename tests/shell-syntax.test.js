#!/usr/bin/env node
'use strict';

// Shell syntax/lint gate: Android-shell scripts must parse in mksh (the
// Android /system/bin/sh shell), bash scripts in bash, and shellcheck
// error-level findings must be empty when shellcheck is installed.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');

const files = [
  'dsh-rootd.sh', 'watchdog.sh', 'accel-install.sh', 'customize.sh', 'uninstall.sh',
  'fix-fake-links.sh', 'chroot-run.sh', 'post-fs-data.sh', 'boot-confirm.sh',
  'service.sh', 'action.sh', 'lib/paths.sh', 'lib/worker-core.sh', 'lib/worker-sync.sh',
  'lib/worker-job.sh', 'client/lib.sh', 'client/dsh-root', 'client/dsh-apply',
  'client/dsh-chroot', 'client/dsh-run', 'client/dsh-accel-shim', 'client/accel.sh',
  'bin/dsh-txn', 'bin/dsh-done-clean', 'bin/dsh-audit', 'tests/device-idle-check.sh',
  'tests/device-live-check.sh', 'tests/run-all.sh',
];

function commandAvailable(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  return result.status === 0;
}

const mkshOk = commandAvailable('mksh', ['-c', 'echo ok']);
const bashOk = commandAvailable('bash', ['-c', 'echo ok']);
const shellcheckOk = commandAvailable('shellcheck', ['--version']);

if (mkshOk) {
  for (const rel of files) {
    const first = fs.readFileSync(path.join(repoRoot, rel), 'utf8').split('\n')[0];
    if (first.includes('bash')) continue;
    const result = spawnSync('mksh', ['-n', path.join(repoRoot, rel)], { encoding: 'utf8' });
    assert.equal(result.status, 0, `mksh -n ${rel}\n${result.stderr || result.stdout}`);
  }
  console.log(`ok - mksh syntax checked ${files.length} shell files`);
} else {
  console.warn('skip - mksh not installed; CI installs mksh for this check');
}

if (bashOk) {
  for (const rel of ['client/accel.sh', 'client/dsh-chroot', 'client/dsh-run', 'client/dsh-accel-shim']) {
    const result = spawnSync('bash', ['-n', path.join(repoRoot, rel)], { encoding: 'utf8' });
    assert.equal(result.status, 0, `bash -n ${rel}\n${result.stderr || result.stdout}`);
  }
}

if (shellcheckOk) {
  const targets = files.filter((rel) => rel !== 'client/accel.sh' || true)
    .map((rel) => path.join(repoRoot, rel));
  // shellcheck follows the bash shebang for bash files; error-level only keeps
  // the gate about real parse/expansion errors rather than style nits.
  const result = spawnSync('shellcheck', ['-S', 'error', ...targets], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  console.log(`ok - shellcheck (error level) checked ${targets.length} files`);
} else {
  console.warn('skip - shellcheck not installed; CI installs shellcheck for this check');
}

console.log('passed shell syntax/lint checks');
