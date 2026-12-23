#!/usr/bin/env node
'use strict';

// Uninstall rewrites profile patches and AGENTS.md; it must preserve the
// existing owner/mode (and SELinux context when present) so the App UID can
// keep editing its files after the module is removed.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(repoRoot, 'uninstall.sh'), 'utf8');
const match = source.match(/apply_ref_meta\(\) \{[\s\S]*?\n\}/);
assert.ok(match, 'apply_ref_meta missing from uninstall.sh');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-uninstall-meta-'));
const file = path.join(tmpRoot, 'cordis.patch.yml');
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const owner = isRoot ? 10333 : (typeof process.getuid === 'function' ? process.getuid() : 0);
const group = isRoot ? 10333 : (typeof process.getgid === 'function' ? process.getgid() : 0);

try {
  fs.writeFileSync(file, [
    '# existing',
    '# dsh-root-bridge:v3.3:begin',
    '- insert:',
    '    - id: dsh-root-bridge-prompt',
    '      name: /root/.dsh/root-bridge-prompt/index.js',
    '- id: keep-me',
    '  name: "@example/keep"',
    '# dsh-root-bridge:v3.3:end',
    '',
  ].join('\n'));
  fs.chmodSync(file, 0o640);
  if (isRoot) fs.chownSync(file, owner, group);
  const before = fs.statSync(file);
  const script = path.join(tmpRoot, 'harness.sh');
  fs.writeFileSync(script, [
    match[0],
    `PATCH=${JSON.stringify(file)}`,
    'sed -e \'/^[[:space:]]*- insert:[[:space:]]*$/{N;N;/dsh-root-bridge-prompt/d;}\' \\',
    '  -e \'/^# dsh-root-bridge:v3\\.3:begin$/d\' \\',
    '  -e \'/^# dsh-root-bridge:v3\\.3:end$/d\' \\',
    '  "$PATCH" > "$PATCH.dsh-tmp" 2>/dev/null &&',
    '  apply_ref_meta "$PATCH.dsh-tmp" "$PATCH" &&',
    '  mv -f "$PATCH.dsh-tmp" "$PATCH" 2>/dev/null',
    'rc=$?',
    'rm -f "$PATCH.dsh-tmp" 2>/dev/null',
    'exit $rc',
    '',
  ].join('\n'));
  const result = spawnSync('/bin/sh', [script], { encoding: 'utf8' });
  assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /id: keep-me/);
  assert.doesNotMatch(text, /root-bridge/);
  const after = fs.statSync(file);
  assert.equal(after.mode & 0o777, before.mode & 0o777, 'mode must be preserved');
  assert.equal(after.uid, before.uid, 'owner must be preserved');
  assert.equal(after.gid, before.gid, 'group must be preserved');
  console.log('passed uninstall metadata preservation checks' + (isRoot ? '' : ' (non-root mode)'));
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
