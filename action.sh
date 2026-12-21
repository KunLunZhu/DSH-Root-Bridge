#!/system/bin/sh
PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin
STATEDIR=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
umask 077
case "$0" in
  */*) MODDIR=${0%/*} ;;
  *) MODDIR=/data/adb/modules/dsh-ksu-bridge ;;
esac
if [ -r "$MODDIR/lib/paths.sh" ]; then
  . "$MODDIR/lib/paths.sh"
fi
BB=""
if command -v dsh_busybox_path >/dev/null 2>&1; then
  BB=$(dsh_busybox_path 2>/dev/null) || BB=""
fi
[ -n "$BB" ] || BB=${DSH_ROOT_BUSYBOX:-/data/adb/ksu/bin/busybox}

echo "DSH Root Bridge v3"

if { [ -n "$BB" ] && [ -f "$BB" ] && [ -x "$BB" ] && \
     "$BB" pgrep -f "$MODDIR/watchdog.sh" >/dev/null 2>&1; } || \
   pgrep -f "$MODDIR/watchdog.sh" >/dev/null 2>&1; then
  echo "supervisor: running"
else
  echo "supervisor: starting"
  /system/bin/sh "$MODDIR/service.sh" >/dev/null 2>&1
fi

if [ -f "$STATEDIR/overlay/manifest" ]; then
  echo "overlay entries: $(grep -c . "$STATEDIR/overlay/manifest" 2>/dev/null)"
else
  echo "overlay entries: 0"
fi
if [ -f "$STATEDIR/overlay/pending" ]; then
  echo "overlay boot guard: pending confirmation"
else
  echo "overlay boot guard: clear"
fi
echo "wait a moment, then use: dsh-root 'id'"
exit 0
