#!/system/bin/sh
STATEDIR=/data/adb/dsh-ksu-bridge
ROOTFS=/data/user/0/io.github.ccch1mneyyy.dsh_app/files/runtime/rootfs
CHAN=/data/user/0/io.github.ccch1mneyyy.dsh_app/files/runtime/dev-view/.dsh-root.v3
ROOTFS_CTX=""
if [ -d "$ROOTFS/usr/local/bin" ]; then
  ctx_line=$(/system/bin/ls -Zd "$ROOTFS/usr/local/bin" 2>/dev/null)
  ROOTFS_CTX=${ctx_line%% *}
  case "$ROOTFS_CTX" in
    u:object_r:*) ;;
    *) ROOTFS_CTX="" ;;
  esac
fi

pkill -f '/data/adb/modules/dsh-ksu-bridge/watchdog.sh' 2>/dev/null
pkill -f '/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh' 2>/dev/null
pkill -f '/data/adb/modules/dsh-ksu-bridge/boot-confirm.sh' 2>/dev/null
sleep 1

# The app-private channel holds job scripts, captured environment variables,
# and command output. Remove it with the module; transaction backups under
# STATEDIR are intentionally kept for recovery.
rm -rf "$CHAN" 2>/dev/null

# Remove the managed instruction block so a leftover note does not claim
# that the root bridge still exists.
AGENTS="$ROOTFS/root/.agents/AGENTS.md"
if [ -f "$AGENTS" ] && grep -F -q '<!-- dsh-root-bridge:v3.1:start -->' "$AGENTS" 2>/dev/null; then
  sed '/<!-- dsh-root-bridge:v3.1:start -->/,/<!-- dsh-root-bridge:v3.1:end -->/d' \
    "$AGENTS" > "$AGENTS.dsh-tmp" 2>/dev/null &&
    mv -f "$AGENTS.dsh-tmp" "$AGENTS" 2>/dev/null
  if [ -f "$AGENTS" ] && [ ! -s "$AGENTS" ]; then
    rm -f "$AGENTS"
  fi
  rmdir "$ROOTFS/root/.agents" 2>/dev/null
fi

# Remove the system-prompt plugin and its profile patch entry.
PATCH="$ROOTFS/root/.dsh/profiles/web/cordis.patch.yml"
for ver in v3.2 v3.3 v3.6; do
  if [ -f "$PATCH" ] && grep -F -x -q "# dsh-root-bridge:$ver:begin" "$PATCH" 2>/dev/null; then
    sed '/^# dsh-root-bridge:'"$ver"':begin$/,/^# dsh-root-bridge:'"$ver"':end$/d' \
      "$PATCH" > "$PATCH.dsh-tmp" 2>/dev/null &&
      mv -f "$PATCH.dsh-tmp" "$PATCH" 2>/dev/null
  fi
done
rm -rf "$ROOTFS/root/.dsh/root-bridge-prompt"

# Release staged bind mounts before the boot hook is removed.
if [ -f "$STATEDIR/overlay/manifest" ]; then
  while IFS= read -r target; do
    [ -n "$target" ] || continue
    umount "$target" 2>/dev/null
  done < "$STATEDIR/overlay/manifest"
fi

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
rm -rf "$STATEDIR/overlay"
rm -f "$STATEDIR/fake-links.marker"
rm -f "$STATEDIR/supervisor.lock" "$STATEDIR/worker.lock" \
  "$STATEDIR/service.log" "$STATEDIR/worker.log" "$STATEDIR/watchdog.log" \
  "$STATEDIR/worker.wake" "$STATEDIR/worker.wake.pid" "$STATEDIR/worker.state" \
  "$STATEDIR/worker.maint" "$STATEDIR/maintenance.stamp" \
  "$STATEDIR/accel-install.stamp" "$STATEDIR/security.state"
exit 0
