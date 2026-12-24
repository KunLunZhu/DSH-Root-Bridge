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
const removeMatch = source.match(/remove_prompt_patch_entries\(\) \{[\s\S]*?\n\}/);
assert.ok(removeMatch, 'remove_prompt_patch_entries missing from uninstall.sh');
const restoreMatch = source.match(/restore_empty_patch_array\(\) \{[\s\S]*?\n\}/);
assert.ok(restoreMatch, 'restore_empty_patch_array missing from uninstall.sh');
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
    removeMatch[0],
    restoreMatch[0],
    `PATCH=${JSON.stringify(file)}`,
    'sed -e \'/^# dsh-root-bridge:v3\\.3:begin$/d\' \\',
    '  -e \'/^# dsh-root-bridge:v3\\.3:end$/d\' \\',
    '  "$PATCH" > "$PATCH.dsh-tmp" 2>/dev/null &&',
    '  apply_ref_meta "$PATCH.dsh-tmp" "$PATCH" &&',
    '  mv -f "$PATCH.dsh-tmp" "$PATCH" 2>/dev/null',
    'rc=$?',
    'rm -f "$PATCH.dsh-tmp" 2>/dev/null',
    'remove_prompt_patch_entries "$PATCH"',
    'restore_empty_patch_array "$PATCH"',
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

  // The installer drops DSH's top-level `[]` when it adds an entry. On
  // uninstall, comments-only files must get that empty array back, while
  // real user entries must be left alone.
  const commentsOnly = path.join(tmpRoot, 'comments-only.yml');
  const userEntries = path.join(tmpRoot, 'user-entries.yml');
  const noNewline = path.join(tmpRoot, 'no-newline.yml');
  fs.writeFileSync(commentsOnly, '# user comment\n\n');
  fs.writeFileSync(userEntries, '# user comment\n- id: keep-me\n  name: "@example/keep"\n');
  fs.writeFileSync(noNewline, '# user comment');
  const restoreScript = path.join(tmpRoot, 'restore.sh');
  fs.writeFileSync(restoreScript, [
    match[0],
    restoreMatch[0],
    `PATCH=${JSON.stringify(commentsOnly)}`,
    'restore_empty_patch_array "$PATCH"',
    `PATCH=${JSON.stringify(userEntries)}`,
    'restore_empty_patch_array "$PATCH"',
    `PATCH=${JSON.stringify(noNewline)}`,
    'restore_empty_patch_array "$PATCH"',
    '',
  ].join('\n'));
  const restoreResult = spawnSync('/bin/sh', [restoreScript], { encoding: 'utf8' });
  assert.equal(restoreResult.status, 0, (restoreResult.stderr || '') + (restoreResult.stdout || ''));
  assert.equal(fs.readFileSync(commentsOnly, 'utf8'), '# user comment\n\n[]\n');
  assert.equal(fs.readFileSync(userEntries, 'utf8'),
    '# user comment\n- id: keep-me\n  name: "@example/keep"\n');
  assert.equal(fs.readFileSync(noNewline, 'utf8'), '# user comment\n[]\n');

  // DSH appends new rows to the last insert list. Uninstall must remove only
  // the prompt row and keep the other inserted rows inside `- insert:`.
  const merged = path.join(tmpRoot, 'merged.yml');
  fs.writeFileSync(merged, [
    '# existing',
    '- insert:',
    '    - id: dsh-root-bridge-prompt-v2',
    '      name: /root/.dsh/root-bridge-prompt/index-v2.js',
    '    - id: mcp-server-x',
    '      name: "@deepseek-ai/dsh-mcp"',
    '      config:',
    '        x: 1',
    '',
  ].join('\n'));
  const onlyPrompt = path.join(tmpRoot, 'only-prompt.yml');
  fs.writeFileSync(onlyPrompt, [
    '# existing',
    '- insert:',
    '    - id: dsh-root-bridge-prompt-v2',
    '      name: /root/.dsh/root-bridge-prompt/index-v2.js',
    '',
  ].join('\n'));
  const removeScript = path.join(tmpRoot, 'remove.sh');
  fs.writeFileSync(removeScript, [
    match[0],
    removeMatch[0],
    `PATCH=${JSON.stringify(merged)}`,
    'remove_prompt_patch_entries "$PATCH"',
    `PATCH=${JSON.stringify(onlyPrompt)}`,
    'remove_prompt_patch_entries "$PATCH"',
    '',
  ].join('\n'));
  const removeResult = spawnSync('/bin/sh', [removeScript], { encoding: 'utf8' });
  assert.equal(removeResult.status, 0, (removeResult.stderr || '') + (removeResult.stdout || ''));
  assert.equal(fs.readFileSync(merged, 'utf8'), [
    '# existing',
    '- insert:',
    '    - id: mcp-server-x',
    '      name: "@deepseek-ai/dsh-mcp"',
    '      config:',
    '        x: 1',
    '',
  ].join('\n'));
  assert.equal(fs.readFileSync(onlyPrompt, 'utf8'), '# existing\n');

  console.log('passed uninstall metadata preservation checks' + (isRoot ? '' : ' (non-root mode)'));
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
