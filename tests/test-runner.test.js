#!/usr/bin/env node
'use strict';

// Guard the single regression-test entry point: CI must call run-all.sh, the
// runner must discover tests by glob (no hand-maintained list), and the
// helper-dependent CI leg must fail instead of silently skipping coverage.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const runnerPath = path.join(repoRoot, 'tests', 'run-all.sh');
const runner = fs.readFileSync(runnerPath, 'utf8');

assert.ok(fs.statSync(runnerPath).mode & 0o111, 'tests/run-all.sh must be executable');
assert.match(runner, /tests\/\*\.test\.js/, 'runner must discover every tests/*.test.js');
assert.match(runner, /node --check webroot\/app\.js/, 'runner must check app.js syntax');
assert.match(runner, /node scripts\/check-version\.js/, 'runner must check version consistency');

const testFiles = fs.readdirSync(path.join(repoRoot, 'tests')).filter((name) => name.endsWith('.test.js'));
assert.ok(testFiles.length > 0, 'no test files found');
for (const name of testFiles) {
  assert.equal(runner.includes(name), false, `runner must not hardcode ${name}; rely on the glob`);
}

const workflow = fs.readFileSync(
  path.join(repoRoot, '.github', 'workflows', 'webui-tests.yml'), 'utf8');
assert.match(workflow, /run: sh tests\/run-all\.sh/, 'CI must run the unified test entry');
assert.doesNotMatch(workflow, /node tests\/[A-Za-z0-9._-]+\.test\.js/, 'CI must not keep a per-test list');
assert.match(workflow, /DSH_TEST_HELPER:/, 'CI must point the fake-link test at a native helper');
assert.match(workflow, /DSH_TEST_REQUIRE_HELPER:\s*['"]?1/, 'CI must require helper-dependent assertions');

const development = fs.readFileSync(path.join(repoRoot, 'DEVELOPMENT.md'), 'utf8');
assert.match(development, /tests\/run-all\.sh/, 'DEVELOPMENT must document the unified runner');
assert.match(development, /scripts\/package-release\.py/, 'DEVELOPMENT must document release packaging');

console.log(`passed test runner checks (${testFiles.length} suites)`);
