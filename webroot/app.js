(function () {
  'use strict';

  const CHAN = '/data/user/0/io.github.ccch1mneyyy.dsh_app/files/runtime/dev-view/.dsh-root.v3';
  const STATE = '/data/adb/dsh-ksu-bridge';
  const MODDIR = '/data/adb/modules/dsh-ksu-bridge';
  const BUSYBOX = '/data/adb/ksu/bin/busybox';
  const LOG_TAIL_BYTES = 8192;
  const AUTO_REFRESH_MS = 5000;
  const AUTO_REFRESH_KEY = 'dshRootBridgeAutoRefresh';
  const FULL_LOG_PATH = '/data/adb/dsh-ksu-bridge/error.log';
  const FULL_WORKER_LOG_PATH = '/data/adb/dsh-ksu-bridge/worker.log';

  let execCounter = 0;
  let statusBusy = false;
  let testBusy = false;
  let logBusy = false;
  let taskBusy = false;
  let workerLogBusy = false;
  let timeoutDirty = false;
  let lastStatusTimeout = '300';
  let lastStatusAt = '';
  let autoRefreshEnabled = true;
  let autoRefreshTimer = null;
  let clearArmed = false;
  let clearArmTimer = null;
  let cleanArmed = false;
  let cleanArmTimer = null;
  let currentLogText = '';
  let currentWorkerLogText = '';
  let lastTaskCounts = null;
  let detailRequestId = 0;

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

  function nowLabel() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function nowDateTime() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function formatDuration(seconds) {
    if (seconds == null || !isFinite(seconds)) return '—';
    const s = Math.max(0, Math.round(seconds));
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm' + (s % 60 ? ' ' + (s % 60) + 's' : '');
    const h = Math.floor(m / 60);
    return h + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '');
  }

  function formatEpoch(epoch) {
    const n = Number(epoch);
    if (!n) return '—';
    const d = new Date(n * 1000);
    const pad = (v) => String(v).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  const LOG_HIGHLIGHT = /(error|failed|fail|timeout|timed out|killed|denied|fatal|abort(?:ed)?|异常|失败|超时|拒绝|中断)/gi;

  function renderLogText(text) {
    return escapeHtml(text).replace(LOG_HIGHLIGHT, '<span class="log-hi">$1</span>');
  }

  function updateTimeoutDirtyFlag() {
    const flag = $('timeoutDirty');
    if (flag) flag.hidden = !timeoutDirty;
  }

  function fallbackCopyText(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopyText(text));
    }
    return Promise.resolve(fallbackCopyText(text));
  }

  function readAutoRefreshPref() {
    try {
      const stored = localStorage.getItem(AUTO_REFRESH_KEY);
      return stored === null ? true : stored === '1';
    } catch (e) {
      return true;
    }
  }

  function writeAutoRefreshPref(value) {
    try {
      localStorage.setItem(AUTO_REFRESH_KEY, value ? '1' : '0');
    } catch (e) { /* ignore */ }
  }

  function startAutoRefresh() {
    if (autoRefreshTimer) return;
    autoRefreshTimer = setInterval(() => {
      if (autoRefreshEnabled && document.visibilityState === 'visible') refreshAll();
    }, AUTO_REFRESH_MS);
  }

  function stopAutoRefresh() {
    if (autoRefreshTimer) {
      clearInterval(autoRefreshTimer);
      autoRefreshTimer = null;
    }
  }

  function syncAutoRefresh() {
    if (autoRefreshEnabled && document.visibilityState === 'visible') startAutoRefresh();
    else stopAutoRefresh();
  }

  function onAutoRefreshToggle() {
    const box = $('autoRefreshToggle');
    autoRefreshEnabled = !!box.checked;
    writeAutoRefreshPref(autoRefreshEnabled);
    syncAutoRefresh();
    toast(autoRefreshEnabled ? '自动刷新已开启' : '自动刷新已暂停');
    if (autoRefreshEnabled) refreshAll();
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
WS=0
[ -f "$STATE/worker.log" ] && WS=$(wc -c < "$STATE/worker.log" 2>/dev/null)
echo "workerlogsize=$WS"
SS=0
[ -f "$STATE/service.log" ] && SS=$(wc -c < "$STATE/service.log" 2>/dev/null)
echo "servicelogsize=$SS"
`;

  const TEST_CMD = `
(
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
# 测试任务不进入历史：读完输出后清理
rm -rf "$CHAN/done/$JOB" 2>/dev/null
# 必须用子 shell：直接 exit 会杀掉 ksu.exec 的 libsu shell，导致 errno 变成 1
(exit "$RC")
)
`;

  const TASK_CMD = `
(
CHAN='${CHAN}'
echo "NOW=$(date +%s)"
echo "QUEUE=$(ls -1 "$CHAN/queue" 2>/dev/null | wc -l)"
echo "RUNNING=$(ls -1 "$CHAN/running" 2>/dev/null | wc -l)"
echo "DONE=$(ls -1 "$CHAN/done" 2>/dev/null | wc -l)"
list_job() {
  lj_status=$1
  lj_id=$2
  lj_dir=$3
  lj_kind=$(head -n 1 "$lj_dir/kind" 2>/dev/null)
  [ -n "$lj_kind" ] || lj_kind=unknown
  lj_rc=$(head -n 1 "$lj_dir/rc" 2>/dev/null)
  lj_started=$(head -n 1 "$lj_dir/started" 2>/dev/null)
  lj_ended=$(head -n 1 "$lj_dir/ended" 2>/dev/null)
  lj_deadline=$(head -n 1 "$lj_dir/deadline" 2>/dev/null)
  printf 'J\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$lj_status" "$lj_id" "$lj_kind" "$lj_rc" "$lj_started" "$lj_ended" "$lj_deadline"
}
ls -1 "$CHAN/running" 2>/dev/null | while IFS= read -r jid; do
  case "$jid" in ''|*[!A-Za-z0-9._-]*) continue ;; esac
  d="$CHAN/running/$jid"
  [ -d "$d" ] || continue
  [ -L "$d" ] && continue
  list_job running "$jid" "$d"
done
qcount=0
ls -1tr "$CHAN/queue" 2>/dev/null | while IFS= read -r jid; do
  case "$jid" in ''|*[!A-Za-z0-9._-]*) continue ;; esac
  d="$CHAN/queue/$jid"
  [ -d "$d" ] || continue
  [ -L "$d" ] && continue
  list_job queue "$jid" "$d"
  qcount=$((qcount+1))
  if [ "$qcount" -ge 20 ]; then break; fi
done
dcount=0
ls -1t "$CHAN/done" 2>/dev/null | while IFS= read -r jid; do
  case "$jid" in ''|*[!A-Za-z0-9._-]*) continue ;; esac
  d="$CHAN/done/$jid"
  [ -d "$d" ] || continue
  [ -L "$d" ] && continue
  list_job done "$jid" "$d"
  dcount=$((dcount+1))
  if [ "$dcount" -ge 20 ]; then break; fi
done
exit 0
)
`;

  const CLEAN_DONE_CMD = `
CHAN='${CHAN}'
n=0
for d in "$CHAN/done"/*; do
  [ -d "$d" ] || continue
  [ -L "$d" ] && continue
  rm -rf "$d" 2>/dev/null && n=$((n+1))
done
echo "cleaned=$n"
`;

  const WORKER_LOG_CMD = `
STATE='${STATE}'
if [ -f "$STATE/worker.log" ]; then
  tail -c ${LOG_TAIL_BYTES} "$STATE/worker.log" 2>/dev/null
fi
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

  function buildTaskDetailCmd(id, tag) {
    return `
(
CHAN='${CHAN}'
JOB='${id}'
STATUS='missing'
DIR=''
for s in queue running done; do
  if [ -d "$CHAN/$s/$JOB" ] && [ ! -L "$CHAN/$s/$JOB" ]; then
    STATUS="$s"
    DIR="$CHAN/$s/$JOB"
    break
  fi
done
echo "STATUS=$STATUS"
echo "JOB=$JOB"
if [ -z "$DIR" ]; then
  exit 0
fi
echo "KIND=$(head -n 1 "$DIR/kind" 2>/dev/null)"
echo "DEADLINE=$(head -n 1 "$DIR/deadline" 2>/dev/null)"
echo "STARTED=$(head -n 1 "$DIR/started" 2>/dev/null)"
echo "ENDED=$(head -n 1 "$DIR/ended" 2>/dev/null)"
echo "RC=$(head -n 1 "$DIR/rc" 2>/dev/null)"
echo '${tag}:OUT'
tail -c 65536 "$DIR/stdout" 2>/dev/null
echo
echo '${tag}:ERR'
tail -c 65536 "$DIR/stderr" 2>/dev/null
echo
)
`;
  }

  function buildSaveTimeoutCmd(value) {
    return `
(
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
)
`;
  }

  function buildLogToggleCmd(enabled) {
    const value = enabled ? '1' : '0';
    return `
(
STATE='${STATE}'
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
printf '%s\\n' '${value}' > "$STATE/config/error-log" 2>/dev/null || { echo '写入开关失败' >&2; exit 1; }
chmod 0600 "$STATE/config/error-log" 2>/dev/null
echo "enabled=${value}"
)
`;
  }

  function setTile(id, text, tone) {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'v' + (tone ? ' ' + tone : '');
    delete el.dataset.prev;
    const tile = el.closest('.stat');
    if (tile) {
      tile.dataset.tone = tone || '';
      tile.removeAttribute('title');
    }
  }

  function markStatusStale() {
    ['stWorker', 'stSupervisor', 'stReady', 'stTimeout', 'stErrlog', 'stOverlay'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      const previous = el.textContent;
      if (previous && previous !== '—' && previous !== '未知') el.dataset.prev = previous;
      el.textContent = '未知';
      el.className = 'v warn';
      const tile = el.closest('.stat');
      if (tile) {
        tile.dataset.tone = 'warn';
        if (el.dataset.prev) tile.title = '上次读取：' + el.dataset.prev;
      }
    });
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
    lastStatusTimeout = timeout;
    const input = $('timeoutInput');
    if (input) {
      if (!timeoutDirty) {
        if (document.activeElement !== input) input.value = timeout;
      } else if (input.value.trim() === timeout) {
        timeoutDirty = false;
      }
      updateTimeoutDirtyFlag();
    }
    const logToggle = $('logToggle');
    if (logToggle && !logToggle.disabled) logToggle.checked = on('errlog');
    const meta = $('stMeta');
    meta.textContent = 'WebUI: uid=' + (data.uid || '?') +
      ' · ' + (data.ctx || '未知上下文') + ' · boot_completed=' + (data.boot || '?');
    meta.classList.remove('error');
    $('stCounts').textContent = '队列 ' + (data.queue || '0') +
      ' · 运行中 ' + (data.running || '0') + ' · 已完成 ' + (data.done || '0');
    lastStatusAt = nowLabel();
    $('stUpdated').textContent = '最后更新 ' + lastStatusAt;
  }

  async function refreshStatus(manual) {
    if (statusBusy) return;
    statusBusy = true;
    const btn = $('btnRefresh');
    const label = btn ? btn.textContent : '';
    if (manual && btn) {
      btn.disabled = true;
      btn.textContent = '刷新中…';
    }
    try {
      const r = await ksuExec(STATUS_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      applyStatus(parseKV(r.stdout));
    } catch (err) {
      markStatusStale();
      const meta = $('stMeta');
      meta.textContent = '读取状态失败：' + describeError(err) + '（状态已过期）';
      meta.classList.add('error');
      $('stCounts').textContent = '';
      $('stUpdated').textContent = lastStatusAt ? '上次成功更新 ' + lastStatusAt : '尚未成功读取';
    } finally {
      statusBusy = false;
      if (manual && btn) {
        btn.disabled = false;
        btn.textContent = label || '刷新';
      }
    }
  }

  function parseTaskList(text) {
    const meta = {};
    const rows = [];
    String(text || '').split(/\r?\n/).forEach((line) => {
      if (!line) return;
      if (line.indexOf('J\t') === 0) {
        const parts = line.split('\t');
        if (parts.length >= 8) {
          rows.push({
            status: parts[1],
            id: parts[2],
            kind: parts[3],
            rc: parts[4],
            started: parts[5],
            ended: parts[6],
            deadline: parts[7],
          });
        }
        return;
      }
      const i = line.indexOf('=');
      if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    });
    return { meta, rows };
  }

  function taskStatusInfo(status, rc) {
    if (status === 'queue') return { label: '排队中', tone: 'info' };
    if (status === 'running') return { label: '运行中', tone: 'info' };
    if (rc === '0') return { label: '成功', tone: 'ok' };
    if (rc === '124') return { label: '超时', tone: 'bad' };
    if (rc === '125') return { label: '中断', tone: 'warn' };
    return { label: '失败', tone: 'bad' };
  }

  function taskDuration(row, nowSeconds) {
    const start = Number(row.started || 0);
    const end = Number(row.ended || 0);
    if (row.status === 'running' && start > 0) return Math.max(0, nowSeconds - start);
    if (start > 0 && end > 0) return Math.max(0, end - start);
    return null;
  }

  function taskRowMeta(row, nowSeconds) {
    const parts = [];
    if (row.kind) parts.push(row.kind);
    const duration = taskDuration(row, nowSeconds);
    if (row.status === 'queue') {
      const deadline = Number(row.deadline || 0);
      if (deadline > 0) {
        const remain = deadline - nowSeconds;
        parts.push(remain > 0 ? '截止还有 ' + formatDuration(remain) : '已过截止时间');
      }
    } else if (duration != null) {
      parts.push(formatDuration(duration));
    }
    if (row.status === 'done') parts.push('rc ' + (row.rc || '?'));
    return parts.join(' · ');
  }

  function renderTaskList(rows, meta) {
    const list = $('taskList');
    list.textContent = '';
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'task-empty';
      empty.textContent = '暂无任务';
      list.appendChild(empty);
      return;
    }
    const nowSeconds = Number(meta.NOW) || Math.floor(Date.now() / 1000);
    rows.forEach((row) => {
      const info = taskStatusInfo(row.status, row.rc);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'task-row';
      button.dataset.job = row.id;
      button.title = '查看任务 ' + row.id + ' 的详情';
      const main = document.createElement('span');
      main.className = 'task-main';
      const badge = document.createElement('span');
      badge.className = 'task-status ' + info.tone;
      badge.textContent = info.label;
      const idSpan = document.createElement('span');
      idSpan.className = 'task-id';
      idSpan.textContent = row.id;
      main.appendChild(badge);
      main.appendChild(idSpan);
      const metaSpan = document.createElement('span');
      metaSpan.className = 'task-meta';
      metaSpan.textContent = taskRowMeta(row, nowSeconds);
      button.appendChild(main);
      button.appendChild(metaSpan);
      list.appendChild(button);
    });
  }

  async function loadTasks(manual) {
    if (taskBusy) return;
    taskBusy = true;
    const btn = $('btnLoadTasks');
    const label = btn ? btn.textContent : '';
    if (manual && btn) {
      btn.disabled = true;
      btn.textContent = '读取中…';
    }
    const metaEl = $('taskMeta');
    try {
      const r = await ksuExec(TASK_CMD);
      if (r.errno !== 0) {
        const detail = [r.stderr.trim(), r.stdout.trim().slice(0, 300)]
          .filter(Boolean)
          .join(' | ');
        throw new Error('exit ' + r.errno + (detail ? '：' + detail : ''));
      }
      const parsed = parseTaskList(r.stdout);
      lastTaskCounts = parsed.meta;
      renderTaskList(parsed.rows, parsed.meta);
      const doneTotal = Number(parsed.meta.DONE || 0);
      metaEl.textContent = '队列 ' + (parsed.meta.QUEUE || '0') +
        ' · 运行中 ' + (parsed.meta.RUNNING || '0') +
        ' · 已完成 ' + (parsed.meta.DONE || '0') +
        (doneTotal > 20 ? ' · 仅显示最近 20 条' : '') +
        ' · 更新于 ' + nowLabel();
      metaEl.classList.remove('error');
    } catch (err) {
      metaEl.textContent = '读取任务失败：' + describeError(err);
      metaEl.classList.add('error');
    } finally {
      taskBusy = false;
      if (manual && btn) {
        btn.disabled = false;
        btn.textContent = label || '刷新';
      }
    }
  }

  function parseTaskDetail(text, tag) {
    const outMarker = tag + ':OUT\n';
    const errMarker = tag + ':ERR\n';
    let headerText = text;
    let out = '';
    let err = '';
    const oi = text.indexOf(outMarker);
    if (oi >= 0) {
      headerText = text.slice(0, oi);
      const ei = text.indexOf(errMarker, oi + outMarker.length);
      if (ei >= 0) {
        out = text.slice(oi + outMarker.length, ei);
        err = text.slice(ei + errMarker.length);
      } else {
        out = text.slice(oi + outMarker.length);
      }
    }
    return {
      header: parseKV(headerText),
      stdout: out.replace(/\n$/, ''),
      stderr: err.replace(/\n$/, ''),
    };
  }

  function closeTaskDetail() {
    detailRequestId++;
    $('taskDetailWrap').hidden = true;
    $('taskDetailTitle').textContent = '';
    $('taskDetailPre').textContent = '';
  }

  async function loadTaskDetail(id) {
    if (!/^[A-Za-z0-9._-]+$/.test(id || '')) {
      toast('无效的任务 ID');
      return;
    }
    const req = ++detailRequestId;
    const wrap = $('taskDetailWrap');
    const title = $('taskDetailTitle');
    const pre = $('taskDetailPre');
    wrap.hidden = false;
    title.textContent = '任务 ' + id;
    pre.textContent = '正在读取任务详情…';
    const tag = 'DSHTAG' + Date.now() + Math.random().toString(36).slice(2);
    try {
      const r = await ksuExec(buildTaskDetailCmd(id, tag));
      if (req !== detailRequestId) return;
      const parsed = parseTaskDetail(r.stdout, tag);
      const data = parsed.header;
      if (r.errno !== 0 && data.STATUS !== 'missing') {
        throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      }
      if (!data.STATUS || data.STATUS === 'missing') {
        pre.textContent = '任务不存在，可能已被清理：' + id;
        return;
      }
      const info = taskStatusInfo(data.STATUS, data.RC);
      const duration = taskDuration({
        status: data.STATUS,
        started: data.STARTED,
        ended: data.ENDED,
        deadline: data.DEADLINE,
      }, Math.floor(Date.now() / 1000));
      const lines = [];
      lines.push('任务: ' + id);
      lines.push('状态: ' + info.label);
      lines.push('类型: ' + (data.KIND || 'unknown'));
      if (data.RC !== undefined && data.RC !== '') lines.push('退出码: ' + data.RC);
      lines.push('耗时: ' + (duration != null ? formatDuration(duration) : '—'));
      lines.push('开始: ' + formatEpoch(data.STARTED));
      if (data.ENDED) lines.push('结束: ' + formatEpoch(data.ENDED));
      if (data.DEADLINE) lines.push('截止: ' + formatEpoch(data.DEADLINE));
      lines.push('');
      lines.push('--- stdout ---');
      lines.push(parsed.stdout || '（无输出）');
      lines.push('');
      lines.push('--- stderr ---');
      lines.push(parsed.stderr || '（无输出）');
      pre.innerHTML = renderLogText(lines.join('\n'));
    } catch (err) {
      if (req !== detailRequestId) return;
      pre.textContent = '读取任务详情失败：' + describeError(err);
    }
  }

  function disarmCleanDone() {
    cleanArmed = false;
    cleanArmTimer = null;
    const btn = $('btnCleanDone');
    if (!btn) return;
    btn.textContent = '清理已完成';
    btn.classList.remove('danger-armed');
    btn.disabled = false;
  }

  async function cleanDone() {
    const btn = $('btnCleanDone');
    if (!cleanArmed) {
      if (lastTaskCounts && Number(lastTaskCounts.DONE || 0) === 0) {
        toast('没有已完成任务');
        return;
      }
      cleanArmed = true;
      btn.textContent = '再点一次清理';
      btn.classList.add('danger-armed');
      cleanArmTimer = setTimeout(disarmCleanDone, 3000);
      return;
    }
    if (cleanArmTimer) {
      clearTimeout(cleanArmTimer);
      cleanArmTimer = null;
    }
    cleanArmed = false;
    btn.disabled = true;
    btn.textContent = '清理中…';
    btn.classList.remove('danger-armed');
    try {
      const r = await ksuExec(CLEAN_DONE_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      const kv = parseKV(r.stdout);
      toast('已清理 ' + (kv.cleaned || '0') + ' 个已完成任务');
      closeTaskDetail();
      await loadTasks(false);
      await refreshStatus(false);
    } catch (err) {
      toast('清理失败：' + describeError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = '清理已完成';
    }
  }

  async function loadWorkerLog(manual) {
    if (workerLogBusy) return;
    workerLogBusy = true;
    const btn = $('btnLoadWorkerLog');
    const label = btn ? btn.textContent : '';
    if (manual && btn) {
      btn.disabled = true;
      btn.textContent = '读取中…';
    }
    const pre = $('workerLogPre');
    const meta = $('workerLogMeta');
    try {
      const r = await ksuExec(WORKER_LOG_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      const text = r.stdout.replace(/\s+$/, '');
      currentWorkerLogText = text;
      if (text) {
        pre.innerHTML = renderLogText(text);
        const lineCount = text.split(/\r?\n/).length;
        meta.textContent = '共 ' + lineCount + ' 行 · 仅显示最后 8 KB · 更新于 ' + nowLabel();
        meta.title = '完整内容位于 ' + FULL_WORKER_LOG_PATH;
      } else {
        pre.textContent = '暂无 Worker 日志';
        meta.textContent = '更新于 ' + nowLabel();
        meta.removeAttribute('title');
      }
      meta.classList.remove('error');
    } catch (err) {
      currentWorkerLogText = '';
      pre.textContent = '读取 Worker 日志失败：' + describeError(err);
      meta.textContent = '读取 Worker 日志失败：' + describeError(err);
      meta.classList.add('error');
    } finally {
      workerLogBusy = false;
      if (manual && btn) {
        btn.disabled = false;
        btn.textContent = label || '刷新';
      }
    }
  }

  async function copyWorkerLog() {
    if (!currentWorkerLogText) {
      toast('暂无 Worker 日志可复制');
      return;
    }
    const ok = await copyText(currentWorkerLogText);
    toast(ok ? 'Worker 日志已复制' : '复制失败，请长按日志手动复制');
  }

  async function copyDiagnostics() {
    const btn = $('btnCopyDiag');
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '复制中…';
    try {
      const r = await ksuExec(STATUS_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      const data = parseKV(r.stdout);
      const info = moduleMeta();
      const moduleName = String(info.name || $('moduleTitle').textContent || 'DSH Root Bridge').trim();
      const version = String(info.version || $('versionBadge').textContent || '').trim();
      const lines = [];
      lines.push('DSH Root Bridge 诊断摘要');
      lines.push('时间: ' + nowDateTime());
      lines.push('模块: ' + moduleName + (version ? ' ' + version : ''));
      lines.push('WebUI: uid=' + (data.uid || '?') + ' · ' + (data.ctx || '未知上下文'));
      lines.push('boot_completed=' + (data.boot || '?'));
      lines.push('Worker: ' + (data.worker === '1' ? '运行中' : '未运行') +
        ' · Supervisor: ' + (data.supervisor === '1' ? '运行中' : '未运行') +
        ' · 通道: ' + (data.ready === '1' ? '就绪' : '不可用'));
      lines.push('队列 ' + (data.queue || '0') +
        ' · 运行中 ' + (data.running || '0') +
        ' · 已完成 ' + (data.done || '0'));
      lines.push('默认超时: ' + (data.timeout || '?') + ' 秒 · 异常日志记录: ' + (data.errlog === '1' ? '开启' : '关闭'));
      lines.push('Overlay: ' + (data.overlay || '0') + ' 项' + (data.pending === '1' ? '（待确认）' : ''));
      lines.push('日志大小: error.log ' + (data.logsize || '0') +
        ' B · worker.log ' + (data.workerlogsize || '0') +
        ' B · service.log ' + (data.servicelogsize || '0') + ' B');
      const ok = await copyText(lines.join('\n'));
      toast(ok ? '诊断摘要已复制' : '复制失败，请手动截图');
    } catch (err) {
      toast('复制诊断失败：' + describeError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = label || '复制诊断';
    }
  }

  function refreshAll() {
    refreshStatus(false);
    loadTasks(false);
    loadWorkerLog(false);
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
    const started = Date.now();
    try {
      const r = await ksuExec(TEST_CMD);
      const elapsed = Date.now() - started;
      const kv = parseKV(r.stdout);
      const ok = r.errno === 0 && kv.RC === '0' &&
        /uid=0\(root\)/.test(r.stdout) && /u:r:ksu:s0/.test(r.stdout);
      const lines = [];
      lines.push(ok ? 'Root 通道正常' : 'Root 通道测试失败');
      lines.push('退出码: ' + (kv.RC != null ? kv.RC : r.errno) + ' · 耗时: ' + elapsed + ' ms');
      if (kv.JOB) lines.push('任务: ' + kv.JOB);
      const uid = (r.stdout.match(/uid=\S+/) || [])[0];
      const ctx = (r.stdout.match(/u:r:[^\s]+/) || [])[0];
      if (uid) lines.push('身份: ' + uid);
      if (ctx) lines.push('上下文: ' + ctx);
      if (kv.STATUS) lines.push('状态: ' + kv.STATUS);
      if (!ok) {
        const out = r.stdout.trim();
        if (out) lines.push('', '--- 输出 ---', out);
        if (r.stderr.trim()) lines.push('--- stderr ---', r.stderr.trim());
      }
      box.textContent = lines.join('\n');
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
      refreshStatus(false);
    }
  }

  async function saveTimeout() {
    const btn = $('btnSaveTimeout');
    if (btn.disabled) return;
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
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const r = await ksuExec(buildSaveTimeoutCmd(String(value)));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      timeoutDirty = false;
      updateTimeoutDirtyFlag();
      toast('已保存默认超时：' + value + ' 秒');
      await refreshStatus(false);
    } catch (err) {
      toast('保存失败：' + describeError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = label || '保存';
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
      await refreshStatus(false);
      await loadLog(false);
    } catch (err) {
      box.checked = !want;
      toast('设置失败：' + describeError(err));
    } finally {
      box.disabled = false;
    }
  }

  async function loadLog(manual) {
    if (logBusy) return;
    logBusy = true;
    const btn = $('btnLoadLog');
    const label = btn ? btn.textContent : '';
    if (manual && btn) {
      btn.disabled = true;
      btn.textContent = '读取中…';
    }
    const pre = $('logPre');
    const meta = $('logMeta');
    try {
      const r = await ksuExec(LOG_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      const text = r.stdout.replace(/\s+$/, '');
      currentLogText = text;
      if (text) {
        pre.innerHTML = renderLogText(text);
        const lineCount = text.split(/\r?\n/).length;
        meta.textContent = '共 ' + lineCount + ' 行 · 仅显示最后 8 KB · 更新于 ' + nowLabel();
        meta.title = '完整内容位于 ' + FULL_LOG_PATH;
      } else {
        pre.textContent = '暂无异常日志';
        meta.textContent = '更新于 ' + nowLabel();
        meta.removeAttribute('title');
      }
      meta.classList.remove('error');
    } catch (err) {
      currentLogText = '';
      pre.textContent = '读取异常日志失败：' + describeError(err);
      meta.textContent = '读取异常日志失败：' + describeError(err);
      meta.classList.add('error');
    } finally {
      logBusy = false;
      if (manual && btn) {
        btn.disabled = false;
        btn.textContent = label || '刷新';
      }
    }
  }

  function disarmClear() {
    clearArmed = false;
    clearArmTimer = null;
    const btn = $('btnClearLog');
    if (!btn) return;
    btn.textContent = '清空';
    btn.classList.remove('danger-armed');
    btn.disabled = false;
  }

  async function clearLog() {
    const btn = $('btnClearLog');
    if (!clearArmed) {
      clearArmed = true;
      btn.textContent = '再点一次清空';
      btn.classList.add('danger-armed');
      clearArmTimer = setTimeout(disarmClear, 3000);
      return;
    }
    if (clearArmTimer) {
      clearTimeout(clearArmTimer);
      clearArmTimer = null;
    }
    clearArmed = false;
    btn.disabled = true;
    btn.textContent = '清空中…';
    btn.classList.remove('danger-armed');
    try {
      const r = await ksuExec(CLEAR_LOG_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      toast('异常日志已清空');
      await loadLog(false);
      await refreshStatus(false);
    } catch (err) {
      toast('清空失败：' + describeError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = '清空';
    }
  }

  async function copyLog() {
    if (!currentLogText) {
      toast('暂无异常日志可复制');
      return;
    }
    const ok = await copyText(currentLogText);
    toast(ok ? '异常日志已复制' : '复制失败，请长按日志手动复制');
  }

  function init() {
    if (typeof ksu === 'undefined' || !ksu || typeof ksu.exec !== 'function') {
      const meta = $('stMeta');
      meta.textContent = '请在 SukiSU 的模块列表中点击「打开」进入本页面。';
      meta.classList.add('error');
      $('taskMeta').textContent = '未检测到 SukiSU WebUI 接口';
      $('taskMeta').classList.add('error');
      $('workerLogMeta').textContent = '未检测到 SukiSU WebUI 接口';
      $('workerLogMeta').classList.add('error');
      $('logMeta').textContent = '未检测到 SukiSU WebUI 接口';
      document.querySelectorAll('button').forEach((btn) => { btn.disabled = true; });
      document.querySelectorAll('input').forEach((input) => { input.disabled = true; });
      return;
    }

    setVersion();

    autoRefreshEnabled = readAutoRefreshPref();
    $('autoRefreshToggle').checked = autoRefreshEnabled;
    $('autoRefreshToggle').addEventListener('change', onAutoRefreshToggle);

    $('timeoutInput').addEventListener('input', () => {
      timeoutDirty = true;
      updateTimeoutDirtyFlag();
    });
    $('timeoutInput').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveTimeout();
      } else if (ev.key === 'Escape') {
        $('timeoutInput').value = lastStatusTimeout;
        timeoutDirty = false;
        updateTimeoutDirtyFlag();
        $('timeoutInput').blur();
      }
    });
    document.querySelectorAll('.chip[data-timeout]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('timeoutInput');
        input.value = btn.dataset.timeout;
        timeoutDirty = true;
        updateTimeoutDirtyFlag();
        input.focus();
      });
    });

    $('btnRefresh').addEventListener('click', () => refreshStatus(true));
    $('btnTest').addEventListener('click', testChannel);
    $('btnCopyDiag').addEventListener('click', copyDiagnostics);
    $('btnSaveTimeout').addEventListener('click', saveTimeout);
    $('logToggle').addEventListener('change', onLogToggle);
    $('btnLoadLog').addEventListener('click', () => loadLog(true));
    $('btnCopyLog').addEventListener('click', copyLog);
    $('btnClearLog').addEventListener('click', clearLog);
    $('btnLoadTasks').addEventListener('click', () => loadTasks(true));
    $('btnCleanDone').addEventListener('click', cleanDone);
    $('btnCloseTask').addEventListener('click', closeTaskDetail);
    $('taskList').addEventListener('click', (ev) => {
      const row = ev.target.closest('.task-row');
      if (!row) return;
      loadTaskDetail(row.dataset.job || '');
    });
    $('btnLoadWorkerLog').addEventListener('click', () => loadWorkerLog(true));
    $('btnCopyWorkerLog').addEventListener('click', copyWorkerLog);

    document.addEventListener('visibilitychange', () => {
      syncAutoRefresh();
      if (autoRefreshEnabled && document.visibilityState === 'visible') refreshAll();
    });

    syncAutoRefresh();
    refreshAll();
    loadLog(false);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
