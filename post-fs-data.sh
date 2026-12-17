#!/system/bin/sh
STATEDIR=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
OVROOT="$STATEDIR/overlay"
MANIFEST="$OVROOT/manifest"
PENDING="$OVROOT/pending"
LOG="$OVROOT/boot.log"

mkdir -p "$OVROOT" 2>/dev/null
chmod 0700 "$STATEDIR" 2>/dev/null

if [ -f "$PENDING" ]; then
  if [ -f "$MANIFEST" ]; then
    mv "$MANIFEST" "$OVROOT/manifest.disabled.$(date +%s)" 2>/dev/null
  fi
  rm -f "$PENDING"
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "previous boot was not confirmed; staged overlays disabled" >> "$LOG"
  exit 0
fi

[ -f "$MANIFEST" ] || exit 0
grep -q . "$MANIFEST" 2>/dev/null || exit 0

# Mark before mounting. If this boot never reaches boot_completed, the next
# boot enters the branch above and stops using the staging set.
printf '%s\n' "$(date +%s)" > "$PENDING" 2>/dev/null

while IFS= read -r target; do
  [ -n "$target" ] || continue
  case "$target" in
    /*) ;;
    *)
      printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "skip non-absolute target: $target" >> "$LOG"
      continue
      ;;
  esac
  src="$OVROOT/files$target"
  if [ ! -f "$src" ]; then
    printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "missing staged source: $target" >> "$LOG"
    continue
  fi
  if mount --bind "$src" "$target"; then
    printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "mounted: $target" >> "$LOG"
  else
    printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "mount failed: $target" >> "$LOG"
  fi
done < "$MANIFEST"

exit 0
