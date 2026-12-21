#!/system/bin/sh
# Device-side idle acceptance check for the root worker.
# Run from an Android root shell, not inside proot:
#   sh /path/to/device-idle-check.sh [seconds]
# It samples the live worker tree for N seconds (default 60), reports CPU ticks
# and context switches, and fails when the worker was polling or spent more
# than 0.2% of one CPU core on average while idle.
#
# dsh-root is supported: when launched as a shell job the script detects
# DSH_JOB_DIR, re-launches itself in a detached session after the job returns,
# and writes the report to /data/local/tmp/dsh-idle-check.out (override with
# DSH_IDLE_OUT). This avoids measuring the worker's per-job monitor loop.
# Do not use dsh-chroot: the chroot view cannot see the Android worker PIDs.

SECS=${1:-60}
case "$SECS" in ''|*[!0-9]*) echo "usage: $0 [seconds]" >&2; exit 2 ;; esac
[ "$SECS" -ge 10 ] && [ "$SECS" -le 600 ] || { echo "seconds must be 10..600" >&2; exit 2; }

if [ "${DSH_CHROOT_ACTIVE:-0}" = 1 ]; then
  echo "FAIL: run this check outside chroot (use dsh-root, not dsh-chroot)" >&2
  exit 2
fi

if [ -n "${DSH_JOB_DIR:-}" ] && [ "${DSH_IDLE_DETACHED:-0}" != 1 ]; then
  SELF=$0
  case "$SELF" in
    /*) ;;
    *) SELF="$(cd "$(dirname "$SELF")" 2>/dev/null && pwd)/$(basename "$SELF")" ;;
  esac
  [ -r "$SELF" ] || { echo "FAIL: cannot locate $0" >&2; exit 2; }
  SETSID=$(command -v setsid 2>/dev/null) || SETSID=""
  [ -n "$SETSID" ] || { echo "FAIL: setsid not found; run this outside the bridge job" >&2; exit 2; }
  OUT=${DSH_IDLE_OUT:-/data/local/tmp/dsh-idle-check.out}
  case "$OUT" in
    /*) ;;
    *) OUT="/data/local/tmp/$OUT" ;;
  esac
  mkdir -p "${OUT%/*}" 2>/dev/null
  rm -f "$OUT" 2>/dev/null
  (
    umask 077
    unset DSH_JOB_DIR DSH_CHROOT_ACTIVE
    DSH_IDLE_DETACHED=1
    export DSH_IDLE_DETACHED
    exec "$SETSID" sh "$SELF" "$SECS" >"$OUT" 2>&1 </dev/null
  ) &
  # Keep the job shell alive briefly so the child can enter its new session
  # before the worker sweeps leftover processes in the job's process group.
  sleep 0.5
  echo "dsh-idle-check: launched from a root-bridge job; measuring in the background."
  echo "result=$OUT"
  exit 0
fi

# Give the enclosing job and the worker's monitor loop time to stop before
# taking the "before" snapshot.
if [ "${DSH_IDLE_DETACHED:-0}" = 1 ]; then
  sleep 2
fi

STATE=${DSH_ROOT_STATEDIR:-/data/adb/dsh-ksu-bridge}
HZ=100
MAX_TICKS=$((SECS * HZ / 500))   # 0.2% of one core for SECS seconds

snap() {
  sn_tag=$1
  sn_out=""
  for sn_pid in $PIDS; do
    [ -r "/proc/$sn_pid/stat" ] || continue
    sn_line=$(cat "/proc/$sn_pid/stat" 2>/dev/null)
    sn_rest=${sn_line##*) }
    sn_ticks=$(printf '%s\n' "$sn_rest" | awk '{print $12+$13+$14+$15}')
    sn_ctxt=$(awk '/^voluntary_ctxt_switches:/{print $2}' "/proc/$sn_pid/status" 2>/dev/null)
    sn_out="$sn_out $sn_pid:$sn_ticks:$sn_ctxt"
  done
  printf '%s\n' "${sn_out# }"
}

WORKER=$(ps -A -o PID,ARGS 2>/dev/null | awk '$2=="sh" && $3=="/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh" {print $1; exit}')
HELPER=$(ps -A -o PID,ARGS 2>/dev/null | awk '$2=="sh" && index($0, "dsh-wake-helper") {print $1; exit}')
INOTIFY=$(ps -A -o PID,ARGS 2>/dev/null | awk '$2=="inotifyd" {print $1; exit}')
PIDS="$WORKER $HELPER $INOTIFY"
[ -n "$WORKER" ] || { echo "FAIL: worker process not found" >&2; exit 1; }

if [ -r "$STATE/worker.state" ]; then
  WAKE_MODE=$(sed -n 's/^mode=//p' "$STATE/worker.state" 2>/dev/null)
  WAKE_INTERVAL=$(sed -n 's/^interval=//p' "$STATE/worker.state" 2>/dev/null)
else
  WAKE_MODE=unknown
  WAKE_INTERVAL=unknown
fi
echo "worker_pid=$WORKER helper_pid=${HELPER:-none} inotify_pid=${INOTIFY:-none}"
echo "wake_mode=${WAKE_MODE:-unknown} interval=${WAKE_INTERVAL:-unknown}s"

BEFORE=$(snap before)
sleep "$SECS"
AFTER=$(snap after)

total_before=0
total_after=0
ctxt_before=0
ctxt_after=0
for sn_pair in $BEFORE; do
  sn_pid=${sn_pair%%:*}
  sn_rest=${sn_pair#*:}
  sn_ticks=${sn_rest%%:*}
  sn_ctxt=${sn_rest##*:}
  total_before=$((total_before + sn_ticks))
  ctxt_before=$((ctxt_before + ${sn_ctxt:-0}))
done
for sn_pair in $AFTER; do
  sn_pid=${sn_pair%%:*}
  sn_rest=${sn_pair#*:}
  sn_ticks=${sn_rest%%:*}
  sn_ctxt=${sn_rest##*:}
  total_after=$((total_after + sn_ticks))
  ctxt_after=$((ctxt_after + ${sn_ctxt:-0}))
done
DELTA=$((total_after - total_before))
[ "$DELTA" -ge 0 ] || DELTA=0
PCT_MILLI=$((DELTA * 100000 / (SECS * HZ)))
CTXT_DELTA=$((ctxt_after - ctxt_before))
[ "$CTXT_DELTA" -ge 0 ] || CTXT_DELTA=0

echo "cpu_ticks_delta=$DELTA (${SECS}s, HZ=$HZ)"
echo "single_core_percent=$(printf '%s.%03d' $((PCT_MILLI / 1000)) $((PCT_MILLI % 1000)))"
echo "voluntary_ctxt_delta=$CTXT_DELTA"
echo "limit_ticks=$MAX_TICKS (0.2% of one core)"

FAIL=0
if [ "$WAKE_MODE" = poll ]; then
  echo "WARN: worker is in poll fallback mode"
  FAIL=1
fi
if [ "$DELTA" -gt "$MAX_TICKS" ]; then
  echo "FAIL: idle CPU ${DELTA} ticks exceeds ${MAX_TICKS}"
  FAIL=1
fi
[ "$FAIL" -eq 0 ] && echo 'PASS: idle worker within budget'
exit "$FAIL"
