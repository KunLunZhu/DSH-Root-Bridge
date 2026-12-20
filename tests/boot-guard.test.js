#!/usr/bin/env node
'use strict';

// Regression test for the read-only overlay boot guard metadata.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-boot-guard-test-'));
const state = path.join(tmpRoot, 'state');
const overlay = path.join(state, 'overlay');
const bin = path.join(tmpRoot, 'bin');

fs.mkdirSync(overlay, { recursive: true });
fs.mkdirSync(bin, { recursive: true });

const getpropStub = path.join(bin, 'getprop');
const sleepStub = path.join(bin, 'sleep');
const mountStub = path.join(bin, 'mount');
fs.writeFileSync(getpropStub, '#!/bin/sh\nprintf \'%s\\n\' "$FAKE_BOOT_COMPLETED"\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(sleepStub, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(mountStub, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

const envBase = {
  ...process.env,
  DSH_ROOT_STATEDIR: state,
  PATH: bin + ':' + (process.env.PATH || '/usr/bin:/bin'),
};

function runScript(name, extraEnv) {
  const result = spawnSync('sh', [path.join(repoRoot, name)], {
    encoding: 'utf8',
    env: { ...envBase, ...extraEnv },
  });
  assert.equal(result.status, 0, name + ' failed: ' + result.stderr + result.stdout);
  return result;
}

function addStaged(target) {
  const src = path.join(overlay, 'files' + target);
  fs.mkdirSync(path.dirname(src), { recursive: true });
  fs.writeFileSync(src, 'staged\n');
  fs.appendFileSync(path.join(overlay, 'manifest'), target + '\n');
}

function resetOverlay() {
  for (const name of fs.readdirSync(overlay)) {
    fs.rmSync(path.join(overlay, name), { recursive: true, force: true });
  }
}

function readGuard() {
  return fs.readFileSync(path.join(overlay, 'last-guard'), 'utf8').trim().split(/\s+/);
}

function runLateConfirm(extraEnv) {
  const workerSource = [
    path.join(repoRoot, 'dsh-rootd.sh'),
    path.join(repoRoot, 'lib', 'worker-core.sh'),
    path.join(repoRoot, 'lib', 'worker-sync.sh'),
    path.join(repoRoot, 'lib', 'worker-job.sh'),
  ].map((file) => fs.readFileSync(file, 'utf8')).join('\n');
  const match = workerSource.match(/confirm_overlay_boot\(\) \{[\s\S]*?\n\}/);
  assert.ok(match, 'confirm_overlay_boot function missing from worker sources');
  const script = path.join(tmpRoot, 'late-confirm.sh');
  fs.writeFileSync(script, [
    'STATEDIR="$1"',
    match[0],
    'confirm_overlay_boot',
    '',
  ].join('\n'));
  const result = spawnSync('sh', [script, state], {
    encoding: 'utf8',
    env: { ...envBase, ...extraEnv },
  });
  assert.equal(result.status, 0, 'late confirm failed: ' + result.stderr + result.stdout);
}

try {
  fs.writeFileSync(path.join(overlay, 'manifest'), '');
  addStaged('/system/etc/hosts');
  addStaged('/system/etc/example');

  // Normal boot applies the staged manifest and leaves pending for confirmation.
  runScript('post-fs-data.sh');
  assert.equal(fs.existsSync(path.join(overlay, 'pending')), true);
  assert.match(fs.readFileSync(path.join(overlay, 'boot.log'), 'utf8'), /mounted: \/system\/etc\/hosts/);

  // boot_completed=1 confirms and clears pending.
  runScript('boot-confirm.sh', { FAKE_BOOT_COMPLETED: '1' });
  assert.equal(fs.existsSync(path.join(overlay, 'pending')), false);
  assert.equal(fs.existsSync(path.join(overlay, 'pending.timeout')), false);
  assert.match(fs.readFileSync(path.join(overlay, 'boot.log'), 'utf8'), /boot confirmed; overlays kept/);

  // A boot that never reports completion marks itself as timed out.
  runScript('post-fs-data.sh');
  runScript('boot-confirm.sh', { FAKE_BOOT_COMPLETED: '' });
  assert.equal(fs.existsSync(path.join(overlay, 'pending')), true);
  assert.equal(fs.existsSync(path.join(overlay, 'pending.timeout')), true);
  assert.match(fs.readFileSync(path.join(overlay, 'boot.log'), 'utf8'),
    /boot not confirmed in 600s; next boot will disable overlays/);

  // The next boot sees pending + timeout and disables the whole batch with a reason.
  runScript('post-fs-data.sh');
  assert.equal(fs.existsSync(path.join(overlay, 'pending')), false);
  assert.equal(fs.existsSync(path.join(overlay, 'pending.timeout')), false);
  assert.equal(fs.existsSync(path.join(overlay, 'manifest')), false);
  assert.equal(fs.readFileSync(path.join(overlay, 'boot-guard.count'), 'utf8').trim(), '1');
  assert.deepEqual(readGuard().slice(1), ['timeout', '2']);
  assert.match(fs.readFileSync(path.join(overlay, 'boot-guard.history'), 'utf8'),
    /\d+ timeout 2\n/);
  const disabled = fs.readdirSync(overlay).filter((name) => name.startsWith('manifest.disabled.'));
  assert.equal(disabled.length, 1);
  assert.match(fs.readFileSync(path.join(overlay, 'boot.log'), 'utf8'),
    /previous boot was not confirmed \(timeout\); staged overlays disabled/);

  // An interrupted boot (no timeout marker) is recorded with reason=interrupted.
  addStaged('/system/etc/hosts');
  runScript('post-fs-data.sh');
  runScript('post-fs-data.sh');
  assert.equal(fs.readFileSync(path.join(overlay, 'boot-guard.count'), 'utf8').trim(), '2');
  assert.deepEqual(readGuard().slice(1), ['interrupted', '1']);
  assert.match(fs.readFileSync(path.join(overlay, 'boot-guard.history'), 'utf8'),
    /\d+ interrupted 1\n/);

  // Even after boot-confirm times out, a late boot_completed=1 lets the worker
  // clear pending and keep the staged set.
  fs.writeFileSync(path.join(overlay, 'pending'), '1\n');
  fs.writeFileSync(path.join(overlay, 'pending.timeout'), '1797700000\n');
  runLateConfirm({ FAKE_BOOT_COMPLETED: '1' });
  assert.equal(fs.existsSync(path.join(overlay, 'pending')), false);
  assert.equal(fs.existsSync(path.join(overlay, 'pending.timeout')), false);
  assert.match(fs.readFileSync(path.join(overlay, 'boot.log'), 'utf8'),
    /boot confirmed \(late\); overlays kept/);

  fs.writeFileSync(path.join(overlay, 'pending'), '1\n');
  runLateConfirm({ FAKE_BOOT_COMPLETED: '' });
  assert.equal(fs.existsSync(path.join(overlay, 'pending')), true);
  fs.rmSync(path.join(overlay, 'pending'), { force: true });

  // Only the newest 20 disabled manifests are kept; the counter still grows.
  for (let i = 0; i < 25; i += 1) {
    fs.writeFileSync(path.join(overlay, 'manifest.disabled.1' + String(i).padStart(3, '0')), '/x\n');
  }
  addStaged('/system/etc/hosts');
  runScript('post-fs-data.sh');
  runScript('post-fs-data.sh');
  const allDisabled = fs.readdirSync(overlay).filter((name) => name.startsWith('manifest.disabled.'));
  assert.equal(allDisabled.length, 20);
  assert.equal(fs.readFileSync(path.join(overlay, 'boot-guard.count'), 'utf8').trim(), '3');

  console.log('passed boot guard checks');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
