#!/system/bin/sh
STATEDIR=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
umask 077
PENDING="$STATEDIR/overlay/pending"
TIMEOUT="$STATEDIR/overlay/pending.timeout"
LOG="$STATEDIR/overlay/boot.log"

[ -f "$PENDING" ] || exit 0
mkdir -p "$STATEDIR/overlay" 2>/dev/null

i=0
while [ "$i" -lt 600 ]; do
  if [ "$(getprop sys.boot_completed 2>/dev/null)" = "1" ]; then
    rm -f "$PENDING"
    rm -f "$TIMEOUT"
    printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "boot confirmed; overlays kept" >> "$LOG"
    exit 0
  fi
  sleep 1
  i=$((i + 1))
done
printf '%s\n' "$(date +%s)" > "$TIMEOUT" 2>/dev/null
printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "boot not confirmed in 600s; next boot will disable overlays" >> "$LOG"
exit 0
