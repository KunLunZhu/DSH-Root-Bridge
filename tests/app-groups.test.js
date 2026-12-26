#!/usr/bin/env node
'use strict';

// Late-starting App process, supplementary groups and chroot-ready markers.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(repoRoot, 'lib', 'worker-sync.sh'), 'utf8');
const shell = spawnSync('mksh', ['-c', 'echo ok'], { encoding: 'utf8' }).status === 0 ? 'mksh' : 'sh';
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-app-groups-'));
const procRoot = path.join(tmpRoot, 'proc');
const state = path.join(tmpRoot, 'state');
const marker = path.join(state, 'chroot-ready');

function fn(name) {
  const match = source.match(new RegExp(name + '\\(\\) \\{[\\s\\S]*?\\n\\}'));
  assert.ok(match, name + ' missing from lib/worker-sync.sh');
  return match[0];
}

function appStatus(dir, uid, groups) {
  fs.mkdirSync(path.join(procRoot, dir), { recursive: true });
  fs.writeFileSync(path.join(procRoot, dir, 'status'),
    'Name:\tdsh_app\nUid:\t' + uid + '\t' + uid + '\t' + uid + '\t' + uid + '\n' +
    'Groups:\t' + groups.join(' ') + '\n');
}

try {
  fs.mkdirSync(procRoot, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  const fakeBB = path.join(tmpRoot, 'busybox');
  fs.writeFileSync(fakeBB, '#!/bin/sh\n[ "$1" = awk ] && shift\nexec /usr/bin/awk "$@"\n', { mode: 0o755 });

  const harness = [
    `APP_UID=10333`,
    `APP_GID=10333`,
    `APP_GROUPS=""`,
    `BB=${JSON.stringify(fakeBB)}`,
    `DSH_PROC_ROOT=${JSON.stringify(procRoot)}`,
    `STATEDIR=${JSON.stringify(state)}`,
    `CHROOT_READY=${JSON.stringify(marker)}`,
    `APP_GROUPS_NEXT_CHECK=0`,
    'log_msg() { :; }',
    'rootfs_stamp() { echo "stamp1"; }',
    fn('detect_app_groups'),
    fn('detect_app_context'),
    fn('refresh_app_groups'),
    fn('chroot_marker_ok'),
    fn('chroot_app_marker_ok'),
    'echo "empty_groups=${APP_GROUPS}"',
    // No App process yet: an existing old marker is not valid.
    'printf "1 stamp1\\n" > "$CHROOT_READY"',
    'chroot_app_marker_ok "$CHROOT_READY" && echo "old_marker=yes" || echo "old_marker=no"',
    // The App starts later: groups must be discovered and the marker invalidated.
    'echo "phase=started"',
    fn('detect_app_groups'),
    'APP_GROUPS=""',
    'printf "2 stamp1\\n" > "$CHROOT_READY"',
    // (process appears between the two refreshes below)
    `mkdir -p ${JSON.stringify(path.join(procRoot, '4242'))}`,
    `printf 'Uid:\\t10333\\t10333\\t10333\\t10333\\nGroups:\\t1079 3003 9997 20333 50333\\n' > ${JSON.stringify(path.join(procRoot, '4242', 'status'))}`,
    'refresh_app_groups',
    'echo "detected_groups=${APP_GROUPS}"',
    '[ -e "$CHROOT_READY" ] && echo "marker_after_groups=present" || echo "marker_after_groups=gone"',
    // A marker written by the probe records the group list fingerprint.
    'printf "2 stamp1 %s\\n" "$APP_GROUPS" > "$CHROOT_READY"',
    'chroot_app_marker_ok "$CHROOT_READY" && echo "grouped_marker=yes" || echo "grouped_marker=no"',
    // Groups changed: marker is invalidated again.
    'echo "phase=regrant"',
    `printf 'Uid:\\t10333\\t10333\\t10333\\t10333\\nGroups:\\t1079 9997 20333\\n' > ${JSON.stringify(path.join(procRoot, '4242', 'status'))}`,
    'refresh_app_groups',
    'echo "changed_groups=${APP_GROUPS}"',
    '[ -e "$CHROOT_READY" ] && echo "marker_after_change=present" || echo "marker_after_change=gone"',
    // A transient scan with no App process must not erase the last known list.
    'echo "phase=stopped"',
    `rm -rf ${JSON.stringify(procRoot)}/*`,
    'refresh_app_groups',
    'echo "kept_groups=${APP_GROUPS}"',
    // Multiple App processes: the lowest numeric PID is preferred so a
    // short-lived proot/client command cannot become APP_PID.
    'echo "phase=multi"',
    `rm -rf ${JSON.stringify(procRoot)}/*`,
    `mkdir -p ${JSON.stringify(path.join(procRoot, '900'))} ${JSON.stringify(path.join(procRoot, '10000'))}`,
    `printf 'Uid:\\t10333\\t10333\\t10333\\t10333\\nGroups:\\t1079 3003\\n' > ${JSON.stringify(path.join(procRoot, '900', 'status'))}`,
    `printf 'Uid:\\t10333\\t10333\\t10333\\t10333\\nGroups:\\t1079 9997\\n' > ${JSON.stringify(path.join(procRoot, '10000', 'status'))}`,
    'refresh_app_groups',
    'echo "multi_pid=${APP_PID}"',
    'echo "multi_groups=${APP_GROUPS}"',
    // App SELinux context: only usable when the categories match the rootfs.
    'ROOTFS_CONTEXT="u:object_r:app_data_file:s0:c77,c257,c512,c768"',
    'APP_PID=5151',
    'APP_CONTEXT=""',
    `mkdir -p ${JSON.stringify(path.join(procRoot, '5151', 'attr'))}`,
    `printf 'u:r:untrusted_app_27:s0:c77,c257,c512,c768' > ${JSON.stringify(path.join(procRoot, '5151', 'attr', 'current'))}`,
    'detect_app_context && echo "ctx_app=$APP_CONTEXT" || echo "ctx_app=none"',
    `printf 'u:r:ksu:s0:c77,c257,c512,c768' > ${JSON.stringify(path.join(procRoot, '5151', 'attr', 'current'))}`,
    'detect_app_context && echo "ctx_ksu=$APP_CONTEXT" || echo "ctx_ksu=none"',
    `printf 'u:r:untrusted_app_27:s0:c1' > ${JSON.stringify(path.join(procRoot, '5151', 'attr', 'current'))}`,
    'detect_app_context && echo "ctx_mismatch=$APP_CONTEXT" || echo "ctx_mismatch=none"',
    '',
  ].join('\n');
  const script = path.join(tmpRoot, 'harness.sh');
  fs.writeFileSync(script, harness);
  const result = spawnSync(shell, [script], { encoding: 'utf8' });
  assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
  const out = result.stdout;
  assert.match(out, /^empty_groups=$/m);
  assert.match(out, /^old_marker=no$/m);
  assert.match(out, /^detected_groups=1079,3003,9997,20333,50333$/m);
  assert.match(out, /^marker_after_groups=gone$/m);
  assert.match(out, /^grouped_marker=yes$/m);
  assert.match(out, /^changed_groups=1079,9997,20333$/m);
  assert.match(out, /^marker_after_change=gone$/m);
  assert.match(out, /^kept_groups=1079,9997,20333$/m);
  assert.match(out, /^multi_pid=900$/m);
  assert.match(out, /^multi_groups=1079,3003$/m);
  assert.match(out, /^ctx_app=u:r:untrusted_app_27:s0:c77,c257,c512,c768$/m);
  assert.match(out, /^ctx_ksu=none$/m);
  assert.match(out, /^ctx_mismatch=none$/m);
  console.log('passed app supplementary group and marker checks (' + shell + ')');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
