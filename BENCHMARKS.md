# Benchmarks

The CLI comparisons measure a new process from launch through exit. Watch measurements start with a real file write. Warm rounds use Clot's internal timer. Each speedup divides the baseline median by the Clot median before rounding.

We used Linux x86-64, an AMD Ryzen 9 9950X3D, Node 26.15.1, npm 11.21.3 and Blood 0.0.25. Clot was compiled in release mode with CPU profiling disabled. These are short runs on a shared workstation. Rerun the harness on your own hardware before drawing conclusions about small differences.

## Matched JavaScript workload

![Vitest versus Clot shared on 72 synthetic ESM tests, including two types of file edits](docs/compare.svg)

[The harness](bench/compare.cjs) creates six ESM test files that query a 24,000-row catalog. Only the registration import differs between Vitest 5.1.2 and `node:test`. All assertions use `node:assert/strict`. The runners have six slots. Vitest uses `--pool=threads --maxWorkers=6` and a minimal reporter. Clot uses `--engine shared` without splits. Node uses `--test` with the files supplied directly.

- **CLI** measures six trials per runner with rotating order. Node's median was 78.9 ms, Clot's 77.1 ms and Vitest's 222.7 ms.
- **Watch** measures eight saves to a shared dependency followed by eight saves to a single test file in each runner. Timing includes debounce, scheduling, execution and checking the returned names. Versioned names verify each save was observed. All 72 cases ran on a dependency change and 12 ran on a test edit.

This fixture tests plain JavaScript and favors low startup cost. The **2.89×** CLI and **8.75×** full watch speedups compare Clot with Vitest on this fixture only. Different isolation guarantees and watcher defaults matter. These timings do not predict the cost of a project using TypeScript transforms, Vite plugins, browser tests or mocks. See the [raw trials](bench/results/compare.json).

```sh
blood build --release clot.main -o ./clot
tools=$(mktemp -d)
npm install --prefix "$tools" --ignore-scripts --no-audit --no-fund vitest@5.1.2
node bench/compare.cjs "$tools/node_modules" > "$tools/compare.json"
```

## Existing projects

![Node CLI versus Clot shared at six slots, with full warm round times and individual test file edit times](docs/targets.svg)

The chart covers **1,251 tests in 64 files**. Each link below pins the source revision. These are selected `node:test` suites. Package builds, linting, coverage, other test frameworks and type checks are outside the measurement.

| Project | Selection | Files | Tests |
| --- | --- | ---: | ---: |
| [Fastify](https://github.com/fastify/fastify/tree/cacaf30e2d2b7e476baa06760ccf9aea4cd1d49a/test) | All `*.test.js` in `test/diagnostics-channel` and `test/http-methods` | 25 | 121 |
| [Marked](https://github.com/markedjs/marked/tree/3ce271c1048aa788e3c7225f9e523c9932e7db89/test/unit) | `test/unit/*.test.js` | 7 | 562 |
| [Nano ID](https://github.com/ai/nanoid/tree/194748e3074ecf4252bde95afabf28141b83aade/test) | `test/*.test.js` | 4 | 91 |
| [Pino](https://github.com/pinojs/pino/tree/1cb7c3aeab6883cfa5b7ecdfc1cff6ecd590da40/test) | `test/*.test.js` with a literal `node:test` import | 28 | 477 |

### Shared workers and reviewed splits

[The shared benchmark](bench/targets.cjs) checks the selected files, then runs six pairs of CLI commands, alternating order. Node gets the same test paths with `--test --test-reporter=tap --test-concurrency=6`. Clot uses `--engine shared -j 6 --json` with matching includes. The external clock includes discovery for Clot, process startup, output capture and shutdown. It excludes result parsing.

One untimed fresh reference run provides expected test names and durations. For three projects we reviewed independent groups in specific files and generated reusable plans. The [recorded samples](bench/results/targets.json) include the exact split arguments. Marked's manual-page tests stay together because they write the same file. Splitting can repeat setup and suite wrappers. The harness compares nested test paths with duplicate counts, checks each Clot file against the reference and rejects failures, skips and pending cases. Matching names cannot prove that shared state is harmless.

| Project | Reference + plan | Files split | Edits under 50 ms | Slowest edit |
| --- | ---: | ---: | ---: | ---: |
| Fastify | 471.5 ms | 0 | 24 / 25 | 51.8 ms |
| Marked | 1,282.1 ms | 1 | 5 / 7 | 1,412.4 ms |
| Nano ID | 307.5 ms | 3 | 1 / 4 | 273.5 ms |
| Pino | 596.5 ms | 3 | 23 / 28 | 438.6 ms |

Preparation is excluded from CLI times. Fastify needs no plan and its reference run serves only to check the harness. For the other projects, add the reference and plan cost when starting from scratch. Reuse a plan only while its groups remain independent.

**Warm round** is the median of rounds 2–9 in one Clot invocation. Every selected test runs each round. The clock includes planning and execution and excludes printing and shutdown. There is no warm Node baseline in this series.

**Test edit** measures the time from appending a comment to parsing Clot's JSON report, once per file on a disposable copy. The initial `watch --changed` round runs all files. Each edit must rerun exactly the expected file with its full set of cases. Watch uses no split plan. Across files the median was 10.2 ms. Marked's CLI file took 1.41 seconds. Nano ID's CLI subprocesses and large distribution checks, and Pino's 100 ms waits, still run in full.

### How much comes from splitting?

We repeated the CLI benchmark with [whole files at six slots](bench/results/whole.json) and [reviewed plans at 14 slots](bench/results/wide.json). The table gives the ratio of Node time to Clot time within each series. **Below 1× means Clot was slower.** Each runner received the same concurrency limit. At 14 slots Nano ID uses finer splits to expose more parallel work. The other plans keep their group counts. Fastify always runs whole files.

| Project | 6 slots, whole files | 6 slots, planned | 14 slots, planned |
| --- | ---: | ---: | ---: |
| Fastify | 2.28× | 2.31× | 1.21× |
| Marked | 0.96× | 2.48× | 2.42× |
| Nano ID | 0.96× | 1.43× | 1.62× |
| Pino | 1.18× | 1.75× | 2.14× |

Fastify benefits from loading a common dependency across many short files. With more workers, each thread has fewer opportunities to reuse packages. Marked spends much of its time inside a single CLI file, so parallelizing independent cases matters more. Pino benefits from overlapping waits. The gains depend on how the work is distributed.

### Historical fresh process comparison

![Median end-to-end wall times for Node and the original Clot fresh engine](docs/upstream.svg)

This earlier series used [revision 77bed9d](https://github.com/tkh44/clot/commit/77bed9d3ea13694769c5d821d926c52f005e7302). [The harness](bench/upstream.cjs) compares the discovered file list with Node's glob results before timing. It then runs Node with `--test --test-reporter=tap --test-concurrency=6` and the selected files, and Clot with `-j 6 --json` and the matching includes. Each command starts a fresh process. The external clock includes startup, output capture and shutdown. It excludes setup and result parsing. Clot also performs discovery inside the measured invocation.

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
node bench/targets.cjs "$work" > "$work/targets.json"
node bench/targets.cjs "$work" --whole > "$work/whole.json"
node bench/targets.cjs "$work" --wide > "$work/wide.json"
node bench/upstream.cjs "$work" > "$work/upstream.json"
```

Nano ID's selected tests need no dependency installation. Fastify and Pino use unlocked npm installs, so resolved dependency versions can change. The harness requires clean checkouts and checks each commit. It never edits the selected tests.

## Historical CommonJS worker comparison

![First round and rerun medians for the synthetic catalog suite](docs/workers.svg)

[The catalog benchmark](bench/run.cjs) generates six CommonJS files in a temporary directory. Each imports a [read-only catalog](bench/catalog.cjs) of 24,000 rows and makes 12 queries. The queries filter, rank and check the top ten records. A persistent worker can retain the imported catalog while every query and assertion runs again. This workload favors reuse when initialization takes a large share of runtime.

The chart uses [nine trials](bench/results/catalog.json), rotating the first engine. Each engine runs eleven rounds per trial. The first column shows median first-round time. The second shows the median of each trial's ten-round rerun median. Clot's clock includes planning and initial worker startup. It excludes CLI startup, printing and final shutdown. Every round checks the 72 passing names including duplicates and the number of persistent jobs.

```sh
./native/build.sh
node bench/run.cjs
node bench/run.cjs --series > /tmp/clot-catalog.json
```

To regenerate the README graphics from the checked-in measurements, run `node bench/charts.cjs`. To chart a new run, replace the corresponding JSON files in `bench/results/` first. The catalog chart requires all three engines.
