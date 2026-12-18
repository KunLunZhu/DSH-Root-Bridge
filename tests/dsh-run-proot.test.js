#!/usr/bin/env node
'use strict';

// Explicit `dsh-run --proot` must also disable PATH shims inside the command.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const result = spawnSync(
  'bash',
  [path.join(repoRoot, 'client', 'dsh-run'), '--proot', '--', 'printf "%s" "$DSH_ACCEL_DISABLE"'],
  {
    encoding: 'utf8',
    env: { ...process.env, DSH_ROOT_LIB: path.join(repoRoot, 'client', 'lib.sh') },
  },
);

assert.equal(result.status, 0, result.stderr || result.stdout);
assert.equal(result.stdout, '1');
console.log('passed dsh-run --proot disable check');
