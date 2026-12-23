#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE_ROOT="$ROOT/../eleeye-master"
SRC="$ENGINE_ROOT/eleeye"
OUT_DIR="$ROOT/build"
mkdir -p "$OUT_DIR"
g++ -DNDEBUG -O2 -pthread -Wno-deprecated-declarations -Wno-unused-result \
  -o "$OUT_DIR/eleeye-original" \
  "$ENGINE_ROOT/base/pipe.cpp" \
  "$SRC/ucci.cpp" "$SRC/pregen.cpp" "$SRC/position.cpp" "$SRC/genmoves.cpp" \
  "$SRC/hash.cpp" "$SRC/book.cpp" "$SRC/movesort.cpp" "$SRC/preeval.cpp" \
  "$SRC/evaluate.cpp" "$SRC/search.cpp" "$SRC/eleeye.cpp"
