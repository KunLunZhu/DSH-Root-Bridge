#!/usr/bin/env bash
# Live device checks for the root worker, run from the Ubuntu/proot side.
# It uses the real dsh-root / dsh-chroot / dsh-run clients and the app-private
# channel. Destructive checks kill/restart the worker, so the restart check is
# opt-in:
#   DSH_DEVICE_TEST_RESTART=1 bash tests/device-live-check.sh
set -u

ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
CHAN=${DSH_ROOT_CHANNEL:-/dev/.dsh-root.v3}
ANDROID_CHAN=/data/user/0/io.github.ccch1mneyyy.dsh_app/files/runtime/dev-view/.dsh-root.v3
WORKER_MATCH='/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh'
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
FAIL=0

pass() { echo "ok - $*"; }
fail() { echo "FAIL - $*" >&2; FAIL=1; }
need() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "missing command: $1" >&2
    exit 2
  fi
}

need dsh-root
need dsh-chroot
need dsh-run

# 1) single worker and supervisor
count=$(dsh-root "ps -A -o PID,ARGS | awk '\$2==\"sh\" && \$3==\"/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh\" {c++} END{print c+0}'" 2>/dev/null)
[ "$count" = "1" ] && pass "single worker" || fail "worker count is $count"
sup=$(dsh-root "ps -A -o PID,ARGS | awk '\$2==\"sh\" && \$3==\"/data/adb/modules/dsh-ksu-bridge/watchdog.sh\" {c++} END{print c+0}'" 2>/dev/null)
[ "$sup" = "1" ] && pass "supervisor present" || fail "watchdog count is $sup"
ver=$(dsh-root "grep '^version=' /data/adb/modules/dsh-ksu-bridge/module.prop | cut -d= -f2-" 2>/dev/null)
[ -n "$ver" ] && pass "module version $ver" || fail "cannot read module version"

# 2) event wake + basic root job latency
t0=$(date +%s%N)
out=$(dsh-root 'echo live-root-ok' 2>"$TMP/root.err")
rc=$?
t1=$(date +%s%N)
ms=$(( (t1 - t0) / 1000000 ))
if [ "$rc" -eq 0 ] && [ "$out" = "live-root-ok" ]; then
  pass "root job (${ms}ms)"
  [ "$ms" -lt 5000 ] && pass "event wake latency under 5s" || fail "root job took ${ms}ms"
else
  fail "root job rc=$rc out=$out err=$(cat "$TMP/root.err")"
fi

# 3) timeout path
t0=$(date +%s)
DSH_ROOT_TIMEOUT=2 dsh-root 'sleep 10' >"$TMP/to.out" 2>"$TMP/to.err"
to_rc=$?
t1=$(date +%s)
if [ "$to_rc" -eq 124 ] && [ "$((t1 - t0))" -ge 1 ] && [ "$((t1 - t0))" -le 12 ]; then
  pass "timeout returns 124 in $((t1 - t0))s"
else
  fail "timeout path rc=$to_rc elapsed=$((t1 - t0))s err=$(cat "$TMP/to.err")"
fi

# 4) cancel path: find the running job and write its cancel marker.
rm -f "$TMP/cancel.rc" "$TMP/cancel.out" "$TMP/cancel.err"
( DSH_ROOT_TIMEOUT=60 dsh-root 'echo cancel-start; sleep 30; echo cancel-end' \
    >"$TMP/cancel.out" 2>"$TMP/cancel.err"; echo $? >"$TMP/cancel.rc" ) &
cancel_client=$!
job_id=""
i=0
while [ "$i" -lt 80 ]; do
  job_id=$(ls -1 "$CHAN/running" 2>/dev/null | head -n 1)
  [ -n "$job_id" ] && break
  sleep 0.1
  i=$((i + 1))
done
if [ -z "$job_id" ]; then
  fail "could not find a running job to cancel"
else
  if [ -w "$CHAN/running/$job_id" ]; then
    : > "$CHAN/running/$job_id/cancel"
    wait "$cancel_client" 2>/dev/null
    cancel_rc=$(cat "$TMP/cancel.rc" 2>/dev/null || echo missing)
    if [ "$cancel_rc" = "143" ]; then
      pass "cancel returns 143 (job $job_id)"
    else
      fail "cancel rc=$cancel_rc err=$(cat "$TMP/cancel.err")"
    fi
  else
    fail "no write access to cancel marker for $job_id"
    kill "$cancel_client" 2>/dev/null || true
  fi
fi

# 5) chroot app job + proot fallback still work
chroot_out=$(dsh-chroot 'id -u' 2>"$TMP/chroot.err")
chroot_rc=$?
if [ "$chroot_rc" -eq 0 ] && echo "$chroot_out" | grep -Eq '^[0-9]+$'; then
  pass "chroot app job uid=$chroot_out"
else
  fail "chroot app job rc=$chroot_rc err=$(cat "$TMP/chroot.err")"
fi
proot_out=$(dsh-run --proot -- 'echo proot-fallback-ok' 2>"$TMP/proot.err")
proot_rc=$?
if [ "$proot_rc" -eq 0 ] && [ "$proot_out" = "proot-fallback-ok" ]; then
  pass "proot fallback path"
else
  fail "proot fallback rc=$proot_rc out=$proot_out err=$(cat "$TMP/proot.err")"
fi

# 6) job input validation: oversized script and a symlink script
id="limit-$(date +%s)-$$"
new="$CHAN/.new.$id"
if mkdir -p "$new" &&
   printf 'shell\n' > "$new/kind" &&
   printf '30\n' > "$new/timeout" &&
   printf 'test\n' > "$new/source" &&
   dd if=/dev/zero bs=1024 count=1025 2>/dev/null | tr '\0' 'x' > "$new/script" &&
   mv "$new" "$CHAN/queue/$id"; then
  i=0
  while [ "$i" -lt 100 ] && [ ! -f "$CHAN/done/$id/rc" ]; do sleep 0.1; i=$((i + 1)); done
  rc_oversize=$(cat "$CHAN/done/$id/rc" 2>/dev/null || echo missing)
  err_oversize=$(cat "$CHAN/done/$id/stderr" 2>/dev/null || true)
  if [ "$rc_oversize" = "2" ] && echo "$err_oversize" | grep -q 'larger than 1048576 bytes'; then
    pass "oversized script rejected (rc=2)"
  else
    fail "oversized script rc=$rc_oversize err=$err_oversize"
  fi
  dsh-root "rm -rf '$ANDROID_CHAN/done/$id'" >/dev/null 2>&1 || true
else
  fail "could not create oversized test job"
fi

id="symlink-$(date +%s)-$$"
new="$CHAN/.new.$id"
if mkdir -p "$new" &&
   printf 'shell\n' > "$new/kind" &&
   printf '30\n' > "$new/timeout" &&
   ln -s /no/such/dsh-target "$new/script" &&
   mv "$new" "$CHAN/queue/$id"; then
  i=0
  while [ "$i" -lt 100 ] && [ ! -f "$CHAN/done/$id/rc" ]; do sleep 0.1; i=$((i + 1)); done
  rc_symlink=$(cat "$CHAN/done/$id/rc" 2>/dev/null || echo missing)
  err_symlink=$(cat "$CHAN/done/$id/stderr" 2>/dev/null || true)
  if [ "$rc_symlink" = "2" ] && echo "$err_symlink" | grep -q 'must not be a symlink'; then
    pass "symlink script rejected (rc=2)"
  else
    fail "symlink script rc=$rc_symlink err=$err_symlink"
  fi
  dsh-root "rm -rf '$ANDROID_CHAN/done/$id'" >/dev/null 2>&1 || true
else
  fail "could not create symlink test job"
fi

# 7) optional audit hash chain: enable, write a record, verify, restore config
chain_before=$(dsh-root 'if [ -f /data/adb/dsh-ksu-bridge/config/audit-chain ]; then cat /data/adb/dsh-ksu-bridge/config/audit-chain; else echo ABSENT; fi' 2>/dev/null)
dsh-root 'mkdir -p /data/adb/dsh-ksu-bridge/config; printf "1\n" > /data/adb/dsh-ksu-bridge/config/audit-chain; chmod 600 /data/adb/dsh-ksu-bridge/config/audit-chain' >/dev/null 2>&1
dsh-root 'echo live-audit-chain-check' >/dev/null 2>&1
chain_out=$(dsh-root 'sh /data/adb/modules/dsh-ksu-bridge/bin/dsh-audit verify' 2>&1)
chain_rc=$?
if [ "$chain_rc" -eq 0 ] && echo "$chain_out" | grep -q 'audit-chain: ok'; then
  pass "audit hash chain verify ($(echo "$chain_out" | tail -n 1))"
else
  fail "audit hash chain verify rc=$chain_rc out=$chain_out"
fi
if [ "$chain_before" = "ABSENT" ]; then
  dsh-root 'rm -f /data/adb/dsh-ksu-bridge/config/audit-chain' >/dev/null 2>&1
else
  dsh-root "printf '%s\\n' '$chain_before' > /data/adb/dsh-ksu-bridge/config/audit-chain; chmod 600 /data/adb/dsh-ksu-bridge/config/audit-chain" >/dev/null 2>&1
fi

# 8) optional chroot root command allowlist
allow_before=$(dsh-root 'if [ -f /data/adb/dsh-ksu-bridge/config/chroot-root-allow ]; then cat /data/adb/dsh-ksu-bridge/config/chroot-root-allow; else echo ABSENT; fi' 2>/dev/null)
dsh-root 'mkdir -p /data/adb/dsh-ksu-bridge/config; printf "dpkg \n" > /data/adb/dsh-ksu-bridge/config/chroot-root-allow; chmod 600 /data/adb/dsh-ksu-bridge/config/chroot-root-allow' >/dev/null 2>&1
allow_deny=$(DSH_CHROOT_TIMEOUT=30 dsh-chroot --root 'id' 2>&1); allow_deny_rc=$?
allow_ok=$(DSH_CHROOT_TIMEOUT=30 dsh-chroot --root 'dpkg --version' 2>&1); allow_ok_rc=$?
if [ "$allow_deny_rc" -eq 126 ] && echo "$allow_deny" | grep -q '不在允许列表' &&
   [ "$allow_ok_rc" -eq 0 ] && echo "$allow_ok" | grep -q 'dpkg'; then
  pass "chroot-root allowlist rejects id and allows dpkg"
else
  fail "chroot-root allowlist deny_rc=$allow_deny_rc ok_rc=$allow_ok_rc deny=$allow_deny ok=$allow_ok"
fi
if [ "$allow_before" = "ABSENT" ]; then
  dsh-root 'rm -f /data/adb/dsh-ksu-bridge/config/chroot-root-allow' >/dev/null 2>&1
else
  dsh-root "printf '%s\\n' '$allow_before' > /data/adb/dsh-ksu-bridge/config/chroot-root-allow; chmod 600 /data/adb/dsh-ksu-bridge/config/chroot-root-allow" >/dev/null 2>&1
fi

# 9) security self-check result and event wake state
sec=$(dsh-root 'sed -n "s/^ok=//p" /data/adb/dsh-ksu-bridge/security.state 2>/dev/null' 2>/dev/null)
[ "$sec" = "1" ] && pass "security self-check ok" || fail "security self-check is ${sec:-missing}"
wake_mode=$(dsh-root 'sed -n "s/^mode=//p" /data/adb/dsh-ksu-bridge/worker.state 2>/dev/null' 2>/dev/null)
[ "$wake_mode" = "event" ] && pass "worker wake mode is event" || fail "wake mode is ${wake_mode:-missing}"
watchdog_pid=$(dsh-root "ps -A -o PID,ARGS | awk '\$2==\"sh\" && \$3==\"/data/adb/modules/dsh-ksu-bridge/watchdog.sh\" {print \$1; exit}'" 2>/dev/null)
worker_pid=$(dsh-root "ps -A -o PID,ARGS | awk '\$2==\"sh\" && \$3==\"/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh\" {print \$1; exit}'" 2>/dev/null)
if [ -n "$watchdog_pid" ] && [ -n "$worker_pid" ]; then
  cgroups=$(dsh-root "for p in $watchdog_pid $worker_pid; do cat /proc/\$p/cgroup 2>/dev/null | tail -1; done" 2>/dev/null)
  if [ -n "$cgroups" ] && ! echo "$cgroups" | grep -q '/apps/'; then
    pass "worker/watchdog detached from app cgroup"
  else
    fail "worker/watchdog cgroup: $cgroups"
  fi
else
  fail "cannot find watchdog/worker pids for cgroup check"
fi

# 10) optional restart recovery (kills the worker; watchdog must restart it)
if [ "${DSH_DEVICE_TEST_RESTART:-0}" = "1" ]; then
  old_pid=$(dsh-root "ps -A -o PID,ARGS | awk '\$2==\"sh\" && \$3==\"/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh\" {print \$1; exit}'" 2>/dev/null)
  cat > "$TMP/restart.sh" <<'EOS'
#!/system/bin/sh
sleep 1
for p in $(ps -A -o PID,ARGS | awk '$2=="sh" && $3=="/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh" {print $1}'); do
  kill -TERM "$p" 2>/dev/null
done
sleep 1
if ! ps -A -o ARGS | grep -q '[w]atchdog.sh'; then
  /system/bin/sh /data/adb/modules/dsh-ksu-bridge/service.sh >/dev/null 2>&1
fi
EOS
  b64=$(base64 -w0 "$TMP/restart.sh")
  dsh-root "echo $b64 | /data/adb/ksu/bin/busybox base64 -d > /data/local/tmp/dsh-live-restart.sh; chmod 755 /data/local/tmp/dsh-live-restart.sh; setsid /system/bin/sh /data/local/tmp/dsh-live-restart.sh </dev/null >/dev/null 2>&1 & sleep 1; echo scheduled" >/dev/null 2>&1 || true
  back=0
  i=0
  while [ "$i" -lt 40 ]; do
    sleep 1
    if DSH_ROOT_TIMEOUT=5 dsh-root 'echo restarted' >/dev/null 2>&1; then back=1; break; fi
    i=$((i + 1))
  done
  dsh-root 'rm -f /data/local/tmp/dsh-live-restart.sh' >/dev/null 2>&1 || true
  new_pid=$(dsh-root "ps -A -o PID,ARGS | awk '\$2==\"sh\" && \$3==\"/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh\" {print \$1; exit}'" 2>/dev/null || true)
  if [ "$back" = 1 ] && [ -n "$new_pid" ] && [ "$new_pid" != "$old_pid" ]; then
    pass "worker restart recovery (pid $old_pid -> $new_pid)"
  else
    fail "worker restart recovery failed (back=$back old=$old_pid new=${new_pid:-none})"
  fi
else
  echo "skip - restart recovery (set DSH_DEVICE_TEST_RESTART=1 to run)"
fi

if [ "$FAIL" -ne 0 ]; then
  echo "device live checks FAILED" >&2
  exit 1
fi
echo "device live checks passed"
