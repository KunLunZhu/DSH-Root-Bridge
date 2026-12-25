#!/usr/bin/env node
'use strict';

// Static guard for the v3.16 trusted chroot boundary:
// - the chroot runner must use the module-owned helper for both modes;
// - no rootfs setpriv/env/readlink is executed before the privilege drop;
// - the helper source must implement capability drop + seccomp.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const runner = read('chroot-run.sh');
assert.match(runner, /HELPER="\$CR_MODDIR\/bin\/dsh-chroot-helper"/);
assert.match(runner, /"\$HELPER" exec --mode app --rootfs/);
assert.match(runner, /"\$HELPER" exec --mode root --rootfs/);
assert.match(runner, /job_skip_env=\$\{6:-0\}/);
assert.match(runner, /if \[ "\$4" != 1 \]; then/);
assert.match(runner, /DEBIAN_FRONTEND=noninteractive/);
assert.doesNotMatch(runner, /setpriv/);
assert.doesNotMatch(runner, /\/usr\/bin\/env/);
assert.doesNotMatch(runner, /chroot "\$probe_root"/);
assert.match(runner, /"\$HELPER" protect -- \/system\/bin\/sh/);

const workerJob = read('lib/worker-job.sh');
assert.match(workerJob, /CHROOT_ROOT_ALLOW_ACTIVE=0/);
assert.match(workerJob, /CHROOT_ROOT_ALLOW_ACTIVE=1/);
assert.match(workerJob, /chroot_skip_env=1/);
assert.match(workerJob, /"\$chroot_skip_env"/);
assert.equal((workerJob.match(/fix_rootfs_fake_links/g) || []).length, 1,
  'the full fake-link scan must be called exactly once, from the chroot job path');
assert.ok(workerJob.indexOf('fix_rootfs_fake_links') < workerJob.indexOf('maintain_chroot_ready'),
  'the lazy fake-link repair must run before the chroot probe/marker check');
assert.ok(workerJob.indexOf('fix_rootfs_fake_links') < workerJob.indexOf('monitor_deadline=$((SECONDS + remaining))'),
  'the lazy repair must finish before the job monitor deadline is armed');
assert.match(workerJob, /deadline=\$\(\(deadline \+ fix_elapsed\)\)/,
  'repair time must be added back to the chroot job deadline');

const workerSync = read('lib/worker-sync.sh');
const probePrepare = workerSync.match(/probe_chroot_prepare\(\) \{[\s\S]*?\n\}/);
assert.ok(probePrepare, 'probe_chroot_prepare missing');
assert.doesNotMatch(probePrepare[0], /\bfix_rootfs_fake_links\b/,
  'worker ready/probe must not run the full rootfs fake-link scan');
assert.match(probePrepare[0], /fix_probe_fake_links/,
  'probe should only repair the few paths it executes');

const helper = read('src/dsh-chroot-helper.c');
assert.match(helper, /PR_SET_NO_NEW_PRIVS/);
assert.match(helper, /PR_SET_SECCOMP/);
assert.match(helper, /SYS_capset/);
assert.match(helper, /setresuid/);
assert.match(helper, /chroot_into\(rootfs\)/);
assert.match(helper, /__NR_ptrace/);
assert.match(helper, /__NR_process_vm_readv/);
assert.match(helper, /fix-links/);
assert.match(helper, /tawcroot:link:/);
for (const nr of ['__NR_userfaultfd', '__NR_bpf', '__NR_perf_event_open',
  '__NR_keyctl', '__NR_io_uring_setup', '__NR_open_by_handle_at',
  '__NR_unshare', '__NR_setns']) {
  assert.match(helper, new RegExp(`\\b${nr}\\b`), `seccomp filter must reference ${nr}`);
}

const install = read('accel-install.sh');
assert.doesNotMatch(install, /chroot "\$ROOTFS"/);
assert.match(install, /resolve_guest_path/);

assert.ok(fs.existsSync(path.join(repoRoot, 'bin', 'dsh-chroot-helper')));
assert.ok((fs.statSync(path.join(repoRoot, 'bin', 'dsh-chroot-helper')).mode & 0o111) !== 0);

console.log('passed chroot boundary checks');
