#!/system/bin/sh
# Install/repair the DSH chroot acceleration entry points inside the DSH Ubuntu
# rootfs. Called by the root worker; safe to run repeatedly.
#
# --layout-only just creates mount targets needed before the chroot probe.

PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin

MODE=full
if [ "${1:-}" = "--layout-only" ]; then
  MODE=layout
  shift
fi

SELF_DIR=${0%/*}
if [ "$SELF_DIR" = "$0" ]; then
  SELF_DIR=.
fi
POLICY_FILE=${DSH_ACCEL_POLICY_FILE:-$SELF_DIR/client/accel-policy}
HELPER="$SELF_DIR/bin/dsh-chroot-helper"

resolve_guest_path() {
  [ -x "$HELPER" ] || return 1
  "$HELPER" resolve --rootfs "$ROOTFS" --path "$1" 2>/dev/null
}

policy_command_names() {
  while IFS='|' read -r p_name p_rest; do
    case "$p_name" in
      ''|'#'*) continue ;;
    esac
    printf '%s\n' "$p_name"
  done < "$POLICY_FILE"
}

ROOTFS=${1:-}
APP_UID=${2:-}
APP_GID=${3:-}
[ -n "$ROOTFS" ] && [ -n "$APP_UID" ] && [ -n "$APP_GID" ] || {
  echo "accel-install: missing arguments" >&2
  exit 2
}

SHIM_DIR="$ROOTFS/usr/local/lib/dsh-accel"
REAL_DIR="$SHIM_DIR/real"
LOCAL_BIN="$ROOTFS/usr/local/bin"
SHIM_GUEST=/usr/local/lib/dsh-accel/shim
ROOTFS_CTX=""

detect_rootfs_ctx() {
  [ -n "$ROOTFS_CTX" ] && return 0
  [ -d "$ROOTFS/usr/local/bin" ] || return 0
  ctx_line=$(/system/bin/ls -Zd "$ROOTFS/usr/local/bin" 2>/dev/null)
  ROOTFS_CTX=${ctx_line%% *}
  case "$ROOTFS_CTX" in
    u:object_r:*) ;;
    *) ROOTFS_CTX="" ;;
  esac
  return 0
}

chcon_paths() {
  detect_rootfs_ctx
  [ -n "$ROOTFS_CTX" ] || return 0
  /system/bin/chcon -h "$ROOTFS_CTX" "$@" 2>/dev/null
  return 0
}

for dir in sdcard storage system apex; do
  mkdir -p "$ROOTFS/$dir" 2>/dev/null
  chown "$APP_UID:$APP_GID" "$ROOTFS/$dir" 2>/dev/null
  chcon_paths "$ROOTFS/$dir"
done

[ "$MODE" = layout ] && exit 0

[ -r "$POLICY_FILE" ] || {
  echo "accel-install: missing policy file: $POLICY_FILE" >&2
  exit 1
}
POLICY_NAMES=$(policy_command_names)

[ -d "$LOCAL_BIN" ] || mkdir -p "$LOCAL_BIN" 2>/dev/null
mkdir -p "$SHIM_DIR" "$REAL_DIR" 2>/dev/null || exit 1
chown "$APP_UID:$APP_GID" "$SHIM_DIR" "$REAL_DIR" 2>/dev/null
chmod 0755 "$SHIM_DIR" "$REAL_DIR" 2>/dev/null
chcon_paths "$SHIM_DIR" "$REAL_DIR"

if [ -f "$ROOTFS/usr/local/lib/dsh-accel/shim" ]; then
  chmod 0755 "$SHIM_DIR/shim" 2>/dev/null
  chown "$APP_UID:$APP_GID" "$SHIM_DIR/shim" 2>/dev/null
  chcon_paths "$SHIM_DIR/shim"
else
  echo "accel-install: missing shim source" >&2
  exit 1
fi

# Names that are commonly syscall heavy and finish on their own. The shim
# classifies subcommands; unknown subcommands stay in proot.
for name in $POLICY_NAMES; do
  cur="$LOCAL_BIN/$name"

  if [ -L "$cur" ] && [ "$(readlink "$cur" 2>/dev/null)" = "$SHIM_GUEST" ]; then
    [ -s "$REAL_DIR/$name.target" ] && continue
    rm -f "$cur" 2>/dev/null
  fi

  if [ -e "$cur" ] || [ -L "$cur" ]; then
    if [ -L "$cur" ]; then
      target=$(resolve_guest_path "/usr/local/bin/$name") || target=""
      [ -n "$target" ] || continue
      [ -x "$ROOTFS$target" ] || continue
      printf '%s\n' "$target" > "$REAL_DIR/$name.target" || continue
      printf '%s\n' "local-link" > "$REAL_DIR/$name.mode" || continue
    elif [ -f "$cur" ]; then
      mv -f "$cur" "$REAL_DIR/$name.bin" 2>/dev/null || continue
      printf '%s\n' "/usr/local/lib/dsh-accel/real/$name.bin" > "$REAL_DIR/$name.target" || continue
      printf '%s\n' "local-file" > "$REAL_DIR/$name.mode" || continue
    else
      continue
    fi
    chown "$APP_UID:$APP_GID" "$REAL_DIR/$name.target" "$REAL_DIR/$name.mode" 2>/dev/null
    chmod 0644 "$REAL_DIR/$name.target" "$REAL_DIR/$name.mode" 2>/dev/null
    ln -s "$SHIM_GUEST" "$cur.new.$$" 2>/dev/null &&
      mv -f "$cur.new.$$" "$cur" 2>/dev/null || {
        rm -f "$cur.new.$$" 2>/dev/null
        continue
      }
    chown -h "$APP_UID:$APP_GID" "$cur" 2>/dev/null
    continue
  fi

  for dir in /usr/bin /bin /usr/sbin /sbin; do
    [ -x "$ROOTFS$dir/$name" ] || continue
    target=$(resolve_guest_path "$dir/$name") || target=""
    [ -n "$target" ] || target="$dir/$name"
    [ -x "$ROOTFS$target" ] || continue
    printf '%s\n' "$target" > "$REAL_DIR/$name.target" || continue
    printf '%s\n' "shadow" > "$REAL_DIR/$name.mode" || continue
    chown "$APP_UID:$APP_GID" "$REAL_DIR/$name.target" "$REAL_DIR/$name.mode" 2>/dev/null
    chmod 0644 "$REAL_DIR/$name.target" "$REAL_DIR/$name.mode" 2>/dev/null
    ln -s "$SHIM_GUEST" "$cur.new.$$" 2>/dev/null &&
      mv -f "$cur.new.$$" "$cur" 2>/dev/null || {
        rm -f "$cur.new.$$" 2>/dev/null
        continue
      }
    chown -h "$APP_UID:$APP_GID" "$cur" 2>/dev/null
    break
  done
done

detect_rootfs_ctx
if [ -n "$ROOTFS_CTX" ]; then
  /system/bin/chcon -R "$ROOTFS_CTX" "$SHIM_DIR" 2>/dev/null
  chcon_paths "$REAL_DIR"
  for name in $POLICY_NAMES; do
    cur="$LOCAL_BIN/$name"
    if [ -L "$cur" ] && [ "$(readlink "$cur" 2>/dev/null)" = "$SHIM_GUEST" ]; then
      chcon_paths "$cur"
    fi
  done
fi

exit 0
