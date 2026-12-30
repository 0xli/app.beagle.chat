#!/bin/bash
set -euo pipefail
D=$(cd "$(dirname "$0")" && pwd)
command -v emcc >/dev/null || { echo 'emcc is required' >&2; exit 1; }
"$D/build-common.sh" wasm emcc emar emranlib llvm-strip '-fvisibility=hidden' '' --enable-cross-compile --arch=wasm32 --target-os=none --cc=emcc --ar=emar --ranlib=emranlib --disable-pthreads
B="$D/build/wasm"; emcc -O3 -I"$D/include" -I"$B/install/include" "$D/src/beagle_wma.c" "$B/install/lib/libavformat.a" "$B/install/lib/libavcodec.a" "$B/install/lib/libswresample.a" "$B/install/lib/libavutil.a" -s EXPORTED_FUNCTIONS='["_beagle_wma_memory","_beagle_wma_free","_malloc","_free"]' -s EXPORTED_RUNTIME_METHODS='["HEAPU8","getValue","UTF8ToString"]' -s INITIAL_MEMORY=33554432 -s ALLOW_MEMORY_GROWTH=1 -s MAXIMUM_MEMORY=4GB -s MODULARIZE=1 -s EXPORT_ES6=1 -s EXPORT_NAME=createBeagleWma -s ENVIRONMENT=web,worker,node -s FILESYSTEM=0 --no-entry -o "$B/beaglewma.mjs"
wc -c "$B/beaglewma.wasm"
