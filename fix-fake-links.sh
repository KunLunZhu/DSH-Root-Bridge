#!/system/bin/sh
# DSH Go's proot/tawcroot represents hard links as symlinks whose target is
# "tawcroot:link:<id>", with the real data in runtime/tawcroot/link/<id>.
# chroot cannot resolve that private target. Before a chroot job we replace
# each such symlink with a real hard link to the backing file (atomic rename),
# which preserves POSIX hard-link semantics for both proot and chroot.
#
# The rootfs is large, so a full scan is cached in a marker file. New links
# also update metadata under runtime/tawcroot/link; any entry newer than the
# marker invalidates the cache. The cache is force-refreshed after 10 minutes
# as a safety net.

PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

ROOTFS=${1:-}
APP_UID=${2:-}
APP_GID=${3:-}
MARKER=${4:-${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}/fake-links.marker}
[ -n "$ROOTFS" ] && [ -d "$ROOTFS" ] || exit 0
ROOTFS=${ROOTFS%/}
PARENT=${ROOTFS%/*}
BACK="$PARENT/tawcroot/link"
[ -d "$BACK" ] || exit 0

FIND=${DSH_FIND:-/system/bin/find}
CACHE_TTL=${DSH_FAKE_LINKS_TTL:-600}
TAB=$(printf '\t')

fix_from_list() {
  while IFS="$TAB" read -r link_target link_path; do
    case "$link_target" in
      tawcroot:link:*) ;;
      *) continue ;;
    esac
    link_id=${link_target#tawcroot:link:}
    case "$link_id" in
      ''|*[!A-Za-z0-9._-]*) continue ;;
    esac
    link_backing="$BACK/$link_id"
    [ -f "$link_backing" ] || continue
    link_tmp="${link_path}.dshfix.$$"
    rm -f "$link_tmp" 2>/dev/null
    if ln "$link_backing" "$link_tmp" 2>/dev/null && mv -f "$link_tmp" "$link_path" 2>/dev/null; then
      continue
    fi
    rm -f "$link_tmp" 2>/dev/null
    # Cross-filesystem fallback; the normal DSH Go layout is on the same data
    # filesystem, so this path is only a safety net.
    if cp -p "$link_backing" "$link_tmp" 2>/dev/null; then
      [ -n "$APP_UID" ] && chown "$APP_UID:$APP_GID" "$link_tmp" 2>/dev/null
      mv -f "$link_tmp" "$link_path" 2>/dev/null || rm -f "$link_tmp" 2>/dev/null
    fi
  done
}

if [ -n "$MARKER" ] && [ -f "$MARKER" ]; then
  fresh=0
  marker_boot=""
  marker_uptime=""
  IFS=' ' read -r marker_boot marker_uptime < "$MARKER" 2>/dev/null || true
  boot_now=""
  IFS= read -r boot_now < /proc/sys/kernel/random/boot_id 2>/dev/null || boot_now=""
  up_now=""
  IFS=' ' read -r up_now _ < /proc/uptime 2>/dev/null || up_now=""
  up_now=${up_now%%.*}
  case "$marker_uptime" in
    ''|*[!0-9]*) marker_uptime="" ;;
  esac
  case "$up_now" in
    ''|*[!0-9]*) up_now="" ;;
  esac
  if [ -n "$marker_boot" ] && [ -n "$marker_uptime" ] && [ -n "$up_now" ] && [ -n "$boot_now" ]; then
    # The boot id catches a marker left over from before a reboot, where
    # /proc/uptime resets and an uptime-only check could look fresh forever.
    if [ "$marker_boot" = "$boot_now" ] && [ $((up_now - marker_uptime)) -le "$CACHE_TTL" ]; then
      fresh=1
    fi
  else
    marker_mtime=$(stat -c %Y "$MARKER" 2>/dev/null)
    now=$(date +%s)
    case "$marker_mtime" in
      ''|*[!0-9]*) fresh=0 ;;
      *)
        if [ $((now - marker_mtime)) -le "$CACHE_TTL" ]; then
          fresh=1
        fi
        ;;
    esac
  fi
  if [ "$fresh" = 1 ]; then
    # New backing ids change the link directory; new links that reuse an
    # existing id touch its .cnt sidecar. Normal file writes only change the
    # backing file's own mtime, which must not invalidate the cache.
    invalid=0
    [ "$BACK" -nt "$MARKER" ] && invalid=1
    if [ "$invalid" = 0 ]; then
      for sidecar in "$BACK"/*.cnt; do
        [ -e "$sidecar" ] || continue
        if [ "$sidecar" -nt "$MARKER" ]; then
          invalid=1
          break
        fi
      done
    fi
    if [ "$invalid" = 0 ]; then
      exit 0
    fi
  fi
fi

marker_tmp=""
if [ -n "$MARKER" ]; then
  mkdir -p "${MARKER%/*}" 2>/dev/null
  marker_tmp="$MARKER.tmp.$$"
  marker_boot=""
  IFS= read -r marker_boot < /proc/sys/kernel/random/boot_id 2>/dev/null || marker_boot=""
  marker_uptime=""
  IFS=' ' read -r marker_uptime _ < /proc/uptime 2>/dev/null || marker_uptime=""
  marker_uptime=${marker_uptime%%.*}
  case "$marker_uptime" in
    ''|*[!0-9]*) marker_uptime="" ;;
  esac
  if [ -n "$marker_boot" ] && [ -n "$marker_uptime" ]; then
    printf '%s %s\n' "$marker_boot" "$marker_uptime" > "$marker_tmp" 2>/dev/null
  else
    : > "$marker_tmp" 2>/dev/null
  fi
  if [ -f "$marker_tmp" ]; then
    chmod 600 "$marker_tmp" 2>/dev/null
  else
    marker_tmp=""
  fi
fi

TMPBASE=${TMPDIR:-/data/local/tmp}
link_list=$(mktemp "$TMPBASE/dsh-fake-links.XXXXXX" 2>/dev/null) || link_list=""
if [ -n "$link_list" ]; then
  $FIND "$ROOTFS" -xdev -type l -printf '%l\t%p\n' 2>/dev/null > "$link_list"
  find_rc=$?
  fix_from_list < "$link_list"
  rm -f "$link_list" 2>/dev/null
  if [ "$find_rc" -eq 0 ] && [ -n "$marker_tmp" ]; then
    mv -f "$marker_tmp" "$MARKER" 2>/dev/null || rm -f "$marker_tmp" 2>/dev/null
  else
    rm -f "$marker_tmp" 2>/dev/null
  fi
else
  # No writable temp dir: still fix links, just don't update the cache.
  $FIND "$ROOTFS" -xdev -type l -printf '%l\t%p\n' 2>/dev/null | fix_from_list
  rm -f "$marker_tmp" 2>/dev/null
fi

exit 0
