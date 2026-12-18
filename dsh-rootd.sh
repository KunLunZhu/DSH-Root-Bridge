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
ACCEL_MARKER="$CHAN/accel"
TXN_BIN="$MODDIR/bin/dsh-txn"
DONE_CLEAN="$MODDIR/bin/dsh-done-clean"
LOG="$STATEDIR/worker.log"
CURRENT_PGID=""
APP_GID=""
APP_GROUPS=""
ROOTFS_CONTEXT=""
NL='
'
JOB_FILE_LIMIT_KB=${DSH_ROOT_FILE_LIMIT_KB:-524288}
MAX_OUTPUT_BYTES=${DSH_ROOT_MAX_OUTPUT_BYTES:-8388608}
ERROR_LOG_LIMIT_BYTES=${DSH_ROOT_ERROR_LOG_BYTES:-262144}

mkdir -p "$STATEDIR" 2>/dev/null
chmod 0700 "$STATEDIR" 2>/dev/null
exec >> "$LOG" 2>&1

log_msg() {
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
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
     ! grep -F -q 'dsh-root-bridge:v3.8.5:prompt' "$ppp_file" 2>/dev/null; then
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

probe_chroot() {
  [ -d "$ROOTFS" ] || return 1
  [ -f "$MODDIR/chroot-run.sh" ] || return 1
  install_chroot_layout || return 1
  fix_rootfs_fake_links
  if /system/bin/sh "$MODDIR/chroot-run.sh" --probe "$ROOTFS" "$APP_UID" "$APP_GID" "$APP_GROUPS" \
      >"$STATEDIR/chroot-probe.log" 2>&1; then
    pc_tmp="$CHAN/.chroot-ready.$$"
    if printf '1\n' > "$pc_tmp" 2>/dev/null &&
       chmod 0644 "$pc_tmp" 2>/dev/null &&
       mv -f "$pc_tmp" "$CHROOT_READY" 2>/dev/null; then
      PROBE_FAIL_LOGGED=0
      log_msg "chroot ready uid=$APP_UID groups=$APP_GROUPS"
      install_accel_shims
      return 0
    fi
    rm -f "$pc_tmp" 2>/dev/null
  fi
  rm -f "$CHROOT_READY" 2>/dev/null
  if [ "${PROBE_FAIL_LOGGED:-0}" != 1 ]; then
    PROBE_FAIL_LOGGED=1
    log_msg "chroot probe failed; see $STATEDIR/chroot-probe.log"
  fi
  return 1
}

cleanup_chroot_owner() {
  cco_job=$1
  cco_marker="$cco_job/owner-marker"
  [ -f "$cco_marker" ] || return 0
  cco_mode=$(cat "$cco_job/mode" 2>/dev/null)
  [ -n "$ROOTFS_CONTEXT" ] || detect_rootfs_context
  cco_rc=0
  if [ "$cco_mode" = "root" ]; then
    /system/bin/find "$ROOTFS" -xdev -newercm "$cco_marker" \
      -exec /system/bin/chown -h "$APP_UID:$APP_GID" {} + \
      >>"$cco_job/stderr" 2>&1 || cco_rc=$?
  fi
  if [ -n "$ROOTFS_CONTEXT" ]; then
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
  printf '%s\n' "$bad_rc" > "$bad_job/rc"
  printf '%s\n' "$bad_msg" >> "$bad_job/stderr"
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
  while kill -0 "$CURRENT_PGID" 2>/dev/null; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      timed_out=1
      break
    fi
    if output_limit_exceeded "$jobdir"; then
      output_limited=1
      break
    fi
    sleep 0.1
  done

  if [ "$timed_out" = "1" ] || [ "$output_limited" = "1" ]; then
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
  log_msg "end job=$id rc=$rc"
  if [ "$rc" -ne 0 ] || [ "$output_limited" = "1" ] || [ "$output_truncated" = "1" ]; then
    if [ "$timed_out" = "1" ]; then
      log_reason=timeout
    elif [ "$output_limited" = "1" ]; then
      log_reason=output_limit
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
    if [ ! -f "$CHROOT_READY" ]; then
      install_chroot_layout
      probe_chroot
    else
      install_accel_shims
    fi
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
    sleep 0.2
    continue
  fi

  id=${next_job##*/}
  if [ -d "$DONE/$id" ]; then
    log_msg "discarding duplicate job=$id"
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
