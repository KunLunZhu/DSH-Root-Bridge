# shellcheck shell=sh
# worker-core.sh — logging, lock-fd plumbing and event-driven wake helpers.
# Sourced by dsh-rootd.sh. Defines functions only; never starts a worker.
# DESIGN RED LINE: single worker; see DEVELOPMENT.md.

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

load_job_file_limit_kb() {
  jfl_kb=${JOB_FILE_LIMIT_KB:-524288}
  if [ -r "$STATEDIR/config/file-limit-kb" ]; then
    jfl_raw=""
    IFS= read -r jfl_raw < "$STATEDIR/config/file-limit-kb" 2>/dev/null || true
    case "$jfl_raw" in
      ''|*[!0-9]*) ;;
      *)
        if [ "$jfl_raw" -ge 1024 ] && [ "$jfl_raw" -le 16777216 ]; then
          jfl_kb=$jfl_raw
        fi
        ;;
    esac
  fi
  printf '%s\n' "$jfl_kb"
}

log_msg() {
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

harden_state_permissions() {
  for hsp_dir in "$STATEDIR" "$STATEDIR/config" "$STATEDIR/overlay" \
      "$STATEDIR/backups" "$STATEDIR/transactions" \
      "$STATEDIR/chroot-owner-pending"; do
    [ -d "$hsp_dir" ] && chmod 0700 "$hsp_dir" 2>/dev/null
  done
  for hsp_file in "$STATEDIR"/*; do
    [ -f "$hsp_file" ] && [ ! -L "$hsp_file" ] && chmod 0600 "$hsp_file" 2>/dev/null
  done
  return 0
}

# A FIFO opened read/write lets the job monitor wait with the shell builtin
# read -t instead of forking /system/bin/sleep every 50ms. It is opened once by
# the worker and inherited only by the monitor; job and wake-helper children
# close fd 4 explicitly.
open_monitor_tick() {
  MONITOR_TICK_FD=0
  mtf_fifo=${TICK_FIFO:-$STATEDIR/worker.tick}
  rm -f "$mtf_fifo" 2>/dev/null
  if mkfifo "$mtf_fifo" 2>/dev/null &&
     chmod 0600 "$mtf_fifo" 2>/dev/null &&
     exec 4<> "$mtf_fifo" 2>/dev/null; then
    MONITOR_TICK_FD=1
  else
    rm -f "$mtf_fifo" 2>/dev/null
  fi
  return 0
}

monitor_sleep() {
  ms_seconds=${1:-0.05}
  if [ "${MONITOR_TICK_FD:-0}" = 1 ]; then
    read -r -t "$ms_seconds" ms_tick <&4 2>/dev/null || true
  else
    sleep "$ms_seconds"
  fi
  return 0
}

rotate_worker_log() {
  [ -f "$LOG" ] || return 0
  load_worker_log_limit
  rwl_size=$(stat -c %s "$LOG" 2>/dev/null)
  case "$rwl_size" in ''|*[!0-9]*) rwl_size=0 ;; esac
  [ "$rwl_size" -ge "$WORKER_LOG_MAX_BYTES" ] || return 0
  mv -f "$LOG" "$LOG.1" 2>/dev/null || return 0
  exec >> "$LOG" 2>&1
  chmod 0600 "$LOG" 2>/dev/null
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
  stop_wake_helpers 2>/dev/null
  { exec 4>&-; } 2>/dev/null
  [ -n "${TICK_FIFO:-}" ] && rm -f "$TICK_FIFO" 2>/dev/null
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

wake_pid_is_helper() {
  wph_pid=$1
  case "$wph_pid" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ -r "/proc/$wph_pid/cmdline" ] || return 1
  tr '\0' ' ' < "/proc/$wph_pid/cmdline" 2>/dev/null | grep -F -q 'dsh-wake-helper'
}

stop_wake_helpers() {
  swh_pid=""
  if [ -f "$WAKE_PIDFILE" ]; then
    swh_pid=$(cat "$WAKE_PIDFILE" 2>/dev/null)
  fi
  if wake_pid_is_helper "$swh_pid"; then
    kill -TERM -- "-$swh_pid" 2>/dev/null || kill -TERM "$swh_pid" 2>/dev/null
  fi
  rm -f "$WAKE_PIDFILE" 2>/dev/null
  if [ -n "$WAKE_HELPER_PID" ] && [ "$WAKE_HELPER_PID" != "$swh_pid" ] && \
     wake_pid_is_helper "$WAKE_HELPER_PID"; then
    kill -TERM -- "-$WAKE_HELPER_PID" 2>/dev/null || kill -TERM "$WAKE_HELPER_PID" 2>/dev/null
  fi
  WAKE_HELPER_PID=""
  WAKE_MODE=poll
  { exec 3>&-; } 2>/dev/null
  rm -f "$WAKE_FIFO" 2>/dev/null
  return 0
}

start_wake_helpers() {
  stop_wake_helpers
  WAKE_MODE=poll
  [ -x "$WAKE_INOTIFYD" ] || return 0
  [ -x "$WAKE_SETSID" ] || return 0
  mkdir -p "$STATEDIR" 2>/dev/null
  rm -f "$WAKE_FIFO" 2>/dev/null
  mkfifo "$WAKE_FIFO" 2>/dev/null || return 0
  chmod 0600 "$WAKE_FIFO" 2>/dev/null
  (
    close_lock_fds all
    { exec 3>&-; } 2>/dev/null
    { exec 4>&-; } 2>/dev/null
    exec >/dev/null 2>&1
    export DSH_WAKE_FIFO="$WAKE_FIFO"
    export DSH_WAKE_Q1="$QUEUE_ROOT:mnyd"
    export DSH_WAKE_Q2="$QUEUE_CHROOT:mnyd"
    export DSH_WAKE_INOTIFYD="$WAKE_INOTIFYD"
    exec "$WAKE_SETSID" "$WAKE_SH" -c '
      sw_wake() { printf "%s\n" "$1" > "$DSH_WAKE_FIFO" 2>/dev/null || exit 0; }
      while :; do
        "$DSH_WAKE_INOTIFYD" - "$DSH_WAKE_Q1" "$DSH_WAKE_Q2" > "$DSH_WAKE_FIFO" 2>/dev/null
        sw_wake watcher-restart
        sleep 1
      done
    ' dsh-wake-helper
  ) &
  WAKE_HELPER_PID=$!
  printf '%s\n' "$WAKE_HELPER_PID" > "$WAKE_PIDFILE" 2>/dev/null
  chmod 0600 "$WAKE_PIDFILE" 2>/dev/null
  if exec 3<> "$WAKE_FIFO" 2>/dev/null; then
    WAKE_MODE=event
  else
    stop_wake_helpers
  fi
  write_worker_state
  return 0
}

wake_helper_alive() {
  wha_pid=$WAKE_HELPER_PID
  [ -n "$wha_pid" ] || return 1
  kill -0 "$wha_pid" 2>/dev/null || return 1
  wha_stat=""
  IFS= read -r wha_stat < "/proc/$wha_pid/stat" 2>/dev/null || return 1
  wha_state=${wha_stat##*") "}
  case "$wha_state" in
    Z\ *|X\ *) return 1 ;;
  esac
  return 0
}

write_worker_state() {
  wws_tmp="$STATEDIR/.worker.state.$$"
  if printf 'mode=%s\ninterval=%s\n' "$WAKE_MODE" "${MAINT_INTERVAL:-60}" > "$wws_tmp" 2>/dev/null &&
     chmod 0600 "$wws_tmp" 2>/dev/null &&
     mv -f "$wws_tmp" "$WORKER_STATE" 2>/dev/null; then
    return 0
  fi
  rm -f "$wws_tmp" 2>/dev/null
  return 0
}
