#!/system/bin/sh
unset DSH_ROOT_STATEDIR DSH_ROOT_APPDIR DSH_ROOT_ROOTFS DSH_ROOT_MODDIR \
  DSH_ROOT_CHANNEL_NAME DSH_ROOT_MAX_OUTPUT_BYTES DSH_ROOT_FILE_LIMIT_KB
PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin
STATEDIR=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
case "$0" in
  */*) MODDIR=${0%/*} ;;
  *) MODDIR=/data/adb/modules/dsh-ksu-bridge ;;
esac
LOG="$STATEDIR/service.log"
BB=/data/adb/ksu/bin/busybox

mkdir -p "$STATEDIR" 2>/dev/null
chmod 0700 "$STATEDIR" 2>/dev/null
exec >> "$LOG" 2>&1
echo "=== $(date '+%Y-%m-%d %H:%M:%S') service start (uid=$(id -u)) ==="

if [ -x "$BB" ]; then
  nohup "$BB" flock -n "$STATEDIR/supervisor.lock" \
    /system/bin/sh "$MODDIR/watchdog.sh" \
    </dev/null >/dev/null 2>&1 &
else
  echo "busybox missing: $BB; cannot start supervised worker"
fi

if [ -f "$STATEDIR/overlay/pending" ]; then
  nohup /system/bin/sh "$MODDIR/boot-confirm.sh" </dev/null >/dev/null 2>&1 &
fi
exit 0
