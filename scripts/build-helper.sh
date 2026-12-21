#!/bin/sh
# Build the trusted chroot helper for the target architecture.
# Requires a static C compiler (musl-gcc is used by default).
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
CC=${CC:-musl-gcc}
OUT="$ROOT/bin/dsh-chroot-helper"
TMP="$ROOT/bin/.dsh-chroot-helper.$$"
mkdir -p "$ROOT/bin"
"$CC" -Os -static -s -Wall -Wextra -Werror \
  -idirafter /usr/include -idirafter /usr/include/aarch64-linux-gnu \
  -ffunction-sections -fdata-sections \
  -Wl,--gc-sections -o "$TMP" "$ROOT/src/dsh-chroot-helper.c"
chmod 0755 "$TMP"
mv -f "$TMP" "$OUT"
echo "built $OUT"
