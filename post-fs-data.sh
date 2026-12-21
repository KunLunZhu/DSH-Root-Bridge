#!/system/bin/sh
STATEDIR=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
umask 077
OVROOT="$STATEDIR/overlay"
MANIFEST="$OVROOT/manifest"
PENDING="$OVROOT/pending"
TIMEOUT="$OVROOT/pending.timeout"
GUARD_COUNT="$OVROOT/boot-guard.count"
LAST_GUARD="$OVROOT/last-guard"
HISTORY="$OVROOT/boot-guard.history"
LOG="$OVROOT/boot.log"

mkdir -p "$OVROOT" 2>/dev/null
chmod 0700 "$STATEDIR" 2>/dev/null

if [ -f "$PENDING" ]; then
  reason=interrupted
  if [ -f "$TIMEOUT" ]; then
    reason=timeout
    rm -f "$TIMEOUT"
  fi
  hits=$(cat "$GUARD_COUNT" 2>/dev/null)
  if [ ! -f "$GUARD_COUNT" ]; then
    # Upgrade path: count disabled manifests left by older versions.
    hits=0
    for old in "$OVROOT"/manifest.disabled.*; do
      [ -f "$old" ] || continue
      hits=$((hits + 1))
    done
  fi
  case "$hits" in ''|*[!0-9]*) hits=0 ;; esac
  hits=$((hits + 1))
  guard_epoch=$(date +%s)
  disabled=0
  if [ -f "$MANIFEST" ]; then
    disabled=$(grep -c . "$MANIFEST" 2>/dev/null)
    case "$disabled" in ''|*[!0-9]*) disabled=0 ;; esac
    disabled_name="$OVROOT/manifest.disabled.$guard_epoch"
    if [ -e "$disabled_name" ]; then
      disabled_name="$disabled_name.$$"
    fi
    if mv "$MANIFEST" "$disabled_name" 2>/dev/null; then
      # Keep only the newest 20 disabled manifests. The all-time trigger count
      # lives in boot-guard.count so pruning does not lose history.
      count=0
      for old in "$OVROOT"/manifest.disabled.*; do
        [ -f "$old" ] || continue
        count=$((count + 1))
      done
      remove=$((count - 20))
      if [ "$remove" -gt 0 ]; then
        for old in "$OVROOT"/manifest.disabled.*; do
          [ -f "$old" ] || continue
          [ "$remove" -gt 0 ] || break
          rm -f "$old" 2>/dev/null
          remove=$((remove - 1))
        done
      fi
    fi
  fi
  printf '%s\n' "$hits" > "$GUARD_COUNT" 2>/dev/null
  printf '%s %s %s\n' "$guard_epoch" "$reason" "$disabled" > "$LAST_GUARD" 2>/dev/null
  printf '%s %s %s\n' "$guard_epoch" "$reason" "$disabled" >> "$HISTORY" 2>/dev/null
  chmod 0600 "$GUARD_COUNT" "$LAST_GUARD" "$HISTORY" 2>/dev/null
  hcount=$(wc -l < "$HISTORY" 2>/dev/null)
  case "$hcount" in ''|*[!0-9]*) hcount=0 ;; esac
  if [ "$hcount" -gt 200 ]; then
    tail -n 200 "$HISTORY" > "$HISTORY.tmp.$$" 2>/dev/null &&
      mv -f "$HISTORY.tmp.$$" "$HISTORY" 2>/dev/null
    rm -f "$HISTORY.tmp.$$" 2>/dev/null
  fi
  rm -f "$PENDING"
  printf '%s previous boot was not confirmed (%s); staged overlays disabled\n' \
    "$(date '+%Y-%m-%d %H:%M:%S')" "$reason" >> "$LOG"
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
