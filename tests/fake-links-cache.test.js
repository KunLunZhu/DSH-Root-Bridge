#!/usr/bin/env node
'use strict';

// Regression test for the long-lived fake-link scan cache in fix-fake-links.sh.

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const script = path.join(repoRoot, 'fix-fake-links.sh');

function shellQuote(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function symlinkWorks() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-symlink-probe-'));
  try {
    // DSH Go's proot view rejects the tawcroot pseudo-link target specifically,
    // so probe with the same prefix the suite uses below.
    fs.symlinkSync('tawcroot:link:probe', path.join(dir, 'link'));
    return true;
  } catch (_) {
    return false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// The DSH Go proot environment blocks symlink creation. Re-run this suite in
// a real chroot when the bridge is available instead of silently skipping.
if (!symlinkWorks() && process.env.DSH_TEST_CHROOT_BOOTSTRAPPED !== '1'
    && process.env.DSH_CHROOT_ACTIVE !== '1') {
  const probe = spawnSync('sh', ['-c', 'command -v dsh-chroot'], { encoding: 'utf8' });
  if (probe.status === 0) {
    console.log('note: symlinks are blocked here; rerunning through dsh-chroot');
    const self = path.join(repoRoot, 'tests', 'fake-links-cache.test.js');
    const envPrefix = ['DSH_TEST_CHROOT_BOOTSTRAPPED=1'];
    if (process.env.DSH_TEST_HELPER) envPrefix.push(`DSH_TEST_HELPER=${shellQuote(process.env.DSH_TEST_HELPER)}`);
    if (process.env.DSH_TEST_REQUIRE_HELPER) {
      envPrefix.push(`DSH_TEST_REQUIRE_HELPER=${shellQuote(process.env.DSH_TEST_REQUIRE_HELPER)}`);
    }
    const command = `cd ${shellQuote(repoRoot)} && ${envPrefix.join(' ')} node ${shellQuote(self)}`;
    const rerun = spawnSync('dsh-chroot', [command], { stdio: 'inherit' });
    if (rerun.error) throw rerun.error;
    process.exit(rerun.status ?? 1);
  }
  console.error('symlinks are not permitted here and dsh-chroot is unavailable; cannot run fake-link cache test');
  process.exit(1);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fake-links-test-'));
const rootfs = path.join(tmpRoot, 'rootfs');
const linkDir = path.join(tmpRoot, 'tawcroot', 'link');
const storeDir = path.join(tmpRoot, 'tawcroot');
const stateDir = path.join(tmpRoot, 'state');
const marker = path.join(stateDir, 'fake-links.marker');
const linkA = path.join(rootfs, 'usr', 'share', 'a');
const linkA2 = path.join(rootfs, 'usr', 'share', 'a2');
const linkA3 = path.join(rootfs, 'usr', 'share', 'a3');
const linkSkip = path.join(rootfs, 'usr', 'share', 'skip');
const linkBack = path.join(rootfs, 'usr', 'share', 'back');
const linkLong = path.join(rootfs, 'usr', 'share', 'long');
const linkNewToken = path.join(rootfs, 'usr', 'share', 'newtoken');
const keepDshfix = path.join(rootfs, 'usr', 'share', 'keep.dshfix.123');

fs.mkdirSync(path.dirname(linkA), { recursive: true });
fs.mkdirSync(linkDir, { recursive: true });
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(linkDir, 'a'), 'hello A\n');
fs.writeFileSync(path.join(linkDir, 'a.cnt'), '0000000001\n');
fs.writeFileSync(keepDshfix, 'do not delete me\n');
fs.symlinkSync('tawcroot:link:a', linkA);

const helperPath = path.resolve(process.env.DSH_TEST_HELPER || path.join(repoRoot, 'bin', 'dsh-chroot-helper'));
let helperWorks = false;
try {
  execFileSync(helperPath, ['--version'], { stdio: 'ignore' });
  helperWorks = true;
} catch (err) {
  if (process.env.DSH_TEST_REQUIRE_HELPER === '1') {
    throw new Error(`DSH_TEST_REQUIRE_HELPER=1 but the helper cannot run: ${helperPath}\n${err.message}`);
  }
  console.warn(`skip - helper-dependent fake-link assertions skipped: ${helperPath} cannot run on this host`);
}
if (helperWorks) console.log(`helper enabled: ${helperPath}`);

function runFixer(extraEnv = {}) {
  return execFileSync('sh', [script, rootfs, '0', '0', marker], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DSH_FIND: 'find',
      TMPDIR: tmpRoot,
      DSH_FIX_HELPER: helperPath,
      ...extraEnv,
    },
  });
}

function assertFixed(target, content = 'hello A\n') {
  assert.equal(fs.lstatSync(target).isSymbolicLink(), false, target + ' should be a real file');
  assert.equal(fs.readFileSync(target, 'utf8'), content);
}

function setOldTimes() {
  const oldSeconds = Math.floor(Date.now() / 1000) - 700;
  const old = new Date(oldSeconds * 1000);
  const older = new Date((oldSeconds - 100) * 1000);
  for (const name of fs.readdirSync(linkDir)) {
    fs.utimesSync(path.join(linkDir, name), older, older);
  }
  fs.utimesSync(linkDir, older, older);
  fs.utimesSync(storeDir, older, older);
  fs.utimesSync(marker, old, old);
}

try {
  runFixer();
  assertFixed(linkA);
  assert.equal(fs.existsSync(marker), true, 'first scan should write the cache marker');
  assert.match(fs.readFileSync(marker, 'utf8'), /^3 \d+:\d+:\d+:\d+\n$/);

  // No tawcroot change and a valid marker: the scan is skipped on purpose.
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

  // The cache is long-lived: an old marker is still valid when the tawcroot
  // metadata did not change. (The old TTL implementation would rescan here.)
  fs.symlinkSync('tawcroot:link:a', linkLong);
  setOldTimes();
  runFixer();
  assert.equal(fs.lstatSync(linkLong).isSymbolicLink(), true, 'TTL expiry must not force a rescan');

  // A new link that reuses an existing backing id is signalled by the .cnt
  // sidecar changing; that must invalidate the cache without a directory mtime
  // change.
  fs.writeFileSync(path.join(linkDir, 'a.cnt'), '0000000002\n');
  fs.symlinkSync('tawcroot:link:a', linkA2);
  runFixer();
  assertFixed(linkA2);
  assertFixed(linkSkip);
  assertFixed(linkBack);

  // A new token object changes the link directory and must invalidate the
  // cache too.
  fs.writeFileSync(path.join(linkDir, 'b'), 'hello B\n');
  fs.writeFileSync(path.join(linkDir, 'b.cnt'), '0000000001\n');
  fs.symlinkSync('tawcroot:link:b', linkNewToken);
  runFixer();
  assert.equal(fs.lstatSync(linkNewToken).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(linkNewToken, 'utf8'), 'hello B\n');

  // A crash-recovery intent record means tawcroot may publish a token name
  // without touching link/ or a .cnt file.
  fs.writeFileSync(path.join(storeDir, 'intent'), 'recovery pending\n');
  fs.symlinkSync('tawcroot:link:a', linkA3);
  runFixer();
  assertFixed(linkA3);

  // A marker from a different rootfs must not be trusted.
  fs.symlinkSync('tawcroot:link:a', path.join(rootfs, 'usr', 'share', 'stamp'));
  fs.writeFileSync(marker, '3 0:0:0:0\n');
  runFixer();
  assertFixed(path.join(rootfs, 'usr', 'share', 'stamp'));

  // A marker written by an older module (boot id + uptime, no version) must
  // be treated as stale, so upgrading from v3.9/v3.16.1 repairs the rootfs.
  fs.symlinkSync('tawcroot:link:a', path.join(rootfs, 'usr', 'share', 'old-marker'));
  fs.writeFileSync(marker, '00000000-0000-0000-0000-000000000000 12345\n');
  runFixer();
  assertFixed(path.join(rootfs, 'usr', 'share', 'old-marker'));

  // v3.9.0 wrote an empty marker (mtime/TTL only); it must be stale too.
  fs.symlinkSync('tawcroot:link:a', path.join(rootfs, 'usr', 'share', 'v390-marker'));
  fs.writeFileSync(marker, '');
  runFixer();
  assertFixed(path.join(rootfs, 'usr', 'share', 'v390-marker'));

  // If the new helper cannot be used, the shell fallback must still repair
  // links and write a valid long-lived marker.
  fs.writeFileSync(path.join(linkDir, 'c'), 'hello C\n');
  fs.writeFileSync(path.join(linkDir, 'c.cnt'), '0000000001\n');
  fs.symlinkSync('tawcroot:link:c', path.join(rootfs, 'usr', 'share', 'fallback'));
  runFixer({ DSH_FIX_HELPER: 'none' });
  assert.equal(fs.lstatSync(path.join(rootfs, 'usr', 'share', 'fallback')).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(path.join(rootfs, 'usr', 'share', 'fallback'), 'utf8'), 'hello C\n');
  assert.match(fs.readFileSync(marker, 'utf8'), /^3 \d+:\d+:\d+:\d+\n$/);

  // The probe-only path fixes just the probe executables without doing a
  // full-rootfs scan.
  const probeSh = path.join(rootfs, 'bin', 'sh');
  const probeTrue = path.join(rootfs, 'bin', 'true');
  const probeChroot = path.join(rootfs, 'usr', 'sbin', 'chroot');
  const probeOther = path.join(rootfs, 'usr', 'share', 'probe-skip');
  fs.mkdirSync(path.dirname(probeSh), { recursive: true });
  fs.mkdirSync(path.dirname(probeChroot), { recursive: true });
  fs.symlinkSync('tawcroot:link:a', probeSh);
  fs.symlinkSync('tawcroot:link:a', probeTrue);
  fs.symlinkSync('tawcroot:link:a', probeChroot);
  fs.symlinkSync('tawcroot:link:a', probeOther);
  runFixer({ DSH_FIX_PROBE_PATHS: '1' });
  assertFixed(probeSh);
  assertFixed(probeTrue);
  assertFixed(probeChroot);
  assert.equal(fs.lstatSync(probeOther).isSymbolicLink(), true, 'probe mode must not scan the whole rootfs');

  // A dead marker temp file is cleaned up without a full rescan.
  const staleTmp = marker + '.tmp.999999';
  fs.writeFileSync(staleTmp, 'stale\n');
  runFixer();
  assert.equal(fs.existsSync(staleTmp), false, 'stale marker temp should be removed');

  // A file that merely happens to contain ".dshfix." must not be deleted.
  assert.equal(fs.readFileSync(keepDshfix, 'utf8'), 'do not delete me\n');

  // Without a writable temp directory the shell fallback still fixes links
  // but must not cache an unverified scan.
  fs.writeFileSync(path.join(linkDir, 'e'), 'hello E\n');
  fs.writeFileSync(path.join(linkDir, 'e.cnt'), '0000000001\n');
  fs.symlinkSync('tawcroot:link:e', path.join(rootfs, 'usr', 'share', 'no-temp'));
  const markerBeforeNoTemp = fs.readFileSync(marker, 'utf8');
  runFixer({ DSH_FIX_HELPER: 'none', TMPDIR: path.join(tmpRoot, 'no-such-tmp') });
  assertFixed(path.join(rootfs, 'usr', 'share', 'no-temp'), 'hello E\n');
  assert.equal(fs.readFileSync(marker, 'utf8'), markerBeforeNoTemp,
    'a scan without a writable temp list must not update the cache');

  // A missing backing object must leave the cache unwritten when the helper
  // is in use, so the next chroot job retries instead of caching the failure.
  fs.writeFileSync(path.join(linkDir, 'f'), 'hello F\n');
  fs.writeFileSync(path.join(linkDir, 'f.cnt'), '0000000001\n');
  fs.symlinkSync('tawcroot:link:f', path.join(rootfs, 'usr', 'share', 'new-f'));
  fs.symlinkSync('tawcroot:link:missing-object', path.join(rootfs, 'usr', 'share', 'missing-object'));
  const markerBeforeMissing = fs.readFileSync(marker, 'utf8');
  runFixer();
  assertFixed(path.join(rootfs, 'usr', 'share', 'new-f'), 'hello F\n');
  if (helperWorks) {
    assert.equal(fs.readFileSync(marker, 'utf8'), markerBeforeMissing,
      'a helper scan with missing objects must not write a success marker');
    assert.equal(fs.lstatSync(path.join(rootfs, 'usr', 'share', 'missing-object')).isSymbolicLink(), true);
  }

  console.log('passed fake-link cache checks');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
