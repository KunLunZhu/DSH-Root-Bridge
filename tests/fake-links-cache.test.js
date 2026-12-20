#!/usr/bin/env node
'use strict';

// Regression test for the fake-link scan cache in fix-fake-links.sh.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const script = path.join(repoRoot, 'fix-fake-links.sh');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fake-links-test-'));
const rootfs = path.join(tmpRoot, 'rootfs');
const linkDir = path.join(tmpRoot, 'tawcroot', 'link');
const stateDir = path.join(tmpRoot, 'state');
const marker = path.join(stateDir, 'fake-links.marker');
const linkA = path.join(rootfs, 'usr', 'share', 'a');
const linkA2 = path.join(rootfs, 'usr', 'share', 'a2');
const linkA3 = path.join(rootfs, 'usr', 'share', 'a3');
const linkSkip = path.join(rootfs, 'usr', 'share', 'skip');
const linkBack = path.join(rootfs, 'usr', 'share', 'back');
const linkBoot = path.join(rootfs, 'usr', 'share', 'boot');

fs.mkdirSync(path.dirname(linkA), { recursive: true });
fs.mkdirSync(linkDir, { recursive: true });
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(linkDir, 'a'), 'hello A\n');
fs.writeFileSync(path.join(linkDir, 'a.cnt'), '0000000001\n');
fs.symlinkSync('tawcroot:link:a', linkA);

function runFixer() {
  return execFileSync('sh', [script, rootfs, '0', '0', marker], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DSH_FIND: 'find',
      DSH_FAKE_LINKS_TTL: '600',
      TMPDIR: tmpRoot,
    },
  });
}

function assertFixed(target) {
  assert.equal(fs.lstatSync(target).isSymbolicLink(), false, target + ' should be a real file');
  assert.equal(fs.readFileSync(target, 'utf8'), 'hello A\n');
}

try {
  runFixer();
  assertFixed(linkA);
  assert.equal(fs.existsSync(marker), true, 'first scan should write the cache marker');

  // No tawcroot change and a fresh marker: the scan is skipped on purpose.
  fs.symlinkSync('tawcroot:link:a', linkSkip);
  runFixer();
  assert.equal(fs.lstatSync(linkSkip).isSymbolicLink(), true, 'cache should skip the second scan');

  // Rewriting an existing backing file (for example the live session log)
  // must not invalidate the cache.
  const now = new Date();
  fs.utimesSync(path.join(linkDir, 'a'), now, now);
  fs.symlinkSync('tawcroot:link:a', linkBack);
  runFixer();
  assert.equal(fs.lstatSync(linkBack).isSymbolicLink(), true, 'backing content writes must not invalidate the cache');

  // A marker from a different boot must not be trusted even if its stored
  // uptime still looks recent.
  const bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const uptimeNow = Math.floor(Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]));
  fs.symlinkSync('tawcroot:link:a', linkBoot);
  fs.writeFileSync(marker, '00000000-0000-0000-0000-000000000000 ' + uptimeNow + '\n');
  runFixer();
  assertFixed(linkBoot);

  // A new link that reuses an existing backing id is signalled by the .cnt
  // sidecar changing; that must invalidate the cache without a directory mtime
  // change.
  fs.writeFileSync(path.join(linkDir, 'a.cnt'), '0000000002\n');
  fs.symlinkSync('tawcroot:link:a', linkA2);
  runFixer();
  assertFixed(linkA2);
  assertFixed(linkSkip);
  assertFixed(linkBack);

  // With no metadata change, the TTL is the safety net that forces a rescan.
  fs.symlinkSync('tawcroot:link:a', linkA3);
  const oldSeconds = Math.floor(Date.now() / 1000) - 700;
  const old = new Date(oldSeconds * 1000);
  const older = new Date((oldSeconds - 100) * 1000);
  const uptimeOld = Math.floor(Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]));
  fs.writeFileSync(marker, bootId + ' ' + (uptimeOld - 700) + '\n');
  fs.utimesSync(path.join(linkDir, 'a'), older, older);
  fs.utimesSync(path.join(linkDir, 'a.cnt'), older, older);
  fs.utimesSync(linkDir, older, older);
  fs.utimesSync(marker, old, old);
  runFixer();
  assertFixed(linkA3);

  console.log('passed fake-link cache checks');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
