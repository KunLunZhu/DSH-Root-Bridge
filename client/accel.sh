#!/bin/bash
# DSH Root Bridge chroot accelerator policy (bash library).
#
# proot stays the default. The command/subcommand policy lives in the single
# accel-policy table next to this file. The caller sets DSH_ACCEL_BACKEND
# (proot|chroot) and DSH_ACCEL_AS_ROOT (0|1) via
# dsh_accel_decide_argv/command.

dsh_accel_available() {
  dsh_chroot_ready || return 1
  [ -f "$dsh_channel/chroot-ready" ] || return 1
  return 0
}

dsh_accel_root_available() {
  [ -n "${dsh_channel:-}" ] && [ -f "$dsh_channel/chroot-root-ready" ]
}

dsh_accel_root_fallback_warning() {
  [ "${DSH_ACCEL_ROOT_UNAVAILABLE:-0}" = 1 ] || return 0
  [ "${DSH_ACCEL_ROOT_WARNED:-0}" = 1 ] && return 0
  export DSH_ACCEL_ROOT_WARNED=1
  echo "[dsh-accel] root 加速不可用，${1:-装包命令} 已留在 proot，装包可能失败；请查看模块 WebUI 或 /data/adb/dsh-ksu-bridge/chroot-probe.log" >&2
  return 0
}

dsh_accel_auto_enabled() {
  local value
  value=$(cat "$dsh_channel/accel" 2>/dev/null) || return 1
  [ "$value" = "1" ]
}

_dsh_accel_is_help() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      --help|-h|--version|-V|help) return 0 ;;
    esac
  done
  return 1
}

_dsh_accel_serverish() {
  local arg lower
  for arg in "$@"; do
    lower=${arg,,}
    case "$lower" in
      dev|start|serve|watch|preview|storybook|tui|watch:*|dev:*|start:*|serve:*|watch-*|dev-*|start-*|serve-*|--watch|--watchall|--watch=*|--inspect|--inspect-brk|-w)
        return 0
        ;;
    esac
  done
  return 1
}

_dsh_accel_subcommand() {
  local skip=0 arg
  for arg in "$@"; do
    if [ "$skip" = 1 ]; then
      skip=0
      continue
    fi
    case "$arg" in
      --) continue ;;
      -C|-c|-o|-w|-u|-t|--prefix|--workspace|--dir|--cwd|--cache|--registry|--userconfig|--tag|--location|--loglevel|--target|--option|--config-file|--root|--target-directory|--exclude|--include|--format|--git-dir|--work-tree)
        skip=1
        ;;
      -*) ;;
      *)
        printf '%s\n' "$arg"
        return 0
        ;;
    esac
  done
  return 1
}

_dsh_accel_is_list_only() {
  local command=$1
  shift
  local arg short
  case "$command" in
    tar)
      for arg in "$@"; do
        case "$arg" in
          --list) return 0 ;;
          --*) ;;
          -*)
            short=${arg#-}
            case "$short" in
              *t*) return 0 ;;
            esac
            ;;
        esac
      done
      ;;
    unzip)
      for arg in "$@"; do
        case "$arg" in -l|-v) return 0 ;; esac
      done
      ;;
    zip)
      for arg in "$@"; do
        case "$arg" in -sf|--show-files) return 0 ;; esac
      done
      ;;
    rsync)
      for arg in "$@"; do
        case "$arg" in --list-only) return 0 ;; esac
      done
      ;;
  esac
  return 1
}

_dsh_accel_uses_root_channel() {
  local command=${1//$'\n'/;}
  local pattern='(^|[;&|()]|`|\$\()[[:space:]]*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*([^[:space:]]*/)?dsh-(root|apply|chroot|run)([[:space:]]|$|[;&|()])'
  [[ "$command" =~ $pattern ]]
}

_dsh_accel_policy_file() {
  if [ -n "${DSH_ACCEL_POLICY:-}" ]; then
    printf '%s\n' "$DSH_ACCEL_POLICY"
    return 0
  fi
  local dir=""
  if [ -n "${BASH_SOURCE[0]:-}" ]; then
    dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" 2>/dev/null && pwd) || dir=""
  fi
  if [ -n "$dir" ] && [ -f "$dir/accel-policy" ]; then
    printf '%s\n' "$dir/accel-policy"
    return 0
  fi
  printf '%s\n' /usr/local/lib/dshroot/accel-policy
}
DSH_ACCEL_POLICY=$(_dsh_accel_policy_file)

_dsh_accel_rule_matches() {
  local command=$1
  local rule=$2
  local subs=$3
  local flags=$4
  shift 4
  local arg
  local sub

  _dsh_accel_is_help "$@" && return 1

  case ",$flags," in
    *,listmode,*)
      _dsh_accel_is_list_only "$command" "$@" && return 1
      ;;
  esac
  case ",$flags," in
    *,serverish,*)
      _dsh_accel_serverish "$@" && return 1
      ;;
  esac
  case ",$flags," in
    *,dryrun,*)
      for arg in "$@"; do
        case "$arg" in -n|--dry-run|--just-print|-q|--question) return 1 ;; esac
      done
      ;;
  esac
  case ",$flags," in
    *,daemon,*)
      for arg in "$@"; do
        case "$arg" in --daemon|--server) return 1 ;; esac
      done
      ;;
  esac

  case "$rule" in
    subcommand)
      sub=$(_dsh_accel_subcommand "$@") || return 1
      case " $subs " in
        *" $sub "*) return 0 ;;
      esac
      return 1
      ;;
    any)
      return 0
      ;;
    options)
      for arg in "$@"; do
        case " $subs " in
          *" $arg "*) return 0 ;;
        esac
      done
      return 1
      ;;
  esac
  return 1
}

# Decide for an exact argv whose executable basename is the first argument.
# The only source of command/subcommand policy is accel-policy.
dsh_accel_decide_argv() {
  local target=$1
  shift
  DSH_ACCEL_BACKEND=proot
  DSH_ACCEL_AS_ROOT=0
  DSH_ACCEL_ROOT_UNAVAILABLE=0
  [ -r "$DSH_ACCEL_POLICY" ] || return 0

  local p_name p_root p_rule p_subs p_flags
  while IFS='|' read -r p_name p_root p_rule p_subs p_flags; do
    case "$p_name" in
      ''|'#'*) continue ;;
    esac
    [ "$p_name" = "$target" ] || continue
    if _dsh_accel_rule_matches "$target" "$p_rule" "$p_subs" "$p_flags" "$@"; then
      if [ "$p_root" = 1 ]; then
        if dsh_accel_root_available; then
          DSH_ACCEL_BACKEND=chroot
          DSH_ACCEL_AS_ROOT=1
        else
          # Keep apt/dpkg in proot instead of sending them into a root-mode
          # chroot whose probe did not pass.
          DSH_ACCEL_ROOT_UNAVAILABLE=1
        fi
      else
        DSH_ACCEL_BACKEND=chroot
      fi
    fi
    return 0
  done < "$DSH_ACCEL_POLICY"
  return 0
}

# Decide for a shell command line (used by dsh-run). Only a simple leading
# command is classified; compound shells stay in proot and their known heavy
# children are still picked up by the PATH shims.
dsh_accel_decide_command() {
  local command=$1
  local -a words
  local name
  DSH_ACCEL_BACKEND=proot
  DSH_ACCEL_AS_ROOT=0
  DSH_ACCEL_ROOT_UNAVAILABLE=0

  _dsh_accel_uses_root_channel "$command" && return 0

  IFS=$' \t\n' read -r -a words <<< "$command" || return 0
  while [ "${#words[@]}" -gt 0 ] && [[ "${words[0]}" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; do
    words=("${words[@]:1}")
  done
  [ "${#words[@]}" -gt 0 ] || return 0
  name=${words[0]##*/}
  case "$name" in
    command|exec|time|nice|nohup) return 0 ;;
    python|python3|python3.*)
      local i=1 module="" midx=""
      while [ "$i" -lt "${#words[@]}" ]; do
        case "${words[$i]}" in
          -m)
            midx=$((i + 1))
            [ "$midx" -lt "${#words[@]}" ] && module=${words[$midx]}
            break
            ;;
          -c)
            return 0
            ;;
        esac
        i=$((i + 1))
      done
      case "$module" in
        pip)
          local -a pip_args=("${words[@]:$((midx + 1))}")
          dsh_accel_decide_argv pip "${pip_args[@]}"
          ;;
        pytest)
          local -a pytest_args=("${words[@]:$((midx + 1))}")
          dsh_accel_decide_argv pytest "${pytest_args[@]}"
          ;;
        unittest|build|setuptools|venv)
          local -a mod_args=("${words[@]:$((midx + 1))}")
          if ! _dsh_accel_is_help "${mod_args[@]}"; then
            DSH_ACCEL_BACKEND=chroot
          fi
          ;;
      esac
      return 0
      ;;
  esac
  dsh_accel_decide_argv "$name" "${words[@]:1}"
  return 0
}
