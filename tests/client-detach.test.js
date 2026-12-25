#!/usr/bin/env node
'use strict';

// Client dispatch flags: --detach / DSH_JOB_DETACH must submit and return a
// job number without waiting, and dsh-chroot must pick up the WebUI timeout
// config while allowing DSH_CHROOT_TIMEOUT to override it.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const lib = path.join(repoRoot, 'client', 'lib.sh');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-client-detach-'));
const chan = path.join(tmpRoot, 'chan');

for (const dir of ['queue', 'queue-chroot', 'running', 'done']) {
  fs.mkdirSync(path.join(chan, dir), { recursive: true });
}
fs.writeFileSync(path.join(chan, 'chroot-ready'), '2 test\n');
fs.writeFileSync(path.join(chan, 'chroot-root-ready'), '2 test\n');

const baseEnv = { ...process.env, DSH_ROOT_LIB: lib, DSH_ROOT_CHANNEL: chan };
for (const key of [
  'DSH_CHROOT_ACTIVE', 'DSH_JOB_DETACH', 'DSH_CHROOT_TIMEOUT', 'DSH_ROOT_TIMEOUT',
]) {
  delete baseEnv[key];
}

function runClient(name, args, extraEnv) {
  const shell = name === 'dsh-chroot' ? 'bash' : 'sh';
  return spawnSync(shell, [path.join(repoRoot, 'client', name), ...args], {
    cwd: repoRoot,
    env: { ...baseEnv, ...(extraEnv || {}) },
    encoding: 'utf8',
  });
}

function expectDetached(result, label) {
  assert.equal(result.status, 0, label + ': ' + (result.stderr || result.stdout));
  const match = result.stdout.match(/^job=(\S+)$/m);
  assert.ok(match, label + ': missing job=<id> in ' + JSON.stringify(result.stdout));
  return match[1];
}

function laneJob(lane, id) {
  return path.join(chan, lane, id);
}

try {
  const rootStart = Date.now();

  // --detach on dsh-root returns immediately.
  const rootDetach = runClient('dsh-root', ['--detach', 'echo detach-ok']);
  const rootJob = expectDetached(rootDetach, 'dsh-root --detach');
  const rootDir = laneJob('queue', rootJob);
  assert.equal(fs.readFileSync(path.join(rootDir, 'kind'), 'utf8'), 'shell\n');
  assert.equal(fs.readFileSync(path.join(rootDir, 'script'), 'utf8'), 'echo detach-ok\n');
  assert.ok(Date.now() - rootStart < 5000, 'dsh-root --detach must not wait for the worker');
  fs.rmSync(rootDir, { recursive: true, force: true });

  // The same switch works through the environment.
  const envDetach = runClient('dsh-root', ['echo env-detach'], { DSH_JOB_DETACH: '1' });
  const envJob = expectDetached(envDetach, 'DSH_JOB_DETACH=1');
  assert.ok(fs.existsSync(laneJob('queue', envJob)));
  fs.rmSync(laneJob('queue', envJob), { recursive: true, force: true });

  const badDetach = runClient('dsh-root', ['echo bad'], { DSH_JOB_DETACH: '2' });
  assert.equal(badDetach.status, 2, badDetach.stderr || badDetach.stdout);
  assert.match(badDetach.stderr, /DSH_JOB_DETACH must be 0 or 1/);
  const leftover = fs.readdirSync(path.join(chan, 'queue'));
  assert.deepEqual(leftover, [], 'invalid DSH_JOB_DETACH must not submit a job');

  // --detach on dsh-apply submits the transaction and payload.
  const payloadFile = path.join(tmpRoot, 'payload.txt');
  fs.writeFileSync(payloadFile, 'apply-detach\n');
  const applyDetach = runClient('dsh-apply', [
    '--detach', 'replace', '/data/local/tmp/dsh-client-detach-test', '--from', payloadFile,
  ]);
  const applyJob = expectDetached(applyDetach, 'dsh-apply --detach');
  const applyDir = laneJob('queue', applyJob);
  assert.equal(fs.readFileSync(path.join(applyDir, 'kind'), 'utf8'), 'txn\n');
  assert.equal(fs.readFileSync(path.join(applyDir, 'op'), 'utf8'), 'replace\n');
  assert.equal(fs.readFileSync(path.join(applyDir, 'target'), 'utf8'), '/data/local/tmp/dsh-client-detach-test');
  assert.equal(fs.readFileSync(path.join(applyDir, 'payload'), 'utf8'), 'apply-detach\n');
  fs.rmSync(applyDir, { recursive: true, force: true });

  // dsh-chroot reads the WebUI chroot-timeout config, but DSH_CHROOT_TIMEOUT
  // still wins for a single invocation.
  function chrootDeadline(extraEnv) {
    const before = Math.floor(Date.now() / 1000);
    const result = runClient('dsh-chroot', ['--detach', 'echo chroot-ok'], extraEnv);
    const id = expectDetached(result, 'dsh-chroot --detach');
    const dir = laneJob('queue-chroot', id);
    assert.equal(fs.readFileSync(path.join(dir, 'kind'), 'utf8'), 'chroot\n');
    assert.equal(fs.readFileSync(path.join(dir, 'mode'), 'utf8'), 'app\n');
    const deadline = Number(fs.readFileSync(path.join(dir, 'deadline'), 'utf8').trim());
    const after = Math.floor(Date.now() / 1000);
    fs.rmSync(dir, { recursive: true, force: true });
    return { deadline, before, after };
  }

  let deadline = chrootDeadline();
  assert.ok(deadline.deadline - deadline.before >= 3595 && deadline.deadline - deadline.after <= 3605,
    'default chroot timeout should be 3600s');

  fs.writeFileSync(path.join(chan, 'chroot-timeout'), '7200\n');
  deadline = chrootDeadline();
  assert.ok(deadline.deadline - deadline.before >= 7195 && deadline.deadline - deadline.after <= 7205,
    'chroot-timeout config should be used');

  deadline = chrootDeadline({ DSH_CHROOT_TIMEOUT: '120' });
  assert.ok(deadline.deadline - deadline.before >= 115 && deadline.deadline - deadline.after <= 125,
    'DSH_CHROOT_TIMEOUT should override the config');
  fs.rmSync(path.join(chan, 'chroot-timeout'), { force: true });

  const badChroot = runClient('dsh-chroot', ['--detach', 'echo bad'], { DSH_JOB_DETACH: 'x' });
  assert.equal(badChroot.status, 2, badChroot.stderr || badChroot.stdout);
  assert.match(badChroot.stderr, /DSH_JOB_DETACH must be 0 or 1/);

  console.log('passed client detach and chroot timeout checks');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
