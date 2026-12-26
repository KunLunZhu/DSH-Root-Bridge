# shellcheck shell=sh
# paths.sh — locate DSH Go app data, its rootfs, and busybox.
# Sourced by module scripts; defines functions only and has no side effects.
#
# Resolution order:
#   app data: DSH_ROOT_APP_DATA, config/app-data-dir,
#             config/app-package, auto-scan /data/user/0/*/files/runtime
#             (trusted package names only)
#   dev-view: DSH_ROOT_APPDIR, config/dev-view-dir,
#             <app-data>/files/runtime/dev-view
#             (optional; tawcroot/Direct mode creates it, classic proot does
#             not. Kept for locating a legacy channel during upgrades.)
#   rootfs:   DSH_ROOT_ROOTFS, config/rootfs-dir,
#             <app-data>/files/runtime/rootfs
#             (both tawcroot and classic proot expose it at /; the root
#             bridge channel lives at <rootfs>/root/.dsh-root.v3)
#   busybox:  DSH_ROOT_BUSYBOX, config/busybox, known root-manager paths,
#             command -v busybox

dsh_read_first_line() {
  drfl_file=$1
  drfl_value=""
  [ -r "$drfl_file" ] || return 1
  IFS= read -r drfl_value < "$drfl_file" 2>/dev/null || true
  [ -n "$drfl_value" ] || return 1
  printf '%s\n' "$drfl_value"
}

dsh_busybox_path() {
  dbb_cfg="$STATEDIR/config/busybox"
  dbb_candidate=""
  if [ -n "${DSH_ROOT_BUSYBOX:-}" ]; then
    dbb_candidate=$DSH_ROOT_BUSYBOX
  else
    dbb_candidate=$(dsh_read_first_line "$dbb_cfg" 2>/dev/null) || dbb_candidate=""
  fi
  case "$dbb_candidate" in
    /*)
      if [ -f "$dbb_candidate" ] && [ -x "$dbb_candidate" ]; then
        printf '%s\n' "$dbb_candidate"
        return 0
      fi
      ;;
  esac
  for dbb_candidate in \
    /data/adb/ksu/bin/busybox \
    /data/adb/magisk/busybox \
    /data/adb/ap/bin/busybox \
    /system/bin/busybox \
    /system/xbin/busybox; do
    if [ -f "$dbb_candidate" ] && [ -x "$dbb_candidate" ]; then
      printf '%s\n' "$dbb_candidate"
      return 0
    fi
  done
  dbb_candidate=$(command -v busybox 2>/dev/null) || dbb_candidate=""
  case "$dbb_candidate" in
    /*)
      if [ -f "$dbb_candidate" ] && [ -x "$dbb_candidate" ]; then
        printf '%s\n' "$dbb_candidate"
        return 0
      fi
      ;;
  esac
  return 1
}

# Auto-detection is restricted to known DSH Go packages: any app can create
# files/runtime/rootfs in its own data dir, so directory shape alone must
# never decide where the root channel lives. Recent DSH Go can run with
# tawcroot (runtime/dev-view exists) or classic proot (no dev-view), so
# dev-view is no longer part of the identity check. Custom builds that rename
# the package must set config/app-package or config/app-data-dir.
DSH_TRUSTED_APP_PACKAGES="io.github.ccch1mneyyy.dsh_app"

dsh_trusted_app_package() {
  dtap_pkg=$1
  case "$dtap_pkg" in
    ''|.|..|*[!A-Za-z0-9._-]*) return 1 ;;
  esac
  for dtap_known in $DSH_TRUSTED_APP_PACKAGES; do
    [ "$dtap_pkg" = "$dtap_known" ] && return 0
  done
  return 1
}

dsh_is_app_data_candidate() {
  diadc_runtime=$1
  [ -d "$diadc_runtime/rootfs" ] || return 1
  [ -d "$diadc_runtime/rootfs/root" ] || return 1
  diadc_pkg=${diadc_runtime%/files/runtime}
  diadc_pkg=${diadc_pkg##*/}
  dsh_trusted_app_package "$diadc_pkg"
}

dsh_app_data_candidates() {
  dac_root=${1:-/data/user/0}
  for dac_runtime in "$dac_root"/*/files/runtime; do
    dsh_is_app_data_candidate "$dac_runtime" || continue
    printf '%s\n' "${dac_runtime%/files/runtime}"
  done
}

dsh_find_app_data() {
  dfa_root=${1:-/data/user/0}
  dfa_found=""
  dfa_count=0
  for dfa_runtime in "$dfa_root"/*/files/runtime; do
    dsh_is_app_data_candidate "$dfa_runtime" || continue
    dfa_found=${dfa_runtime%/files/runtime}
    dfa_count=$((dfa_count + 1))
  done
  if [ "$dfa_count" -eq 1 ]; then
    printf '%s\n' "$dfa_found"
    return 0
  fi
  return 1
}

dsh_runtime_paths() {
  DSH_APP_DATA=""
  DSH_APPDIR=""
  DSH_ROOTFS=""
  DSH_APP_DATA_ERROR=""

  if [ -n "${DSH_ROOT_APP_DATA:-}" ]; then
    DSH_APP_DATA=$DSH_ROOT_APP_DATA
  else
    drad_value=$(dsh_read_first_line "$STATEDIR/config/app-data-dir" 2>/dev/null) || drad_value=""
    case "$drad_value" in
      /*) DSH_APP_DATA=$drad_value ;;
    esac
    if [ -z "$DSH_APP_DATA" ]; then
      drad_value=$(dsh_read_first_line "$STATEDIR/config/app-package" 2>/dev/null) || drad_value=""
      case "$drad_value" in
        ''|.|..|*[!A-Za-z0-9._-]*) ;;
        *) DSH_APP_DATA="/data/user/0/$drad_value" ;;
      esac
    fi
    if [ -z "$DSH_APP_DATA" ]; then
      drad_found=$(dsh_find_app_data /data/user/0 2>/dev/null) || drad_found=""
      if [ -n "$drad_found" ]; then
        DSH_APP_DATA=$drad_found
      else
        drad_list=$(dsh_app_data_candidates /data/user/0 2>/dev/null)
        if [ -n "$drad_list" ]; then
          DSH_APP_DATA_ERROR="多个受信任的 DSH Go 候选：$(printf '%s' "$drad_list" | tr '\n' ' ')"
        else
          DSH_APP_DATA_ERROR="未找到受信任且已初始化的 DSH Go 应用数据（需要 rootfs/root）；改过包名的版本请配置 config/app-package 或 config/app-data-dir"
        fi
      fi
    fi
  fi

  if [ -n "${DSH_ROOT_APPDIR:-}" ]; then
    DSH_APPDIR=$DSH_ROOT_APPDIR
  else
    drad_value=$(dsh_read_first_line "$STATEDIR/config/dev-view-dir" 2>/dev/null) || drad_value=""
    case "$drad_value" in
      /*) DSH_APPDIR=$drad_value ;;
    esac
    if [ -z "$DSH_APPDIR" ] && [ -n "$DSH_APP_DATA" ]; then
      DSH_APPDIR="$DSH_APP_DATA/files/runtime/dev-view"
    fi
  fi

  if [ -n "${DSH_ROOT_ROOTFS:-}" ]; then
    DSH_ROOTFS=$DSH_ROOT_ROOTFS
  else
    drad_value=$(dsh_read_first_line "$STATEDIR/config/rootfs-dir" 2>/dev/null) || drad_value=""
    case "$drad_value" in
      /*) DSH_ROOTFS=$drad_value ;;
    esac
    if [ -z "$DSH_ROOTFS" ] && [ -n "$DSH_APP_DATA" ]; then
      DSH_ROOTFS="$DSH_APP_DATA/files/runtime/rootfs"
    fi
  fi

  [ -n "$DSH_ROOTFS" ]
}

dsh_state_link() {
  dsl_link=$1
  dsl_target=$2
  case "$dsl_link" in /*) ;; *) return 0 ;; esac
  case "$dsl_target" in /*) ;; *) return 0 ;; esac
  if [ -e "$dsl_link" ] && [ ! -L "$dsl_link" ]; then
    return 0
  fi
  if [ -L "$dsl_link" ] && [ "$(readlink "$dsl_link" 2>/dev/null)" = "$dsl_target" ]; then
    return 0
  fi
  dsl_tmp="$dsl_link.tmp.$$"
  rm -f "$dsl_tmp" 2>/dev/null
  ln -s "$dsl_target" "$dsl_tmp" 2>/dev/null || return 0
  mv -f "$dsl_tmp" "$dsl_link" 2>/dev/null || rm -f "$dsl_tmp" 2>/dev/null
  return 0
}

dsh_publish_state_aliases() {
  [ -n "${BB:-}" ] && dsh_state_link "$STATEDIR/busybox" "$BB"
  [ -n "${CHAN:-}" ] && dsh_state_link "$STATEDIR/channel" "$CHAN"
  [ -n "${ROOTFS:-}" ] && dsh_state_link "$STATEDIR/rootfs" "$ROOTFS"
  return 0
}

# Millisecond timing helpers for the worker and chroot runner. EPOCHREALTIME
# is maintained by the Android mksh, so the common path does not fork a date
# process. Timing is diagnostic only and must never fail the job.
dsh_elapsed_ms() {
  dem_start=$1
  dem_end=${EPOCHREALTIME:-}
  case "$dem_start" in
    [0-9]*.[0-9]*) ;;
    *) printf '0'; return 0 ;;
  esac
  case "$dem_end" in
    [0-9]*.[0-9]*) ;;
    *) printf '0'; return 0 ;;
  esac
  dem_s_sec=${dem_start%%.*}
  dem_s_frac=${dem_start#*.}
  dem_e_sec=${dem_end%%.*}
  dem_e_frac=${dem_end#*.}
  dem_s_frac=${dem_s_frac}000
  dem_e_frac=${dem_e_frac}000
  dem_s_ms=${dem_s_frac%"${dem_s_frac#???}"}
  dem_e_ms=${dem_e_frac%"${dem_e_frac#???}"}
  dem_ms=$(( (dem_e_sec - dem_s_sec) * 1000 + 10#$dem_e_ms - 10#$dem_s_ms ))
  [ "$dem_ms" -lt 0 ] && dem_ms=0
  printf '%s' "$dem_ms"
  return 0
}

dsh_timing_add() {
  dta_job=$1
  dta_phase=$2
  dta_ms=$3
  [ -n "$dta_job" ] && [ -d "$dta_job" ] || return 0
  case "$dta_phase" in
    ''|*[!A-Za-z0-9_-]*) return 0 ;;
  esac
  case "$dta_ms" in
    ''|*[!0-9]*) dta_ms=0 ;;
  esac
  printf '%s_ms=%s\n' "$dta_phase" "$dta_ms" >> "$dta_job/timing" 2>/dev/null || true
  return 0
}
