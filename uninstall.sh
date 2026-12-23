#!/system/bin/sh
PATH=/system/bin:/system/xbin:/data/adb/ksu/bin:/vendor/bin
STATEDIR=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
case "$0" in
  */*) MODDIR=${0%/*} ;;
  *) MODDIR=/data/adb/modules/dsh-ksu-bridge ;;
esac
CHAN_NAME=${DSH_ROOT_CHANNEL_NAME:-.dsh-root.v3}
ROOTFS=""
CHAN=""
if [ -L "$STATEDIR/rootfs" ]; then
  ROOTFS=$(readlink -f "$STATEDIR/rootfs" 2>/dev/null) || ROOTFS=""
fi
if [ -L "$STATEDIR/channel" ]; then
  CHAN=$(readlink -f "$STATEDIR/channel" 2>/dev/null) || CHAN=""
fi
if [ -z "$ROOTFS" ] || [ -z "$CHAN" ]; then
  if [ -r "$MODDIR/lib/paths.sh" ]; then
    . "$MODDIR/lib/paths.sh"
  fi
  if command -v dsh_runtime_paths >/dev/null 2>&1 && dsh_runtime_paths; then
    [ -n "$ROOTFS" ] || ROOTFS=$DSH_ROOTFS
    [ -n "$CHAN" ] || CHAN="$DSH_APPDIR/$CHAN_NAME"
  fi
fi
ROOTFS_OK=0
CHAN_OK=0
[ -n "$ROOTFS" ] && ROOTFS_OK=1
[ -n "$CHAN" ] && CHAN_OK=1
ROOTFS_CTX=""
if [ "$ROOTFS_OK" = 1 ] && [ -d "$ROOTFS/usr/local/bin" ]; then
  ctx_line=$(/system/bin/ls -Zd "$ROOTFS/usr/local/bin" 2>/dev/null)
  ROOTFS_CTX=${ctx_line%% *}
  case "$ROOTFS_CTX" in
    u:object_r:*) ;;
    *) ROOTFS_CTX="" ;;
  esac
fi

# Rewriting a rootfs file must keep the App UID's ownership/mode/context so
# DSH Go can still edit its profile patch files after the module is removed.
apply_ref_meta() {
  arm_dst=$1
  arm_ref=$2
  arm_uid=$(stat -c %u "$arm_ref" 2>/dev/null) || return 1
  arm_gid=$(stat -c %g "$arm_ref" 2>/dev/null) || return 1
  arm_mode=$(stat -c %a "$arm_ref" 2>/dev/null) || return 1
  arm_ctx=$(stat -c %C "$arm_ref" 2>/dev/null) || arm_ctx=""
  chown "$arm_uid:$arm_gid" "$arm_dst" 2>/dev/null || return 1
  chmod "$arm_mode" "$arm_dst" 2>/dev/null || return 1
  case "$arm_ctx" in
    ''|'?') ;;
    *)
      arm_dst_ctx=$(stat -c %C "$arm_dst" 2>/dev/null) || arm_dst_ctx=""
      [ "$arm_dst_ctx" = "$arm_ctx" ] ||
        /system/bin/chcon "$arm_ctx" "$arm_dst" 2>/dev/null || return 1
      ;;
  esac
  return 0
}

pkill -f '/data/adb/modules/dsh-ksu-bridge/watchdog.sh' 2>/dev/null
pkill -f '/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh' 2>/dev/null
pkill -f '/data/adb/modules/dsh-ksu-bridge/boot-confirm.sh' 2>/dev/null
sleep 1

# The app-private channel holds job scripts, captured environment variables,
# and command output. Remove it with the module; transaction backups under
# STATEDIR are intentionally kept for recovery.
if [ "$CHAN_OK" = 1 ]; then
  rm -rf "$CHAN" 2>/dev/null
fi

# Remove the managed instruction block so a leftover note does not claim
# that the root bridge still exists.
if [ "$ROOTFS_OK" = 1 ]; then
  AGENTS="$ROOTFS/root/.agents/AGENTS.md"
  if [ -f "$AGENTS" ] && grep -F -q '<!-- dsh-root-bridge:v3.1:start -->' "$AGENTS" 2>/dev/null; then
    sed '/<!-- dsh-root-bridge:v3.1:start -->/,/<!-- dsh-root-bridge:v3.1:end -->/d' \
      "$AGENTS" > "$AGENTS.dsh-tmp" 2>/dev/null &&
      apply_ref_meta "$AGENTS.dsh-tmp" "$AGENTS" &&
      mv -f "$AGENTS.dsh-tmp" "$AGENTS" 2>/dev/null
    rm -f "$AGENTS.dsh-tmp" 2>/dev/null
    if [ -f "$AGENTS" ] && [ ! -s "$AGENTS" ]; then
      rm -f "$AGENTS"
    fi
    rmdir "$ROOTFS/root/.agents" 2>/dev/null
  fi
fi

# Remove the system-prompt plugin and its patch entries from every profile.
if [ "$ROOTFS_OK" = 1 ]; then
  for PATCH in "$ROOTFS"/root/.dsh/profiles/*/cordis.patch.yml; do
    [ -f "$PATCH" ] || continue
    for ver in v3.2 v3.3 v3.6 v3.17; do
      if grep -F -x -q "# dsh-root-bridge:$ver:begin" "$PATCH" 2>/dev/null; then
        # Remove only the prompt insert and marker comments. A v3.3 block can
        # contain user profile entries after the prompt; deleting the whole
        # block would wipe them.
        sed -e '/^[[:space:]]*- insert:[[:space:]]*$/{N;N;/dsh-root-bridge-prompt/d;}' \
            -e '/^# dsh-root-bridge:'"$ver"':begin$/d' \
            -e '/^# dsh-root-bridge:'"$ver"':end$/d' \
          "$PATCH" > "$PATCH.dsh-tmp" 2>/dev/null &&
          apply_ref_meta "$PATCH.dsh-tmp" "$PATCH" &&
          mv -f "$PATCH.dsh-tmp" "$PATCH" 2>/dev/null
        rm -f "$PATCH.dsh-tmp" 2>/dev/null
      fi
    done
  done
  rm -rf "$ROOTFS/root/.dsh/root-bridge-prompt"
fi

# Release staged bind mounts before the boot hook is removed.
if [ -f "$STATEDIR/overlay/manifest" ]; then
  while IFS= read -r target; do
    [ -n "$target" ] || continue
    umount "$target" 2>/dev/null
  done < "$STATEDIR/overlay/manifest"
fi

if [ "$ROOTFS_OK" = 1 ]; then
  rm -f "$ROOTFS/usr/local/bin/dsh-root"
  rm -f "$ROOTFS/usr/local/bin/dsh-apply"
  rm -f "$ROOTFS/usr/local/bin/dsh-chroot"
  rm -f "$ROOTFS/usr/local/bin/dsh-run"
  rm -rf "$ROOTFS/usr/local/lib/dshroot"

  # Restore commands shadowed by the acceleration shim.
  ACCEL="$ROOTFS/usr/local/lib/dsh-accel"
  if [ -d "$ACCEL/real" ]; then
    for meta in "$ACCEL"/real/*.target; do
      [ -f "$meta" ] || continue
      base=${meta##*/}
      name=${base%.target}
      case "$name" in
        ''|*[!A-Za-z0-9._-]*) continue ;;
      esac
      cur="$ROOTFS/usr/local/bin/$name"
      target=$(cat "$meta" 2>/dev/null)
      mode=$(cat "$ACCEL/real/$name.mode" 2>/dev/null)
      [ -L "$cur" ] && [ "$(readlink "$cur" 2>/dev/null)" = "/usr/local/lib/dsh-accel/shim" ] || continue
      case "$mode" in
        local-link)
          rm -f "$cur" 2>/dev/null
          if [ -n "$target" ] && ln -s "$target" "$cur" 2>/dev/null; then
            [ -n "$ROOTFS_CTX" ] && /system/bin/chcon -h "$ROOTFS_CTX" "$cur" 2>/dev/null
          fi
          ;;
        local-file)
          if [ -f "$ACCEL/real/$name.bin" ]; then
            rm -f "$cur" 2>/dev/null
            mv -f "$ACCEL/real/$name.bin" "$cur" 2>/dev/null
            [ -n "$ROOTFS_CTX" ] && /system/bin/chcon -h "$ROOTFS_CTX" "$cur" 2>/dev/null
          fi
          ;;
        *)
          rm -f "$cur" 2>/dev/null
          ;;
      esac
    done
  fi
  rm -rf "$ACCEL"
  for d in sdcard storage system apex; do
    rmdir "$ROOTFS/$d" 2>/dev/null
  done
fi
rm -rf "$STATEDIR/overlay"
rm -f "$STATEDIR/channel" "$STATEDIR/busybox" "$STATEDIR/rootfs"
rm -f "$STATEDIR/fake-links.marker"
rm -f "$STATEDIR/supervisor.lock" "$STATEDIR/worker.lock" \
  "$STATEDIR/service.log" "$STATEDIR/worker.log" "$STATEDIR/watchdog.log" \
  "$STATEDIR/worker.wake" "$STATEDIR/worker.wake.pid" "$STATEDIR/worker.tick" \
  "$STATEDIR/worker.state" \
  "$STATEDIR/worker.maint" "$STATEDIR/maintenance.stamp" \
  "$STATEDIR/accel-install.stamp" "$STATEDIR/security.state"
exit 0
