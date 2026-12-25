#!/bin/sh
# Run every local Node regression suite. New tests/*.test.js files are picked
# up automatically; CI and release checks use this one entry point.
set -u

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd) || exit 1
cd "$ROOT" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "tests/run-all.sh: node not found" >&2
  exit 1
fi

status=0
run() {
  run_label=$1
  shift
  printf '== %s\n' "$run_label"
  "$@" || {
    rc=$?
    printf 'FAIL %s (exit %s)\n' "$run_label" "$rc" >&2
    status=1
  }
}

run "webroot/app.js syntax" node --check webroot/app.js
run "version consistency" node scripts/check-version.js

found=0
for test in tests/*.test.js; do
  [ -f "$test" ] || continue
  found=1
  run "$test" node "$test"
done
if [ "$found" -ne 1 ]; then
  echo "tests/run-all.sh: no tests/*.test.js found" >&2
  exit 1
fi

if [ "$status" -eq 0 ]; then
  echo "all tests passed"
else
  echo "some tests failed" >&2
fi
exit "$status"
