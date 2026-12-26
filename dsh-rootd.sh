#!/system/bin/sh
# Single-worker root command daemon for DSH Go.
# Job dirs live under the app-private channel; one job is processed at a time.
# DESIGN RED LINE: never start a second worker or execute root/chroot/txn jobs
# concurrently. queue/ and queue-chroot/ only set priority. See DEVELOPMENT.md.

PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin
# Job stdout/stderr files must stay readable by the App UID; worker state files
# are tightened explicitly. Do not inherit a stricter umask from the supervisor.
umask 022
STATEDIR=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
if [ -n "${DSH_ROOT_MODDIR:-}" ]; then
  MODDIR=$DSH_ROOT_MODDIR
else
  case "$0" in
    */*) MODDIR=${0%/*} ;;
    *) MODDIR=/data/adb/modules/dsh-ksu-bridge ;;
  esac
fi
CHAN_NAME=${DSH_ROOT_CHANNEL_NAME:-.dsh-root.v3}
ACCEL_STAMP="$STATEDIR/accel-install.stamp"
MAINT_STAMP="$STATEDIR/maintenance.stamp"
WORKER_STATE="$STATEDIR/worker.state"
WORKER_MAINT_MARK="$STATEDIR/worker.maint"
SECURITY_STATE="$STATEDIR/security.state"
WAKE_FIFO="$STATEDIR/worker.wake"
WAKE_PIDFILE="$STATEDIR/worker.wake.pid"
TICK_FIFO="$STATEDIR/worker.tick"
WAKE_HELPER_PID=""
WAKE_MODE=poll
WAKE_INOTIFYD=${DSH_ROOT_INOTIFYD:-/system/bin/inotifyd}
WAKE_SETSID=${DSH_ROOT_SETSID:-/system/bin/setsid}
WAKE_SH=${DSH_ROOT_WAKE_SH:-/system/bin/sh}
MAINT_INTERVAL=${DSH_ROOT_MAINT_INTERVAL:-60}
case "$MAINT_INTERVAL" in
  ''|*[!0-9]*) MAINT_INTERVAL=60 ;;
  *)
    if [ "$MAINT_INTERVAL" -lt 5 ] || [ "$MAINT_INTERVAL" -gt 3600 ]; then
      MAINT_INTERVAL=60
    fi
    ;;
esac
TXN_BIN="$MODDIR/bin/dsh-txn"
DONE_CLEAN="$MODDIR/bin/dsh-done-clean"
LOG="$STATEDIR/worker.log"
WORKER_LOG_CFG="$STATEDIR/config/worker-log-kb"
AUDIT_LOG="$STATEDIR/audit.log"
AUDIT_CHAIN="$STATEDIR/audit.chain"
PROBE_APP_REASON="$STATEDIR/chroot-probe-app.reason"
PROBE_ROOT_REASON="$STATEDIR/chroot-probe-root.reason"
CURRENT_PGID=""
APP_GID=""
APP_GROUPS=""
APP_PID=""
APP_CONTEXT=""
APP_GROUPS_NEXT_CHECK=0
ROOTFS_CONTEXT=""
NL='
'
JOB_FILE_LIMIT_KB=${DSH_ROOT_FILE_LIMIT_KB:-524288}
case "$JOB_FILE_LIMIT_KB" in ''|*[!0-9]*) JOB_FILE_LIMIT_KB=524288 ;; esac
if [ "$JOB_FILE_LIMIT_KB" -lt 1024 ] || [ "$JOB_FILE_LIMIT_KB" -gt 16777216 ]; then
  JOB_FILE_LIMIT_KB=524288
fi
MAX_OUTPUT_BYTES=${DSH_ROOT_MAX_OUTPUT_BYTES:-8388608}
ERROR_LOG_LIMIT_BYTES=${DSH_ROOT_ERROR_LOG_BYTES:-262144}
JOB_SCRIPT_MAX_BYTES=${DSH_ROOT_SCRIPT_MAX_BYTES:-1048576}
JOB_ENV_MAX_BYTES=${DSH_ROOT_ENV_MAX_BYTES:-1048576}
JOB_META_MAX_BYTES=${DSH_ROOT_META_MAX_BYTES:-65536}
JOB_PAYLOAD_MAX_BYTES=${DSH_ROOT_PAYLOAD_MAX_BYTES:-134217728}
case "$JOB_SCRIPT_MAX_BYTES" in ''|*[!0-9]*) JOB_SCRIPT_MAX_BYTES=1048576 ;; esac
case "$JOB_ENV_MAX_BYTES" in ''|*[!0-9]*) JOB_ENV_MAX_BYTES=1048576 ;; esac
case "$JOB_META_MAX_BYTES" in ''|*[!0-9]*) JOB_META_MAX_BYTES=65536 ;; esac
case "$JOB_PAYLOAD_MAX_BYTES" in ''|*[!0-9]*) JOB_PAYLOAD_MAX_BYTES=134217728 ;; esac
PROBE_APP_FAIL_LOGGED=0
PROBE_ROOT_FAIL_LOGGED=0

if [ -r "$MODDIR/bin/dsh-audit" ]; then
  . "$MODDIR/bin/dsh-audit"
else
  audit_job() {
    return 0
  }
fi

# Sourceable worker libraries; the entry script remains the only process that
# starts and owns the single worker.
for wl_lib in paths worker-core worker-sync worker-job; do
  if [ ! -r "$MODDIR/lib/$wl_lib.sh" ]; then
    echo "dsh-rootd: missing library: $MODDIR/lib/$wl_lib.sh" >&2
    exit 1
  fi
  . "$MODDIR/lib/$wl_lib.sh" || exit 1
done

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
harden_state_permissions

trap cleanup_on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

open_monitor_tick
close_lock_fds supervisor

# Resolve DSH Go app data and busybox paths. The package name is not hardcoded:
# a unique /data/user/0/*/files/runtime candidate is used automatically, and
# config/app-package, config/app-data-dir, config/dev-view-dir and
# config/rootfs-dir override detection when needed. The channel lives under
# the Ubuntu rootfs so it works with both tawcroot/Direct and classic proot.
paths_wait_logged=0
while ! dsh_runtime_paths; do
  if [ "$paths_wait_logged" -eq 0 ]; then
    log_msg "waiting for DSH Go app data: ${DSH_APP_DATA_ERROR:-configure config/app-package or config/app-data-dir}"
    paths_wait_logged=1
  fi
  sleep 2
done
ROOTFS=$DSH_ROOTFS
CHAN="$ROOTFS/root/$CHAN_NAME"
LEGACY_CHAN=""
if [ -n "$DSH_APPDIR" ] && [ "$DSH_APPDIR/$CHAN_NAME" != "$CHAN" ]; then
  LEGACY_CHAN="$DSH_APPDIR/$CHAN_NAME"
fi
QUEUE_ROOT="$CHAN/queue"
QUEUE_CHROOT="$CHAN/queue-chroot"
RUNNING="$CHAN/running"
DONE="$CHAN/done"
CHROOT_READY="$CHAN/chroot-ready"
CHROOT_ROOT_READY="$CHAN/chroot-root-ready"
ACCEL_MARKER="$CHAN/accel"
BB=$(dsh_busybox_path 2>/dev/null) || BB=""
if [ -z "$BB" ]; then
  log_msg "busybox not found; chroot helpers may be unavailable (set $STATEDIR/config/busybox)"
else
  dsh_state_link "$STATEDIR/busybox" "$BB"
fi

setup_channel
install_clients 1
install_prompt_plugin 1
remove_agents_note
refresh_accel_channel
install_chroot_layout
probe_chroot
security_self_check
[ -f "$CHROOT_READY" ] && write_maintenance_stamp
recover_stale
if [ -f "$TXN_BIN" ]; then
  reconcile_out=$(DSH_ROOT_STATEDIR="$STATEDIR" /system/bin/sh "$TXN_BIN" --reconcile 2>&1)
  if [ -n "$reconcile_out" ]; then
    printf '%s\n' "$reconcile_out" | while IFS= read -r reconcile_line; do
      [ -n "$reconcile_line" ] && log_msg "$reconcile_line"
    done
  fi
fi
audit_pending_jobs
retry_chroot_owner_cleanup
clean_done_jobs
log_msg "worker ready uid=$(id -u) channel=$CHAN"
confirm_overlay_boot

start_wake_helpers
: > "$WORKER_MAINT_MARK" 2>/dev/null
last_maint=$SECONDS
log_msg "worker wake mode=$WAKE_MODE interval=${MAINT_INTERVAL}s"
jobs_since_done_clean=0
while true; do
  if ! channel_layout_ok; then
    log_msg "channel layout missing; repairing"
    setup_channel
    start_wake_helpers
  fi
  if [ "$WAKE_MODE" = event ] && ! wake_helper_alive; then
    start_wake_helpers
    last_maint=$SECONDS
  fi
  if [ $((SECONDS - last_maint)) -ge "$MAINT_INTERVAL" ]; then
    run_worker_maintenance
    last_maint=$SECONDS
  fi

  # Single worker, no concurrency: privileged jobs (root shell and txn) are
  # checked first. Only when that queue is empty is the next chroot job taken.
  PICKED_JOB=""
  pick_next_job
  next_job=$PICKED_JOB

  if [ -z "$next_job" ]; then
    if [ "$WAKE_MODE" = event ]; then
      # Wake on queue changes (inotifyd helper) or at the maintenance timeout.
      IFS= read -r -t "$MAINT_INTERVAL" wake_line <&3 2>/dev/null || true
    else
      sleep 1
    fi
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
