#!/system/bin/sh
# DSH Go's proot/tawcroot represents hard links as symlinks whose target is
# "tawcroot:link:<id>", with the real data in runtime/tawcroot/link/<id>.
# chroot cannot resolve that private target. Before a chroot job we replace
# each such symlink with a real hard link to the backing file (atomic rename),
# which preserves POSIX hard-link semantics for both proot and chroot.
#
# The rootfs is large, so a full scan is cached in a marker file. The cache
# is long-lived: it is invalidated only by a rootfs replacement or by a
# tawcroot store mutation (new link directory entries, .cnt sidecars, or the
# crash-recovery intent/work/tmp state). It is not tied to a boot id or TTL.
# A successful scan writes the marker atomically and back-dates it to the
# scan start, so a link created during the scan invalidates the next check.

PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
NL='
'

ROOTFS=${1:-}
APP_UID=${2:-}
APP_GID=${3:-}
MARKER=${4:-${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}/fake-links.marker}
[ -n "$ROOTFS" ] && [ -d "$ROOTFS" ] || exit 0
ROOTFS=${ROOTFS%/}
PARENT=${ROOTFS%/*}
STORE="$PARENT/tawcroot"
BACK="$STORE/link"
[ -d "$BACK" ] || exit 0

FIND=${DSH_FIND:-/system/bin/find}
TAB=$(printf '\t')
SCRIPT_DIR=${0%/*}
[ "$SCRIPT_DIR" = "$0" ] && SCRIPT_DIR=.
HELPER=${DSH_FIX_HELPER:-$SCRIPT_DIR/bin/dsh-chroot-helper}
TMPBASE=${TMPDIR:-/data/local/tmp}

marker_tmp=""
link_list=""
scan_ref=""
cleanup_tmp() {
  [ -n "$marker_tmp" ] && rm -f "$marker_tmp" 2>/dev/null
  [ -n "$link_list" ] && rm -f "$link_list" 2>/dev/null
  [ -n "$scan_ref" ] && rm -f "$scan_ref" 2>/dev/null
}
trap cleanup_tmp EXIT INT TERM HUP

fix_fake_link() {
  ffl_target=$1
  ffl_path=$2
  case "$ffl_target" in
    tawcroot:link:*) ;;
    *) return 0 ;;
  esac
  ffl_id=${ffl_target#tawcroot:link:}
  case "$ffl_id" in
    ''|.|..|*[!A-Za-z0-9._-]*) return 0 ;;
  esac
  ffl_backing="$BACK/$ffl_id"
  [ -f "$ffl_backing" ] || return 0
  ffl_tmp="${ffl_path}.dshfix.$$"
  rm -f "$ffl_tmp" 2>/dev/null
  if ln "$ffl_backing" "$ffl_tmp" 2>/dev/null && mv -f "$ffl_tmp" "$ffl_path" 2>/dev/null; then
    return 0
  fi
  rm -f "$ffl_tmp" 2>/dev/null
  # Cross-filesystem fallback; the normal DSH Go layout is on the same data
  # filesystem, so this path is only a safety net.
  if cp -p "$ffl_backing" "$ffl_tmp" 2>/dev/null; then
    [ -n "$APP_UID" ] && chown "$APP_UID:$APP_GID" "$ffl_tmp" 2>/dev/null
    mv -f "$ffl_tmp" "$ffl_path" 2>/dev/null || rm -f "$ffl_tmp" 2>/dev/null
  fi
}

fix_from_list() {
  while IFS="$TAB" read -r link_target link_path; do
    fix_fake_link "$link_target" "$link_path"
  done
}

fix_path_fake_link() {
  fpfl_path=$1
  [ -L "$fpfl_path" ] || return 0
  fpfl_target=$(readlink "$fpfl_path" 2>/dev/null) || return 0
  fix_fake_link "$fpfl_target" "$fpfl_path"
}

fix_probe_paths() {
  # Only the few paths chroot-run.sh touches during probing. This keeps the
  # probe independent of a full rootfs scan without ever blocking worker ready.
  for fp in /bin/sh /bin/bash /bin/dash /bin/id /bin/ls /bin/dpkg \
            /usr/bin/sh /usr/bin/bash /usr/bin/dash /usr/bin/id /usr/bin/ls /usr/bin/dpkg \
            /usr/bin/env /bin/true /usr/bin/true /sbin/chroot /usr/sbin/chroot \
            /bin/chroot /usr/bin/chroot; do
    fix_path_fake_link "$ROOTFS$fp"
  done
  return 0
}

rootfs_stamp() {
  rfs_out=$(stat -c '%d:%i' "$ROOTFS" "$ROOTFS/usr/bin/dpkg" 2>/dev/null)
  rfs_root=${rfs_out%%"$NL"*}
  rfs_dpkg=""
  case "$rfs_out" in
    *"$NL"*) rfs_dpkg=${rfs_out#*"$NL"} ;;
  esac
  rfs_dpkg=${rfs_dpkg%%"$NL"*}
  [ -n "$rfs_root" ] || rfs_root=0:0
  [ -n "$rfs_dpkg" ] || rfs_dpkg=0:0
  printf '%s:%s\n' "$rfs_root" "$rfs_dpkg"
}

cleanup_stale_temps() {
  for cst in "$MARKER".tmp.*; do
    [ -f "$cst" ] || continue
    cst_pid=${cst##*.}
    case "$cst_pid" in
      ''|*[!0-9]*) continue ;;
    esac
    kill -0 "$cst_pid" 2>/dev/null || rm -f "$cst" 2>/dev/null
  done
  for cst in "$MARKER".scan.*; do
    [ -f "$cst" ] || continue
    cst_pid=${cst##*.}
    case "$cst_pid" in
      ''|*[!0-9]*) continue ;;
    esac
    kill -0 "$cst_pid" 2>/dev/null || rm -f "$cst" 2>/dev/null
  done
  cst_now=""
  for cst in "$TMPBASE"/dsh-fake-links.*; do
    [ -f "$cst" ] || continue
    [ -n "$cst_now" ] || cst_now=$(date +%s)
    cst_mtime=$(stat -c %Y "$cst" 2>/dev/null)
    case "$cst_mtime" in
      ''|*[!0-9]*) cst_mtime=0 ;;
    esac
    if [ $((cst_now - cst_mtime)) -gt 60 ]; then
      rm -f "$cst" 2>/dev/null
    fi
  done
}
cleanup_stale_temps

if [ "${DSH_FIX_PROBE_PATHS:-0}" = 1 ]; then
  fix_probe_paths
  exit 0
fi

marker_stamp=""
if [ -f "$MARKER" ]; then
  IFS= read -r marker_line < "$MARKER" 2>/dev/null || true
  case "$marker_line" in
    "3 "*) marker_stamp=${marker_line#3 } ;;
  esac
fi

if [ -n "$marker_stamp" ] && [ "$marker_stamp" = "$(rootfs_stamp)" ]; then
  cache_invalid=0
  # New token objects change the link directory. Reusing an existing token
  # updates its .cnt sidecar. Intent/work/tmp cover tawcroot crash recovery
  # publishing a token name without a new object.
  [ "$STORE" -nt "$MARKER" ] && cache_invalid=1
  [ "$BACK" -nt "$MARKER" ] && cache_invalid=1
  for cst_path in "$STORE/intent" "$STORE/work" "$STORE/tmp"; do
    [ -e "$cst_path" ] && [ "$cst_path" -nt "$MARKER" ] && cache_invalid=1
  done
  if [ "$cache_invalid" = 0 ]; then
    cnt_newer=$($FIND "$BACK" -maxdepth 1 -name '*.cnt' -newer "$MARKER" -print -quit 2>/dev/null)
    cnt_rc=$?
    [ -n "$cnt_newer" ] && cache_invalid=1
    [ "$cnt_rc" -ne 0 ] && cache_invalid=1
  fi
  if [ "$cache_invalid" = 0 ]; then
    exit 0
  fi
fi

scan_stamp=$(rootfs_stamp)
scan_ref="$MARKER.scan.$$"
mkdir -p "${MARKER%/*}" 2>/dev/null
: > "$scan_ref" 2>/dev/null || scan_ref=""
scan_ok=0
helper_supported=0
if [ "$HELPER" != "none" ] && [ -x "$HELPER" ]; then
  helper_ver=$("$HELPER" --version 2>/dev/null)
  case "$helper_ver" in
    "dsh-chroot-helper "*)
      helper_num=${helper_ver#dsh-chroot-helper }
      case "$helper_num" in
        ''|*[!0-9]*) helper_num=0 ;;
      esac
      [ "$helper_num" -ge 2 ] && helper_supported=1
      ;;
  esac
fi
if [ "$helper_supported" = 1 ]; then
  if [ -n "$APP_UID" ] && [ -n "$APP_GID" ]; then
    "$HELPER" fix-links --rootfs "$ROOTFS" --uid "$APP_UID" --gid "$APP_GID" && scan_ok=1
  else
    "$HELPER" fix-links --rootfs "$ROOTFS" && scan_ok=1
  fi
fi

if [ "$scan_ok" != 1 ] && [ "$helper_supported" != 1 ]; then
  # Fallback only for a missing or too-old helper. A supported helper that
  # failed mid-scan must not trigger a second full-rootfs traversal; no marker
  # is written so the next chroot job retries.
  link_list=$(mktemp "$TMPBASE/dsh-fake-links.XXXXXX" 2>/dev/null) || link_list=""
  if [ -n "$link_list" ]; then
    $FIND "$ROOTFS" -xdev -type l -printf '%l\t%p\n' 2>/dev/null > "$link_list"
    find_rc=$?
    fix_from_list < "$link_list"
    rm -f "$link_list" 2>/dev/null
    link_list=""
    [ "$find_rc" -eq 0 ] && scan_ok=1
  else
    # No writable temp dir: still fix links, just don't update the cache.
    $FIND "$ROOTFS" -xdev -type l -printf '%l\t%p\n' 2>/dev/null | fix_from_list
    # The pipeline hides find's status; leave the cache unset so a failed or
    # unverified scan is retried instead of being remembered forever.
    scan_ok=0
  fi
fi
[ "$scan_ok" = 1 ] || exit 0

# The rootfs changed underneath us; do not cache a mixed view.
[ "$(rootfs_stamp)" = "$scan_stamp" ] || exit 0

mkdir -p "${MARKER%/*}" 2>/dev/null
marker_tmp="$MARKER.tmp.$$"
if printf '3 %s\n' "$scan_stamp" > "$marker_tmp" 2>/dev/null &&
   chmod 600 "$marker_tmp" 2>/dev/null &&
   mv -f "$marker_tmp" "$MARKER" 2>/dev/null; then
  marker_tmp=""
  # Back-date to a nanosecond reference created at scan start so a link
  # created during the scan is detected by the next cache check without
  # falsely invalidating metadata written earlier in the same second.
  [ -n "$scan_ref" ] && touch -r "$scan_ref" "$MARKER" 2>/dev/null || true
else
  rm -f "$marker_tmp" 2>/dev/null
  marker_tmp=""
fi
[ -n "$scan_ref" ] && rm -f "$scan_ref" 2>/dev/null
scan_ref=""
exit 0
