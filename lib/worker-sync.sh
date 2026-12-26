# shellcheck shell=sh
# worker-sync.sh — channel sync, chroot probes, accel shims and periodic maintenance.
# Sourced by dsh-rootd.sh. Defines functions only; never starts a worker.
# DESIGN RED LINE: chroot probes and shim installation stay serial in the worker.

install_clients() {
  ic_force=${1:-0}
  [ -d "$ROOTFS/usr/local/bin" ] || return 0
  [ -d "$ROOTFS/usr/local/lib/dshroot" ] || mkdir -p "$ROOTFS/usr/local/lib/dshroot" 2>/dev/null || return 0
  chcon_rootfs_paths "$ROOTFS/usr/local/lib/dshroot"

  for name in dsh-root dsh-apply dsh-chroot dsh-run; do
    src="$MODDIR/client/$name"
    dst="$ROOTFS/usr/local/bin/$name"
    [ -f "$src" ] || continue
    if [ "$ic_force" = "1" ] || [ ! -x "$dst" ]; then
      cp "$src" "$dst.new.$$" 2>/dev/null &&
        chmod 0755 "$dst.new.$$" &&
        mv "$dst.new.$$" "$dst" 2>/dev/null
      chcon_rootfs_paths "$dst"
    fi
  done

  for name in lib.sh accel.sh accel-policy; do
    src="$MODDIR/client/$name"
    dst="$ROOTFS/usr/local/lib/dshroot/$name"
    if [ -f "$src" ] && { [ "$ic_force" = "1" ] || [ ! -f "$dst" ]; }; then
      cp "$src" "$dst.new.$$" 2>/dev/null &&
        chmod 0644 "$dst.new.$$" &&
        mv "$dst.new.$$" "$dst" 2>/dev/null
      chcon_rootfs_paths "$dst"
    fi
  done

  [ -d "$ROOTFS/usr/local/lib/dsh-accel" ] || \
    mkdir -p "$ROOTFS/usr/local/lib/dsh-accel" 2>/dev/null
  src="$MODDIR/client/dsh-accel-shim"
  dst="$ROOTFS/usr/local/lib/dsh-accel/shim"
  if [ -f "$src" ] && { [ "$ic_force" = "1" ] || [ ! -f "$dst" ]; }; then
    cp "$src" "$dst.new.$$" 2>/dev/null &&
      chmod 0755 "$dst.new.$$" &&
      chown "$APP_UID:$APP_GID" "$dst.new.$$" 2>/dev/null &&
      mv "$dst.new.$$" "$dst" 2>/dev/null
    chcon_rootfs_paths "$dst"
  fi
}

preserve_install_meta() {
  pim_tmp=$1
  pim_ref=$2
  pim_uid=$(stat -c %u "$pim_ref" 2>/dev/null) || return 1
  pim_gid=$(stat -c %g "$pim_ref" 2>/dev/null) || return 1
  pim_mode=$(stat -c %a "$pim_ref" 2>/dev/null) || return 1
  pim_ctx=$(stat -c %C "$pim_ref" 2>/dev/null) || pim_ctx=""
  chown "$pim_uid:$pim_gid" "$pim_tmp" 2>/dev/null || return 1
  chmod "$pim_mode" "$pim_tmp" 2>/dev/null || return 1
  case "$pim_ctx" in
    ''|'?') ;;
    *)
      pim_tmp_ctx=$(stat -c %C "$pim_tmp" 2>/dev/null) || pim_tmp_ctx=""
      if [ "$pim_tmp_ctx" != "$pim_ctx" ] && [ -x /system/bin/chcon ]; then
        /system/bin/chcon -h "$pim_ctx" "$pim_tmp" 2>/dev/null || return 1
      fi
      ;;
  esac
  return 0
}

install_prompt_plugin() {
  ppp_force=${1:-0}
  [ -d "$ROOTFS/root/.dsh" ] || return 0
  ppp_src="$MODDIR/share/root-bridge-prompt.js"
  ppp_text_src="$MODDIR/share/root-bridge-prompt.txt"
  [ -f "$ppp_src" ] || return 0

  ppp_dir="$ROOTFS/root/.dsh/root-bridge-prompt"
  ppp_file="$ppp_dir/index-v2.js"
  ppp_text="$ppp_dir/prompt.txt"
  ppp_old_file="$ppp_dir/index.js"
  mkdir -p "$ppp_dir" 2>/dev/null || return 0
  chown "$APP_UID:$APP_UID" "$ppp_dir" 2>/dev/null
  chcon_rootfs_paths "$ppp_dir"
  if [ "$ppp_force" = "1" ] || [ ! -f "$ppp_file" ] || \
     ! grep -F -q 'dsh-root-bridge:v3.19.0:prompt' "$ppp_file" 2>/dev/null; then
    cp "$ppp_src" "$ppp_file.new.$$" 2>/dev/null &&
      chmod 0644 "$ppp_file.new.$$" &&
      chown "$APP_UID:$APP_UID" "$ppp_file.new.$$" 2>/dev/null &&
      mv -f "$ppp_file.new.$$" "$ppp_file" 2>/dev/null
    chcon_rootfs_paths "$ppp_file"
  fi
  [ -f "$ppp_file" ] || return 0

  if [ -f "$ppp_text_src" ]; then
    ppp_need_text=0
    [ "$ppp_force" = "1" ] && ppp_need_text=1
    [ -f "$ppp_text" ] || ppp_need_text=1
    [ "$ppp_need_text" = 0 ] && ! cmp -s "$ppp_text_src" "$ppp_text" 2>/dev/null && ppp_need_text=1
    if [ "$ppp_need_text" = 1 ]; then
      cp "$ppp_text_src" "$ppp_text.new.$$" 2>/dev/null &&
        chmod 0644 "$ppp_text.new.$$" &&
        chown "$APP_UID:$APP_UID" "$ppp_text.new.$$" 2>/dev/null &&
        mv -f "$ppp_text.new.$$" "$ppp_text" 2>/dev/null
      chcon_rootfs_paths "$ppp_text"
    fi
  fi

  # Patch every existing profile, not only "web". A new profile changes the
  # profiles directory mtime, which is part of maintenance_signature().
  # The plugin id/path change is deliberate: HMR watches patch files, and a
  # new id/path makes it replace the old in-memory plugin without a restart.
  ppp_installed=0
  for ppp_profile_dir in "$ROOTFS/root/.dsh/profiles"/*; do
    [ -d "$ppp_profile_dir" ] || continue
    ppp_profile=${ppp_profile_dir##*/}
    [ -n "$ppp_profile" ] || continue
    ppp_patch="$ppp_profile_dir/cordis.patch.yml"
    [ -f "$ppp_patch" ] || continue

    ppp_has_new=0
    ppp_has_old=0
    ppp_has_empty=0
    ppp_has_new_active=0
    grep -F -q 'id: dsh-root-bridge-prompt-v2' "$ppp_patch" 2>/dev/null && ppp_has_new=1
    grep -E -q '^[[:space:]]*- id: dsh-root-bridge-prompt-v2[[:space:]]*$' \
      "$ppp_patch" 2>/dev/null && ppp_has_new_active=1
    if grep -E -q '^[[:space:]]*- id: dsh-root-bridge-prompt[[:space:]]*$' "$ppp_patch" 2>/dev/null || \
       grep -F -q 'name: /root/.dsh/root-bridge-prompt/index.js' "$ppp_patch" 2>/dev/null; then
      ppp_has_old=1
    fi
    # DSH initializes a new profile patch with a top-level `[]`. Appending a
    # sequence entry after it makes the YAML invalid, so a standalone `[]`
    # must be removed when our insert entry is added. Files broken by older
    # module versions still have that `[]` before the prompt block; repair
    # them even when the new id/path is already present.
    grep -q -E '^\[[[:space:]]*\][[:space:]]*(#|$)' "$ppp_patch" 2>/dev/null && ppp_has_empty=1
    if [ "$ppp_has_new" = 1 ] && [ "$ppp_has_old" = 0 ] && [ "$ppp_has_empty" = 0 ]; then
      continue
    fi
    # A commented-out prompt entry next to a valid `[]` is a deliberately
    # disabled profile. Do not remove the empty array unless a live entry exists.
    if [ "$ppp_has_new" = 1 ] && [ "$ppp_has_new_active" = 0 ] && \
       [ "$ppp_has_old" = 0 ] && [ "$ppp_has_empty" = 1 ]; then
      continue
    fi

    mkdir -p "$STATEDIR/backups" 2>/dev/null
    ppp_backup_name=$(printf '%s' "$ppp_profile" | tr -c 'A-Za-z0-9._-' '_')
    cp -p "$ppp_patch" "$STATEDIR/backups/cordis.patch.yml.$ppp_backup_name.before-root-bridge" 2>/dev/null
    ppp_tmp="$ppp_patch.dsh-new.$$"
    cp -p "$ppp_patch" "$ppp_tmp" 2>/dev/null || cp "$ppp_patch" "$ppp_tmp" 2>/dev/null || continue

    if [ "$ppp_has_empty" = 1 ]; then
      ppp_rewrite="$ppp_tmp.dsh-empty.$$"
      sed -e '/^\[[[:space:]]*\][[:space:]]*#/d' \
          -e '/^\[[[:space:]]*\][[:space:]]*$/d' \
        "$ppp_tmp" > "$ppp_rewrite" 2>/dev/null || {
        rm -f "$ppp_tmp" "$ppp_rewrite"
        continue
      }
      mv -f "$ppp_rewrite" "$ppp_tmp" 2>/dev/null || {
        rm -f "$ppp_tmp" "$ppp_rewrite"
        continue
      }
    fi

    if [ "$ppp_has_old" = 1 ]; then
      ppp_rewrite="$ppp_tmp.dsh-rw.$$"
      sed -e 's#^\([[:space:]]*\)- id: dsh-root-bridge-prompt[[:space:]]*$#\1- id: dsh-root-bridge-prompt-v2#' \
          -e 's#^\([[:space:]]*\)name: /root/.dsh/root-bridge-prompt/index\.js[[:space:]]*$#\1name: /root/.dsh/root-bridge-prompt/index-v2.js#' \
          "$ppp_tmp" > "$ppp_rewrite" 2>/dev/null || {
        rm -f "$ppp_tmp" "$ppp_rewrite"
        continue
      }
      mv -f "$ppp_rewrite" "$ppp_tmp" 2>/dev/null || {
        rm -f "$ppp_tmp" "$ppp_rewrite"
        continue
      }
      if ! grep -F -q 'id: dsh-root-bridge-prompt-v2' "$ppp_tmp" 2>/dev/null || \
         ! grep -F -q 'name: /root/.dsh/root-bridge-prompt/index-v2.js' "$ppp_tmp" 2>/dev/null; then
        rm -f "$ppp_tmp"
        continue
      fi
    elif [ "$ppp_has_new" = 0 ]; then
      printf '\n# dsh-root-bridge:v3.17:begin\n- insert:\n    - id: dsh-root-bridge-prompt-v2\n      name: /root/.dsh/root-bridge-prompt/index-v2.js\n# dsh-root-bridge:v3.17:end\n' >> "$ppp_tmp" 2>/dev/null || {
        rm -f "$ppp_tmp"
        continue
      }
    fi
    preserve_install_meta "$ppp_tmp" "$ppp_patch" || {
      rm -f "$ppp_tmp"
      continue
    }
    mv -f "$ppp_tmp" "$ppp_patch" 2>/dev/null || {
      rm -f "$ppp_tmp"
      continue
    }
    chcon_rootfs_paths "$ppp_patch"
    ppp_installed=1
  done

  # Drop the old plugin file only after no profile references it.
  ppp_old_ref=0
  for ppp_profile_dir in "$ROOTFS/root/.dsh/profiles"/*; do
    ppp_patch="$ppp_profile_dir/cordis.patch.yml"
    [ -f "$ppp_patch" ] || continue
    if grep -E -q '^[[:space:]]*- id: dsh-root-bridge-prompt[[:space:]]*$' "$ppp_patch" 2>/dev/null || \
       grep -F -q 'name: /root/.dsh/root-bridge-prompt/index.js' "$ppp_patch" 2>/dev/null; then
      ppp_old_ref=1
      break
    fi
  done
  if [ "$ppp_old_ref" = 0 ] && [ -f "$ppp_old_file" ]; then
    rm -f "$ppp_old_file" 2>/dev/null
  fi
  [ "$ppp_installed" = 1 ] && log_msg "prompt plugin installed"
  return 0
}

channel_layout_ok() {
  [ -d "$CHAN" ] && [ -d "$QUEUE_ROOT" ] && [ -d "$QUEUE_CHROOT" ] &&
    [ -d "$RUNNING" ] && [ -d "$DONE" ]
}

sync_chroot_timeout_channel() {
  [ -d "$CHAN" ] || return 0
  [ -r "$STATEDIR/config/chroot-timeout" ] || return 0
  sct_raw=""
  IFS= read -r sct_raw < "$STATEDIR/config/chroot-timeout" 2>/dev/null || true
  case "$sct_raw" in
    ''|*[!0-9]*) return 0 ;;
  esac
  [ "$sct_raw" -ge 1 ] && [ "$sct_raw" -le 86400 ] || return 0
  sct_cur=""
  if [ -r "$CHAN/chroot-timeout" ]; then
    IFS= read -r sct_cur < "$CHAN/chroot-timeout" 2>/dev/null || true
  fi
  [ "$sct_cur" = "$sct_raw" ] && return 0
  sct_tmp="$CHAN/.chroot-timeout.$$"
  if printf '%s\n' "$sct_raw" > "$sct_tmp" 2>/dev/null &&
     chmod 0644 "$sct_tmp" 2>/dev/null &&
     mv -f "$sct_tmp" "$CHAN/chroot-timeout" 2>/dev/null; then
    return 0
  fi
  rm -f "$sct_tmp" 2>/dev/null
  return 0
}

remove_agents_note() {
  rag_file="$ROOTFS/root/.agents/AGENTS.md"
  [ -f "$rag_file" ] || return 0
  grep -F -q '<!-- dsh-root-bridge:v3.1:start -->' "$rag_file" 2>/dev/null || return 0
  grep -F -q '<!-- dsh-root-bridge:v3.1:end -->' "$rag_file" 2>/dev/null || return 0
  rag_tmp="$rag_file.dsh-remove.$$"
  sed '/<!-- dsh-root-bridge:v3.1:start -->/,/<!-- dsh-root-bridge:v3.1:end -->/d' \
    "$rag_file" > "$rag_tmp" 2>/dev/null || {
    rm -f "$rag_tmp"
    return 0
  }
  preserve_install_meta "$rag_tmp" "$rag_file" || {
    rm -f "$rag_tmp"
    return 0
  }
  mv -f "$rag_tmp" "$rag_file" 2>/dev/null || {
    rm -f "$rag_tmp"
    return 0
  }
  if [ ! -s "$rag_file" ]; then
    rm -f "$rag_file" 2>/dev/null
  fi
  rmdir "$ROOTFS/root/.agents" 2>/dev/null
  log_msg "legacy agents note removed"
  return 0
}

migrate_legacy_channel() {
  # Older module versions put the channel in DSH Go's dev-view directory
  # (tawcroot/Direct mode). The channel now lives under the Ubuntu rootfs so it
  # works in both tawcroot and classic proot. Move the old queue across on the
  # first start after upgrading; never overwrite an existing new channel.
  mlc_legacy=${LEGACY_CHAN:-}
  [ -n "$mlc_legacy" ] || return 0
  [ "$mlc_legacy" != "$CHAN" ] || return 0
  [ -d "$mlc_legacy" ] || return 0
  [ ! -e "$CHAN" ] && [ ! -L "$CHAN" ] || return 0
  if mv "$mlc_legacy" "$CHAN" 2>/dev/null; then
    log_msg "migrated legacy channel to $CHAN"
  else
    log_msg "could not migrate legacy channel: $mlc_legacy"
  fi
  return 0
}

setup_channel() {
  while [ ! -d "$ROOTFS/root" ]; do
    sleep 2
  done

  APP_UID=$(stat -c %u "$ROOTFS/root" 2>/dev/null)
  case "$APP_UID" in
    ''|*[!0-9]*) APP_UID=10337 ;;
  esac
  APP_GID=$(stat -c %g "$ROOTFS/root" 2>/dev/null)
  case "$APP_GID" in
    ''|*[!0-9]*) APP_GID=$APP_UID ;;
  esac
  refresh_app_groups
  detect_rootfs_context

  migrate_legacy_channel
  mkdir -p "$CHAN" "$QUEUE_ROOT" "$QUEUE_CHROOT" "$RUNNING" "$DONE" 2>/dev/null
  chown "$APP_UID:$APP_GID" "$CHAN" "$QUEUE_ROOT" "$QUEUE_CHROOT" 2>/dev/null
  chmod 0700 "$CHAN" "$QUEUE_ROOT" "$QUEUE_CHROOT" 2>/dev/null
  chown 0:0 "$RUNNING" "$DONE" 2>/dev/null
  chmod 0755 "$RUNNING" "$DONE" 2>/dev/null
  refresh_accel_channel
  sync_chroot_timeout_channel
  dsh_publish_state_aliases
}

detect_rootfs_context() {
  ROOTFS_CONTEXT=""
  [ -d "$ROOTFS/usr/local/bin" ] || return 0
  drc_line=$(/system/bin/ls -Zd "$ROOTFS/usr/local/bin" 2>/dev/null)
  ROOTFS_CONTEXT=${drc_line%% *}
  case "$ROOTFS_CONTEXT" in
    u:object_r:*) ;;
    *) ROOTFS_CONTEXT="" ;;
  esac
  return 0
}

chcon_rootfs_paths() {
  [ -n "$ROOTFS_CONTEXT" ] || detect_rootfs_context
  [ -n "$ROOTFS_CONTEXT" ] || return 0
  /system/bin/chcon -h "$ROOTFS_CONTEXT" "$@" 2>/dev/null
  return 0
}

accel_auto_enabled() {
  [ -r "$STATEDIR/config/accel" ] || return 0
  aae_value=""
  IFS= read -r aae_value < "$STATEDIR/config/accel" 2>/dev/null || true
  [ "$aae_value" = "0" ] && return 1
  return 0
}

refresh_accel_channel() {
  [ -d "$CHAN" ] || return 0
  if accel_auto_enabled; then
    rac_value=1
  else
    rac_value=0
  fi
  rac_cur=""
  [ -r "$ACCEL_MARKER" ] && IFS= read -r rac_cur < "$ACCEL_MARKER" 2>/dev/null || true
  [ "$rac_cur" = "$rac_value" ] && return 0
  rac_tmp="$CHAN/.accel.$$"
  if printf '%s\n' "$rac_value" > "$rac_tmp" 2>/dev/null &&
     chmod 0644 "$rac_tmp" 2>/dev/null &&
     mv -f "$rac_tmp" "$ACCEL_MARKER" 2>/dev/null; then
    return 0
  fi
  rm -f "$rac_tmp" 2>/dev/null
  return 0
}

detect_app_groups() {
  APP_GROUPS=""
  APP_PID=""
  [ -x "$BB" ] || return 0
  [ -n "$APP_UID" ] || return 0
  dsh_proc_root=${DSH_PROC_ROOT:-/proc}
  # Pick the lowest numeric PID among App processes. The App main process is
  # the oldest App-UID process; a transient proot/client command can have the
  # same UID/groups but exit immediately, leaving APP_PID stale and forcing
  # every app chroot job through the slower ownership/context fallback.
  dsh_groups_out=$("$BB" awk -v uid="$APP_UID" '
    /^Uid:/ { mine = ($2 == uid) }
    mine && /^Groups:/ {
      s = ""
      for (i = 2; i <= NF; i++) s = s (i > 2 ? "," : "") $i
      if (s != "") {
        f = FILENAME
        sub(/\/status$/, "", f)
        sub(/^.*\//, "", f)
        if (best_pid == "" || f + 0 < best_pid + 0) {
          best_pid = f
          best_groups = s
        }
      }
      mine = 0
    }
    END { if (best_pid != "") print best_pid ";" best_groups }
  ' "$dsh_proc_root"/[0-9]*/status 2>/dev/null)
  case "$dsh_groups_out" in
    *";"*)
      APP_PID=${dsh_groups_out%%;*}
      APP_GROUPS=${dsh_groups_out#*;}
      ;;
  esac
  case "$APP_PID" in ''|*[!0-9]*) APP_PID="" ;; esac
  case "$APP_GROUPS" in
    ''|*[!0-9,]*) APP_GROUPS="" ;;
  esac
}

detect_app_context() {
  APP_CONTEXT=""
  [ -n "$APP_PID" ] || return 1
  dsh_ctx_root=${DSH_PROC_ROOT:-/proc}
  dsh_ctx_file="$dsh_ctx_root/$APP_PID/attr/current"
  [ -r "$dsh_ctx_file" ] || return 1
  dsh_ctx=""
  # /proc/<pid>/attr/current has no trailing newline; read returns 1 at EOF.
  IFS= read -r dsh_ctx < "$dsh_ctx_file" 2>/dev/null || true
  [ -n "$dsh_ctx" ] || return 1
  case "$dsh_ctx" in
    u:r:*:s0*) ;;
    *) return 1 ;;
  esac
  case "$dsh_ctx" in
    u:r:ksu:s0*) return 1 ;;
  esac
  [ -n "$ROOTFS_CONTEXT" ] || detect_rootfs_context
  dsh_ctx_cat=${dsh_ctx#*:s0}
  dsh_root_cat=${ROOTFS_CONTEXT#*:s0}
  [ "$dsh_ctx_cat" = "$dsh_root_cat" ] || return 1
  APP_CONTEXT=$dsh_ctx
  return 0
}

# The app process can start after the worker (boot order, force-stop, profile
# restart). Never keep an empty supplementary-group list forever, and force a
# fresh app probe when the detected list changes. Keep the last known list if
# a transient scan finds no process.
refresh_app_groups() {
  rag_prev=$APP_GROUPS
  rag_prev_pid=$APP_PID
  detect_app_groups
  if [ -z "$APP_GROUPS" ] && [ -n "$rag_prev" ]; then
    APP_GROUPS=$rag_prev
    APP_PID=$rag_prev_pid
    APP_GROUPS_NEXT_CHECK=$((SECONDS + ${DSH_GROUPS_RESCAN_SECONDS:-300}))
    return 0
  fi
  if [ "$APP_GROUPS" != "$rag_prev" ]; then
    APP_CONTEXT=""
    [ -n "${CHROOT_READY:-}" ] && rm -f "$CHROOT_READY" 2>/dev/null
    if [ -n "$APP_GROUPS" ]; then
      log_msg "app supplementary groups detected: $APP_GROUPS"
    fi
  fi
  APP_GROUPS_NEXT_CHECK=$((SECONDS + ${DSH_GROUPS_RESCAN_SECONDS:-300}))
  return 0
}

install_chroot_layout() {
  [ -d "$ROOTFS" ] || return 1
  [ -f "$MODDIR/accel-install.sh" ] || return 1
  /system/bin/sh "$MODDIR/accel-install.sh" --layout-only "$ROOTFS" "$APP_UID" "$APP_GID" >/dev/null 2>&1
}

install_accel_shims() {
  [ -f "$CHROOT_READY" ] || return 0
  [ -f "$MODDIR/accel-install.sh" ] || return 0
  if /system/bin/sh "$MODDIR/accel-install.sh" "$ROOTFS" "$APP_UID" "$APP_GID" >>"$LOG" 2>&1; then
    ias_tmp="$ACCEL_STAMP.tmp.$$"
    if accel_stamp_value > "$ias_tmp" 2>/dev/null &&
       mv -f "$ias_tmp" "$ACCEL_STAMP" 2>/dev/null; then
      chmod 0600 "$ACCEL_STAMP" 2>/dev/null
    else
      rm -f "$ias_tmp" 2>/dev/null
    fi
    return 0
  fi
  return 1
}

accel_stamp_value() {
  asv_rootfs=$(rootfs_stamp)
  asv_files=""
  for asv_file in "$MODDIR/accel-install.sh" "$MODDIR/client/accel-policy" \
      "$MODDIR/client/dsh-accel-shim"; do
    [ -f "$asv_file" ] || continue
    asv_meta=$(stat -c '%s:%Y' "$asv_file" 2>/dev/null)
    asv_files="$asv_files $asv_file=$asv_meta"
  done
  printf '%s%s\n' "$asv_rootfs" "$asv_files"
}

ensure_accel_shims() {
  [ -f "$CHROOT_READY" ] || return 0
  [ -f "$MODDIR/accel-install.sh" ] || return 0
  eas_want=$(accel_stamp_value 2>/dev/null)
  eas_have=""
  [ -r "$ACCEL_STAMP" ] && IFS= read -r eas_have < "$ACCEL_STAMP" 2>/dev/null || true
  if [ -n "$eas_want" ] && [ "$eas_want" = "$eas_have" ] && \
     [ -x "$ROOTFS/usr/local/lib/dsh-accel/shim" ]; then
    return 0
  fi
  install_accel_shims
}

fix_rootfs_fake_links() {
  [ -d "$ROOTFS" ] || return 0
  [ -f "$MODDIR/fix-fake-links.sh" ] || return 0
  /system/bin/sh "$MODDIR/fix-fake-links.sh" "$ROOTFS" "$APP_UID" "$APP_GID" \
    "$STATEDIR/fake-links.marker" >>"$LOG" 2>&1
}

fix_probe_fake_links() {
  [ -d "$ROOTFS" ] || return 0
  [ -f "$MODDIR/fix-fake-links.sh" ] || return 0
  DSH_FIX_PROBE_PATHS=1 /system/bin/sh "$MODDIR/fix-fake-links.sh" \
    "$ROOTFS" "$APP_UID" "$APP_GID" "$STATEDIR/fake-links.marker" >>"$LOG" 2>&1
}

rootfs_stamp() {
  rfs_out=$(stat -c '%d %i' "$ROOTFS" "$ROOTFS/usr/bin/dpkg" 2>/dev/null)
  rfs_root=${rfs_out%%"$NL"*}
  rfs_dpkg_line=""
  case "$rfs_out" in
    *"$NL"*) rfs_dpkg_line=${rfs_out#*"$NL"} ;;
  esac
  rfs_dpkg_line=${rfs_dpkg_line%%"$NL"*}
  rfs_dev=${rfs_root%% *}
  rfs_ino=${rfs_root##* }
  case "$rfs_dev" in ''|*[!0-9]*) rfs_dev=0 ;; esac
  case "$rfs_ino" in ''|*[!0-9]*) rfs_ino=0 ;; esac
  rfs_dpkg=0
  if [ -n "$rfs_dpkg_line" ]; then
    rfs_dpkg=${rfs_dpkg_line##* }
    case "$rfs_dpkg" in ''|*[!0-9]*) rfs_dpkg=0 ;; esac
  fi
  printf '%s:%s:%s\n' "$rfs_dev" "$rfs_ino" "$rfs_dpkg"
}

chroot_marker_ok() {
  cmo_file=$1
  cmo_value=""
  [ -r "$cmo_file" ] && IFS= read -r cmo_value < "$cmo_file" 2>/dev/null || true
  [ -n "$cmo_value" ] && [ "$cmo_value" = "2 $(rootfs_stamp)" ]
}

chroot_app_marker_ok() {
  cam_file=$1
  cam_value=""
  [ -r "$cam_file" ] && IFS= read -r cam_value < "$cam_file" 2>/dev/null || true
  cam_want="2 $(rootfs_stamp)"
  [ -n "$APP_GROUPS" ] && cam_want="$cam_want $APP_GROUPS"
  [ -n "$cam_value" ] && [ "$cam_value" = "$cam_want" ]
}

write_chroot_marker() {
  wcm_file=$1
  wcm_stamp=$2
  wcm_groups=${3:-}
  wcm_tmp="$CHAN/.chroot-marker.$$"
  if [ -n "$wcm_groups" ]; then
    wcm_line="2 $wcm_stamp $wcm_groups"
  else
    wcm_line="2 $wcm_stamp"
  fi
  if printf '%s\n' "$wcm_line" > "$wcm_tmp" 2>/dev/null &&
     chmod 0644 "$wcm_tmp" 2>/dev/null &&
     mv -f "$wcm_tmp" "$wcm_file" 2>/dev/null; then
    return 0
  fi
  rm -f "$wcm_tmp" 2>/dev/null
  return 1
}

probe_prune_log() {
  ppl_file="$STATEDIR/chroot-probe.log"
  ppl_size=$(stat -c %s "$ppl_file" 2>/dev/null)
  case "$ppl_size" in
    ''|*[!0-9]*) ppl_size=0 ;;
  esac
  if [ "$ppl_size" -gt 16384 ]; then
    ppl_tmp="$STATEDIR/.chroot-probe-log.$$"
    tail -c 8192 "$ppl_file" > "$ppl_tmp" 2>/dev/null &&
      mv -f "$ppl_tmp" "$ppl_file" 2>/dev/null
    rm -f "$ppl_tmp" 2>/dev/null
  fi
  chmod 0600 "$ppl_file" 2>/dev/null
}

probe_log_line() {
  pll_text=$1
  {
    printf '=== %s ===\n' "$(date '+%Y-%m-%d %H:%M:%S')"
    printf '%s\n' "$pll_text"
  } >> "$STATEDIR/chroot-probe.log" 2>/dev/null
  probe_prune_log
}

probe_failure_reason() {
  pfr_file=$1
  pfr_line=$(grep -E 'dsh-(root-)?probe:' "$pfr_file" 2>/dev/null | tail -n 1)
  [ -n "$pfr_line" ] || pfr_line=$(tail -n 3 "$pfr_file" 2>/dev/null | tr '\n' ' ')
  pfr_line=$(printf '%s' "$pfr_line" | tr '\n\r\t' '   ' | cut -c1-240)
  [ -n "$pfr_line" ] || pfr_line="probe failed without output"
  printf '%s\n' "$pfr_line"
}

probe_chroot_prepare() {
  [ -d "$ROOTFS" ] || {
    probe_log_line "layout failed: rootfs missing: $ROOTFS"
    return 1
  }
  [ -f "$MODDIR/chroot-run.sh" ] || {
    probe_log_line "layout failed: chroot-run.sh missing"
    return 1
  }
  if ! install_chroot_layout; then
    probe_log_line "layout failed: accel-install.sh --layout-only failed"
    return 1
  fi
  # Never run the full rootfs scan while probing: worker ready and the root
  # channel must not wait for a large tawcroot store. Only fix the handful of
  # paths this probe itself executes; the full scan runs on the first chroot
  # job and is then cached long-term.
  fix_probe_fake_links
  return 0
}

probe_chroot_app() {
  pca_stamp=$(rootfs_stamp)
  pca_out="$STATEDIR/.chroot-probe.$$"
  if [ ! -d "$ROOTFS" ]; then
    pca_rc=126
    printf 'dsh-probe: rootfs missing: %s\n' "$ROOTFS" > "$pca_out"
  elif [ ! -f "$MODDIR/chroot-run.sh" ]; then
    pca_rc=126
    printf 'dsh-probe: chroot-run.sh missing\n' > "$pca_out"
  elif /system/bin/sh "$MODDIR/chroot-run.sh" --probe "$ROOTFS" "$APP_UID" "$APP_GID" "$APP_GROUPS" \
      >"$pca_out" 2>&1; then
    pca_rc=0
  else
    pca_rc=$?
  fi
  pca_out_text=$(cat "$pca_out" 2>/dev/null)
  probe_log_line "app probe rc=$pca_rc ${pca_out_text}"
  if [ "$pca_rc" -eq 0 ] && write_chroot_marker "$CHROOT_READY" "$pca_stamp" "$APP_GROUPS"; then
    rm -f "$pca_out" "$PROBE_APP_REASON" 2>/dev/null
    PROBE_APP_FAIL_LOGGED=0
    log_msg "chroot ready app uid=$APP_UID groups=$APP_GROUPS"
    install_accel_shims
    return 0
  fi
  if [ "$pca_rc" -eq 0 ]; then
    pca_reason="cannot write chroot-ready marker"
  else
    pca_reason=$(probe_failure_reason "$pca_out")
  fi
  rm -f "$CHROOT_READY" "$pca_out" 2>/dev/null
  printf '%s\n' "$pca_reason" > "$PROBE_APP_REASON" 2>/dev/null
  chmod 0600 "$PROBE_APP_REASON" 2>/dev/null
  if [ "$PROBE_APP_FAIL_LOGGED" != 1 ]; then
    PROBE_APP_FAIL_LOGGED=1
    log_msg "chroot app probe failed: $pca_reason"
  fi
  return 1
}

probe_chroot_root() {
  pcr_stamp=$(rootfs_stamp)
  pcr_out="$STATEDIR/.chroot-probe-root.$$"
  if [ ! -d "$ROOTFS" ]; then
    pcr_rc=126
    printf 'dsh-root-probe: rootfs missing: %s\n' "$ROOTFS" > "$pcr_out"
  elif [ ! -f "$MODDIR/chroot-run.sh" ]; then
    pcr_rc=126
    printf 'dsh-root-probe: chroot-run.sh missing\n' > "$pcr_out"
  elif /system/bin/sh "$MODDIR/chroot-run.sh" --probe-root "$ROOTFS" \
      >"$pcr_out" 2>&1; then
    pcr_rc=0
  else
    pcr_rc=$?
  fi
  pcr_out_text=$(cat "$pcr_out" 2>/dev/null)
  probe_log_line "root probe rc=$pcr_rc ${pcr_out_text}"
  if [ "$pcr_rc" -eq 0 ] && write_chroot_marker "$CHROOT_ROOT_READY" "$pcr_stamp"; then
    rm -f "$pcr_out" "$PROBE_ROOT_REASON" 2>/dev/null
    PROBE_ROOT_FAIL_LOGGED=0
    log_msg "chroot ready root (restricted uid=0)"
    return 0
  fi
  if [ "$pcr_rc" -eq 0 ]; then
    pcr_reason="cannot write chroot-root-ready marker"
  else
    pcr_reason=$(probe_failure_reason "$pcr_out")
  fi
  rm -f "$CHROOT_ROOT_READY" "$pcr_out" 2>/dev/null
  printf '%s\n' "$pcr_reason" > "$PROBE_ROOT_REASON" 2>/dev/null
  chmod 0600 "$PROBE_ROOT_REASON" 2>/dev/null
  if [ "$PROBE_ROOT_FAIL_LOGGED" != 1 ]; then
    PROBE_ROOT_FAIL_LOGGED=1
    log_msg "chroot root probe failed: $pcr_reason"
  fi
  return 1
}

probe_fail_both() {
  pfb_reason=$1
  rm -f "$CHROOT_READY" "$CHROOT_ROOT_READY" 2>/dev/null
  printf '%s\n' "$pfb_reason" > "$PROBE_APP_REASON" 2>/dev/null
  printf '%s\n' "$pfb_reason" > "$PROBE_ROOT_REASON" 2>/dev/null
  chmod 0600 "$PROBE_APP_REASON" "$PROBE_ROOT_REASON" 2>/dev/null
  if [ "$PROBE_APP_FAIL_LOGGED" != 1 ] || [ "$PROBE_ROOT_FAIL_LOGGED" != 1 ]; then
    PROBE_APP_FAIL_LOGGED=1
    PROBE_ROOT_FAIL_LOGGED=1
    log_msg "chroot probe failed: $pfb_reason"
  fi
}

probe_chroot() {
  if ! probe_chroot_prepare; then
    probe_fail_both "chroot layout preparation failed; see $STATEDIR/chroot-probe.log"
    return 1
  fi
  probe_chroot_app
  probe_chroot_root
  return 0
}

maintain_chroot_ready() {
  mcr_need_app=0
  mcr_need_root=0
  chroot_app_marker_ok "$CHROOT_READY" || mcr_need_app=1
  chroot_marker_ok "$CHROOT_ROOT_READY" || mcr_need_root=1
  if [ "$mcr_need_app" = 0 ] && [ "$mcr_need_root" = 0 ]; then
    return 0
  fi
  if ! probe_chroot_prepare; then
    probe_fail_both "chroot layout preparation failed; see $STATEDIR/chroot-probe.log"
    return 1
  fi
  [ "$mcr_need_app" = 1 ] && probe_chroot_app
  [ "$mcr_need_root" = 1 ] && probe_chroot_root
  return 0
}

maintenance_signature() {
  ms_out=$(stat -c '%n %d %i %s %Y' \
    "$ROOTFS" "$ROOTFS/usr/bin/dpkg" "$ROOTFS/root/.dsh/profiles" \
    "$ROOTFS"/root/.dsh/profiles/*/cordis.patch.yml \
    "$MODDIR/module.prop" "$MODDIR/dsh-rootd.sh" \
    "$MODDIR/lib/paths.sh" "$MODDIR/lib/worker-core.sh" "$MODDIR/lib/worker-sync.sh" "$MODDIR/lib/worker-job.sh" \
    "$MODDIR/share/root-bridge-prompt.js" "$MODDIR/share/root-bridge-prompt.txt" \
    "$MODDIR/client/lib.sh" "$MODDIR/client/accel.sh" "$MODDIR/client/accel-policy" \
    "$MODDIR/client/dsh-accel-shim" "$MODDIR/client/dsh-root" "$MODDIR/client/dsh-apply" \
    "$MODDIR/client/dsh-chroot" "$MODDIR/client/dsh-run" \
    "$MODDIR/accel-install.sh" "$MODDIR/chroot-run.sh" "$MODDIR/fix-fake-links.sh" \
    "$MODDIR/bin/dsh-txn" "$MODDIR/bin/dsh-done-clean" "$MODDIR/bin/dsh-audit" \
    "$MODDIR/bin/dsh-chroot-helper" \
    2>/dev/null)
  printf '%s\n' "$ms_out"
}

write_maintenance_stamp() {
  wms_sig=$(maintenance_signature)
  [ -n "$wms_sig" ] || return 1
  wms_tmp="$MAINT_STAMP.tmp.$$"
  if printf '%s\n' "$wms_sig" > "$wms_tmp" 2>/dev/null &&
     chmod 0600 "$wms_tmp" 2>/dev/null &&
     mv -f "$wms_tmp" "$MAINT_STAMP" 2>/dev/null; then
    return 0
  fi
  rm -f "$wms_tmp" 2>/dev/null
  return 1
}

maintenance_stamp_matches() {
  [ -f "$MAINT_STAMP" ] || return 1
  msm_want=$(maintenance_signature)
  [ -n "$msm_want" ] || return 1
  msm_have=""
  while IFS= read -r msm_line; do
    msm_have="$msm_have$msm_line$NL"
  done < "$MAINT_STAMP"
  [ "$msm_want$NL" = "$msm_have" ]
}

security_check_one() {
  sco_file=$1
  sco_want=$2
  [ -f "$sco_file" ] || return 1
  if [ -n "$ROOTFS_CONTEXT" ]; then
    sco_meta=$(stat -c '%u:%g %a %C' "$sco_file" 2>/dev/null)
    [ "$sco_meta" = "$sco_want $ROOTFS_CONTEXT" ]
  else
    sco_meta=$(stat -c '%u:%g %a' "$sco_file" 2>/dev/null)
    [ "$sco_meta" = "$sco_want" ]
  fi
}

security_self_check() {
  [ -n "$ROOTFS_CONTEXT" ] || detect_rootfs_context
  ssc_bad=""
  for ssc_name in dsh-root dsh-apply dsh-chroot dsh-run; do
    security_check_one "$ROOTFS/usr/local/bin/$ssc_name" "0:0 755" || \
      ssc_bad="$ssc_bad bin/$ssc_name"
  done
  ssc_helper_meta=$(stat -c '%u:%g %a' "$MODDIR/bin/dsh-chroot-helper" 2>/dev/null)
  [ "$ssc_helper_meta" = "0:0 755" ] || ssc_bad="$ssc_bad helper"
  for ssc_name in lib.sh accel.sh accel-policy; do
    security_check_one "$ROOTFS/usr/local/lib/dshroot/$ssc_name" "0:0 644" || \
      ssc_bad="$ssc_bad lib/$ssc_name"
  done
  security_check_one "$ROOTFS/usr/local/lib/dsh-accel/shim" "$APP_UID:$APP_GID 755" || \
    ssc_bad="$ssc_bad accel-shim"
  security_check_one "$ROOTFS/root/.dsh/root-bridge-prompt/index-v2.js" "$APP_UID:$APP_UID 644" || \
    ssc_bad="$ssc_bad prompt"
  security_check_one "$ROOTFS/root/.dsh/root-bridge-prompt/prompt.txt" "$APP_UID:$APP_UID 644" || \
    ssc_bad="$ssc_bad prompt-text"
  if [ -z "$ssc_bad" ]; then
    ssc_state="ok=1"
  else
    ssc_state="ok=0"
    log_msg "security self-check failed:$ssc_bad"
  fi
  ssc_tmp="$SECURITY_STATE.tmp.$$"
  if printf '%s\nissues=%s\n' "$ssc_state" "$ssc_bad" > "$ssc_tmp" 2>/dev/null &&
     chmod 0600 "$ssc_tmp" 2>/dev/null &&
     mv -f "$ssc_tmp" "$SECURITY_STATE" 2>/dev/null; then
    return 0
  fi
  rm -f "$ssc_tmp" 2>/dev/null
  return 0
}

run_worker_maintenance() {
  # Cheap builtin checks run every interval; heavier repair only when the
  # rootfs/module signature changed or a critical file is missing.
  refresh_accel_channel
  sync_chroot_timeout_channel
  confirm_overlay_boot
  rotate_worker_log
  : > "$WORKER_MAINT_MARK" 2>/dev/null
  retry_chroot_owner_cleanup

  if [ -z "$APP_GROUPS" ] || \
     [ "$SECONDS" -ge "${APP_GROUPS_NEXT_CHECK:-0}" ]; then
    refresh_app_groups
  fi

  mrm_fast=1
  maintenance_stamp_matches || mrm_fast=0
  if [ "$mrm_fast" = 1 ]; then
    chroot_app_marker_ok "$CHROOT_READY" && chroot_marker_ok "$CHROOT_ROOT_READY" && \
      [ -x "$MODDIR/bin/dsh-chroot-helper" ] && \
      [ -x "$ROOTFS/usr/local/lib/dsh-accel/shim" ] && \
      [ -f "$ROOTFS/root/.dsh/root-bridge-prompt/index-v2.js" ] && \
      [ -f "$ROOTFS/root/.dsh/root-bridge-prompt/prompt.txt" ] && \
      [ -x "$ROOTFS/usr/local/bin/dsh-root" ] || mrm_fast=0
  fi
  [ "$mrm_fast" = 1 ] && return 0

  install_clients 1
  install_prompt_plugin 1
  remove_agents_note
  if [ -z "$APP_GROUPS" ]; then
    refresh_app_groups
  fi
  maintain_chroot_ready
  ensure_accel_shims
  security_self_check
  harden_state_permissions
  [ -f "$CHROOT_READY" ] && write_maintenance_stamp
  return 0
}

confirm_overlay_boot() {
  [ -f "$STATEDIR/overlay/pending" ] || return 0
  [ "$(getprop sys.boot_completed 2>/dev/null)" = "1" ] || return 0
  rm -f "$STATEDIR/overlay/pending" "$STATEDIR/overlay/pending.timeout"
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" \
    "boot confirmed (late); overlays kept" >> "$STATEDIR/overlay/boot.log" 2>/dev/null
  return 0
}
