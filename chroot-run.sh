#!/system/bin/sh
# DSH Root Bridge chroot runner.
#
# Runs one queued job in a private mount namespace. Multiple mount namespaces
# are not used elsewhere; every mount made here disappears when this process
# exits. The module-owned dsh-chroot-helper does the chroot and privilege
# drop; no program from the app-writable rootfs is executed as full root.
# App-mode jobs drop to the DSH app UID. Root-mode jobs (package managers
# only) keep package-management capabilities and block ptrace-like syscalls.

PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin
SELF=$0
case "$SELF" in
  */*) CR_MODDIR=${SELF%/*} ;;
  *) CR_MODDIR=/data/adb/modules/dsh-ksu-bridge ;;
esac
STATEDIR=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
if [ -r "$CR_MODDIR/lib/paths.sh" ]; then
  . "$CR_MODDIR/lib/paths.sh"
fi
if ! command -v dsh_timing_add >/dev/null 2>&1; then
  dsh_timing_add() { return 0; }
  dsh_elapsed_ms() { printf '0'; return 0; }
fi
BB=""
if command -v dsh_busybox_path >/dev/null 2>&1; then
  BB=$(dsh_busybox_path 2>/dev/null) || BB=""
fi
[ -n "$BB" ] || BB=${DSH_ROOT_BUSYBOX:-/data/adb/ksu/bin/busybox}
umask 077

fail() {
  echo "dsh-chroot: $*" >&2
  exit 126
}

[ -n "$BB" ] && [ -f "$BB" ] && [ -x "$BB" ] || \
  fail "busybox not found (set $STATEDIR/config/busybox)"

HELPER="$CR_MODDIR/bin/dsh-chroot-helper"
[ -f "$HELPER" ] && [ -x "$HELPER" ] || \
  fail "trusted chroot helper not found: $HELPER"

# Root-mode jobs run with UID 0 and a small capability set. Protect the
# parent shell as well, so a same-UID job cannot ptrace it. App jobs keep the
# existing behavior and do not need this wrapper.
cr_root_mode=0
case "${1:-}" in
  --probe-root|--inner-probe-root)
    cr_root_mode=1
    ;;
  --inner)
    [ -r "${2:-}/mode" ] && [ "$(cat "$2/mode" 2>/dev/null)" = "root" ] && cr_root_mode=1
    ;;
  *)
    [ -r "${1:-}/mode" ] && [ "$(cat "$1/mode" 2>/dev/null)" = "root" ] && cr_root_mode=1
    ;;
esac
if [ "$cr_root_mode" = 1 ] && [ "${DSH_CHROOT_PROTECTED:-0}" != 1 ]; then
  export DSH_CHROOT_PROTECTED=1
  exec "$HELPER" protect -- /system/bin/sh "$SELF" "$@"
fi

mount_app_world() {
  mw_root=$1
  APP_SDCARD_MOUNTED=0
  [ -d "$mw_root/proc" ] || mkdir -p "$mw_root/proc" || fail "missing /proc target"
  [ -d "$mw_root/dev" ] || mkdir -p "$mw_root/dev" || fail "missing /dev target"
  [ -d "$mw_root/sys" ] || mkdir -p "$mw_root/sys" || fail "missing /sys target"
  "$BB" mount --bind /proc "$mw_root/proc" || fail "mount /proc failed"
  "$BB" mount -o rbind /dev "$mw_root/dev" || fail "mount /dev failed"
  "$BB" mount --bind /sys "$mw_root/sys" || fail "mount /sys failed"

  # Match the extra paths DSH Go exposes in its proot view. These are optional:
  # a missing Android mount should not stop CPU/file heavy builds.
  mkdir -p "$mw_root/sdcard" "$mw_root/storage" "$mw_root/system" "$mw_root/apex" 2>/dev/null
  [ -d /storage/emulated/0 ] && [ -d "$mw_root/sdcard" ] &&
    "$BB" mount --bind /storage/emulated/0 "$mw_root/sdcard" 2>/dev/null &&
    APP_SDCARD_MOUNTED=1
  [ -d /storage ] && [ -d "$mw_root/storage" ] &&
    "$BB" mount --bind /storage "$mw_root/storage" 2>/dev/null
  [ -d /system ] && [ -d "$mw_root/system" ] &&
    "$BB" mount --bind /system "$mw_root/system" 2>/dev/null
  [ -d /apex ] && [ -d "$mw_root/apex" ] &&
    "$BB" mount --bind /apex "$mw_root/apex" 2>/dev/null
  return 0
}

mount_root_world() {
  mr_root=$1
  mkdir -p "$mr_root/dev" || fail "missing /dev target"
  # A fresh tmpfs avoids exposing Android /dev/block and other host nodes to a
  # package maintainer script that runs as real root.
  "$BB" mount -t tmpfs -o mode=755 tmpfs "$mr_root/dev" || fail "mount minimal /dev failed"
  "$BB" mknod -m 666 "$mr_root/dev/null" c 1 3 || fail "create /dev/null failed"
  "$BB" mknod -m 666 "$mr_root/dev/zero" c 1 5 2>/dev/null
  "$BB" mknod -m 666 "$mr_root/dev/full" c 1 7 2>/dev/null
  "$BB" mknod -m 666 "$mr_root/dev/random" c 1 8 2>/dev/null
  "$BB" mknod -m 666 "$mr_root/dev/urandom" c 1 9 2>/dev/null
  "$BB" mknod -m 666 "$mr_root/dev/tty" c 5 0 2>/dev/null
  mkdir -p "$mr_root/dev/pts" "$mr_root/dev/shm" 2>/dev/null
  "$BB" mount -t tmpfs -o mode=1777 tmpfs "$mr_root/dev/shm" 2>/dev/null
  "$BB" mount -t devpts -o mode=0620,ptmxmode=0666 devpts "$mr_root/dev/pts" 2>/dev/null
  ln -sf pts/ptmx "$mr_root/dev/ptmx" 2>/dev/null
  # Root jobs deliberately do not get host /proc, /sys, /sdcard or /system.
  # apt/dpkg and normal maintainer scripts work without them; keeping them out
  # prevents a root-owned postinst from poking Android's processes or devices.
  return 0
}

probe() {
  probe_root=$1
  probe_uid=$2
  probe_gid=$3
  probe_groups=$4

  mount_app_world "$probe_root" || return 1
  [ -x "$probe_root/bin/bash" ] || fail "bash missing in rootfs"

  "$HELPER" exec --mode app --rootfs "$probe_root" \
    --uid "$probe_uid" --gid "$probe_gid" --groups "$probe_groups" --report \
    -- /bin/sh -c '
      rc=0
      uid=$(id -u 2>/dev/null)
      if [ "$uid" != "$1" ]; then
        echo "dsh-probe: uid=${uid:-unknown}, expected $1" >&2
        rc=1
      fi
      want_groups=$2
      if [ -n "$want_groups" ]; then
        have=$(id -G 2>/dev/null)
        old_ifs=$IFS
        IFS=,
        for g in $want_groups; do
          case " $have " in
            *" $g "*) ;;
            *)
              echo "dsh-probe: supplementary group $g missing" >&2
              rc=1
              break
              ;;
          esac
        done
        IFS=$old_ifs
      fi
      if ! ( : > /tmp/.dsh-probe.$$ && rm -f /tmp/.dsh-probe.$$ ) 2>/dev/null; then
        echo "dsh-probe: /tmp is not writable" >&2
        rc=1
      fi
      if [ ! -r /proc/self/status ]; then
        echo "dsh-probe: /proc/self/status is not readable" >&2
        rc=1
      fi
      if [ "$3" = 1 ] && ! ls /sdcard >/dev/null 2>&1; then
        echo "dsh-probe: /sdcard is not accessible" >&2
        rc=1
      fi
      [ "$rc" = 0 ] && echo "dsh-probe: ok uid=$1 groups=${2:-none} sdcard=${3:-0}"
      exit "$rc"
    ' \
    dsh-probe "$probe_uid" "$probe_groups" "$APP_SDCARD_MOUNTED"
}

probe_root() {
  probe_root=$1

  mount_root_world "$probe_root" || return 1
  [ -x "$probe_root/bin/bash" ] || fail "bash missing in rootfs"
  mkdir -p "$probe_root/tmp" 2>/dev/null || fail "missing rootfs /tmp"

  # Root probe exercises the exact path used by real root jobs: private mount
  # namespace, minimal /dev, and the helper's restricted capability set.
  # It deliberately does not get host /proc or /sys, so capabilities are
  # verified by the trusted helper itself and by an operation that must be
  # denied (chroot requires CAP_SYS_CHROOT, which is dropped).
  "$HELPER" exec --mode root --rootfs "$probe_root" --report \
    -- /bin/sh -c '
      rc=0
      uid=$(id -u 2>/dev/null)
      if [ "$uid" != "0" ]; then
        echo "dsh-root-probe: uid=${uid:-unknown}, expected 0" >&2
        rc=1
      fi
      if [ -e /proc/self/status ]; then
        echo "dsh-root-probe: host /proc is visible in root chroot" >&2
        rc=1
      fi
      if [ -e /sys/kernel ]; then
        echo "dsh-root-probe: host /sys is visible in root chroot" >&2
        rc=1
      fi
      if [ ! -c /dev/null ]; then
        echo "dsh-root-probe: /dev/null is missing" >&2
        rc=1
      elif ! ( : > /dev/null ) 2>/dev/null; then
        echo "dsh-root-probe: /dev/null is not writable" >&2
        rc=1
      fi
      if ! ( : > /tmp/.dsh-root-probe.$$ && rm -f /tmp/.dsh-root-probe.$$ ) 2>/dev/null; then
        echo "dsh-root-probe: /tmp is not writable" >&2
        rc=1
      fi
      if ! dpkg --version >/dev/null 2>&1; then
        echo "dsh-root-probe: dpkg --version failed" >&2
        rc=1
      fi
      if command -v chroot >/dev/null 2>&1; then
        if chroot / /bin/true >/dev/null 2>&1; then
          echo "dsh-root-probe: chroot capability was not dropped" >&2
          rc=1
        fi
      else
        echo "dsh-root-probe: chroot tool missing, cannot verify capability drop" >&2
        rc=1
      fi
      [ "$rc" = 0 ] && echo "dsh-root-probe: ok uid=0 restricted"
      exit "$rc"
    ' dsh-root-probe
}

run_job_inner() {
  job_dir=$1
  job_root=$2
  job_uid=$3
  job_gid=$4
  job_groups=$5
  job_skip_env=${6:-0}

  job_id=${job_dir##*/}
  case "$job_id" in
    ''|*[!A-Za-z0-9._-]*) fail "invalid job id" ;;
  esac
  mode=$(cat "$job_dir/mode" 2>/dev/null)
  cwd=$(cat "$job_dir/cwd" 2>/dev/null)
  case "$mode" in
    app|root) ;;
    *) fail "invalid chroot mode" ;;
  esac
  case "$job_skip_env" in
    0|1) ;;
    *) fail "invalid env mode" ;;
  esac
  [ "$mode" = root ] || job_skip_env=0
  case "$cwd" in
    /*) ;;
    *) fail "invalid cwd" ;;
  esac
  [ -f "$job_dir/script" ] || fail "missing script"
  [ -x "$job_root/bin/bash" ] || fail "bash missing in rootfs"
  job_context=""
  job_root_context=""
  if [ "$mode" = "app" ]; then
    if [ -f "$job_dir/app-context" ]; then
      IFS= read -r job_context < "$job_dir/app-context" 2>/dev/null || job_context=""
    fi
    if [ -f "$job_dir/rootfs-context" ]; then
      IFS= read -r job_root_context < "$job_dir/rootfs-context" 2>/dev/null || job_root_context=""
    fi
    case "$job_context" in
      u:r:*:s0*) ;;
      *) job_context="" ;;
    esac
    case "$job_root_context" in
      u:object_r:*:s0*) ;;
      *) job_root_context="" ;;
    esac
    case "$job_context" in
      *" "*|*"	"*) job_context="" ;;
    esac
  fi

  if [ -n "${DSH_CHROOT_LAUNCH_T:-}" ]; then
    dsh_timing_add "$job_dir" startup "$(dsh_elapsed_ms "$DSH_CHROOT_LAUNCH_T")"
    unset DSH_CHROOT_LAUNCH_T
  fi
  mount_t0=${EPOCHREALTIME:-}
  if [ "$mode" = root ]; then
    mount_root_world "$job_root" || return 1
  else
    mount_app_world "$job_root" || return 1
  fi
  dsh_timing_add "$job_dir" mount "$(dsh_elapsed_ms "$mount_t0")"

  stage_t0=${EPOCHREALTIME:-}
  tmp_dir="$job_root/tmp"
  mkdir -p "$tmp_dir" 2>/dev/null || fail "missing rootfs /tmp"
  guest_script="/tmp/.dsh-chroot-$job_id.sh"
  guest_env="/tmp/.dsh-chroot-$job_id.env"
  host_script="$job_root$guest_script"
  host_env="$job_root$guest_env"
  rm -f "$host_script" "$host_env" 2>/dev/null
  cp "$job_dir/script" "$host_script" || fail "cannot stage script"
  if [ -f "$job_dir/env" ]; then
    cp "$job_dir/env" "$host_env" || fail "cannot stage environment"
  else
    : > "$host_env" || fail "cannot stage environment"
  fi
  chmod 0600 "$host_script" "$host_env" 2>/dev/null
  if [ "$mode" = root ]; then
    chown 0:0 "$host_script" "$host_env" 2>/dev/null
  else
    chown "$job_uid:$job_gid" "$host_script" "$host_env" 2>/dev/null
  fi
  if [ -n "$job_context" ] && [ -n "$job_root_context" ]; then
    if ! /system/bin/chcon "$job_root_context" "$host_script" "$host_env" 2>/dev/null; then
      job_context=""
    fi
  fi
  # Only the staged temp files above use 0600. User commands keep the normal
  # DSH shell umask so builds do not create 0600/0700 artifacts.
  umask 022
  dsh_timing_add "$job_dir" stage "$(dsh_elapsed_ms "$stage_t0")"

  trap 'rm -f "$host_script" "$host_env" 2>/dev/null' EXIT

  inner='if [ "$4" != 1 ]; then
set -a
. "$1" || exit 126
set +a
else
export DEBIAN_FRONTEND=noninteractive
fi
[ -n "${HOME:-}" ] || export HOME=/root
[ -n "${PATH:-}" ] || export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export DSH_CHROOT_ACTIVE=1
cd -- "$2" || { echo "dsh-chroot: 无法进入工作目录 $2" >&2; exit 126; }
exec /bin/bash --noprofile --norc "$3"'

  exec_t0=${EPOCHREALTIME:-}
  rc=0
  if [ "$mode" = root ]; then
    # Drop every capability except what package management needs. Without
    # CAP_SYS_ADMIN/CAP_SYS_PTRACE/CAP_SYS_CHROOT a script cannot mount proc/sys,
    # inspect host processes, or escape the chroot.
    "$HELPER" exec --mode root --rootfs "$job_root" \
      -- /bin/bash --noprofile --norc -c "$inner" bash "$guest_env" "$cwd" "$guest_script" "$job_skip_env" || rc=$?
  else
    if [ -n "$job_context" ]; then
      rm -rf "$job_dir/context-status" 2>/dev/null
      "$HELPER" exec --mode app --rootfs "$job_root" \
        --uid "$job_uid" --gid "$job_gid" --groups "$job_groups" \
        --context "$job_context" --context-status "$job_dir/context-status" \
        -- /bin/bash --noprofile --norc -c "$inner" bash "$guest_env" "$cwd" "$guest_script" "$job_skip_env" || rc=$?
    else
      "$HELPER" exec --mode app --rootfs "$job_root" \
        --uid "$job_uid" --gid "$job_gid" --groups "$job_groups" \
        -- /bin/bash --noprofile --norc -c "$inner" bash "$guest_env" "$cwd" "$guest_script" "$job_skip_env" || rc=$?
    fi
  fi
  dsh_timing_add "$job_dir" exec "$(dsh_elapsed_ms "$exec_t0")"
  rm -f "$host_script" "$host_env" 2>/dev/null
  exit "$rc"
}

if [ "${1:-}" = "--probe" ]; then
  exec "$BB" unshare -m --propagation private /system/bin/sh "$SELF" \
    --inner-probe "$2" "$3" "$4" "${5:-}"
fi

if [ "${1:-}" = "--probe-root" ]; then
  exec "$BB" unshare -m --propagation private /system/bin/sh "$SELF" \
    --inner-probe-root "$2"
fi

if [ "${1:-}" = "--inner-probe" ]; then
  probe "$2" "$3" "$4" "${5:-}"
  exit $?
fi

if [ "${1:-}" = "--inner-probe-root" ]; then
  probe_root "$2"
  exit $?
fi

if [ "${1:-}" = "--inner" ]; then
  shift
  run_job_inner "$1" "$2" "$3" "$4" "${5:-}" "${6:-0}"
  exit $?
fi

if [ "$#" -lt 5 ]; then
  fail "usage: chroot-run.sh JOB_DIR ROOTFS APP_UID APP_GID APP_GROUPS [SKIP_ENV]"
fi
exec "$BB" unshare -m --propagation private /system/bin/sh "$SELF" \
  --inner "$1" "$2" "$3" "$4" "${5:-}" "${6:-0}"
