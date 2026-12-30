# Benchmarks

## Fast mode

![Time from CLI launch to process exit for six runner configurations](docs/fast.svg)

On Linux x86-64, Ryzen 9 9950X3D, Node 26.15.1 and Blood 0.0.25, we rotated six configurations over 12 trials per workload. Each sample starts a new CLI process with output captured and ends when it exits. The files and installed dependencies are already on disk. Filesystem caches can be warm. The benchmark excludes fixture generation and report parsing.

| Runner | One file, 12 tests | 24 files, 288 tests | Six files, 72 queries |
| --- | ---: | ---: | ---: |
| Clot fast | 16.78 ms | 24.55 ms | 60.83 ms |
| uvu 0.5.6 | 23.24 ms | 31.98 ms | 68.00 ms |
| Vitest 5.1.2, one thread, isolation off | 179.07 ms | 209.13 ms | 232.78 ms |
| Clot fast, isolated | 26.94 ms | 61.18 ms | 47.54 ms |
| Node, process isolation | 52.69 ms | 153.58 ms | 73.56 ms |
| Vitest 5.1.2, threads, isolation on | 180.07 ms | 338.58 ms | 204.26 ms |

The [harness](bench/fast.cjs) writes matched ESM cases with each runner's registration API and identical Node strict assertions. The first two selections use integer arithmetic. In the last selection each case filters and sorts a 24,000-row catalog and checks the top ten. One-process runs can reuse the catalog. Isolated files pay to initialize it again and can compute in parallel. The last three configurations allow up to six jobs.

A separate untimed run records every completed case name and compares the multiset with the expected selection. Every timed command must exit successfully with the expected pass count. Clot prints a summary, Node emits TAP, Vitest uses its dot reporter and uvu uses its normal CLI output with color disabled. Report detail, transforms and isolation differ. This exercise measures CLI feedback on these fixtures. It does not cover watch latency, mocks, bundling, browser tests or general application speed.

```sh
npm ci --ignore-scripts
blood build --release clot.main -o ./clot
node bench/fast.cjs > fast-local.json
```

[Recorded samples](bench/results/fast.json) include every time in milliseconds. Use `ROUNDS=1` for a smoke test.

## Earlier node:test comparisons

We rebuilt [759e6a9](https://github.com/tkh44/clot/commit/759e6a9) and [1cbddd5](https://github.com/tkh44/clot/commit/1cbddd5) from source. The second revision includes the [worker changes](https://github.com/tkh44/clot/commit/d7480b2) and a follow-up fix for incomplete responses on large reports and embedded shutdown. The first attempt with d7480b2 timed out on fast-json-stringify. We discarded the incomplete series, added a 300 KB regression test and restarted every benchmark with the corrected build.

All measurements used the same Linux x86-64 workstation, AMD Ryzen 9 9950X3D, Node 26.15.1, npm 11.21.3 and Blood 0.0.25. Profiling was off. The charts use medians. Percentages measure elapsed time change relative to the earlier Clot build, calculated before rounding. Negative values mean less time. Gray bars mark changes smaller than 2% in either direction for readability. The shading does not indicate statistical significance.

## Full suite runs

![Six-slot comparisons of the same test selections on Node and two Clot revisions](docs/revisions.svg)

The sum of eight CLI medians fell **4.3%**, from **7,820.55 ms** to **7,482.65 ms**. This summary weights long suites more heavily. We ran each project separately. Commander.js and fast-json-stringify accounted for 336 ms of the 338 ms net reduction. Both finished sooner in all four paired trials. The four smaller suites together took 16 ms longer.

The two largest gains occurred on projects that mix fresh processes and shared workers. With six slots, both projects can now use five shared workers and one fresh process. Previously they used three of each. Other worker changes landed at the same time, so the measurements cannot isolate the effect of scheduling alone.

### Selection and checks

| Project | Selection | Files | Tests |
| --- | --- | ---: | ---: |
| [Fastify](https://github.com/fastify/fastify/tree/cacaf30e2d2b7e476baa06760ccf9aea4cd1d49a/test) | All `*.test.js` in `test/diagnostics-channel` and `test/http-methods` | 25 | 121 |
| [Marked](https://github.com/markedjs/marked/tree/3ce271c1048aa788e3c7225f9e523c9932e7db89/test/unit) | `test/unit/*.test.js` | 7 | 562 |
| [Nano ID](https://github.com/ai/nanoid/tree/194748e3074ecf4252bde95afabf28141b83aade/test) | `test/*.test.js` | 4 | 91 |
| [Pino](https://github.com/pinojs/pino/tree/1cb7c3aeab6883cfa5b7ecdfc1cff6ecd590da40/test) | `test/*.test.js` with a literal `node:test` import | 28 | 477 |
| [Commander.js](https://github.com/tj/commander.js/tree/6d7d1143f1a681dae2116f216cf255212a6208f8) | Top-level test files in `tests` with .js, .cjs or .mjs extensions | 109 | 1,430 |
| [fast-json-stringify](https://github.com/fastify/fast-json-stringify/tree/8ad2b5f6f4ef8f6aa6c154b58936b15f573bd93f) | All `test/**/*.test.js` | 75 | 856 |
| [GraphQL.js](https://github.com/graphql/graphql-js/tree/c26e00088bdc4d048566da6d7015e985d0817ffc) | `src/**/__tests__/**/*-test.ts`, excluding separate fuzz and integration commands | 178 | 3,539 |
| [markdown-it](https://github.com/markdown-it/markdown-it/tree/17d8b39b7b48b9f462048a2ca10af7b5c985e411) | CommonMark and markdown-it source tests, excluding the distribution build tests | 7 | 997 |

Each CLI timing spans startup through exit, including output capture and excluding result parsing. Node receives the selected paths and uses `--test --test-concurrency=6 --test-reporter=tap`. Clot discovers files and uses `--engine shared -j 6 --json`. Trials start with Node, then the earlier and updated builds. Every second trial reverses that order, including the extra GraphQL.js baseline. Each run checks the file selection and nested names including duplicates. Failures, cancellations, skips and pending cases invalidate a run. Builds, installation, coverage, type checks and lint are outside the timings.

- [Four original projects](bench/results/paired/targets.json) have six trials per runner. Both builds use the same plan generated once per project from a successful fresh reference. Marked, Nano ID and Pino split reviewed independent groups within slow files. Fastify runs whole files. Plan preparation is separate and recorded as `preparationMs`. Split suites can repeat setup, so the [harness](bench/targets.cjs) compares nested test paths per file and counts cases independently of repeated suite wrappers.
- [Four larger projects](bench/results/paired/large.json) have four trials per runner. The [harness](bench/large.cjs) compares suite names and counts as well. All files run whole. Four Commander.js files with the `.cjs` extension, four fast-json-stringify files that mutate the timezone and one markdown-it file that checks `isMainThread` run in fresh processes on both builds.
- GraphQL.js uses the same [experimental discovery patch](bench/typescript.patch) on both builds. Node handles type stripping. The node:test command discovers JavaScript tests only. The newer fast command discovers TypeScript tests using the Clot API. GraphQL.js normally uses single-process testing. With those isolation settings and TAP reporting its Node median was **1,450.3 ms** versus **1,188 ms** for Clot, a **1.22×** ratio. The chart's six-slot Node baseline of 3,015.5 ms gives a larger 2.54× ratio.

A matching test list cannot establish isolation. Shared workers can retain mutable package state. Check behavior with the default fresh engine on your own project.

## Warm rounds and file edits

![Full warm rounds and edit latency for the original four public suites](docs/feedback.svg)

Warm times are rounds 2–9 in one invocation for each revision. Each runs the entire selection. Clot's internal clock covers planning and execution, excluding printing and final shutdown. Fastify dropped from 50 to 44.5 ms, while Nano ID went from 154.5 to 162.5 ms.

The watch experiment appends a comment to each of 64 test files once in a disposable checkout. The external clock starts at the write and stops when the JSON report has been parsed. Each save must run exactly that file and all its expected cases. No file is split in watch mode. Both builds finished 54 edits under 50 ms. Median latency moved by 0.15 ms. Marked's CLI file had the longest wait, rising from 1,198.7 to 1,208.5 ms.

## Concurrency and isolation

![Fresh processes and shared workers with six or fourteen slots](docs/controls.svg)

Nano ID depends on the plan. With six slots and whole files, its median dropped from 303.8 to 287.9 ms. With a split plan, the updated build still finished sooner in absolute terms at 214.25 ms, but the earlier build ran that same plan in 206.4 ms. At 14 slots the four CLI medians summed to 1,218.5 ms before and 1,218.6 ms after.

The [fresh process series](bench/results/paired/fresh.json) uses eight measured trials after one warmup per runner. The [whole-file series](bench/results/paired/whole.json) uses six trials with shared workers and no splits. The [14-slot series](bench/results/paired/wide.json) uses six trials and finer splits on Nano ID. Each row compares the two builds at the same concurrency. Plans are calibrated separately across series. Raw shared results also include eight full warm rounds per runner.

## Synthetic catalog

![ES module CLI and watch times, then CommonJS first and warm round medians](docs/catalog-changes.svg)

The [ESM comparison](bench/compare.cjs) creates six files and 72 tests querying a 24,000-row catalog. The registration import is the only test code difference between Vitest and Node. Each build gets its own series with Node and Vitest 5.1.2, six trials rotating CLI order and eight edits of each kind. Test names include the saved version. A dependency change runs all 72 cases and a test file change runs 12. External watch timing includes debounce and checking the returned names. See the [earlier build](bench/results/paired/compare-759e6a9.json) and [updated build](bench/results/paired/compare-1cbddd5.json).

![Vitest and Clot on the same plain JavaScript assertions](docs/vitest.svg)

The updated build took 55.65 ms from the CLI, against 68.5 ms for Node and 195.55 ms for Vitest with six threads. The workload uses plain JavaScript. It does not include transforms, browser tests or mocking.

The [CommonJS comparison](bench/run.cjs) runs nine trials of 11 rounds for each engine with a rotating starting engine. Round one includes worker startup. Warm values are the median of each trial's ten-round rerun median. The clock is internal and has millisecond resolution. See the [earlier build](bench/results/paired/catalog-759e6a9.json) and [updated build](bench/results/paired/catalog-1cbddd5.json). Unlike the public projects, the synthetic benchmarks run in separate blocks per revision. Small differences can reflect changes in system load.

## Reproduce the comparison

Start with the Clot repository including both commits, a C++20 compiler and matching Node headers, Blood, npm, Git and patch. Review the upstream repositories before running their code. The setup below uses pinned commits. Fastify, Pino and fast-json-stringify do not have npm lockfiles in these checkouts, so dependency resolution may change.

```sh
work=$(mktemp -d)
clot_checkout_pin() {
  git init -q "$work/${1#*/}" &&
    git -C "$work/${1#*/}" fetch -q --depth 1 "https://github.com/$1.git" "$2" &&
    git -C "$work/${1#*/}" checkout -q --detach FETCH_HEAD
}
clot_checkout_pin fastify/fastify cacaf30e2d2b7e476baa06760ccf9aea4cd1d49a
clot_checkout_pin markedjs/marked 3ce271c1048aa788e3c7225f9e523c9932e7db89
clot_checkout_pin ai/nanoid 194748e3074ecf4252bde95afabf28141b83aade
clot_checkout_pin pinojs/pino 1cb7c3aeab6883cfa5b7ecdfc1cff6ecd590da40
clot_checkout_pin tj/commander.js 6d7d1143f1a681dae2116f216cf255212a6208f8
clot_checkout_pin fastify/fast-json-stringify 8ad2b5f6f4ef8f6aa6c154b58936b15f573bd93f
clot_checkout_pin graphql/graphql-js c26e00088bdc4d048566da6d7015e985d0817ffc
clot_checkout_pin markdown-it/markdown-it 17d8b39b7b48b9f462048a2ca10af7b5c985e411

for project in fastify pino fast-json-stringify; do
  (cd "$work/$project" && npm install --no-save --ignore-scripts --no-fund --no-audit)
done
for project in marked commander.js graphql-js markdown-it; do
  (cd "$work/$project" && npm ci --ignore-scripts --no-fund --no-audit)
done
(cd "$work/marked" && npm run build:esbuild)
(cd "$work/markdown-it" && npm run build)
npm install --prefix "$work/tools" --ignore-scripts --no-audit --no-fund vitest@5.1.2
./bench/paired.sh "$work" "$work" "$work/tools/node_modules" "$work/results"
```

The [reproduction script](bench/paired.sh) accepts separate directories for the original and larger checkouts. The example places all eight in the same parent. Run `node bench/charts.cjs` to regenerate the graphics from the [recorded results](bench/results/paired). To graph your own measurements, replace those nine JSON files with the corresponding files from `$work/results` in a working copy first.

The [earlier benchmark report](https://github.com/tkh44/clot/blob/759e6a9/BENCHMARKS.md) documents the original samples. We kept them separate from these side-by-side runs.
