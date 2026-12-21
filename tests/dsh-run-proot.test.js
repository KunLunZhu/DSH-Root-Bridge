#!/usr/bin/env node
'use strict';

// dsh-run backend flags: explicit --proot, forced chroot for --root, and
// invalid --proot/--root combinations must not silently run fake root in proot.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const dshRun = path.join(repoRoot, 'client', 'dsh-run');
const lib = path.join(repoRoot, 'client', 'lib.sh');
const env = { ...process.env, DSH_ROOT_LIB: lib };

let result = spawnSync('bash', [dshRun, '--proot', '--', 'printf "%s" "$DSH_ACCEL_DISABLE"'], {
  encoding: 'utf8', env,
});
assert.equal(result.status, 0, result.stderr || result.stdout);
assert.equal(result.stdout, '1');

// --root + --proot (either order) is an argument error.
for (const args of [
  ['--proot', '--root'],
  ['--root', '--proot'],
  ['--force-proot', '--root'],
]) {
  result = spawnSync('bash', [dshRun, ...args, '--', 'echo SHOULD_NOT_RUN'], { encoding: 'utf8', env });
  assert.equal(result.status, 2, args.join(' ') + ': ' + (result.stderr || result.stdout));
  assert.match(result.stderr, /--proot 和 --root 不能同时使用/);
  assert.doesNotMatch(result.stdout, /SHOULD_NOT_RUN/);
}

// Inside a chroot job, --root must not schedule a nested chroot/fake-root run.
result = spawnSync('bash', [dshRun, '--root', '--', 'echo SHOULD_NOT_RUN'], {
  encoding: 'utf8',
  env: { ...env, DSH_CHROOT_ACTIVE: '1', DSH_ACCEL_VERBOSE: '1' },
});
assert.equal(result.status, 126, result.stderr || result.stdout);
assert.match(result.stderr, /已经在 chroot 任务中/);
assert.doesNotMatch(result.stdout, /SHOULD_NOT_RUN/);

// --root forces the chroot branch. With no channel it must fail instead of
// falling back to proot (which would print uid=0 and look successful).
result = spawnSync('bash', [dshRun, '--root', '--', 'echo PROOT_FALLBACK_SHOULD_NOT_RUN'], {
  encoding: 'utf8',
  env: {
    ...env,
    DSH_ACCEL_VERBOSE: '1',
    DSH_ROOT_CHANNEL: path.join(os.tmpdir(), 'dsh-missing-channel-' + process.pid),
  },
});
assert.notEqual(result.status, 0, result.stdout + result.stderr);
assert.match(result.stderr, /backend=chroot root=1/);
assert.doesNotMatch(result.stdout, /PROOT_FALLBACK_SHOULD_NOT_RUN/);

console.log('passed dsh-run flag checks');
