#!/bin/sh
# Builds whisper-cli from a whisper.cpp source checkout with plain clang, no CMake.
# CPU backend + Accelerate BLAS (macOS, Apple Silicon). No network, no install step.
#
#   git clone --depth 1 --branch v1.9.5 https://github.com/ggml-org/whisper.cpp.git <src>
#   (tag v1.9.5 -> commit d1be6fde11ac6e0407606b4e42fe72d34add8037)
#   sh scripts/build-whisper.sh <src> vendor/whisper
#
# With CMake installed, the upstream way works too:
#   cmake -B build -DWHISPER_SDL2=OFF -DGGML_METAL=OFF && cmake --build build --config Release
set -eu

SRC=${1:?usage: build-whisper.sh <whisper.cpp source dir> <out dir>}
OUT=${2:?usage: build-whisper.sh <whisper.cpp source dir> <out dir>}
[ "$(uname -s)" = Darwin ] || { echo "this script is for macOS; use CMake elsewhere" >&2; exit 2; }
[ "$(uname -m)" = arm64 ] || { echo "this script is for Apple Silicon; use CMake elsewhere" >&2; exit 2; }

OBJ="$OUT/obj"
mkdir -p "$OBJ" "$OUT/bin" "$OUT/gen" "$OUT/models"
G="$SRC/ggml"
printf '#pragma once\n#define GGML_VERSION "0.26.0"\n#define GGML_COMMIT "d1be6fd"\n' > "$OUT/gen/ggml-version.h"

COMMON="-O3 -DNDEBUG -mcpu=native -fno-finite-math-only -D_XOPEN_SOURCE=600 -D_DARWIN_C_SOURCE -DGGML_USE_CPU -DGGML_USE_BLAS -DGGML_SCHED_MAX_COPIES=4 -I$SRC/examples -I$G/include -I$G/src -I$G/src/ggml-cpu -I$OUT/gen -I$SRC/include -I$SRC/src"
ACC="-DGGML_USE_ACCELERATE -DACCELERATE_NEW_LAPACK -DACCELERATE_LAPACK_ILP64 -DGGML_BLAS_USE_ACCELERATE"
CC="clang -std=c11 $COMMON $ACC"
CXX="clang++ -std=c++17 $COMMON $ACC"

n=0
build() { # <compiler> <source> ; one object per source, compiled in parallel batches
  n=$((n + 1))
  o="$OBJ/$(echo "$2" | sed "s|$SRC/||; s|/|_|g").o"
  $1 -c "$2" -o "$o" &
  [ $((n % 8)) -eq 0 ] && wait
  return 0
}

for f in ggml.c ggml-alloc.c ggml-quants.c; do build "$CC" "$G/src/$f"; done
for f in ggml.cpp ggml-backend.cpp ggml-backend-meta.cpp ggml-opt.cpp ggml-threading.cpp gguf.cpp ggml-backend-reg.cpp ggml-backend-dl.cpp; do build "$CXX" "$G/src/$f"; done
for f in ggml-cpu.c quants.c arch/arm/quants.c; do build "$CC" "$G/src/ggml-cpu/$f"; done
for f in ggml-cpu.cpp repack.cpp hbm.cpp traits.cpp amx/amx.cpp amx/mmq.cpp tiled/tiled.cpp tiled/tiled-kernel.cpp binary-ops.cpp unary-ops.cpp vec.cpp ops.cpp arch/arm/repack.cpp arch/arm/cpu-feats.cpp; do
  build "$CXX -DGGML_USE_CPU_REPACK" "$G/src/ggml-cpu/$f"
done
build "$CXX" "$G/src/ggml-blas/ggml-blas.cpp"
build "$CXX -DWHISPER_VERSION=\"1.9.5\"" "$SRC/src/whisper.cpp"
build "$CXX" "$SRC/src/aneforge/whisper-aneforge.cpp"
for f in common.cpp common-ggml.cpp common-whisper.cpp grammar-parser.cpp cli/cli.cpp; do build "$CXX" "$SRC/examples/$f"; done
wait

clang++ -o "$OUT/bin/whisper-cli" "$OBJ"/*.o -framework Accelerate -lpthread
echo "built $OUT/bin/whisper-cli"
