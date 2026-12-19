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

function run(script, extraEnv) {
  const result = spawnSync('sh', ['-c', script, 'dsh-queue-test'], {
    env: { ...process.env, DSH_ROOT_CHANNEL: chan, ...(extraEnv || {}) },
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
if dsh_chroot_root_ready; then echo root-ready; else echo root-missing; fi
` .replace('"$1"', JSON.stringify(lib)));
assert.equal(before.trim(), 'chroot-missing\nroot-missing');

fs.mkdirSync(path.join(chan, 'queue-chroot'));
fs.writeFileSync(path.join(chan, 'chroot-root-ready'), '1 test\n');

const after = run(`
. "$1" || exit 1
dsh_ready || exit 2
dsh_chroot_ready || exit 3
dsh_chroot_root_ready || exit 8
mkdir "$dsh_channel/.new.root-job"
printf 'shell\\n' > "$dsh_channel/.new.root-job/kind"
dsh_submit_job "$dsh_channel/.new.root-job" root-job root || exit 4
mkdir "$dsh_channel/.new.chroot-job"
printf 'chroot\\n' > "$dsh_channel/.new.chroot-job/kind"
dsh_submit_job "$dsh_channel/.new.chroot-job" chroot-job chroot || exit 5
[ -d "$dsh_queue_root/root-job" ] || exit 6
[ -d "$dsh_queue_chroot/chroot-job" ] || exit 7
job=$(dsh_begin_job source-test) || exit 10
[ "$(cat "$job/source")" = "assistant" ] || exit 9
rm -rf "$job"
echo ok
` .replace('"$1"', JSON.stringify(lib)), { DSH_ROOT_SOURCE: 'assistant' });
assert.equal(after.trim(), 'ok');

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log('passed queue lane checks');
