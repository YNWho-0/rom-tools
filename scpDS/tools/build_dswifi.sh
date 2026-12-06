#!/bin/bash
# Builds a patched DSWiFi (and the ARM7 core that contains it) for scpDS.
# Runs inside the BlocksDS Docker image; see build.ps1.
#
# The patch (patches/dswifi-1.25.0-dsiftp.patch) comes from DSi FTP
# (https://github.com/nuraghex/dsi-ftp-nand-sd, MIT licence). It enlarges the
# TCP receive window from 4 to 16 segments plus the buffers that hold it, which
# roughly doubles upload speed to the DSi, and fixes two small bugs.
#
# Output (copied, no symlinks, so it survives the bind mount):
#   dswifi-patched/libs/dswifi/{include,lib}
#   dswifi-patched/arm7_dswifi.elf
# Nothing is rebuilt if the patch hasn't changed.
set -e
cd "$(dirname "$0")/.."

SDK_VER=1.25.0
PATCH="$PWD/patches/dswifi-$SDK_VER-dsiftp.patch"
BASE="${BLOCKSDS:-/opt/wonderful/thirdparty/blocksds/core}"
OUT="$PWD/dswifi-patched"
WORK=/tmp/dswifi-build
SRC="$WORK/sdk"
TREE="$WORK/blocksds-patched"

if ! grep -q "v$SDK_VER" "$BASE/version.txt"; then
    echo "build_dswifi: $BASE is not BlocksDS $SDK_VER (the patch is for that version)" >&2
    exit 1
fi

SUM="$(sha256sum "$PATCH" | cut -d' ' -f1)"
if [ "$(cat "$OUT/.patch-sum" 2>/dev/null)" = "$SUM" ] && [ -f "$OUT/arm7_dswifi.elf" ]; then
    echo "build_dswifi: up to date"
    exit 0
fi

source /opt/wonderful/bin/wf-env

echo "build_dswifi: getting the BlocksDS $SDK_VER source"
rm -rf "$WORK"
mkdir -p "$WORK"
git -c advice.detachedHead=false clone -q --branch "v$SDK_VER" --depth 1 \
    https://codeberg.org/blocksds/sdk.git "$SRC"
git -C "$SRC" submodule update -q --init --depth 1 libs/dswifi
git -C "$SRC/libs/dswifi" submodule update -q --init --depth 1
git -C "$SRC/libs/dswifi" apply "$PATCH"

echo "build_dswifi: building DSWiFi"
BLOCKSDS="$BASE" make -C "$SRC/libs/dswifi" -j"$(nproc)" >/dev/null
mkdir -p "$TREE/libs" "$TREE/sys/arm7/main_core"
BLOCKSDS="$BASE" make -C "$SRC/libs/dswifi" install INSTALLDIR="$TREE/libs/dswifi" >/dev/null

# A BlocksDS tree that is the installed one except for libs/dswifi
for e in "$BASE"/*; do n="$(basename "$e")"; [ "$n" = libs ] || [ "$n" = sys ] || ln -s "$e" "$TREE/$n"; done
for e in "$BASE"/libs/*; do [ "$(basename "$e")" = dswifi ] || ln -s "$e" "$TREE/libs/"; done
for e in "$BASE"/sys/*; do [ "$(basename "$e")" = arm7 ] || ln -s "$e" "$TREE/sys/"; done
for e in "$BASE"/sys/arm7/*; do [ "$(basename "$e")" = main_core ] || ln -s "$e" "$TREE/sys/arm7/"; done

echo "build_dswifi: building the ARM7 core"
cd "$SRC/sys/arm7/main_core"
BLOCKSDS="$TREE" make dswifi -j"$(nproc)" >/dev/null

echo "build_dswifi: copying the result"
cd - >/dev/null
rm -rf "$OUT"
mkdir -p "$OUT/libs"
cp -rL "$TREE/libs/dswifi" "$OUT/libs/dswifi"
cp "$SRC/sys/arm7/main_core/arm7_dswifi.elf" "$OUT/"
echo "$SUM" > "$OUT/.patch-sum"
echo "build_dswifi: done"
