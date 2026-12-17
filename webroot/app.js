(function () {
  'use strict';

  const CHAN = '/data/user/0/io.github.ccch1mneyyy.dsh_app/files/runtime/dev-view/.dsh-root.v3';
  const STATE = '/data/adb/dsh-ksu-bridge';
  const MODDIR = '/data/adb/modules/dsh-ksu-bridge';
  const BUSYBOX = '/data/adb/ksu/bin/busybox';
  const LOG_TAIL_BYTES = 8192;

  let execCounter = 0;
  let statusBusy = false;
  let testBusy = false;

  const $ = (id) => document.getElementById(id);

  function toast(message) {
    try {
      if (typeof ksu !== 'undefined' && ksu && typeof ksu.toast === 'function') {
        ksu.toast(String(message));
        return;
      }
    } catch (e) { /* ignore */ }
    console.log(message);
  }

  function ksuExec(command, options) {
    return new Promise((resolve, reject) => {
      if (typeof ksu === 'undefined' || !ksu || typeof ksu.exec !== 'function') {
        reject(new Error('未检测到 SukiSU WebUI 接口'));
        return;
      }
      const name = 'dshExecCb' + Date.now() + '_' + (execCounter++);
      window[name] = function (errno, stdout, stderr) {
        try { delete window[name]; } catch (e) { window[name] = undefined; }
        resolve({
          errno: Number(errno),
          stdout: String(stdout == null ? '' : stdout),
          stderr: String(stderr == null ? '' : stderr),
        });
      };
      try {
        ksu.exec(command, JSON.stringify(options || {}), name);
      } catch (err) {
        try { delete window[name]; } catch (e) { /* ignore */ }
        reject(err);
      }
    });
  }

  function parseKV(text) {
    const out = {};
    String(text || '').split(/\r?\n/).forEach((line) => {
      const i = line.indexOf('=');
      if (i < 0) return;
      out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    });
    return out;
  }

  function describeError(err) {
    if (!err) return '未知错误';
    if (typeof err === 'string') return err;
    return err.message || String(err);
  }

  function moduleMeta() {
    try {
      if (typeof ksu !== 'undefined' && ksu && typeof ksu.moduleInfo === 'function') {
        return JSON.parse(ksu.moduleInfo() || '{}');
      }
    } catch (e) { /* ignore */ }
    return {};
  }

  function setVersion() {
    const info = moduleMeta();
    const version = String(info.version || '').trim();
    if (version) {
      $('versionBadge').textContent = version.charAt(0).toLowerCase() === 'v' ? version : ('v' + version);
    }
    const name = String(info.name || '').trim();
    if (name) $('moduleTitle').textContent = name;
  }

  const STATUS_CMD = `
CHAN='${CHAN}'
STATE='${STATE}'
MODDIR='${MODDIR}'
BB='${BUSYBOX}'
echo "uid=$(id -u)"
echo "ctx=$(cat /proc/self/attr/current 2>/dev/null)"
echo "boot=$(getprop sys.boot_completed 2>/dev/null)"
if [ -x "$BB" ]; then
  "$BB" pgrep -f "$MODDIR/dsh-rootd.sh" >/dev/null 2>&1 && echo "worker=1" || echo "worker=0"
  "$BB" pgrep -f "$MODDIR/watchdog.sh" >/dev/null 2>&1 && echo "supervisor=1" || echo "supervisor=0"
else
  echo "worker=0"
  echo "supervisor=0"
fi
if [ -d "$CHAN/queue" ] && [ -d "$CHAN/running" ] && [ -d "$CHAN/done" ]; then
  echo "ready=1"
else
  echo "ready=0"
fi
echo "queue=$(ls -1 "$CHAN/queue" 2>/dev/null | wc -l)"
echo "running=$(ls -1 "$CHAN/running" 2>/dev/null | wc -l)"
echo "done=$(ls -1 "$CHAN/done" 2>/dev/null | wc -l)"
T=$(cat "$CHAN/timeout" 2>/dev/null)
[ -n "$T" ] || T=300
echo "timeout=$T"
L=0
[ -f "$STATE/config/error-log" ] && [ "$(cat "$STATE/config/error-log" 2>/dev/null)" = "1" ] && L=1
echo "errlog=$L"
OV=0
[ -f "$STATE/overlay/manifest" ] && OV=$(wc -l < "$STATE/overlay/manifest" 2>/dev/null)
echo "overlay=$OV"
P=0
[ -f "$STATE/overlay/pending" ] && P=1
echo "pending=$P"
LS=0
[ -f "$STATE/error.log" ] && LS=$(wc -c < "$STATE/error.log" 2>/dev/null)
echo "logsize=$LS"
`;

  const TEST_CMD = `
CHAN='${CHAN}'
if [ ! -d "$CHAN/queue" ] || [ ! -d "$CHAN/done" ]; then
  echo 'STATUS=NO_CHANNEL'
  echo '通道目录不存在，请先启动 DSH Go 让模块创建通道'
  exit 3
fi
JOB="webui-$(date +%s)-$$"
NEW="$CHAN/.new.$JOB"
Q="$CHAN/queue/$JOB"
mkdir -p "$NEW" 2>/dev/null || { echo 'STATUS=ERROR'; echo '无法创建测试任务目录'; exit 1; }
printf '%s\\n' 'shell' > "$NEW/kind" || exit 1
printf '%s\\n' "$(( $(date +%s) + 10 ))" > "$NEW/deadline" || exit 1
printf '%s\\n' 'id; tr -d "\\0" < /proc/self/attr/current' > "$NEW/script" || exit 1
mv "$NEW" "$Q" 2>/dev/null || { rm -rf "$NEW"; echo 'STATUS=ERROR'; echo '无法提交测试任务'; exit 1; }
i=0
while [ ! -f "$CHAN/done/$JOB/rc" ] && [ "$i" -lt 120 ]; do
  sleep 0.1
  i=$((i+1))
done
if [ ! -f "$CHAN/done/$JOB/rc" ]; then
  echo "JOB=$JOB"
  echo 'STATUS=TIMEOUT'
  echo '12 秒内没有等到结果：worker 可能未运行或正忙'
  exit 124
fi
RC=$(cat "$CHAN/done/$JOB/rc" 2>/dev/null)
echo "JOB=$JOB"
echo "RC=$RC"
echo '--- stdout ---'
cat "$CHAN/done/$JOB/stdout" 2>/dev/null
echo
echo '--- stderr ---'
cat "$CHAN/done/$JOB/stderr" 2>/dev/null
echo
# 必须用子 shell：直接 exit 会杀掉 ksu.exec 的 libsu shell，导致 errno 变成 1
(exit "$RC")
`;

  const LOG_CMD = `
STATE='${STATE}'
if [ -f "$STATE/error.log" ]; then
  tail -c ${LOG_TAIL_BYTES} "$STATE/error.log" 2>/dev/null
fi
`;

  const CLEAR_LOG_CMD = `
STATE='${STATE}'
rm -f "$STATE/error.log" "$STATE/error.log.1"
`;

  function buildSaveTimeoutCmd(value) {
    return `
T='${value}'
CHAN='${CHAN}'
case "$T" in
  ''|*[!0-9]*) echo '无效的超时值' >&2; exit 2 ;;
esac
[ "$T" -ge 1 ] && [ "$T" -le 86400 ] || { echo '超时必须在 1-86400 秒之间' >&2; exit 2; }
[ -d "$CHAN" ] || { echo '通道目录不存在，请先启动 DSH Go' >&2; exit 3; }
TMP="$CHAN/.timeout.$$"
printf '%s\\n' "$T" > "$TMP" 2>/dev/null || { echo '写入超时配置失败' >&2; exit 1; }
chmod 0644 "$TMP" 2>/dev/null
mv -f "$TMP" "$CHAN/timeout" 2>/dev/null || { rm -f "$TMP"; echo '写入超时配置失败' >&2; exit 1; }
echo "saved=$T"
`;
  }

  function buildLogToggleCmd(enabled) {
    const value = enabled ? '1' : '0';
    return `
STATE='${STATE}'
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
printf '%s\\n' '${value}' > "$STATE/config/error-log" 2>/dev/null || { echo '写入开关失败' >&2; exit 1; }
chmod 0600 "$STATE/config/error-log" 2>/dev/null
echo "enabled=${value}"
`;
  }

  function setTile(id, text, tone) {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'v' + (tone ? ' ' + tone : '');
  }

  function applyStatus(data) {
    const on = (key) => data[key] === '1';
    setTile('stWorker', on('worker') ? '运行中' : '未运行', on('worker') ? 'ok' : 'bad');
    setTile('stSupervisor', on('supervisor') ? '运行中' : '未运行', on('supervisor') ? 'ok' : 'bad');
    setTile('stReady', on('ready') ? '就绪' : '不可用', on('ready') ? 'ok' : 'bad');
    const timeout = /^\d+$/.test(data.timeout || '') ? data.timeout : '300';
    setTile('stTimeout', timeout + ' 秒', '');
    setTile('stErrlog', on('errlog') ? '已开启' : '已关闭', on('errlog') ? 'ok' : '');
    setTile('stOverlay', (data.overlay || '0') + ' 项' + (on('pending') ? ' · 待确认' : ''), on('pending') ? 'warn' : '');
    $('timeoutInput').value = timeout;
    $('logToggle').checked = on('errlog');
    $('stMeta').textContent = 'WebUI: uid=' + (data.uid || '?') +
      ' · ' + (data.ctx || '未知上下文') + ' · boot_completed=' + (data.boot || '?');
    $('stCounts').textContent = '队列 ' + (data.queue || '0') +
      ' · 运行中 ' + (data.running || '0') + ' · 已完成 ' + (data.done || '0');
  }

  async function refreshStatus() {
    if (statusBusy) return;
    statusBusy = true;
    try {
      const r = await ksuExec(STATUS_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      applyStatus(parseKV(r.stdout));
    } catch (err) {
      $('stMeta').textContent = '读取状态失败：' + describeError(err);
    } finally {
      statusBusy = false;
    }
  }

  async function testChannel() {
    if (testBusy) return;
    testBusy = true;
    const btn = $('btnTest');
    const box = $('testResult');
    btn.disabled = true;
    btn.textContent = '测试中…';
    box.hidden = false;
    box.className = 'result';
    box.textContent = '正在通过队列提交测试任务（最多等 12 秒）…';
    try {
      const r = await ksuExec(TEST_CMD);
      const kv = parseKV(r.stdout);
      const ok = r.errno === 0 && kv.RC === '0' &&
        /uid=0\(root\)/.test(r.stdout) && /u:r:ksu:s0/.test(r.stdout);
      let text = (ok ? 'Root 通道正常' : 'Root 通道测试失败') + '\n';
      if (kv.JOB) text += '任务: ' + kv.JOB + '\n';
      if (kv.STATUS) text += '状态: ' + kv.STATUS + '\n';
      const out = r.stdout.trim();
      if (out) text += '\n' + out;
      if (r.stderr.trim()) text += '\n--- stderr ---\n' + r.stderr.trim();
      box.textContent = text;
      box.className = 'result ' + (ok ? 'ok' : 'bad');
      toast(ok ? 'Root 通道正常' : 'Root 通道测试失败');
    } catch (err) {
      box.className = 'result bad';
      box.textContent = 'Root 通道测试失败：' + describeError(err);
      toast('Root 通道测试失败');
    } finally {
      testBusy = false;
      btn.disabled = false;
      btn.textContent = '测试 Root 通道';
      refreshStatus();
    }
  }

  async function saveTimeout() {
    const raw = $('timeoutInput').value.trim();
    if (!/^\d+$/.test(raw)) {
      toast('请输入整数秒数');
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 1 || value > 86400) {
      toast('超时范围是 1-86400 秒');
      return;
    }
    const btn = $('btnSaveTimeout');
    btn.disabled = true;
    try {
      const r = await ksuExec(buildSaveTimeoutCmd(String(value)));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      toast('已保存默认超时：' + value + ' 秒');
      await refreshStatus();
    } catch (err) {
      toast('保存失败：' + describeError(err));
    } finally {
      btn.disabled = false;
    }
  }

  async function onLogToggle() {
    const box = $('logToggle');
    const want = box.checked;
    box.disabled = true;
    try {
      const r = await ksuExec(buildLogToggleCmd(want));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      toast(want ? '异常日志已开启' : '异常日志已关闭');
      await refreshStatus();
      await loadLog();
    } catch (err) {
      box.checked = !want;
      toast('设置失败：' + describeError(err));
    } finally {
      box.disabled = false;
    }
  }

  async function loadLog() {
    const pre = $('logPre');
    try {
      const r = await ksuExec(LOG_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      const text = r.stdout.replace(/\s+$/, '');
      pre.textContent = text ? text : '暂无异常日志';
      $('logMeta').textContent = text ? '仅显示最后 8 KB；完整内容位于 /data/adb/dsh-ksu-bridge/error.log' : '';
    } catch (err) {
      pre.textContent = '读取异常日志失败：' + describeError(err);
    }
  }

  async function clearLog() {
    if (!window.confirm('确定清空异常日志吗？')) return;
    try {
      const r = await ksuExec(CLEAR_LOG_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      toast('异常日志已清空');
      await loadLog();
      await refreshStatus();
    } catch (err) {
      toast('清空失败：' + describeError(err));
    }
  }

  function init() {
    if (typeof ksu === 'undefined' || !ksu || typeof ksu.exec !== 'function') {
      $('stMeta').textContent = '请在 SukiSU 的模块列表中点击「打开」进入本页面。';
      return;
    }
    setVersion();
    $('btnRefresh').addEventListener('click', refreshStatus);
    $('btnTest').addEventListener('click', testChannel);
    $('btnSaveTimeout').addEventListener('click', saveTimeout);
    $('logToggle').addEventListener('change', onLogToggle);
    $('btnLoadLog').addEventListener('click', loadLog);
    $('btnClearLog').addEventListener('click', clearLog);
    refreshStatus();
    loadLog();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
