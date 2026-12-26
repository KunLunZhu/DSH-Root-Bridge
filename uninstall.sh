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
if [ -r "$MODDIR/lib/paths.sh" ]; then
  . "$MODDIR/lib/paths.sh"
fi
if command -v dsh_runtime_paths >/dev/null 2>&1 && dsh_runtime_paths; then
  [ -n "$ROOTFS" ] || ROOTFS=$DSH_ROOTFS
fi
CHAN_CANON=""
if [ -n "$ROOTFS" ]; then
  CHAN_CANON="$ROOTFS/root/$CHAN_NAME"
fi
[ -n "$CHAN" ] || CHAN=$CHAN_CANON
CHAN_LEGACY=""
if [ -n "${DSH_APPDIR:-}" ] && [ "$DSH_APPDIR/$CHAN_NAME" != "$CHAN" ]; then
  CHAN_LEGACY="$DSH_APPDIR/$CHAN_NAME"
fi
ROOTFS_OK=0
CHAN_OK=0
[ -n "$ROOTFS" ] && ROOTFS_OK=1
[ -n "$CHAN" ] && CHAN_OK=1
[ -n "$CHAN_CANON" ] && CHAN_OK=1
[ -n "$CHAN_LEGACY" ] && CHAN_OK=1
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

restore_empty_patch_array() {
  rep_file=$1
  [ -f "$rep_file" ] || return 0
  if [ -s "$rep_file" ] && \
     [ "$(tail -c 1 "$rep_file" 2>/dev/null | wc -l)" -eq 0 ]; then
    printf '\n' >> "$rep_file" 2>/dev/null
  fi
  if ! grep -q -v -E '^[[:space:]]*(#.*)?$' "$rep_file" 2>/dev/null; then
    printf '[]\n' >> "$rep_file" 2>/dev/null
  fi
  return 0
}

remove_prompt_patch_entries() {
  rppe_file=$1
  [ -f "$rppe_file" ] || return 0
  grep -F -q 'dsh-root-bridge-prompt' "$rppe_file" 2>/dev/null || return 0
  rppe_tmp="$rppe_file.dsh-remove.$$"
  if ! awk '
    function leading(s) { match(s, /^[ \t]*/); return RLENGTH }
    { line[NR] = $0 }
    END {
      for (i = 1; i <= NR; i++) {
        l = line[i]
        if (l ~ /^[ \t]*- id: dsh-root-bridge-prompt(-v2)?[ \t]*$/ && i < NR &&
            line[i + 1] ~ /^[ \t]*name: \/root\/\.dsh\/root-bridge-prompt\/index(-v2)?\.js[ \t]*$/) {
          drop[i] = 1
          drop[i + 1] = 1
          i++
        }
      }
      for (i = 1; i <= NR; i++) {
        if (drop[i]) continue
        l = line[i]
        if (l ~ /^[ \t]*- insert:[ \t]*$/) {
          j = i + 1
          while (j <= NR && (drop[j] || line[j] ~ /^[ \t]*(#.*)?$/)) j++
          if (j > NR || leading(line[j]) <= leading(l)) continue
        }
        print l
      }
    }
  ' "$rppe_file" > "$rppe_tmp" 2>/dev/null; then
    rm -f "$rppe_tmp" 2>/dev/null
    return 0
  fi
  if apply_ref_meta "$rppe_tmp" "$rppe_file" 2>/dev/null &&
     mv -f "$rppe_tmp" "$rppe_file" 2>/dev/null; then
    return 0
  fi
  rm -f "$rppe_tmp" 2>/dev/null
  return 0
}

pkill -f '/data/adb/modules/dsh-ksu-bridge/watchdog.sh' 2>/dev/null
pkill -f '/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh' 2>/dev/null
pkill -f '/data/adb/modules/dsh-ksu-bridge/boot-confirm.sh' 2>/dev/null
sleep 1

# The app-private channel holds job scripts, captured environment variables,
# and command output. Remove it with the module; transaction backups under
# STATEDIR are intentionally kept for recovery. Clean both the canonical
# rootfs channel and any legacy dev-view channel from before the upgrade.
remove_channel_dir() {
  rcd_path=$1
  [ -n "$rcd_path" ] || return 0
  case "$rcd_path" in /*) ;; *) return 0 ;; esac
  [ "${rcd_path##*/}" = "$CHAN_NAME" ] || return 0
  rm -rf "$rcd_path" 2>/dev/null
}
if [ "$CHAN_OK" = 1 ]; then
  remove_channel_dir "$CHAN"
  remove_channel_dir "$CHAN_CANON"
  remove_channel_dir "$CHAN_LEGACY"
fi

# Remove the managed instruction block so a leftover note does not claim
# that the root bridge still exists.
if [ "$ROOTFS_OK" = 1 ]; then
  AGENTS="$ROOTFS/root/.agents/AGENTS.md"
  if [ -f "$AGENTS" ] && \
     grep -F -q '<!-- dsh-root-bridge:v3.1:start -->' "$AGENTS" 2>/dev/null && \
     grep -F -q '<!-- dsh-root-bridge:v3.1:end -->' "$AGENTS" 2>/dev/null; then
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
      if grep -F -x -q "# dsh-root-bridge:$ver:begin" "$PATCH" 2>/dev/null || \
         grep -F -x -q "# dsh-root-bridge:$ver:end" "$PATCH" 2>/dev/null; then
        # Remove only the marker comments. The prompt row itself is removed
        # by matching its exact id/name pair, so other rows that DSH added to
        # the same insert list are preserved.
        sed -e '/^# dsh-root-bridge:'"$ver"':begin$/d' \
            -e '/^# dsh-root-bridge:'"$ver"':end$/d' \
          "$PATCH" > "$PATCH.dsh-tmp" 2>/dev/null &&
          apply_ref_meta "$PATCH.dsh-tmp" "$PATCH" &&
          mv -f "$PATCH.dsh-tmp" "$PATCH" 2>/dev/null
        rm -f "$PATCH.dsh-tmp" 2>/dev/null
      fi
    done
    remove_prompt_patch_entries "$PATCH"
    # The installer removes DSH's top-level `[]` before adding our entry.
    # If nothing but comments is left, restore an empty array so the profile
    # can still boot after the module is gone.
    restore_empty_patch_array "$PATCH"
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
