#!/usr/bin/env node
'use strict';

// Regression test for the terminal-style log viewer in the SukiSU WebUI.
// The rendering functions live in webroot/app.js and are exported when the
// file is required from Node, so this test exercises the real implementation
// against real error.log / audit.log shapes.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const ui = require(path.join(repoRoot, 'webroot', 'app.js'));

const errorLog = [
  'cut-off fragment from the middle of an old line',
  '2026-12-20 12:10:29 job=1797739821615651974-7441 kind=shell rc=125 reason=worker_restart_running duration=8s',
  '  cmd: P=/data/adb/modules/dsh-ksu-bridge/dsh-$(printf rootd).sh; echo <b>tag</b>',
  '  stderr: dsh-root: worker restarted while this job was running; state is unknown',
  '2026-12-20 12:54:20 job=1797742457626058201-31528 kind=shell rc=143 reason=cancelled duration=3s',
  '  cmd: echo start; sleep 30',
  '  stderr: Terminated  dsh-root: job cancelled by request',
  '2026-12-20 14:33:11 job=1797748299764288056-3367 kind=chroot rc=128 reason=failed duration=91s',
  '  stderr: fatal: unable to access https://example.test/repo: <script>alert(1)</script>',
].join('\n');

const auditSuccess = {
  v: 1,
  time: '2026-12-20 14:44:59',
  job: '1797749099002463168-15047',
  channel: 'root',
  kind: 'shell',
  mode: 'root',
  status: 'ok',
  reason: 'none',
  rc: 0,
  duration: 0,
  source: 'cli',
  cmd_hash: 'e67053cf3e39ef1983a436e681c319122c346cf1bcefe2fe65350cd744bc67d0',
  cmd_summary: 'ls /data/local/tmp | grep "<tag>"',
  timeout: false,
  output_limit: false,
  output_truncated: false,
  worker_restart: false,
  not_executed: false,
};

const auditTimeout = {
  v: 1,
  time: '2026-12-20 15:01:02',
  job: '1797749099002463168-15048',
  channel: 'chroot',
  kind: 'chroot',
  mode: 'app',
  status: 'failed',
  reason: 'timeout',
  rc: 124,
  duration: 65,
  source: 'webui',
  cmd_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  cmd_summary: 'apt-get update',
  timeout: true,
  output_limit: false,
  output_truncated: true,
  worker_restart: false,
  not_executed: false,
  cmd_full: 'apt-get update && echo <full>',
};

const auditTxn = {
  v: 1,
  time: '2026-12-20 15:05:00',
  job: 'webui-1797750000-1',
  channel: 'root',
  kind: 'txn',
  mode: 'root',
  status: 'ok',
  reason: 'none',
  rc: 0,
  duration: 1,
  source: 'webui',
  cmd_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  cmd_summary: 'op=replace target=/system/etc/hosts',
  cmd_full: 'op=replace target=/system/etc/hosts',
  txn_op: 'replace',
  txn_target: '/system/etc/hosts',
  txn_txid: 'txid-123',
  txn_hash: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
  timeout: false,
  output_limit: false,
  output_truncated: false,
  worker_restart: false,
  not_executed: false,
};

// --- error.log parsing and rendering ---
const parsedErrors = ui.parseErrorLog(errorLog);
assert.equal(parsedErrors.length, 4, 'leading fragment plus three entries');
assert.equal(parsedErrors[0].raw, 'cut-off fragment from the middle of an old line');
assert.equal(parsedErrors[1].cmd, 'P=/data/adb/modules/dsh-ksu-bridge/dsh-$(printf rootd).sh; echo <b>tag</b>');
assert.equal(parsedErrors[1].stderr, 'dsh-root: worker restarted while this job was running; state is unknown');
assert.equal(parsedErrors[2].reason, 'cancelled');
assert.equal(parsedErrors[3].duration, '91');

const errorHtml = ui.renderErrorLog(errorLog);
assert.match(errorHtml, /class="term-entry"/);
assert.match(errorHtml, /\? 状态未知（后台重启中断）/);
assert.match(errorHtml, /! 已取消/);
assert.match(errorHtml, /✕ 失败/);
assert.match(errorHtml, /错误输出/);
assert.match(errorHtml, /退出码 125/);
assert.match(errorHtml, /耗时 1 分 31 秒/);
assert.match(errorHtml, /后台重启/);
assert.ok(errorHtml.includes('&lt;b&gt;tag&lt;/b&gt;'), 'command HTML must be escaped');
assert.ok(!errorHtml.includes('<b>tag</b>'), 'raw command HTML must not be injected');
assert.ok(errorHtml.includes(';\n'), 'top-level semicolons split commands into display lines');
assert.ok(errorHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'stderr HTML must be escaped');
assert.ok(!errorHtml.includes('<script>alert(1)</script>'), 'raw stderr HTML must not be injected');
assert.match(errorHtml, /任务号/);
assert.ok(errorHtml.includes('1797739821615651974-7441'), 'job id stays available in details');
const newestErrorAt = errorHtml.indexOf('2026-12-20 14:33:11');
const oldestErrorAt = errorHtml.indexOf('2026-12-20 12:10:29');
assert.ok(newestErrorAt >= 0 && oldestErrorAt > newestErrorAt,
  'error log renders newest entry first');

// --- audit entries ---
const okHtml = ui.renderAuditEntry(auditSuccess);
assert.match(okHtml, /✓ 成功/);
assert.match(okHtml, /root 命令/);
assert.doesNotMatch(okHtml, /退出码 0/, 'successful zero rc is not noisy');
assert.doesNotMatch(okHtml, /耗时 0 秒/, 'zero duration stays out of the compact header');
assert.ok(okHtml.includes('ls /data/local/tmp | grep &quot;&lt;tag&gt;&quot;'));
assert.ok(okHtml.includes('任务号'));
assert.ok(okHtml.includes('1797749099002463168-15047'));
assert.ok(okHtml.includes('e67053cf3e39ef1983a436e681c319122c346cf1bcefe2fe65350cd744bc67d0'));
assert.ok(okHtml.includes('<details class="term-more">'), 'secondary metadata is collapsible');
assert.match(okHtml, /命令行/);

const timeoutHtml = ui.renderAuditEntry(auditTimeout);
assert.match(timeoutHtml, /✕ 超时/);
assert.match(timeoutHtml, /chroot · app/);
assert.match(timeoutHtml, /退出码 124/);
assert.match(timeoutHtml, /耗时 1 分 5 秒/);
assert.match(timeoutHtml, /输出已截断/);
assert.match(timeoutHtml, /完整命令/);
assert.ok(timeoutHtml.includes('apt-get update &amp;&amp; echo &lt;full&gt;'));
assert.match(timeoutHtml, /网页/);

const txnHtml = ui.renderAuditEntry(auditTxn);
assert.match(txnHtml, /文件事务/);
assert.match(txnHtml, /替换文件 \/system\/etc\/hosts/);
assert.ok(txnHtml.includes('›'));
assert.ok(txnHtml.includes('txid-123'));
assert.ok(txnHtml.includes('cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'));
assert.ok(!txnHtml.includes('完整命令'), 'txn full command equal to summary is not repeated');

const unknownHtml = ui.renderAuditEntry({
  ...auditSuccess,
  status: 'unknown',
  reason: 'worker_restart_running',
  rc: 125,
});
assert.match(unknownHtml, /\? 状态未知（后台重启中断）/);
assert.match(unknownHtml, /退出码 125/);

const parsedAudit = ui.parseAuditEntries([auditSuccess, auditTimeout, auditTxn]
  .map((entry) => JSON.stringify(entry)).join('\n'));
assert.deepEqual(parsedAudit.map((entry) => entry.time), [
  '2026-12-20 15:05:00',
  '2026-12-20 15:01:02',
  '2026-12-20 14:44:59',
], 'audit entries are reversed so the newest is first');

const multilineHtml = ui.renderAuditEntry({
  ...auditSuccess,
  cmd_summary: 'echo "a;b"; f() { echo x; }; echo end',
});
const cmdText = multilineHtml.match(/<span class="term-cmd-text">([\s\S]*?)<\/span><\/div>/);
assert.ok(cmdText, 'command text node is present');
assert.equal(
  cmdText[1],
  'echo &quot;a;b&quot;;\nf() { echo x; };\necho end',
  'quotes and brace groups keep their semicolons; only top-level ones wrap',
);

const emptyHtml = ui.renderTermEmpty('读取失败', true);
assert.match(emptyHtml, /term-empty error/);
assert.ok(emptyHtml.includes('读取失败'));

// --- page wiring ---
const index = fs.readFileSync(path.join(repoRoot, 'webroot', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(repoRoot, 'webroot', 'style.css'), 'utf8');
assert.match(index, /id="logPre" class="term-body"/);
assert.match(index, /id="auditPre" class="term-body"/);
assert.ok(!index.includes('<pre id="logPre"'), 'error log no longer uses a plain pre block');
assert.ok(!index.includes('<pre id="auditPre"'), 'audit log no longer uses a plain pre block');
assert.match(css, /\.term-bar/);
assert.match(css, /\.term-out/);
assert.match(css, /\.term-more/);
const appSource = fs.readFileSync(path.join(repoRoot, 'webroot', 'app.js'), 'utf8');
assert.ok(!appSource.includes('if (auditEntries.length) renderAudit();'),
  'status auto-refresh must not re-render audit logs and reset scroll position');

console.log('passed terminal log viewer checks');
