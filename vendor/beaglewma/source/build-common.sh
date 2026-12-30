#!/bin/bash
set -euo pipefail
ROOT=$(cd "$(dirname "$0")" && pwd)
FFMPEG_SOURCE=${FFMPEG_SOURCE:?Set FFMPEG_SOURCE to the FFmpeg n7.1.1 source directory}
NAME=$1; CC=$2; AR=$3; RANLIB=$4; STRIP=$5; CFLAGS=$6; LDFLAGS=$7; shift 7
B="$ROOT/build/$NAME"; mkdir -p "$B/ff" "$B/install"
cd "$B/ff"
CC="$CC" AR="$AR" RANLIB="$RANLIB" "$FFMPEG_SOURCE/configure" --prefix="$B/install" --disable-everything --disable-programs --disable-doc --disable-network --disable-autodetect --disable-debug --disable-avdevice --disable-avfilter --disable-postproc --disable-swscale --enable-avformat --enable-avcodec --enable-avutil --enable-swresample --enable-demuxer=asf --enable-decoder=wmav1,wmav2,wmapro,wmalossless,wmavoice --disable-x86asm --enable-pic --extra-cflags="-Os $CFLAGS" --extra-ldflags="$LDFLAGS" "$@" > "$B/configure.log"
nice -n 10 make -j6 > "$B/make.log" 2>&1
nice -n 10 make install > "$B/install.log" 2>&1
