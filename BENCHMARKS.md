# Benchmarks

These comparisons answer two different questions. The upstream runs measure a single CLI invocation on existing JavaScript projects. The catalog fixture measures how much work Clot can reuse across repeated rounds.

We used Linux x86-64, an AMD Ryzen 9 9950X3D, Node 26.15.1, npm 11.21.3 and Blood 0.0.25. The [runner revision](https://github.com/tkh44/clot/commit/77bed9d3ea13694769c5d821d926c52f005e7302) was compiled in release mode. Each runner had six slots. CPU profiling was disabled.

## Existing projects

![Median end-to-end wall times for Node and Clot across four projects](docs/upstream.svg)

The chart covers **1,251 tests in 64 files**. Each link below pins the source revision. These are selected `node:test` suites. Package builds, linting, coverage, other test frameworks and type checks are outside the measurement.

| Project | Selection | Files | Tests |
| --- | --- | ---: | ---: |
| [Fastify](https://github.com/fastify/fastify/tree/cacaf30e2d2b7e476baa06760ccf9aea4cd1d49a/test) | All `*.test.js` in `test/diagnostics-channel` and `test/http-methods` | 25 | 121 |
| [Marked](https://github.com/markedjs/marked/tree/3ce271c1048aa788e3c7225f9e523c9932e7db89/test/unit) | `test/unit/*.test.js` | 7 | 562 |
| [Nano ID](https://github.com/ai/nanoid/tree/194748e3074ecf4252bde95afabf28141b83aade/test) | `test/*.test.js` | 4 | 91 |
| [Pino](https://github.com/pinojs/pino/tree/1cb7c3aeab6883cfa5b7ecdfc1cff6ecd590da40/test) | `test/*.test.js` with a literal `node:test` import | 28 | 477 |

[The harness](bench/upstream.cjs) compares the discovered file list with Node's glob results before timing. It then runs Node with `--test --test-reporter=tap --test-concurrency=6` and the selected files, and Clot with `-j 6 --json` and the matching includes. Each command starts a fresh process. The external clock includes startup, output capture and shutdown. It excludes setup and result parsing. Clot also performs discovery inside the measured invocation.

Each project gets one warmup pair excluded from the results followed by eight measured pairs, alternating which runner goes first. The chart shows the median wall time of each runner. The harness checks every run against the same sorted list of TAP test and suite names, including nesting and duplicates. It rejects failed, cancelled, skipped or pending tests, mismatched file plans and divergent totals.

We ran the full comparison twice on a shared workstation. The chart uses the [second series](bench/results/upstream.json). The [first series](bench/results/upstream-shared.json) overlapped heavier machine activity. Use both to judge variability. Small timing differences can reverse between trials.

### Reproduce the upstream run

Build Clot following the [README](README.md). Start in the Clot repository with Git, Node and npm on your path. Review the pinned repositories before running their build scripts and tests.

```sh
work=$(mktemp -d)
clot_benchmark_checkout() {
  git clone --quiet --no-checkout "https://github.com/$1.git" "$work/${1#*/}" &&
    git -C "$work/${1#*/}" checkout --quiet --detach "$2"
}
clot_benchmark_checkout fastify/fastify cacaf30e2d2b7e476baa06760ccf9aea4cd1d49a
clot_benchmark_checkout markedjs/marked 3ce271c1048aa788e3c7225f9e523c9932e7db89
clot_benchmark_checkout ai/nanoid 194748e3074ecf4252bde95afabf28141b83aade
clot_benchmark_checkout pinojs/pino 1cb7c3aeab6883cfa5b7ecdfc1cff6ecd590da40
(cd "$work/fastify" && npm install --ignore-scripts --no-fund --no-audit)
(cd "$work/pino" && npm install --ignore-scripts --no-fund --no-audit)
(cd "$work/marked" && npm ci --ignore-scripts --no-fund --no-audit && npm run build:esbuild)
node bench/upstream.cjs "$work" > "$work/upstream.json"
```

Nano ID's selected tests need no dependency installation. Fastify and Pino use unlocked npm installs, so resolved dependency versions can change. The harness requires clean checkouts and checks each commit. It never edits the selected tests.

## Repeated rounds

![First round and rerun medians for the synthetic catalog suite](docs/workers.svg)

[The catalog benchmark](bench/run.cjs) generates six CommonJS files in a temporary directory. Each imports a [read-only catalog](bench/catalog.cjs) of 24,000 rows and makes 12 queries. The queries filter, rank and check the top ten records. A persistent worker can retain the imported catalog while every query and assertion runs again. This workload favors reuse when initialization takes a large share of runtime.

The chart uses [nine trials](bench/results/catalog.json), rotating the first engine. Each engine runs eleven rounds per trial. The first column shows median first-round time. The second shows the median of each trial's ten-round rerun median. Clot's clock includes planning and initial worker startup. It excludes CLI startup, printing and final shutdown. Every round checks the 72 passing names including duplicates and the number of persistent jobs.

```sh
./native/build.sh
node bench/run.cjs
node bench/run.cjs --series > /tmp/clot-catalog.json
```

To regenerate the README graphics from the checked-in measurements, run `node bench/charts.cjs`. To chart a new run, replace `bench/results/catalog.json` and `bench/results/upstream.json` with the corresponding outputs first. The catalog chart requires all three engines.
