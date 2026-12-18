#!/usr/bin/env node
'use strict';

// Unit check for the two queue lanes used by the single root worker.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const lib = path.join(repoRoot, 'client', 'lib.sh');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-queue-lanes-test-'));
const chan = path.join(tmpRoot, 'chan');

function run(script) {
  const result = spawnSync('sh', ['-c', script, 'dsh-queue-test'], {
    env: { ...process.env, DSH_ROOT_CHANNEL: chan },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

for (const dir of ['queue', 'running', 'done']) {
  fs.mkdirSync(path.join(chan, dir), { recursive: true });
}

const before = run(`
. "$1" || exit 1
dsh_ready
if dsh_chroot_ready; then echo chroot-ready; else echo chroot-missing; fi
` .replace('"$1"', JSON.stringify(lib)));
assert.equal(before.trim(), 'chroot-missing');

fs.mkdirSync(path.join(chan, 'queue-chroot'));

const after = run(`
. "$1" || exit 1
dsh_ready || exit 2
dsh_chroot_ready || exit 3
mkdir "$dsh_channel/.new.root-job"
printf 'shell\\n' > "$dsh_channel/.new.root-job/kind"
dsh_submit_job "$dsh_channel/.new.root-job" root-job root || exit 4
mkdir "$dsh_channel/.new.chroot-job"
printf 'chroot\\n' > "$dsh_channel/.new.chroot-job/kind"
dsh_submit_job "$dsh_channel/.new.chroot-job" chroot-job chroot || exit 5
[ -d "$dsh_queue_root/root-job" ] || exit 6
[ -d "$dsh_queue_chroot/chroot-job" ] || exit 7
echo ok
` .replace('"$1"', JSON.stringify(lib)));
assert.equal(after.trim(), 'ok');

console.log('passed queue lane checks');
