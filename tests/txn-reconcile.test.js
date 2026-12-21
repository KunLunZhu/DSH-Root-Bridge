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
