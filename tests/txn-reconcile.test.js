#!/usr/bin/env node
'use strict';

// Crash reconciliation for file transactions left in `prepared` (or a crash
// during rollback) after a worker restart.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(repoRoot, 'bin', 'dsh-txn'), 'utf8');
const shell = spawnSync('mksh', ['-c', 'echo ok'], { encoding: 'utf8' }).status === 0 ? 'mksh' : 'sh';
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-txn-reconcile-'));
const txRoot = path.join(tmpRoot, 'transactions');
const targets = path.join(tmpRoot, 'targets');
fs.mkdirSync(txRoot, { recursive: true });
fs.mkdirSync(targets, { recursive: true });

function fn(name) {
  const match = source.match(new RegExp(name + '\\(\\) \\{[\\s\\S]*?\\n\\}'));
  assert.ok(match, name + ' missing from bin/dsh-txn');
  return match[0];
}

function sha(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function tx(name, fields) {
  const dir = path.join(txRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'backup') fs.writeFileSync(path.join(dir, 'backup'), value);
    else fs.writeFileSync(path.join(dir, key), value + '\n');
  }
  return dir;
}

function target(name, content) {
  const file = path.join(targets, name);
  fs.writeFileSync(file, content);
  return file;
}

const before = 'before\n';
const after = 'after\n';
const txReplaceAfter = tx('replace-after', {
  status: 'prepared', op: 'replace', target: target('replace-after', after),
  hash_before: sha(before), hash_after: sha(after), backup: before,
});
const txReplaceBefore = tx('replace-before', {
  status: 'prepared', op: 'replace', target: target('replace-before', before),
  hash_before: sha(before), hash_after: sha(after), backup: before,
});
const txReplaceConflict = tx('replace-conflict', {
  status: 'prepared', op: 'replace', target: target('replace-conflict', 'changed\n'),
  hash_before: sha(before), hash_after: sha(after), backup: before,
});
const txDeleteAfter = tx('delete-after', {
  status: 'prepared', op: 'delete', target: path.join(targets, 'delete-after'),
  hash_before: sha(before), hash_after: 'deleted', backup: before,
});
const txDeleteBefore = tx('delete-before', {
  status: 'prepared', op: 'delete', target: target('delete-before', before),
  hash_before: sha(before), hash_after: 'deleted', backup: before,
});
const txRolled = tx('rolled-after-restore', {
  status: 'committed', op: 'replace', target: target('rolled-after-restore', before),
  hash_before: sha(before), hash_after: sha(after), backup: before,
});
const txBadBackup = tx('bad-backup', {
  status: 'prepared', op: 'replace', target: target('bad-backup', after),
  hash_before: sha(before), hash_after: sha(after), backup: 'not the before image\n',
});

try {
  const script = path.join(tmpRoot, 'harness.sh');
  fs.writeFileSync(script, [
    `TXROOT=${JSON.stringify(txRoot)}`,
    'TX=""',
    'resolve_allowed() { case "$1" in /*) RESOLVED=$1; return 0 ;; *) return 1 ;; esac; }',
    fn('hash_file'),
    fn('write_status'),
    fn('reconcile_transactions'),
    'reconcile_transactions',
    '',
  ].join('\n'));
  const result = spawnSync(shell, [script], { encoding: 'utf8' });
  assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
  const statusOf = (dir) => fs.readFileSync(path.join(dir, 'status'), 'utf8').trim();
  assert.equal(statusOf(txReplaceAfter), 'committed');
  assert.equal(statusOf(txReplaceBefore), 'aborted');
  assert.equal(statusOf(txReplaceConflict), 'conflict');
  assert.equal(statusOf(txDeleteAfter), 'committed');
  assert.equal(statusOf(txDeleteBefore), 'aborted');
  assert.equal(statusOf(txRolled), 'rolled_back');
  assert.equal(statusOf(txBadBackup), 'conflict');
  assert.ok(fs.existsSync(path.join(txReplaceConflict, 'backup')), 'conflict must keep its backup');
  assert.ok(fs.existsSync(path.join(txBadBackup, 'backup')));
  assert.match(result.stdout, /^reconciled=7$/m);
  console.log('passed transaction crash reconcile checks (' + shell + ')');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

// Safety regressions that are independent of crash reconciliation:
// delete must re-check the target after taking the backup, transaction ids
// must not clobber an existing transaction, and the payload limit must match
// the worker's DSH_ROOT_PAYLOAD_MAX_BYTES knob.
{
  const safetyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-txn-safety-'));
  try {
    {
      const work = path.join(safetyRoot, 'delete');
      const state = path.join(work, 'state');
      const txRootSafety = path.join(state, 'transactions');
      const jobDir = path.join(work, 'job');
      const target = path.join(work, 'target');
      fs.mkdirSync(txRootSafety, { recursive: true });
      fs.mkdirSync(jobDir, { recursive: true });
      fs.writeFileSync(target, 'before\n');
      const script = path.join(work, 'harness.sh');
      fs.writeFileSync(script, [
        `STATEDIR=${JSON.stringify(state)}`,
        `TXROOT=${JSON.stringify(txRootSafety)}`,
        `OVROOT=${JSON.stringify(path.join(state, 'overlay'))}`,
        `KEEP_FILE=${JSON.stringify(path.join(state, 'config', 'txn-keep'))}`,
        'DEFAULT_KEEP=20',
        `JOB=${JSON.stringify(jobDir)}`,
        `raw_target=${JSON.stringify(target)}`,
        'op=delete',
        'allow_empty=0',
        'TX=""',
        'TXID=""',
        'RESOLVED=""',
        'MODE=""',
        'OWNER_UID=""',
        'OWNER_GID=""',
        'CONTEXT=""',
        'LINKS=""',
        'HASH_BEFORE=""',
        'HASH_AFTER=""',
        'XATTRS_ORIG=""',
        'err() { printf "dsh-txn: %s\\n" "$*" >&2; }',
        'fail() { err "$*"; exit 1; }',
        'prune_transactions() { :; }',
        'sync() { :; }',
        'resolve_allowed() { RESOLVED=$1; return 0; }',
        fn('hash_file'),
        fn('xattrs_of'),
        fn('new_txid'),
        fn('create_tx'),
        fn('write_tx_field'),
        fn('record_meta'),
        fn('write_status'),
        fn('load_meta'),
        fn('meta_matches'),
        fn('validate_target'),
        fn('do_delete'),
        'backup_target() {',
        '  cp -p "$RESOLVED" "$TX/backup" 2>/dev/null || return 1',
        '  bk_hash=$(hash_file "$TX/backup") || return 1',
        '  [ "$bk_hash" = "$HASH_BEFORE" ] || return 1',
        '  xattrs_of "$RESOLVED" > "$TX/xattrs.before" 2>/dev/null',
        '  printf "raced\\n" >> "$RESOLVED"',
        '  return 0',
        '}',
        'do_delete',
        '',
      ].join('\n'));
      const result = spawnSync(shell, [script], { encoding: 'utf8' });
      assert.notEqual(result.status, 0, 'delete must abort after the target changes');
      assert.ok(fs.existsSync(target), 'target must not be removed after the race');
      assert.equal(fs.readFileSync(target, 'utf8'), 'before\nraced\n');
      const txDirs = fs.readdirSync(txRootSafety).filter((name) =>
        fs.statSync(path.join(txRootSafety, name)).isDirectory());
      assert.equal(txDirs.length, 1, 'one transaction directory expected');
      assert.equal(fs.readFileSync(path.join(txRootSafety, txDirs[0], 'status'), 'utf8').trim(), 'failed');
    }

    {
      const collideRoot = path.join(safetyRoot, 'collide');
      const txRootCollide = path.join(collideRoot, 'transactions');
      fs.mkdirSync(path.join(txRootCollide, 'fixed'), { recursive: true });
      fs.writeFileSync(path.join(txRootCollide, 'fixed', 'keep'), 'keep\n');
      const script = path.join(collideRoot, 'harness.sh');
      fs.writeFileSync(script, [
        `TXROOT=${JSON.stringify(txRootCollide)}`,
        'TX=""',
        'TXID=""',
        'new_txid() { printf "fixed\\n"; }',
        fn('create_tx'),
        'if create_tx; then echo "create=ok"; else echo "create=fail"; fi',
        'if [ "$(cat "$TXROOT/fixed/keep" 2>/dev/null)" = "keep" ]; then echo "keep=yes"; else echo "keep=no"; fi',
        '',
      ].join('\n'));
      const result = spawnSync(shell, [script], { encoding: 'utf8' });
      assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
      assert.match(result.stdout, /^create=fail$/m);
      assert.match(result.stdout, /^keep=yes$/m);
    }

    {
      const payloadRoot = path.join(safetyRoot, 'payload');
      const jobDir = path.join(payloadRoot, 'job');
      fs.mkdirSync(jobDir, { recursive: true });
      fs.writeFileSync(path.join(jobDir, 'payload'), '01234567890');
      const script = path.join(payloadRoot, 'harness.sh');
      fs.writeFileSync(script, [
        `JOB=${JSON.stringify(jobDir)}`,
        'allow_empty=0',
        'DSH_ROOT_PAYLOAD_MAX_BYTES=10',
        'fail() { printf "%s\\n" "$*" >&2; exit 1; }',
        fn('validate_payload'),
        '( validate_payload "$JOB/payload" ) 2>"$JOB/err"',
        'rc=$?',
        'echo "payload_rc=$rc"',
        'cat "$JOB/err"',
        '',
      ].join('\n'));
      const result = spawnSync(shell, [script], { encoding: 'utf8' });
      assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
      assert.match(result.stdout, /^payload_rc=1$/m);
      assert.match(result.stdout, /payload is larger than 10 bytes/);
    }

    console.log('passed transaction delete/ID/payload safety checks (' + shell + ')');
  } finally {
    fs.rmSync(safetyRoot, { recursive: true, force: true });
  }
}
