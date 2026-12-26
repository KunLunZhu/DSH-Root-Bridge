#!/usr/bin/env node
'use strict';

// Channel location is independent of DSH Go's runtime mode:
//   * DSH Go can use tawcroot (runtime/dev-view exists) or classic proot
//     (only runtime/rootfs exists).
//   * The worker now puts the queue under <rootfs>/root/.dsh-root.v3, which
//     both modes expose in the Ubuntu environment as /root/.dsh-root.v3.
//   * An existing dev-view channel from an older module is migrated once.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-channel-path-'));
const shell = spawnSync('mksh', ['-c', 'echo ok'], { encoding: 'utf8' }).status === 0 ? 'mksh' : 'sh';

function runFile(file) {
  const result = spawnSync(shell, [file], { encoding: 'utf8' });
  assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
  return result.stdout;
}

try {
  const worker = fs.readFileSync(path.join(repoRoot, 'dsh-rootd.sh'), 'utf8');
  assert.match(worker, /CHAN="\$ROOTFS\/root\/\$CHAN_NAME"/);
  assert.match(worker, /LEGACY_CHAN=""/);
  const client = fs.readFileSync(path.join(repoRoot, 'client', 'lib.sh'), 'utf8');
  assert.match(client, /\/root\/\.dsh-root\.v3/);
  assert.match(client, /\/dev\/\.dsh-root\.v3/);
  const sync = fs.readFileSync(path.join(repoRoot, 'lib', 'worker-sync.sh'), 'utf8');
  assert.match(sync, /migrate_legacy_channel\(\)/);
  assert.match(sync, /while \[ ! -d "\$ROOTFS\/root" \]/);
  const uninstall = fs.readFileSync(path.join(repoRoot, 'uninstall.sh'), 'utf8');
  assert.match(uninstall, /CHAN_CANON="\$ROOTFS\/root\/\$CHAN_NAME"/);

  // 1) proot-style layout without dev-view: create the rootfs channel and
  //    migrate an old dev-view channel in the same run.
  {
    const base = path.join(tmpRoot, 'proot');
    const rootfs = path.join(base, 'rootfs');
    const state = path.join(base, 'state');
    const chanName = '.dsh-root.v3';
    const legacy = path.join(base, 'runtime', 'dev-view', chanName);
    const legacyJob = path.join(legacy, 'done', 'old-job');
    fs.mkdirSync(path.join(rootfs, 'root'), { recursive: true });
    fs.mkdirSync(path.join(rootfs, 'usr', 'local', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(state, 'config'), { recursive: true });
    fs.mkdirSync(legacyJob, { recursive: true });
    fs.writeFileSync(path.join(legacyJob, 'rc'), '0\n');

    const script = path.join(base, 'harness.sh');
    fs.writeFileSync(script, [
      `. ${JSON.stringify(path.join(repoRoot, 'lib', 'paths.sh'))}`,
      `. ${JSON.stringify(path.join(repoRoot, 'lib', 'worker-sync.sh'))}`,
      `STATEDIR=${JSON.stringify(state)}`,
      `ROOTFS=${JSON.stringify(rootfs)}`,
      `CHAN_NAME=${JSON.stringify(chanName)}`,
      `CHAN="$ROOTFS/root/$CHAN_NAME"`,
      `LEGACY_CHAN=${JSON.stringify(legacy)}`,
      'QUEUE_ROOT="$CHAN/queue"',
      'QUEUE_CHROOT="$CHAN/queue-chroot"',
      'RUNNING="$CHAN/running"',
      'DONE="$CHAN/done"',
      'CHROOT_READY="$CHAN/chroot-ready"',
      'CHROOT_ROOT_READY="$CHAN/chroot-root-ready"',
      'ACCEL_MARKER="$CHAN/accel"',
      'BB=""',
      'APP_GROUPS=""',
      'log_msg() { :; }',
      'refresh_app_groups() { :; }',
      'detect_rootfs_context() { ROOTFS_CONTEXT=""; }',
      'setup_channel',
      'echo "queue=$([ -d "$QUEUE_ROOT" ] && echo yes || echo no)"',
      'echo "old_job=$([ -f "$CHAN/done/old-job/rc" ] && echo yes || echo no)"',
      `echo "legacy_gone=$([ ! -e ${JSON.stringify(legacy)} ] && echo yes || echo no)"`,
      'echo "alias=$(readlink "$STATEDIR/channel")"',
      'echo "rootfs_alias=$(readlink "$STATEDIR/rootfs")"',
      '',
    ].join('\n'));
    const out = runFile(script);
    const esc = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(out, /^queue=yes$/m);
    assert.match(out, /^old_job=yes$/m);
    assert.match(out, /^legacy_gone=yes$/m);
    assert.match(out, new RegExp('^alias=' + esc(path.join(rootfs, 'root', chanName)) + '$', 'm'));
    assert.match(out, new RegExp('^rootfs_alias=' + esc(rootfs) + '$', 'm'));
  }

  // 2) If both channels exist, migration must not overwrite the new channel
  //    or delete the legacy one.
  {
    const base = path.join(tmpRoot, 'both');
    const chanName = '.dsh-root.v3';
    const newChan = path.join(base, 'rootfs', 'root', chanName);
    const legacy = path.join(base, 'runtime', 'dev-view', chanName);
    fs.mkdirSync(newChan, { recursive: true });
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(newChan, 'new-marker'), 'new\n');
    fs.writeFileSync(path.join(legacy, 'old-marker'), 'old\n');
    const script = path.join(base, 'harness.sh');
    fs.writeFileSync(script, [
      `. ${JSON.stringify(path.join(repoRoot, 'lib', 'worker-sync.sh'))}`,
      `CHAN=${JSON.stringify(newChan)}`,
      `LEGACY_CHAN=${JSON.stringify(legacy)}`,
      'log_msg() { :; }',
      'migrate_legacy_channel',
      `echo "new=$([ -f ${JSON.stringify(path.join(newChan, 'new-marker'))} ] && echo yes || echo no)"`,
      `echo "old=$([ -f ${JSON.stringify(path.join(legacy, 'old-marker'))} ] && echo yes || echo no)"`,
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^new=yes$/m);
    assert.match(out, /^old=yes$/m);
  }

  console.log('passed channel path checks (' + shell + ')');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
