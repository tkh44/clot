#!/usr/bin/env bash
# Rebuild the two releases side by side, then run one workload at a time.
set -euo pipefail
if [[ $# != 4 ]]; then
  echo "Usage: $0 UPSTREAM_CHECKOUTS LARGE_CHECKOUTS VITEST_NODE_MODULES NEW_OUTPUT_DIR" >&2
  exit 2
fi
small=$(realpath "$1")
large=$(realpath "$2")
modules=$(realpath "$3")
mkdir -- "$4"
out=$(realpath "$4")
cd "$(dirname "$0")/.."
builds=$(mktemp -d)
trap 'rm -rf -- "$builds"' EXIT
for rev in 759e6a9 1cbddd5; do
  mkdir "$builds/$rev"
  git archive "$rev" | tar -xf - -C "$builds/$rev"
  (cd "$builds/$rev" && blood build --release clot.main -o ./clot && ./native/build.sh)
  # Use isolated copies so TS test discovery cannot alter any other benchmark.
  cp -R "$builds/$rev" "$builds/$rev-ts"
  patch -d "$builds/$rev-ts" -p1 < bench/typescript.patch
  (cd "$builds/$rev-ts" && blood build --release clot.main -o ./clot)
done

node bench/large.cjs "$large" "$builds" > "$out/large.json"
for rev in 759e6a9 1cbddd5; do
  node "$builds/$rev/bench/compare.cjs" "$modules" > "$out/compare-$rev.json"
done
for rev in 1cbddd5 759e6a9; do
  node "$builds/$rev/bench/run.cjs" --series > "$out/catalog-$rev.json"
done
export CLOT_PAIR_DIR="$builds"
node bench/targets.cjs "$small" > "$out/targets.json"
for mode in wide whole fresh; do
  node bench/targets.cjs "$small" "--$mode" > "$out/$mode.json"
done
