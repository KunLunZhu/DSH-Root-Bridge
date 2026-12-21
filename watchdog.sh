#!/system/bin/sh
# DESIGN RED LINE: keep exactly one worker. The worker.lock flock below is
# required; do not replace it with a parallel worker pool. See DEVELOPMENT.md.
PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin:${PATH:-/usr/bin:/bin}
STATEDIR=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
umask 077
case "$0" in
  */*) MODDIR=${0%/*} ;;
  *) MODDIR=/data/adb/modules/dsh-ksu-bridge ;;
esac
LOG="$STATEDIR/watchdog.log"
if [ -r "$MODDIR/lib/paths.sh" ]; then
  . "$MODDIR/lib/paths.sh"
fi
BB=""
if command -v dsh_busybox_path >/dev/null 2>&1; then
  BB=$(dsh_busybox_path 2>/dev/null) || BB=""
fi
[ -n "$BB" ] || BB=${DSH_ROOT_BUSYBOX:-/data/adb/ksu/bin/busybox}
SH_BIN=${DSH_ROOT_SH:-/system/bin/sh}
SLEEP_SECONDS=${DSH_ROOT_WATCHDOG_SLEEP:-5}
have_state_link=0
if command -v dsh_state_link >/dev/null 2>&1; then
  have_state_link=1
fi

mkdir -p "$STATEDIR" 2>/dev/null
chmod 0700 "$STATEDIR" 2>/dev/null
exec >> "$LOG" 2>&1
echo "=== $(date '+%Y-%m-%d %H:%M:%S') watchdog start ==="
[ "$have_state_link" = 1 ] && [ -n "$BB" ] && [ -x "$BB" ] && \
  dsh_state_link "$STATEDIR/busybox" "$BB"

move_to_root_cgroup() {
  # A watchdog started from the SukiSU WebUI/action shell inherits the manager
  # app's cgroup. Android can freeze or kill that whole cgroup when the manager
  # goes to background, which would also take the worker down. Move the
  # supervisor pair to the root cgroup; the worker and helper then inherit it.
  case "$(cat /proc/self/cgroup 2>/dev/null)" in
    *"/apps/"*) ;;
    *) return 0 ;;
  esac
  [ -w /sys/fs/cgroup/cgroup.procs ] || return 0
  if [ -n "$PPID" ]; then
    echo "$PPID" > /sys/fs/cgroup/cgroup.procs 2>/dev/null || true
  fi
  echo "$$" > /sys/fs/cgroup/cgroup.procs 2>/dev/null || true
  echo "moved out of app cgroup"
}
move_to_root_cgroup

while true; do
  # The state directory can disappear while we are running (for example after
  # a bad cleanup). Recreate it before flock so the worker can always start.
  mkdir -p "$STATEDIR" 2>/dev/null
  chmod 0700 "$STATEDIR" 2>/dev/null
  if [ "$have_state_link" = 1 ] && [ -n "$BB" ] && [ -x "$BB" ] && \
     [ ! -L "$STATEDIR/busybox" ]; then
    dsh_state_link "$STATEDIR/busybox" "$BB"
  fi
  if [ -x "$BB" ]; then
    "$BB" flock -n "$STATEDIR/worker.lock" "$SH_BIN" "$MODDIR/dsh-rootd.sh"
  else
    echo "busybox missing: $BB"
  fi
  sleep "$SLEEP_SECONDS"
done
