#!/usr/bin/env bash
# Live device checks for the root worker, run from the Ubuntu/proot side.
# It uses the real dsh-root / dsh-chroot / dsh-run clients and the app-private
# channel. Destructive checks kill/restart the worker, so the restart check is
# opt-in:
#   DSH_DEVICE_TEST_RESTART=1 bash tests/device-live-check.sh
set -u

ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
if [ -n "${DSH_ROOT_CHANNEL:-}" ]; then
  CHAN=$DSH_ROOT_CHANNEL
elif [ -d /root/.dsh-root.v3 ]; then
  CHAN=/root/.dsh-root.v3
else
  CHAN=/dev/.dsh-root.v3
fi
ANDROID_CHAN=/data/adb/dsh-ksu-bridge/channel
WORKER_MATCH='/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh'
TMP=$(mktemp -d)
TXN_STAGE_TARGET=""
TXN_TARGETS=""
RESTART_RECONCILE_TXIDS=""
RESTART_RECONCILE_TARGETS=""
cleanup_device_txn() {
  if [ -n "$TXN_STAGE_TARGET" ]; then
    dsh-apply unstage "$TXN_STAGE_TARGET" >/dev/null 2>&1 || true
    TXN_STAGE_TARGET=""
  fi
  for t in $TXN_TARGETS $RESTART_RECONCILE_TARGETS; do
    dsh-root "rm -f '$t'" >/dev/null 2>&1 || true
  done
  for id in $RESTART_RECONCILE_TXIDS; do
    dsh-root "rm -rf '/data/adb/dsh-ksu-bridge/transactions/$id'" >/dev/null 2>&1 || true
  done
  TXN_TARGETS=""
  RESTART_RECONCILE_TXIDS=""
  RESTART_RECONCILE_TARGETS=""
}
trap 'cleanup_device_txn; rm -rf "$TMP"' EXIT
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
need dsh-apply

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

# 2b) stdout and stderr must be captured separately
stderr_out=$(dsh-root 'echo stdout-live; echo stderr-live >&2; exit 7' 2>"$TMP/stderr-check.err")
stderr_rc=$?
stderr_text=$(cat "$TMP/stderr-check.err")
if [ "$stderr_rc" -eq 7 ] && [ "$stderr_out" = "stdout-live" ] && [ "$stderr_text" = "stderr-live" ]; then
  pass "stdout/stderr captured separately"
else
  fail "stderr capture rc=$stderr_rc stdout=[$stderr_out] stderr=[$stderr_text]"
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

# 5) channel layout self-heal and stable state aliases
alias_ok=$(dsh-root 'test -L /data/adb/dsh-ksu-bridge/channel && test -d /data/adb/dsh-ksu-bridge/channel/queue && test -L /data/adb/dsh-ksu-bridge/rootfs && test -d /data/adb/dsh-ksu-bridge/rootfs/usr/bin && test -L /data/adb/dsh-ksu-bridge/busybox && test -x /data/adb/dsh-ksu-bridge/busybox && echo yes || echo no' 2>/dev/null)
if [ "$alias_ok" = "yes" ]; then
  pass "state path aliases resolve channel/rootfs/busybox"
else
  fail "state path aliases missing or broken"
fi
if [ -d "$CHAN/queue-chroot" ] && [ -z "$(ls -A "$CHAN/queue-chroot" 2>/dev/null)" ] &&
   [ -z "$(ls -A "$CHAN/running" 2>/dev/null)" ]; then
  if rmdir "$CHAN/queue-chroot" 2>/dev/null && [ ! -d "$CHAN/queue-chroot" ]; then
    dsh-root 'echo channel-self-heal' >/dev/null 2>&1 || true
    i=0
    while [ "$i" -lt 100 ] && [ ! -d "$CHAN/queue-chroot" ]; do sleep 0.1; i=$((i + 1)); done
    if [ -d "$CHAN/queue-chroot" ]; then
      pass "channel queue-chroot self-heals"
    else
      fail "channel queue-chroot self-heal timed out"
    fi
  else
    fail "could not remove queue-chroot for self-heal check"
  fi
else
  echo "skip - channel self-heal (queue-chroot not empty or a job is running)"
fi

# 6) chroot app job + proot fallback still work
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

# 6b) chroot app groups and /sdcard access
chroot_groups=$(DSH_CHROOT_TIMEOUT=60 dsh-chroot 'id -G' 2>"$TMP/chroot-groups.err")
chroot_groups_rc=$?
group_count=$(printf '%s\n' "$chroot_groups" | awk '{print NF; exit}')
chroot_sdcard=$(DSH_CHROOT_TIMEOUT=60 dsh-chroot 'ls /sdcard >/dev/null 2>&1 && echo yes || echo no' 2>"$TMP/chroot-sdcard.err")
if [ "$chroot_groups_rc" -eq 0 ] && [ "${group_count:-0}" -ge 2 ] && [ "$chroot_sdcard" = "yes" ]; then
  pass "chroot app keeps supplementary groups and reads /sdcard"
else
  fail "chroot app groups rc=$chroot_groups_rc groups=[$chroot_groups] sdcard=[$chroot_sdcard] err=$(cat "$TMP/chroot-groups.err") $(cat "$TMP/chroot-sdcard.err")"
fi

# 6c) dsh-run --root must really use the root chroot, and reject conflicts
runroot_out=$(DSH_CHROOT_TIMEOUT=60 dsh-run --root -- 'echo active=$DSH_CHROOT_ACTIVE; id -u' 2>"$TMP/runroot.err")
runroot_rc=$?
if [ "$runroot_rc" -eq 0 ] && printf '%s\n' "$runroot_out" | grep -q '^active=1$' &&
   printf '%s\n' "$runroot_out" | grep -q '^0$'; then
  pass "dsh-run --root uses restricted root chroot"
else
  fail "dsh-run --root rc=$runroot_rc out=[$runroot_out] err=$(cat "$TMP/runroot.err")"
fi
conflict_out=$(dsh-run --proot --root -- 'echo SHOULD_NOT_RUN' 2>&1)
conflict_rc=$?
if [ "$conflict_rc" -eq 2 ] && echo "$conflict_out" | grep -q -- '--proot 和 --root 不能同时使用' &&
   ! echo "$conflict_out" | grep -q SHOULD_NOT_RUN; then
  pass "dsh-run --proot --root rejected"
else
  fail "dsh-run conflict rc=$conflict_rc out=[$conflict_out]"
fi

# 6d) background submit, chroot timeout config and per-file limit config
det_out=$(dsh-root --detach 'echo detach-live-ok' 2>"$TMP/detach.err")
det_rc=$?
det_id=$(printf '%s\n' "$det_out" | sed -n 's/^job=//p' | head -n 1)
if [ "$det_rc" -eq 0 ] && [ -n "$det_id" ]; then
  i=0
  while [ "$i" -lt 100 ] && [ ! -f "$CHAN/done/$det_id/rc" ]; do sleep 0.1; i=$((i + 1)); done
  det_job_rc=$(cat "$CHAN/done/$det_id/rc" 2>/dev/null || echo missing)
  det_job_out=$(cat "$CHAN/done/$det_id/stdout" 2>/dev/null || true)
  if [ "$det_job_rc" = "0" ] && printf '%s\n' "$det_job_out" | grep -q '^detach-live-ok$'; then
    pass "dsh-root --detach submits in background"
  else
    fail "detach job rc=$det_job_rc out=[$det_job_out] err=$(cat "$TMP/detach.err")"
  fi
  dsh-root "rm -rf '$ANDROID_CHAN/done/$det_id'" >/dev/null 2>&1 || true
else
  fail "dsh-root --detach rc=$det_rc out=[$det_out] err=$(cat "$TMP/detach.err")"
fi

ct_file="$CHAN/chroot-timeout"
ct_android_file="$ANDROID_CHAN/chroot-timeout"
ct_state=/data/adb/dsh-ksu-bridge/config/chroot-timeout
ct_state_before=$(dsh-root "if [ -f '$ct_state' ]; then cat '$ct_state'; else echo ABSENT; fi" 2>/dev/null)
ct_had=0
ct_old=""
ct_meta=""
if [ -f "$ct_file" ]; then
  ct_had=1
  ct_old=$(cat "$ct_file" 2>/dev/null)
  ct_meta=$(dsh-root "stat -c '%u:%g %a' '$ct_android_file'" 2>/dev/null)
fi
dsh-root "mkdir -p /data/adb/dsh-ksu-bridge/config; printf '3\\n' > '$ct_state'; chmod 600 '$ct_state'" >/dev/null 2>&1
ct_state_rc=$?
dsh-root "printf '3\\n' > '$ct_android_file'; chmod 0644 '$ct_android_file'" >/dev/null 2>&1
ct_file_rc=$?
if [ "$ct_state_rc" -eq 0 ] && [ "$ct_file_rc" -eq 0 ]; then
  ct_out=$(DSH_CHROOT_TIMEOUT= dsh-chroot --detach 'sleep 10' 2>"$TMP/chroot-timeout.err")
  ct_rc=$?
  ct_id=$(printf '%s\n' "$ct_out" | sed -n 's/^job=//p' | head -n 1)
  if [ "$ct_rc" -eq 0 ] && [ -n "$ct_id" ]; then
    i=0
    while [ "$i" -lt 120 ] && [ ! -f "$CHAN/done/$ct_id/rc" ]; do sleep 0.1; i=$((i + 1)); done
    ct_job_rc=$(cat "$CHAN/done/$ct_id/rc" 2>/dev/null || echo missing)
    ct_job_err=$(tail -n 3 "$CHAN/done/$ct_id/stderr" 2>/dev/null || true)
    # Queue wait counts against the chroot deadline, so the final message can
    # report 1-3s even though the configured timeout is 3s.
    if [ "$ct_job_rc" = "124" ] &&
       printf '%s\n' "$ct_job_err" | grep -Eq 'timed out after [1-3]s'; then
      pass "chroot-timeout config applies to new chroot jobs"
    else
      fail "chroot-timeout job rc=$ct_job_rc err=[$ct_job_err] submit=$(cat "$TMP/chroot-timeout.err")"
    fi
    dsh-root "rm -rf '$ANDROID_CHAN/done/$ct_id'" >/dev/null 2>&1 || true
  else
    fail "dsh-chroot --detach rc=$ct_rc out=[$ct_out] err=$(cat "$TMP/chroot-timeout.err")"
  fi
else
  fail "cannot write chroot-timeout config"
fi
if [ "$ct_had" = "1" ]; then
  dsh-root "printf '%s\\n' '$ct_old' > '$ct_android_file'" >/dev/null 2>&1 || true
  if [ -n "$ct_meta" ]; then
    dsh-root "chown '${ct_meta%% *}' '$ct_android_file'; chmod '${ct_meta##* }' '$ct_android_file'" >/dev/null 2>&1 || true
  fi
else
  dsh-root "rm -f '$ct_android_file'" >/dev/null 2>&1 || true
fi
if [ "$ct_state_before" = "ABSENT" ]; then
  dsh-root "rm -f '$ct_state'" >/dev/null 2>&1
else
  dsh-root "printf '%s\\n' '$ct_state_before' > '$ct_state'; chmod 600 '$ct_state'" >/dev/null 2>&1
fi

fl_path=/data/adb/dsh-ksu-bridge/config/file-limit-kb
fl_before=$(dsh-root "if [ -f '$fl_path' ]; then cat '$fl_path'; else echo ABSENT; fi" 2>/dev/null)
dsh-root 'mkdir -p /data/adb/dsh-ksu-bridge/config; printf "1024\n" > /data/adb/dsh-ksu-bridge/config/file-limit-kb; chmod 600 /data/adb/dsh-ksu-bridge/config/file-limit-kb' >/dev/null 2>&1
fl_out=$(DSH_CHROOT_TIMEOUT=60 dsh-chroot 'python3 -c "import resource; print(resource.getrlimit(resource.RLIMIT_FSIZE)[0])"' 2>"$TMP/file-limit.err")
fl_rc=$?
fl_last=$(printf '%s\n' "$fl_out" | tail -n 1)
if [ "$fl_rc" -eq 0 ] && [ "$fl_last" = "1048576" ]; then
  pass "file-limit-kb config applies to new jobs"
else
  fail "file-limit rc=$fl_rc out=[$fl_out] err=$(cat "$TMP/file-limit.err")"
fi
if [ "$fl_before" = "ABSENT" ]; then
  dsh-root "rm -f '$fl_path'" >/dev/null 2>&1
else
  dsh-root "printf '%s\\n' '$fl_before' > '$fl_path'; chmod 600 '$fl_path'" >/dev/null 2>&1
fi

# 6e) a root chroot change set in the tens of thousands of paths must still
# restore App ownership/context; the old find -exec {} + path failed with
# "Argument list too long" and silently dropped the restoration.
live_owner_dir="/tmp/.dsh-owner-live-$$"
owner_out=$(DSH_CHROOT_TIMEOUT=240 dsh-chroot --root \
  "d='$live_owner_dir'; mkdir -p \"\$d\" && i=0 && while [ \"\$i\" -lt 12000 ]; do : > \"\$d/file \$i\"; i=\$((i + 1)); done && echo owner-live-created" \
  2>"$TMP/owner-create.err")
owner_create_rc=$?
owner_err=$(cat "$TMP/owner-create.err" 2>/dev/null || true)
if [ "$owner_create_rc" -eq 0 ] && printf '%s\n' "$owner_out" | grep -q '^owner-live-created$'; then
  pass "root chroot creates a large change set"
else
  fail "owner-live create rc=$owner_create_rc out=[$owner_out] err=[$owner_err]"
fi
if printf '%s\n' "$owner_err" | grep -q 'Argument list too long' ||
   printf '%s\n' "$owner_err" | grep -q '恢复文件归属'; then
  fail "large change set cleanup failed: $(printf '%s\n' "$owner_err" | tail -n 3)"
else
  pass "large change set cleanup has no ARG_MAX/restore warning"
fi
owner_bad=$(DSH_CHROOT_TIMEOUT=120 dsh-chroot \
  "find '$live_owner_dir' -xdev -user root | head -n 1" 2>/dev/null)
if [ -z "$owner_bad" ]; then
  pass "large change set restored to App ownership"
else
  fail "large change set still has root-owned files: $owner_bad"
fi
live_android_rootfs=$(dsh-root 'readlink -f /data/adb/dsh-ksu-bridge/rootfs' 2>/dev/null)
if [ -n "$live_android_rootfs" ]; then
  dsh-root "rm -rf '$live_android_rootfs$live_owner_dir'" >/dev/null 2>&1 || true
fi

# 6f) critical DNS/hosts fast repair + cleanup failure -> pending -> retry
cat > "$TMP/owner-retry-live.sh" <<'EOS'
#!/system/bin/sh
set -u
MOD=/data/adb/modules/dsh-ksu-bridge
. "$MOD/lib/paths.sh"
. "$MOD/lib/worker-job.sh"
BASE=/data/local/tmp/dsh-owner-retry-live-$$
trap 'rm -rf "$BASE"' EXIT
mkdir -p "$BASE/rootfs/etc" "$BASE/rootfs/run/systemd/resolve" \
  "$BASE/rootfs/other" "$BASE/state" "$BASE/job" || exit 1
printf 'x\n' > "$BASE/rootfs/etc/a b"
printf 'x\n' > "$BASE/rootfs/etc/c"
ln -s ../run/systemd/resolve/stub-resolv.conf "$BASE/rootfs/etc/resolv.conf"
printf '127.0.0.1 localhost\n' > "$BASE/rootfs/etc/hosts"
printf 'nameserver 192.168.1.1\n' > "$BASE/rootfs/run/systemd/resolve/stub-resolv.conf"
printf 'x\n' > "$BASE/rootfs/other/poison-name"
printf 'root\n' > "$BASE/job/mode"
: > "$BASE/job/stderr"
: > "$BASE/job/owner-marker"
touch -t 202612261000.00 "$BASE/job/owner-marker"
cat > "$BASE/fail-chown" <<'EOF'
#!/system/bin/sh
[ "$1" = "-h" ] || exit 40
ug=$2
shift 2
rc=0
for a in "$@"; do
  case "$a" in
    *poison-name*) rc=1; continue ;;
  esac
  /system/bin/chown -h "$ug" "$a" 2>/dev/null || rc=1
done
exit "$rc"
EOF
chmod 755 "$BASE/fail-chown"
CHAN_R=$(readlink -f /data/adb/dsh-ksu-bridge/channel)
ROOTFS=$BASE/rootfs
APP_UID=$(stat -c %u "$CHAN_R")
APP_GID=$(stat -c %g "$CHAN_R")
STATEDIR=$BASE/state
MODDIR=$MOD
ROOTFS_CONTEXT=""
log_msg() { printf 'log: %s\n' "$1"; }
detect_rootfs_context() { :; }
export DSH_TEST_CHOWN="$BASE/fail-chown"
if cleanup_chroot_owner "$BASE/job"; then echo cleanup_rc=0; else echo cleanup_rc=$?; fi
echo "marker_left=$([ -f "$BASE/job/owner-marker" ] && echo yes || echo no)"
echo "pending=$([ -d "$STATEDIR/chroot-owner-pending/job" ] && echo yes || echo no)"
echo "critical_owner=$(stat -c '%u:%g' "$BASE/rootfs/etc/resolv.conf" "$BASE/rootfs/run/systemd/resolve/stub-resolv.conf" "$BASE/rootfs/etc/hosts" 2>&1 | tr '\n' ' ')"
unset DSH_TEST_CHOWN
retry_chroot_owner_cleanup
echo "pending_after=$([ -d "$STATEDIR/chroot-owner-pending/job" ] && echo yes || echo no)"
echo "owners=$(stat -c '%u:%g' "$BASE/rootfs/etc/a b" "$BASE/rootfs/etc/c" 2>&1 | tr '\n' ' ')"
EOS
owner_expected=$(dsh-root 'CH=$(readlink -f /data/adb/dsh-ksu-bridge/channel); printf "%s:%s" "$(stat -c %u "$CH")" "$(stat -c %g "$CH")"' 2>/dev/null)
owner_retry_b64=$(base64 -w0 "$TMP/owner-retry-live.sh")
owner_retry_out=$(dsh-root "echo $owner_retry_b64 | /data/adb/dsh-ksu-bridge/busybox base64 -d > /data/local/tmp/dsh-owner-retry-live.sh; chmod 755 /data/local/tmp/dsh-owner-retry-live.sh; /system/bin/sh /data/local/tmp/dsh-owner-retry-live.sh; rc=\$?; rm -f /data/local/tmp/dsh-owner-retry-live.sh; exit \$rc" 2>"$TMP/owner-retry.err")
owner_retry_rc=$?
if [ "$owner_retry_rc" -eq 0 ] &&
   [ -n "$owner_expected" ] &&
   printf '%s\n' "$owner_retry_out" | grep -q '^cleanup_rc=1$' &&
   printf '%s\n' "$owner_retry_out" | grep -q '^pending=yes$' &&
   printf '%s\n' "$owner_retry_out" | grep -Fxq "critical_owner=$owner_expected $owner_expected $owner_expected " &&
   printf '%s\n' "$owner_retry_out" | grep -q '^pending_after=no$' &&
   printf '%s\n' "$owner_retry_out" | grep -Fxq "owners=$owner_expected $owner_expected "; then
  pass "critical paths survive full cleanup failure and retry on device"
else
  fail "owner cleanup retry rc=$owner_retry_rc out=[$owner_retry_out] err=$(cat "$TMP/owner-retry.err" 2>/dev/null)"
fi

# 6g) chroot phase timing record
timing_out=$(DSH_CHROOT_TIMEOUT=60 dsh-chroot --root --detach 'true' 2>"$TMP/timing.err")
timing_rc=$?
timing_id=$(printf '%s\n' "$timing_out" | sed -n 's/^job=//p' | head -n 1)
if [ "$timing_rc" -eq 0 ] && [ -n "$timing_id" ]; then
  i=0
  while [ "$i" -lt 200 ] && [ ! -f "$CHAN/done/$timing_id/rc" ]; do sleep 0.1; i=$((i + 1)); done
  timing_job_rc=$(cat "$CHAN/done/$timing_id/rc" 2>/dev/null || echo missing)
  timing_text=$(cat "$CHAN/done/$timing_id/timing" 2>/dev/null || true)
  if [ "$timing_job_rc" = "0" ] &&
     printf '%s\n' "$timing_text" | grep -q '^fix_links_ms=' &&
     printf '%s\n' "$timing_text" | grep -q '^mount_ms=' &&
     printf '%s\n' "$timing_text" | grep -q '^exec_ms=' &&
     printf '%s\n' "$timing_text" | grep -q '^cleanup_ms=' &&
     printf '%s\n' "$timing_text" | grep -q '^total_ms='; then
    pass "chroot phase timing recorded"
  else
    fail "chroot timing job rc=$timing_job_rc timing=[$timing_text] err=$(cat "$TMP/timing.err")"
  fi
  dsh-root "rm -rf '$ANDROID_CHAN/done/$timing_id'" >/dev/null 2>&1 || true
else
  fail "chroot timing submit rc=$timing_rc out=[$timing_out] err=$(cat "$TMP/timing.err")"
fi

# 6h) app chroot must use the context fast path, not the full cleanup fallback
app_timing_out=$(DSH_CHROOT_TIMEOUT=60 dsh-chroot --detach 'true' 2>"$TMP/app-timing.err")
app_timing_rc=$?
app_timing_id=$(printf '%s\n' "$app_timing_out" | sed -n 's/^job=//p' | head -n 1)
if [ "$app_timing_rc" -eq 0 ] && [ -n "$app_timing_id" ]; then
  i=0
  while [ "$i" -lt 200 ] && [ ! -f "$CHAN/done/$app_timing_id/rc" ]; do sleep 0.1; i=$((i + 1)); done
  app_timing_job_rc=$(cat "$CHAN/done/$app_timing_id/rc" 2>/dev/null || echo missing)
  app_timing_text=$(cat "$CHAN/done/$app_timing_id/timing" 2>/dev/null || true)
  if [ "$app_timing_job_rc" = "0" ] &&
     printf '%s\n' "$app_timing_text" | grep -q '^mount_ms=' &&
     printf '%s\n' "$app_timing_text" | grep -q '^exec_ms=' &&
     ! printf '%s\n' "$app_timing_text" | grep -q '^cleanup_ms=' &&
     ! printf '%s\n' "$app_timing_text" | grep -q '^critical_ms='; then
    pass "app chroot uses context fast path"
  else
    fail "app chroot timing rc=$app_timing_job_rc timing=[$app_timing_text] err=$(cat "$TMP/app-timing.err")"
  fi
  dsh-root "rm -rf '$ANDROID_CHAN/done/$app_timing_id'" >/dev/null 2>&1 || true
else
  fail "app chroot timing submit rc=$app_timing_rc out=[$app_timing_out] err=$(cat "$TMP/app-timing.err")"
fi

# 7) job input validation: oversized script and a symlink script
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

# 8) optional audit hash chain: enable, write a record, verify, restore config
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

# 9) optional chroot root command allowlist
allow_before=$(dsh-root 'if [ -f /data/adb/dsh-ksu-bridge/config/chroot-root-allow ]; then cat /data/adb/dsh-ksu-bridge/config/chroot-root-allow; else echo ABSENT; fi' 2>/dev/null)
dsh-root 'mkdir -p /data/adb/dsh-ksu-bridge/config; printf "dpkg \n" > /data/adb/dsh-ksu-bridge/config/chroot-root-allow; chmod 600 /data/adb/dsh-ksu-bridge/config/chroot-root-allow' >/dev/null 2>&1
allow_deny=$(DSH_CHROOT_TIMEOUT=30 dsh-chroot --root 'id' 2>&1); allow_deny_rc=$?
allow_ok=$(DSH_CHROOT_TIMEOUT=30 dsh-chroot --root 'dpkg --version' 2>&1); allow_ok_rc=$?
allow_pad_cmd=$(printf 'dpkg '; head -c 4100 /dev/zero | tr '\0' 'a'; printf '; id')
allow_pad=$(DSH_CHROOT_TIMEOUT=30 dsh-chroot --root "$allow_pad_cmd" 2>&1); allow_pad_rc=$?
if [ "$allow_deny_rc" -eq 126 ] && echo "$allow_deny" | grep -q '不在允许列表' &&
   [ "$allow_ok_rc" -eq 0 ] && echo "$allow_ok" | grep -q 'dpkg'; then
  pass "chroot-root allowlist rejects id and allows dpkg"
else
  fail "chroot-root allowlist deny_rc=$allow_deny_rc ok_rc=$allow_ok_rc deny=$allow_deny ok=$allow_ok"
fi
if [ "$allow_pad_rc" -eq 126 ] && echo "$allow_pad" | grep -q '超过白名单允许的 4096 字节'; then
  pass "chroot-root allowlist rejects >4096-byte padded command"
else
  fail "chroot-root allowlist padded rc=$allow_pad_rc out=$allow_pad"
fi
# 9a) allowlisted root chroot must not source the submitted environment file.
env_job="allow-env-$(date +%s)-$$"
env_new="$CHAN/.new.$env_job"
env_pwn_marker="/tmp/dsh-env-pwned-$env_job"
if mkdir -p "$env_new" 2>/dev/null &&
   printf 'chroot\n' > "$env_new/kind" &&
   printf 'root\n' > "$env_new/mode" &&
   printf '/\n' > "$env_new/cwd" &&
   printf '%s\n' "$(( $(date +%s) + 30 ))" > "$env_new/deadline" &&
   printf 'dpkg --version\n' > "$env_new/script" &&
   printf 'export DSH_ENV_PWNED=$(touch %s)\n' "$env_pwn_marker" > "$env_new/env" &&
   printf 'test\n' > "$env_new/source" &&
   mv "$env_new" "$CHAN/queue/$env_job"; then
  i=0
  while [ "$i" -lt 200 ] && [ ! -f "$CHAN/done/$env_job/rc" ]; do
    sleep 0.1
    i=$((i + 1))
  done
  env_rc=$(cat "$CHAN/done/$env_job/rc" 2>/dev/null || echo missing)
  env_out=$(cat "$CHAN/done/$env_job/stdout" 2>/dev/null || true)
  env_pwn=$(dsh-root "test -e '/data/adb/dsh-ksu-bridge/rootfs$env_pwn_marker' && echo yes || echo no" 2>/dev/null)
  if [ "$env_rc" = "0" ] && echo "$env_out" | grep -q 'dpkg' && [ "$env_pwn" = "no" ]; then
    pass "chroot-root allowlist ignores submitted env file"
  else
    fail "chroot-root allowlist env rc=$env_rc out=[$env_out] pwn=$env_pwn err=$(cat "$CHAN/done/$env_job/stderr" 2>/dev/null)"
  fi
  dsh-root "rm -rf '$ANDROID_CHAN/done/$env_job' '/data/adb/dsh-ksu-bridge/rootfs$env_pwn_marker'" >/dev/null 2>&1 || true
else
  fail "could not create allowlist env test job"
  rm -rf "$env_new" 2>/dev/null || true
fi
if [ "$allow_before" = "ABSENT" ]; then
  dsh-root 'rm -f /data/adb/dsh-ksu-bridge/config/chroot-root-allow' >/dev/null 2>&1
else
  dsh-root "printf '%s\\n' '$allow_before' > /data/adb/dsh-ksu-bridge/config/chroot-root-allow; chmod 600 /data/adb/dsh-ksu-bridge/config/chroot-root-allow" >/dev/null 2>&1
fi

# 9b) restricted root jobs cannot ptrace their parent shell
ptrace_out=$(DSH_CHROOT_TIMEOUT=60 dsh-chroot --root 'python3 -c "import ctypes,os; l=ctypes.CDLL(None,use_errno=True); r=l.ptrace(0x4206, os.getppid(), 0, 0); print(\"ptrace_ret\", r, \"errno\", ctypes.get_errno())"' 2>"$TMP/ptrace.err")
ptrace_rc=$?
if [ "$ptrace_rc" -eq 0 ] && printf '%s\n' "$ptrace_out" | grep -q 'ptrace_ret -1 errno 1'; then
  pass "restricted root cannot ptrace its parent"
else
  fail "ptrace boundary rc=$ptrace_rc out=[$ptrace_out] err=$(cat "$TMP/ptrace.err")"
fi

# 9c) restricted root jobs deny the extra high-risk syscalls (aarch64 numbers)
seccomp_out=$(DSH_CHROOT_TIMEOUT=60 dsh-chroot --root 'python3 -c "import ctypes; l=ctypes.CDLL(None,use_errno=True); nrs=[282,280,241,219,425,265,97,268]; bad=sum(1 for n in nrs if (ctypes.set_errno(0), l.syscall(n,0,0,0,0,0,0), ctypes.get_errno()!=1)[2]); print(1 if bad==0 else 0)"' 2>"$TMP/seccomp.err")
seccomp_rc=$?
if [ "$seccomp_rc" -eq 0 ] && [ "$(printf '%s\n' "$seccomp_out" | tail -n 1)" = "1" ]; then
  pass "restricted root denies extra seccomp syscalls"
else
  fail "seccomp boundary rc=$seccomp_rc out=[$seccomp_out] err=$(cat "$TMP/seccomp.err")"
fi

# 10) security self-check result and event wake state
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

# 11) file transactions: replace / rollback / conflict / delete / stage / unstage
txn_stamp="$(date +%s)-$$"
txn_target="/data/local/tmp/dsh-txn-live-$txn_stamp"
txn_stage="/data/local/tmp/dsh-stage-live-$txn_stamp"
TXN_TARGETS="$txn_target $txn_stage"
printf 'after\n' > "$TMP/txn-after"
printf 'stage-after\n' > "$TMP/stage-after"
: > "$TMP/empty-payload"

if dsh-root "printf 'before\\n' > '$txn_target' && chmod 640 '$txn_target'" >/dev/null 2>&1; then
  replace_out=$(dsh-apply replace "$txn_target" --from "$TMP/txn-after" 2>"$TMP/txn-replace.err")
  replace_rc=$?
  txid=$(printf '%s\n' "$replace_out" | sed -n 's/^txid=//p' | head -n 1)
  content=$(dsh-root "cat '$txn_target'" 2>/dev/null)
  mode=$(dsh-root "stat -c %a '$txn_target'" 2>/dev/null)
  if [ "$replace_rc" -eq 0 ] && [ -n "$txid" ] && [ "$content" = "after" ] && [ "$mode" = "640" ]; then
    pass "txn replace keeps content/metadata (txid=$txid)"
  else
    fail "txn replace rc=$replace_rc txid=${txid:-none} content=${content:-none} mode=${mode:-none} err=$(cat "$TMP/txn-replace.err")"
  fi

  if [ -n "$txid" ]; then
    rollback_rc=0
    dsh-apply rollback "$txid" >/dev/null 2>"$TMP/txn-rollback.err" || rollback_rc=$?
    content=$(dsh-root "cat '$txn_target'" 2>/dev/null)
    mode=$(dsh-root "stat -c %a '$txn_target'" 2>/dev/null)
    if [ "$rollback_rc" -eq 0 ] && [ "$content" = "before" ] && [ "$mode" = "640" ]; then
      pass "txn rollback restores original content/metadata"
    else
      fail "txn rollback rc=$rollback_rc content=${content:-none} mode=${mode:-none} err=$(cat "$TMP/txn-rollback.err")"
    fi
  else
    fail "txn rollback skipped: replace produced no txid"
  fi

  replace2_out=$(dsh-apply replace "$txn_target" --from "$TMP/txn-after" 2>"$TMP/txn-replace2.err")
  replace2_rc=$?
  txid2=$(printf '%s\n' "$replace2_out" | sed -n 's/^txid=//p' | head -n 1)
  if [ "$replace2_rc" -eq 0 ] && [ -n "$txid2" ]; then
    dsh-root "printf 'changed\\n' > '$txn_target'" >/dev/null 2>&1
    conflict_out=$(dsh-apply rollback "$txid2" 2>&1)
    conflict_rc=$?
    content=$(dsh-root "cat '$txn_target'" 2>/dev/null)
    if [ "$conflict_rc" -ne 0 ] && echo "$conflict_out" | grep -q 'changed since transaction' &&
       [ "$content" = "changed" ]; then
      pass "txn rollback refuses target changed after commit"
    else
      fail "txn conflict check rc=$conflict_rc content=${content:-none} out=$conflict_out"
    fi
  else
    fail "txn conflict setup failed rc=$replace2_rc err=$(cat "$TMP/txn-replace2.err")"
  fi

  dsh-root "printf 'delete-me\\n' > '$txn_target' && chmod 644 '$txn_target'" >/dev/null 2>&1
  delete_out=$(dsh-apply delete "$txn_target" 2>"$TMP/txn-delete.err")
  delete_rc=$?
  delete_txid=$(printf '%s\n' "$delete_out" | sed -n 's/^txid=//p' | head -n 1)
  exists_after=$(dsh-root "test -e '$txn_target' && echo yes || echo no" 2>/dev/null)
  if [ "$delete_rc" -eq 0 ] && [ -n "$delete_txid" ] && [ "$exists_after" = "no" ]; then
    del_rollback_rc=0
    dsh-apply rollback "$delete_txid" >/dev/null 2>"$TMP/txn-del-rollback.err" || del_rollback_rc=$?
    content=$(dsh-root "cat '$txn_target'" 2>/dev/null)
    if [ "$del_rollback_rc" -eq 0 ] && [ "$content" = "delete-me" ]; then
      pass "txn delete rollback restores file"
    else
      fail "txn delete rollback rc=$del_rollback_rc content=${content:-none} err=$(cat "$TMP/txn-del-rollback.err")"
    fi
  else
    fail "txn delete rc=$delete_rc txid=${delete_txid:-none} exists=${exists_after:-none} err=$(cat "$TMP/txn-delete.err")"
  fi

  empty_out=$(dsh-apply replace "$txn_target" --from "$TMP/empty-payload" 2>&1)
  empty_rc=$?
  if [ "$empty_rc" -ne 0 ] && echo "$empty_out" | grep -q 'empty payload'; then
    pass "txn empty payload rejected"
  else
    fail "txn empty payload rc=$empty_rc out=$empty_out"
  fi
else
  fail "txn setup failed: cannot create $txn_target"
fi

if dsh-root "printf 'stage-before\\n' > '$txn_stage'" >/dev/null 2>&1; then
  TXN_STAGE_TARGET="$txn_stage"
  stage_rc=0
  dsh-apply stage "$txn_stage" --from "$TMP/stage-after" >/dev/null 2>"$TMP/txn-stage.err" || stage_rc=$?
  manifest_has=$(dsh-root "grep -F -x -q '$txn_stage' /data/adb/dsh-ksu-bridge/overlay/manifest && echo yes || echo no" 2>/dev/null)
  staged_content=$(dsh-root "cat '/data/adb/dsh-ksu-bridge/overlay/files$txn_stage'" 2>/dev/null)
  target_content=$(dsh-root "cat '$txn_stage'" 2>/dev/null)
  if [ "$stage_rc" -eq 0 ] && [ "$manifest_has" = "yes" ] &&
     [ "$staged_content" = "stage-after" ] && [ "$target_content" = "stage-before" ]; then
    pass "txn stage records overlay without touching live target"
  else
    fail "txn stage rc=$stage_rc manifest=$manifest_has staged=${staged_content:-none} target=${target_content:-none} err=$(cat "$TMP/txn-stage.err")"
  fi
  unstage_rc=0
  unstage_out=$(dsh-apply unstage "$txn_stage" 2>"$TMP/txn-unstage.err") || unstage_rc=$?
  manifest_has=$(dsh-root "grep -F -x -q '$txn_stage' /data/adb/dsh-ksu-bridge/overlay/manifest && echo yes || echo no" 2>/dev/null)
  staged_exists=$(dsh-root "test -e '/data/adb/dsh-ksu-bridge/overlay/files$txn_stage' && echo yes || echo no" 2>/dev/null)
  unstage_reboot=$(printf '%s\n' "$unstage_out" | sed -n 's/^reboot_required=//p' | head -n 1)
  if [ "$unstage_rc" -eq 0 ] && [ "$manifest_has" = "no" ] && [ "$staged_exists" = "no" ] &&
     [ "$unstage_reboot" = "0" ]; then
    pass "txn unstage removes manifest entry and staged file (no unneeded reboot)"
    TXN_STAGE_TARGET=""
  else
    fail "txn unstage rc=$unstage_rc manifest=$manifest_has staged_exists=$staged_exists reboot=${unstage_reboot:-none} err=$(cat "$TMP/txn-unstage.err")"
  fi
else
  fail "txn stage setup failed: cannot create $txn_stage"
fi

# 11b) worker-style crash reconciliation for prepared transactions
cat > "$TMP/reconcile-live.sh" <<'EOS'
#!/system/bin/sh
ST=/data/local/tmp/dsh-reconcile-live-$$
T=/data/local/tmp/dsh-reconcile-target-$$
TX="$ST/transactions"
BB=/data/adb/dsh-ksu-bridge/busybox
TXN=/data/adb/modules/dsh-ksu-bridge/bin/dsh-txn
mkdir -p "$TX" "$T" || exit 1
sha() { "$BB" sha256sum "$1" | cut -d ' ' -f1; }
mk_tx() {
  d="$TX/$1"; mkdir -p "$d" || exit 1
  printf '%s\n' "$2" > "$d/status"
  printf '%s\n' "$3" > "$d/op"
  printf '%s\n' "$4" > "$d/target"
  printf '%s\n' "$5" > "$d/hash_before"
  printf '%s\n' "$6" > "$d/hash_after"
  printf '%s\n' "$7" > "$d/backup"
  printf '1\n' > "$d/time"
}
printf 'before\n' > "$T/before"
printf 'after\n' > "$T/after"
printf 'other\n' > "$T/other"
cp "$T/before" "$T/backup"
hb=$(sha "$T/before"); ha=$(sha "$T/after")
cp "$T/after" "$T/t1"; mk_tx t1 prepared replace "$T/t1" "$hb" "$ha" "$(cat "$T/backup")"
cp "$T/before" "$T/t2"; mk_tx t2 prepared replace "$T/t2" "$hb" "$ha" "$(cat "$T/backup")"
mk_tx t3 prepared delete "$T/t3" "$hb" deleted "$(cat "$T/backup")"
cp "$T/other" "$T/t4"; mk_tx t4 prepared replace "$T/t4" "$hb" "$ha" "$(cat "$T/backup")"
cp "$T/before" "$T/t5"; mk_tx t5 committed replace "$T/t5" "$hb" "$ha" "$(cat "$T/backup")"
DSH_ROOT_STATEDIR="$ST" /system/bin/sh "$TXN" --reconcile >/dev/null 2>&1
bad=0
[ "$(cat "$TX/t1/status" 2>/dev/null)" = committed ] || bad=1
[ "$(cat "$TX/t2/status" 2>/dev/null)" = aborted ] || bad=1
[ "$(cat "$TX/t3/status" 2>/dev/null)" = committed ] || bad=1
[ "$(cat "$TX/t4/status" 2>/dev/null)" = conflict ] || bad=1
[ "$(cat "$TX/t5/status" 2>/dev/null)" = rolled_back ] || bad=1
[ -f "$TX/t4/backup" ] || bad=1
if [ "$bad" = 0 ]; then echo RECONCILE=ok; else echo RECONCILE=bad; fi
rm -rf "$ST" "$T"
exit 0
EOS
rec_b64=$(base64 -w0 "$TMP/reconcile-live.sh")
dsh-root "echo $rec_b64 | /data/adb/dsh-ksu-bridge/busybox base64 -d > /data/local/tmp/dsh-reconcile-live.sh; chmod 755 /data/local/tmp/dsh-reconcile-live.sh; /system/bin/sh /data/local/tmp/dsh-reconcile-live.sh; rc=\$?; rm -f /data/local/tmp/dsh-reconcile-live.sh; exit \$rc" >"$TMP/reconcile.out" 2>"$TMP/reconcile.err"
rec_rc=$?
rec_out=$(cat "$TMP/reconcile.out" 2>/dev/null)
if [ "$rec_rc" -eq 0 ] && echo "$rec_out" | grep -q '^RECONCILE=ok$'; then
  pass "transaction crash reconciliation states"
else
  fail "reconcile live rc=$rec_rc out=[$rec_out] err=$(cat "$TMP/reconcile.err")"
fi

# 12) optional restart recovery (kills the worker; watchdog must restart it)
if [ "${DSH_DEVICE_TEST_RESTART:-0}" = "1" ]; then
  old_pid=$(dsh-root "ps -A -o PID,ARGS | awk '\$2==\"sh\" && \$3==\"/data/adb/modules/dsh-ksu-bridge/dsh-rootd.sh\" {print \$1; exit}'" 2>/dev/null)
  marker_before=$(dsh-root "stat -c '%Y %s' /data/adb/dsh-ksu-bridge/fake-links.marker 2>/dev/null" 2>/dev/null || true)

  # Put real prepared transactions in the real state directory, then kill the
  # worker. Startup reconcile must turn one into committed (rollback-able) and
  # the other into aborted (target unchanged).
  rec_stamp="$(date +%s)-$$"
  rec_t1="/data/local/tmp/dsh-reconcile-after-$rec_stamp"
  rec_t2="/data/local/tmp/dsh-reconcile-before-$rec_stamp"
  rec_tx1="live-reconcile-committed-$rec_stamp"
  rec_tx2="live-reconcile-aborted-$rec_stamp"
  RESTART_RECONCILE_TXIDS="$rec_tx1 $rec_tx2"
  RESTART_RECONCILE_TARGETS="$rec_t1 $rec_t2"
  cat > "$TMP/rec-prepare.sh" <<'EOS'
#!/system/bin/sh
S=__STAMP__
BB=/data/adb/dsh-ksu-bridge/busybox
STATE=/data/adb/dsh-ksu-bridge
T1=/data/local/tmp/dsh-reconcile-after-$S
T2=/data/local/tmp/dsh-reconcile-before-$S
B=/data/local/tmp/dsh-reconcile-backup-$S
printf 'before\n' > "$B"
printf 'after\n' > "$T1"
printf 'before\n' > "$T2"
chmod 644 "$T1" "$T2"
hb=$("$BB" sha256sum "$B" | cut -d ' ' -f1)
ha=$("$BB" sha256sum "$T1" | cut -d ' ' -f1)
ctx=$("$BB" stat -c %C "$T1" 2>/dev/null) || ctx="u:object_r:shell_data_file:s0"
for pair in "committed:$T1" "aborted:$T2"; do
  kind=${pair%%:*}
  target=${pair#*:}
  tx="$STATE/transactions/live-reconcile-$kind-$S"
  mkdir -p "$tx" || exit 1
  cp -p "$B" "$tx/backup" || exit 1
  printf 'replace\n' > "$tx/op"
  printf '%s\n' "$target" > "$tx/target"
  printf '%s\n' "$hb" > "$tx/hash_before"
  printf '%s\n' "$ha" > "$tx/hash_after"
  printf '644\n' > "$tx/mode"
  printf '0\n' > "$tx/uid"
  printf '0\n' > "$tx/gid"
  printf '%s\n' "$ctx" > "$tx/context"
  printf '1\n' > "$tx/time"
  printf 'prepared\n' > "$tx/status"
done
rm -f "$B"
echo prepared
EOS
  sed -i "s/__STAMP__/$rec_stamp/g" "$TMP/rec-prepare.sh" 2>/dev/null || true
  rec_b64=$(base64 -w0 "$TMP/rec-prepare.sh")
  dsh-root "echo $rec_b64 | /data/adb/dsh-ksu-bridge/busybox base64 -d > /data/local/tmp/dsh-rec-prepare.sh; chmod 755 /data/local/tmp/dsh-rec-prepare.sh; /system/bin/sh /data/local/tmp/dsh-rec-prepare.sh; rc=\$?; rm -f /data/local/tmp/dsh-rec-prepare.sh; exit \$rc" >"$TMP/rec-prepare.out" 2>"$TMP/rec-prepare.err" || true
  if ! grep -q '^prepared$' "$TMP/rec-prepare.out"; then
    fail "could not prepare restart reconcile transactions: $(cat "$TMP/rec-prepare.err")"
  fi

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
  dsh-root "echo $b64 | /data/adb/dsh-ksu-bridge/busybox base64 -d > /data/local/tmp/dsh-live-restart.sh; chmod 755 /data/local/tmp/dsh-live-restart.sh; setsid /system/bin/sh /data/local/tmp/dsh-live-restart.sh </dev/null >/dev/null 2>&1 & sleep 1; echo scheduled" >/dev/null 2>&1 || true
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
  marker_after=$(dsh-root "stat -c '%Y %s' /data/adb/dsh-ksu-bridge/fake-links.marker 2>/dev/null" 2>/dev/null || true)
  if [ "$marker_before" = "$marker_after" ]; then
    pass "worker restart does not rescan fake links"
  else
    fail "worker restart rescan detected: marker $marker_before -> $marker_after"
  fi

  st1=$(dsh-root "cat '/data/adb/dsh-ksu-bridge/transactions/$rec_tx1/status' 2>/dev/null" 2>/dev/null)
  st2=$(dsh-root "cat '/data/adb/dsh-ksu-bridge/transactions/$rec_tx2/status' 2>/dev/null" 2>/dev/null)
  if [ "$st1" = "committed" ] && [ "$st2" = "aborted" ]; then
    pass "worker startup reconciles prepared transactions"
  else
    fail "restart reconcile statuses: committed=$st1 aborted=$st2"
  fi
  if [ "$st1" = "committed" ]; then
    rb_rc=0
    dsh-apply rollback "$rec_tx1" >/dev/null 2>"$TMP/rec-rollback.err" || rb_rc=$?
    rb_content=$(dsh-root "cat '/data/local/tmp/dsh-reconcile-after-$rec_stamp' 2>/dev/null" 2>/dev/null)
    if [ "$rb_rc" -eq 0 ] && [ "$rb_content" = "before" ]; then
      pass "restart-reconciled transaction can be rolled back"
    else
      fail "reconciled rollback rc=$rb_rc content=${rb_content:-none} err=$(cat "$TMP/rec-rollback.err")"
    fi
  else
    fail "reconciled rollback skipped: status was $st1"
  fi
  dsh-root "rm -f '$rec_t1' '$rec_t2' '/data/local/tmp/dsh-reconcile-backup-$rec_stamp'; rm -rf '/data/adb/dsh-ksu-bridge/transactions/$rec_tx1' '/data/adb/dsh-ksu-bridge/transactions/$rec_tx2'" >/dev/null 2>&1 || true
  RESTART_RECONCILE_TXIDS=""
  RESTART_RECONCILE_TARGETS=""
else
  echo "skip - restart recovery (set DSH_DEVICE_TEST_RESTART=1 to run)"
fi

if [ "$FAIL" -ne 0 ]; then
  echo "device live checks FAILED" >&2
  exit 1
fi
echo "device live checks passed"
