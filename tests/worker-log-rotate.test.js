#!/usr/bin/env node
'use strict';

// Regression test for worker.log size-based rotation helpers in the worker libs.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const workerSource = [
  path.join(repoRoot, 'dsh-rootd.sh'),
  path.join(repoRoot, 'lib', 'worker-core.sh'),
  path.join(repoRoot, 'lib', 'worker-sync.sh'),
  path.join(repoRoot, 'lib', 'worker-job.sh'),
].map((file) => fs.readFileSync(file, 'utf8')).join('\n');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-worker-log-test-'));

function extractFunction(name) {
  const match = workerSource.match(new RegExp(name + '\\(\\) \\{[\\s\\S]*?\\n\\}'));
  assert.ok(match, name + ' missing from worker sources');
  return match[0];
}

const helperSource = [
  extractFunction('load_worker_log_limit'),
  extractFunction('rotate_worker_log'),
  'log_msg() {',
  '  printf \'%s\\n\' "$*" >> "$LOG"',
  '}',
].join('\n');

function runRotate(logPath, cfgPath) {
  const script = path.join(tmpRoot, 'run.sh');
  fs.writeFileSync(script, [
    'LOG="$1"',
    'WORKER_LOG_CFG="$2"',
    helperSource,
    '( rotate_worker_log )',
    'echo done',
    '',
  ].join('\n'));
  const result = spawnSync('sh', [script, logPath, cfgPath], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result;
}

function setup(name, size, cfgValue) {
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(dir, 'worker.log');
  const cfg = path.join(dir, 'worker-log-kb');
  if (size >= 0) fs.writeFileSync(log, Buffer.alloc(size, 'x'));
  if (cfgValue !== undefined) fs.writeFileSync(cfg, String(cfgValue) + '\n');
  return { dir, log, cfg };
}

try {
  {
    const { log, cfg } = setup('rotate', 70000, 64);
    runRotate(log, cfg);
    assert.equal(fs.existsSync(log + '.1'), true);
    assert.equal(fs.statSync(log + '.1').size, 70000);
    assert.match(fs.readFileSync(log, 'utf8'), /worker log rotated limit=65536 bytes/);
  }

  {
    const { log, cfg } = setup('under', 1024, 64);
    runRotate(log, cfg);
    assert.equal(fs.existsSync(log + '.1'), false);
    assert.equal(fs.readFileSync(log, 'utf8'), 'x'.repeat(1024));
  }

  {
    const { log, cfg } = setup('invalid', 70000, 'abc');
    runRotate(log, cfg);
    assert.equal(fs.existsSync(log + '.1'), false, 'invalid config should fall back to 1 MB');
    fs.writeFileSync(log, Buffer.alloc(1100000, 'y'));
    runRotate(log, cfg);
    assert.equal(fs.existsSync(log + '.1'), true);
    assert.match(fs.readFileSync(log, 'utf8'), /limit=1048576 bytes/);
  }

  {
    const { log, cfg } = setup('changed', 70000, 1024);
    runRotate(log, cfg);
    assert.equal(fs.existsSync(log + '.1'), false);
    fs.writeFileSync(cfg, '64\n');
    runRotate(log, cfg);
    assert.equal(fs.existsSync(log + '.1'), true, 'lowering the limit should rotate on the next check');
  }

  {
    const { log, cfg } = setup('missing', -1, 64);
    runRotate(log, cfg);
    assert.equal(fs.existsSync(log), false);
    assert.equal(fs.existsSync(log + '.1'), false);
  }

  console.log('passed worker log rotation checks');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
