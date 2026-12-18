#!/system/bin/sh
# DESIGN RED LINE: keep exactly one worker. The worker.lock flock below is
# required; do not replace it with a parallel worker pool. See DEVELOPMENT.md.
PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin
STATEDIR=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
case "$0" in
  */*) MODDIR=${0%/*} ;;
  *) MODDIR=/data/adb/modules/dsh-ksu-bridge ;;
esac
LOG="$STATEDIR/watchdog.log"
BB=/data/adb/ksu/bin/busybox

mkdir -p "$STATEDIR" 2>/dev/null
exec >> "$LOG" 2>&1
echo "=== $(date '+%Y-%m-%d %H:%M:%S') watchdog start ==="

while true; do
  if [ -x "$BB" ]; then
    "$BB" flock -n "$STATEDIR/worker.lock" /system/bin/sh "$MODDIR/dsh-rootd.sh"
  else
    echo "busybox missing: $BB"
  fi
  sleep 5
done
