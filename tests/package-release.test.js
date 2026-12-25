#!/usr/bin/env node
'use strict';

// Regression test for scripts/package-release.py: the zip file list comes
// from Git, release permissions are normalized, contents are identical to the
// working tree, and the SHA-256 sidecar matches the built zip.

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const script = path.join(repoRoot, 'scripts', 'package-release.py');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-package-release-test-'));

function releasePath(name) {
  const parts = name.split('/');
  return !parts.some((part) => part.startsWith('.'))
    && !['node_modules', '__pycache__'].includes(parts[0])
    && !name.endsWith('.zip') && !name.endsWith('.sha256') && !name.endsWith('.pyc');
}

function expectedModes() {
  const modes = new Map();
  const tracked = execFileSync('git', ['-C', repoRoot, 'ls-files', '-s', '-z'], { encoding: 'utf8' });
  for (const entry of tracked.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const fields = entry.slice(0, tab).split(/\s+/);
    const name = entry.slice(tab + 1);
    if (!releasePath(name)) continue;
    modes.set(name, fields[0] === '100755' ? 0o755 : 0o644);
  }
  const others = execFileSync('git', ['-C', repoRoot, 'ls-files', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' });
  for (const name of others.split('\0')) {
    if (!name || !releasePath(name) || modes.has(name)) continue;
    modes.set(name, fs.statSync(path.join(repoRoot, name)).mode & 0o111 ? 0o755 : 0o644);
  }
  for (const name of modes.keys()) {
    if (name.startsWith('tests/') && name.endsWith('.test.js')) modes.set(name, 0o644);
  }
  return modes;
}

function runPackage(output, extra = []) {
  return spawnSync('python3', [script, '--allow-dirty', '--output', output, ...extra], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
}

function inspectZip(file) {
  const code = String.raw`
import json, os, sys, zipfile
archive = zipfile.ZipFile(sys.argv[1])
assert archive.testzip() is None, "zip CRC check failed"
repo = sys.argv[2]
infos = []
for info in archive.infolist():
    if info.is_dir():
        raise SystemExit("directory entry in zip: " + info.filename)
    mode = (info.external_attr >> 16) & 0o777
    with open(os.path.join(repo, info.filename), "rb") as handle:
        if archive.read(info.filename) != handle.read():
            raise SystemExit("zip content mismatch: " + info.filename)
    infos.append({"name": info.filename, "mode": mode})
print(json.dumps(infos))
`;
  return JSON.parse(execFileSync('python3', ['-c', code, file, repoRoot], { encoding: 'utf8' }));
}

try {
  assert.ok(fs.statSync(script).mode & 0o111, 'package-release.py should be executable');

  const expected = expectedModes();
  const outOne = path.join(tmpRoot, 'DSH-Root-Bridge-test.zip');
  const first = runPackage(outOne);
  assert.equal(first.status, 0, first.stderr || first.stdout);
  assert.equal(fs.existsSync(outOne), true, 'zip was not created');
  assert.equal(fs.existsSync(outOne + '.sha256'), true, 'sha256 sidecar was not created');

  const infos = inspectZip(outOne);
  const names = infos.map((info) => info.name).sort();
  assert.deepEqual(names, [...expected.keys()].sort(), 'zip list must match Git-visible release files');
  for (const info of infos) {
    assert.equal(info.mode, expected.get(info.name), `mode mismatch for ${info.name}`);
  }
  for (const required of ['module.prop', 'update.json', 'bin/dsh-chroot-helper',
    'tests/run-all.sh', 'scripts/package-release.py', 'tests/package-release.test.js']) {
    assert.ok(names.includes(required), `missing required release file: ${required}`);
  }
  assert.equal(names.some((name) => name.startsWith('.github/')), false, '.github must not be packaged');

  const digest = crypto.createHash('sha256').update(fs.readFileSync(outOne)).digest('hex');
  assert.equal(fs.readFileSync(outOne + '.sha256', 'utf8'),
    `${digest}  ${path.basename(outOne)}\n`, 'sidecar digest mismatch');
  assert.match(first.stdout, new RegExp(`^files: ${expected.size}$`, 'm'));
  assert.match(first.stdout, new RegExp(`^sha256: ${digest}$`, 'm'));

  const outTwo = path.join(tmpRoot, 'DSH-Root-Bridge-test-2.zip');
  const second = runPackage(outTwo, ['--force']);
  assert.equal(second.status, 0, second.stderr || second.stdout);
  assert.deepEqual(fs.readFileSync(outOne), fs.readFileSync(outTwo),
    'rebuilding the same tree must produce identical zip bytes');

  const overwrite = runPackage(outOne);
  assert.notEqual(overwrite.status, 0, 'existing output must require --force');
  assert.match(overwrite.stderr, /already exists/);

  console.log(`package-release checks passed (${expected.size} files)`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
