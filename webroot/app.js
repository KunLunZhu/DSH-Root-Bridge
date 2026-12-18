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
  const THEME_KEY = 'dshRootBridgeTheme';
  const TAB_KEY = 'dshRootBridgeTab';
  const REPO_URL = 'https://github.com/KunLunZhu/DSH-Root-Bridge';
  const CHANGELOG_URL = REPO_URL + '/blob/main/CHANGELOG.md';
  const UPDATE_API_URL = 'https://api.github.com/repos/KunLunZhu/DSH-Root-Bridge/releases/latest';

  let execCounter = 0;
  let statusBusy = false;
  let testBusy = false;
  let logBusy = false;
  let overlayBusy = false;
  let txnBusy = false;
  let doneBusy = false;
  let updateBusy = false;
  let restartBusy = false;
  let timeoutDirty = false;
  let lastStatusTimeout = '300';
  let keepDirty = false;
  let lastStatusKeep = '20';
  let doneKeepDirty = false;
  let lastStatusDoneKeep = '100';
  let doneMaxDirty = false;
  let lastStatusDoneMax = '200';
  let lastStatusAt = '';
  let autoRefreshEnabled = true;
  let autoRefreshTimer = null;
  let clearArmed = false;
  let clearArmTimer = null;
  let currentLogText = '';
  let currentTab = 'status';
  let themePreference = 'light';
  let lastStatusData = null;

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
    const versionLabel = version
      ? (version.charAt(0).toLowerCase() === 'v' ? version : 'v' + version)
      : '';
    if (versionLabel) $('versionBadge').textContent = versionLabel;
    const name = String(info.name || '').trim();
    if (name) $('moduleTitle').textContent = name;
    const displayVersion = versionLabel || ($('versionBadge') ? $('versionBadge').textContent.trim() : '');
    const infoVersion = $('infoVersion');
    if (infoVersion) {
      const code = info.versionCode != null && String(info.versionCode).trim() !== ''
        ? String(info.versionCode).trim()
        : '';
      infoVersion.textContent = displayVersion
        ? displayVersion + (code ? ' · ' + code : '')
        : '—';
    }
    const infoAuthor = $('infoAuthor');
    if (infoAuthor) infoAuthor.textContent = String(info.author || '').trim() || '—';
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

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1).replace(/\.0$/, '') + ' KB';
    return (n / 1024 / 1024).toFixed(1).replace(/\.0$/, '') + ' MB';
  }

  function formatTimestamp(epoch) {
    const n = Number(epoch);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const d = new Date(n * 1000);
    const pad = (v) => String(v).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function openExternalUrl(url) {
    try {
      if (window.ksu_download && typeof window.ksu_download.openExternal === 'function') {
        window.ksu_download.openExternal(url);
        return true;
      }
    } catch (e) { /* ignore */ }
    try {
      window.open(url, '_blank');
      return true;
    } catch (e) { /* ignore */ }
    return false;
  }

  function extractSection(text, name) {
    const marker = '--- ' + name + ' ---';
    const source = String(text || '');
    const start = source.indexOf(marker);
    if (start < 0) return '';
    let rest = source.slice(start + marker.length);
    const next = rest.search(/\n--- (stdout|stderr) ---\n?/);
    if (next >= 0) rest = rest.slice(0, next);
    return rest.trim();
  }

  function shortError(err) {
    const text = describeError(err).replace(/\s+/g, ' ').trim();
    return text.length > 120 ? text.slice(0, 117) + '…' : text;
  }

  function readThemePref() {
    try {
      const stored = localStorage.getItem(THEME_KEY);
      return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'light';
    } catch (e) {
      return 'light';
    }
  }

  function applyTheme() {
    const systemDark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const dark = themePreference === 'dark' || (themePreference === 'system' && systemDark);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#17162b' : '#fbfaff');
    document.querySelectorAll('.theme-option').forEach((btn) => {
      const active = btn.dataset.themeChoice === themePreference;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function setThemePreference(value) {
    themePreference = value === 'light' || value === 'dark' ? value : 'system';
    try { localStorage.setItem(THEME_KEY, themePreference); } catch (e) { /* ignore */ }
    applyTheme();
  }

  const DONATE_METHODS = {
    alipay: {
      src: 'donate-alipay.jpg',
      alt: '支付宝收款码',
      hint: '使用支付宝扫码打赏',
    },
    wechat: {
      src: 'donate-wechat.webp',
      alt: '微信收款码',
      hint: '使用微信扫码打赏',
    },
  };

  function setDonateMethod(method) {
    const info = DONATE_METHODS[method] || DONATE_METHODS.alipay;
    const key = DONATE_METHODS[method] ? method : 'alipay';
    const img = $('donateImage');
    if (img) {
      img.src = info.src;
      img.alt = info.alt;
    }
    const hint = $('donateHint');
    if (hint) hint.textContent = info.hint;
    document.querySelectorAll('.donate-tab').forEach((btn) => {
      const active = btn.dataset.donateMethod === key;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function openDonate(method) {
    setDonateMethod(method);
    const modal = $('donateModal');
    if (modal) modal.hidden = false;
    document.body.classList.add('modal-open');
  }

  function closeDonate() {
    const modal = $('donateModal');
    if (modal) modal.hidden = true;
    document.body.classList.remove('modal-open');
  }

  const TAB_NAMES = ['status', 'settings', 'logs', 'maintenance', 'about'];

  function readTabPref() {
    try {
      const stored = localStorage.getItem(TAB_KEY);
      return TAB_NAMES.includes(stored) ? stored : 'status';
    } catch (e) {
      return 'status';
    }
  }

  function writeTabPref(name) {
    try { localStorage.setItem(TAB_KEY, name); } catch (e) { /* ignore */ }
  }

  function activateTab(name) {
    if (!TAB_NAMES.includes(name)) name = 'status';
    currentTab = name;
    document.querySelectorAll('[data-tab-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.tabPanel !== name;
    });
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const active = btn.dataset.tab === name;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    writeTabPref(name);
    if (name === 'logs') loadLog(false);
    else if (name === 'maintenance') {
      loadOverlay(false);
      loadTransactions(false);
      loadDone(false);
    }
  }

  function armTwoStepButton(btn, idleLabel, armedLabel) {
    if (btn.dataset.armed === '1') {
      btn.dataset.armed = '';
      if (btn._armTimer) {
        clearTimeout(btn._armTimer);
        btn._armTimer = null;
      }
      return true;
    }
    btn.dataset.armed = '1';
    btn.textContent = armedLabel;
    btn.classList.add('danger-armed');
    btn._armTimer = setTimeout(() => {
      if (!btn.isConnected) return;
      btn.dataset.armed = '';
      btn._armTimer = null;
      btn.textContent = idleLabel;
      btn.classList.remove('danger-armed');
    }, 3000);
    return false;
  }

  function resetArmedButton(btn, idleLabel) {
    if (btn._armTimer) {
      clearTimeout(btn._armTimer);
      btn._armTimer = null;
    }
    btn.dataset.armed = '';
    btn.textContent = idleLabel;
    btn.classList.remove('danger-armed');
    btn.disabled = false;
  }

  function compareVersions(left, right) {
    const normalize = (value) => String(value || '')
      .replace(/^v/i, '')
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map((part) => Number(part));
    const a = normalize(left);
    const b = normalize(right);
    const length = Math.max(a.length, b.length);
    for (let i = 0; i < length; i += 1) {
      const x = a[i] || 0;
      const y = b[i] || 0;
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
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

  function updateKeepDirtyFlag() {
    const flag = $('keepDirty');
    if (flag) flag.hidden = !keepDirty;
  }

  function updateDoneKeepDirtyFlag() {
    const flag = $('doneKeepDirty');
    if (flag) flag.hidden = !doneKeepDirty;
  }

  function updateDoneMaxDirtyFlag() {
    const flag = $('doneMaxDirty');
    if (flag) flag.hidden = !doneMaxDirty;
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
      if (autoRefreshEnabled && document.visibilityState === 'visible') refreshLive();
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
    if (autoRefreshEnabled) refreshLive();
  }

  function refreshLive() {
    refreshStatus(false);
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
if [ -d "$CHAN/queue" ] && [ -d "$CHAN/queue-chroot" ] && [ -d "$CHAN/running" ] && [ -d "$CHAN/done" ]; then
  echo "ready=1"
else
  echo "ready=0"
fi
Q1=$(ls -1 "$CHAN/queue" 2>/dev/null | wc -l)
Q2=$(ls -1 "$CHAN/queue-chroot" 2>/dev/null | wc -l)
echo "queue=$((Q1 + Q2))"
echo "running=$(ls -1 "$CHAN/running" 2>/dev/null | wc -l)"
echo "done=$(ls -1 "$CHAN/done" 2>/dev/null | wc -l)"
T=$(cat "$CHAN/timeout" 2>/dev/null)
[ -n "$T" ] || T=300
echo "timeout=$T"
K=$(cat "$STATE/config/txn-keep" 2>/dev/null)
case "$K" in
  ''|*[!0-9]*) K=20 ;;
esac
[ "$K" -ge 1 ] && [ "$K" -le 500 ] || K=20
echo "keep=$K"
DK=$(cat "$STATE/config/done-keep" 2>/dev/null)
case "$DK" in
  ''|*[!0-9]*) DK=100 ;;
esac
[ "$DK" -ge 20 ] && [ "$DK" -le 500 ] || DK=100
echo "done_keep=$DK"
DM=$(cat "$STATE/config/done-max-mb" 2>/dev/null)
case "$DM" in
  ''|*[!0-9]*) DM=200 ;;
esac
[ "$DM" -ge 20 ] && [ "$DM" -le 2000 ] || DM=200
echo "done_max_mb=$DM"
L=0
[ -f "$STATE/config/error-log" ] && [ "$(cat "$STATE/config/error-log" 2>/dev/null)" = "1" ] && L=1
echo "errlog=$L"
A=1
[ -f "$STATE/config/accel" ] && [ "$(cat "$STATE/config/accel" 2>/dev/null)" = "0" ] && A=0
echo "accel=$A"
C=0
[ -f "$CHAN/chroot-ready" ] && C=1
echo "chroot=$C"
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

  const OVERLAY_CMD = `
(
STATE='${STATE}'
OV="$STATE/overlay"
P=0
[ -f "$OV/pending" ] && P=1
echo "PENDING=$P"
if [ -f "$OV/manifest" ]; then
  while IFS= read -r target; do
    [ -n "$target" ] || continue
    case "$target" in
      /*) ;;
      *) continue ;;
    esac
    src="$OV/files$target"
    size=0
    [ -f "$src" ] && size=$(stat -c %s "$src" 2>/dev/null)
    case "$size" in ''|*[!0-9]*) size=0 ;; esac
    printf 'O\\t%s\\t%s\\n' "$size" "$target"
  done < "$OV/manifest"
fi
exit 0
)
`;

  const TXN_CMD = `
(
STATE='${STATE}'
TXROOT="$STATE/transactions"
TOTAL=0
[ -d "$TXROOT" ] && TOTAL=$(ls -1 "$TXROOT" 2>/dev/null | wc -l)
echo "TOTAL=$TOTAL"
if [ -d "$TXROOT" ]; then
  n=0
  ls -1t "$TXROOT" 2>/dev/null | while IFS= read -r tid; do
    case "$tid" in ''|*[!A-Za-z0-9._-]*) continue ;; esac
    d="$TXROOT/$tid"
    [ -d "$d" ] || continue
    [ -L "$d" ] && continue
    status=$(head -n 1 "$d/status" 2>/dev/null)
    op=$(head -n 1 "$d/op" 2>/dev/null)
    target=$(head -n 1 "$d/target" 2>/dev/null)
    time=$(head -n 1 "$d/time" 2>/dev/null)
    [ -n "$status" ] || status=unknown
    [ -n "$op" ] || op=unknown
    printf 'T\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$tid" "$status" "$op" "$time" "$target"
    n=$((n+1))
    if [ "$n" -ge 5 ]; then break; fi
  done
fi
exit 0
)
`;

  const DONE_STATS_CMD = `
(
CHAN='${CHAN}'
STATE='${STATE}'
MODDIR='${MODDIR}'
if [ ! -f "$MODDIR/bin/dsh-done-clean" ]; then
  echo 'ERROR=missing-helper'
  exit 1
fi
DSH_ROOT_STATEDIR="$STATE" sh "$MODDIR/bin/dsh-done-clean" --stats "$CHAN"
)
`;

  const DONE_CLEAN_CMD = `
(
CHAN='${CHAN}'
STATE='${STATE}'
MODDIR='${MODDIR}'
if [ ! -f "$MODDIR/bin/dsh-done-clean" ]; then
  echo 'ERROR=missing-helper'
  exit 1
fi
DSH_ROOT_STATEDIR="$STATE" sh "$MODDIR/bin/dsh-done-clean" --clean "$CHAN"
)
`;

  const RESTART_CMD = `
(
MODDIR='${MODDIR}'
BB='${BUSYBOX}'
if [ -x "$BB" ]; then
  pids=$("$BB" pgrep -f "$MODDIR/dsh-rootd.sh" 2>/dev/null)
  if [ -n "$pids" ]; then
    kill -TERM $pids 2>/dev/null
    i=0
    while [ "$i" -lt 50 ]; do
      "$BB" pgrep -f "$MODDIR/dsh-rootd.sh" >/dev/null 2>&1 || break
      sleep 0.2
      i=$((i+1))
    done
    if "$BB" pgrep -f "$MODDIR/dsh-rootd.sh" >/dev/null 2>&1; then
      echo 'restarted=0'
      exit 1
    fi
  fi
  if ! "$BB" pgrep -f "$MODDIR/watchdog.sh" >/dev/null 2>&1; then
    /system/bin/sh "$MODDIR/service.sh" >/dev/null 2>&1
  fi
  i=0
  while [ "$i" -lt 50 ]; do
    if "$BB" pgrep -f "$MODDIR/dsh-rootd.sh" >/dev/null 2>&1; then
      echo 'restarted=1'
      exit 0
    fi
    sleep 0.2
    i=$((i+1))
  done
  echo 'restarted=0'
  exit 1
fi
echo 'restarted=0'
exit 1
)
`;

  const UPDATE_CMD = `
(
curl -fsSL --max-time 10 -H 'Accept: application/vnd.github+json' '${UPDATE_API_URL}' 2>/dev/null
)
`;

  function buildTxnActionCmd(op, value) {
    const field = op === 'rollback' ? 'txid' : (op === 'cleanup' ? '' : 'target');
    const quoted = "'" + String(value).replace(/'/g, "'\\''") + "'";
    const fieldWrite = field ? `printf '%s' ${quoted} > "$NEW/${field}" || exit 1` : '';
    return `
(
CHAN='${CHAN}'
if [ ! -d "$CHAN/queue" ] || [ ! -d "$CHAN/done" ]; then
  echo 'STATUS=NO_CHANNEL'
  exit 3
fi
JOB="webui-${op}-$(date +%s)-$$"
NEW="$CHAN/.new.$JOB"
Q="$CHAN/queue/$JOB"
mkdir -p "$NEW" 2>/dev/null || { echo 'STATUS=ERROR'; echo '无法创建任务目录'; exit 1; }
printf '%s\\n' 'txn' > "$NEW/kind" || exit 1
printf '%s\\n' '${op}' > "$NEW/op" || exit 1
printf '%s\\n' "$(( $(date +%s) + 10 ))" > "$NEW/deadline" || exit 1
printf '%s\\n' '0' > "$NEW/allow_empty" || exit 1
    ${fieldWrite}
mv "$NEW" "$Q" 2>/dev/null || { rm -rf "$NEW"; echo 'STATUS=ERROR'; echo '无法提交任务'; exit 1; }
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
rm -rf "$CHAN/done/$JOB" 2>/dev/null
(exit "$RC")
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

  function buildSaveKeepCmd(value) {
    return `
(
T='${value}'
STATE='${STATE}'
case "$T" in
  ''|*[!0-9]*) echo '无效的保留数量' >&2; exit 2 ;;
esac
[ "$T" -ge 1 ] && [ "$T" -le 500 ] || { echo '保留数量必须在 1-500 条之间' >&2; exit 2; }
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
printf '%s\\n' "$T" > "$STATE/config/txn-keep.new.$$" 2>/dev/null || { echo '写入配置失败' >&2; exit 1; }
chmod 0600 "$STATE/config/txn-keep.new.$$" 2>/dev/null
mv -f "$STATE/config/txn-keep.new.$$" "$STATE/config/txn-keep" 2>/dev/null || {
  rm -f "$STATE/config/txn-keep.new.$$"
  echo '写入配置失败' >&2
  exit 1
}
echo "saved=$T"
)
`;
  }

  function buildSaveDoneKeepCmd(value) {
    return `
(
T='${value}'
STATE='${STATE}'
case "$T" in
  ''|*[!0-9]*) echo '无效的任务保留数量' >&2; exit 2 ;;
esac
[ "$T" -ge 20 ] && [ "$T" -le 500 ] || { echo '任务保留数量必须在 20-500 条之间' >&2; exit 2; }
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
printf '%s\\n' "$T" > "$STATE/config/done-keep.new.$$" 2>/dev/null || { echo '写入配置失败' >&2; exit 1; }
chmod 0600 "$STATE/config/done-keep.new.$$" 2>/dev/null
mv -f "$STATE/config/done-keep.new.$$" "$STATE/config/done-keep" 2>/dev/null || {
  rm -f "$STATE/config/done-keep.new.$$"
  echo '写入配置失败' >&2
  exit 1
}
echo "saved=$T"
)
`;
  }

  function buildSaveDoneMaxCmd(value) {
    return `
(
T='${value}'
STATE='${STATE}'
case "$T" in
  ''|*[!0-9]*) echo '无效的任务占用上限' >&2; exit 2 ;;
esac
[ "$T" -ge 20 ] && [ "$T" -le 2000 ] || { echo '任务占用上限必须在 20-2000 MB 之间' >&2; exit 2; }
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
printf '%s\\n' "$T" > "$STATE/config/done-max-mb.new.$$" 2>/dev/null || { echo '写入配置失败' >&2; exit 1; }
chmod 0600 "$STATE/config/done-max-mb.new.$$" 2>/dev/null
mv -f "$STATE/config/done-max-mb.new.$$" "$STATE/config/done-max-mb" 2>/dev/null || {
  rm -f "$STATE/config/done-max-mb.new.$$"
  echo '写入配置失败' >&2
  exit 1
}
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

  function buildAccelToggleCmd(enabled) {
    const value = enabled ? '1' : '0';
    return `
(
STATE='${STATE}'
CHAN='${CHAN}'
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
printf '%s\\n' '${value}' > "$STATE/config/accel" 2>/dev/null || { echo '写入开关失败' >&2; exit 1; }
chmod 0600 "$STATE/config/accel" 2>/dev/null
if [ -d "$CHAN" ]; then
  TMP="$CHAN/.accel.$$"
  if printf '%s\\n' '${value}' > "$TMP" 2>/dev/null; then
    chmod 0644 "$TMP" 2>/dev/null
    mv -f "$TMP" "$CHAN/accel" 2>/dev/null || rm -f "$TMP" 2>/dev/null
  fi
fi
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
    ['stWorker', 'stSupervisor', 'stReady', 'stChroot', 'stTimeout', 'stErrlog', 'stOverlay'].forEach((id) => {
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
    lastStatusData = data;
    const on = (key) => data[key] === '1';
    setTile('stWorker', on('worker') ? '运行中' : '未运行', on('worker') ? 'ok' : 'bad');
    setTile('stSupervisor', on('supervisor') ? '运行中' : '未运行', on('supervisor') ? 'ok' : 'bad');
    setTile('stReady', on('ready') ? '就绪' : '不可用', on('ready') ? 'ok' : 'bad');
    const accelOn = data.accel !== '0';
    if (!accelOn) setTile('stChroot', '已关闭', '');
    else if (on('chroot')) setTile('stChroot', '已就绪', 'ok');
    else setTile('stChroot', '不可用', 'warn');
    const accelToggle = $('accelToggle');
    if (accelToggle && !accelToggle.disabled) accelToggle.checked = accelOn;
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
    const keep = /^\d+$/.test(data.keep || '') ? data.keep : '20';
    lastStatusKeep = keep;
    const keepInput = $('keepInput');
    if (keepInput) {
      if (!keepDirty) {
        if (document.activeElement !== keepInput) keepInput.value = keep;
      } else if (keepInput.value.trim() === keep) {
        keepDirty = false;
      }
      updateKeepDirtyFlag();
    }
    const doneKeep = /^\d+$/.test(data.done_keep || '') ? data.done_keep : '100';
    lastStatusDoneKeep = doneKeep;
    const doneKeepInput = $('doneKeepInput');
    if (doneKeepInput) {
      if (!doneKeepDirty) {
        if (document.activeElement !== doneKeepInput) doneKeepInput.value = doneKeep;
      } else if (doneKeepInput.value.trim() === doneKeep) {
        doneKeepDirty = false;
      }
      updateDoneKeepDirtyFlag();
    }
    const doneMax = /^\d+$/.test(data.done_max_mb || '') ? data.done_max_mb : '200';
    lastStatusDoneMax = doneMax;
    const doneMaxInput = $('doneMaxInput');
    if (doneMaxInput) {
      if (!doneMaxDirty) {
        if (document.activeElement !== doneMaxInput) doneMaxInput.value = doneMax;
      } else if (doneMaxInput.value.trim() === doneMax) {
        doneMaxDirty = false;
      }
      updateDoneMaxDirtyFlag();
    }
    const logToggle = $('logToggle');
    if (logToggle && !logToggle.disabled) logToggle.checked = on('errlog');
    const meta = $('stMeta');
    const coreOk = on('worker') && on('supervisor') && on('ready');
    meta.textContent = coreOk
      ? '后台服务运行正常，可以放心使用'
      : '后台服务未完全就绪，可点右上角「重启后台」';
    meta.classList.remove('error');
    meta.classList.toggle('warn', !coreOk);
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
      meta.classList.remove('warn');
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

  function parseOverlay(text) {
    const result = { pending: false, entries: [] };
    String(text || '').split(/\r?\n/).forEach((line) => {
      if (!line) return;
      if (line.indexOf('PENDING=') === 0) {
        result.pending = line.slice(8).trim() === '1';
        return;
      }
      if (line.indexOf('O\t') === 0) {
        const parts = line.split('\t');
        if (parts.length >= 3) {
          result.entries.push({ size: Number(parts[1]) || 0, target: parts.slice(2).join('\t') });
        }
      }
    });
    return result;
  }

  function parseTransactions(text) {
    const result = { total: 0, rows: [] };
    String(text || '').split(/\r?\n/).forEach((line) => {
      if (!line) return;
      if (line.indexOf('TOTAL=') === 0) {
        result.total = Number(line.slice(6).trim()) || 0;
        return;
      }
      if (line.indexOf('T\t') === 0) {
        const parts = line.split('\t');
        if (parts.length >= 5) {
          result.rows.push({
            id: parts[1],
            status: parts[2],
            op: parts[3],
            time: parts[4],
            target: parts.slice(5).join('\t'),
          });
        }
      }
    });
    return result;
  }

  function txnStatusInfo(status) {
    switch (status) {
      case 'committed': return ['已提交', 'ok'];
      case 'rolled_back': return ['已回滚', 'muted'];
      case 'rollback_failed': return ['回滚失败', 'bad'];
      case 'failed': return ['失败', 'bad'];
      case 'prepared': return ['准备中', 'warn'];
      default: return [status || '未知', 'muted'];
    }
  }

  function renderOverlay(data) {
    const card = $('overlayCard');
    const meta = $('overlayMeta');
    const list = $('overlayList');
    if (!card || !meta || !list) return;
    if (!data.entries.length && !data.pending) {
      card.hidden = true;
      meta.textContent = '';
      list.textContent = '';
      return;
    }
    card.hidden = false;
    meta.textContent = '共 ' + data.entries.length + ' 项' + (data.pending ? ' · 启动待确认' : '');
    meta.classList.remove('error');
    list.textContent = '';
    if (!data.entries.length) {
      const empty = document.createElement('div');
      empty.className = 'entry-empty';
      empty.textContent = '暂无 staged 文件';
      list.appendChild(empty);
      return;
    }
    data.entries.forEach((entry) => {
      const row = document.createElement('div');
      row.className = 'entry-row';
      const main = document.createElement('div');
      main.className = 'entry-main';
      const title = document.createElement('div');
      title.className = 'entry-title';
      title.textContent = entry.target;
      const sub = document.createElement('div');
      sub.className = 'entry-sub';
      sub.textContent = '大小 ' + formatBytes(entry.size);
      main.appendChild(title);
      main.appendChild(sub);
      const actions = document.createElement('div');
      actions.className = 'entry-actions';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ghost danger';
      btn.textContent = '撤销';
      btn.dataset.overlayTarget = entry.target;
      actions.appendChild(btn);
      row.appendChild(main);
      row.appendChild(actions);
      list.appendChild(row);
    });
  }

  function renderTransactions(data) {
    const countEl = $('txnCount');
    const metaEl = $('txnMeta');
    const list = $('txnList');
    if (!countEl || !metaEl || !list) return;
    list.textContent = '';
    metaEl.classList.remove('error');
    if (!data.rows.length) {
      countEl.textContent = data.total > 0 ? '共 ' + data.total + ' 条' : '暂无改动记录';
      metaEl.textContent = '';
      return;
    }
    countEl.textContent = '共 ' + data.total + ' 条';
    metaEl.textContent = data.total > data.rows.length
      ? '仅显示最近 ' + data.rows.length + ' 条'
      : '';
    data.rows.forEach((row) => {
      const info = txnStatusInfo(row.status);
      const item = document.createElement('div');
      item.className = 'entry-row';
      const main = document.createElement('div');
      main.className = 'entry-main';
      const title = document.createElement('div');
      title.className = 'entry-title';
      title.textContent = row.target || '（无目标记录）';
      const sub = document.createElement('div');
      sub.className = 'entry-sub';
      const opLabel = row.op === 'delete' ? '删除' : (row.op === 'replace' ? '修改' : (row.op || '操作'));
      sub.textContent = opLabel + ' · ' + formatTimestamp(row.time) + ' · ' + row.id;
      main.appendChild(title);
      main.appendChild(sub);
      const actions = document.createElement('div');
      actions.className = 'entry-actions';
      const pill = document.createElement('span');
      pill.className = 'pill ' + info[1];
      pill.textContent = info[0];
      actions.appendChild(pill);
      if (row.status === 'committed') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn ghost danger';
        btn.textContent = '回滚';
        btn.dataset.txnId = row.id;
        actions.appendChild(btn);
      }
      item.appendChild(main);
      item.appendChild(actions);
      list.appendChild(item);
    });
  }

  async function loadOverlay(manual) {
    if (overlayBusy) return;
    overlayBusy = true;
    const btn = $('btnLoadOverlay');
    const label = btn ? btn.textContent : '';
    if (manual && btn) {
      btn.disabled = true;
      btn.textContent = '读取中…';
    }
    try {
      const r = await ksuExec(OVERLAY_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      renderOverlay(parseOverlay(r.stdout));
    } catch (err) {
      const shouldShow = lastStatusData &&
        (Number(lastStatusData.overlay || 0) > 0 || lastStatusData.pending === '1');
      if (shouldShow) {
        const card = $('overlayCard');
        const meta = $('overlayMeta');
        if (card) card.hidden = false;
        if (meta) {
          meta.textContent = '读取暂存修改失败：' + shortError(err);
          meta.classList.add('error');
        }
      } else if (manual) {
        toast('读取暂存修改失败：' + shortError(err));
      }
    } finally {
      overlayBusy = false;
      if (manual && btn) {
        btn.disabled = false;
        btn.textContent = label || '刷新';
      }
    }
  }

  async function loadTransactions(manual) {
    if (txnBusy) return;
    txnBusy = true;
    const btn = $('btnLoadTxn');
    const label = btn ? btn.textContent : '';
    if (manual && btn) {
      btn.disabled = true;
      btn.textContent = '读取中…';
    }
    const meta = $('txnMeta');
    try {
      const r = await ksuExec(TXN_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      renderTransactions(parseTransactions(r.stdout));
    } catch (err) {
      const count = $('txnCount');
      if (count) count.textContent = '读取失败';
      if (meta) {
        meta.textContent = '读取改动记录失败：' + shortError(err);
        meta.classList.add('error');
      }
      const list = $('txnList');
      if (list) list.textContent = '';
      if (manual) toast('读取改动记录失败：' + shortError(err));
    } finally {
      txnBusy = false;
      if (manual && btn) {
        btn.disabled = false;
        btn.textContent = label || '刷新';
      }
    }
  }

  async function cleanTransactions() {
    const btn = $('btnCleanTxn');
    if (!btn) return;
    if (!armTwoStepButton(btn, '清理事务备份', '确认清理')) return;
    btn.disabled = true;
    btn.textContent = '清理中…';
    try {
      const kv = await runTxnAction('cleanup', '');
      const deleted = Number(kv.deleted || 0);
      toast(deleted > 0 ? '已清理 ' + deleted + ' 条旧事务备份' : '没有需要清理的旧事务备份');
      await loadTransactions(false);
      await refreshStatus(false);
    } catch (err) {
      toast('清理失败：' + shortError(err));
    } finally {
      if (btn.isConnected) resetArmedButton(btn, '清理事务备份');
    }
  }

  function renderDone(kv) {
    const meta = $('doneMeta');
    if (!meta) return;
    const count = Number(kv.count || 0) || 0;
    const sizeKb = Number(kv.size_kb || 0) || 0;
    const keep = kv.keep || '100';
    const maxMb = kv.max_mb || '200';
    meta.classList.remove('error');
    if (count === 0) {
      meta.textContent = '暂无任务记录 · 保留最近 ' + keep + ' 条 / 最多 ' + maxMb + ' MB';
      return;
    }
    meta.textContent = '已完成 ' + count + ' 条 · 约 ' + formatBytes(sizeKb * 1024) +
      ' · 保留最近 ' + keep + ' 条 / 最多 ' + maxMb + ' MB';
  }

  async function loadDone(manual) {
    if (doneBusy) return;
    doneBusy = true;
    const btn = $('btnLoadDone');
    const label = btn ? btn.textContent : '';
    if (manual && btn) {
      btn.disabled = true;
      btn.textContent = '读取中…';
    }
    const meta = $('doneMeta');
    try {
      const r = await ksuExec(DONE_STATS_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      const kv = parseKV(r.stdout);
      if (kv.ERROR) throw new Error('任务记录工具缺失（请重新安装模块）');
      renderDone(kv);
    } catch (err) {
      if (meta) {
        meta.textContent = '读取任务记录失败：' + shortError(err);
        meta.classList.add('error');
      }
      if (manual) toast('读取任务记录失败：' + shortError(err));
    } finally {
      doneBusy = false;
      if (manual && btn) {
        btn.disabled = false;
        btn.textContent = label || '刷新';
      }
    }
  }

  async function cleanDone() {
    const btn = $('btnCleanDone');
    if (!btn) return;
    if (!armTwoStepButton(btn, '清理旧任务记录', '确认清理')) return;
    btn.disabled = true;
    btn.textContent = '清理中…';
    try {
      const r = await ksuExec(DONE_CLEAN_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      const kv = parseKV(r.stdout);
      const deleted = Number(kv.deleted || 0) || 0;
      const freed = (Number(kv.freed_kb || 0) || 0) * 1024;
      toast(deleted > 0
        ? '已清理 ' + deleted + ' 条旧任务记录，释放 ' + formatBytes(freed)
        : '没有需要清理的旧任务记录');
      await loadDone(false);
      await refreshStatus(false);
    } catch (err) {
      toast('清理任务记录失败：' + shortError(err));
    } finally {
      if (btn.isConnected) resetArmedButton(btn, '清理旧任务记录');
    }
  }

  async function runTxnAction(op, value) {
    const r = await ksuExec(buildTxnActionCmd(op, value));
    const kv = parseKV(r.stdout);
    if (r.errno !== 0 || kv.RC !== '0') {
      if (kv.STATUS === 'NO_CHANNEL') throw new Error('通道目录不存在');
      if (kv.STATUS === 'ERROR') throw new Error('无法提交任务');
      if (kv.STATUS === 'TIMEOUT') throw new Error('等待 worker 超时');
      const stderr = extractSection(r.stdout, 'stderr');
      throw new Error(stderr || ('exit ' + r.errno));
    }
    return kv;
  }

  async function onOverlayListClick(ev) {
    const btn = ev.target.closest('[data-overlay-target]');
    if (!btn) return;
    if (!armTwoStepButton(btn, '撤销', '确认撤销')) return;
    const target = btn.dataset.overlayTarget || '';
    if (target.charAt(0) !== '/') {
      resetArmedButton(btn, '撤销');
      toast('无效的暂存目标');
      return;
    }
    btn.disabled = true;
    btn.textContent = '撤销中…';
    try {
      await runTxnAction('unstage', target);
      toast('已撤销暂存修改');
      await loadOverlay(false);
      await loadTransactions(false);
      await refreshStatus(false);
    } catch (err) {
      toast('撤销失败：' + shortError(err));
    } finally {
      if (btn.isConnected) resetArmedButton(btn, '撤销');
    }
  }

  async function onTxnListClick(ev) {
    const btn = ev.target.closest('[data-txn-id]');
    if (!btn) return;
    if (!armTwoStepButton(btn, '回滚', '确认回滚')) return;
    const txid = btn.dataset.txnId || '';
    if (!/^[A-Za-z0-9._-]+$/.test(txid)) {
      resetArmedButton(btn, '回滚');
      toast('无效的改动记录');
      return;
    }
    btn.disabled = true;
    btn.textContent = '回滚中…';
    try {
      await runTxnAction('rollback', txid);
      toast('已回滚改动');
      await loadOverlay(false);
      await loadTransactions(false);
      await refreshStatus(false);
    } catch (err) {
      toast('回滚失败：' + shortError(err));
    } finally {
      if (btn.isConnected) resetArmedButton(btn, '回滚');
    }
  }

  async function restartWorker() {
    if (restartBusy) return;
    const btn = $('btnRestart');
    if (!armTwoStepButton(btn, '重启后台', '确认重启')) return;
    restartBusy = true;
    btn.disabled = true;
    btn.textContent = '重启中…';
    try {
      const r = await ksuExec(RESTART_CMD);
      const out = (r.stdout || '').trim();
      if (r.errno !== 0) {
        throw new Error(out.indexOf('restarted=0') >= 0
          ? '未能重启后台，可能需要重启手机'
          : ((r.stderr || '').trim() || ('exit ' + r.errno)));
      }
      toast('后台已重启');
      refreshLive();
    } catch (err) {
      toast('重启失败：' + shortError(err));
    } finally {
      restartBusy = false;
      if (btn.isConnected) resetArmedButton(btn, '重启后台');
    }
  }

  async function checkUpdate() {
    if (updateBusy) return;
    updateBusy = true;
    const btn = $('btnCheckUpdate');
    const label = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '检查中…';
    }
    const meta = $('updateMeta');
    try {
      const r = await ksuExec(UPDATE_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || '网络请求失败');
      const release = JSON.parse(r.stdout);
      const latest = String(release.tag_name || release.name || '').trim();
      if (!latest) throw new Error('响应中没有版本信息');
      const info = moduleMeta();
      const current = String(info.version ||
        ($('versionBadge') ? $('versionBadge').textContent : '')).trim();
      if (compareVersions(latest, current) > 0) {
        meta.textContent = '发现新版本 ' + latest + '，请在 SukiSU 模块更新中升级。';
      } else {
        meta.textContent = '已是最新版本（' + (current || latest) + '）';
      }
      meta.classList.remove('error');
    } catch (err) {
      meta.textContent = '检查更新失败：' + shortError(err);
      meta.classList.add('error');
    } finally {
      updateBusy = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = label || '检查更新';
      }
    }
  }

  async function copyTestResult() {
    const box = $('testResult');
    if (!box || box.hidden) {
      toast('暂无测试结果');
      return;
    }
    const text = box.textContent.trim();
    if (!text) {
      toast('暂无测试结果');
      return;
    }
    const ok = await copyText(text);
    toast(ok ? '测试结果已复制' : '复制失败');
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
      lines.push('Chroot 加速: ' + (data.accel === '0' ? '已关闭' : (data.chroot === '1' ? '已就绪' : '不可用')));
      lines.push('改动备份: 最多保留 ' + (data.keep || '20') + ' 条');
      lines.push('任务记录: 保留 ' + (data.done_keep || '100') + ' 条 · 最多 ' +
        (data.done_max_mb || '200') + ' MB · 当前已完成 ' + (data.done || '0') + ' 条');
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

  async function testChannel() {
    if (testBusy) return;
    testBusy = true;
    const btn = $('btnTest');
    const box = $('testResult');
    const actionBar = $('testResultActions');
    btn.disabled = true;
    btn.textContent = '测试中…';
    box.hidden = false;
    if (actionBar) actionBar.hidden = true;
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
      if (actionBar) actionBar.hidden = false;
      toast(ok ? 'Root 通道正常' : 'Root 通道测试失败');
    } catch (err) {
      box.className = 'result bad';
      box.textContent = 'Root 通道测试失败：' + describeError(err);
      if (actionBar) actionBar.hidden = false;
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

  async function saveKeep() {
    const btn = $('btnSaveKeep');
    if (btn.disabled) return;
    const raw = $('keepInput').value.trim();
    if (!/^\d+$/.test(raw)) {
      toast('请输入整数条数');
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 1 || value > 500) {
      toast('保留数量范围是 1-500 条');
      return;
    }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const r = await ksuExec(buildSaveKeepCmd(String(value)));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      keepDirty = false;
      updateKeepDirtyFlag();
      toast('已保存：最多保留 ' + value + ' 条改动备份');
      await refreshStatus(false);
    } catch (err) {
      toast('保存失败：' + describeError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = label || '保存';
    }
  }

  async function saveDoneKeep() {
    const btn = $('btnSaveDoneKeep');
    if (btn.disabled) return;
    const raw = $('doneKeepInput').value.trim();
    if (!/^\d+$/.test(raw)) {
      toast('请输入整数条数');
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 20 || value > 500) {
      toast('任务保留数量范围是 20-500 条');
      return;
    }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const r = await ksuExec(buildSaveDoneKeepCmd(String(value)));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      doneKeepDirty = false;
      updateDoneKeepDirtyFlag();
      toast('已保存：任务记录最多保留 ' + value + ' 条');
      await refreshStatus(false);
    } catch (err) {
      toast('保存失败：' + describeError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = label || '保存';
    }
  }

  async function saveDoneMax() {
    const btn = $('btnSaveDoneMax');
    if (btn.disabled) return;
    const raw = $('doneMaxInput').value.trim();
    if (!/^\d+$/.test(raw)) {
      toast('请输入整数 MB 数');
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 20 || value > 2000) {
      toast('任务占用上限范围是 20-2000 MB');
      return;
    }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const r = await ksuExec(buildSaveDoneMaxCmd(String(value)));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      doneMaxDirty = false;
      updateDoneMaxDirtyFlag();
      toast('已保存：任务记录最多占用 ' + value + ' MB');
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

  async function onAccelToggle() {
    const box = $('accelToggle');
    const want = box.checked;
    box.disabled = true;
    try {
      const r = await ksuExec(buildAccelToggleCmd(want));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      toast(want ? '自动加速已开启' : '自动加速已关闭，将全部走 proot');
      await refreshStatus(false);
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
      $('logMeta').textContent = '未检测到 SukiSU WebUI 接口';
      document.querySelectorAll('button').forEach((btn) => { btn.disabled = true; });
      document.querySelectorAll('input').forEach((input) => { input.disabled = true; });
      return;
    }

    setVersion();

    themePreference = readThemePref();
    applyTheme();
    const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (darkQuery) {
      const onColorSchemeChange = () => {
        if (themePreference === 'system') applyTheme();
      };
      if (typeof darkQuery.addEventListener === 'function') {
        darkQuery.addEventListener('change', onColorSchemeChange);
      } else if (typeof darkQuery.addListener === 'function') {
        darkQuery.addListener(onColorSchemeChange);
      }
    }
    document.querySelectorAll('.theme-option').forEach((btn) => {
      btn.addEventListener('click', () => setThemePreference(btn.dataset.themeChoice));
    });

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

    $('keepInput').addEventListener('input', () => {
      keepDirty = true;
      updateKeepDirtyFlag();
    });
    $('keepInput').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveKeep();
      } else if (ev.key === 'Escape') {
        $('keepInput').value = lastStatusKeep;
        keepDirty = false;
        updateKeepDirtyFlag();
        $('keepInput').blur();
      }
    });
    document.querySelectorAll('.chip[data-keep]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('keepInput');
        input.value = btn.dataset.keep;
        keepDirty = true;
        updateKeepDirtyFlag();
        input.focus();
      });
    });

    $('doneKeepInput').addEventListener('input', () => {
      doneKeepDirty = true;
      updateDoneKeepDirtyFlag();
    });
    $('doneKeepInput').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveDoneKeep();
      } else if (ev.key === 'Escape') {
        $('doneKeepInput').value = lastStatusDoneKeep;
        doneKeepDirty = false;
        updateDoneKeepDirtyFlag();
        $('doneKeepInput').blur();
      }
    });
    document.querySelectorAll('.chip[data-done-keep]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('doneKeepInput');
        input.value = btn.dataset.doneKeep;
        doneKeepDirty = true;
        updateDoneKeepDirtyFlag();
        input.focus();
      });
    });

    $('doneMaxInput').addEventListener('input', () => {
      doneMaxDirty = true;
      updateDoneMaxDirtyFlag();
    });
    $('doneMaxInput').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveDoneMax();
      } else if (ev.key === 'Escape') {
        $('doneMaxInput').value = lastStatusDoneMax;
        doneMaxDirty = false;
        updateDoneMaxDirtyFlag();
        $('doneMaxInput').blur();
      }
    });
    document.querySelectorAll('.chip[data-done-max]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('doneMaxInput');
        input.value = btn.dataset.doneMax;
        doneMaxDirty = true;
        updateDoneMaxDirtyFlag();
        input.focus();
      });
    });

    $('btnRefresh').addEventListener('click', () => refreshStatus(true));
    $('btnRestart').addEventListener('click', restartWorker);
    $('btnTest').addEventListener('click', testChannel);
    $('btnCopyTestResult').addEventListener('click', copyTestResult);
    $('btnCopyDiag').addEventListener('click', copyDiagnostics);
    $('btnSaveTimeout').addEventListener('click', saveTimeout);
    $('btnSaveKeep').addEventListener('click', saveKeep);
    $('btnSaveDoneKeep').addEventListener('click', saveDoneKeep);
    $('btnSaveDoneMax').addEventListener('click', saveDoneMax);
    $('accelToggle').addEventListener('change', onAccelToggle);
    $('logToggle').addEventListener('change', onLogToggle);
    $('btnLoadLog').addEventListener('click', () => loadLog(true));
    $('btnCopyLog').addEventListener('click', copyLog);
    $('btnClearLog').addEventListener('click', clearLog);
    $('btnLoadOverlay').addEventListener('click', () => loadOverlay(true));
    $('overlayList').addEventListener('click', onOverlayListClick);
    $('btnLoadTxn').addEventListener('click', () => loadTransactions(true));
    $('btnCleanTxn').addEventListener('click', cleanTransactions);
    $('txnList').addEventListener('click', onTxnListClick);
    $('btnLoadDone').addEventListener('click', () => loadDone(true));
    $('btnCleanDone').addEventListener('click', cleanDone);
    $('btnOpenHome').addEventListener('click', () => {
      if (!openExternalUrl(REPO_URL)) toast('无法打开项目主页');
    });
    $('btnOpenChangelog').addEventListener('click', () => {
      if (!openExternalUrl(CHANGELOG_URL)) toast('无法打开更新日志');
    });
    $('btnCheckUpdate').addEventListener('click', checkUpdate);
    $('btnDonateAlipay').addEventListener('click', () => openDonate('alipay'));
    $('btnDonateWechat').addEventListener('click', () => openDonate('wechat'));
    $('btnCloseDonate').addEventListener('click', closeDonate);
    $('donateBackdrop').addEventListener('click', closeDonate);
    document.querySelectorAll('.donate-tab').forEach((btn) => {
      btn.addEventListener('click', () => setDonateMethod(btn.dataset.donateMethod));
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && $('donateModal') && !$('donateModal').hidden) closeDonate();
    });
    setDonateMethod('alipay');
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => activateTab(btn.dataset.tab));
    });

    document.addEventListener('visibilitychange', () => {
      syncAutoRefresh();
      if (autoRefreshEnabled && document.visibilityState === 'visible') refreshLive();
    });

    activateTab(readTabPref());
    syncAutoRefresh();
    refreshLive();
    loadLog(false);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
