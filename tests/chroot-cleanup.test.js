#!/usr/bin/env node
'use strict';

// Exercise cleanup_chroot_owner()/retry_chroot_owner_cleanup() with a large
// changed-file set. The real Android failure was toybox find "-exec ... {} +"
// passing an argument list past ARG_MAX; this test requires the NUL list to be
// split into bounded xargs batches and requires failures to stay visible and
// be retried from the pending marker.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-chroot-cleanup-'));
const shell = spawnSync('mksh', ['-c', 'echo ok'], { encoding: 'utf8' }).status === 0 ? 'mksh' : 'sh';
const workerJobSource = fs.readFileSync(path.join(repoRoot, 'lib/worker-job.sh'), 'utf8');
const findBin = spawnSync('sh', ['-c', 'command -v find'], { encoding: 'utf8' }).stdout.trim();
const xargsBin = spawnSync('sh', ['-c', 'command -v xargs'], { encoding: 'utf8' }).stdout.trim();
const statBin = spawnSync('sh', ['-c', 'command -v stat'], { encoding: 'utf8' }).stdout.trim();
assert.ok(findBin, 'find is required for chroot-cleanup tests');
assert.ok(xargsBin, 'xargs is required for chroot-cleanup tests');
assert.ok(statBin, 'stat is required for chroot-cleanup tests');
assert.match(workerJobSource, /if ! cleanup_chroot_owner "\$jobdir"; then/,
  'run_job must observe cleanup failures');
assert.match(workerJobSource, /audit_reason=owner_cleanup_failed/,
  'cleanup failures must reach the audit reason');
assert.match(workerJobSource, /append_error_log "owner_cleanup_failed"/,
  'cleanup failures must reach the error log');
assert.match(fs.readFileSync(path.join(repoRoot, 'dsh-rootd.sh'), 'utf8'),
  /retry_chroot_owner_cleanup/,
  'worker startup must retry pending owner cleanup');
assert.match(fs.readFileSync(path.join(repoRoot, 'lib/worker-sync.sh'), 'utf8'),
  /retry_chroot_owner_cleanup/,
  'maintenance must retry pending owner cleanup');

const CONTEXT = 'u:object_r:app_data_file:s0:c77,c257,c512,c768';
const UIDGID = '10333:10333';

function fn(name) {
  const match = workerJobSource.match(new RegExp(name + '\\(\\) \\{[\\s\\S]*?\\n\\}'));
  assert.ok(match, name + ' missing from lib/worker-job.sh');
  return match[0];
}

function sleep(seconds) {
  const result = spawnSync('sleep', [String(seconds)]);
  assert.equal(result.status, 0, 'sleep failed');
}

function writeExecutable(file, content) {
  fs.writeFileSync(file, content);
  fs.chmodSync(file, 0o755);
}

function writeFakes(binDir) {
  fs.mkdirSync(binDir, { recursive: true });
  const common = [
    '#!/bin/sh',
    'count=$#',
    '[ "$count" -le 1000 ] || { echo "too-many-args:$count" >&2; exit 42; }',
    'bytes=0',
    'for a in "$@"; do',
    '  bytes=$((bytes + ${#a} + 1))',
    '  case "$a" in',
    '    *"$FAKE_FAIL_NAME"*)',
    '      if [ -n "$FAKE_FAIL_FLAG" ] && [ -f "$FAKE_FAIL_FLAG" ]; then',
    '        exit 44',
    '      fi',
    '      ;;',
    '  esac',
    'done',
    '[ "$bytes" -le 70000 ] || { echo "batch-too-big:$bytes" >&2; exit 43; }',
    'for a in "$@"; do printf \'%s\\0\' "$a"; done >> "$__LOG__"',
    'exit 0',
    '',
  ].join('\n');
  writeExecutable(path.join(binDir, 'fake-chown'), common.replace(
    '#!/bin/sh\ncount=',
    '#!/bin/sh\n[ "$1" = "-h" ] || { echo "chown missing -h" >&2; exit 40; }\n[ "$2" = "$FAKE_UIDGID" ] || { echo "chown wrong owner: $2" >&2; exit 41; }\nshift 2\ncount='
  ).replace('__LOG__', 'FAKE_LOG'));
  writeExecutable(path.join(binDir, 'fake-chcon'), common.replace(
    '#!/bin/sh\ncount=',
    '#!/bin/sh\n[ "$1" = "-h" ] || { echo "chcon missing -h" >&2; exit 50; }\n[ "$2" = "$FAKE_CONTEXT" ] || { echo "chcon wrong context: $2" >&2; exit 51; }\nshift 2\ncount='
  ).replace('__LOG__', 'FAKE_CONTEXT_LOG'));
}

function readLog(file) {
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file);
  const parts = raw.toString('utf8').split('\0');
  parts.pop();
  return parts;
}

function buildHarness(root, options) {
  const rootfs = options.rootfs;
  const state = options.state;
  const job = options.job;
  const binDir = path.join(root, 'fakebin');
  const chownLog = path.join(root, 'chown.log');
  const chconLog = path.join(root, 'chcon.log');
  const failFlag = path.join(root, 'fail-flag');
  writeFakes(binDir);
  const script = path.join(root, 'harness.sh');
  fs.writeFileSync(script, [
    'set -u',
    `ROOTFS=${JSON.stringify(rootfs)}`,
    `STATEDIR=${JSON.stringify(state)}`,
    `JOB=${JSON.stringify(job)}`,
    `MODDIR=${JSON.stringify(options.moddir || '')}`,
    'APP_UID=10333',
    'APP_GID=10333',
    `ROOTFS_CONTEXT=${JSON.stringify(options.context === undefined ? CONTEXT : options.context)}`,
    'log_msg() { printf "log: %s\\n" "$1"; }',
    'detect_rootfs_context() { :; }',
    'dsh_timing_add() { :; }',
    'dsh_elapsed_ms() { printf "0"; }',
    `FAKE_LOG=${JSON.stringify(chownLog)}`,
    `FAKE_CONTEXT_LOG=${JSON.stringify(chconLog)}`,
    `FAKE_FAIL_FLAG=${JSON.stringify(failFlag)}`,
    `FAKE_FAIL_NAME=${JSON.stringify(options.failName || 'poison-name')}`,
    `FAKE_UIDGID=${JSON.stringify(UIDGID)}`,
    `FAKE_CONTEXT=${JSON.stringify(CONTEXT)}`,
    `DSH_TEST_FIND=${JSON.stringify(findBin)}; export DSH_TEST_FIND`,
    `DSH_TEST_XARGS=${JSON.stringify(xargsBin)}; export DSH_TEST_XARGS`,
    `DSH_TEST_STAT=${JSON.stringify(options.stat || statBin)}; export DSH_TEST_STAT`,
    `DSH_TEST_CHOWN=${JSON.stringify(path.join(binDir, 'fake-chown'))}; export DSH_TEST_CHOWN`,
    `DSH_TEST_CHCON=${JSON.stringify(path.join(binDir, 'fake-chcon'))}; export DSH_TEST_CHCON`,
    'export FAKE_LOG FAKE_CONTEXT_LOG FAKE_FAIL_FLAG FAKE_FAIL_NAME FAKE_UIDGID FAKE_CONTEXT',
    fn('chroot_owner_apply_list'),
    fn('chroot_owner_restore_critical'),
    fn('chroot_owner_restore'),
    fn('chroot_owner_pending_record'),
    fn('cleanup_chroot_owner'),
    fn('retry_chroot_owner_cleanup'),
    'if [ "${1:-}" = "cleanup" ]; then',
    '  if cleanup_chroot_owner "$JOB"; then echo "cleanup_rc=0"; else echo "cleanup_rc=$?"; fi',
    'elif [ "${1:-}" = "retry" ]; then',
    '  retry_chroot_owner_cleanup; echo "retry_rc=$?"',
    'fi',
    `[ -f "$JOB/owner-marker" ] && echo marker_left=yes || echo marker_left=no`,
    `[ -d "$STATEDIR/chroot-owner-pending/${path.basename(job)}" ] && echo pending=yes || echo pending=no`,
    '',
  ].join('\n'));
  return { script, chownLog, chconLog, failFlag };
}

function makeJob(root, mode, contextStatus) {
  const job = path.join(root, 'job');
  fs.mkdirSync(job, { recursive: true });
  fs.writeFileSync(path.join(job, 'mode'), mode + '\n');
  fs.writeFileSync(path.join(job, 'stderr'), '');
  if (contextStatus !== undefined) {
    fs.writeFileSync(path.join(job, 'context-status'), contextStatus + '\n');
  }
  return job;
}

try {
  // 1) Large change set: every path is restored with bounded batches, names
  // with spaces/newlines survive, and files older than the marker are left
  // alone.
  {
    const root = path.join(tmpRoot, 'success');
    const rootfs = path.join(root, 'rootfs');
    const state = path.join(root, 'state');
    fs.mkdirSync(rootfs, { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    const oldFile = path.join(rootfs, 'old', 'old-file');
    fs.mkdirSync(path.dirname(oldFile), { recursive: true });
    fs.writeFileSync(oldFile, 'old\n');
    sleep(1.1);
    const job = makeJob(root, 'root');
    const marker = path.join(job, 'owner-marker');
    fs.writeFileSync(marker, '');
    sleep(1.1);
    const changed = [];
    for (let dir = 0; dir < 60; dir += 1) {
      const dirPath = path.join(rootfs, 'usr', 'lib', 'batch-' + dir, 'deep', 'nested');
      fs.mkdirSync(dirPath, { recursive: true });
      for (let i = 0; i < 20; i += 1) {
        const name = i % 5 === 0 ? `file with space ${dir}-${i}.txt` : `f${dir}-${i}.txt`;
        const file = path.join(dirPath, name);
        fs.writeFileSync(file, 'x\n');
        changed.push(file);
      }
    }
    const newlineFile = path.join(rootfs, 'tmp', 'line\nbreak.txt');
    fs.mkdirSync(path.dirname(newlineFile), { recursive: true });
    fs.writeFileSync(newlineFile, 'x\n');
    changed.push(newlineFile);
    const link = path.join(rootfs, 'tmp', 'link-to-new');
    fs.symlinkSync(newlineFile, link);
    changed.push(link);

    const h = buildHarness(root, { rootfs, state, job });
    const result = spawnSync(shell, [h.script, 'cleanup'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /^cleanup_rc=0$/m);
    assert.match(result.stdout, /^marker_left=no$/m);
    assert.match(result.stdout, /^pending=no$/m);
    const stderr = fs.readFileSync(path.join(job, 'stderr'), 'utf8');
    assert.equal(stderr, '', 'successful cleanup must not write warnings');
    const chowned = readLog(h.chownLog);
    const chconed = readLog(h.chconLog);
    const changedSet = new Set(changed);
    // Changed directories are matched too, so the log is a superset.
    assert.ok(chowned.length >= changed.length, 'chown must see every changed path');
    assert.ok(chconed.length >= changed.length, 'chcon must see every changed path');
    for (const file of changedSet) {
      assert.ok(chowned.includes(file), `chown missing ${file}`);
      assert.ok(chconed.includes(file), `chcon missing ${file}`);
    }
    assert.ok(!chowned.includes(oldFile), 'old file must not be chowned');
    assert.ok(!chconed.includes(oldFile), 'old file must not be chconed');
    assert.ok(chowned.includes(link), 'symlink must be passed with -h semantics');
    console.log('ok - large cleanup uses bounded batches and covers all paths');
  }

  // 2) A failed restore must report success=false, keep a pending marker, and
  // be recovered by maintenance retry.
  {
    const root = path.join(tmpRoot, 'retry');
    const rootfs = path.join(root, 'rootfs');
    const state = path.join(root, 'state');
    fs.mkdirSync(rootfs, { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    const inside = path.join(rootfs, 'etc');
    fs.mkdirSync(inside, { recursive: true });
    const files = [];
    for (let i = 0; i < 250; i += 1) {
      const file = path.join(inside, `conf ${i}.txt`);
      fs.writeFileSync(file, 'x\n');
      files.push(file);
    }
    const poison = path.join(inside, 'poison-name');
    fs.writeFileSync(poison, 'x\n');
    files.push(poison);
    const job = makeJob(root, 'root');
    const marker = path.join(job, 'owner-marker');
    fs.writeFileSync(marker, '');
    const oldTime = new Date(Date.now() - 86400000);
    fs.utimesSync(marker, oldTime, oldTime);
    const markerMtimeMs = fs.statSync(marker).mtimeMs;

    const h = buildHarness(root, { rootfs, state, job, failName: 'poison-name' });
    fs.writeFileSync(h.failFlag, 'fail\n');
    let result = spawnSync(shell, [h.script, 'cleanup'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /^cleanup_rc=1$/m);
    assert.match(result.stdout, /^marker_left=no$/m);
    assert.match(result.stdout, /^pending=yes$/m);
    const stderr = fs.readFileSync(path.join(job, 'stderr'), 'utf8');
    assert.match(stderr, /恢复文件归属或安全上下文失败/);
    assert.match(stderr, /已登记后台重试/);
    const pendingDir = path.join(state, 'chroot-owner-pending', path.basename(job));
    const pendingMarker = path.join(pendingDir, 'marker');
    assert.ok(fs.existsSync(pendingMarker), 'pending marker must be persisted');
    assert.equal(fs.statSync(pendingMarker).mtimeMs, markerMtimeMs,
      'pending marker must preserve the original cutoff mtime');
    assert.equal(fs.readFileSync(path.join(pendingDir, 'mode'), 'utf8').trim(), 'root');

    fs.rmSync(h.failFlag, { force: true });
    result = spawnSync(shell, [h.script, 'retry'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /^retry_rc=0$/m);
    assert.match(result.stdout, /^pending=no$/m);
    assert.match(result.stdout, /chroot owner cleanup recovered/);
    const chowned = readLog(h.chownLog);
    for (const file of files) {
      assert.ok(chowned.includes(file), `retry missing ${file}`);
    }
    console.log('ok - cleanup failure is visible and retried from the pending marker');
  }

  // 3) app mode with a successful SELinux domain switch stays a no-op; app
  // mode fallback only needs chcon.
  {
    const root = path.join(tmpRoot, 'app');
    const rootfs = path.join(root, 'rootfs');
    const state = path.join(root, 'state');
    fs.mkdirSync(rootfs, { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    const file = path.join(rootfs, 'file');
    fs.writeFileSync(file, 'x\n');
    const oldTime = new Date(Date.now() - 86400000);

    const jobOk = makeJob(path.join(root, 'ok'), 'app', 'app');
    const markerOk = path.join(jobOk, 'owner-marker');
    fs.writeFileSync(markerOk, '');
    fs.utimesSync(markerOk, oldTime, oldTime);
    const hOk = buildHarness(path.join(root, 'ok'), { rootfs, state, job: jobOk });
    let result = spawnSync(shell, [hOk.script, 'cleanup'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /^cleanup_rc=0$/m);
    assert.equal(readLog(hOk.chownLog).length, 0, 'app mode with context=app must not chown');
    assert.equal(readLog(hOk.chconLog).length, 0, 'app mode with context=app must not chcon');

    const jobFallback = makeJob(path.join(root, 'fallback'), 'app');
    const markerFallback = path.join(jobFallback, 'owner-marker');
    fs.writeFileSync(markerFallback, '');
    fs.utimesSync(markerFallback, oldTime, oldTime);
    const hFallback = buildHarness(path.join(root, 'fallback'), {
      rootfs, state, job: jobFallback,
    });
    result = spawnSync(shell, [hFallback.script, 'cleanup'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /^cleanup_rc=0$/m);
    assert.equal(readLog(hFallback.chownLog).length, 0, 'app fallback must not chown');
    const fallbackChcon = readLog(hFallback.chconLog);
    assert.ok(fallbackChcon.includes(file), 'app fallback must chcon');
    assert.ok(fallbackChcon.length >= 1, 'app fallback must chcon changed paths');
    console.log('ok - app mode skip/fallback behavior preserved');
  }

  // 4) DNS/hosts critical paths are repaired before the full scan, so a
  // later full-scan failure still leaves them usable. The full-scan failure
  // itself must still leave a pending marker for the maintenance retry.
  {
    const root = path.join(tmpRoot, 'critical');
    const rootfs = path.join(root, 'rootfs');
    const state = path.join(root, 'state');
    const moddir = path.join(root, 'mod');
    fs.mkdirSync(path.join(rootfs, 'etc'), { recursive: true });
    fs.mkdirSync(path.join(rootfs, 'run', 'systemd', 'resolve'), { recursive: true });
    fs.mkdirSync(path.join(rootfs, 'other'), { recursive: true });
    fs.mkdirSync(path.join(moddir, 'bin'), { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    const resolv = path.join(rootfs, 'etc', 'resolv.conf');
    fs.symlinkSync('../run/systemd/resolve/stub-resolv.conf', resolv);
    const hosts = path.join(rootfs, 'etc', 'hosts');
    fs.writeFileSync(hosts, '127.0.0.1 localhost\n');
    const stub = path.join(rootfs, 'run', 'systemd', 'resolve', 'stub-resolv.conf');
    fs.writeFileSync(stub, 'nameserver 192.168.1.1\n');
    fs.writeFileSync(path.join(rootfs, 'other', 'poison-name'), 'x\n');
    const helper = path.join(moddir, 'bin', 'dsh-chroot-helper');
    writeExecutable(helper, [
      '#!/bin/sh',
      'path=""',
      'while [ "$#" -gt 0 ]; do',
      '  case "$1" in',
      '    --path) shift; path=${1:-} ;;',
      '  esac',
      '  shift',
      'done',
      'case "$path" in',
      '  /etc/resolv.conf) printf "%s\\n" /run/systemd/resolve/stub-resolv.conf ;;',
      '  *) exit 1 ;;',
      'esac',
      '',
    ].join('\n'));
    const job = makeJob(root, 'root');
    const marker = path.join(job, 'owner-marker');
    fs.writeFileSync(marker, '');
    const oldTime = new Date(Date.now() - 86400000);
    fs.utimesSync(marker, oldTime, oldTime);
    const h = buildHarness(root, { rootfs, state, job, moddir, failName: 'poison-name' });
    fs.writeFileSync(h.failFlag, 'fail\n');
    const result = spawnSync(shell, [h.script, 'cleanup'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /^cleanup_rc=1$/m);
    assert.match(result.stdout, /^pending=yes$/m);
    const chowned = readLog(h.chownLog);
    for (const file of [
      path.join(rootfs, 'etc'),
      resolv,
      hosts,
      stub,
      path.join(rootfs, 'run', 'systemd', 'resolve'),
      path.join(rootfs, 'run', 'systemd'),
      path.join(rootfs, 'run'),
    ]) {
      assert.ok(chowned.includes(file), `critical fast repair missing ${file}`);
    }
    console.log('ok - critical DNS/hosts paths are restored before full cleanup');
  }

  // 5) when critical paths already have the right owner, the fast repair only
  // stats them and does not start chown/chcon processes.
  {
    const root = path.join(tmpRoot, 'critical-skip');
    const rootfs = path.join(root, 'rootfs');
    const state = path.join(root, 'state');
    fs.mkdirSync(path.join(rootfs, 'etc'), { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(rootfs, 'etc', 'resolv.conf'), 'nameserver 192.168.1.1\n');
    fs.writeFileSync(path.join(rootfs, 'etc', 'hosts'), '127.0.0.1 localhost\n');
    const fakeStat = path.join(root, 'fake-stat');
    writeExecutable(fakeStat, [
      '#!/bin/sh',
      '# skip -c and the format string',
      'shift 2',
      'for p in "$@"; do',
      '  printf "10333 10333 ignored %s\\n" "$p"',
      'done',
      '',
    ].join('\n'));
    const job = makeJob(root, 'root');
    const marker = path.join(job, 'owner-marker');
    fs.writeFileSync(marker, '');
    const future = new Date(Date.now() + 3600000);
    fs.utimesSync(marker, future, future);
    const h = buildHarness(root, {
      rootfs, state, job, context: '', stat: fakeStat,
    });
    const result = spawnSync(shell, [h.script, 'cleanup'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /^cleanup_rc=0$/m);
    assert.match(result.stdout, /^marker_left=no$/m);
    assert.equal(readLog(h.chownLog).length, 0, 'correct critical paths must not be chowned');
    assert.equal(readLog(h.chconLog).length, 0, 'correct critical paths must not be chconed');
    console.log('ok - critical fast repair skips chown/chcon when metadata is correct');
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log('passed chroot cleanup tests');
