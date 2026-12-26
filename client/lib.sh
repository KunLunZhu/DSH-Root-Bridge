#!/bin/sh
# DSH Root Bridge v3 client library.
# All jobs go through one root-side worker; never submit a second job from here.

# The worker puts the channel under DSH Go's Ubuntu rootfs (/root/...), so
# this path works in both tawcroot/Direct and classic proot. Keep the old
# /dev path as a fallback for upgrades or a legacy helper installation.
dsh_channel=${DSH_ROOT_CHANNEL:-}
if [ -z "$dsh_channel" ]; then
  if [ -d /root/.dsh-root.v3 ]; then
    dsh_channel=/root/.dsh-root.v3
  elif [ -d /dev/.dsh-root.v3 ]; then
    dsh_channel=/dev/.dsh-root.v3
  else
    dsh_channel=/root/.dsh-root.v3
  fi
fi
dsh_queue_root="$dsh_channel/queue"
dsh_queue_chroot="$dsh_channel/queue-chroot"
dsh_queue="$dsh_queue_root"
dsh_running="$dsh_channel/running"
dsh_done="$dsh_channel/done"

dsh_ready() {
  [ -d "$dsh_queue_root" ] && [ -d "$dsh_running" ] && [ -d "$dsh_done" ]
}

dsh_chroot_ready() {
  dsh_ready && [ -d "$dsh_queue_chroot" ]
}

dsh_chroot_app_ready() {
  [ -f "$dsh_channel/chroot-ready" ]
}

dsh_chroot_root_ready() {
  [ -f "$dsh_channel/chroot-root-ready" ]
}

dsh_source_label() {
  dsh_source=${DSH_ROOT_SOURCE:-cli}
  case "$dsh_source" in
    ''|*[!A-Za-z0-9._-]*)
      dsh_source=$(printf '%s' "$dsh_source" | tr -c 'A-Za-z0-9._-' '_')
      ;;
  esac
  [ -n "$dsh_source" ] || dsh_source=unknown
  printf '%s\n' "$dsh_source" | cut -c1-32
}

dsh_timeout_default() {
  dsh_td=${DSH_ROOT_TIMEOUT:-}
  if [ -z "$dsh_td" ] && [ -r "$dsh_channel/timeout" ]; then
    dsh_td=$(cat "$dsh_channel/timeout" 2>/dev/null)
    case "$dsh_td" in
      ''|*[!0-9]*) dsh_td= ;;
      *) [ "$dsh_td" -ge 1 ] && [ "$dsh_td" -le 86400 ] || dsh_td= ;;
    esac
  fi
  [ -n "$dsh_td" ] || dsh_td=300
  printf '%s\n' "$dsh_td"
}

dsh_chroot_timeout_default() {
  dsh_ctd=${DSH_CHROOT_TIMEOUT:-}
  if [ -z "$dsh_ctd" ] && [ -r "$dsh_channel/chroot-timeout" ]; then
    dsh_ctd=$(cat "$dsh_channel/chroot-timeout" 2>/dev/null)
    case "$dsh_ctd" in
      ''|*[!0-9]*) dsh_ctd= ;;
      *) [ "$dsh_ctd" -ge 1 ] && [ "$dsh_ctd" -le 86400 ] || dsh_ctd= ;;
    esac
  fi
  if [ -z "$dsh_ctd" ]; then
    dsh_ctd=${DSH_ROOT_TIMEOUT:-3600}
  fi
  printf '%s\n' "$dsh_ctd"
}

dsh_detach_default() {
  case "${DSH_JOB_DETACH:-0}" in
    0) printf '0\n' ;;
    1) printf '1\n' ;;
    *) return 2 ;;
  esac
}

dsh_new_id() {
  dsh_new_ts=$(date +%s%N 2>/dev/null) || dsh_new_ts=$(date +%s)
  printf '%s-%s\n' "$dsh_new_ts" "$$"
}

dsh_begin_job() {
  dsh_begin_id=$1
  dsh_begin_dir="$dsh_channel/.new.$dsh_begin_id"
  (umask 077; mkdir "$dsh_begin_dir") >/dev/null 2>&1 || return 1
  dsh_source_label > "$dsh_begin_dir/source" 2>/dev/null || true
  printf '%s\n' "$dsh_begin_dir"
}

dsh_submit_job() {
  dsh_submit_dir=$1
  dsh_submit_id=$2
  dsh_submit_lane=${3:-root}
  case "$dsh_submit_lane" in
    chroot) dsh_submit_queue="$dsh_queue_chroot" ;;
    *) dsh_submit_queue="$dsh_queue_root" ;;
  esac
  [ -d "$dsh_submit_queue" ] || return 1
  mv "$dsh_submit_dir" "$dsh_submit_queue/$dsh_submit_id"
}

dsh_wait_done() {
  dsh_wait_id=$1
  dsh_wait_limit=$2
  dsh_wait_start=$(date +%s)
  dsh_wait_target="$dsh_done/$dsh_wait_id"
  dsh_wait_sleep=0.02
  dsh_wait_ticks=0
  while [ ! -f "$dsh_wait_target/rc" ]; do
    dsh_wait_now=$(date +%s)
    if [ $((dsh_wait_now - dsh_wait_start)) -ge "$dsh_wait_limit" ]; then
      return 124
    fi
    dsh_wait_ticks=$((dsh_wait_ticks + 1))
    if [ "$dsh_wait_ticks" -ge 100 ]; then
      dsh_wait_sleep=0.2
    elif [ "$dsh_wait_ticks" -ge 25 ]; then
      dsh_wait_sleep=0.1
    fi
    sleep "$dsh_wait_sleep"
  done
  return 0
}

dsh_emit_result() {
  dsh_result_id=$1
  dsh_result_dir="$dsh_done/$dsh_result_id"
  [ -f "$dsh_result_dir/stdout" ] && cat "$dsh_result_dir/stdout"
  [ -f "$dsh_result_dir/stderr" ] && cat "$dsh_result_dir/stderr" >&2
  dsh_result_rc=$(cat "$dsh_result_dir/rc" 2>/dev/null)
  case "$dsh_result_rc" in
    ''|*[!0-9]*) dsh_result_rc=125 ;;
  esac
  return "$dsh_result_rc"
}
