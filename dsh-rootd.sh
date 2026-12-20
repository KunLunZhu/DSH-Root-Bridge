#!/system/bin/sh
# Single-worker root command daemon for DSH Go.
# Job dirs live under the app-private channel; one job is processed at a time.
# DESIGN RED LINE: never start a second worker or execute root/chroot/txn jobs
# concurrently. queue/ and queue-chroot/ only set priority. See DEVELOPMENT.md.

PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin
BB=/data/adb/ksu/bin/busybox
STATEDIR=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
if [ -n "${DSH_ROOT_MODDIR:-}" ]; then
  MODDIR=$DSH_ROOT_MODDIR
else
  case "$0" in
    */*) MODDIR=${0%/*} ;;
    *) MODDIR=/data/adb/modules/dsh-ksu-bridge ;;
  esac
fi
PKG=io.github.ccch1mneyyy.dsh_app
APPDIR=${DSH_ROOT_APPDIR:-/data/user/0/$PKG/files/runtime/dev-view}
ROOTFS=${DSH_ROOT_ROOTFS:-/data/user/0/$PKG/files/runtime/rootfs}
CHAN_NAME=${DSH_ROOT_CHANNEL_NAME:-.dsh-root.v3}
CHAN="$APPDIR/$CHAN_NAME"
QUEUE_ROOT="$CHAN/queue"
QUEUE_CHROOT="$CHAN/queue-chroot"
RUNNING="$CHAN/running"
DONE="$CHAN/done"
CHROOT_READY="$CHAN/chroot-ready"
CHROOT_ROOT_READY="$CHAN/chroot-root-ready"
ACCEL_MARKER="$CHAN/accel"
TXN_BIN="$MODDIR/bin/dsh-txn"
DONE_CLEAN="$MODDIR/bin/dsh-done-clean"
LOG="$STATEDIR/worker.log"
WORKER_LOG_CFG="$STATEDIR/config/worker-log-kb"
AUDIT_LOG="$STATEDIR/audit.log"
PROBE_APP_REASON="$STATEDIR/chroot-probe-app.reason"
PROBE_ROOT_REASON="$STATEDIR/chroot-probe-root.reason"
CURRENT_PGID=""
APP_GID=""
APP_GROUPS=""
ROOTFS_CONTEXT=""
NL='
'
JOB_FILE_LIMIT_KB=${DSH_ROOT_FILE_LIMIT_KB:-524288}
MAX_OUTPUT_BYTES=${DSH_ROOT_MAX_OUTPUT_BYTES:-8388608}
ERROR_LOG_LIMIT_BYTES=${DSH_ROOT_ERROR_LOG_BYTES:-262144}
PROBE_APP_FAIL_LOGGED=0
PROBE_ROOT_FAIL_LOGGED=0

if [ -r "$MODDIR/bin/dsh-audit" ]; then
  . "$MODDIR/bin/dsh-audit"
else
  audit_job() {
    return 0
  }
fi

load_worker_log_limit() {
  wl_kb=1024
  if [ -r "$WORKER_LOG_CFG" ]; then
    wl_raw=""
    IFS= read -r wl_raw < "$WORKER_LOG_CFG" 2>/dev/null || true
    case "$wl_raw" in
      ''|*[!0-9]*) ;;
      *)
        if [ "$wl_raw" -ge 64 ] && [ "$wl_raw" -le 16384 ]; then
          wl_kb=$wl_raw
        fi
        ;;
    esac
  fi
  WORKER_LOG_MAX_BYTES=$((wl_kb * 1024))
}

mkdir -p "$STATEDIR" 2>/dev/null
chmod 0700 "$STATEDIR" 2>/dev/null
load_worker_log_limit
if [ -f "$LOG" ]; then
  wl_size=$(stat -c %s "$LOG" 2>/dev/null)
  case "$wl_size" in ''|*[!0-9]*) wl_size=0 ;; esac
  if [ "$wl_size" -ge "$WORKER_LOG_MAX_BYTES" ]; then
    mv -f "$LOG" "$LOG.1" 2>/dev/null
  fi
fi
exec >> "$LOG" 2>&1

log_msg() {
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

rotate_worker_log() {
  [ -f "$LOG" ] || return 0
  load_worker_log_limit
  rwl_size=$(stat -c %s "$LOG" 2>/dev/null)
  case "$rwl_size" in ''|*[!0-9]*) rwl_size=0 ;; esac
  [ "$rwl_size" -ge "$WORKER_LOG_MAX_BYTES" ] || return 0
  mv -f "$LOG" "$LOG.1" 2>/dev/null || return 0
  exec >> "$LOG" 2>&1
  log_msg "worker log rotated limit=${WORKER_LOG_MAX_BYTES} bytes"
  return 0
}

error_log_enabled() {
  [ -f "$STATEDIR/config/error-log" ] || return 1
  [ "$(cat "$STATEDIR/config/error-log" 2>/dev/null)" = "1" ]
}

append_error_log() {
  al_reason=$1
  al_jobdir=$2
  al_rc=$3
  error_log_enabled || return 0
  [ -n "$al_jobdir" ] && [ -d "$al_jobdir" ] || return 0
  al_file="$STATEDIR/error.log"
  al_size=$(stat -c %s "$al_file" 2>/dev/null)
  case "$al_size" in
    ''|*[!0-9]*) al_size=0 ;;
  esac
  if [ "$al_size" -ge "$ERROR_LOG_LIMIT_BYTES" ]; then
    mv -f "$al_file" "$al_file.1" 2>/dev/null
  fi
  al_kind=$(head -n 1 "$al_jobdir/kind" 2>/dev/null)
  [ -n "$al_kind" ] || al_kind=unknown
  al_cmd=""
  if [ "$al_kind" = "shell" ]; then
    al_cmd=$(head -c 300 "$al_jobdir/script" 2>/dev/null | tr '\n\t\r' '   ')
  elif [ "$al_kind" = "txn" ]; then
    al_op=$(head -n 1 "$al_jobdir/op" 2>/dev/null)
    al_target=$(head -c 200 "$al_jobdir/target" 2>/dev/null | tr '\n\t\r' '   ')
    al_cmd="op=$al_op target=$al_target"
  fi
  al_err=$(tail -c 300 "$al_jobdir/stderr" 2>/dev/null | tr '\n\t\r' '   ')
  al_started=$(cat "$al_jobdir/started" 2>/dev/null)
  al_ended=$(cat "$al_jobdir/ended" 2>/dev/null)
  al_dur="?"
  case "$al_started" in
    ''|*[!0-9]*) ;;
    *)
      case "$al_ended" in
        ''|*[!0-9]*) al_ended=$(date +%s) ;;
      esac
      al_dur=$((al_ended - al_started))
      [ "$al_dur" -ge 0 ] 2>/dev/null || al_dur=0
      ;;
  esac
  {
    printf '%s job=%s kind=%s rc=%s reason=%s duration=%ss\n' \
      "$(date '+%Y-%m-%d %H:%M:%S')" "${al_jobdir##*/}" "$al_kind" "$al_rc" "$al_reason" "$al_dur"
    [ -n "$al_cmd" ] && printf '  cmd: %s\n' "$al_cmd"
    [ -n "$al_err" ] && printf '  stderr: %s\n' "$al_err"
  } >> "$al_file" 2>/dev/null
  chmod 0600 "$al_file" 2>/dev/null
  return 0
}

cleanup_on_exit() {
  if [ -n "$CURRENT_PGID" ]; then
    kill -TERM -- "-$CURRENT_PGID" 2>/dev/null
    sleep 0.2
    kill -KILL -- "-$CURRENT_PGID" 2>/dev/null
    CURRENT_PGID=""
  fi
  log_msg "worker exit"
}

close_lock_fds() {
  clf_mode=${1:-all}
  [ -d /proc/self/fd ] || return 0
  for clf_path in /proc/self/fd/[0-9]*; do
    clf_fd=${clf_path##*/}
    [ "$clf_fd" -gt 2 ] 2>/dev/null || continue
    clf_target=$(readlink "$clf_path" 2>/dev/null)
    case "$clf_target" in
      "$STATEDIR/worker.lock"|"$STATEDIR/worker.lock (deleted)")
        if [ "$clf_mode" = "all" ]; then
          eval "exec $clf_fd>&-" 2>/dev/null
        fi
        ;;
      "$STATEDIR/supervisor.lock"|"$STATEDIR/supervisor.lock (deleted)")
        eval "exec $clf_fd>&-" 2>/dev/null
        ;;
    esac
  done
}

trap cleanup_on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

install_clients() {
  ic_force=${1:-0}
  [ -d "$ROOTFS/usr/local/bin" ] || return 0
  [ -d "$ROOTFS/usr/local/lib/dshroot" ] || mkdir -p "$ROOTFS/usr/local/lib/dshroot" 2>/dev/null || return 0
  chcon_rootfs_paths "$ROOTFS/usr/local/lib/dshroot"

  for name in dsh-root dsh-apply dsh-chroot dsh-run; do
    src="$MODDIR/client/$name"
    dst="$ROOTFS/usr/local/bin/$name"
    [ -f "$src" ] || continue
    if [ "$ic_force" = "1" ] || [ ! -x "$dst" ]; then
      cp "$src" "$dst.new.$$" 2>/dev/null &&
        chmod 0755 "$dst.new.$$" &&
        mv "$dst.new.$$" "$dst" 2>/dev/null
      chcon_rootfs_paths "$dst"
    fi
  done

  for name in lib.sh accel.sh accel-policy; do
    src="$MODDIR/client/$name"
    dst="$ROOTFS/usr/local/lib/dshroot/$name"
    if [ -f "$src" ] && { [ "$ic_force" = "1" ] || [ ! -f "$dst" ]; }; then
      cp "$src" "$dst.new.$$" 2>/dev/null &&
        chmod 0644 "$dst.new.$$" &&
        mv "$dst.new.$$" "$dst" 2>/dev/null
      chcon_rootfs_paths "$dst"
    fi
  done

  [ -d "$ROOTFS/usr/local/lib/dsh-accel" ] || \
    mkdir -p "$ROOTFS/usr/local/lib/dsh-accel" 2>/dev/null
  src="$MODDIR/client/dsh-accel-shim"
  dst="$ROOTFS/usr/local/lib/dsh-accel/shim"
  if [ -f "$src" ] && { [ "$ic_force" = "1" ] || [ ! -f "$dst" ]; }; then
    cp "$src" "$dst.new.$$" 2>/dev/null &&
      chmod 0755 "$dst.new.$$" &&
      chown "$APP_UID:$APP_GID" "$dst.new.$$" 2>/dev/null &&
      mv "$dst.new.$$" "$dst" 2>/dev/null
    chcon_rootfs_paths "$dst"
  fi
}

install_prompt_plugin() {
  ppp_force=${1:-0}
  [ -d "$ROOTFS/root/.dsh" ] || return 0
  ppp_src="$MODDIR/share/root-bridge-prompt.js"
  [ -f "$ppp_src" ] || return 0

  ppp_dir="$ROOTFS/root/.dsh/root-bridge-prompt"
  ppp_file="$ppp_dir/index.js"
  mkdir -p "$ppp_dir" 2>/dev/null || return 0
  chown "$APP_UID:$APP_UID" "$ppp_dir" 2>/dev/null
  chcon_rootfs_paths "$ppp_dir"
  if [ "$ppp_force" = "1" ] || [ ! -f "$ppp_file" ] || \
     ! grep -F -q 'dsh-root-bridge:v3.10.0:prompt' "$ppp_file" 2>/dev/null; then
    cp "$ppp_src" "$ppp_file.new.$$" 2>/dev/null &&
      chmod 0644 "$ppp_file.new.$$" &&
      chown "$APP_UID:$APP_UID" "$ppp_file.new.$$" 2>/dev/null &&
      mv -f "$ppp_file.new.$$" "$ppp_file" 2>/dev/null
    chcon_rootfs_paths "$ppp_file"
  fi
  [ -f "$ppp_file" ] || return 0

  ppp_patch="$ROOTFS/root/.dsh/profiles/web/cordis.patch.yml"
  [ -f "$ppp_patch" ] || return 0
  if grep -F -q 'dsh-root-bridge-prompt' "$ppp_patch" 2>/dev/null; then
    return 0
  fi

  mkdir -p "$STATEDIR/backups" 2>/dev/null
  cp -p "$ppp_patch" "$STATEDIR/backups/cordis.patch.yml.before-root-bridge" 2>/dev/null
  ppp_tmp="$ppp_patch.dsh-new.$$"
  cp -p "$ppp_patch" "$ppp_tmp" 2>/dev/null || cp "$ppp_patch" "$ppp_tmp" 2>/dev/null || return 0
  printf '\n# dsh-root-bridge:v3.6:begin\n- insert:\n    - id: dsh-root-bridge-prompt\n      name: /root/.dsh/root-bridge-prompt/index.js\n# dsh-root-bridge:v3.6:end\n' >> "$ppp_tmp" 2>/dev/null || {
    rm -f "$ppp_tmp"
    return 0
  }
  chown "$APP_UID:$APP_UID" "$ppp_tmp" 2>/dev/null
  chmod 0644 "$ppp_tmp" 2>/dev/null
  mv -f "$ppp_tmp" "$ppp_patch" 2>/dev/null || {
    rm -f "$ppp_tmp"
    return 0
  }
  chcon_rootfs_paths "$ppp_patch"
  log_msg "prompt plugin installed"
  return 0
}

remove_agents_note() {
  rag_file="$ROOTFS/root/.agents/AGENTS.md"
  [ -f "$rag_file" ] || return 0
  grep -F -q '<!-- dsh-root-bridge:v3.1:start -->' "$rag_file" 2>/dev/null || return 0
  rag_tmp="$rag_file.dsh-remove.$$"
  sed '/<!-- dsh-root-bridge:v3.1:start -->/,/<!-- dsh-root-bridge:v3.1:end -->/d' \
    "$rag_file" > "$rag_tmp" 2>/dev/null || {
    rm -f "$rag_tmp"
    return 0
  }
  chown "$APP_UID:$APP_UID" "$rag_tmp" 2>/dev/null
  chmod 0644 "$rag_tmp" 2>/dev/null
  mv -f "$rag_tmp" "$rag_file" 2>/dev/null || {
    rm -f "$rag_tmp"
    return 0
  }
  if [ ! -s "$rag_file" ]; then
    rm -f "$rag_file" 2>/dev/null
  fi
  rmdir "$ROOTFS/root/.agents" 2>/dev/null
  log_msg "legacy agents note removed"
  return 0
}

setup_channel() {
  while [ ! -d "$APPDIR" ]; do
    sleep 2
  done

  APP_UID=$(stat -c %u "$APPDIR" 2>/dev/null)
  case "$APP_UID" in
    ''|*[!0-9]*) APP_UID=10337 ;;
  esac
  APP_GID=$(stat -c %g "$APPDIR" 2>/dev/null)
  case "$APP_GID" in
    ''|*[!0-9]*) APP_GID=$APP_UID ;;
  esac
  detect_app_groups
  detect_rootfs_context

  mkdir -p "$CHAN" "$QUEUE_ROOT" "$QUEUE_CHROOT" "$RUNNING" "$DONE" 2>/dev/null
  chown "$APP_UID:$APP_GID" "$CHAN" "$QUEUE_ROOT" "$QUEUE_CHROOT" 2>/dev/null
  chmod 0700 "$CHAN" "$QUEUE_ROOT" "$QUEUE_CHROOT" 2>/dev/null
  chown 0:0 "$RUNNING" "$DONE" 2>/dev/null
  chmod 0755 "$RUNNING" "$DONE" 2>/dev/null
  refresh_accel_channel
}

detect_rootfs_context() {
  ROOTFS_CONTEXT=""
  [ -d "$ROOTFS/usr/local/bin" ] || return 0
  drc_line=$(/system/bin/ls -Zd "$ROOTFS/usr/local/bin" 2>/dev/null)
  ROOTFS_CONTEXT=${drc_line%% *}
  case "$ROOTFS_CONTEXT" in
    u:object_r:*) ;;
    *) ROOTFS_CONTEXT="" ;;
  esac
  return 0
}

chcon_rootfs_paths() {
  [ -n "$ROOTFS_CONTEXT" ] || detect_rootfs_context
  [ -n "$ROOTFS_CONTEXT" ] || return 0
  /system/bin/chcon -h "$ROOTFS_CONTEXT" "$@" 2>/dev/null
  return 0
}

accel_auto_enabled() {
  [ -f "$STATEDIR/config/accel" ] || return 0
  [ "$(cat "$STATEDIR/config/accel" 2>/dev/null)" = "0" ] && return 1
  return 0
}

refresh_accel_channel() {
  [ -d "$CHAN" ] || return 0
  if accel_auto_enabled; then
    rac_value=1
  else
    rac_value=0
  fi
  rac_tmp="$CHAN/.accel.$$"
  if printf '%s\n' "$rac_value" > "$rac_tmp" 2>/dev/null &&
     chmod 0644 "$rac_tmp" 2>/dev/null &&
     mv -f "$rac_tmp" "$ACCEL_MARKER" 2>/dev/null; then
    return 0
  fi
  rm -f "$rac_tmp" 2>/dev/null
  return 0
}

detect_app_groups() {
  APP_GROUPS=""
  [ -x "$BB" ] || return 0
  [ -n "$APP_UID" ] || return 0
  APP_GROUPS=$("$BB" awk -v uid="$APP_UID" '
    /^Uid:/ { mine = ($2 == uid) }
    mine && /^Groups:/ {
      s = ""
      for (i = 2; i <= NF; i++) s = s (i > 2 ? "," : "") $i
      if (s != "") { print s; exit }
    }
  ' /proc/[0-9]*/status 2>/dev/null | head -n 1)
  case "$APP_GROUPS" in
    ''|*[!0-9,]*) APP_GROUPS="" ;;
  esac
}

install_chroot_layout() {
  [ -d "$ROOTFS" ] || return 1
  [ -f "$MODDIR/accel-install.sh" ] || return 1
  /system/bin/sh "$MODDIR/accel-install.sh" --layout-only "$ROOTFS" "$APP_UID" "$APP_GID" >/dev/null 2>&1
}

install_accel_shims() {
  [ -f "$CHROOT_READY" ] || return 0
  [ -f "$MODDIR/accel-install.sh" ] || return 0
  /system/bin/sh "$MODDIR/accel-install.sh" "$ROOTFS" "$APP_UID" "$APP_GID" >>"$LOG" 2>&1
}

fix_rootfs_fake_links() {
  [ -d "$ROOTFS" ] || return 0
  [ -f "$MODDIR/fix-fake-links.sh" ] || return 0
  /system/bin/sh "$MODDIR/fix-fake-links.sh" "$ROOTFS" "$APP_UID" "$APP_GID" \
    "$STATEDIR/fake-links.marker" >>"$LOG" 2>&1
}

rootfs_stamp() {
  rfs_dev=$(stat -c %d "$ROOTFS" 2>/dev/null)
  rfs_ino=$(stat -c %i "$ROOTFS" 2>/dev/null)
  rfs_dpkg=$(stat -c %i "$ROOTFS/usr/bin/dpkg" 2>/dev/null)
  printf '%s:%s:%s\n' "${rfs_dev:-0}" "${rfs_ino:-0}" "${rfs_dpkg:-0}"
}

chroot_marker_ok() {
  cmo_file=$1
  cmo_value=$(cat "$cmo_file" 2>/dev/null)
  [ -n "$cmo_value" ] && [ "$cmo_value" = "1 $(rootfs_stamp)" ]
}

write_chroot_marker() {
  wcm_file=$1
  wcm_stamp=$2
  wcm_tmp="$CHAN/.chroot-marker.$$"
  if printf '1 %s\n' "$wcm_stamp" > "$wcm_tmp" 2>/dev/null &&
     chmod 0644 "$wcm_tmp" 2>/dev/null &&
     mv -f "$wcm_tmp" "$wcm_file" 2>/dev/null; then
    return 0
  fi
  rm -f "$wcm_tmp" 2>/dev/null
  return 1
}

probe_prune_log() {
  ppl_file="$STATEDIR/chroot-probe.log"
  ppl_size=$(stat -c %s "$ppl_file" 2>/dev/null)
  case "$ppl_size" in
    ''|*[!0-9]*) ppl_size=0 ;;
  esac
  if [ "$ppl_size" -gt 16384 ]; then
    ppl_tmp="$STATEDIR/.chroot-probe-log.$$"
    tail -c 8192 "$ppl_file" > "$ppl_tmp" 2>/dev/null &&
      mv -f "$ppl_tmp" "$ppl_file" 2>/dev/null
    rm -f "$ppl_tmp" 2>/dev/null
  fi
  chmod 0600 "$ppl_file" 2>/dev/null
}

probe_log_line() {
  pll_text=$1
  {
    printf '=== %s ===\n' "$(date '+%Y-%m-%d %H:%M:%S')"
    printf '%s\n' "$pll_text"
  } >> "$STATEDIR/chroot-probe.log" 2>/dev/null
  probe_prune_log
}

probe_failure_reason() {
  pfr_file=$1
  pfr_line=$(grep -E 'dsh-(root-)?probe:' "$pfr_file" 2>/dev/null | tail -n 1)
  [ -n "$pfr_line" ] || pfr_line=$(tail -n 3 "$pfr_file" 2>/dev/null | tr '\n' ' ')
  pfr_line=$(printf '%s' "$pfr_line" | tr '\n\r\t' '   ' | cut -c1-240)
  [ -n "$pfr_line" ] || pfr_line="probe failed without output"
  printf '%s\n' "$pfr_line"
}

probe_chroot_prepare() {
  [ -d "$ROOTFS" ] || {
    probe_log_line "layout failed: rootfs missing: $ROOTFS"
    return 1
  }
  [ -f "$MODDIR/chroot-run.sh" ] || {
    probe_log_line "layout failed: chroot-run.sh missing"
    return 1
  }
  if ! install_chroot_layout; then
    probe_log_line "layout failed: accel-install.sh --layout-only failed"
    return 1
  fi
  fix_rootfs_fake_links
  return 0
}

probe_chroot_app() {
  pca_stamp=$(rootfs_stamp)
  pca_out="$STATEDIR/.chroot-probe.$$"
  if [ ! -d "$ROOTFS" ]; then
    pca_rc=126
    printf 'dsh-probe: rootfs missing: %s\n' "$ROOTFS" > "$pca_out"
  elif [ ! -f "$MODDIR/chroot-run.sh" ]; then
    pca_rc=126
    printf 'dsh-probe: chroot-run.sh missing\n' > "$pca_out"
  elif /system/bin/sh "$MODDIR/chroot-run.sh" --probe "$ROOTFS" "$APP_UID" "$APP_GID" "$APP_GROUPS" \
      >"$pca_out" 2>&1; then
    pca_rc=0
  else
    pca_rc=$?
  fi
  pca_out_text=$(cat "$pca_out" 2>/dev/null)
  probe_log_line "app probe rc=$pca_rc ${pca_out_text}"
  if [ "$pca_rc" -eq 0 ] && write_chroot_marker "$CHROOT_READY" "$pca_stamp"; then
    rm -f "$pca_out" "$PROBE_APP_REASON" 2>/dev/null
    PROBE_APP_FAIL_LOGGED=0
    log_msg "chroot ready app uid=$APP_UID groups=$APP_GROUPS"
    install_accel_shims
    return 0
  fi
  if [ "$pca_rc" -eq 0 ]; then
    pca_reason="cannot write chroot-ready marker"
  else
    pca_reason=$(probe_failure_reason "$pca_out")
  fi
  rm -f "$CHROOT_READY" "$pca_out" 2>/dev/null
  printf '%s\n' "$pca_reason" > "$PROBE_APP_REASON" 2>/dev/null
  chmod 0600 "$PROBE_APP_REASON" 2>/dev/null
  if [ "$PROBE_APP_FAIL_LOGGED" != 1 ]; then
    PROBE_APP_FAIL_LOGGED=1
    log_msg "chroot app probe failed: $pca_reason"
  fi
  return 1
}

probe_chroot_root() {
  pcr_stamp=$(rootfs_stamp)
  pcr_out="$STATEDIR/.chroot-probe-root.$$"
  if [ ! -d "$ROOTFS" ]; then
    pcr_rc=126
    printf 'dsh-root-probe: rootfs missing: %s\n' "$ROOTFS" > "$pcr_out"
  elif [ ! -f "$MODDIR/chroot-run.sh" ]; then
    pcr_rc=126
    printf 'dsh-root-probe: chroot-run.sh missing\n' > "$pcr_out"
  elif /system/bin/sh "$MODDIR/chroot-run.sh" --probe-root "$ROOTFS" \
      >"$pcr_out" 2>&1; then
    pcr_rc=0
  else
    pcr_rc=$?
  fi
  pcr_out_text=$(cat "$pcr_out" 2>/dev/null)
  probe_log_line "root probe rc=$pcr_rc ${pcr_out_text}"
  if [ "$pcr_rc" -eq 0 ] && write_chroot_marker "$CHROOT_ROOT_READY" "$pcr_stamp"; then
    rm -f "$pcr_out" "$PROBE_ROOT_REASON" 2>/dev/null
    PROBE_ROOT_FAIL_LOGGED=0
    log_msg "chroot ready root (restricted uid=0)"
    return 0
  fi
  if [ "$pcr_rc" -eq 0 ]; then
    pcr_reason="cannot write chroot-root-ready marker"
  else
    pcr_reason=$(probe_failure_reason "$pcr_out")
  fi
  rm -f "$CHROOT_ROOT_READY" "$pcr_out" 2>/dev/null
  printf '%s\n' "$pcr_reason" > "$PROBE_ROOT_REASON" 2>/dev/null
  chmod 0600 "$PROBE_ROOT_REASON" 2>/dev/null
  if [ "$PROBE_ROOT_FAIL_LOGGED" != 1 ]; then
    PROBE_ROOT_FAIL_LOGGED=1
    log_msg "chroot root probe failed: $pcr_reason"
  fi
  return 1
}

probe_fail_both() {
  pfb_reason=$1
  rm -f "$CHROOT_READY" "$CHROOT_ROOT_READY" 2>/dev/null
  printf '%s\n' "$pfb_reason" > "$PROBE_APP_REASON" 2>/dev/null
  printf '%s\n' "$pfb_reason" > "$PROBE_ROOT_REASON" 2>/dev/null
  chmod 0600 "$PROBE_APP_REASON" "$PROBE_ROOT_REASON" 2>/dev/null
  if [ "$PROBE_APP_FAIL_LOGGED" != 1 ] || [ "$PROBE_ROOT_FAIL_LOGGED" != 1 ]; then
    PROBE_APP_FAIL_LOGGED=1
    PROBE_ROOT_FAIL_LOGGED=1
    log_msg "chroot probe failed: $pfb_reason"
  fi
}

probe_chroot() {
  if ! probe_chroot_prepare; then
    probe_fail_both "chroot layout preparation failed; see $STATEDIR/chroot-probe.log"
    return 1
  fi
  probe_chroot_app
  probe_chroot_root
  return 0
}

maintain_chroot_ready() {
  mcr_need_app=0
  mcr_need_root=0
  chroot_marker_ok "$CHROOT_READY" || mcr_need_app=1
  chroot_marker_ok "$CHROOT_ROOT_READY" || mcr_need_root=1
  if [ "$mcr_need_app" = 0 ] && [ "$mcr_need_root" = 0 ]; then
    install_accel_shims
    return 0
  fi
  if ! probe_chroot_prepare; then
    probe_fail_both "chroot layout preparation failed; see $STATEDIR/chroot-probe.log"
    return 1
  fi
  [ "$mcr_need_app" = 1 ] && probe_chroot_app
  [ "$mcr_need_root" = 1 ] && probe_chroot_root
  return 0
}

confirm_overlay_boot() {
  [ -f "$STATEDIR/overlay/pending" ] || return 0
  [ "$(getprop sys.boot_completed 2>/dev/null)" = "1" ] || return 0
  rm -f "$STATEDIR/overlay/pending" "$STATEDIR/overlay/pending.timeout"
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" \
    "boot confirmed (late); overlays kept" >> "$STATEDIR/overlay/boot.log" 2>/dev/null
  return 0
}

cleanup_chroot_owner() {
  cco_job=$1
  cco_marker="$cco_job/owner-marker"
  [ -f "$cco_marker" ] || return 0
  cco_mode=$(cat "$cco_job/mode" 2>/dev/null)
  [ -n "$ROOTFS_CONTEXT" ] || detect_rootfs_context
  cco_rc=0
  if [ "$cco_mode" = "root" ] && [ -n "$ROOTFS_CONTEXT" ]; then
    # One traversal restores both ownership and SELinux context for root jobs.
    /system/bin/find "$ROOTFS" -xdev -newercm "$cco_marker" \
      -exec /system/bin/chown -h "$APP_UID:$APP_GID" {} + \
      -exec /system/bin/chcon -h "$ROOTFS_CONTEXT" {} + \
      >>"$cco_job/stderr" 2>&1 || cco_rc=$?
  elif [ "$cco_mode" = "root" ]; then
    /system/bin/find "$ROOTFS" -xdev -newercm "$cco_marker" \
      -exec /system/bin/chown -h "$APP_UID:$APP_GID" {} + \
      >>"$cco_job/stderr" 2>&1 || cco_rc=$?
  elif [ -n "$ROOTFS_CONTEXT" ]; then
    /system/bin/find "$ROOTFS" -xdev -newercm "$cco_marker" \
      -exec /system/bin/chcon -h "$ROOTFS_CONTEXT" {} + \
      >>"$cco_job/stderr" 2>&1 || cco_rc=$?
  fi
  rm -f "$cco_marker" 2>/dev/null
  if [ "$cco_rc" -ne 0 ]; then
    printf '%s\n' "dsh-chroot: warning: 恢复文件归属或安全上下文失败" >> "$cco_job/stderr"
  fi
  return 0
}

cleanup_chroot_tmp() {
  cct_id=${1##*/}
  case "$cct_id" in
    ''|*[!A-Za-z0-9._-]*) return 0 ;;
  esac
  rm -f "$ROOTFS/tmp/.dsh-chroot-$cct_id.sh" "$ROOTFS/tmp/.dsh-chroot-$cct_id.env" 2>/dev/null
  return 0
}

move_to_done() {
  mv_done_src=$1
  mv_done_id=${mv_done_src##*/}
  if [ -d "$DONE/$mv_done_id" ]; then
    log_msg "duplicate done id $mv_done_id; discarding stale job"
    audit_job "$mv_done_src" 126 "not_executed" "duplicate_job" 0 0 0 0 1
    rm -rf "$mv_done_src" 2>/dev/null
    return 1
  fi
  mv "$mv_done_src" "$DONE/$mv_done_id" 2>/dev/null
}

recover_stale() {
  for queue_dir in "$QUEUE_ROOT" "$QUEUE_CHROOT"; do
    for job in "$queue_dir"/*; do
      [ -d "$job" ] || continue
      [ -L "$job" ] && continue
      id=${job##*/}
      case "$id" in
        ''|*[!A-Za-z0-9._-]*) rm -rf "$job"; continue ;;
      esac
      printf '%s\n' "126" > "$job/rc"
      printf '%s\n' "dsh-root: worker restarted before execution; job was not run" >> "$job/stderr"
      audit_job "$job" 126 "not_executed" "worker_restart_queued" 0 0 0 1 1
      append_error_log "worker_restart_queued" "$job" "126"
      move_to_done "$job"
    done
  done

  for job in "$RUNNING"/*; do
    [ -d "$job" ] || continue
    [ -L "$job" ] && continue
    id=${job##*/}
    pgid=$(cat "$job/pgid" 2>/dev/null)
    case "$pgid" in
      ''|*[!0-9]*) ;;
      *)
        if kill -0 -- "-$pgid" 2>/dev/null; then
          kill -TERM -- "-$pgid" 2>/dev/null
          sleep 0.2
          kill -KILL -- "-$pgid" 2>/dev/null
        fi
        ;;
    esac
    if [ "$(head -n 1 "$job/kind" 2>/dev/null)" = "chroot" ]; then
      cleanup_chroot_tmp "$job"
      cleanup_chroot_owner "$job"
    fi
    printf '%s\n' "125" > "$job/rc"
    printf '%s\n' "dsh-root: worker restarted while this job was running; state is unknown" >> "$job/stderr"
    audit_job "$job" 125 "unknown" "worker_restart_running" 0 0 0 1 0
    append_error_log "worker_restart_running" "$job" "125"
    move_to_done "$job"
  done
}

clean_done_jobs() {
  [ -f "$DONE_CLEAN" ] || return 0
  DSH_ROOT_STATEDIR="$STATEDIR" /system/bin/sh "$DONE_CLEAN" --clean "$CHAN" >/dev/null 2>&1
}

finish_bad_job() {
  bad_job=$1
  bad_rc=$2
  bad_msg=$3
  bad_status=${4:-invalid}
  bad_reason=${5:-invalid_job}
  printf '%s\n' "$bad_rc" > "$bad_job/rc"
  printf '%s\n' "$bad_msg" >> "$bad_job/stderr"
  audit_job "$bad_job" "$bad_rc" "$bad_status" "$bad_reason" 0 0 0 0 0
  append_error_log "invalid_job" "$bad_job" "$bad_rc"
  mv "$bad_job" "$DONE/${bad_job##*/}" 2>/dev/null || rm -rf "$bad_job"
}

wait_group_gone() {
  wg_pgid=$1
  wg_i=0
  while kill -0 -- "-$wg_pgid" 2>/dev/null && [ "$wg_i" -lt 30 ]; do
    sleep 0.1
    wg_i=$((wg_i + 1))
  done
}

terminate_group() {
  tg_pgid=$1
  [ -n "$tg_pgid" ] || return 0
  kill -TERM -- "-$tg_pgid" 2>/dev/null
  tg_i=0
  while kill -0 -- "-$tg_pgid" 2>/dev/null && [ "$tg_i" -lt 20 ]; do
    sleep 0.1
    tg_i=$((tg_i + 1))
  done
  if kill -0 -- "-$tg_pgid" 2>/dev/null; then
    kill -KILL -- "-$tg_pgid" 2>/dev/null
    wait_group_gone "$tg_pgid"
  fi
}

output_limit_exceeded() {
  ole_job=$1
  for ole_file in "$ole_job/stdout" "$ole_job/stderr"; do
    [ -f "$ole_file" ] || continue
    ole_size=$(stat -c %s "$ole_file" 2>/dev/null)
    case "$ole_size" in
      ''|*[!0-9]*) continue ;;
    esac
    [ "$ole_size" -gt "$MAX_OUTPUT_BYTES" ] && return 0
  done
  return 1
}

trim_output_file() {
  tof_file=$1
  [ -f "$tof_file" ] || return 0
  tof_size=$(stat -c %s "$tof_file" 2>/dev/null)
  case "$tof_size" in
    ''|*[!0-9]*) return 0 ;;
  esac
  if [ "$tof_size" -gt "$MAX_OUTPUT_BYTES" ]; then
    head -c "$MAX_OUTPUT_BYTES" "$tof_file" > "$tof_file.cut" 2>/dev/null &&
      mv -f "$tof_file.cut" "$tof_file" 2>/dev/null ||
      rm -f "$tof_file.cut" 2>/dev/null
  fi
}

run_job() {
  jobdir=$1
  id=${jobdir##*/}
  deadline=$(cat "$jobdir/deadline" 2>/dev/null)
  job_timeout=$(cat "$jobdir/timeout" 2>/dev/null)
  now=$(date +%s)

  case "$deadline" in
    ''|*[!0-9]*)
      if [ -z "$job_timeout" ]; then
        finish_bad_job "$jobdir" 2 "dsh-root: invalid job deadline"
        return
      fi
      case "$job_timeout" in
        ''|*[!0-9]*)
          finish_bad_job "$jobdir" 2 "dsh-root: invalid job timeout"
          return
          ;;
      esac
      if [ "$job_timeout" -lt 1 ] || [ "$job_timeout" -gt 86400 ]; then
        finish_bad_job "$jobdir" 2 "dsh-root: job timeout out of range"
        return
      fi
      # dsh-root / dsh-apply use timeout-from-start, so waiting behind a long
      # chroot job does not consume the root command's own execution timeout.
      deadline=$((now + job_timeout))
      ;;
  esac

  if [ "$deadline" -le "$now" ]; then
    printf '%s\n' "124" > "$jobdir/rc"
    printf '%s\n' "dsh-root: deadline passed while queued; job was not executed" >> "$jobdir/stderr"
    audit_job "$jobdir" 124 "not_executed" "expired_before_start" 0 0 0 0 1
    append_error_log "expired_before_start" "$jobdir" "124"
    move_to_done "$jobdir"
    return
  fi
  remaining=$((deadline - now))

  kind=$(cat "$jobdir/kind" 2>/dev/null)
  chroot_mode=""
  chroot_cwd=""
  case "$kind" in
    shell)
      if [ ! -f "$jobdir/script" ]; then
        finish_bad_job "$jobdir" 2 "dsh-root: missing script"
        return
      fi
      ;;
    txn)
      if [ ! -f "$jobdir/op" ] || [ ! -f "$TXN_BIN" ]; then
        finish_bad_job "$jobdir" 2 "dsh-root: missing transaction helper or op"
        return
      fi
      ;;
    chroot)
      if [ ! -f "$jobdir/script" ]; then
        finish_bad_job "$jobdir" 2 "dsh-chroot: missing script"
        return
      fi
      chroot_mode=$(cat "$jobdir/mode" 2>/dev/null)
      case "$chroot_mode" in
        app|root) ;;
        *)
          finish_bad_job "$jobdir" 2 "dsh-chroot: invalid mode"
          return
          ;;
      esac
      chroot_cwd=$(cat "$jobdir/cwd" 2>/dev/null)
      case "$chroot_cwd" in
        /*) ;;
        *)
          finish_bad_job "$jobdir" 2 "dsh-chroot: cwd must be absolute"
          return
          ;;
      esac
      case "$chroot_cwd" in
        *"$NL"*)
          finish_bad_job "$jobdir" 2 "dsh-chroot: cwd must not contain a newline"
          return
          ;;
      esac
      if [ "$chroot_mode" = "root" ] && ! chroot_marker_ok "$CHROOT_ROOT_READY"; then
        finish_bad_job "$jobdir" 126 \
          "dsh-chroot: root 模式探活未通过，拒绝执行 root chroot 任务（查看模块 WebUI 或 /data/adb/dsh-ksu-bridge/chroot-probe.log）" \
          failed root_not_ready
        return
      fi
      ;;
    *)
      finish_bad_job "$jobdir" 2 "dsh-root: invalid job kind"
      return
      ;;
  esac

  if [ "$kind" = "chroot" ]; then
    fix_rootfs_fake_links
    : > "$jobdir/owner-marker" || {
      finish_bad_job "$jobdir" 2 "dsh-chroot: cannot create ownership marker"
      return
    }
    if ! touch -d "@$((now - 1))" "$jobdir/owner-marker" 2>/dev/null; then
      sleep 1
    fi
  fi

  export PATH=/data/adb/ksu/bin:/system/bin:/system/xbin:/vendor/bin
  export HOME=/data/local/tmp
  export TMPDIR=/data/local/tmp
  export LANG=C
  export LC_ALL=C
  export DSH_JOB_DIR="$jobdir"
  umask 022
  cd / 2>/dev/null

  log_msg "start job=$id kind=$kind remaining=${remaining}s"
  job_start=$now
  printf '%s\n' "$now" > "$jobdir/started"

  (
    # Lock descriptors are owned by the flock parents. Do not let a job shell
    # keep the worker or supervisor lock alive after the worker is killed.
    close_lock_fds all
    ulimit -f "$JOB_FILE_LIMIT_KB" 2>/dev/null
    if [ "$kind" = "txn" ]; then
      exec /system/bin/setsid /system/bin/sh "$TXN_BIN" "$jobdir"
    elif [ "$kind" = "chroot" ]; then
      exec /system/bin/setsid /system/bin/sh "$MODDIR/chroot-run.sh" \
        "$jobdir" "$ROOTFS" "$APP_UID" "$APP_GID" "$APP_GROUPS"
    else
      exec /system/bin/setsid /system/bin/sh "$jobdir/script"
    fi
  ) >"$jobdir/stdout" 2>"$jobdir/stderr" </dev/null &
  CURRENT_PGID=$!
  printf '%s\n' "$CURRENT_PGID" > "$jobdir/pgid"

  timed_out=0
  output_limited=0
  output_truncated=0
  cancelled=0
  monitor_tick=0
  while kill -0 "$CURRENT_PGID" 2>/dev/null; do
    if [ -f "$jobdir/cancel" ]; then
      cancelled=1
      rm -f "$jobdir/cancel" 2>/dev/null
      break
    fi
    if [ $((monitor_tick % 2)) -eq 0 ]; then
      if [ "$(date +%s)" -ge "$deadline" ]; then
        timed_out=1
        break
      fi
      if output_limit_exceeded "$jobdir"; then
        output_limited=1
        break
      fi
    fi
    monitor_tick=$((monitor_tick + 1))
    sleep 0.05
  done

  if [ "$timed_out" = "1" ] || [ "$output_limited" = "1" ] || [ "$cancelled" = "1" ]; then
    terminate_group "$CURRENT_PGID"
  fi

  wait "$CURRENT_PGID"
  rc=$?
  pgid=$CURRENT_PGID
  CURRENT_PGID=""

  if kill -0 -- "-$pgid" 2>/dev/null; then
    terminate_group "$pgid"
    printf '%s\n' "dsh-root: terminated leftover processes in the job group" >> "$jobdir/stderr"
  fi

  if [ "$timed_out" = "1" ]; then
    rc=124
    printf '%s\n' "dsh-root: job timed out after $((deadline - job_start))s" >> "$jobdir/stderr"
  elif [ "$cancelled" = "1" ]; then
    rc=143
    printf '%s\n' "dsh-root: job cancelled by request" >> "$jobdir/stderr"
  fi
  if [ "$output_limited" = "1" ]; then
    rc=125
    trim_output_file "$jobdir/stdout"
    trim_output_file "$jobdir/stderr"
    printf '%s\n' "dsh-root: output exceeded ${MAX_OUTPUT_BYTES} bytes; job group terminated" >> "$jobdir/stderr"
  elif output_limit_exceeded "$jobdir"; then
    output_truncated=1
    trim_output_file "$jobdir/stdout"
    trim_output_file "$jobdir/stderr"
    printf '%s\n' "dsh-root: output exceeded ${MAX_OUTPUT_BYTES} bytes; output truncated, exit status preserved" >> "$jobdir/stderr"
  else
    output_truncated=0
  fi

  if [ "$kind" = "chroot" ]; then
    cleanup_chroot_tmp "$jobdir"
    cleanup_chroot_owner "$jobdir"
  fi

  printf '%s\n' "$(date +%s)" > "$jobdir/ended"
  printf '%s\n' "$rc" > "$jobdir/rc"
  audit_status=ok
  audit_reason=""
  if [ "$timed_out" = "1" ]; then
    audit_status=failed
    audit_reason=timeout
  elif [ "$output_limited" = "1" ]; then
    audit_status=failed
    audit_reason=output_limit
  elif [ "$cancelled" = "1" ]; then
    audit_status=failed
    audit_reason=cancelled
  elif [ "$rc" -ne 0 ]; then
    audit_status=failed
    audit_reason=exit
  elif [ "$output_truncated" = "1" ]; then
    audit_reason=output_truncated
  fi
  audit_job "$jobdir" "$rc" "$audit_status" "$audit_reason" \
    "$timed_out" "$output_limited" "$output_truncated" 0 0
  log_msg "end job=$id rc=$rc"
  if [ "$rc" -ne 0 ] || [ "$output_limited" = "1" ] || [ "$output_truncated" = "1" ]; then
    if [ "$timed_out" = "1" ]; then
      log_reason=timeout
    elif [ "$output_limited" = "1" ]; then
      log_reason=output_limit
    elif [ "$cancelled" = "1" ]; then
      log_reason=cancelled
    elif [ "$output_truncated" = "1" ]; then
      log_reason=output_truncated
    else
      log_reason=failed
    fi
    append_error_log "$log_reason" "$jobdir" "$rc"
  fi
  move_to_done "$jobdir"
}

close_lock_fds supervisor
setup_channel
install_clients 1
install_prompt_plugin 1
remove_agents_note
refresh_accel_channel
install_chroot_layout
probe_chroot
recover_stale
clean_done_jobs
log_msg "worker ready uid=$(id -u) channel=$CHAN"
confirm_overlay_boot

loop_count=0
jobs_since_done_clean=0
while true; do
  if [ ! -d "$CHAN" ]; then
    setup_channel
  fi
  loop_count=$((loop_count + 1))
  if [ $((loop_count % 50)) -eq 0 ]; then
    install_clients 0
    install_prompt_plugin 0
    remove_agents_note
    refresh_accel_channel
    if [ -z "$APP_GROUPS" ]; then
      detect_app_groups
    fi
    confirm_overlay_boot
    rotate_worker_log
    maintain_chroot_ready
  fi
  if [ $((loop_count % 300)) -eq 0 ]; then
    clean_done_jobs
  fi

  # Single worker, no concurrency: privileged jobs (root shell and txn) are
  # checked first. Only when that queue is empty is the next chroot job taken.
  next_job=""
  for queue_dir in "$QUEUE_ROOT" "$QUEUE_CHROOT"; do
    for job in "$queue_dir"/*; do
      [ -d "$job" ] || continue
      [ -L "$job" ] && continue
      id=${job##*/}
      case "$id" in
        ''|*[!A-Za-z0-9._-]*)
          log_msg "discarding invalid job id"
          rm -rf "$job" 2>/dev/null
          continue
          ;;
      esac
      next_job=$job
      break
    done
    [ -n "$next_job" ] && break
  done

  if [ -z "$next_job" ]; then
    sleep 0.1
    continue
  fi

  id=${next_job##*/}
  if [ -d "$DONE/$id" ]; then
    log_msg "discarding duplicate job=$id"
    audit_job "$next_job" 126 "not_executed" "duplicate_job" 0 0 0 0 1
    rm -rf "$next_job" 2>/dev/null
    continue
  fi

  mv "$next_job" "$RUNNING/$id" 2>/dev/null || continue
  run_job "$RUNNING/$id"
  jobs_since_done_clean=$((jobs_since_done_clean + 1))
  if [ "$jobs_since_done_clean" -ge 20 ]; then
    jobs_since_done_clean=0
    clean_done_jobs
  fi
done
