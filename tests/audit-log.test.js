#!/usr/bin/env node
'use strict';

// Exercise bin/dsh-audit directly: field coverage, redaction, privacy
// defaults, txn metadata, and rotation/size bounds.

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const auditLib = path.join(repoRoot, 'bin', 'dsh-audit');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-audit-test-'));
const state = path.join(tmpRoot, 'state');
const config = path.join(state, 'config');
fs.mkdirSync(config, { recursive: true });

function runAudit(args, job) {
  const script = `
STATEDIR=${JSON.stringify(state)}
AUDIT_LOG="$STATEDIR/audit.log"
. "$1" || exit 1
shift
audit_job "$@"
`;
  const result = spawnSync(
    '/bin/sh',
    ['-c', script, 'dsh-audit-test', auditLib, job, ...args],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

function makeJob(name, files) {
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, value] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, file), value);
  }
  return dir;
}

function readAudit() {
  const file = path.join(state, 'audit.log');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

const scriptText = 'echo token=SECRET123 password=hunter2 --api-key=KEY999\n';
const shellJob = makeJob('job-shell', {
  kind: 'shell\n',
  script: scriptText,
  source: 'assistant\n',
  started: '1000\n',
  ended: '1012\n',
});

runAudit(['0', 'ok', ''], shellJob);
let entries = readAudit();
assert.equal(entries.length, 1);
const shell = entries[0];
assert.equal(shell.job, 'job-shell');
assert.equal(shell.channel, 'root');
assert.equal(shell.kind, 'shell');
assert.equal(shell.mode, 'root');
assert.equal(shell.status, 'ok');
assert.equal(shell.reason, 'none');
assert.equal(shell.rc, 0);
assert.equal(shell.duration, 12);
assert.equal(shell.source, 'assistant');
assert.equal(shell.cmd_hash, crypto.createHash('sha256').update(scriptText).digest('hex'));
assert.match(shell.cmd_summary, /token=\*\*\*/);
assert.match(shell.cmd_summary, /password=\*\*\*/);
assert.match(shell.cmd_summary, /--api-key=\*\*\*/);
assert.doesNotMatch(shell.cmd_summary, /SECRET123|hunter2|KEY999/);
assert.equal(Object.prototype.hasOwnProperty.call(shell, 'cmd_full'), false);
assert.equal(Object.prototype.hasOwnProperty.call(shell, 'env'), false);
assert.equal(Object.prototype.hasOwnProperty.call(shell, 'stdin'), false);
console.log('ok - shell audit record, hash, redaction, and privacy defaults');

const failJob = makeJob('job-fail', {
  kind: 'chroot\n',
  mode: 'root\n',
  script: 'dpkg -i /tmp/a.deb\n',
  started: '2000\n',
  ended: '2005\n',
});
runAudit(['124', 'failed', 'timeout', '1', '0', '0', '0', '0'], failJob);
entries = readAudit();
const failed = entries[entries.length - 1];
assert.equal(failed.channel, 'chroot');
assert.equal(failed.mode, 'root');
assert.equal(failed.status, 'failed');
assert.equal(failed.reason, 'timeout');
assert.equal(failed.timeout, true);
assert.equal(failed.output_limit, false);
console.log('ok - chroot timeout record and flags');

const txnDir = path.join(state, 'transactions', 'tx-1');
fs.mkdirSync(txnDir, { recursive: true });
fs.writeFileSync(path.join(txnDir, 'hash_after'), 'a'.repeat(64) + '\n');
const txnJob = makeJob('job-txn', {
  kind: 'txn\n',
  op: 'replace\n',
  target: '/system/etc/hosts\n',
  started: '3000\n',
  ended: '3001\n',
  stdout: 'txid=tx-1\nop=replace\ntarget=/system/etc/hosts\nhash_after=' + 'a'.repeat(64) + '\n',
});
runAudit(['0', 'ok', ''], txnJob);
entries = readAudit();
const txn = entries[entries.length - 1];
assert.equal(txn.kind, 'txn');
assert.equal(txn.txn_op, 'replace');
assert.equal(txn.txn_target, '/system/etc/hosts');
assert.equal(txn.txn_txid, 'tx-1');
assert.equal(txn.txn_hash, 'a'.repeat(64));
assert.equal(txn.source, 'unknown');
console.log('ok - txn op/target/txid/hash record');

fs.writeFileSync(path.join(config, 'audit-full-cmd'), '1\n');
const fullJob = makeJob('job-full', {
  kind: 'shell\n',
  script: 'echo hello\n',
  started: '4000\n',
  ended: '4000\n',
});
runAudit(['0', 'ok', ''], fullJob);
entries = readAudit();
const full = entries[entries.length - 1];
assert.equal(full.cmd_full, 'echo hello');
fs.rmSync(path.join(config, 'audit-full-cmd'), { force: true });
console.log('ok - full command only when explicitly enabled');

const queuedJob = makeJob('job-queued', {
  kind: 'shell\n',
  script: 'echo queued\n',
});
runAudit(['126', 'not_executed', 'worker_restart_queued', '0', '0', '0', '1', '1'], queuedJob);
entries = readAudit();
const queued = entries[entries.length - 1];
assert.equal(queued.status, 'not_executed');
assert.equal(queued.reason, 'worker_restart_queued');
assert.equal(queued.worker_restart, true);
assert.equal(queued.not_executed, true);
console.log('ok - queued restart record');

// Rotation and size bounds: 64 KiB limit, 2 rotations.
fs.writeFileSync(path.join(config, 'audit-max-kb'), '64\n');
fs.writeFileSync(path.join(config, 'audit-rotations'), '2\n');
fs.writeFileSync(path.join(state, 'audit.log'), 'x'.repeat(70 * 1024) + '\n');
fs.writeFileSync(path.join(state, 'audit.log.3'), 'old-rotation\n');
runAudit(['0', 'ok', ''], shellJob);
assert.equal(fs.existsSync(path.join(state, 'audit.log.1')), true);
assert.equal(fs.existsSync(path.join(state, 'audit.log.3')), false, 'rotation beyond configured count removed');
assert.ok(fs.statSync(path.join(state, 'audit.log')).size < 4096, 'fresh audit file stays small');
assert.ok(fs.statSync(path.join(state, 'audit.log.1')).size <= 70 * 1024 + 2);
const mode = fs.statSync(path.join(state, 'audit.log')).mode & 0o777;
assert.equal(mode, 0o600);
console.log('ok - rotation limit, cleanup, and 0600 permissions');

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log('passed audit log checks');
