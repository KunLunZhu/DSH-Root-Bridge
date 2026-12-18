#!/system/bin/sh
# DSH Root Bridge chroot runner.
#
# Runs one queued job in a private mount namespace. Multiple mount namespaces
# are not used elsewhere; every mount made here disappears when this process
# exits. App-mode jobs drop to the DSH app UID. Root-mode jobs (package
# managers only) run in a minimal environment and lose dangerous capabilities.

PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin
BB=/data/adb/ksu/bin/busybox
SELF=$0
umask 077

fail() {
  echo "dsh-chroot: $*" >&2
  exit 126
}

setpriv_app() {
  sp_root=$1
  sp_uid=$2
  sp_gid=$3
  sp_groups=$4
  shift 4
  if [ -n "$sp_groups" ]; then
    chroot "$sp_root" /usr/bin/setpriv \
      --reuid="$sp_uid" --regid="$sp_gid" --groups "$sp_groups" "$@"
  else
    chroot "$sp_root" /usr/bin/setpriv \
      --reuid="$sp_uid" --regid="$sp_gid" --clear-groups "$@"
  fi
}

mount_app_world() {
  mw_root=$1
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
    "$BB" mount --bind /storage/emulated/0 "$mw_root/sdcard" 2>/dev/null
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
  [ -x "$probe_root/usr/bin/setpriv" ] || fail "setpriv missing in rootfs"
  [ -x "$probe_root/bin/bash" ] || fail "bash missing in rootfs"

  setpriv_app "$probe_root" "$probe_uid" "$probe_gid" "$probe_groups" \
    /usr/bin/env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root \
    /bin/sh -c 'test "$(id -u)" = "$1" && test -w /tmp && test -r /proc/self/status' \
    dsh-probe "$probe_uid"
}

run_job_inner() {
  job_dir=$1
  job_root=$2
  job_uid=$3
  job_gid=$4
  job_groups=$5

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
  case "$cwd" in
    /*) ;;
    *) fail "invalid cwd" ;;
  esac
  [ -f "$job_dir/script" ] || fail "missing script"
  [ -x "$job_root/bin/bash" ] || fail "bash missing in rootfs"
  [ -x "$job_root/usr/bin/setpriv" ] || fail "setpriv missing in rootfs"

  if [ "$mode" = root ]; then
    mount_root_world "$job_root" || return 1
  else
    mount_app_world "$job_root" || return 1
  fi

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
  # Only the staged temp files above use 0600. User commands keep the normal
  # DSH shell umask so builds do not create 0600/0700 artifacts.
  umask 022

  trap 'rm -f "$host_script" "$host_env" 2>/dev/null' EXIT

  inner='set -a
. "$1" || exit 126
set +a
[ -n "${HOME:-}" ] || export HOME=/root
[ -n "${PATH:-}" ] || export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export DSH_CHROOT_ACTIVE=1
cd -- "$2" || { echo "dsh-chroot: 无法进入工作目录 $2" >&2; exit 126; }
exec /bin/bash --noprofile --norc "$3"'

  rc=0
  if [ "$mode" = root ]; then
    # Drop every capability except what package management needs. Without
    # CAP_SYS_ADMIN/CAP_SYS_PTRACE/CAP_SYS_CHROOT a script cannot mount proc/sys,
    # inspect host processes, or escape the chroot.
    chroot "$job_root" /usr/bin/env -i \
      /usr/bin/setpriv --bounding-set=-all,+chown,+dac_override,+fowner,+fsetid,+setgid,+setuid \
      /bin/bash --noprofile --norc -c "$inner" bash "$guest_env" "$cwd" "$guest_script" || rc=$?
  else
    setpriv_app "$job_root" "$job_uid" "$job_gid" "$job_groups" \
      /usr/bin/env -i /bin/bash --noprofile --norc -c "$inner" bash "$guest_env" "$cwd" "$guest_script" || rc=$?
  fi
  rm -f "$host_script" "$host_env" 2>/dev/null
  exit "$rc"
}

if [ "${1:-}" = "--probe" ]; then
  exec "$BB" unshare -m --propagation private /system/bin/sh "$SELF" \
    --inner-probe "$2" "$3" "$4" "${5:-}"
fi

if [ "${1:-}" = "--inner-probe" ]; then
  probe "$2" "$3" "$4" "${5:-}"
  exit $?
fi

if [ "${1:-}" = "--inner" ]; then
  shift
  run_job_inner "$1" "$2" "$3" "$4" "${5:-}"
  exit $?
fi

if [ "$#" -lt 5 ]; then
  fail "usage: chroot-run.sh JOB_DIR ROOTFS APP_UID APP_GID APP_GROUPS"
fi
exec "$BB" unshare -m --propagation private /system/bin/sh "$SELF" \
  --inner "$1" "$2" "$3" "$4" "${5:-}"
