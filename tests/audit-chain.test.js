#!/usr/bin/env node
'use strict';

// Optional audit hash-chain coverage: record fields, continuity, verification
// CLI, and tamper/state-anchor detection.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const auditLib = path.join(repoRoot, 'bin', 'dsh-audit');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-audit-chain-test-'));
const state = path.join(tmpRoot, 'state');
const config = path.join(state, 'config');
fs.mkdirSync(config, { recursive: true });
fs.writeFileSync(path.join(config, 'audit-chain'), '1\n');

function runAudit(job) {
  const script = `
STATEDIR=${JSON.stringify(state)}
AUDIT_LOG="$STATEDIR/audit.log"
AUDIT_CHAIN="$STATEDIR/audit.chain"
. "$1" || exit 1
shift
audit_job "$@"
`;
  const result = spawnSync('/bin/sh', ['-c', script, 'dsh-audit-chain-test', auditLib, job, '0', 'ok', ''], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

function makeJob(name, script) {
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'kind'), 'shell\n');
  fs.writeFileSync(path.join(dir, 'script'), script);
  fs.writeFileSync(path.join(dir, 'started'), '1000\n');
  fs.writeFileSync(path.join(dir, 'ended'), '1001\n');
  return dir;
}

function readAudit() {
  return fs.readFileSync(path.join(state, 'audit.log'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

function verify() {
  return spawnSync('/bin/sh', [auditLib, 'verify'], {
    encoding: 'utf8',
    env: { ...process.env, DSH_ROOT_STATEDIR: state },
  });
}

try {
  for (const name of ['a', 'b', 'c']) runAudit(makeJob('job-' + name, 'echo ' + name + '\n'));
  const entries = readAudit();
  assert.equal(entries.length, 3);
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    assert.equal(entry.chain_seq, i + 1);
    assert.equal(entry.chain_prev, i === 0 ? '-' : entries[i - 1].chain_hash);
    assert.match(entry.chain_hash, /^[0-9a-f]{64}$/);
    const line = fs.readFileSync(path.join(state, 'audit.log'), 'utf8')
      .split(/\r?\n/).filter(Boolean)[i];
    const marker = ',"chain_hash":"';
    assert.ok(line.endsWith('"}'));
    const base = line.slice(0, line.lastIndexOf(marker));
    assert.equal(crypto.createHash('sha256').update(base).digest('hex'), entry.chain_hash);
  }
  const chain = fs.readFileSync(path.join(state, 'audit.chain'), 'utf8').trim().split(/\s+/);
  assert.equal(chain[0], '3');
  assert.equal(chain[1], entries[2].chain_hash);
  assert.equal(fs.statSync(path.join(state, 'audit.chain')).mode & 0o777, 0o600);

  let result = verify();
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /audit-chain: ok records=3/);

  // Tampering with a record body breaks the hash.
  const logFile = path.join(state, 'audit.log');
  const original = fs.readFileSync(logFile, 'utf8');
  fs.writeFileSync(logFile, original.replace('"job":"job-b"', '"job":"job-X"'));
  result = verify();
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /hash mismatch|broken link/);
  fs.writeFileSync(logFile, original);

  // A plain JSON line inserted after the chain started must be rejected, not
  // silently skipped.
  fs.writeFileSync(logFile, original + '{"v":1,"job":"injected"}\n');
  result = verify();
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /unchained record after chain was enabled|record without chain fields/);
  fs.writeFileSync(logFile, original);

  // The anchor file must still exist once chained records exist.
  const chainFileEarly = path.join(state, 'audit.chain');
  const chainStateEarly = fs.readFileSync(chainFileEarly, 'utf8');
  fs.rmSync(chainFileEarly);
  result = verify();
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /state anchor is missing/);
  fs.writeFileSync(chainFileEarly, chainStateEarly);

  // Removing the oldest chained record is a truncation, not a normal roll.
  {
    const kept = original.split(/\r?\n/).filter(Boolean);
    fs.writeFileSync(logFile, kept.slice(1).join('\n') + '\n');
    result = verify();
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /anchor floor|broken link/);
    fs.writeFileSync(logFile, original);
  }

  // Removing a middle record breaks the sequence link.
  const lines = original.split(/\r?\n/).filter(Boolean);
  fs.writeFileSync(logFile, [lines[0], lines[2], ''].join('\n'));
  result = verify();
  assert.notEqual(result.status, 0);
  fs.writeFileSync(logFile, original);

  // A stale/tampered chain state anchor is caught even if the log is intact.
  const chainFile = path.join(state, 'audit.chain');
  const chainOriginal = fs.readFileSync(chainFile, 'utf8');
  fs.writeFileSync(chainFile, chainOriginal.replace(/[0-9a-f]/, '0') + '');
  fs.writeFileSync(chainFile, '9 ' + entries[2].chain_hash + '\n');
  result = verify();
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /state anchor/);
  fs.writeFileSync(chainFile, chainOriginal);

  // Rotation must advance the retained floor recorded in the anchor, so
  // normal rotation does not look like truncation.
  {
    const rotRoot = path.join(tmpRoot, 'rot');
    const rotState = path.join(rotRoot, 'state');
    const rotConfig = path.join(rotState, 'config');
    fs.mkdirSync(rotConfig, { recursive: true });
    fs.writeFileSync(path.join(rotConfig, 'audit-chain'), '1\n');
    fs.writeFileSync(path.join(rotConfig, 'audit-max-kb'), '64\n');
    fs.writeFileSync(path.join(rotConfig, 'audit-rotations'), '1\n');
    const rotHash = 'c'.repeat(64);
    const rotLine = 'x'.repeat(70 * 1024) + ',"chain_seq":10,"chain_prev":"' + 'a'.repeat(64) +
      '","chain_hash":"' + 'b'.repeat(64) + '"}\n';
    fs.writeFileSync(path.join(rotState, 'audit.log'), rotLine);
    fs.writeFileSync(path.join(rotState, 'audit.log.1'),
      '{"v":1,"chain_seq":8,"chain_prev":"' + 'd'.repeat(64) + '","chain_hash":"' + 'e'.repeat(64) + '"}\n');
    fs.writeFileSync(path.join(rotState, 'audit.chain'), '10 ' + rotHash + ' 8\n');
    const script = `
STATEDIR=${JSON.stringify(rotState)}
AUDIT_LOG="$STATEDIR/audit.log"
AUDIT_CHAIN="$STATEDIR/audit.chain"
. "$1" || exit 1
audit_prepare_log
`;
    const rot = spawnSync('/bin/sh', ['-c', script, 'dsh-audit-rot-test', auditLib], { encoding: 'utf8' });
    assert.equal(rot.status, 0, rot.stderr || rot.stdout);
    assert.equal(fs.readFileSync(path.join(rotState, 'audit.chain'), 'utf8').trim(),
      '10 ' + rotHash + ' 10');
  }

  // Turning the chain off and on again starts a new segment at seq=1 instead
  // of silently bridging an unchained gap. Legacy gaps must not break verify.
  {
    fs.rmSync(path.join(config, 'audit-chain'));
    runAudit(makeJob('job-gap', 'echo gap\n'));
    fs.writeFileSync(path.join(config, 'audit-chain'), '1\n');
    runAudit(makeJob('job-seg2', 'echo seg2\n'));
    const segEntries = readAudit();
    const seg = segEntries.at(-1);
    assert.equal(seg.chain_seq, 1);
    assert.equal(seg.chain_prev, '-');
    result = verify();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /^audit-chain: ok records=4$/m);
  }

  // Disabled chain keeps the legacy record shape.
  fs.rmSync(path.join(config, 'audit-chain'));
  runAudit(makeJob('job-off', 'echo off\n'));
  const last = readAudit().at(-1);
  assert.equal(Object.prototype.hasOwnProperty.call(last, 'chain_hash'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(last, 'chain_seq'), false);
  fs.writeFileSync(path.join(config, 'audit-chain'), '1\n');

  console.log('passed audit chain checks');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
