#!/system/bin/sh
STATEDIR=/data/adb/dsh-ksu-bridge
ROOTFS=/data/user/0/io.github.ccch1mneyyy.dsh_app/files/runtime/rootfs

pkill -f '/data/adb/modules/dsh-ksu-bridge/watchdog.sh' 2>/dev/null
pkill -f '/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh' 2>/dev/null
pkill -f '/data/adb/modules/dsh-ksu-bridge/boot-confirm.sh' 2>/dev/null
sleep 1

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
rm -rf "$ROOTFS/usr/local/lib/dshroot"
rm -rf "$STATEDIR/overlay"
rm -f "$STATEDIR/supervisor.lock" "$STATEDIR/worker.lock" \
  "$STATEDIR/service.log" "$STATEDIR/worker.log" "$STATEDIR/watchdog.log"
exit 0
