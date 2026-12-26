#!/usr/bin/env node
'use strict';

// Unit checks for the split worker libraries. Runs under mksh when available
// (the Android /system/bin/sh shell), so POSIX/mksh behavior is exercised.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-worker-units-'));
const shell = spawnSync('mksh', ['-c', 'echo ok'], { encoding: 'utf8' }).status === 0 ? 'mksh' : 'sh';

const sourceFiles = [
  'dsh-rootd.sh',
  'lib/worker-core.sh',
  'lib/worker-sync.sh',
  'lib/worker-job.sh',
].map((file) => fs.readFileSync(path.join(repoRoot, file), 'utf8')).join('\n');
const workerJobSource = fs.readFileSync(path.join(repoRoot, 'lib/worker-job.sh'), 'utf8');

assert.ok(!sourceFiles.includes('exec 3>&- 2>/dev/null'),
  'worker sources must not redirect subsequent job stderr to /dev/null');
assert.match(workerJobSource,
  /printf '%s %s %s %s %s %s\\n' "\$rc" "\$audit_status" "\$\{audit_reason:-none\}"/,
  'audit-pending marker must keep a non-empty reason field');
assert.match(workerJobSource, /job_file_limit_kb=\$\(load_job_file_limit_kb\)/,
  'each job must re-read the file-limit-kb config');
assert.match(workerJobSource, /ulimit -f "\$\(\(job_file_limit_kb \* 2\)\)"/,
  'job ulimit must use the per-job file limit');

function fn(name) {
  const match = sourceFiles.match(new RegExp(name + '\\(\\) \\{[\\s\\S]*?\\n\\}'));
  assert.ok(match, name + ' missing from worker sources');
  return match[0];
}

function runFile(file) {
  const result = spawnSync(shell, [file], { encoding: 'utf8' });
  assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
  return result.stdout;
}

try {
  // 1) rootfs_stamp / chroot_marker_ok / maintenance fast path / security check.
  {
    const root = path.join(tmpRoot, 'maint');
    const mod = path.join(root, 'mod');
    const rootfs = path.join(root, 'rootfs');
    const state = path.join(root, 'state');
    for (const dir of [
      path.join(mod, 'lib'), path.join(mod, 'share'), path.join(mod, 'client'),
      path.join(mod, 'bin'), path.join(rootfs, 'usr', 'bin'),
      path.join(rootfs, 'usr', 'local', 'bin'),
      path.join(rootfs, 'usr', 'local', 'lib', 'dshroot'),
      path.join(rootfs, 'usr', 'local', 'lib', 'dsh-accel'),
      path.join(rootfs, 'root', '.dsh', 'root-bridge-prompt'),
      state,
    ]) fs.mkdirSync(dir, { recursive: true });

    const modFiles = [
      'module.prop', 'dsh-rootd.sh', 'lib/paths.sh', 'lib/worker-core.sh', 'lib/worker-sync.sh',
      'lib/worker-job.sh', 'share/root-bridge-prompt.js', 'share/root-bridge-prompt.txt', 'client/lib.sh',
      'client/accel.sh', 'client/accel-policy', 'client/dsh-accel-shim',
      'client/dsh-root', 'client/dsh-apply', 'client/dsh-chroot', 'client/dsh-run',
      'accel-install.sh', 'chroot-run.sh', 'fix-fake-links.sh', 'bin/dsh-txn',
      'bin/dsh-done-clean', 'bin/dsh-audit', 'bin/dsh-chroot-helper',
    ];
    for (const file of modFiles) fs.writeFileSync(path.join(mod, file), file + '\n');
    fs.chmodSync(path.join(mod, 'bin', 'dsh-chroot-helper'), 0o755);
    fs.writeFileSync(path.join(rootfs, 'usr', 'bin', 'dpkg'), 'dpkg\n');
    for (const name of ['dsh-root', 'dsh-apply', 'dsh-chroot', 'dsh-run']) {
      fs.writeFileSync(path.join(rootfs, 'usr', 'local', 'bin', name), 'x\n', { mode: 0o755 });
      fs.chmodSync(path.join(rootfs, 'usr', 'local', 'bin', name), 0o755);
    }
    for (const name of ['lib.sh', 'accel.sh', 'accel-policy']) {
      fs.writeFileSync(path.join(rootfs, 'usr', 'local', 'lib', 'dshroot', name), 'x\n', { mode: 0o644 });
      fs.chmodSync(path.join(rootfs, 'usr', 'local', 'lib', 'dshroot', name), 0o644);
    }
    fs.writeFileSync(path.join(rootfs, 'usr', 'local', 'lib', 'dsh-accel', 'shim'), 'x\n', { mode: 0o755 });
    fs.chmodSync(path.join(rootfs, 'usr', 'local', 'lib', 'dsh-accel', 'shim'), 0o755);
    fs.writeFileSync(path.join(rootfs, 'root', '.dsh', 'root-bridge-prompt', 'index-v2.js'), 'x\n', { mode: 0o644 });
    fs.chmodSync(path.join(rootfs, 'root', '.dsh', 'root-bridge-prompt', 'index-v2.js'), 0o644);
    fs.writeFileSync(path.join(rootfs, 'root', '.dsh', 'root-bridge-prompt', 'prompt.txt'), 'x\n', { mode: 0o644 });
    fs.chmodSync(path.join(rootfs, 'root', '.dsh', 'root-bridge-prompt', 'prompt.txt'), 0o644);
    const cready = path.join(state, 'chroot-ready');
    const crready = path.join(state, 'chroot-root-ready');
    fs.writeFileSync(cready, 'old\n');
    fs.writeFileSync(crready, 'old\n');

    const count = path.join(root, 'calls');
    fs.writeFileSync(count, '');
    const script = path.join(root, 'harness.sh');
    fs.writeFileSync(script, [
      'NL=\'',
      '\'',
      `ROOTFS=${JSON.stringify(rootfs)}`,
      `MODDIR=${JSON.stringify(mod)}`,
      `STATEDIR=${JSON.stringify(state)}`,
      `MAINT_STAMP=${JSON.stringify(path.join(state, 'maintenance.stamp'))}`,
      `WORKER_MAINT_MARK=${JSON.stringify(path.join(state, 'worker.maint'))}`,
      `SECURITY_STATE=${JSON.stringify(path.join(state, 'security.state'))}`,
      `CHROOT_READY=${JSON.stringify(cready)}`,
      `CHROOT_ROOT_READY=${JSON.stringify(crready)}`,
      `APP_UID=0`,
      `APP_GID=0`,
      `APP_GROUPS=0`,
      'ROOTFS_CONTEXT=""',
      'detect_rootfs_context() { ROOTFS_CONTEXT=""; }',
      `CALLS=${JSON.stringify(count)}`,
      // CI runners are not root and cannot own files as 0:0. Pretend the
      // ownership columns are root:root while keeping real mode checks.
      'stat() {',
      '  if [ "$1" = "-c" ] && [ "$2" = "%u:%g %a" ]; then',
      '    sco_mode=$(/usr/bin/stat -c "%a" "$3" 2>/dev/null) || return 1',
      '    printf "0:0 %s\\n" "$sco_mode"',
      '    return 0',
      '  fi',
      '  /usr/bin/stat "$@"',
      '}',
      'refresh_accel_channel() { echo refresh >> "$CALLS"; }',
      'confirm_overlay_boot() { echo boot >> "$CALLS"; }',
      'rotate_worker_log() { echo rotate >> "$CALLS"; }',
      'install_clients() { echo install_clients >> "$CALLS"; }',
      'install_prompt_plugin() { echo install_prompt >> "$CALLS"; }',
      'remove_agents_note() { echo remove_agents >> "$CALLS"; }',
      'detect_app_groups() { :; }',
      'refresh_app_groups() { :; }',
      'maintain_chroot_ready() { echo maintain >> "$CALLS"; }',
      'ensure_accel_shims() { echo shims >> "$CALLS"; }',
      'retry_chroot_owner_cleanup() { :; }',
      fn('rootfs_stamp'),
      fn('chroot_marker_ok'),
      fn('chroot_app_marker_ok'),
      fn('maintenance_signature'),
      fn('write_maintenance_stamp'),
      fn('maintenance_stamp_matches'),
      fn('security_check_one'),
      fn('security_self_check'),
      fn('run_worker_maintenance'),
      'stamp=$(rootfs_stamp)',
      'echo "stamp=$stamp"',
      'expected=$(stat -c "%d %i" "$ROOTFS" | tr " " ":")',
      'dpkgino=$(stat -c %i "$ROOTFS/usr/bin/dpkg")',
      'echo "expected=$expected:$dpkgino"',
      'printf "2 %s 0\\n" "$stamp" > "$CHROOT_READY"',
      'printf "2 stale\\n" > "$CHROOT_ROOT_READY"',
      'chroot_app_marker_ok "$CHROOT_READY" && echo "marker_ok=yes" || echo "marker_ok=no"',
      'chroot_marker_ok "$CHROOT_ROOT_READY" && echo "stale_ok=yes" || echo "stale_ok=no"',
      'printf "2 %s\\n" "$stamp" > "$CHROOT_ROOT_READY"',
      'write_maintenance_stamp || exit 21',
      'maintenance_stamp_matches && echo "match=yes" || echo "match=no"',
      ': > "$CALLS"',
      'run_worker_maintenance',
      'echo "fast_calls=$(tr "\\n" "," < "$CALLS")"',
      '[ -f "$WORKER_MAINT_MARK" ] && echo "maint_mark=yes" || echo "maint_mark=no"',
      'printf "changed\\n" >> "$MODDIR/module.prop"',
      ': > "$CALLS"',
      'run_worker_maintenance',
      'echo "full_calls=$(tr "\\n" "," < "$CALLS")"',
      'grep -q "^ok=1$" "$SECURITY_STATE" && echo "security_ok=yes" || echo "security_ok=no"',
      'rm -f "$ROOTFS/usr/local/bin/dsh-root"',
      'security_self_check',
      'grep -q "^ok=0$" "$SECURITY_STATE" && echo "security_bad=yes" || echo "security_bad=no"',
      'rm -f "$ROOTFS/usr/bin/dpkg"',
      'case "$(rootfs_stamp)" in *:0) echo "missing_dpkg=yes" ;; *) echo "missing_dpkg=no" ;; esac',
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^stamp=\d+:\d+:\d+$/m);
    assert.match(out, /^marker_ok=yes$/m);
    assert.match(out, /^stale_ok=no$/m);
    assert.match(out, /^match=yes$/m);
    assert.match(out, /^fast_calls=refresh,boot,rotate,$/m, 'fast maintenance must skip heavy sync work');
    assert.match(out, /^maint_mark=yes$/m);
    assert.match(out, /^full_calls=.*install_clients.*install_prompt.*maintain.*shims.*$/m);
    assert.match(out, /^security_ok=yes$/m);
    assert.match(out, /^security_bad=yes$/m);
    assert.match(out, /^missing_dpkg=yes$/m);
  }

  // 2) pick_next_job priority, job input validation and optional chroot-root allowlist.
  {
    const root = path.join(tmpRoot, 'jobs');
    const state = path.join(root, 'state');
    const qRoot = path.join(root, 'queue');
    const qChroot = path.join(root, 'queue-chroot');
    for (const dir of [state, qRoot, qChroot, path.join(state, 'config')]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.mkdirSync(path.join(qRoot, 'root-job'));
    fs.mkdirSync(path.join(qChroot, 'chroot-job'));
    fs.mkdirSync(path.join(qRoot, 'bad:id'));
    const okJob = path.join(root, 'ok-job');
    fs.mkdirSync(okJob);
    fs.writeFileSync(path.join(okJob, 'kind'), 'shell\n');
    fs.writeFileSync(path.join(okJob, 'script'), 'echo ok\n');
    const symJob = path.join(root, 'sym-job');
    fs.mkdirSync(symJob);
    fs.writeFileSync(path.join(symJob, 'kind'), 'shell\n');
    fs.symlinkSync(path.join(okJob, 'script'), path.join(symJob, 'script'));
    const brokenSymJob = path.join(root, 'broken-sym-job');
    fs.mkdirSync(brokenSymJob);
    fs.writeFileSync(path.join(brokenSymJob, 'kind'), 'shell\n');
    fs.symlinkSync(path.join(root, 'does-not-exist'), path.join(brokenSymJob, 'script'));
    const bigJob = path.join(root, 'big-job');
    fs.mkdirSync(bigJob);
    fs.writeFileSync(path.join(bigJob, 'kind'), 'shell\n');
    fs.writeFileSync(path.join(bigJob, 'script'), 'x'.repeat(200));
    const badKind = path.join(root, 'bad-kind');
    fs.mkdirSync(badKind);
    fs.writeFileSync(path.join(badKind, 'kind'), 'unknown\n');
    const croot = path.join(root, 'croot-job');
    fs.mkdirSync(croot);
    fs.writeFileSync(path.join(croot, 'kind'), 'chroot\n');
    fs.writeFileSync(path.join(croot, 'script'), 'apt-get update\n');
    const semicolonJob = path.join(root, 'semicolon-job');
    fs.mkdirSync(semicolonJob);
    fs.writeFileSync(path.join(semicolonJob, 'script'), 'apt-get update; rm -rf /\n');
    const exactLimitJob = path.join(root, 'exact-limit-job');
    fs.mkdirSync(exactLimitJob);
    fs.writeFileSync(path.join(exactLimitJob, 'script'),
      'apt-get ' + 'x'.repeat(4096 - 'apt-get '.length - 1) + '\n');
    const paddedJob = path.join(root, 'padded-job');
    fs.mkdirSync(paddedJob);
    fs.writeFileSync(path.join(paddedJob, 'script'),
      'apt-get ' + 'a'.repeat(4100) + '; id\n');
    const otherJob = path.join(root, 'other-job');
    fs.mkdirSync(otherJob);
    fs.writeFileSync(path.join(otherJob, 'script'), 'echo hi\n');

    const script = path.join(root, 'harness.sh');
    fs.writeFileSync(script, [
      'NL=\'',
      '\'',
      `STATEDIR=${JSON.stringify(state)}`,
      `QUEUE_ROOT=${JSON.stringify(qRoot)}`,
      `QUEUE_CHROOT=${JSON.stringify(qChroot)}`,
      'JOB_SCRIPT_MAX_BYTES=100',
      'JOB_ENV_MAX_BYTES=100',
      'JOB_META_MAX_BYTES=1024',
      'JOB_PAYLOAD_MAX_BYTES=100',
      'log_msg() { :; }',
      'rm() { command rm "$@"; }',
      fn('pick_next_job'),
      fn('validate_job_file'),
      fn('validate_job_inputs'),
      fn('chroot_root_allowed'),
      'pick_next_job; echo "picked1=${PICKED_JOB##*/}"',
      `rm -rf ${JSON.stringify(path.join(qRoot, 'root-job'))}`,
      'pick_next_job; echo "picked2=${PICKED_JOB##*/}"',
      `validate_job_inputs ${JSON.stringify(okJob)} && echo "ok_valid=yes" || echo "ok_valid=no"`,
      `validate_job_inputs ${JSON.stringify(symJob)} && echo "sym_valid=yes" || echo "sym_valid=no"`,
      `validate_job_inputs ${JSON.stringify(brokenSymJob)} && echo "broken_valid=yes" || echo "broken_valid=no err=$VJI_ERROR"`,
      `validate_job_inputs ${JSON.stringify(bigJob)} && echo "big_valid=yes" || echo "big_valid=no err=$VJI_ERROR"`,
      `validate_job_inputs ${JSON.stringify(badKind)} && echo "badkind=yes" || echo "badkind=no"`,
      'chroot_root_allowed ' + JSON.stringify(croot) + ' && echo "allow_default=yes"',
      'echo "allow_active_default=$CHROOT_ROOT_ALLOW_ACTIVE"',
      'printf "apt-get \\n" > "$STATEDIR/config/chroot-root-allow"',
      'chroot_root_allowed ' + JSON.stringify(croot) + ' && echo "allow_prefix=yes" || echo "allow_prefix=no"',
      'echo "allow_active_prefix=$CHROOT_ROOT_ALLOW_ACTIVE"',
      'chroot_root_allowed ' + JSON.stringify(exactLimitJob) + ' && echo "allow_exact=yes" || echo "allow_exact=no"',
      'chroot_root_allowed ' + JSON.stringify(paddedJob) + ' && echo "allow_pad=yes" || echo "allow_pad=no err=$CHROOT_ROOT_ALLOW_ERROR"',
      'chroot_root_allowed ' + JSON.stringify(semicolonJob) + ' && echo "semicolon=yes" || echo "semicolon=no"',
      'chroot_root_allowed ' + JSON.stringify(otherJob) + ' && echo "other=yes" || echo "other=no"',
      'printf "# only a comment\\n" > "$STATEDIR/config/chroot-root-allow"',
      'chroot_root_allowed ' + JSON.stringify(otherJob) + ' && echo "empty_allow=yes" || echo "empty_allow=no"',
      'echo "allow_active_empty=$CHROOT_ROOT_ALLOW_ACTIVE"',
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^picked1=root-job$/m);
    assert.match(out, /^picked2=chroot-job$/m);
    assert.match(out, /^ok_valid=yes$/m);
    assert.match(out, /^sym_valid=no$/m);
    assert.match(out, /^broken_valid=no err=script must not be a symlink$/m);
    assert.match(out, /^big_valid=no err=script is larger than 100 bytes$/m);
    assert.match(out, /^badkind=no$/m);
    assert.match(out, /^allow_default=yes$/m);
    assert.match(out, /^allow_active_default=0$/m);
    assert.match(out, /^allow_prefix=yes$/m);
    assert.match(out, /^allow_active_prefix=1$/m);
    assert.match(out, /^allow_exact=yes$/m);
    assert.match(out, /^allow_pad=no err=.*超过白名单允许的 4096 字节$/m);
    assert.match(out, /^semicolon=no$/m);
    assert.match(out, /^other=no$/m);
    assert.match(out, /^empty_allow=yes$/m);
    assert.match(out, /^allow_active_empty=0$/m);
  }

  // 2b) Restart recovery must reject symlinked control files before writing
  // rc/stderr, and must not trust an implausible pgid.
  {
    const root = path.join(tmpRoot, 'recover');
    const qRoot = path.join(root, 'queue');
    const qChroot = path.join(root, 'queue-chroot');
    const running = path.join(root, 'running');
    const doneDir = path.join(root, 'done');
    const state = path.join(root, 'state');
    for (const dir of [qRoot, qChroot, running, doneDir, state]) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const victimQueued = path.join(root, 'victim-queued');
    const victimRunning = path.join(root, 'victim-running');
    fs.writeFileSync(victimQueued, 'ORIGINAL-QUEUED\n');
    fs.writeFileSync(victimRunning, 'ORIGINAL-RUNNING\n');

    const badQueued = path.join(qRoot, 'queued-bad');
    fs.mkdirSync(badQueued);
    fs.writeFileSync(path.join(badQueued, 'kind'), 'shell\n');
    fs.writeFileSync(path.join(badQueued, 'timeout'), '30\n');
    fs.writeFileSync(path.join(badQueued, 'script'), 'echo queued\n');
    fs.symlinkSync(victimQueued, path.join(badQueued, 'stderr'));

    const goodQueued = path.join(qRoot, 'queued-good');
    fs.mkdirSync(goodQueued);
    fs.writeFileSync(path.join(goodQueued, 'kind'), 'shell\n');
    fs.writeFileSync(path.join(goodQueued, 'timeout'), '30\n');
    fs.writeFileSync(path.join(goodQueued, 'script'), 'echo good\n');

    const badRunning = path.join(running, 'run-bad');
    fs.mkdirSync(badRunning);
    fs.writeFileSync(path.join(badRunning, 'kind'), 'shell\n');
    fs.writeFileSync(path.join(badRunning, 'started'), '1\n');
    fs.symlinkSync(victimRunning, path.join(badRunning, 'stderr'));
    fs.writeFileSync(path.join(root, 'pgid-value'), '999999\n');
    fs.symlinkSync(path.join(root, 'pgid-value'), path.join(badRunning, 'pgid'));

    const script = path.join(root, 'harness.sh');
    fs.writeFileSync(script, [
      `QUEUE_ROOT=${JSON.stringify(qRoot)}`,
      `QUEUE_CHROOT=${JSON.stringify(qChroot)}`,
      `RUNNING=${JSON.stringify(running)}`,
      `DONE=${JSON.stringify(doneDir)}`,
      `STATEDIR=${JSON.stringify(state)}`,
      'JOB_SCRIPT_MAX_BYTES=1048576',
      'JOB_ENV_MAX_BYTES=1048576',
      'JOB_META_MAX_BYTES=65536',
      'JOB_PAYLOAD_MAX_BYTES=134217728',
      'log_msg() { :; }',
      'audit_job() { :; }',
      'append_error_log() { :; }',
      'wait_group_gone() { :; }',
      'cleanup_chroot_tmp() { :; }',
      'cleanup_chroot_owner() { :; }',
      fn('sanitize_job_links'),
      fn('validate_job_file'),
      fn('validate_job_inputs'),
      fn('finish_bad_job'),
      fn('move_to_done'),
      fn('worker_self_pgid'),
      fn('recover_stale'),
      'recover_stale',
      `echo "queued_bad_rc=$(cat ${JSON.stringify(path.join(doneDir, 'queued-bad', 'rc'))} 2>/dev/null)"`,
      `echo "queued_bad_err=$(cat ${JSON.stringify(path.join(doneDir, 'queued-bad', 'stderr'))} 2>/dev/null)"`,
      `echo "queued_good_rc=$(cat ${JSON.stringify(path.join(doneDir, 'queued-good', 'rc'))} 2>/dev/null)"`,
      `echo "run_bad_rc=$(cat ${JSON.stringify(path.join(doneDir, 'run-bad', 'rc'))} 2>/dev/null)"`,
      `echo "run_bad_err=$(cat ${JSON.stringify(path.join(doneDir, 'run-bad', 'stderr'))} 2>/dev/null)"`,
      `[ -L ${JSON.stringify(path.join(doneDir, 'run-bad', 'stderr'))} ] && echo "run_bad_stderr_link=yes" || echo "run_bad_stderr_link=no"`,
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^queued_bad_rc=2$/m);
    assert.match(out, /^queued_bad_err=dsh-root: stderr must not be a symlink$/m);
    assert.match(out, /^queued_good_rc=126$/m);
    assert.match(out, /^run_bad_rc=125$/m);
    assert.match(out, /^run_bad_err=dsh-root: worker restarted while this job was running; state is unknown$/m);
    assert.match(out, /^run_bad_stderr_link=no$/m);
    assert.equal(fs.readFileSync(victimQueued, 'utf8'), 'ORIGINAL-QUEUED\n');
    assert.equal(fs.readFileSync(victimRunning, 'utf8'), 'ORIGINAL-RUNNING\n');
  }

  // 2c) output_limit_exceeded checks both streams with one stat call and
  // tolerates missing output files.
  {
    const root = path.join(tmpRoot, 'outlimit');
    const job = path.join(root, 'job');
    fs.mkdirSync(job, { recursive: true });
    fs.writeFileSync(path.join(job, 'stdout'), '12345');
    fs.writeFileSync(path.join(job, 'stderr'), '12345');
    const script = path.join(root, 'harness.sh');
    fs.writeFileSync(script, [
      `JOB=${JSON.stringify(job)}`,
      'MAX_OUTPUT_BYTES=10',
      fn('output_limit_exceeded'),
      'if output_limit_exceeded "$JOB"; then echo "limit_small=yes"; else echo "limit_small=no"; fi',
      'printf "12345678901" > "$JOB/stderr"',
      'if output_limit_exceeded "$JOB"; then echo "limit_big=yes"; else echo "limit_big=no"; fi',
      'rm -f "$JOB/stdout" "$JOB/stderr"',
      'if output_limit_exceeded "$JOB"; then echo "limit_missing=yes"; else echo "limit_missing=no"; fi',
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^limit_small=no$/m);
    assert.match(out, /^limit_big=yes$/m);
    assert.match(out, /^limit_missing=no$/m);
  }

  // 2d) validation uses one batched stat, and completed jobs left with an
  // audit-pending marker are audited again after a worker restart.
  {
    const root = path.join(tmpRoot, 'pending-audit');
    const doneDir = path.join(root, 'done');
    const job = path.join(root, 'job');
    fs.mkdirSync(job, { recursive: true });
    fs.writeFileSync(path.join(job, 'kind'), 'shell\n');
    fs.writeFileSync(path.join(job, 'script'), 'true\n');
    fs.writeFileSync(path.join(job, 'source'), 'cli\n');
    for (const id of ['job-a', 'job-b', 'job-c']) {
      const dir = path.join(doneDir, id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'kind'), 'shell\n');
      fs.writeFileSync(path.join(dir, 'script'), 'true\n');
      const pending = id === 'job-a' ? '0 ok none 0 0 0\n'
        : id === 'job-b' ? '7 failed exit 0 0 0\n'
        : '0 ok 0 0 0\n';
      fs.writeFileSync(path.join(dir, 'audit-pending'), pending);
    }
    const calls = path.join(root, 'calls');
    const statCalls = path.join(root, 'stat-calls');
    fs.writeFileSync(calls, '');
    fs.writeFileSync(statCalls, '');
    const script = path.join(root, 'harness.sh');
    fs.writeFileSync(script, [
      `DONE=${JSON.stringify(doneDir)}`,
      `CALLS=${JSON.stringify(calls)}`,
      `STAT_CALLS=${JSON.stringify(statCalls)}`,
      'JOB_META_MAX_BYTES=65536',
      'JOB_SCRIPT_MAX_BYTES=1048576',
      'JOB_ENV_MAX_BYTES=1048576',
      'JOB_PAYLOAD_MAX_BYTES=134217728',
      'stat() { printf "x\\n" >> "$STAT_CALLS"; /usr/bin/stat "$@"; }',
      fn('validate_job_file'),
      fn('validate_job_inputs'),
      fn('audit_pending_jobs'),
      'audit_job() { printf "%s|%s|%s|%s\\n" "${1##*/}" "$2" "$3" "$4" >> "$CALLS"; }',
      `validate_job_inputs ${JSON.stringify(job)} && echo "valid=yes" || echo "valid=no"`,
      'echo "stat_calls=$(wc -l < "$STAT_CALLS" | tr -d " ")"',
      'audit_pending_jobs',
      'cat "$CALLS"',
      `echo "pending_a=$([ -f ${JSON.stringify(path.join(doneDir, 'job-a', 'audit-pending'))} ] && echo yes || echo no)"`,
      `echo "pending_b=$([ -f ${JSON.stringify(path.join(doneDir, 'job-b', 'audit-pending'))} ] && echo yes || echo no)"`,
      `echo "pending_c=$([ -f ${JSON.stringify(path.join(doneDir, 'job-c', 'audit-pending'))} ] && echo yes || echo no)"`,
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^valid=yes$/m);
    assert.match(out, /^stat_calls=1$/m);
    assert.match(out, /^job-a\|0\|ok\|none$/m);
    assert.match(out, /^job-b\|7\|failed\|exit$/m);
    assert.match(out, /^job-c\|0\|ok\|none$/m);
    assert.match(out, /^pending_a=no$/m);
    assert.match(out, /^pending_b=no$/m);
    assert.match(out, /^pending_c=no$/m);
  }

  // 3) channel_layout_ok requires every queue subdirectory.
  {
    const root = path.join(tmpRoot, 'layout');
    const chan = path.join(root, 'chan');
    const qRoot = path.join(chan, 'queue');
    const qChroot = path.join(chan, 'queue-chroot');
    const running = path.join(chan, 'running');
    const done = path.join(chan, 'done');
    for (const dir of [qRoot, qChroot, running, done]) fs.mkdirSync(dir, { recursive: true });
    const script = path.join(root, 'run.sh');
    fs.writeFileSync(script, [
      `CHAN=${JSON.stringify(chan)}`,
      `QUEUE_ROOT=${JSON.stringify(qRoot)}`,
      `QUEUE_CHROOT=${JSON.stringify(qChroot)}`,
      `RUNNING=${JSON.stringify(running)}`,
      `DONE=${JSON.stringify(done)}`,
      fn('channel_layout_ok'),
      'channel_layout_ok && echo "layout_full=yes" || echo "layout_full=no"',
      `rmdir ${JSON.stringify(qChroot)}`,
      'channel_layout_ok && echo "layout_missing=yes" || echo "layout_missing=no"',
      `mkdir ${JSON.stringify(qChroot)}`,
      'channel_layout_ok && echo "layout_restored=yes" || echo "layout_restored=no"',
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^layout_full=yes$/m);
    assert.match(out, /^layout_missing=no$/m);
    assert.match(out, /^layout_restored=yes$/m);
  }

  // 4) watchdog recreates a vanished state directory and starts the worker again.
  {
    const root = path.join(tmpRoot, 'watchdog');
    const mod = path.join(root, 'mod');
    const bin = path.join(root, 'bin');
    const state = path.join(root, 'state');
    for (const dir of [mod, bin]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(mod, 'watchdog.sh'), fs.readFileSync(path.join(repoRoot, 'watchdog.sh')));
    fs.mkdirSync(path.join(mod, 'lib'), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, 'lib', 'paths.sh'), path.join(mod, 'lib', 'paths.sh'));
    fs.writeFileSync(path.join(mod, 'dsh-rootd.sh'), [
      '#!/bin/sh',
      'printf "worker\\n" >> "$DSH_ROOT_STATEDIR/fake-worker.log"',
      'exit 0',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(bin, 'busybox'), [
      '#!/bin/sh',
      'shift 3',
      'exec "$@"',
      '',
    ].join('\n'));
    fs.chmodSync(path.join(bin, 'busybox'), 0o755);
    const script = path.join(root, 'run.sh');
    fs.writeFileSync(script, [
      '#!/bin/sh',
      `export DSH_ROOT_STATEDIR=${JSON.stringify(state)}`,
      `export DSH_ROOT_BUSYBOX=${JSON.stringify(path.join(bin, 'busybox'))}`,
      'export DSH_ROOT_SH=/bin/sh',
      'export DSH_ROOT_WATCHDOG_SLEEP=0.2',
      `sh ${JSON.stringify(path.join(mod, 'watchdog.sh'))} >/dev/null 2>&1 &`,
      'wpid=$!',
      'i=0; while [ "$i" -lt 50 ] && [ ! -f "$DSH_ROOT_STATEDIR/fake-worker.log" ]; do sleep 0.1; i=$((i + 1)); done',
      '[ -f "$DSH_ROOT_STATEDIR/fake-worker.log" ] && echo "first_run=yes" || echo "first_run=no"',
      'rm -rf "$DSH_ROOT_STATEDIR"',
      'i=0; while [ "$i" -lt 50 ]; do',
      '  n=0; [ -f "$DSH_ROOT_STATEDIR/fake-worker.log" ] && n=$(wc -l < "$DSH_ROOT_STATEDIR/fake-worker.log" 2>/dev/null || echo 0)',
      '  [ "${n:-0}" -ge 2 ] && break',
      '  sleep 0.1; i=$((i + 1))',
      'done',
      '[ -d "$DSH_ROOT_STATEDIR" ] && echo "dir_recreated=yes" || echo "dir_recreated=no"',
      '[ "$(wc -l < "$DSH_ROOT_STATEDIR/fake-worker.log" 2>/dev/null || echo 0)" -ge 2 ] && echo "second_run=yes" || echo "second_run=no"',
      'kill "$wpid" 2>/dev/null',
      'sleep 0.1',
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^first_run=yes$/m);
    assert.match(out, /^dir_recreated=yes$/m);
    assert.match(out, /^second_run=yes$/m);
  }

  // file-limit-kb is validated and reloaded per job.
  {
    const root = path.join(tmpRoot, 'file-limit');
    const state = path.join(root, 'state');
    const cfg = path.join(state, 'config');
    const cfgFile = path.join(cfg, 'file-limit-kb');
    fs.mkdirSync(cfg, { recursive: true });
    const script = path.join(root, 'harness.sh');
    fs.writeFileSync(script, [
      `STATEDIR=${JSON.stringify(state)}`,
      'JOB_FILE_LIMIT_KB=524288',
      fn('load_job_file_limit_kb'),
      `CFG=${JSON.stringify(cfgFile)}`,
      'echo "default=$(load_job_file_limit_kb)"',
      `printf '1048576\\n' > "$CFG"`,
      'echo "valid=$(load_job_file_limit_kb)"',
      `printf '1023\\n' > "$CFG"`,
      'echo "small=$(load_job_file_limit_kb)"',
      `printf '16777217\\n' > "$CFG"`,
      'echo "large=$(load_job_file_limit_kb)"',
      `printf 'abc\\n' > "$CFG"`,
      'echo "invalid=$(load_job_file_limit_kb)"',
      'rm -f "$CFG"',
      'echo "missing=$(load_job_file_limit_kb)"',
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^default=524288$/m);
    assert.match(out, /^valid=1048576$/m);
    assert.match(out, /^small=524288$/m);
    assert.match(out, /^large=524288$/m);
    assert.match(out, /^invalid=524288$/m);
    assert.match(out, /^missing=524288$/m);
  }

  // chroot-timeout state config is mirrored into the app-readable channel.
  {
    const root = path.join(tmpRoot, 'chroot-timeout-sync');
    const state = path.join(root, 'state');
    const chan = path.join(root, 'chan');
    const cfg = path.join(state, 'config');
    fs.mkdirSync(cfg, { recursive: true });
    fs.mkdirSync(chan, { recursive: true });
    const script = path.join(root, 'harness.sh');
    fs.writeFileSync(script, [
      `STATEDIR=${JSON.stringify(state)}`,
      `CHAN=${JSON.stringify(chan)}`,
      fn('sync_chroot_timeout_channel'),
      `CFG=${JSON.stringify(path.join(cfg, 'chroot-timeout'))}`,
      'sync_chroot_timeout_channel',
      '[ -f "$CHAN/chroot-timeout" ] && echo "no_cfg=unexpected" || echo "no_cfg=absent"',
      `printf '0\\n' > "$CFG"`,
      'sync_chroot_timeout_channel',
      '[ -f "$CHAN/chroot-timeout" ] && echo "invalid_cfg=unexpected" || echo "invalid_cfg=absent"',
      `printf '7200\\n' > "$CFG"`,
      'sync_chroot_timeout_channel',
      'echo "valid_cfg=$(cat "$CHAN/chroot-timeout")"',
      'echo "valid_mode=$(stat -c %a "$CHAN/chroot-timeout")"',
      `printf '3600\\n' > "$CFG"`,
      'sync_chroot_timeout_channel',
      'echo "changed=$(cat "$CHAN/chroot-timeout")"',
      `rm -f "$CFG"`,
      `printf '1800\\n' > "$CHAN/chroot-timeout"`,
      'sync_chroot_timeout_channel',
      'echo "keep_channel_no_cfg=$(cat "$CHAN/chroot-timeout")"',
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^no_cfg=absent$/m);
    assert.match(out, /^invalid_cfg=absent$/m);
    assert.match(out, /^valid_cfg=7200$/m);
    assert.match(out, /^valid_mode=644$/m);
    assert.match(out, /^changed=3600$/m);
    assert.match(out, /^keep_channel_no_cfg=1800$/m);
  }

  console.log('passed worker unit checks (' + shell + ')');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
