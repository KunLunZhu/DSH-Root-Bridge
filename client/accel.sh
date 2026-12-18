#!/bin/bash
# DSH Root Bridge chroot accelerator policy (bash library).
#
# proot stays the default. Only syscall-heavy, finite commands are sent to
# chroot. The caller sets DSH_ACCEL_BACKEND (proot|chroot) and
# DSH_ACCEL_AS_ROOT (0|1) via dsh_accel_decide_argv/command.

dsh_accel_available() {
  dsh_ready || return 1
  [ -f "$dsh_channel/chroot-ready" ] || return 1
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

_dsh_accel_exact_heavy_apt() {
  local sub
  _dsh_accel_is_help "$@" && return 1
  sub=$(_dsh_accel_subcommand "$@") || return 1
  case "$sub" in
    update|upgrade|full-upgrade|dist-upgrade|install|remove|purge|autoremove|autoclean|clean|reinstall|build-dep|source|satisfy|dselect-upgrade)
      return 0
      ;;
  esac
  return 1
}

_dsh_accel_exact_heavy_dpkg() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      -i|--install|-r|--remove|-P|--purge|--configure|-a|--set-selections|--unpack|-x|--extract|-X|--vextract|--auto-deconfigure|-b|--build)
        return 0
        ;;
    esac
  done
  return 1
}

_dsh_accel_exact_heavy_npm() {
  local sub
  _dsh_accel_is_help "$@" && return 1
  _dsh_accel_serverish "$@" && return 1
  sub=$(_dsh_accel_subcommand "$@") || return 1
  case "$sub" in
    ci|install|i|add|update|up|upgrade|rebuild|audit|dedupe|prune|install-test|it|pack|publish|uninstall|remove|rm|link|run|run-script|test|t|build)
      return 0
      ;;
  esac
  return 1
}

_dsh_accel_exact_heavy_pnpm() {
  local sub
  _dsh_accel_is_help "$@" && return 1
  _dsh_accel_serverish "$@" && return 1
  sub=$(_dsh_accel_subcommand "$@") || return 1
  case "$sub" in
    install|i|add|remove|rm|update|up|fetch|rebuild|prune|dedupe|patch|patch-commit|run|run-script|test|t|build|install-test|it)
      return 0
      ;;
  esac
  return 1
}

_dsh_accel_exact_heavy_pip() {
  local sub
  _dsh_accel_is_help "$@" && return 1
  sub=$(_dsh_accel_subcommand "$@") || return 1
  case "$sub" in
    install|uninstall|download|wheel)
      return 0
      ;;
  esac
  return 1
}

_dsh_accel_exact_heavy_git() {
  local sub
  _dsh_accel_is_help "$@" && return 1
  sub=$(_dsh_accel_subcommand "$@") || return 1
  case "$sub" in
    status|diff|log|show|add|checkout|switch|restore|reset|clean|clone|fetch|pull|push|gc|fsck|repack|blame|grep)
      return 0
      ;;
  esac
  return 1
}

_dsh_accel_exact_heavy_go() {
  local sub
  _dsh_accel_is_help "$@" && return 1
  sub=$(_dsh_accel_subcommand "$@") || return 1
  case "$sub" in
    build|test|get|install|mod|vet|generate|clean)
      return 0
      ;;
  esac
  return 1
}

_dsh_accel_exact_heavy_cargo() {
  local sub
  _dsh_accel_is_help "$@" && return 1
  sub=$(_dsh_accel_subcommand "$@") || return 1
  case "$sub" in
    build|b|check|c|test|t|fetch|update|install|uninstall|clean|doc|bench|package|publish|clippy)
      return 0
      ;;
  esac
  return 1
}

# Decide for an exact argv whose executable basename is the first argument.
dsh_accel_decide_argv() {
  local name=$1
  shift
  DSH_ACCEL_BACKEND=proot
  DSH_ACCEL_AS_ROOT=0

  case "$name" in
    apt|apt-get)
      if _dsh_accel_exact_heavy_apt "$@"; then
        DSH_ACCEL_BACKEND=chroot
        DSH_ACCEL_AS_ROOT=1
      fi
      ;;
    dpkg)
      if _dsh_accel_exact_heavy_dpkg "$@"; then
        DSH_ACCEL_BACKEND=chroot
        DSH_ACCEL_AS_ROOT=1
      fi
      ;;
    npm)
      if _dsh_accel_exact_heavy_npm "$@"; then
        DSH_ACCEL_BACKEND=chroot
      fi
      ;;
    pnpm)
      if _dsh_accel_exact_heavy_pnpm "$@"; then
        DSH_ACCEL_BACKEND=chroot
      fi
      ;;
    pip|pip3)
      if _dsh_accel_exact_heavy_pip "$@"; then
        DSH_ACCEL_BACKEND=chroot
      fi
      ;;
    pytest|py.test|tox|nox)
      if ! _dsh_accel_is_help "$@"; then
        DSH_ACCEL_BACKEND=chroot
      fi
      ;;
    git)
      if _dsh_accel_exact_heavy_git "$@"; then
        DSH_ACCEL_BACKEND=chroot
      fi
      ;;
    cargo)
      if _dsh_accel_exact_heavy_cargo "$@"; then
        DSH_ACCEL_BACKEND=chroot
      fi
      ;;
    go)
      if _dsh_accel_exact_heavy_go "$@"; then
        DSH_ACCEL_BACKEND=chroot
      fi
      ;;
    make)
      if ! _dsh_accel_is_help "$@"; then
        local arg dry=0
        for arg in "$@"; do
          case "$arg" in -n|--dry-run|--just-print|-q|--question) dry=1 ;; esac
        done
        [ "$dry" = 1 ] || DSH_ACCEL_BACKEND=chroot
      fi
      ;;
    cmake|ninja|meson)
      if ! _dsh_accel_is_help "$@"; then
        DSH_ACCEL_BACKEND=chroot
      fi
      ;;
    tar|unzip|zip)
      if ! _dsh_accel_is_help "$@"; then
        DSH_ACCEL_BACKEND=chroot
      fi
      ;;
    rsync)
      local arg daemon=0
      _dsh_accel_is_help "$@" && return 0
      for arg in "$@"; do
        case "$arg" in --daemon|--server) daemon=1 ;; esac
      done
      [ "$daemon" = 1 ] || DSH_ACCEL_BACKEND=chroot
      ;;
    yarn|yarnpkg)
      if ! _dsh_accel_is_help "$@" && ! _dsh_accel_serverish "$@"; then
        local sub
        sub=$(_dsh_accel_subcommand "$@") || return 0
        case "$sub" in
          install|add|remove|upgrade|up|dedupe|rebuild|pack|publish|test|run|run-script|build)
            DSH_ACCEL_BACKEND=chroot
            ;;
        esac
      fi
      ;;
  esac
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

  case "$command" in
    *dsh-root*|*dsh-apply*|*dsh-chroot*|*dsh-run*) return 0 ;;
  esac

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
          if _dsh_accel_exact_heavy_pip "${pip_args[@]}"; then
            DSH_ACCEL_BACKEND=chroot
          fi
          ;;
        pytest|unittest|build|setuptools|venv)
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
