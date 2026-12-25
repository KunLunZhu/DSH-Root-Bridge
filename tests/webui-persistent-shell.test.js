#!/usr/bin/env node
'use strict';

// Regression test for the SukiSU WebUI shell environment.
//
// SukiSU's ksu.exec runs commands in one persistent libsu root shell. A
// top-level `exit` in a WebUI command therefore terminates that shell and the
// callback reports errno 1 even when stdout is valid. This test extracts the
// actual shell commands from webroot/app.js and runs them in a single long-lived
// /bin/sh, checking both the command result and that the shell stays alive.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');
const appPath = process.env.WEBUI_APP_JS || path.join(repoRoot, 'webroot', 'app.js');
const appJs = fs.readFileSync(appPath, 'utf8');

assert.ok(!appJs.includes('io.github.ccch1mneyyy.dsh_app'),
  'WebUI must not hardcode the DSH Go package path');
assert.ok(appJs.includes("const CHAN = STATE + '/channel';"),
  'WebUI must use the stable channel alias');
assert.ok(appJs.includes("const BUSYBOX = STATE + '/busybox';"),
  'WebUI must use the stable busybox alias');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-webui-shell-test-'));
const chan = path.join(tmpRoot, 'chan');
const state = path.join(tmpRoot, 'state');
const moddir = path.join(tmpRoot, 'module');
const busybox = path.join(tmpRoot, 'missing-busybox');
const sleepDir = path.join(tmpRoot, 'bin');

fs.mkdirSync(path.join(chan, 'queue'), { recursive: true });
fs.mkdirSync(path.join(chan, 'queue-chroot'), { recursive: true });
fs.mkdirSync(path.join(chan, 'running'), { recursive: true });
fs.mkdirSync(path.join(chan, 'done'), { recursive: true });
fs.mkdirSync(path.join(state, 'config'), { recursive: true });
fs.mkdirSync(path.join(state, 'overlay'), { recursive: true });
fs.mkdirSync(moddir, { recursive: true });
const doneHelper = path.join(moddir, 'bin', 'dsh-done-clean');
fs.mkdirSync(path.dirname(doneHelper), { recursive: true });
fs.copyFileSync(path.join(repoRoot, 'bin', 'dsh-done-clean'), doneHelper);
const auditHelper = path.join(moddir, 'bin', 'dsh-audit');
fs.copyFileSync(path.join(repoRoot, 'bin', 'dsh-audit'), auditHelper);
fs.mkdirSync(sleepDir, { recursive: true });
fs.writeFileSync(path.join(sleepDir, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(path.join(sleepDir, 'curl'), '#!/bin/sh\nprintf \'{"tag_name":"v9.9.9"}\\n\'\n', { mode: 0o755 });

const baseVars = {
  CHAN: chan,
  STATE: state,
  MODDIR: moddir,
  BUSYBOX: busybox,
  LOG_TAIL_BYTES: 8192,
  AUDIT_TAIL_BYTES: 65536,
  UPDATE_API_URL: 'https://api.github.com/repos/KunLunZhu/DSH-Root-Bridge/releases/latest',
};

function rawTemplate(name) {
  const match = appJs.match(new RegExp('const ' + name + ' = `([\\s\\S]*?)`;'));
  assert.ok(match, 'could not find ' + name + ' in ' + appPath);
  return match[1];
}

function evalTemplate(name, vars) {
  return vm.runInNewContext('`' + rawTemplate(name) + '`', { ...baseVars, ...vars });
}

function evalCommandFunction(name, vars) {
  const match = appJs.match(new RegExp('function ' + name + '\\(([^)]*)\\) \\{([\\s\\S]*?)\\n  \\}'));
  assert.ok(match, 'could not find function ' + name + ' in ' + appPath);
  return vm.runInNewContext(
    '(function(' + match[1] + ') {' + match[2] + '})',
    { ...baseVars, ...vars },
  );
}

class PersistentShell {
  constructor() {
    this.proc = spawn('/bin/sh', [], {
      env: {
        ...process.env,
        PATH: sleepDir + ':' + (process.env.PATH || '/usr/bin:/bin'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stderr.setEncoding('utf8');
    this.stdout = '';
    this.stderr = '';
    this.seq = 0;
    this.pending = null;
    this.exited = false;
    this.exitInfo = null;
    this.proc.stdout.on('data', (chunk) => this.onStdout(chunk));
    this.proc.stderr.on('data', (chunk) => { this.stderr += chunk; });
    this.proc.on('exit', (code, signal) => {
      this.exited = true;
      this.exitInfo = { code, signal };
      if (this.pending) {
        const pending = this.pending;
        this.pending = null;
        clearTimeout(pending.timer);
        pending.reject(new Error(
          'persistent shell exited unexpectedly (code=' + code + ', signal=' + signal + ')' +
          (pending.command ? '\nwhile running: ' + pending.command.slice(0, 120) : ''),
        ));
      }
    });
  }

  onStdout(chunk) {
    this.stdout += chunk;
    if (!this.pending) return;
    const pending = this.pending;
    const markerAt = this.stdout.indexOf(pending.marker);
    if (markerAt < 0) return;
    const after = this.stdout.slice(markerAt + pending.marker.length);
    const match = after.match(/^(\d+)\r?\n/);
    if (!match) return;
    const code = Number(match[1]);
    const output = this.stdout.slice(0, markerAt);
    this.stdout = after.slice(match[0].length);
    const stderr = this.stderr;
    this.stderr = '';
    this.pending = null;
    clearTimeout(pending.timer);
    pending.resolve({ code, output, stderr });
  }

  run(command, options) {
    const opts = options || {};
    const timeoutMs = opts.timeoutMs || 20000;
    return new Promise((resolve, reject) => {
      if (this.exited) {
        reject(new Error('persistent shell is already gone: ' + JSON.stringify(this.exitInfo)));
        return;
      }
      if (this.pending) {
        reject(new Error('a command is already running in the test shell'));
        return;
      }
      const marker = '__DSH_PSHELL_' + process.pid + '_' + (this.seq++) + '_' +
        Math.random().toString(36).slice(2) + '__CODE:';
      const timer = setTimeout(() => {
        if (this.pending && this.pending.marker === marker) {
          this.pending = null;
          reject(new Error(
            'timed out waiting for command to finish' +
            (command ? '\ncommand: ' + command.slice(0, 120) : '') +
            '\nstdout tail: ' + this.stdout.slice(-400) +
            '\nstderr: ' + this.stderr.slice(-400),
          ));
        }
      }, timeoutMs);
      this.pending = { marker, command, resolve, reject, timer };
      try {
        this.proc.stdin.write(command + '\nprintf \'' + marker + '%s\\n\' "$?"\n');
      } catch (err) {
        clearTimeout(timer);
        this.pending = null;
        reject(err);
      }
    });
  }

  close() {
    if (this.exited) return;
    try {
      this.proc.stdin.end('exit 0\n');
    } catch (err) {
      /* ignore */
    }
    setTimeout(() => {
      if (!this.exited) this.proc.kill('SIGTERM');
    }, 500).unref();
  }
}

async function runExpect(shell, label, command, expectedCode, timeoutMs) {
  const result = await shell.run(command, { timeoutMs });
  assert.equal(
    result.code,
    expectedCode,
    label + ': expected exit code ' + expectedCode + ', got ' + result.code +
    '\nstdout: ' + result.output.slice(0, 500) +
    '\nstderr: ' + result.stderr.slice(0, 500),
  );
  return result.output;
}

async function main() {
  const shell = new PersistentShell();
  let checks = 0;

  async function check(label, fn, options) {
    await fn(options);
    checks += 1;
    console.log('ok - ' + label);
  }

  try {
    await check('save timeout valid and invalid paths', async () => {
      const fn = evalCommandFunction('buildSaveTimeoutCmd');
      let out = await runExpect(shell, 'save timeout valid', fn('300'), 0);
      assert.match(out, /^saved=300$/m);
      assert.equal(fs.readFileSync(path.join(chan, 'timeout'), 'utf8'), '300\n');
      await runExpect(shell, 'save timeout invalid', fn('abc'), 2);
      out = await runExpect(shell, 'save timeout after invalid', fn('600'), 0);
      assert.match(out, /^saved=600$/m);
    });

    await check('save chroot timeout valid and invalid paths', async () => {
      const fn = evalCommandFunction('buildSaveChrootTimeoutCmd');
      let out = await runExpect(shell, 'save chroot timeout valid', fn('7200'), 0);
      assert.match(out, /^saved=7200$/m);
      assert.equal(fs.readFileSync(path.join(chan, 'chroot-timeout'), 'utf8'), '7200\n');
      assert.equal(fs.readFileSync(path.join(state, 'config', 'chroot-timeout'), 'utf8'), '7200\n');
      await runExpect(shell, 'save chroot timeout too low', fn('0'), 2);
      await runExpect(shell, 'save chroot timeout too high', fn('86401'), 2);
      await runExpect(shell, 'save chroot timeout invalid', fn('abc'), 2);
      out = await runExpect(shell, 'save chroot timeout restore', fn('3600'), 0);
      assert.match(out, /^saved=3600$/m);
    });

    await check('save single file limit valid and invalid paths', async () => {
      const fn = evalCommandFunction('buildSaveFileLimitCmd');
      let out = await runExpect(shell, 'save file limit valid', fn('1048576'), 0);
      assert.match(out, /^saved=1048576$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'file-limit-kb'), 'utf8'), '1048576\n');
      await runExpect(shell, 'save file limit too low', fn('1023'), 2);
      await runExpect(shell, 'save file limit too high', fn('16777217'), 2);
      await runExpect(shell, 'save file limit invalid', fn('abc'), 2);
      out = await runExpect(shell, 'save file limit restore', fn('524288'), 0);
      assert.match(out, /^saved=524288$/m);
    });

    await check('save transaction keep count', async () => {
      const fn = evalCommandFunction('buildSaveKeepCmd');
      let out = await runExpect(shell, 'save keep valid', fn('20'), 0);
      assert.match(out, /^saved=20$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'txn-keep'), 'utf8'), '20\n');
      await runExpect(shell, 'save keep zero', fn('0'), 2);
      await runExpect(shell, 'save keep too large', fn('501'), 2);
      await runExpect(shell, 'save keep invalid', fn('abc'), 2);
      out = await runExpect(shell, 'save keep after invalid', fn('21'), 0);
      assert.match(out, /^saved=21$/m);
      await runExpect(shell, 'restore keep', fn('20'), 0);

      const stateFile = path.join(tmpRoot, 'state-keep-is-a-file');
      fs.writeFileSync(stateFile, 'x');
      const badFn = evalCommandFunction('buildSaveKeepCmd', { STATE: stateFile });
      await runExpect(shell, 'save keep failure', badFn('20'), 1);
    });

    await check('save task record retention and size limit', async () => {
      const keepFn = evalCommandFunction('buildSaveDoneKeepCmd');
      let out = await runExpect(shell, 'done keep valid', keepFn('100'), 0);
      assert.match(out, /^saved=100$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'done-keep'), 'utf8'), '100\n');
      await runExpect(shell, 'done keep too low', keepFn('19'), 2);
      await runExpect(shell, 'done keep too high', keepFn('2001'), 2);
      await runExpect(shell, 'done keep invalid', keepFn('abc'), 2);
      out = await runExpect(shell, 'done keep upper bound valid', keepFn('2000'), 0);
      assert.match(out, /^saved=2000$/m);
      await runExpect(shell, 'done keep set for cleanup test', keepFn('20'), 0);

      const maxFn = evalCommandFunction('buildSaveDoneMaxCmd');
      out = await runExpect(shell, 'done max valid', maxFn('200'), 0);
      assert.match(out, /^saved=200$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'done-max-mb'), 'utf8'), '200\n');
      await runExpect(shell, 'done max too low', maxFn('19'), 2);
      await runExpect(shell, 'done max too high', maxFn('2001'), 2);
      await runExpect(shell, 'done max invalid', maxFn('abc'), 2);
      await runExpect(shell, 'done max restore', maxFn('200'), 0);
    });

    await check('task record cleanup keeps the newest jobs', async () => {
      const doneRoot = path.join(chan, 'done');
      fs.rmSync(doneRoot, { recursive: true, force: true });
      fs.mkdirSync(doneRoot, { recursive: true });
      const base = Math.floor(Date.now() / 1000) - 3600;
      for (let i = 1; i <= 25; i += 1) {
        const dir = path.join(doneRoot, 'job-' + String(i).padStart(3, '0'));
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'rc'), '0\n');
        fs.utimesSync(dir, base + i, base + i);
      }

      const statsOut = await runExpect(shell, 'done stats', evalTemplate('DONE_STATS_CMD'), 0);
      assert.match(statsOut, /^count=25$/m);
      assert.match(statsOut, /^keep=20$/m);
      assert.match(statsOut, /^max_mb=200$/m);

      const cleanOut = await runExpect(shell, 'done clean', evalTemplate('DONE_CLEAN_CMD'), 0);
      assert.match(cleanOut, /^deleted=5$/m);
      assert.match(cleanOut, /^kept=20$/m);
      const remaining = fs.readdirSync(doneRoot).filter((name) => name.startsWith('job-'));
      assert.equal(remaining.length, 20);
      assert.equal(fs.existsSync(path.join(doneRoot, 'job-001')), false);
      assert.equal(fs.existsSync(path.join(doneRoot, 'job-025')), true);

      const keepFn = evalCommandFunction('buildSaveDoneKeepCmd');
      await runExpect(shell, 'done keep restore', keepFn('100'), 0);
      const statsAfter = await runExpect(shell, 'done stats after restore', evalTemplate('DONE_STATS_CMD'), 0);
      assert.match(statsAfter, /^count=20$/m);
      assert.match(statsAfter, /^keep=100$/m);
    });

    await check('task record cleanup enforces the size cap oldest-first', async () => {
      const doneRoot = path.join(chan, 'done');
      fs.rmSync(doneRoot, { recursive: true, force: true });
      fs.mkdirSync(doneRoot, { recursive: true });
      const base = Math.floor(Date.now() / 1000) - 3600;
      const megabyte = Buffer.alloc(1024 * 1024, 'x');
      for (let i = 1; i <= 25; i += 1) {
        const dir = path.join(doneRoot, 'big-' + String(i).padStart(3, '0'));
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'rc'), '0\n');
        fs.writeFileSync(path.join(dir, 'stdout'), megabyte);
        fs.utimesSync(dir, base + i, base + i);
      }
      const maxFn = evalCommandFunction('buildSaveDoneMaxCmd');
      await runExpect(shell, 'done max set for cap test', maxFn('20'), 0);

      const before = await runExpect(shell, 'done size stats', evalTemplate('DONE_STATS_CMD'), 0);
      const beforeKbMatch = before.match(/^size_kb=(\d+)$/m);
      assert.ok(beforeKbMatch && Number(beforeKbMatch[1]) > 20 * 1024, 'fixture should exceed the cap');
      const cleanOut = await runExpect(shell, 'done size clean', evalTemplate('DONE_CLEAN_CMD'), 0);
      const afterKbMatch = cleanOut.match(/^size_kb=(\d+)$/m);
      assert.ok(afterKbMatch && Number(afterKbMatch[1]) <= 20 * 1024, 'cleanup should fit under the cap');
      assert.equal(fs.existsSync(path.join(doneRoot, 'big-001')), false, 'oldest job should be removed first');
      assert.equal(fs.existsSync(path.join(doneRoot, 'big-025')), true, 'newest job should stay');

      await runExpect(shell, 'done max restore', maxFn('200'), 0);
      fs.rmSync(doneRoot, { recursive: true, force: true });
      fs.mkdirSync(doneRoot, { recursive: true });
    });

    await check('save audit log retention and full-command flag', async () => {
      const maxFn = evalCommandFunction('buildSaveAuditMaxCmd');
      let out = await runExpect(shell, 'audit max valid', maxFn('512'), 0);
      assert.match(out, /^saved=512$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'audit-max-kb'), 'utf8'), '512\n');
      await runExpect(shell, 'audit max too low', maxFn('63'), 2);
      await runExpect(shell, 'audit max too high', maxFn('16385'), 2);
      await runExpect(shell, 'audit max invalid', maxFn('abc'), 2);
      await runExpect(shell, 'audit max restore', maxFn('1024'), 0);

      const rotFn = evalCommandFunction('buildSaveAuditRotCmd');
      out = await runExpect(shell, 'audit rotation valid', rotFn('5'), 0);
      assert.match(out, /^saved=5$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'audit-rotations'), 'utf8'), '5\n');
      await runExpect(shell, 'audit rotation too low', rotFn('0'), 2);
      await runExpect(shell, 'audit rotation too high', rotFn('11'), 2);
      await runExpect(shell, 'audit rotation invalid', rotFn('x'), 2);
      await runExpect(shell, 'audit rotation restore', rotFn('3'), 0);

      const fullFn = evalCommandFunction('buildAuditFullCmd');
      out = await runExpect(shell, 'audit full on', fullFn(true), 0);
      assert.match(out, /^enabled=1$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'audit-full-cmd'), 'utf8'), '1\n');
      out = await runExpect(shell, 'audit full off', fullFn(false), 0);
      assert.match(out, /^enabled=0$/m);
    });

    await check('audit chain toggle writes config', async () => {
      const fn = evalCommandFunction('buildAuditChainCmd');
      let out = await runExpect(shell, 'audit chain on', fn(true), 0);
      assert.match(out, /^enabled=1$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'audit-chain'), 'utf8'), '1\n');
      out = await runExpect(shell, 'audit chain off', fn(false), 0);
      assert.match(out, /^enabled=0$/m);
    });

    await check('audit chain verify command', async () => {
      const cmd = evalTemplate('AUDIT_CHAIN_VERIFY_CMD');
      fs.rmSync(path.join(state, 'config', 'audit-chain'), { force: true });
      let out = await runExpect(shell, 'audit chain verify disabled', cmd, 1);
      assert.match(out, /^enabled=0$/m);
      fs.writeFileSync(path.join(state, 'config', 'audit-chain'), '1\n');
      out = await runExpect(shell, 'audit chain verify enabled', cmd, 0);
      assert.match(out, /^enabled=1$/m);
      assert.match(out, /^audit-chain: ok/m);
      fs.rmSync(path.join(state, 'config', 'audit-chain'), { force: true });
    });

    await check('save worker log retention setting', async () => {
      const fn = evalCommandFunction('buildSaveWorkerLogCmd');
      let out = await runExpect(shell, 'worker log valid', fn('512'), 0);
      assert.match(out, /^saved=512$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'worker-log-kb'), 'utf8'), '512\n');
      await runExpect(shell, 'worker log too low', fn('63'), 2);
      await runExpect(shell, 'worker log too high', fn('16385'), 2);
      await runExpect(shell, 'worker log invalid', fn('abc'), 2);
      await runExpect(shell, 'worker log restore', fn('1024'), 0);
    });

    await check('log toggle valid and failure paths', async () => {
      const fn = evalCommandFunction('buildLogToggleCmd');
      let out = await runExpect(shell, 'log toggle on', fn(true), 0);
      assert.match(out, /^enabled=1$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'error-log'), 'utf8'), '1\n');

      const stateFile = path.join(tmpRoot, 'state-is-a-file');
      fs.writeFileSync(stateFile, 'x');
      const badFn = evalCommandFunction('buildLogToggleCmd', { STATE: stateFile });
      await runExpect(shell, 'log toggle failure', badFn(true), 1);

      out = await runExpect(shell, 'log toggle after failure', fn(false), 0);
      assert.match(out, /^enabled=0$/m);
    });

    await check('accel toggle writes config and channel marker', async () => {
      const fn = evalCommandFunction('buildAccelToggleCmd');
      let out = await runExpect(shell, 'accel toggle off', fn(false), 0);
      assert.match(out, /^enabled=0$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'accel'), 'utf8'), '0\n');
      assert.equal(fs.readFileSync(path.join(chan, 'accel'), 'utf8'), '0\n');

      out = await runExpect(shell, 'accel toggle on', fn(true), 0);
      assert.match(out, /^enabled=1$/m);
      assert.equal(fs.readFileSync(path.join(state, 'config', 'accel'), 'utf8'), '1\n');
      assert.equal(fs.readFileSync(path.join(chan, 'accel'), 'utf8'), '1\n');

      const stateFile = path.join(tmpRoot, 'state-accel-is-a-file');
      fs.writeFileSync(stateFile, 'x');
      const badFn = evalCommandFunction('buildAccelToggleCmd', { STATE: stateFile });
      await runExpect(shell, 'accel toggle failure', badFn(true), 1);
    });

    await check('error log commands', async () => {
      fs.writeFileSync(path.join(state, 'error.log'), 'error line one\n');
      const logOut = await runExpect(shell, 'error log', evalTemplate('LOG_CMD'), 0);
      assert.match(logOut, /error line one/);
      await runExpect(shell, 'clear log', evalTemplate('CLEAR_LOG_CMD'), 0);
      assert.equal(fs.existsSync(path.join(state, 'error.log')), false);
    });

    await check('audit log commands', async () => {
      fs.writeFileSync(path.join(state, 'audit.log'), '{"v":1,"job":"demo"}\n');
      const auditOut = await runExpect(shell, 'audit log', evalTemplate('AUDIT_CMD'), 0);
      assert.match(auditOut, /"job":"demo"/);
      fs.writeFileSync(path.join(state, 'audit.log.2'), '{"v":1,"job":"oldest"}\n');
      fs.writeFileSync(path.join(state, 'audit.log.1'), '{"v":1,"job":"older"}\n');
      fs.writeFileSync(path.join(state, 'audit.log'), '{"v":1,"job":"current"}\n');
      const mergedOut = await runExpect(shell, 'audit log rotated files', evalTemplate('AUDIT_CMD'), 0);
      const oldestAt = mergedOut.indexOf('"job":"oldest"');
      const olderAt = mergedOut.indexOf('"job":"older"');
      const currentAt = mergedOut.indexOf('"job":"current"');
      assert.ok(oldestAt >= 0 && olderAt > oldestAt && currentAt > olderAt,
        'rotated audit files should be merged oldest to newest:\n' + mergedOut);
      const searchFn = evalCommandFunction('buildAuditSearchCmd');
      const searchOut = await runExpect(shell, 'audit search rotated', searchFn('older'), 0);
      assert.match(searchOut, /"job":"older"/);
      assert.doesNotMatch(searchOut, /"job":"current"/);
      fs.appendFileSync(path.join(state, 'audit.log'), '{"v":1,"job":"quote","cmd_summary":"it\'s ok"}\n');
      const quoteOut = await runExpect(shell, 'audit search single quote', searchFn("it's"), 0);
      assert.match(quoteOut, /it's ok/);

      // Full-file search keeps the newest 200 matching JSON lines (not the
      // oldest 200) across rotated files.
      const oldLines = [];
      for (let i = 0; i < 150; i += 1) {
        oldLines.push(JSON.stringify({ v: 1, job: 'rot-old-' + String(i).padStart(3, '0'), marker: true }));
      }
      const newLines = [];
      for (let i = 0; i < 250; i += 1) {
        newLines.push(JSON.stringify({ v: 1, job: 'cur-' + String(i).padStart(3, '0'), marker: true }));
      }
      fs.writeFileSync(path.join(state, 'audit.log.1'), oldLines.join('\n') + '\n');
      fs.writeFileSync(path.join(state, 'audit.log'), newLines.join('\n') + '\n');
      const orderOut = await runExpect(shell, 'audit search newest 200', searchFn('"marker":true'), 0);
      const orderRows = orderOut.split(/\r?\n/).filter((line) => line.startsWith('{'));
      assert.equal(orderRows.length, 200);
      assert.match(orderRows[0], /"job":"cur-050"/);
      assert.match(orderRows[199], /"job":"cur-249"/);
      assert.doesNotMatch(orderOut, /rot-old-/);
      assert.doesNotMatch(orderOut, /"job":"cur-049"/);

      await runExpect(shell, 'clear audit', evalTemplate('CLEAR_AUDIT_CMD'), 0);
      assert.equal(fs.existsSync(path.join(state, 'audit.log')), false);
      assert.equal(fs.existsSync(path.join(state, 'audit.log.1')), false);
      assert.equal(fs.existsSync(path.join(state, 'audit.log.2')), false);
    });

    await check('status command', async () => {
      const out = await runExpect(shell, 'status', evalTemplate('STATUS_CMD'), 0);
      assert.match(out, /^uid=/m);
      assert.match(out, /^worker=0$/m);
      assert.match(out, /^supervisor=0$/m);
      assert.match(out, /^accel=1$/m);
      assert.match(out, /^chroot=0$/m);
      assert.match(out, /^keep=20$/m);
      assert.match(out, /^done_keep=100$/m);
      assert.match(out, /^done_max_mb=200$/m);
      assert.match(out, /^chroot_root=0$/m);
      assert.match(out, /^audit_max_kb=1024$/m);
      assert.match(out, /^audit_rotations=3$/m);
      assert.match(out, /^audit_full=0$/m);
      assert.match(out, /^audit_files=0$/m);
      assert.match(out, /^worker_log_kb=1024$/m);
      assert.match(out, /^chroot_timeout=3600$/m);
      assert.match(out, /^file_limit_kb=524288$/m);

      fs.writeFileSync(path.join(chan, 'chroot-timeout'), '7200\n');
      fs.writeFileSync(path.join(state, 'config', 'chroot-timeout'), '7200\n');
      fs.writeFileSync(path.join(state, 'config', 'file-limit-kb'), '1048576\n');
      const configured = await runExpect(shell, 'status configured limits', evalTemplate('STATUS_CMD'), 0);
      assert.match(configured, /^chroot_timeout=7200$/m);
      assert.match(configured, /^file_limit_kb=1048576$/m);
      fs.rmSync(path.join(chan, 'chroot-timeout'), { force: true });
      fs.rmSync(path.join(state, 'config', 'chroot-timeout'), { force: true });
      fs.rmSync(path.join(state, 'config', 'file-limit-kb'), { force: true });

      fs.writeFileSync(path.join(state, 'audit.log'), 'x'.repeat(100) + '\n');
      fs.writeFileSync(path.join(state, 'audit.log.1'), 'x'.repeat(50) + '\n');
      const auditSizeOut = await runExpect(shell, 'status audit total', evalTemplate('STATUS_CMD'), 0);
      assert.match(auditSizeOut, /^audit_files=2$/m);
      assert.match(auditSizeOut, /^audit_size=152$/m);
      fs.rmSync(path.join(state, 'audit.log'), { force: true });
      fs.rmSync(path.join(state, 'audit.log.1'), { force: true });

      const runDir = path.join(chan, 'running', 'job-demo');
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(path.join(runDir, 'kind'), 'chroot\n');
      fs.writeFileSync(path.join(runDir, 'mode'), 'app\n');
      fs.writeFileSync(path.join(runDir, 'started'), String(Math.floor(Date.now() / 1000) - 5) + '\n');
      const runStatus = await runExpect(shell, 'status running job', evalTemplate('STATUS_CMD'), 0);
      assert.match(runStatus, /^run_job=job-demo$/m);
      assert.match(runStatus, /^run_kind=chroot$/m);
      assert.match(runStatus, /^run_mode=app$/m);
      const elapsedMatch = runStatus.match(/^run_elapsed=(\d+)$/m);
      assert.ok(elapsedMatch && Number(elapsedMatch[1]) >= 5, 'run_elapsed should be at least 5s');
      fs.rmSync(runDir, { recursive: true, force: true });

      fs.writeFileSync(path.join(state, 'overlay', 'boot-guard.count'), '3\n');
      fs.writeFileSync(path.join(state, 'overlay', 'last-guard'), '1797700000 timeout 2\n');
      fs.writeFileSync(path.join(state, 'overlay', 'manifest.disabled.1797700000'),
        '/system/etc/hosts\n/system/etc/example\n');
      const guardStatus = await runExpect(shell, 'status boot guard', evalTemplate('STATUS_CMD'), 0);
      assert.match(guardStatus, /^boot_guard_hits=3$/m);
      assert.match(guardStatus, /^boot_guard_last=1797700000$/m);
      assert.match(guardStatus, /^boot_guard_reason=timeout$/m);
      assert.match(guardStatus, /^boot_guard_last_count=2$/m);
      fs.rmSync(path.join(state, 'overlay', 'boot-guard.count'), { force: true });
      fs.rmSync(path.join(state, 'overlay', 'last-guard'), { force: true });
      fs.rmSync(path.join(state, 'overlay', 'manifest.disabled.1797700000'), { force: true });

      const guardHistory = path.join(state, 'overlay', 'boot-guard.history');
      fs.writeFileSync(guardHistory, '1797700000 timeout 2\n');
      fs.writeFileSync(path.join(state, 'overlay', 'manifest.disabled.1797700000'),
        '/system/etc/hosts\n/system/etc/example\n');
      const guardOut = await runExpect(shell, 'boot guard detail command', evalTemplate('BOOT_GUARD_CMD'), 0);
      assert.match(guardOut, /^H\t1797700000\ttimeout\t2$/m);
      assert.match(guardOut, /^M\t1797700000\t2$/m);
      assert.match(guardOut, /^T\t1797700000\t\/system\/etc\/hosts$/m);
      await runExpect(shell, 'clear boot guard detail', evalTemplate('CLEAR_BOOT_GUARD_CMD'), 0);
      assert.equal(fs.existsSync(guardHistory), true);
      assert.equal(fs.readFileSync(guardHistory, 'utf8'), '');
      assert.equal(fs.existsSync(path.join(state, 'overlay', 'manifest.disabled.1797700000')), false);

      fs.writeFileSync(path.join(chan, 'chroot-ready'), '1 test\n');
      fs.writeFileSync(path.join(chan, 'chroot-root-ready'), '1 test\n');
      fs.writeFileSync(path.join(state, 'chroot-probe-root.reason'), 'dsh-root-probe: uid=1, expected 0\n');
      const marked = await runExpect(shell, 'status with chroot markers', evalTemplate('STATUS_CMD'), 0);
      assert.match(marked, /^chroot=1$/m);
      assert.match(marked, /^chroot_root=1$/m);
      assert.match(marked, /^chroot_root_err=dsh-root-probe: uid=1, expected 0$/m);
      fs.rmSync(path.join(chan, 'chroot-ready'), { force: true });
      fs.rmSync(path.join(chan, 'chroot-root-ready'), { force: true });
      fs.rmSync(path.join(state, 'chroot-probe-root.reason'), { force: true });
    });

    await check('cancel running job command', async () => {
      const cancelDir = path.join(chan, 'running', 'job-cancel-test');
      fs.mkdirSync(cancelDir, { recursive: true });
      const out = await runExpect(shell, 'cancel running job', evalTemplate('CANCEL_CMD'), 0);
      assert.match(out, /^cancelled=job-cancel-test$/m);
      assert.equal(fs.existsSync(path.join(cancelDir, 'cancel')), true);
      fs.rmSync(cancelDir, { recursive: true, force: true });
      const noneOut = await runExpect(shell, 'cancel without running job', evalTemplate('CANCEL_CMD'), 0);
      assert.match(noneOut, /^cancelled=none$/m);
    });

    await check('overlay and transaction listings', async () => {
      const overlayRoot = path.join(state, 'overlay');
      fs.writeFileSync(path.join(overlayRoot, 'manifest'), '/system/etc/hosts\n/data/local/tmp/demo\n');
      const hosts = path.join(overlayRoot, 'files', 'system', 'etc', 'hosts');
      fs.mkdirSync(path.dirname(hosts), { recursive: true });
      fs.writeFileSync(hosts, '127.0.0.1 localhost\n');
      const demo = path.join(overlayRoot, 'files', 'data', 'local', 'tmp', 'demo');
      fs.mkdirSync(path.dirname(demo), { recursive: true });
      fs.writeFileSync(demo, 'demo');

      let overlayOut = await runExpect(shell, 'overlay', evalTemplate('OVERLAY_CMD'), 0);
      assert.match(overlayOut, /^PENDING=0$/m);
      assert.match(overlayOut, /^O\t\d+\t\/system\/etc\/hosts$/m);
      assert.match(overlayOut, /^O\t4\t\/data\/local\/tmp\/demo$/m);
      fs.writeFileSync(path.join(overlayRoot, 'pending'), '1\n');
      overlayOut = await runExpect(shell, 'overlay pending', evalTemplate('OVERLAY_CMD'), 0);
      assert.match(overlayOut, /^PENDING=1$/m);
      fs.rmSync(path.join(overlayRoot, 'pending'), { force: true });

      const txnRoot = path.join(state, 'transactions');
      fs.mkdirSync(txnRoot, { recursive: true });
      for (let i = 1; i <= 6; i += 1) {
        const dir = path.join(txnRoot, 'tx' + i);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'status'), i === 6 ? 'rolled_back\n' : 'committed\n');
        fs.writeFileSync(path.join(dir, 'op'), 'replace\n');
        fs.writeFileSync(path.join(dir, 'target'), '/data/local/tmp/file' + i + '\n');
        fs.writeFileSync(path.join(dir, 'time'), String(1000 + i) + '\n');
      }
      const txnOut = await runExpect(shell, 'transactions', evalTemplate('TXN_CMD'), 0);
      assert.match(txnOut, /^TOTAL=6$/m);
      const rows = txnOut.split(/\r?\n/).filter((line) => line.startsWith('T\t'));
      assert.equal(rows.length, 5);
      assert.ok(rows.some((line) => line.includes('\tcommitted\treplace\t')));

      const missing = path.join(tmpRoot, 'missing-chan');
      const txnAction = evalCommandFunction('buildTxnActionCmd', { CHAN: missing });
      const actionOut = await runExpect(shell, 'txn action missing channel', txnAction('unstage', '/system/etc/hosts'), 3);
      assert.match(actionOut, /^STATUS=NO_CHANNEL$/m);

      const cleanupAction = txnAction('cleanup', '');
      await runExpect(shell, 'txn cleanup missing channel', cleanupAction, 3);
    });

    await check('restart and update command wrappers', async () => {
      const restartOut = await runExpect(shell, 'restart without busybox', evalTemplate('RESTART_CMD'), 1);
      assert.match(restartOut, /^restarted=0$/m);

      // A running file transaction blocks an immediate worker restart.
      const txnRun = path.join(chan, 'running', 'job-txn-restart');
      fs.mkdirSync(txnRun, { recursive: true });
      fs.writeFileSync(path.join(txnRun, 'kind'), 'txn\n');
      const blockedOut = await runExpect(shell, 'restart blocked by txn',
        evalTemplate('RESTART_CMD'), 3);
      assert.match(blockedOut, /^restart_blocked=txn$/m);
      assert.match(blockedOut, /^job=job-txn-restart$/m);
      fs.rmSync(txnRun, { recursive: true, force: true });

      const updateOut = await runExpect(shell, 'update check', evalTemplate('UPDATE_CMD'), 0);
      assert.match(updateOut, /"tag_name":"v9\.9\.9"/);

      // curl missing/failing falls back to the module's busybox wget.
      const curlPath = path.join(sleepDir, 'curl');
      const curlSaved = path.join(sleepDir, 'curl.saved');
      fs.renameSync(curlPath, curlSaved);
      fs.writeFileSync(curlPath, '#!/bin/sh\nexit 7\n', { mode: 0o755 });
      const wgetBB = path.join(tmpRoot, 'busybox-wget');
      fs.writeFileSync(wgetBB, [
        '#!/bin/sh',
        '[ "$1" = wget ] || exit 1',
        'printf \'{"tag_name":"v8.8.8"}\\n\'',
        '',
      ].join('\n'), { mode: 0o755 });
      const fallbackOut = await runExpect(shell, 'update check busybox wget fallback',
        evalTemplate('UPDATE_CMD', { BUSYBOX: wgetBB }), 0);
      assert.match(fallbackOut, /"tag_name":"v8\.8\.8"/);
      const failedOut = await runExpect(shell, 'update check no client',
        evalTemplate('UPDATE_CMD', { BUSYBOX: path.join(tmpRoot, 'missing-busybox') }), 1);
      assert.doesNotMatch(failedOut, /tag_name/);
      fs.rmSync(curlPath, { force: true });
      fs.renameSync(curlSaved, curlPath);
    });

    await check('test command failure paths return their exit code', async () => {
      // The test job cannot complete without a worker; a stub `sleep` makes the
      // 120-iteration wait finish immediately and exercises the timeout branch.
      const testCmd = evalTemplate('TEST_CMD');
      const out = await runExpect(shell, 'TEST_CMD timeout', testCmd, 124, 30000);
      assert.match(out, /^STATUS=TIMEOUT$/m);

      const missing = path.join(tmpRoot, 'missing-chan');
      const noChan = evalTemplate('TEST_CMD', { CHAN: missing });
      const missingOut = await runExpect(shell, 'TEST_CMD missing channel', noChan, 3);
      assert.match(missingOut, /^STATUS=NO_CHANNEL$/m);
    });

    await check('shell is still responsive after every command', async () => {
      const out = await runExpect(shell, 'alive probe', 'echo shell-alive', 0);
      assert.match(out, /^shell-alive$/m);
    });

    console.log('passed ' + checks + ' checks');
  } finally {
    shell.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
