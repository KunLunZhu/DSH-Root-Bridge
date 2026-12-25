# shellcheck shell=sh
# worker-job.sh — job recovery, validation, execution and output limiting.
# Sourced by dsh-rootd.sh. Defines functions only; never starts a worker.
# DESIGN RED LINE: one job at a time; queue/ and queue-chroot/ only set priority.

pick_next_job() {
  PICKED_JOB=""
  for pnj_queue in "$QUEUE_ROOT" "$QUEUE_CHROOT"; do
    for pnj_job in "$pnj_queue"/*; do
      [ -d "$pnj_job" ] || continue
      [ -L "$pnj_job" ] && continue
      pnj_id=${pnj_job##*/}
      case "$pnj_id" in
        ''|*[!A-Za-z0-9._-]*)
          log_msg "discarding invalid job id"
          rm -rf "$pnj_job" 2>/dev/null
          continue
          ;;
      esac
      PICKED_JOB=$pnj_job
      break
    done
    [ -n "$PICKED_JOB" ] && break
  done
  return 0
}

# Remove symlinks for every control file the worker may read or write. Used
# before recovery writes its own rc/stderr and before invalid jobs are moved
# out of the queue, so a tampered job directory can never redirect a root
# write to another file.
sanitize_job_links() {
  sjl_dir=$1
  [ -n "$sjl_dir" ] || return 0
  for sjl_name in kind timeout deadline mode cwd op target txid allow_empty source \
      script env payload started ended rc stdout stderr pgid owner-marker cancel \
      app-context rootfs-context context-status audit-pending; do
    [ -L "$sjl_dir/$sjl_name" ] && rm -f "$sjl_dir/$sjl_name" 2>/dev/null
  done
  return 0
}

validate_job_file() {
  vjf_file=$1
  vjf_label=$2
  if [ -L "$vjf_file" ]; then
    VJI_ERROR="$vjf_label must not be a symlink"
    return 1
  fi
  [ -e "$vjf_file" ] || return 0
  if [ ! -f "$vjf_file" ]; then
    VJI_ERROR="$vjf_label is not a regular file"
    return 1
  fi
  return 0
}

validate_job_inputs() {
  vji_dir=$1
  VJI_ERROR=""
  VJI_KIND=""
  for vji_name in kind timeout deadline mode cwd op target txid allow_empty source \
      started ended rc stdout stderr pgid owner-marker cancel; do
    validate_job_file "$vji_dir/$vji_name" "$vji_name" || return 1
  done
  if [ ! -r "$vji_dir/kind" ]; then
    VJI_ERROR="missing job kind"
    return 1
  fi
  IFS= read -r VJI_KIND < "$vji_dir/kind" 2>/dev/null || true
  case "$VJI_KIND" in
    shell|txn|chroot) ;;
    *)
      VJI_ERROR="invalid job kind"
      return 1
      ;;
  esac
  validate_job_file "$vji_dir/script" "script" || return 1
  validate_job_file "$vji_dir/env" "env" || return 1
  if [ "$VJI_KIND" = "txn" ]; then
    validate_job_file "$vji_dir/payload" "payload" || return 1
  fi

  # One stat for every existing control file. A per-file stat loop costs
  # ~7ms per file on Android and sat on the critical path of every job.
  set -- "$vji_dir/kind" "$vji_dir/timeout" "$vji_dir/deadline" "$vji_dir/mode" \
    "$vji_dir/cwd" "$vji_dir/op" "$vji_dir/target" "$vji_dir/txid" \
    "$vji_dir/allow_empty" "$vji_dir/source" "$vji_dir/started" "$vji_dir/ended" \
    "$vji_dir/rc" "$vji_dir/stdout" "$vji_dir/stderr" "$vji_dir/pgid" \
    "$vji_dir/owner-marker" "$vji_dir/cancel" "$vji_dir/script" "$vji_dir/env"
  [ "$VJI_KIND" = "txn" ] && set -- "$@" "$vji_dir/payload"
  vji_sizes=$(stat -c '%s %n' "$@" 2>/dev/null) || :
  if [ -e "$vji_dir/kind" ] && [ -z "$vji_sizes" ]; then
    VJI_ERROR="cannot stat job files"
    return 1
  fi
  while IFS= read -r vji_line; do
    [ -n "$vji_line" ] || continue
    vji_size=${vji_line%% *}
    vji_path=${vji_line#* }
    vji_name=${vji_path##*/}
    case "$vji_name" in
      script) vji_max=$JOB_SCRIPT_MAX_BYTES ;;
      env) vji_max=$JOB_ENV_MAX_BYTES ;;
      payload) vji_max=${JOB_PAYLOAD_MAX_BYTES:-134217728} ;;
      *) vji_max=${JOB_META_MAX_BYTES:-65536} ;;
    esac
    case "$vji_size" in
      ''|*[!0-9]*)
        VJI_ERROR="$vji_name has an invalid size"
        return 1
        ;;
    esac
    if [ "$vji_size" -gt "$vji_max" ]; then
      VJI_ERROR="$vji_name is larger than $vji_max bytes"
      return 1
    fi
  done <<EOF
$vji_sizes
EOF
  return 0
}

chroot_root_allowed() {
  cra_job=$1
  cra_cfg="$STATEDIR/config/chroot-root-allow"
  CHROOT_ROOT_ALLOW_ERROR=""
  CHROOT_ROOT_ALLOW_ACTIVE=0
  [ -f "$cra_cfg" ] || return 0
  # Only treat the allowlist as active when it has at least one usable rule.
  # An absent/empty/comment-only file keeps the original "no restriction"
  # behaviour, including for scripts longer than the allowlist size cap.
  cra_has=0
  while IFS= read -r cra_line; do
    case "$cra_line" in
      ''|'#'*) continue ;;
    esac
    cra_line=${cra_line%%#*}
    case "$cra_line" in
      ''|*[![:print:]]*) continue ;;
    esac
    cra_has=1
    break
  done < "$cra_cfg"
  [ "$cra_has" -eq 1 ] || return 0
  CHROOT_ROOT_ALLOW_ACTIVE=1

  # Check the whole script up to a hard cap. Never inspect a truncated prefix:
  # padding past the cap could otherwise hide shell control operators.
  cra_max=4096
  cra_size=$(stat -c %s "$cra_job/script" 2>/dev/null)
  case "$cra_size" in
    ''|*[!0-9]*)
      CHROOT_ROOT_ALLOW_ERROR="root 模式命令无法读取脚本大小，不在允许列表内"
      return 1
      ;;
  esac
  if [ "$cra_size" -gt "$cra_max" ]; then
    CHROOT_ROOT_ALLOW_ERROR="root 模式命令超过白名单允许的 ${cra_max} 字节"
    return 1
  fi
  cra_script=$(cat "$cra_job/script" 2>/dev/null)
  case "$cra_script" in
    *"$NL"*|*';'*|*'|'*|*'&'*|*'`'*|*'$('*|*'>'*|*'<'*)
      CHROOT_ROOT_ALLOW_ERROR="root 模式命令包含 shell 控制符，不在允许列表内"
      return 1
      ;;
  esac
  cra_ok=0
  while IFS= read -r cra_line; do
    case "$cra_line" in
      ''|'#'*) continue ;;
    esac
    cra_line=${cra_line%%#*}
    case "$cra_line" in
      ''|*[![:print:]]*) continue ;;
    esac
    case "$cra_script" in
      "$cra_line"*) cra_ok=1; break ;;
    esac
  done < "$cra_cfg"
  if [ "$cra_ok" -ne 1 ]; then
    CHROOT_ROOT_ALLOW_ERROR="root 模式命令不在允许列表内（检查 /data/adb/dsh-ksu-bridge/config/chroot-root-allow）"
  fi
  [ "$cra_ok" -eq 1 ]
}

cleanup_chroot_owner() {
  cco_job=$1
  cco_marker="$cco_job/owner-marker"
  [ -f "$cco_marker" ] || return 0
  cco_mode=$(cat "$cco_job/mode" 2>/dev/null)
  if [ "$cco_mode" = "app" ] && [ -f "$cco_job/context-status" ]; then
    cco_status=""
    IFS= read -r cco_status < "$cco_job/context-status" 2>/dev/null || true
    if [ "$cco_status" = "app" ]; then
      rm -f "$cco_marker" 2>/dev/null
      return 0
    fi
  fi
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

# A completed job is published before its audit record is appended so the
# client does not wait for audit I/O. The marker lets a worker restart finish
# the record instead of losing it.
audit_pending_jobs() {
  for apj_file in "$DONE"/*/audit-pending; do
    [ -f "$apj_file" ] || continue
    apj_job=${apj_file%/*}
    apj_line=""
    IFS= read -r apj_line < "$apj_file" 2>/dev/null || continue
    set -- $apj_line
    case "$#" in
      6) audit_job "$apj_job" "$1" "$2" "$3" "$4" "$5" "$6" 0 0 ;;
      5) audit_job "$apj_job" "$1" "$2" none "$3" "$4" "$5" 0 0 ;;
      *)
        rm -f "$apj_file" 2>/dev/null
        continue
        ;;
    esac
    rm -f "$apj_file" 2>/dev/null
  done
  return 0
}

worker_self_pgid() {
  wsp_line=""
  IFS= read -r wsp_line < /proc/self/stat 2>/dev/null || return 1
  wsp_rest=${wsp_line##*) }
  set -- $wsp_rest
  printf '%s\n' "${3:-}"
}

recover_stale() {
  self_pgid=$(worker_self_pgid 2>/dev/null) || self_pgid=""
  for queue_dir in "$QUEUE_ROOT" "$QUEUE_CHROOT"; do
    for job in "$queue_dir"/*; do
      [ -d "$job" ] || continue
      [ -L "$job" ] && continue
      id=${job##*/}
      case "$id" in
        ''|*[!A-Za-z0-9._-]*) rm -rf "$job"; continue ;;
      esac
      if ! validate_job_inputs "$job"; then
        sanitize_job_links "$job"
        finish_bad_job "$job" 2 "dsh-root: $VJI_ERROR" invalid invalid_job
        continue
      fi
      rm -rf "$job/audit-pending" 2>/dev/null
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
    sanitize_job_links "$job"
    pgid=$(cat "$job/pgid" 2>/dev/null)
    case "$pgid" in
      ''|*[!0-9]*) ;;
      *)
        # Only kill a plausible process group, and never the worker's own
        # group. The pgid file lives in an app-writable job directory.
        if [ "${#pgid}" -le 9 ] && [ "$pgid" -ge 2 ] &&
           { [ -z "$self_pgid" ] || [ "$pgid" != "$self_pgid" ]; } &&
           kill -0 -- "-$pgid" 2>/dev/null; then
          kill -TERM -- "-$pgid" 2>/dev/null
          sleep 0.2
          kill -KILL -- "-$pgid" 2>/dev/null
          wait_group_gone "$pgid"
        fi
        ;;
    esac
    if [ "$(head -n 1 "$job/kind" 2>/dev/null)" = "chroot" ]; then
      cleanup_chroot_tmp "$job"
      cleanup_chroot_owner "$job"
      rm -rf "$job/app-context" "$job/rootfs-context" "$job/context-status" 2>/dev/null
    fi
    rm -rf "$job/audit-pending" 2>/dev/null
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
  rm -rf "$bad_job/audit-pending" 2>/dev/null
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
  # One stat process checks both streams; this runs every 100ms while a job is
  # active, so avoid two forks per check.
  ole_sizes=$(stat -c %s "$ole_job/stdout" "$ole_job/stderr" 2>/dev/null)
  for ole_size in $ole_sizes; do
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
  if ! validate_job_inputs "$jobdir"; then
    sanitize_job_links "$jobdir"
    finish_bad_job "$jobdir" 2 "dsh-root: $VJI_ERROR" invalid invalid_job
    return
  fi
  kind=$VJI_KIND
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

  chroot_mode=""
  chroot_cwd=""
  chroot_skip_env=0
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
      if [ -z "$APP_GROUPS" ]; then
        refresh_app_groups
      fi
      if [ "$chroot_mode" = "app" ]; then
        if [ -n "${APP_CONTEXT:-}" ] && [ -n "${ROOTFS_CONTEXT:-}" ]; then
          app_ctx_cat=${APP_CONTEXT#*:s0}
          root_ctx_cat=${ROOTFS_CONTEXT#*:s0}
          [ "$app_ctx_cat" = "$root_ctx_cat" ] || APP_CONTEXT=""
        fi
        [ -n "${APP_CONTEXT:-}" ] || detect_app_context || true
        if [ -n "${APP_CONTEXT:-}" ] && [ -n "${ROOTFS_CONTEXT:-}" ]; then
          rm -rf "$jobdir/app-context" "$jobdir/rootfs-context" 2>/dev/null
          printf '%s\n' "$APP_CONTEXT" > "$jobdir/app-context" 2>/dev/null
          printf '%s\n' "$ROOTFS_CONTEXT" > "$jobdir/rootfs-context" 2>/dev/null
        fi
      fi
      # tawcroot's full-rootfs link scan is deliberately lazy: worker ready
      # must not wait for it. The first chroot job repairs the links and then
      # caches the result long-term; every later job is a cheap metadata check.
      fix_start=$SECONDS
      fix_rootfs_fake_links
      fix_elapsed=$((SECONDS - fix_start))
      if [ "$fix_elapsed" -gt 0 ]; then
        # Module-internal repair must not consume the user's job timeout.
        deadline=$((deadline + fix_elapsed))
      fi
      if ! chroot_app_marker_ok "$CHROOT_READY" || \
         { [ "$chroot_mode" = "root" ] && ! chroot_marker_ok "$CHROOT_ROOT_READY"; }; then
        # rootfs may have been replaced while the worker was idle; repair the
        # markers before deciding whether this job can run.
        maintain_chroot_ready
        ensure_accel_shims
      fi
      if [ "$chroot_mode" = "root" ] && ! chroot_marker_ok "$CHROOT_ROOT_READY"; then
        finish_bad_job "$jobdir" 126 \
          "dsh-chroot: root 模式探活未通过，拒绝执行 root chroot 任务（查看模块 WebUI 或 /data/adb/dsh-ksu-bridge/chroot-probe.log）" \
          failed root_not_ready
        return
      fi
      if [ "$chroot_mode" = "root" ]; then
        if ! chroot_root_allowed "$jobdir"; then
          finish_bad_job "$jobdir" 126 \
            "dsh-chroot: ${CHROOT_ROOT_ALLOW_ERROR:-root 模式命令不在允许列表内（检查 /data/adb/dsh-ksu-bridge/config/chroot-root-allow）}" \
            failed not_allowed
          return
        fi
        # The env file is sourced by the rootfs bash. When the allowlist is
        # active, ignore it so env assignment cannot execute commands that
        # bypass the script prefix check.
        [ "${CHROOT_ROOT_ALLOW_ACTIVE:-0}" = "1" ] && chroot_skip_env=1
      fi
      ;;
    *)
      finish_bad_job "$jobdir" 2 "dsh-root: invalid job kind"
      return
      ;;
  esac

  now=$(date +%s)
  remaining=$((deadline - now))
  [ "$remaining" -gt 0 ] || remaining=0
  # Absolute deadline expressed with the shell's builtin SECONDS counter, so
  # the per-tick timeout check does not fork date(1).
  monitor_deadline=$((SECONDS + remaining))

  if [ "$kind" = "chroot" ]; then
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
  job_file_limit_kb=$(load_job_file_limit_kb)

  (
    # Lock descriptors are owned by the flock parents. Do not let a job shell
    # keep the worker or supervisor lock alive after the worker is killed.
    close_lock_fds all
    { exec 3>&-; } 2>/dev/null
    { exec 4>&-; } 2>/dev/null
    # ulimit -f counts 512-byte blocks in mksh; *_KB is in KiB.
    ulimit -f "$((job_file_limit_kb * 2))" 2>/dev/null
    if [ "$kind" = "txn" ]; then
      exec /system/bin/setsid /system/bin/sh "$TXN_BIN" "$jobdir"
    elif [ "$kind" = "chroot" ]; then
      exec /system/bin/setsid /system/bin/sh "$MODDIR/chroot-run.sh" \
        "$jobdir" "$ROOTFS" "$APP_UID" "$APP_GID" "$APP_GROUPS" "$chroot_skip_env"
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
    # Poll quickly at first so short jobs do not sit behind a 50ms sleep, then
    # settle to the low-CPU cadence for long builds. The limit check stays at
    # roughly 100ms in every phase.
    if [ "$monitor_tick" -lt 20 ]; then
      monitor_interval=0.01
      monitor_check_every=10
    elif [ "$monitor_tick" -lt 60 ]; then
      monitor_interval=0.02
      monitor_check_every=5
    else
      monitor_interval=0.05
      monitor_check_every=2
    fi
    if [ $((monitor_tick % monitor_check_every)) -eq 0 ]; then
      if [ "$SECONDS" -ge "$monitor_deadline" ]; then
        timed_out=1
        break
      fi
      if output_limit_exceeded "$jobdir"; then
        output_limited=1
        break
      fi
    fi
    monitor_tick=$((monitor_tick + 1))
    monitor_sleep "$monitor_interval"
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
    rm -rf "$jobdir/app-context" "$jobdir/rootfs-context" "$jobdir/context-status" 2>/dev/null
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
  rm -rf "$jobdir/audit-pending" 2>/dev/null
  printf '%s %s %s %s %s %s\n' "$rc" "$audit_status" "${audit_reason:-none}" \
    "$timed_out" "$output_limited" "$output_truncated" > "$jobdir/audit-pending" 2>/dev/null
  log_msg "end job=$id rc=$rc"
  move_to_done "$jobdir"
  audit_dir="$DONE/$id"
  [ -d "$audit_dir" ] || audit_dir="$jobdir"
  if [ -d "$audit_dir" ]; then
    audit_job "$audit_dir" "$rc" "$audit_status" "$audit_reason" \
      "$timed_out" "$output_limited" "$output_truncated" 0 0
  fi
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
    if [ -d "$audit_dir" ]; then
      append_error_log "$log_reason" "$audit_dir" "$rc"
    fi
  fi
  if [ -d "$audit_dir" ]; then
    rm -rf "$audit_dir/audit-pending" 2>/dev/null
  fi
  return 0
}
