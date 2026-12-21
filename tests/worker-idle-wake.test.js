#!/usr/bin/env node
'use strict';

// Regression test for the event-driven worker idle wake and conditional
// accel-shim installation added in v3.12.0.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const workerEntry = fs.readFileSync(path.join(repoRoot, 'dsh-rootd.sh'), 'utf8');
const workerSource = [
  workerEntry,
  fs.readFileSync(path.join(repoRoot, 'lib', 'worker-core.sh'), 'utf8'),
  fs.readFileSync(path.join(repoRoot, 'lib', 'worker-sync.sh'), 'utf8'),
  fs.readFileSync(path.join(repoRoot, 'lib', 'worker-job.sh'), 'utf8'),
].join('\n');
const idleCheckSource = fs.readFileSync(path.join(repoRoot, 'tests', 'device-idle-check.sh'), 'utf8');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-worker-idle-test-'));

function extractFunction(name) {
  const match = workerSource.match(new RegExp(name + '\\(\\) \\{[\\s\\S]*?\\n\\}'));
  assert.ok(match, name + ' missing from worker sources');
  return match[0];
}

function runSh(script) {
  const result = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

function writeExecutable(file, body) {
  fs.writeFileSync(file, body, { mode: 0o755 });
}

try {
  // The idle loop must block on the wake FIFO with a maintenance timeout,
  // never on the old 0.1s sleep polling loop.
  const mainLoop = workerEntry.slice(workerEntry.indexOf('while true; do'));
  assert.match(mainLoop, /read -r -t "\$MAINT_INTERVAL" wake_line <&3/);
  assert.equal(/sleep 0\.1/.test(mainLoop), false, 'idle loop still has sleep 0.1');
  assert.equal(/loop_count/.test(mainLoop), false, 'old loop_count maintenance is back');
  assert.match(mainLoop, /start_wake_helpers/);
  assert.match(workerSource, /inotifyd/);
  // The job monitor must not fork sleep/date per 50ms tick. It waits with the
  // builtin read -t on fd 4, uses SECONDS for the deadline, and checks both
  // output files with a single stat.
  assert.match(workerSource, /open_monitor_tick\(\)/);
  assert.match(workerSource, /monitor_sleep\(\)/);
  assert.match(workerSource, /read -r -t "\$ms_seconds" ms_tick <&4/);
  assert.match(workerSource, /monitor_deadline=\$\(\(SECONDS \+ remaining\)\)/);
  assert.match(workerSource, /stat -c %s "\$ole_job\/stdout" "\$ole_job\/stderr"/);
  assert.equal(/(^|\n)[ \t]*sleep 0\.05/.test(workerSource), false, 'job monitor still forks sleep 0.05');
  assert.match(workerEntry, /open_monitor_tick/);
  // The idle check must detach when launched through dsh-root, otherwise it
  // measures the worker's per-job monitor loop and reports a false failure.
  assert.match(idleCheckSource, /DSH_JOB_DIR/);
  assert.match(idleCheckSource, /DSH_CHROOT_ACTIVE/);
  assert.match(idleCheckSource, /DSH_IDLE_DETACHED/);
  assert.match(idleCheckSource, /setsid/);

  {
    const root = path.join(tmpRoot, 'wake');
    const state = path.join(root, 'state');
    const qRoot = path.join(root, 'queue');
    const qChroot = path.join(root, 'queue-chroot');
    const bin = path.join(root, 'bin');
    for (const dir of [state, qRoot, qChroot, bin]) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const inotifyStub = path.join(bin, 'inotifyd');
    writeExecutable(inotifyStub, [
      '#!/bin/sh',
      'printf "n\\tjob\\n"',
      'sleep 0.5',
      'exit 0',
      '',
    ].join('\n'));

    let setsid = '';
    for (const candidate of ['/usr/bin/setsid', '/bin/setsid']) {
      if (fs.existsSync(candidate)) {
        setsid = candidate;
        break;
      }
    }
    if (!setsid) {
      setsid = path.join(bin, 'setsid');
      writeExecutable(setsid, '#!/bin/sh\nexec "$@"\n');
    }

    const script = path.join(root, 'harness.sh');
    fs.writeFileSync(script, [
      'STATEDIR="$1"',
      'QUEUE_ROOT="$2"',
      'QUEUE_CHROOT="$3"',
      'WAKE_FIFO="$STATEDIR/worker.wake"',
      'WAKE_PIDFILE="$STATEDIR/worker.wake.pid"',
      'WORKER_STATE="$STATEDIR/worker.state"',
      'WAKE_HELPER_PID=""',
      'WAKE_MODE=poll',
      'WAKE_INOTIFYD="$4"',
      'WAKE_SETSID="$5"',
      'WAKE_SH=/bin/sh',
      'MAINT_INTERVAL=60',
      extractFunction('close_lock_fds'),
      extractFunction('wake_pid_is_helper'),
      extractFunction('stop_wake_helpers'),
      extractFunction('start_wake_helpers'),
      extractFunction('wake_helper_alive'),
      extractFunction('write_worker_state'),
      'start_wake_helpers',
      'echo "mode=$WAKE_MODE"',
      'echo "helper=$WAKE_HELPER_PID"',
      'echo "state_mode=$(sed -n \'s/^mode=//p\' "$WORKER_STATE" 2>/dev/null)"',
      '[ "$WAKE_MODE" = event ] || exit 11',
      '[ -n "$WAKE_HELPER_PID" ] || exit 12',
      'timeout 3 head -n 1 "$WAKE_FIFO" > "$STATEDIR/line" || exit 13',
      'echo "line=$(cat "$STATEDIR/line")"',
      'wake_helper_alive && echo helper_alive=yes || echo helper_alive=no',
      'stop_wake_helpers',
      'echo "mode_after=$WAKE_MODE"',
      '[ -e "$WAKE_FIFO" ] && echo fifo=present || echo fifo=gone',
      '[ -e "$WAKE_PIDFILE" ] && echo pidfile=present || echo pidfile=gone',
      '',
    ].join('\n'));
    const out = runSh(`sh ${JSON.stringify(script)} ${JSON.stringify(state)} ${JSON.stringify(qRoot)} ${JSON.stringify(qChroot)} ${JSON.stringify(inotifyStub)} ${JSON.stringify(setsid)}`);
    assert.match(out, /^mode=event$/m);
    assert.match(out, /^state_mode=event$/m);
    assert.match(out, /^line=n\tjob$/m);
    assert.match(out, /^mode_after=poll$/m);
    assert.match(out, /^fifo=gone$/m);
    assert.match(out, /^pidfile=gone$/m);
  }

  {
    const root = path.join(tmpRoot, 'accel');
    const modDir = path.join(root, 'mod');
    const rootfs = path.join(root, 'rootfs');
    const state = path.join(root, 'state');
    const shim = path.join(rootfs, 'usr', 'local', 'lib', 'dsh-accel', 'shim');
    const countFile = path.join(root, 'install-count');
    const stampSource = path.join(root, 'rootfs-stamp');
    fs.mkdirSync(path.join(modDir, 'client'), { recursive: true });
    fs.mkdirSync(path.dirname(shim), { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    for (const name of ['accel-install.sh', 'client/accel-policy', 'client/dsh-accel-shim']) {
      fs.writeFileSync(path.join(modDir, name), name + '\n');
    }
    fs.writeFileSync(shim, '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'chroot-ready'), '1 stamp\n');
    fs.writeFileSync(stampSource, 'stamp-1\n');

    const script = path.join(root, 'accel-harness.sh');
    fs.writeFileSync(script, [
      'MODDIR="$1"',
      'ROOTFS="$2"',
      'STATEDIR="$3"',
      'CHROOT_READY="$4"',
      'ACCEL_STAMP="$STATEDIR/accel-install.stamp"',
      'COUNT_FILE="$5"',
      'STAMP_SOURCE="$6"',
      'rootfs_stamp() { cat "$STAMP_SOURCE"; }',
      'install_accel_shims() {',
      '  echo install >> "$COUNT_FILE"',
      '  accel_stamp_value > "$ACCEL_STAMP"',
      '}',
      extractFunction('accel_stamp_value'),
      extractFunction('ensure_accel_shims'),
      'ensure_accel_shims',
      'ensure_accel_shims',
      'echo "after_same=$(wc -l < "$COUNT_FILE" 2>/dev/null || echo 0)"',
      'printf "stamp-2\\n" > "$STAMP_SOURCE"',
      'ensure_accel_shims',
      'echo "after_change=$(wc -l < "$COUNT_FILE" 2>/dev/null || echo 0)"',
      'rm -f "$ROOTFS/usr/local/lib/dsh-accel/shim"',
      'ensure_accel_shims',
      'echo "after_missing_shim=$(wc -l < "$COUNT_FILE" 2>/dev/null || echo 0)"',
      '',
    ].join('\n'));
    const out = runSh(`sh ${JSON.stringify(script)} ${JSON.stringify(modDir)} ${JSON.stringify(rootfs)} ${JSON.stringify(state)} ${JSON.stringify(path.join(root, 'chroot-ready'))} ${JSON.stringify(countFile)} ${JSON.stringify(stampSource)}`);
    assert.match(out, /^after_same=1$/m, 'same stamp should not reinstall accel shims');
    assert.match(out, /^after_change=2$/m, 'rootfs change should reinstall accel shims');
    assert.match(out, /^after_missing_shim=3$/m, 'missing shim should reinstall accel shims');
  }

  console.log('passed worker idle wake checks');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
