#!/system/bin/sh
# DSH Go's proot/tawcroot represents hard links as symlinks whose target is
# "tawcroot:link:<id>", with the real data in runtime/tawcroot/link/<id>.
# chroot cannot resolve that private target. Before a chroot job we replace
# each such symlink with a real hard link to the backing file (atomic rename),
# which preserves POSIX hard-link semantics for both proot and chroot.

ROOTFS=${1:-}
APP_UID=${2:-}
APP_GID=${3:-}
[ -n "$ROOTFS" ] && [ -d "$ROOTFS" ] || exit 0
ROOTFS=${ROOTFS%/}
PARENT=${ROOTFS%/*}
BACK="$PARENT/tawcroot/link"
[ -d "$BACK" ] || exit 0

FIND=/system/bin/find
TAB=$(printf '\t')

$FIND "$ROOTFS" -xdev -type l -printf '%l\t%p\n' 2>/dev/null |
while IFS="$TAB" read -r target path; do
  case "$target" in
    tawcroot:link:*) ;;
    *) continue ;;
  esac
  id=${target#tawcroot:link:}
  case "$id" in
    ''|*[!A-Za-z0-9._-]*) continue ;;
  esac
  backing="$BACK/$id"
  [ -f "$backing" ] || continue
  tmp="${path}.dshfix.$$"
  rm -f "$tmp" 2>/dev/null
  if ln "$backing" "$tmp" 2>/dev/null && mv -f "$tmp" "$path" 2>/dev/null; then
    continue
  fi
  rm -f "$tmp" 2>/dev/null
  # Cross-filesystem fallback; the normal DSH Go layout is on the same data
  # filesystem, so this path is only a safety net.
  if cp -p "$backing" "$tmp" 2>/dev/null; then
    [ -n "$APP_UID" ] && chown "$APP_UID:$APP_GID" "$tmp" 2>/dev/null
    mv -f "$tmp" "$path" 2>/dev/null || rm -f "$tmp" 2>/dev/null
  fi
done

exit 0
