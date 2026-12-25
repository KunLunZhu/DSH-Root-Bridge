(function () {
  'use strict';

  const STATE = '/data/adb/dsh-ksu-bridge';
  const CHAN = STATE + '/channel';
  const MODDIR = '/data/adb/modules/dsh-ksu-bridge';
  const BUSYBOX = STATE + '/busybox';
  const LOG_TAIL_BYTES = 8192;
  const AUDIT_TAIL_BYTES = 65536;
  const AUTO_REFRESH_MS = 5000;
  const AUTO_REFRESH_KEY = 'dshRootBridgeAutoRefresh';
  const FULL_LOG_PATH = '/data/adb/dsh-ksu-bridge/error.log';
  const FULL_AUDIT_PATH = '/data/adb/dsh-ksu-bridge/audit.log';
  const THEME_KEY = 'dshRootBridgeTheme';
  const FONT_KEY = 'dshRootBridgeFont';
  const TAB_KEY = 'dshRootBridgeTab';
  const LOG_VIEW_KEY = 'dshRootBridgeLogView';
  const SETTINGS_VIEW_KEY = 'dshRootBridgeSettingsView';
  const REPO_URL = 'https://github.com/KunLunZhu/DSH-Root-Bridge';
  const QQ_GROUP_NUMBER = '524244143';
  const QQ_GROUP_ANSWER = 'root极限玩家';
  const QQ_GROUP_URL = 'mqqapi://card/show_pslcard?src_type=internal&version=1&uin=' +
    QQ_GROUP_NUMBER + '&card_type=group&source=sharecard';
  const CHANGELOG_URL = REPO_URL + '/blob/main/CHANGELOG.md';
  const UPDATE_API_URL = 'https://api.github.com/repos/KunLunZhu/DSH-Root-Bridge/releases/latest';

  let execCounter = 0;
  let statusBusy = false;
  let testBusy = false;
  let logBusy = false;
  let auditBusy = false;
  let auditFullBusy = false;
  let auditChainBusy = false;
  let overlayBusy = false;
  let txnBusy = false;
  let doneBusy = false;
  let bootGuardBusy = false;
  let updateBusy = false;
  let restartBusy = false;
  let cancelBusy = false;
  let timeoutDirty = false;
  let lastStatusTimeout = '300';
  let chrootTimeoutDirty = false;
  let lastStatusChrootTimeout = '3600';
  let fileLimitDirty = false;
  let lastStatusFileLimit = '524288';
  let keepDirty = false;
  let lastStatusKeep = '20';
  let doneKeepDirty = false;
  let lastStatusDoneKeep = '100';
  let doneMaxDirty = false;
  let lastStatusDoneMax = '200';
  let auditMaxDirty = false;
  let lastStatusAuditMax = '1024';
  let auditRotDirty = false;
  let lastStatusAuditRot = '3';
  let workerLogDirty = false;
  let lastStatusWorkerLog = '1024';
  let lastStatusAt = '';
  let autoRefreshEnabled = true;
  let autoRefreshTimer = null;
  let clearArmed = false;
  let clearArmTimer = null;
  let auditClearArmed = false;
  let auditClearArmTimer = null;
  let currentLogText = '';
  let currentAuditText = '';
  let auditEntries = [];
  let auditFilter = 'all';
  let auditSearch = '';
  let auditAllSearch = false;
  let auditReloadPending = false;
  let auditSearchTimer = null;
  let currentTab = 'status';
  let logView = 'audit';
  let settingsView = 'common';
  let themePreference = 'light';
  let fontPreference = 'serif';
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

  function runningJobLabel(kind, mode) {
    if (kind === 'shell') return 'root 命令';
    if (kind === 'txn') return '事务';
    if (kind === 'chroot') return 'chroot（' + (mode || '?') + '）';
    return kind || '任务';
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

  async function openQQGroup() {
    const btn = $('btnJoinQQGroup');
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    try {
      const r = await ksuExec("/system/bin/am start -a android.intent.action.VIEW -d '" + QQ_GROUP_URL + "'");
      const output = ((r.stdout || '') + '\n' + (r.stderr || '')).trim();
      if (r.errno !== 0 || /error|exception|unable to resolve/i.test(output)) {
        if (!openExternalUrl(QQ_GROUP_URL)) {
          toast('无法打开 QQ，请确认已安装 QQ 后搜索群 ' + QQ_GROUP_NUMBER + '（答案：' + QQ_GROUP_ANSWER + '）');
        } else {
          toast('已尝试打开 QQ；如果没反应，请手动搜索群 ' + QQ_GROUP_NUMBER + '（答案：' + QQ_GROUP_ANSWER + '）');
        }
      } else {
        toast('正在打开 QQ 群 ' + QQ_GROUP_NUMBER);
      }
    } catch (err) {
      toast('打开 QQ 群失败：' + shortError(err));
    } finally {
      if (btn) btn.disabled = false;
    }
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
    document.querySelectorAll('.theme-option[data-theme-choice]').forEach((btn) => {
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

  function readFontPref() {
    try {
      return localStorage.getItem(FONT_KEY) === 'modern' ? 'modern' : 'serif';
    } catch (e) {
      return 'serif';
    }
  }

  function applyFontPreference() {
    document.body.classList.toggle('font-serif', fontPreference === 'serif');
    document.querySelectorAll('.font-option').forEach((btn) => {
      const active = btn.dataset.fontChoice === fontPreference;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function setFontPreference(value) {
    fontPreference = value === 'serif' ? 'serif' : 'modern';
    try { localStorage.setItem(FONT_KEY, fontPreference); } catch (e) { /* ignore */ }
    applyFontPreference();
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

  function openInfoHelp(sourceId) {
    const source = $(sourceId);
    const modal = $('infoModal');
    const body = $('infoBody');
    if (!source || !modal || !body) return;
    const title = $('infoTitle');
    if (title) title.textContent = source.dataset.title || '说明';
    body.innerHTML = source.innerHTML;
    modal.hidden = false;
    document.body.classList.add('modal-open');
  }

  function closeInfoHelp() {
    const modal = $('infoModal');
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

  function readLogViewPref() {
    try {
      const stored = localStorage.getItem(LOG_VIEW_KEY);
      return stored === 'error' ? 'error' : 'audit';
    } catch (e) {
      return 'audit';
    }
  }

  function writeLogViewPref(name) {
    try { localStorage.setItem(LOG_VIEW_KEY, name); } catch (e) { /* ignore */ }
  }

  function applyLogView() {
    const showError = logView === 'error';
    const auditCard = $('auditLogCard');
    const errorCard = $('errorLogCard');
    if (auditCard) auditCard.hidden = showError;
    if (errorCard) errorCard.hidden = !showError;
    document.querySelectorAll('.chip[data-log-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.logView === logView);
    });
  }

  function setLogView(view) {
    logView = view === 'error' ? 'error' : 'audit';
    writeLogViewPref(logView);
    applyLogView();
    if (logView === 'error') loadLog(false);
    else loadAudit(false);
  }

  function readSettingsViewPref() {
    try {
      const stored = localStorage.getItem(SETTINGS_VIEW_KEY);
      return ['common', 'theme', 'retention'].includes(stored) ? stored : 'common';
    } catch (e) {
      return 'common';
    }
  }

  function writeSettingsViewPref(name) {
    try { localStorage.setItem(SETTINGS_VIEW_KEY, name); } catch (e) { /* ignore */ }
  }

  function applySettingsView() {
    const cards = {
      common: $('settingsCommonCard'),
      theme: $('settingsThemeCard'),
      retention: $('settingsRetentionCard'),
    };
    Object.keys(cards).forEach((key) => {
      if (cards[key]) cards[key].hidden = key !== settingsView;
    });
    document.querySelectorAll('.chip[data-settings-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.settingsView === settingsView);
    });
  }

  function setSettingsView(view) {
    if (!['common', 'theme', 'retention'].includes(view)) view = 'common';
    settingsView = view;
    writeSettingsViewPref(settingsView);
    applySettingsView();
    const scrollArea = document.querySelector('.wrap');
    if (scrollArea) scrollArea.scrollTop = 0;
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
    const scrollArea = document.querySelector('.wrap');
    if (scrollArea) scrollArea.scrollTop = 0;
    const panel = document.getElementById('panel-' + name);
    if (panel) {
      panel.classList.remove('page-enter');
      void panel.offsetWidth;
      panel.classList.add('page-enter');
    }
    updateTabIndicator();
    if (name === 'logs') {
      loadLog(false);
      loadAudit(false);
      applyLogView();
    }
    else if (name === 'maintenance') {
      loadOverlay(false);
      loadTransactions(false);
      loadDone(false);
      loadBootGuard(false);
    }
    else if (name === 'settings') {
      applySettingsView();
    }
  }

  function updateTabIndicator() {
    const bar = $('tabbar');
    const indicator = $('tabIndicator');
    const active = document.querySelector('.tab-btn.active');
    if (!bar || !indicator || !active) return;
    const barRect = bar.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    if (!activeRect.width) return;
    const left = activeRect.left - barRect.left - bar.clientLeft;
    indicator.style.width = activeRect.width + 'px';
    indicator.style.transform = 'translateX(' + left + 'px)';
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

  function highlightLogText(text) {
    return escapeHtml(text).replace(LOG_HIGHLIGHT, '<span class="log-hi">$1</span>');
  }

  // 日志保留原始格式，只在页面上重新分组：状态和命令放前面，
  // 任务号、指纹这类不常看的字段收进「详情」。
  const REASON_TEXT = {
    timeout: '超时',
    output_limit: '输出超过上限',
    cancelled: '已取消',
    root_not_ready: 'root 通道未就绪',
    not_allowed: '不在允许列表',
    worker_restart_running: '后台重启中断',
    worker_restart_queued: '后台重启，未执行',
    expired_before_start: '排队过期，未执行',
    invalid_job: '无效任务',
    failed: '失败',
    exit: '',
    none: '',
  };

  function reasonLabel(reason) {
    const key = String(reason || '');
    if (Object.prototype.hasOwnProperty.call(REASON_TEXT, key)) return REASON_TEXT[key];
    return key;
  }

  function failureStatusInfo(reason) {
    const key = String(reason || '');
    if (key === 'cancelled' || key === 'worker_restart_queued' ||
        key === 'expired_before_start' || key === 'invalid_job') {
      return { text: reasonLabel(key) || '失败', tone: 'warn', symbol: '!' };
    }
    return { text: reasonLabel(key) || '失败', tone: 'bad', symbol: '✕' };
  }

  function auditStatusInfo(entry) {
    if (entry.status === 'ok') return { text: '成功', tone: 'ok', symbol: '✓' };
    if (entry.status === 'not_executed') {
      return { text: reasonLabel(entry.reason) || '未执行', tone: 'muted', symbol: '○' };
    }
    if (entry.status === 'invalid') return { text: '无效任务', tone: 'warn', symbol: '!' };
    if (entry.status === 'unknown') {
      const extra = entry.reason === 'worker_restart_running' ? '（后台重启中断）' : '';
      return { text: '状态未知' + extra, tone: 'warn', symbol: '?' };
    }
    return failureStatusInfo(entry.reason);
  }

  function errorStatusInfo(entry) {
    if (entry.reason === 'worker_restart_running') {
      return { text: '状态未知（后台重启中断）', tone: 'warn', symbol: '?' };
    }
    if (entry.reason === 'worker_restart_queued') {
      return { text: '后台重启，未执行', tone: 'muted', symbol: '○' };
    }
    if (entry.reason === 'expired_before_start') {
      return { text: '排队过期，未执行', tone: 'muted', symbol: '○' };
    }
    if (entry.reason === 'invalid_job') return { text: '无效任务', tone: 'warn', symbol: '!' };
    return failureStatusInfo(entry.reason);
  }

  const TXN_OP_TEXT = {
    replace: '替换文件',
    delete: '删除文件',
    stage: '暂存修改',
    unstage: '取消暂存',
  };

  function txnOpLabel(op) {
    const key = String(op || '');
    return TXN_OP_TEXT[key] || ('操作 ' + (key || '?'));
  }

  function auditKindLabel(entry) {
    if (entry.kind === 'txn') return '文件事务';
    if (entry.kind === 'chroot' || entry.channel === 'chroot') {
      return 'chroot' + (entry.mode ? ' · ' + entry.mode : '');
    }
    if (entry.kind === 'shell') return 'root 命令';
    return entry.kind || '任务';
  }

  function errorKindLabel(entry) {
    if (entry.kind === 'shell') return 'root 命令';
    if (entry.kind === 'chroot') return 'chroot 任务';
    if (entry.kind === 'txn') return '文件事务';
    return entry.kind || '任务';
  }

  function sourceLabel(source) {
    if (source === 'cli') return '命令行';
    if (source === 'webui') return '网页';
    return source || '';
  }

  function durationLabel(value) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) return '';
    if (seconds < 60) return '耗时 ' + seconds + ' 秒';
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    return '耗时 ' + minutes + ' 分' + (rest ? ' ' + rest + ' 秒' : '');
  }

  function rcLabel(entry) {
    if (entry.rc === undefined || entry.rc === null || entry.rc === '' || entry.rc === '?') return '';
    if (entry.status === 'ok' && Number(entry.rc) === 0) return '';
    return '退出码 ' + entry.rc;
  }

  function termBadge(info) {
    return '<span class="term-badge ' + info.tone + '">' +
      escapeHtml(info.symbol + ' ' + info.text) + '</span>';
  }

  function termMeta(parts) {
    const visible = parts.filter(Boolean);
    if (!visible.length) return '';
    return '<span class="term-meta">' + escapeHtml(visible.join(' · ')) + '</span>';
  }

  // 只在显示时把顶层分号拆成多行，方便读一长串命令；引号、$() 和
  // case 的 ;; 不拆。复制的仍然是最原始的日志内容。
  function formatCommandForDisplay(text) {
    const source = String(text || '');
    if (source.indexOf(';') < 0) return source;
    const parts = [];
    let start = 0;
    let quote = '';
    let depth = 0;
    for (let i = 0; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === '\\' && quote !== "'") {
        i += 1;
        continue;
      }
      if (quote) {
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        continue;
      }
      if (ch === '(' || ch === '{' || ch === '[') {
        depth += 1;
        continue;
      }
      if (ch === ')' || ch === '}' || ch === ']') {
        if (depth > 0) depth -= 1;
        continue;
      }
      if (ch === ';' && depth === 0) {
        if (source[i + 1] === ';') {
          i += 1;
          continue;
        }
        parts.push(source.slice(start, i + 1).trim());
        start = i + 1;
        while (start < source.length && /\s/.test(source[start])) start += 1;
        i = start - 1;
      }
    }
    const tail = source.slice(start).trim();
    if (tail) parts.push(tail);
    return parts.join('\n');
  }

  function termCommand(text, options) {
    const opts = options || {};
    return '<div class="term-cmd">' +
      (opts.label ? '<span class="term-label">' + escapeHtml(opts.label) + '</span>' : '') +
      '<span class="term-prompt' + (opts.txn ? ' txn' : '') + '">' +
      escapeHtml(opts.prompt || '$') + '</span>' +
      '<span class="term-cmd-text' + (opts.raw ? ' raw' : '') + '">' +
      escapeHtml(opts.split ? formatCommandForDisplay(text) : text) + '</span></div>';
  }

  function termErrorOutput(text) {
    return '<div class="term-out"><span class="term-out-label">错误输出</span>' +
      '<span class="term-out-text">' + highlightLogText(text) + '</span></div>';
  }

  function termFlags(flags) {
    const visible = flags.filter(Boolean);
    if (!visible.length) return '';
    return '<div class="term-flags">' + visible.map((flag) =>
      '<span class="term-flag">' + escapeHtml(flag) + '</span>').join('') + '</div>';
  }

  function termDetails(rows) {
    const visible = rows.filter((row) => row && row[1]);
    if (!visible.length) return '';
    const grid = visible.map((row) =>
      '<span class="term-more-k">' + escapeHtml(row[0]) + '</span>' +
      '<span class="term-more-v">' + escapeHtml(row[1]) + '</span>').join('');
    return '<details class="term-more"><summary>详情</summary>' +
      '<div class="term-more-grid">' + grid + '</div></details>';
  }

  function renderTermEmpty(message, isError) {
    return '<div class="term-empty' + (isError ? ' error' : '') + '">' +
      escapeHtml(message) + '</div>';
  }

  function renderAuditEntry(entry) {
    if (!entry || typeof entry !== 'object') return '';
    const info = auditStatusInfo(entry);
    const head = '<div class="term-head">' +
      '<span class="term-time">' + escapeHtml(entry.time || '时间未知') + '</span>' +
      termBadge(info) +
      termMeta([auditKindLabel(entry), durationLabel(entry.duration), rcLabel(entry)]) +
      '</div>';
    const lines = [];
    if (entry.kind === 'txn') {
      const target = entry.txn_target || '（没有记录路径）';
      lines.push(termCommand(txnOpLabel(entry.txn_op) + ' ' + target, { prompt: '›', txn: true }));
    } else {
      const summary = entry.cmd_summary || '';
      lines.push(termCommand(summary || '（没有记录命令摘要）',
        { prompt: '$', raw: !summary, split: true }));
    }
    if (entry.cmd_full && entry.cmd_full !== entry.cmd_summary) {
      lines.push(termCommand(entry.cmd_full,
        { prompt: '$', label: '完整命令', raw: true, split: true }));
    }
    const flags = [];
    if (entry.output_truncated) flags.push('输出已截断');
    if (entry.timeout && !/超时/.test(info.text)) flags.push('超时');
    if (entry.output_limit && !/输出/.test(info.text)) flags.push('输出超限');
    if (entry.not_executed && !/未执行/.test(info.text)) flags.push('未执行');
    if (entry.worker_restart && !/重启/.test(info.text)) flags.push('后台重启');
    const details = termDetails([
      ['任务号', entry.job || ''],
      ['来源', sourceLabel(entry.source)],
      ['命令指纹', entry.cmd_hash || ''],
      ['事务号', entry.txn_txid || ''],
      ['文件哈希', entry.txn_hash || ''],
    ]);
    return '<div class="term-entry">' + head + lines.join('') +
      termFlags(flags) + details + '</div>';
  }

  const ERROR_HEADER_RE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) job=(\S+) kind=(\S+) rc=(\S+) reason=(\S+) duration=(\S+)$/;

  function parseErrorLog(text) {
    const entries = [];
    let current = null;
    String(text || '').split(/\r?\n/).forEach((line) => {
      if (!line.trim()) return;
      const head = line.match(ERROR_HEADER_RE);
      if (head) {
        current = {
          time: head[1],
          job: head[2],
          kind: head[3],
          rc: head[4],
          reason: head[5],
          duration: String(head[6] || '').replace(/s$/, ''),
          cmd: '',
          stderr: '',
          extra: [],
        };
        entries.push(current);
        return;
      }
      if (!current) {
        entries.push({ raw: line });
        return;
      }
      const field = line.match(/^\s{2}(cmd|stderr):\s?(.*)$/);
      if (field) {
        if (field[1] === 'cmd') {
          current.cmd = current.cmd ? current.cmd + '\n' + field[2] : field[2];
        } else {
          current.stderr = current.stderr ? current.stderr + '\n' + field[2] : field[2];
        }
        return;
      }
      current.extra.push(line);
    });
    return entries;
  }

  function renderErrorEntry(entry) {
    if (entry.raw !== undefined) {
      return '<div class="term-entry"><div class="term-raw">' +
        escapeHtml(entry.raw) + '</div></div>';
    }
    const info = errorStatusInfo(entry);
    const head = '<div class="term-head">' +
      '<span class="term-time">' + escapeHtml(entry.time || '时间未知') + '</span>' +
      termBadge(info) +
      termMeta([errorKindLabel(entry), durationLabel(entry.duration), rcLabel(entry)]) +
      '</div>';
    const lines = [];
    if (entry.cmd) lines.push(termCommand(entry.cmd, { prompt: '$', split: true }));
    if (entry.stderr) lines.push(termErrorOutput(entry.stderr));
    if (!entry.cmd && !entry.stderr) {
      lines.push('<div class="term-raw">（没有记录命令和错误输出）</div>');
    }
    entry.extra.forEach((line) => {
      if (String(line).trim()) lines.push('<div class="term-raw">' + escapeHtml(line) + '</div>');
    });
    const details = termDetails([['任务号', entry.job || '']]);
    return '<div class="term-entry">' + head + lines.join('') + details + '</div>';
  }

  function renderErrorLog(text) {
    const entries = parseErrorLog(text);
    if (!entries.length) return renderTermEmpty('暂无异常日志');
    // Newest first: the newest record is at the end of the log file.
    return entries.slice().reverse().map(renderErrorEntry).join('');
  }

  function updateTimeoutDirtyFlag() {
    const flag = $('timeoutDirty');
    if (flag) flag.hidden = !timeoutDirty;
  }

  function updateChrootTimeoutDirtyFlag() {
    const flag = $('chrootTimeoutDirty');
    if (flag) flag.hidden = !chrootTimeoutDirty;
  }

  function updateFileLimitDirtyFlag() {
    const flag = $('fileLimitDirty');
    if (flag) flag.hidden = !fileLimitDirty;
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

  function updateAuditMaxDirtyFlag() {
    const flag = $('auditMaxDirty');
    if (flag) flag.hidden = !auditMaxDirty;
  }

  function updateAuditRotDirtyFlag() {
    const flag = $('auditRotDirty');
    if (flag) flag.hidden = !auditRotDirty;
  }

  function updateWorkerLogDirtyFlag() {
    const flag = $('workerLogDirty');
    if (flag) flag.hidden = !workerLogDirty;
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
RUN_JOB=""
RUN_KIND=""
RUN_MODE=""
RUN_ELAPSED=0
for rj in "$CHAN"/running/*; do
  [ -d "$rj" ] || continue
  [ -L "$rj" ] && continue
  RUN_JOB=\${rj##*/}
  RUN_KIND=$(head -n 1 "$rj/kind" 2>/dev/null)
  case "$RUN_KIND" in shell|txn|chroot) ;; *) RUN_KIND=unknown ;; esac
  RUN_MODE=$(head -n 1 "$rj/mode" 2>/dev/null)
  case "$RUN_MODE" in app|root) ;; *) RUN_MODE="" ;; esac
  RUN_START=$(head -n 1 "$rj/started" 2>/dev/null)
  NOW_S=$(date +%s)
  case "$RUN_START" in
    ''|*[!0-9]*) RUN_ELAPSED=0 ;;
    *) RUN_ELAPSED=$((NOW_S - RUN_START)); [ "$RUN_ELAPSED" -ge 0 ] || RUN_ELAPSED=0 ;;
  esac
  break
done
echo "run_job=$RUN_JOB"
echo "run_kind=$RUN_KIND"
echo "run_mode=$RUN_MODE"
echo "run_elapsed=$RUN_ELAPSED"
T=$(cat "$CHAN/timeout" 2>/dev/null)
[ -n "$T" ] || T=300
echo "timeout=$T"
CT=$(cat "$STATE/config/chroot-timeout" 2>/dev/null)
case "$CT" in
  ''|*[!0-9]*) CT="" ;;
esac
if [ -z "$CT" ] || [ "$CT" -lt 1 ] || [ "$CT" -gt 86400 ]; then
  CT=$(cat "$CHAN/chroot-timeout" 2>/dev/null)
fi
case "$CT" in
  ''|*[!0-9]*) CT=3600 ;;
esac
[ "$CT" -ge 1 ] && [ "$CT" -le 86400 ] || CT=3600
echo "chroot_timeout=$CT"
FL=$(cat "$STATE/config/file-limit-kb" 2>/dev/null)
case "$FL" in
  ''|*[!0-9]*) FL=524288 ;;
esac
[ "$FL" -ge 1024 ] && [ "$FL" -le 16777216 ] || FL=524288
echo "file_limit_kb=$FL"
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
[ "$DK" -ge 20 ] && [ "$DK" -le 2000 ] || DK=100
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
CR=0
[ -f "$CHAN/chroot-root-ready" ] && CR=1
echo "chroot_root=$CR"
CAE=""
[ -f "$STATE/chroot-probe-app.reason" ] && CAE=$(head -n 1 "$STATE/chroot-probe-app.reason" 2>/dev/null)
echo "chroot_app_err=$CAE"
CRE=""
[ -f "$STATE/chroot-probe-root.reason" ] && CRE=$(head -n 1 "$STATE/chroot-probe-root.reason" 2>/dev/null)
echo "chroot_root_err=$CRE"
OV=0
[ -f "$STATE/overlay/manifest" ] && OV=$(wc -l < "$STATE/overlay/manifest" 2>/dev/null)
echo "overlay=$OV"
P=0
[ -f "$STATE/overlay/pending" ] && P=1
echo "pending=$P"
BG_HITS=0
if [ -f "$STATE/overlay/boot-guard.count" ]; then
  BG_HITS=$(cat "$STATE/overlay/boot-guard.count" 2>/dev/null)
  case "$BG_HITS" in ''|*[!0-9]*) BG_HITS=0 ;; esac
else
  for bgf in "$STATE"/overlay/manifest.disabled.*; do
    [ -f "$bgf" ] || continue
    BG_HITS=$((BG_HITS + 1))
  done
fi
BG_LAST=0
BG_REASON=unknown
BG_LAST_COUNT=0
if [ -f "$STATE/overlay/last-guard" ]; then
  read -r BG_LAST BG_REASON BG_LAST_COUNT < "$STATE/overlay/last-guard" 2>/dev/null
else
  for bgf in "$STATE"/overlay/manifest.disabled.*; do
    [ -f "$bgf" ] || continue
    BG_LAST=\${bgf##*manifest.disabled.}
    BG_LAST_COUNT=$(grep -c . "$bgf" 2>/dev/null)
  done
fi
case "$BG_LAST" in ''|*[!0-9]*) BG_LAST=0 ;; esac
case "$BG_LAST_COUNT" in ''|*[!0-9]*) BG_LAST_COUNT=0 ;; esac
case "$BG_REASON" in timeout|interrupted) ;; *) BG_REASON=unknown ;; esac
echo "boot_guard_hits=$BG_HITS"
echo "boot_guard_last=$BG_LAST"
echo "boot_guard_reason=$BG_REASON"
echo "boot_guard_last_count=$BG_LAST_COUNT"
LS=0
[ -f "$STATE/error.log" ] && LS=$(wc -c < "$STATE/error.log" 2>/dev/null)
echo "logsize=$LS"
WS=0
[ -f "$STATE/worker.log" ] && WS=$(wc -c < "$STATE/worker.log" 2>/dev/null)
echo "workerlogsize=$WS"
WLK=$(cat "$STATE/config/worker-log-kb" 2>/dev/null)
case "$WLK" in ''|*[!0-9]*) WLK=1024 ;; esac
[ "$WLK" -ge 64 ] && [ "$WLK" -le 16384 ] || WLK=1024
echo "worker_log_kb=$WLK"
SS=0
[ -f "$STATE/service.log" ] && SS=$(wc -c < "$STATE/service.log" 2>/dev/null)
echo "servicelogsize=$SS"
AM=$(cat "$STATE/config/audit-max-kb" 2>/dev/null)
case "$AM" in
  ''|*[!0-9]*) AM=1024 ;;
esac
[ "$AM" -ge 64 ] && [ "$AM" -le 16384 ] || AM=1024
echo "audit_max_kb=$AM"
AR=$(cat "$STATE/config/audit-rotations" 2>/dev/null)
case "$AR" in
  ''|*[!0-9]*) AR=3 ;;
esac
[ "$AR" -ge 1 ] && [ "$AR" -le 10 ] || AR=3
echo "audit_rotations=$AR"
AF=0
[ -f "$STATE/config/audit-full-cmd" ] && [ "$(cat "$STATE/config/audit-full-cmd" 2>/dev/null)" = "1" ] && AF=1
echo "audit_full=$AF"
AC=0
[ -f "$STATE/config/audit-chain" ] && [ "$(cat "$STATE/config/audit-chain" 2>/dev/null)" = "1" ] && AC=1
echo "audit_chain=$AC"
WMODE=""
WINT=60
if [ -f "$STATE/worker.state" ]; then
  while IFS='=' read -r WK WV; do
    case "$WK" in
      mode) WMODE="$WV" ;;
      interval) WINT="$WV" ;;
    esac
  done < "$STATE/worker.state"
fi
case "$WINT" in ''|*[!0-9]*) WINT=60 ;; esac
echo "wake_mode=$WMODE"
echo "maint_interval=$WINT"
MAINT_AGE=""
if [ -f "$STATE/worker.maint" ]; then
  MM=$(stat -c %Y "$STATE/worker.maint" 2>/dev/null)
  NOWM=$(date +%s)
  case "$MM" in
    ''|*[!0-9]*) ;;
    *)
      MAINT_AGE=$((NOWM - MM))
      [ "$MAINT_AGE" -ge 0 ] || MAINT_AGE=0
      ;;
  esac
fi
echo "maint_age=$MAINT_AGE"
SEC_OK=""
SEC_ISSUES=""
if [ -f "$STATE/security.state" ]; then
  while IFS='=' read -r SK SV; do
    case "$SK" in
      ok) SEC_OK="$SV" ;;
      issues) SEC_ISSUES="$SV" ;;
    esac
  done < "$STATE/security.state"
fi
echo "security_ok=$SEC_OK"
echo "security_issues=$SEC_ISSUES"
AS=0
AUDIT_FILES=0
for af in "$STATE/audit.log" "$STATE"/audit.log.*; do
  [ -f "$af" ] || continue
  case "\${af##*/}" in
    audit.log|audit.log.[0-9]|audit.log.[0-9][0-9]) ;;
    *) continue ;;
  esac
  AUDIT_FILES=$((AUDIT_FILES + 1))
  ASZ=$(wc -c < "$af" 2>/dev/null)
  case "$ASZ" in
    ''|*[!0-9]*) ;;
    *) AS=$((AS + ASZ)) ;;
  esac
done
echo "audit_size=$AS"
echo "audit_files=$AUDIT_FILES"
`;

  const AUDIT_CHAIN_VERIFY_CMD = `
(
STATE='${STATE}'
MODDIR='${MODDIR}'
if [ ! -f "$STATE/config/audit-chain" ] || [ "$(cat "$STATE/config/audit-chain" 2>/dev/null)" != "1" ]; then
  echo 'enabled=0'
  exit 1
fi
echo 'enabled=1'
if [ ! -f "$MODDIR/bin/dsh-audit" ]; then
  echo 'audit-chain: missing helper'
  exit 1
fi
DSH_ROOT_STATEDIR="$STATE" sh "$MODDIR/bin/dsh-audit" verify 2>&1
)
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
printf '%s\\n' 'webui' > "$NEW/source" || exit 1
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

  const AUDIT_CMD = `
STATE='${STATE}'
{
  for i in 10 9 8 7 6 5 4 3 2 1; do
    [ -f "$STATE/audit.log.$i" ] || continue
    tail -c ${AUDIT_TAIL_BYTES} "$STATE/audit.log.$i" 2>/dev/null
    printf '\\n'
  done
  [ -f "$STATE/audit.log" ] && tail -c ${AUDIT_TAIL_BYTES} "$STATE/audit.log" 2>/dev/null
} | tail -c ${AUDIT_TAIL_BYTES}
`;

  function buildAuditSearchCmd(query) {
    const q = "'" + String(query).replace(/'/g, "'\\''") + "'";
    return `
STATE='${STATE}'
QUERY=${q}
{
  for i in 10 9 8 7 6 5 4 3 2 1; do
    [ -f "$STATE/audit.log.$i" ] || continue
    grep -F -h -e "$QUERY" "$STATE/audit.log.$i" 2>/dev/null
  done
  [ -f "$STATE/audit.log" ] && grep -F -h -e "$QUERY" "$STATE/audit.log" 2>/dev/null
} | tail -n 200
`;
  }

  const CLEAR_AUDIT_CMD = `
STATE='${STATE}'
rm -f "$STATE/audit.log" "$STATE/audit.log".*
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

  const BOOT_GUARD_CMD = `
(
STATE='${STATE}'
OV="$STATE/overlay"
if [ -f "$OV/boot-guard.history" ]; then
  tail -n 20 "$OV/boot-guard.history" 2>/dev/null | while IFS=' ' read -r ep reason count; do
    [ -n "$ep" ] || continue
    printf 'H\\t%s\\t%s\\t%s\\n' "$ep" "$reason" "$count"
  done
elif [ -f "$OV/last-guard" ]; then
  read -r ep reason count < "$OV/last-guard" 2>/dev/null
  [ -n "$ep" ] && printf 'H\\t%s\\t%s\\t%s\\n' "$ep" "$reason" "$count"
fi
for f in "$OV"/manifest.disabled.*; do
  [ -f "$f" ] || continue
  ep=\${f##*manifest.disabled.}
  case "$ep" in ''|*[!0-9]*) continue ;; esac
  count=$(grep -c . "$f" 2>/dev/null)
  case "$count" in ''|*[!0-9]*) count=0 ;; esac
  printf 'M\\t%s\\t%s\\n' "$ep" "$count"
  n=0
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    printf 'T\\t%s\\t%s\\n' "$ep" "$line"
    n=$((n + 1))
    [ "$n" -lt 100 ] || break
  done < "$f"
done
exit 0
)
`;

  const CLEAR_BOOT_GUARD_CMD = `
(
STATE='${STATE}'
OV="$STATE/overlay"
rm -f "$OV"/manifest.disabled.* 2>/dev/null
: > "$OV/boot-guard.history" 2>/dev/null
echo 'cleared=1'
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
CHAN='${CHAN}'
for d in "$CHAN"/running/*; do
  [ -d "$d" ] || continue
  [ -L "$d" ] && continue
  kind=$(cat "$d/kind" 2>/dev/null)
  if [ "$kind" = "txn" ]; then
    echo 'restart_blocked=txn'
    echo "job=\${d##*/}"
    exit 3
  fi
done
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

  const CANCEL_CMD = `
(
CHAN='${CHAN}'
for d in "$CHAN"/running/*; do
  [ -d "$d" ] || continue
  [ -L "$d" ] && continue
  id=\${d##*/}
  case "$id" in
    ''|*[!A-Za-z0-9._-]*) continue ;;
  esac
  if : > "$d/cancel" 2>/dev/null; then
    echo "cancelled=$id"
    exit 0
  fi
done
echo 'cancelled=none'
exit 0
)
`;

  const UPDATE_CMD = `
(
URL='${UPDATE_API_URL}'
if command -v curl >/dev/null 2>&1; then
  curl -fsSL --max-time 10 -H 'Accept: application/vnd.github+json' "$URL" 2>/dev/null && exit 0
fi
if [ -x '${BUSYBOX}' ]; then
  '${BUSYBOX}' wget -q -T 10 -O - \
    --header 'Accept: application/vnd.github+json' \
    --header 'User-Agent: DSH-Root-Bridge' "$URL" 2>/dev/null && exit 0
fi
echo 'dsh-update: curl 和 busybox wget 都不可用或请求失败' >&2
exit 1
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
printf '%s\\n' 'webui' > "$NEW/source" || exit 1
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

  function buildSaveChrootTimeoutCmd(value) {
    return `
(
T='${value}'
STATE='${STATE}'
CHAN='${CHAN}'
case "$T" in
  ''|*[!0-9]*) echo '无效的 Chroot 超时值' >&2; exit 2 ;;
esac
[ "$T" -ge 1 ] && [ "$T" -le 86400 ] || { echo 'Chroot 超时必须在 1-86400 秒之间' >&2; exit 2; }
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
TMP="$STATE/config/chroot-timeout.new.$$"
printf '%s\\n' "$T" > "$TMP" 2>/dev/null || { echo '写入 Chroot 超时配置失败' >&2; exit 1; }
chmod 0600 "$TMP" 2>/dev/null
mv -f "$TMP" "$STATE/config/chroot-timeout" 2>/dev/null || { rm -f "$TMP"; echo '写入 Chroot 超时配置失败' >&2; exit 1; }
if [ -d "$CHAN" ]; then
  TMP2="$CHAN/.chroot-timeout.$$"
  printf '%s\\n' "$T" > "$TMP2" 2>/dev/null || { rm -f "$TMP2"; echo '写入通道超时配置失败' >&2; exit 1; }
  chmod 0644 "$TMP2" 2>/dev/null
  mv -f "$TMP2" "$CHAN/chroot-timeout" 2>/dev/null || { rm -f "$TMP2"; echo '写入通道超时配置失败' >&2; exit 1; }
fi
echo "saved=$T"
)
`;
  }

  function buildSaveFileLimitCmd(value) {
    return `
(
T='${value}'
STATE='${STATE}'
case "$T" in
  ''|*[!0-9]*) echo '无效的单文件上限' >&2; exit 2 ;;
esac
[ "$T" -ge 1024 ] && [ "$T" -le 16777216 ] || { echo '单文件上限必须在 1024-16777216 KB 之间' >&2; exit 2; }
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
TMP="$STATE/config/file-limit-kb.new.$$"
printf '%s\\n' "$T" > "$TMP" 2>/dev/null || { echo '写入配置失败' >&2; exit 1; }
chmod 0600 "$TMP" 2>/dev/null
mv -f "$TMP" "$STATE/config/file-limit-kb" 2>/dev/null || {
  rm -f "$TMP"
  echo '写入配置失败' >&2
  exit 1
}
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
[ "$T" -ge 20 ] && [ "$T" -le 2000 ] || { echo '任务保留数量必须在 20-2000 条之间' >&2; exit 2; }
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

  function buildSaveAuditMaxCmd(value) {
    return `
(
T='${value}'
STATE='${STATE}'
case "$T" in
  ''|*[!0-9]*) echo '无效的审计日志大小' >&2; exit 2 ;;
esac
[ "$T" -ge 64 ] && [ "$T" -le 16384 ] || { echo '审计日志大小必须在 64-16384 KB 之间' >&2; exit 2; }
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
TMP="$STATE/config/audit-max-kb.new.$$"
printf '%s\\n' "$T" > "$TMP" 2>/dev/null || { echo '写入配置失败' >&2; exit 1; }
chmod 0600 "$TMP" 2>/dev/null
mv -f "$TMP" "$STATE/config/audit-max-kb" 2>/dev/null || {
  rm -f "$TMP"
  echo '写入配置失败' >&2
  exit 1
}
echo "saved=$T"
)
`;
  }

  function buildSaveAuditRotCmd(value) {
    return `
(
T='${value}'
STATE='${STATE}'
case "$T" in
  ''|*[!0-9]*) echo '无效的轮转份数' >&2; exit 2 ;;
esac
[ "$T" -ge 1 ] && [ "$T" -le 10 ] || { echo '轮转份数必须在 1-10 份之间' >&2; exit 2; }
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
TMP="$STATE/config/audit-rotations.new.$$"
printf '%s\\n' "$T" > "$TMP" 2>/dev/null || { echo '写入配置失败' >&2; exit 1; }
chmod 0600 "$TMP" 2>/dev/null
mv -f "$TMP" "$STATE/config/audit-rotations" 2>/dev/null || {
  rm -f "$TMP"
  echo '写入配置失败' >&2
  exit 1
}
echo "saved=$T"
)
`;
  }

  function buildSaveWorkerLogCmd(value) {
    return `
(
T='${value}'
STATE='${STATE}'
case "$T" in
  ''|*[!0-9]*) echo '无效的 worker 日志大小' >&2; exit 2 ;;
esac
[ "$T" -ge 64 ] && [ "$T" -le 16384 ] || { echo 'worker 日志大小必须在 64-16384 KB 之间' >&2; exit 2; }
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
TMP="$STATE/config/worker-log-kb.new.$$"
printf '%s\\n' "$T" > "$TMP" 2>/dev/null || { echo '写入配置失败' >&2; exit 1; }
chmod 0600 "$TMP" 2>/dev/null
mv -f "$TMP" "$STATE/config/worker-log-kb" 2>/dev/null || {
  rm -f "$TMP"
  echo '写入配置失败' >&2
  exit 1
}
echo "saved=$T"
)
`;
  }

  function buildAuditFullCmd(enabled) {
    const value = enabled ? '1' : '0';
    return `
(
STATE='${STATE}'
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
printf '%s\\n' '${value}' > "$STATE/config/audit-full-cmd" 2>/dev/null || { echo '写入开关失败' >&2; exit 1; }
chmod 0600 "$STATE/config/audit-full-cmd" 2>/dev/null
echo "enabled=${value}"
)
`;
  }

  function buildAuditChainCmd(enabled) {
    const value = enabled ? '1' : '0';
    return `
(
STATE='${STATE}'
mkdir -p "$STATE/config" 2>/dev/null || { echo '无法创建配置目录' >&2; exit 1; }
chmod 0700 "$STATE/config" 2>/dev/null
printf '%s\\n' '${value}' > "$STATE/config/audit-chain" 2>/dev/null || { echo '写入开关失败' >&2; exit 1; }
chmod 0600 "$STATE/config/audit-chain" 2>/dev/null
echo "enabled=${value}"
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
    ['stWorker', 'stSupervisor', 'stReady', 'stChroot', 'stChrootRoot', 'stTimeout', 'stErrlog', 'stOverlay', 'stBootGuard'].forEach((id) => {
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
    const chrootDetail = $('stChrootDetail');
    if (chrootDetail) {
      chrootDetail.hidden = true;
      chrootDetail.textContent = '';
      chrootDetail.removeAttribute('title');
    }
    const bootGuardDetail = $('stBootGuardDetail');
    if (bootGuardDetail) {
      bootGuardDetail.hidden = true;
      bootGuardDetail.textContent = '';
      bootGuardDetail.removeAttribute('title');
    }
    const runningRow = $('stRunningRow');
    if (runningRow) runningRow.hidden = true;
    const runningLine = $('stRunning');
    if (runningLine) runningLine.textContent = '';
  }

  function applyStatus(data) {
    lastStatusData = data;
    const on = (key) => data[key] === '1';
    setTile('stWorker', on('worker') ? '运行中' : '未运行', on('worker') ? 'ok' : 'bad');
    setTile('stSupervisor', on('supervisor') ? '运行中' : '未运行', on('supervisor') ? 'ok' : 'bad');
    setTile('stReady', on('ready') ? '已就绪' : '不可用', on('ready') ? 'ok' : 'bad');
    const accelOn = data.accel !== '0';
    if (!accelOn) setTile('stChroot', '已关闭', 'info');
    else if (on('chroot')) setTile('stChroot', '已就绪', 'ok');
    else setTile('stChroot', '不可用', 'warn');
    if (!accelOn) setTile('stChrootRoot', '已关闭', 'info');
    else if (on('chroot_root')) setTile('stChrootRoot', '已就绪', 'ok');
    else if (on('chroot')) setTile('stChrootRoot', '失败', 'bad');
    else setTile('stChrootRoot', '不可用', 'warn');
    const chrootDetail = $('stChrootDetail');
    if (chrootDetail) {
      const details = [];
      if (accelOn && !on('chroot') && data.chroot_app_err) {
        details.push('Chroot（app）探活失败：' + data.chroot_app_err);
      }
      if (accelOn && !on('chroot_root') && data.chroot_root_err) {
        details.push('Chroot（root）探活失败：' + data.chroot_root_err);
      }
      chrootDetail.hidden = details.length === 0;
      chrootDetail.textContent = details.join(' · ');
      if (details.length) chrootDetail.title = '完整记录见 /data/adb/dsh-ksu-bridge/chroot-probe.log';
      else chrootDetail.removeAttribute('title');
    }
    const accelToggle = $('accelToggle');
    if (accelToggle && !accelToggle.disabled) accelToggle.checked = accelOn;
    const timeout = /^\d+$/.test(data.timeout || '') ? data.timeout : '300';
    setTile('stTimeout', timeout + ' 秒', 'info');
    setTile('stErrlog', on('errlog') ? '已开启' : '已关闭', on('errlog') ? 'ok' : 'info');
    setTile('stOverlay', (data.overlay || '0') + ' 项' + (on('pending') ? ' · 待确认' : ''), on('pending') ? 'warn' : 'info');
    const overlayCount = /^\d+$/.test(data.overlay || '') ? Number(data.overlay) : 0;
    const guardHits = /^\d+$/.test(data.boot_guard_hits || '') ? Number(data.boot_guard_hits) : 0;
    const guardLast = /^\d+$/.test(data.boot_guard_last || '') ? Number(data.boot_guard_last) : 0;
    const guardLastCount = /^\d+$/.test(data.boot_guard_last_count || '') ? Number(data.boot_guard_last_count) : 0;
    if (on('pending')) setTile('stBootGuard', '等待确认', 'warn');
    else if (overlayCount > 0) setTile('stBootGuard', '已启用', 'ok');
    else if (guardHits > 0) setTile('stBootGuard', '上次已停用', 'warn');
    else setTile('stBootGuard', '正常', 'ok');
    const bootGuardDetail = $('stBootGuardDetail');
    if (bootGuardDetail) {
      const details = [];
      if (guardHits > 0) {
        let line = '启动保护已触发 ' + guardHits + ' 次';
        if (guardLast > 0) line += ' · 最近一次 ' + formatTimestamp(guardLast);
        if (guardLastCount > 0) line += '，停用 ' + guardLastCount + ' 个文件';
        details.push(line);
        if (data.boot_guard_reason === 'timeout') details.push('原因：开机超过 600 秒未确认');
        else if (data.boot_guard_reason === 'interrupted') details.push('原因：没等确认完成就重启或断电');
      }
      bootGuardDetail.hidden = details.length === 0;
      bootGuardDetail.textContent = details.join(' · ');
      if (details.length) bootGuardDetail.title = '详细记录见 /data/adb/dsh-ksu-bridge/overlay/boot.log';
      else bootGuardDetail.removeAttribute('title');
    }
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
    const chrootTimeout = /^\d+$/.test(data.chroot_timeout || '') ? data.chroot_timeout : '3600';
    lastStatusChrootTimeout = chrootTimeout;
    const chrootTimeoutInput = $('chrootTimeoutInput');
    if (chrootTimeoutInput) {
      if (!chrootTimeoutDirty) {
        if (document.activeElement !== chrootTimeoutInput) chrootTimeoutInput.value = chrootTimeout;
      } else if (chrootTimeoutInput.value.trim() === chrootTimeout) {
        chrootTimeoutDirty = false;
      }
      updateChrootTimeoutDirtyFlag();
    }
    const fileLimit = /^\d+$/.test(data.file_limit_kb || '') ? data.file_limit_kb : '524288';
    lastStatusFileLimit = fileLimit;
    const fileLimitInput = $('fileLimitInput');
    if (fileLimitInput) {
      if (!fileLimitDirty) {
        if (document.activeElement !== fileLimitInput) fileLimitInput.value = fileLimit;
      } else if (fileLimitInput.value.trim() === fileLimit) {
        fileLimitDirty = false;
      }
      updateFileLimitDirtyFlag();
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
    const auditMax = /^\d+$/.test(data.audit_max_kb || '') ? data.audit_max_kb : '1024';
    lastStatusAuditMax = auditMax;
    const auditMaxInput = $('auditMaxInput');
    if (auditMaxInput) {
      if (!auditMaxDirty) {
        if (document.activeElement !== auditMaxInput) auditMaxInput.value = auditMax;
      } else if (auditMaxInput.value.trim() === auditMax) {
        auditMaxDirty = false;
      }
      updateAuditMaxDirtyFlag();
    }
    const auditRot = /^\d+$/.test(data.audit_rotations || '') ? data.audit_rotations : '3';
    lastStatusAuditRot = auditRot;
    const auditRotInput = $('auditRotInput');
    if (auditRotInput) {
      if (!auditRotDirty) {
        if (document.activeElement !== auditRotInput) auditRotInput.value = auditRot;
      } else if (auditRotInput.value.trim() === auditRot) {
        auditRotDirty = false;
      }
      updateAuditRotDirtyFlag();
    }
    const auditFullToggle = $('auditFullToggle');
    if (auditFullToggle && !auditFullToggle.disabled) auditFullToggle.checked = on('audit_full');
    const auditChainToggle = $('auditChainToggle');
    if (auditChainToggle && !auditChainToggle.disabled) auditChainToggle.checked = on('audit_chain');
    const workerLog = /^\d+$/.test(data.worker_log_kb || '') ? data.worker_log_kb : '1024';
    lastStatusWorkerLog = workerLog;
    const workerLogInput = $('workerLogInput');
    if (workerLogInput) {
      if (!workerLogDirty) {
        if (document.activeElement !== workerLogInput) workerLogInput.value = workerLog;
      } else if (workerLogInput.value.trim() === workerLog) {
        workerLogDirty = false;
      }
      updateWorkerLogDirtyFlag();
    }
    const workerLogCurrent = $('workerLogCurrent');
    if (workerLogCurrent) workerLogCurrent.textContent = formatBytes(Number(data.workerlogsize || 0) || 0);
    const logToggle = $('logToggle');
    if (logToggle && !logToggle.disabled) logToggle.checked = on('errlog');
    const meta = $('stMeta');
    const coreOk = on('worker') && on('supervisor') && on('ready');
    meta.textContent = coreOk
      ? '后台服务正常，日常不用管'
      : '后台服务未完全就绪，先点右上角「重启后台」';
    meta.classList.remove('error');
    meta.classList.toggle('warn', !coreOk);
    $('stCounts').textContent = '队列 ' + (data.queue || '0') +
      ' · 运行中 ' + (data.running || '0') + ' · 已完成 ' + (data.done || '0');
    const runtimeLine = $('stRuntime');
    if (runtimeLine) {
      const bits = [];
      if (data.wake_mode === 'event') bits.push('事件唤醒');
      else if (data.wake_mode === 'poll') bits.push('轮询唤醒');
      else bits.push('唤醒方式未知');
      const maintInterval = /^\d+$/.test(data.maint_interval || '') ? data.maint_interval : '';
      if (maintInterval) bits.push('维护 ' + maintInterval + ' 秒');
      if (/^\d+$/.test(data.maint_age || '')) bits.push('上次维护 ' + data.maint_age + ' 秒前');
      if (data.security_ok === '1') bits.push('自检正常');
      else if (data.security_ok === '0') bits.push('自检告警');
      if (data.audit_chain === '1') bits.push('审计链开启');
      runtimeLine.textContent = bits.join(' · ');
    }
    const securityDetail = $('stSecurityDetail');
    if (securityDetail) {
      if (data.security_ok === '0') {
        securityDetail.hidden = false;
        securityDetail.textContent = '安全自检异常：' + (data.security_issues || '请查看 worker.log');
      } else {
        securityDetail.hidden = true;
        securityDetail.textContent = '';
      }
    }
    const runningLine = $('stRunning');
    if (runningLine) {
      if (data.run_job) {
        const elapsed = /^\d+$/.test(data.run_elapsed || '') ? data.run_elapsed : '0';
        runningLine.textContent = '正在跑：' + runningJobLabel(data.run_kind, data.run_mode) +
          ' · job=' + data.run_job + ' · 已运行 ' + elapsed + ' 秒';
      } else {
        runningLine.textContent = '';
      }
    }
    const runningRow = $('stRunningRow');
    if (runningRow) runningRow.hidden = !data.run_job;
    const cancelBtn = $('btnCancelJob');
    if (cancelBtn) {
      if (!data.run_job && cancelBtn.dataset.armed === '1') {
        resetArmedButton(cancelBtn, '取消任务');
      }
    }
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
      const runtimeLine = $('stRuntime');
      if (runtimeLine) runtimeLine.textContent = '';
      const securityDetail = $('stSecurityDetail');
      if (securityDetail) {
        securityDetail.hidden = true;
        securityDetail.textContent = '';
      }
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

  function parseBootGuard(text) {
    const history = new Map();
    const manifests = new Map();
    String(text || '').split(/\r?\n/).forEach((line) => {
      if (!line) return;
      const parts = line.split('\t');
      if (parts[0] === 'H' && parts.length >= 4) {
        history.set(parts[1], { reason: parts[2], count: Number(parts[3]) || 0 });
      } else if (parts[0] === 'M' && parts.length >= 3) {
        if (!manifests.has(parts[1])) manifests.set(parts[1], { count: 0, targets: [] });
        manifests.get(parts[1]).count = Number(parts[2]) || 0;
      } else if (parts[0] === 'T' && parts.length >= 3) {
        if (!manifests.has(parts[1])) manifests.set(parts[1], { count: 0, targets: [] });
        manifests.get(parts[1]).targets.push(parts.slice(2).join('\t'));
      }
    });
    const keys = new Set([...history.keys(), ...manifests.keys()]);
    return Array.from(keys).map((key) => {
      const h = history.get(key) || {};
      const m = manifests.get(key) || {};
      return {
        epoch: Number(key) || 0,
        reason: h.reason || 'unknown',
        count: Number(m.count || h.count || 0) || 0,
        targets: m.targets || [],
        hasManifest: manifests.has(key),
      };
    }).filter((item) => item.epoch > 0)
      .sort((a, b) => b.epoch - a.epoch)
      .slice(0, 20);
  }

  function bootGuardReasonLabel(reason) {
    if (reason === 'timeout') return '开机超过 600 秒未确认';
    if (reason === 'interrupted') return '没等确认完成就重启或断电';
    return '原因未记录';
  }

  function txnStatusInfo(status) {
    switch (status) {
      case 'committed': return ['已提交', 'ok'];
      case 'rolled_back': return ['已回滚', 'muted'];
      case 'rollback_failed': return ['回滚失败', 'bad'];
      case 'failed': return ['失败', 'bad'];
      case 'prepared': return ['准备中', 'warn'];
      case 'aborted': return ['未执行（中断）', 'muted'];
      case 'conflict': return ['冲突（已保留备份）', 'bad'];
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

  function renderBootGuard(records) {
    const meta = $('bootGuardMeta');
    const list = $('bootGuardList');
    if (!meta || !list) return;
    list.textContent = '';
    meta.classList.remove('error');
    if (!records.length) {
      meta.textContent = '暂无启动保护记录';
      return;
    }
    const hits = lastStatusData && /^\d+$/.test(lastStatusData.boot_guard_hits || '')
      ? Number(lastStatusData.boot_guard_hits)
      : records.length;
    meta.textContent = '最近 ' + records.length + ' 条 · 累计触发 ' + hits + ' 次';
    records.forEach((record) => {
      const item = document.createElement('div');
      item.className = 'entry-row boot-guard-row';
      const title = document.createElement('div');
      title.className = 'entry-title';
      title.textContent = formatTimestamp(record.epoch) + ' · ' + bootGuardReasonLabel(record.reason);
      const sub = document.createElement('div');
      sub.className = 'entry-sub';
      sub.textContent = '停用 ' + record.count + ' 个文件' +
        (record.hasManifest ? '' : ' · 清单已清理');
      item.appendChild(title);
      item.appendChild(sub);
      if (record.targets.length) {
        const paths = document.createElement('div');
        paths.className = 'entry-sub paths';
        const shown = record.targets.slice(0, 50);
        paths.textContent = shown.join('\n') +
          (record.targets.length > shown.length ? '\n… 还有 ' + (record.targets.length - shown.length) + ' 个' : '');
        item.appendChild(paths);
      }
      list.appendChild(item);
    });
  }

  async function loadBootGuard(manual) {
    if (bootGuardBusy) return;
    bootGuardBusy = true;
    const btn = $('btnLoadBootGuard');
    const label = btn ? btn.textContent : '';
    if (manual && btn) {
      btn.disabled = true;
      btn.textContent = '读取中…';
    }
    const meta = $('bootGuardMeta');
    try {
      const r = await ksuExec(BOOT_GUARD_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      renderBootGuard(parseBootGuard(r.stdout));
    } catch (err) {
      if (meta) {
        meta.textContent = '读取启动保护记录失败：' + shortError(err);
        meta.classList.add('error');
      }
      if (manual) toast('读取启动保护记录失败：' + shortError(err));
    } finally {
      bootGuardBusy = false;
      if (manual && btn) {
        btn.disabled = false;
        btn.textContent = label || '刷新';
      }
    }
  }

  async function cleanBootGuard() {
    const btn = $('btnCleanBootGuard');
    if (!btn) return;
    if (!armTwoStepButton(btn, '清理停用清单', '确认清理')) return;
    btn.disabled = true;
    btn.textContent = '清理中…';
    try {
      const r = await ksuExec(CLEAR_BOOT_GUARD_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      toast('启动保护停用清单已清理');
      await loadBootGuard(false);
      await refreshStatus(false);
    } catch (err) {
      toast('清理失败：' + shortError(err));
    } finally {
      if (btn.isConnected) resetArmedButton(btn, '清理停用清单');
    }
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
      if (out.indexOf('restart_blocked=txn') >= 0) {
        const jobMatch = out.match(/^job=(.+)$/m);
        throw new Error('有文件事务正在运行' + (jobMatch ? '（' + jobMatch[1] + '）' : '') +
          '，等它结束或先取消再重启');
      }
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

  async function cancelRunningJob() {
    if (cancelBusy) return;
    const btn = $('btnCancelJob');
    const row = $('stRunningRow');
    if (!btn || !row || row.hidden) {
      toast('当前没有正在运行的任务');
      return;
    }
    if (!armTwoStepButton(btn, '取消任务', '确认取消')) return;
    cancelBusy = true;
    btn.disabled = true;
    btn.textContent = '取消中…';
    try {
      const r = await ksuExec(CANCEL_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      const out = (r.stdout || '').trim();
      const match = out.match(/^cancelled=(.+)$/m);
      const id = match ? match[1].trim() : '';
      if (!id || id === 'none') toast('当前没有正在运行的任务');
      else toast('已请求取消任务 ' + id + '，等 worker 收尾');
      await refreshStatus(false);
    } catch (err) {
      toast('取消失败：' + shortError(err));
    } finally {
      cancelBusy = false;
      if (btn.isConnected) resetArmedButton(btn, '取消任务');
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
      if (data.run_job) {
        lines.push('正在运行: ' + runningJobLabel(data.run_kind, data.run_mode) +
          ' · job=' + data.run_job + ' · 已运行 ' + (data.run_elapsed || '0') + ' 秒');
      }
      lines.push('默认超时: ' + (data.timeout || '?') + ' 秒 · Chroot 超时: ' +
        (data.chroot_timeout || '3600') + ' 秒 · 单文件上限: ' +
        (data.file_limit_kb || '524288') + ' KB · 异常日志记录: ' +
        (data.errlog === '1' ? '开启' : '关闭'));
      if (data.accel === '0') {
        lines.push('Chroot（app）: 已关闭 · Chroot（root）: 已关闭');
      } else {
        lines.push('Chroot（app）: ' + (data.chroot === '1' ? '已就绪' : '不可用') +
          ' · Chroot（root）: ' + (data.chroot_root === '1' ? '已就绪' : (data.chroot === '1' ? '失败' : '不可用')));
        if (data.chroot_app_err) lines.push('Chroot（app）失败原因: ' + data.chroot_app_err);
        if (data.chroot_root_err) lines.push('Chroot（root）失败原因: ' + data.chroot_root_err);
      }
      lines.push('改动备份: 最多保留 ' + (data.keep || '20') + ' 条');
      lines.push('任务记录: 保留 ' + (data.done_keep || '100') + ' 条 · 最多 ' +
        (data.done_max_mb || '200') + ' MB · 当前已完成 ' + (data.done || '0') + ' 条');
      lines.push('Overlay: ' + (data.overlay || '0') + ' 项' + (data.pending === '1' ? '（待确认）' : ''));
      lines.push('启动保护: 累计触发 ' + (data.boot_guard_hits || '0') + ' 次');
      if (data.boot_guard_last && data.boot_guard_last !== '0') {
        const reason = data.boot_guard_reason === 'timeout'
          ? '开机超过 600 秒未确认'
          : (data.boot_guard_reason === 'interrupted' ? '没等确认完成就重启或断电' : '原因未知');
        lines.push('最近一次启动保护: ' + formatTimestamp(data.boot_guard_last) +
          ' · ' + reason + ' · 停用 ' + (data.boot_guard_last_count || '0') + ' 个文件');
      }
      lines.push('日志大小: error.log ' + (data.logsize || '0') +
        ' B · worker.log ' + (data.workerlogsize || '0') +
        ' B（上限 ' + (data.worker_log_kb || '1024') + ' KB）' +
        ' · service.log ' + (data.servicelogsize || '0') + ' B');
      lines.push('审计日志: ' + (data.audit_size || '0') + ' B · 单文件上限 ' +
        (data.audit_max_kb || '1024') + ' KB × 轮转 ' + (data.audit_rotations || '3') +
        ' 份 · 完整命令' + (data.audit_full === '1' ? '开启' : '关闭') +
        ' · 防篡改链' + (data.audit_chain === '1' ? '开启' : '关闭'));
      lines.push('空闲: ' + (data.wake_mode === 'event' ? '事件唤醒' : (data.wake_mode === 'poll' ? '轮询' : '未知')) +
        ' · 维护间隔 ' + (data.maint_interval || '?') + ' 秒' +
        (data.maint_age !== '' && data.maint_age !== undefined ? ' · 上次维护 ' + data.maint_age + ' 秒前' : ''));
      lines.push('安全自检: ' + (data.security_ok === '1' ? '正常' :
        (data.security_ok === '0' ? '告警 ' + (data.security_issues || '') : '未知')));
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
      const ok = r.errno === 0 && kv.RC === '0' && /uid=0\(root\)/.test(r.stdout);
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

  async function saveChrootTimeout() {
    const btn = $('btnSaveChrootTimeout');
    if (btn.disabled) return;
    const raw = $('chrootTimeoutInput').value.trim();
    if (!/^\d+$/.test(raw)) {
      toast('请输入整数秒数');
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 1 || value > 86400) {
      toast('Chroot 超时范围是 1-86400 秒');
      return;
    }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const r = await ksuExec(buildSaveChrootTimeoutCmd(String(value)));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      chrootTimeoutDirty = false;
      updateChrootTimeoutDirtyFlag();
      toast('已保存 Chroot 超时：' + value + ' 秒');
      await refreshStatus(false);
    } catch (err) {
      toast('保存失败：' + describeError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = label || '保存';
    }
  }

  async function saveFileLimit() {
    const btn = $('btnSaveFileLimit');
    if (btn.disabled) return;
    const raw = $('fileLimitInput').value.trim();
    if (!/^\d+$/.test(raw)) {
      toast('请输入整数 KB 数');
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 1024 || value > 16777216) {
      toast('单文件上限范围是 1024-16777216 KB');
      return;
    }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const r = await ksuExec(buildSaveFileLimitCmd(String(value)));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      fileLimitDirty = false;
      updateFileLimitDirtyFlag();
      toast('已保存单文件上限：' + formatBytes(value * 1024) + '（新任务生效）');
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
    if (!Number.isFinite(value) || value < 20 || value > 2000) {
      toast('任务保留数量范围是 20-2000 条');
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

  async function saveAuditMax() {
    const btn = $('btnSaveAuditMax');
    if (btn.disabled) return;
    const raw = $('auditMaxInput').value.trim();
    if (!/^\d+$/.test(raw)) {
      toast('请输入整数 KB 数');
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 64 || value > 16384) {
      toast('审计日志大小范围是 64-16384 KB');
      return;
    }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const r = await ksuExec(buildSaveAuditMaxCmd(String(value)));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      auditMaxDirty = false;
      updateAuditMaxDirtyFlag();
      toast('已保存：审计日志最多占用 ' + value + ' KB');
      await refreshStatus(false);
      renderAudit();
    } catch (err) {
      toast('保存失败：' + describeError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = label || '保存';
    }
  }

  async function saveAuditRot() {
    const btn = $('btnSaveAuditRot');
    if (btn.disabled) return;
    const raw = $('auditRotInput').value.trim();
    if (!/^\d+$/.test(raw)) {
      toast('请输入整数份数');
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 1 || value > 10) {
      toast('轮转保留范围是 1-10 份');
      return;
    }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const r = await ksuExec(buildSaveAuditRotCmd(String(value)));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      auditRotDirty = false;
      updateAuditRotDirtyFlag();
      toast('已保存：审计日志轮转保留 ' + value + ' 份');
      await refreshStatus(false);
      renderAudit();
    } catch (err) {
      toast('保存失败：' + describeError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = label || '保存';
    }
  }

  async function saveWorkerLog() {
    const btn = $('btnSaveWorkerLog');
    if (btn.disabled) return;
    const raw = $('workerLogInput').value.trim();
    if (!/^\d+$/.test(raw)) {
      toast('请输入整数 KB 数');
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 64 || value > 16384) {
      toast('worker 日志大小范围是 64-16384 KB');
      return;
    }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const r = await ksuExec(buildSaveWorkerLogCmd(String(value)));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      workerLogDirty = false;
      updateWorkerLogDirtyFlag();
      toast('已保存：worker 日志最多占用 ' + value + ' KB');
      await refreshStatus(false);
    } catch (err) {
      toast('保存失败：' + describeError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = label || '保存';
    }
  }

  async function onAuditFullToggle() {
    const box = $('auditFullToggle');
    if (auditFullBusy) return;
    auditFullBusy = true;
    const want = box.checked;
    box.disabled = true;
    try {
      const r = await ksuExec(buildAuditFullCmd(want));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      toast(want ? '审计将额外记录完整命令（注意敏感信息）' : '审计已关闭完整命令记录');
      await refreshStatus(false);
      renderAudit();
    } catch (err) {
      box.checked = !want;
      toast('设置失败：' + describeError(err));
    } finally {
      auditFullBusy = false;
      box.disabled = false;
    }
  }

  async function onAuditChainToggle() {
    const box = $('auditChainToggle');
    if (auditChainBusy) return;
    auditChainBusy = true;
    const want = box.checked;
    box.disabled = true;
    try {
      const r = await ksuExec(buildAuditChainCmd(want));
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      toast(want ? '审计防篡改链已开启（可用 dsh-audit verify 校验）' : '审计防篡改链已关闭');
      await refreshStatus(false);
      renderAudit();
    } catch (err) {
      box.checked = !want;
      toast('设置失败：' + describeError(err));
    } finally {
      auditChainBusy = false;
      box.disabled = false;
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
        pre.innerHTML = renderErrorLog(text);
        pre.scrollTop = 0;
        const lineCount = text.split(/\r?\n/).length;
        meta.textContent = '共 ' + lineCount + ' 行 · 最新在上 · 仅显示最后 8 KB · 更新于 ' + nowLabel();
        meta.title = '完整内容位于 ' + FULL_LOG_PATH;
      } else {
        pre.innerHTML = renderTermEmpty('暂无异常日志');
        meta.textContent = '更新于 ' + nowLabel();
        meta.removeAttribute('title');
      }
      meta.classList.remove('error');
    } catch (err) {
      currentLogText = '';
      pre.innerHTML = renderTermEmpty('读取异常日志失败：' + describeError(err), true);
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

  function auditMatches(entry, filter, query) {
    if (filter === 'ok' && entry.status !== 'ok') return false;
    if (filter === 'failed' && entry.status === 'ok') return false;
    if (filter === 'root' && entry.channel !== 'root') return false;
    if (filter === 'chroot' && entry.channel !== 'chroot') return false;
    if (filter === 'txn' && entry.kind !== 'txn') return false;
    if (query && !formatAuditEntry(entry).toLowerCase().includes(query.toLowerCase())) return false;
    return true;
  }

  function auditStatusLabel(entry) {
    return auditStatusInfo(entry).text;
  }

  function formatAuditEntry(entry) {
    const channel = entry.channel || 'root';
    const kind = entry.kind || '?';
    const mode = kind === 'chroot' ? ('/' + (entry.mode || '?')) : '';
    const parts = [
      entry.time || '?',
      '[' + channel + mode + ']',
      kind,
      auditStatusLabel(entry),
    ];
    if (entry.rc !== undefined && entry.rc !== null) parts.push('rc=' + entry.rc);
    if (Number(entry.duration) > 0) parts.push(entry.duration + 's');
    parts.push('job=' + (entry.job || '?'));
    if (entry.source) parts.push('source=' + entry.source);
    let line = parts.join(' ');
    if (kind === 'txn') {
      const txn = [];
      if (entry.txn_op) txn.push('op=' + entry.txn_op);
      if (entry.txn_target) txn.push('target=' + entry.txn_target);
      if (entry.txn_txid) txn.push('txid=' + entry.txn_txid);
      if (entry.txn_hash) txn.push('hash=' + entry.txn_hash);
      if (txn.length) line += '\n  txn: ' + txn.join(' ');
    }
    if (entry.cmd_summary) line += '\n  cmd: ' + entry.cmd_summary;
    if (entry.cmd_full) line += '\n  full: ' + entry.cmd_full;
    if (entry.cmd_hash) line += '\n  sha256: ' + entry.cmd_hash;
    const flags = [];
    if (entry.timeout) flags.push('超时');
    if (entry.output_limit) flags.push('输出超限');
    if (entry.output_truncated) flags.push('输出截断');
    if (entry.worker_restart) flags.push('重启中断');
    if (entry.not_executed) flags.push('未执行');
    if (flags.length) line += '\n  flags: ' + flags.join(', ');
    return line;
  }

  function parseAuditEntries(text) {
    const entries = [];
    String(text || '').split(/\r?\n/).forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const entry = JSON.parse(trimmed);
        if (entry && typeof entry === 'object') entries.push(entry);
      } catch (e) {
        /* tail may start in the middle of a line */
      }
    });
    // Newest first: audit.log appends records, so reverse for display/filter/copy.
    return entries.reverse();
  }

  function renderAudit() {
    const pre = $('auditPre');
    const meta = $('auditMeta');
    if (!pre || !meta) return;
    const query = auditSearch.trim();
    const visible = auditEntries.filter((entry) => auditMatches(entry, auditFilter, auditAllSearch ? '' : query));
    if (visible.length) {
      currentAuditText = visible.map(formatAuditEntry).join('\n');
      pre.innerHTML = visible.map(renderAuditEntry).join('');
      pre.scrollTop = 0;
    } else {
      currentAuditText = '';
      pre.innerHTML = renderTermEmpty(
        auditEntries.length ? '没有符合筛选条件的审计记录' : '暂无审计记录');
    }
    const data = lastStatusData || {};
    const maxKb = data.audit_max_kb || lastStatusAuditMax || '1024';
    const rotations = data.audit_rotations || lastStatusAuditRot || '3';
    const full = data.audit_full === '1' ? '开启' : '关闭';
    if (query) {
      const shortQuery = query.length > 16 ? query.slice(0, 16) + '…' : query;
      meta.textContent = '搜索“' + shortQuery + '” · 命中 ' + auditEntries.length + ' 条' +
        (auditAllSearch ? '（最多显示最近 200 条）' : '') +
        ' · 当前筛选显示 ' + visible.length + ' 条 · 最新在上 · 完整命令' + full +
        ' · 更新于 ' + nowLabel();
      meta.title = auditAllSearch
        ? '搜索范围：' + FULL_AUDIT_PATH + ' 及所有轮转旧文件'
        : '搜索范围：页面已加载的最后 64 KB';
    } else {
      meta.textContent = '共 ' + auditEntries.length + ' 条 · 显示 ' + visible.length +
        ' 条 · 最新在上 · 单文件上限 ' + maxKb + ' KB × 轮转 ' + rotations + ' 份 · 完整命令' + full +
        ' · 更新于 ' + nowLabel();
      meta.title = '完整内容位于 ' + FULL_AUDIT_PATH + ' 及轮转旧文件，页面显示合并后的最后 64 KB';
    }
    meta.classList.remove('error');
  }

  async function loadAudit(manual) {
    if (auditBusy) {
      auditReloadPending = true;
      return;
    }
    auditBusy = true;
    const query = auditSearch.trim();
    const command = query ? buildAuditSearchCmd(query) : AUDIT_CMD;
    const btn = $('btnLoadAudit');
    const label = btn ? btn.textContent : '';
    if (manual && btn) {
      btn.disabled = true;
      btn.textContent = '读取中…';
    }
    const pre = $('auditPre');
    const meta = $('auditMeta');
    try {
      const r = await ksuExec(command);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      auditEntries = parseAuditEntries(r.stdout);
      auditAllSearch = !!query;
      renderAudit();
    } catch (err) {
      auditEntries = [];
      auditAllSearch = false;
      currentAuditText = '';
      pre.innerHTML = renderTermEmpty('读取审计日志失败：' + describeError(err), true);
      meta.textContent = '读取审计日志失败：' + describeError(err);
      meta.classList.add('error');
    } finally {
      auditBusy = false;
      if (manual && btn) {
        btn.disabled = false;
        btn.textContent = label || '刷新';
      }
      if (auditReloadPending) {
        auditReloadPending = false;
        loadAudit(false);
      }
    }
  }

  function setAuditFilter(filter) {
    if (!['all', 'ok', 'failed', 'root', 'chroot', 'txn'].includes(filter)) return;
    auditFilter = filter;
    document.querySelectorAll('.chip[data-audit-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.auditFilter === filter);
    });
    renderAudit();
  }

  function disarmAuditClear() {
    auditClearArmed = false;
    auditClearArmTimer = null;
    const btn = $('btnClearAudit');
    if (!btn) return;
    btn.textContent = '清空';
    btn.classList.remove('danger-armed');
    btn.disabled = false;
  }

  async function clearAudit() {
    const btn = $('btnClearAudit');
    if (!auditClearArmed) {
      auditClearArmed = true;
      btn.textContent = '再点一次清空';
      btn.classList.add('danger-armed');
      auditClearArmTimer = setTimeout(disarmAuditClear, 3000);
      return;
    }
    if (auditClearArmTimer) {
      clearTimeout(auditClearArmTimer);
      auditClearArmTimer = null;
    }
    auditClearArmed = false;
    btn.disabled = true;
    btn.textContent = '清空中…';
    btn.classList.remove('danger-armed');
    try {
      const r = await ksuExec(CLEAR_AUDIT_CMD);
      if (r.errno !== 0) throw new Error((r.stderr || '').trim() || ('exit ' + r.errno));
      toast('审计日志已清空');
      await loadAudit(false);
      await refreshStatus(false);
    } catch (err) {
      toast('清空失败：' + describeError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = '清空';
    }
  }

  async function copyAudit() {
    if (!currentAuditText) {
      toast(auditEntries.length ? '当前筛选没有记录可复制' : '暂无审计记录可复制');
      return;
    }
    const ok = await copyText(currentAuditText);
    toast(ok ? '审计日志已复制' : '复制失败，请长按日志手动复制');
  }

  async function verifyAuditChain() {
    const btn = $('btnVerifyAuditChain');
    const box = $('auditChainMeta');
    if (!btn || btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '校验中…';
    if (box) {
      box.className = 'meta';
      box.textContent = '正在校验审计防篡改链…';
    }
    try {
      const r = await ksuExec(AUDIT_CHAIN_VERIFY_CMD);
      const out = (r.stdout || '').trim();
      const lines = out.split(/\r?\n/).filter(Boolean);
      const enabled = lines.includes('enabled=1');
      const chainLine = lines.find((line) => line.startsWith('audit-chain:')) || '';
      if (!enabled) {
        if (box) {
          box.className = 'meta warn';
          box.textContent = '防篡改链还没开启。请先到「设置 → 日志与保留」打开「审计日志防篡改链」，再回来校验。';
        }
        return;
      }
      if (r.errno === 0 && /^audit-chain: ok/.test(chainLine)) {
        if (box) {
          box.className = 'meta ok';
          box.textContent = '校验通过：' + chainLine.replace(/^audit-chain:\s*/, '');
        }
      } else {
        if (box) {
          box.className = 'meta error';
          box.textContent = '校验未通过：' + (chainLine || out || ('exit ' + r.errno));
        }
      }
    } catch (err) {
      if (box) {
        box.className = 'meta error';
        box.textContent = '校验失败：' + describeError(err);
      }
    } finally {
      btn.disabled = false;
      btn.textContent = label || '校验链';
    }
  }

  function showStatusHelp() {
    activateTab('about');
    const fold = $('helpFold');
    if (!fold) return;
    fold.open = true;
    if (typeof fold.scrollIntoView === 'function') {
      setTimeout(() => fold.scrollIntoView({ block: 'start' }), 0);
    }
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
    fontPreference = readFontPref();
    applyFontPreference();
    logView = readLogViewPref();
    applyLogView();
    settingsView = readSettingsViewPref();
    applySettingsView();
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
    document.querySelectorAll('.theme-option[data-theme-choice]').forEach((btn) => {
      btn.addEventListener('click', () => setThemePreference(btn.dataset.themeChoice));
    });
    document.querySelectorAll('.font-option').forEach((btn) => {
      btn.addEventListener('click', () => setFontPreference(btn.dataset.fontChoice));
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

    $('chrootTimeoutInput').addEventListener('input', () => {
      chrootTimeoutDirty = true;
      updateChrootTimeoutDirtyFlag();
    });
    $('chrootTimeoutInput').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveChrootTimeout();
      } else if (ev.key === 'Escape') {
        $('chrootTimeoutInput').value = lastStatusChrootTimeout;
        chrootTimeoutDirty = false;
        updateChrootTimeoutDirtyFlag();
        $('chrootTimeoutInput').blur();
      }
    });
    document.querySelectorAll('.chip[data-chroot-timeout]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('chrootTimeoutInput');
        input.value = btn.dataset.chrootTimeout;
        chrootTimeoutDirty = true;
        updateChrootTimeoutDirtyFlag();
        input.focus();
      });
    });

    $('fileLimitInput').addEventListener('input', () => {
      fileLimitDirty = true;
      updateFileLimitDirtyFlag();
    });
    $('fileLimitInput').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveFileLimit();
      } else if (ev.key === 'Escape') {
        $('fileLimitInput').value = lastStatusFileLimit;
        fileLimitDirty = false;
        updateFileLimitDirtyFlag();
        $('fileLimitInput').blur();
      }
    });
    document.querySelectorAll('.chip[data-file-limit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('fileLimitInput');
        input.value = btn.dataset.fileLimit;
        fileLimitDirty = true;
        updateFileLimitDirtyFlag();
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

    $('auditMaxInput').addEventListener('input', () => {
      auditMaxDirty = true;
      updateAuditMaxDirtyFlag();
    });
    $('auditMaxInput').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveAuditMax();
      } else if (ev.key === 'Escape') {
        $('auditMaxInput').value = lastStatusAuditMax;
        auditMaxDirty = false;
        updateAuditMaxDirtyFlag();
        $('auditMaxInput').blur();
      }
    });
    document.querySelectorAll('.chip[data-audit-max]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('auditMaxInput');
        input.value = btn.dataset.auditMax;
        auditMaxDirty = true;
        updateAuditMaxDirtyFlag();
        input.focus();
      });
    });

    $('auditRotInput').addEventListener('input', () => {
      auditRotDirty = true;
      updateAuditRotDirtyFlag();
    });
    $('auditRotInput').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveAuditRot();
      } else if (ev.key === 'Escape') {
        $('auditRotInput').value = lastStatusAuditRot;
        auditRotDirty = false;
        updateAuditRotDirtyFlag();
        $('auditRotInput').blur();
      }
    });
    document.querySelectorAll('.chip[data-audit-rot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('auditRotInput');
        input.value = btn.dataset.auditRot;
        auditRotDirty = true;
        updateAuditRotDirtyFlag();
        input.focus();
      });
    });

    $('workerLogInput').addEventListener('input', () => {
      workerLogDirty = true;
      updateWorkerLogDirtyFlag();
    });
    $('workerLogInput').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveWorkerLog();
      } else if (ev.key === 'Escape') {
        $('workerLogInput').value = lastStatusWorkerLog;
        workerLogDirty = false;
        updateWorkerLogDirtyFlag();
        $('workerLogInput').blur();
      }
    });
    document.querySelectorAll('.chip[data-worker-log]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('workerLogInput');
        input.value = btn.dataset.workerLog;
        workerLogDirty = true;
        updateWorkerLogDirtyFlag();
        input.focus();
      });
    });

    $('btnRefresh').addEventListener('click', () => refreshStatus(true));
    $('btnRestart').addEventListener('click', restartWorker);
    $('btnStatusHelp').addEventListener('click', showStatusHelp);
    $('btnCancelJob').addEventListener('click', cancelRunningJob);
    $('btnTest').addEventListener('click', testChannel);
    $('btnCopyTestResult').addEventListener('click', copyTestResult);
    $('btnCopyDiag').addEventListener('click', copyDiagnostics);
    $('btnSaveTimeout').addEventListener('click', saveTimeout);
    $('btnSaveChrootTimeout').addEventListener('click', saveChrootTimeout);
    $('btnSaveFileLimit').addEventListener('click', saveFileLimit);
    $('btnSaveKeep').addEventListener('click', saveKeep);
    $('btnSaveDoneKeep').addEventListener('click', saveDoneKeep);
    $('btnSaveDoneMax').addEventListener('click', saveDoneMax);
    $('btnSaveAuditMax').addEventListener('click', saveAuditMax);
    $('btnSaveAuditRot').addEventListener('click', saveAuditRot);
    $('btnSaveWorkerLog').addEventListener('click', saveWorkerLog);
    $('accelToggle').addEventListener('change', onAccelToggle);
    $('auditFullToggle').addEventListener('change', onAuditFullToggle);
    $('auditChainToggle').addEventListener('change', onAuditChainToggle);
    $('logToggle').addEventListener('change', onLogToggle);
    $('btnLoadLog').addEventListener('click', () => loadLog(true));
    $('btnCopyLog').addEventListener('click', copyLog);
    $('btnClearLog').addEventListener('click', clearLog);
    $('btnLoadAudit').addEventListener('click', () => loadAudit(true));
    $('btnVerifyAuditChain').addEventListener('click', verifyAuditChain);
    $('btnCopyAudit').addEventListener('click', copyAudit);
    $('btnClearAudit').addEventListener('click', clearAudit);
    document.querySelectorAll('.chip[data-audit-filter]').forEach((btn) => {
      btn.addEventListener('click', () => setAuditFilter(btn.dataset.auditFilter));
    });
    document.querySelectorAll('.chip[data-log-view]').forEach((btn) => {
      btn.addEventListener('click', () => setLogView(btn.dataset.logView));
    });
    document.querySelectorAll('.chip[data-settings-view]').forEach((btn) => {
      btn.addEventListener('click', () => setSettingsView(btn.dataset.settingsView));
    });
    $('auditSearch').addEventListener('input', () => {
      auditSearch = $('auditSearch').value;
      renderAudit();
      if (auditSearchTimer) clearTimeout(auditSearchTimer);
      auditSearchTimer = setTimeout(() => {
        auditSearchTimer = null;
        loadAudit(false);
      }, 300);
    });
    $('btnClearAuditSearch').addEventListener('click', () => {
      if (auditSearchTimer) {
        clearTimeout(auditSearchTimer);
        auditSearchTimer = null;
      }
      $('auditSearch').value = '';
      auditSearch = '';
      renderAudit();
      loadAudit(false);
    });
    $('btnLoadOverlay').addEventListener('click', () => loadOverlay(true));
    $('overlayList').addEventListener('click', onOverlayListClick);
    $('btnLoadTxn').addEventListener('click', () => loadTransactions(true));
    $('btnCleanTxn').addEventListener('click', cleanTransactions);
    $('txnList').addEventListener('click', onTxnListClick);
    $('btnLoadDone').addEventListener('click', () => loadDone(true));
    $('btnCleanDone').addEventListener('click', cleanDone);
    $('btnLoadBootGuard').addEventListener('click', () => loadBootGuard(true));
    $('btnCleanBootGuard').addEventListener('click', cleanBootGuard);
    $('btnOpenHome').addEventListener('click', () => {
      if (!openExternalUrl(REPO_URL)) toast('无法打开项目主页');
    });
    $('btnOpenChangelog').addEventListener('click', () => {
      if (!openExternalUrl(CHANGELOG_URL)) toast('无法打开更新日志');
    });
    $('btnCheckUpdate').addEventListener('click', checkUpdate);
    $('btnDonateAlipay').addEventListener('click', () => openDonate('alipay'));
    $('btnDonateWechat').addEventListener('click', () => openDonate('wechat'));
    $('btnJoinQQGroup').addEventListener('click', openQQGroup);
    $('btnStarGithub').addEventListener('click', () => {
      if (!openExternalUrl(REPO_URL)) toast('无法打开 GitHub 项目页');
    });
    $('btnCloseDonate').addEventListener('click', closeDonate);
    $('donateBackdrop').addEventListener('click', closeDonate);
    $('btnCloseInfo').addEventListener('click', closeInfoHelp);
    $('infoBackdrop').addEventListener('click', closeInfoHelp);
    document.addEventListener('click', (ev) => {
      const target = ev.target && ev.target.closest ? ev.target.closest('[data-help]') : null;
      if (!target) return;
      ev.preventDefault();
      openInfoHelp(target.dataset.help);
    });
    document.querySelectorAll('.donate-tab').forEach((btn) => {
      btn.addEventListener('click', () => setDonateMethod(btn.dataset.donateMethod));
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      if ($('infoModal') && !$('infoModal').hidden) closeInfoHelp();
      else if ($('donateModal') && !$('donateModal').hidden) closeDonate();
    });
    setDonateMethod('alipay');
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => activateTab(btn.dataset.tab));
    });
    window.addEventListener('resize', updateTabIndicator);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(updateTabIndicator);
    }

    document.addEventListener('visibilitychange', () => {
      syncAutoRefresh();
      if (autoRefreshEnabled && document.visibilityState === 'visible') refreshLive();
    });

    activateTab(readTabPref());
    syncAutoRefresh();
    refreshLive();
    loadLog(false);
  }

  if (typeof module !== 'undefined' && module.exports && typeof document === 'undefined') {
    module.exports = {
      parseErrorLog,
      parseAuditEntries,
      renderErrorLog,
      renderAuditEntry,
      renderTermEmpty,
      auditStatusInfo,
      errorStatusInfo,
      formatAuditEntry,
    };
    return;
  }

  document.addEventListener('DOMContentLoaded', init);
})();
