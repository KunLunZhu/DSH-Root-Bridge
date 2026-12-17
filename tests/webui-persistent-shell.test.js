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

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-webui-shell-test-'));
const chan = path.join(tmpRoot, 'chan');
const state = path.join(tmpRoot, 'state');
const moddir = path.join(tmpRoot, 'module');
const busybox = path.join(tmpRoot, 'missing-busybox');
const sleepDir = path.join(tmpRoot, 'bin');

fs.mkdirSync(path.join(chan, 'queue'), { recursive: true });
fs.mkdirSync(path.join(chan, 'running'), { recursive: true });
fs.mkdirSync(path.join(chan, 'done'), { recursive: true });
fs.mkdirSync(path.join(state, 'config'), { recursive: true });
fs.mkdirSync(path.join(state, 'overlay'), { recursive: true });
fs.mkdirSync(moddir, { recursive: true });
fs.mkdirSync(sleepDir, { recursive: true });
fs.writeFileSync(path.join(sleepDir, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

const baseVars = {
  CHAN: chan,
  STATE: state,
  MODDIR: moddir,
  BUSYBOX: busybox,
  LOG_TAIL_BYTES: 8192,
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

function writeJob(stage, id, fields) {
  const dir = path.join(chan, stage, id);
  fs.mkdirSync(dir, { recursive: true });
  for (const [key, value] of Object.entries(fields)) {
    fs.writeFileSync(path.join(dir, key), String(value) + '\n');
  }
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

function countLines(output, pattern) {
  const flags = pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g';
  return (output.match(new RegExp(pattern.source, flags)) || []).length;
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
    await check('empty task list', async () => {
      const taskCmd = evalTemplate('TASK_CMD');
      const out = await runExpect(shell, 'empty TASK_CMD', taskCmd, 0);
      assert.match(out, /^QUEUE=0$/m);
      assert.match(out, /^RUNNING=0$/m);
      assert.match(out, /^DONE=0$/m);
    });

    writeJob('done', 'd1', {
      kind: 'shell', started: '100', ended: '103', rc: '0', deadline: '300',
    });
    fs.writeFileSync(path.join(chan, 'done', 'd1', 'stdout'), 'hello stdout\n');
    fs.writeFileSync(path.join(chan, 'done', 'd1', 'stderr'), 'hello stderr\n');
    writeJob('done', 'd2', {
      kind: 'shell', started: '200', ended: '202', rc: '124', deadline: '400',
    });
    writeJob('done', 'd3', {
      kind: 'shell', started: '300', ended: '305', rc: '1', deadline: '500',
    });
    writeJob('running', 'r1', {
      kind: 'shell', started: '400', deadline: '700',
    });
    writeJob('queue', 'q1', {
      kind: 'shell', deadline: '800',
    });

    await check('task list with fewer than 20 completed jobs', async () => {
      const taskCmd = evalTemplate('TASK_CMD');
      const out = await runExpect(shell, 'non-empty TASK_CMD', taskCmd, 0);
      assert.match(out, /^QUEUE=1$/m);
      assert.match(out, /^RUNNING=1$/m);
      assert.match(out, /^DONE=3$/m);
      assert.equal(countLines(out, /^J\trunning\tr1\t/m), 1);
      assert.equal(countLines(out, /^J\tqueue\tq1\t/m), 1);
      assert.equal(countLines(out, /^J\tdone\t/m), 3);
    });

    for (let i = 4; i <= 21; i += 1) {
      writeJob('done', 'd' + i, {
        kind: 'shell', started: String(i * 100), ended: String(i * 100 + 1),
        rc: '0', deadline: String(i * 100 + 200),
      });
    }

    await check('task list caps completed rows at 20', async () => {
      const taskCmd = evalTemplate('TASK_CMD');
      const out = await runExpect(shell, 'capped TASK_CMD', taskCmd, 0);
      assert.match(out, /^DONE=21$/m);
      assert.equal(countLines(out, /^J\tdone\t/m), 20);
    });

    await check('task detail for an existing job', async () => {
      const fn = evalCommandFunction('buildTaskDetailCmd');
      const tag = 'DETAILTAG';
      const out = await runExpect(shell, 'detail', fn('d1', tag), 0);
      assert.match(out, /^STATUS=done$/m);
      assert.match(out, /^JOB=d1$/m);
      assert.match(out, /^KIND=shell$/m);
      assert.match(out, /^RC=0$/m);
      assert.match(out, new RegExp('^' + tag + ':OUT$', 'm'));
      assert.match(out, new RegExp('^' + tag + ':ERR$', 'm'));
      assert.match(out, /hello stdout/);
      assert.match(out, /hello stderr/);
    });

    await check('task detail for a missing job keeps the shell alive', async () => {
      const fn = evalCommandFunction('buildTaskDetailCmd');
      const out = await runExpect(shell, 'missing detail', fn('does-not-exist', 'TAG'), 0);
      assert.match(out, /^STATUS=missing$/m);
    });

    await check('save timeout valid and invalid paths', async () => {
      const fn = evalCommandFunction('buildSaveTimeoutCmd');
      let out = await runExpect(shell, 'save timeout valid', fn('300'), 0);
      assert.match(out, /^saved=300$/m);
      assert.equal(fs.readFileSync(path.join(chan, 'timeout'), 'utf8'), '300\n');
      await runExpect(shell, 'save timeout invalid', fn('abc'), 2);
      out = await runExpect(shell, 'save timeout after invalid', fn('600'), 0);
      assert.match(out, /^saved=600$/m);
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

    await check('worker log and error log commands', async () => {
      fs.writeFileSync(path.join(state, 'worker.log'), 'worker line one\nworker line two\n');
      fs.writeFileSync(path.join(state, 'error.log'), 'error line one\n');
      const workerOut = await runExpect(shell, 'worker log', evalTemplate('WORKER_LOG_CMD'), 0);
      assert.match(workerOut, /worker line one/);
      assert.match(workerOut, /worker line two/);
      const logOut = await runExpect(shell, 'error log', evalTemplate('LOG_CMD'), 0);
      assert.match(logOut, /error line one/);
      await runExpect(shell, 'clear log', evalTemplate('CLEAR_LOG_CMD'), 0);
      assert.equal(fs.existsSync(path.join(state, 'error.log')), false);
    });

    await check('status command', async () => {
      const out = await runExpect(shell, 'status', evalTemplate('STATUS_CMD'), 0);
      assert.match(out, /^uid=/m);
      assert.match(out, /^worker=0$/m);
      assert.match(out, /^supervisor=0$/m);
    });

    await check('clean completed jobs and task list after cleanup', async () => {
      const out = await runExpect(shell, 'clean done', evalTemplate('CLEAN_DONE_CMD'), 0);
      assert.match(out, /^cleaned=21$/m);
      const taskOut = await runExpect(shell, 'task list after clean', evalTemplate('TASK_CMD'), 0);
      assert.match(taskOut, /^DONE=0$/m);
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
