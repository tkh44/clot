# Clot

**A fast JavaScript and TypeScript test runner built in [Blood](https://github.com/anomalyco/blood).**

**288 tests in 24 ms** from launch to exit. With file isolation off, Clot ran our 24-file JavaScript benchmark in **26% less time than uvu** and **89% less time than single-threaded Vitest**.

[![Median run times for 288 small JavaScript tests across 24 files. Shared runs took 24.03 ms with Clot, 32.36 ms with uvu and 209.77 ms with Vitest. Isolated runs took 62.29 ms with Clot, 154.32 ms with Node and 337.56 ms with Vitest.](docs/speed.svg)](BENCHMARKS.md#fast-mode)

*Synthetic tests on one Linux workstation.* [Benchmark setup and results](BENCHMARKS.md#fast-mode) · [Raw timings](bench/results/fast.json)

Blood finds the files and plans the run. Node loads your tests in one shared environment by default. For CPU-heavy suites, reuse a pool of workers. When a test needs a clean start, [isolate just that test or group](#isolate-a-test-or-a-group).

[Get started](#run-your-first-test) · [Run an existing `node:test` suite](#run-an-existing-node-suite) · [Explore the API](docs/fast.md)

## Run your first test

From the Clot checkout, build the CLI and run the [bundled example](examples/fast/math.mjs). We test on Linux x86-64 with Blood 0.0.25 and Node 26.15.1. Keep the executable beside `native/`.

```sh
blood build --release clot.main -o ./clot
export PATH="$PWD:$PATH"
clot fast --root examples/fast
```

You should see `1 file  ·  1 passed  ·  0 failed  ·  0 skipped`. Here's the entire test.

```js
import { test, expect } from 'clot';

test('addition', () => {
  expect(1 + 2).toBe(3);
});
```

Save that code as `math.test.mjs` in your project. From its directory, run `clot fast --list` to find the file and `clot fast math` to run it. Clot supplies the import at runtime.

Plain JavaScript needs no npm install. For TypeScript, run `npm ci --ignore-scripts` in the Clot checkout to install Oxc. See the [fast reference](docs/fast.md) for assertions, filtering, editor types and JSON reports.

## Isolate a test or a group

[This example](examples/isolation/state.test.mjs) increments a shared counter. The isolated test and the group each get their own copy starting at zero. Both tests inside the group use the same worker.

```js
import { test, expect } from 'clot';

let count = 0;

test('increment', () => {
  count++;
});

test.isolate('clean start', () => {
  expect(count).toBe(0);
});

test.isolate.group('counter', () => {
  test('starts at zero', () => expect(count).toBe(0));
  test('increments', () => expect(++count).toBe(1));
});
```

Run just the group from the checkout with `clot fast --root examples/isolation -t '^counter > '`. You should see two passes. Each isolated worker loads the file again, so keep top-level setup repeatable. See [how group selection works](docs/fast.md#isolated-cases-and-groups).

## Choose how files run

| Command | When to use it |
| --- | --- |
| `clot fast` | Small tests that can share modules, globals and environment variables. |
| `clot fast --pool -j 6` | Independent CPU work. Up to six workers reuse loaded modules across files. |
| `clot fast --fresh config` | Only files with `config` in their paths need fresh workers. |
| `clot fast --exclusive database` | Files matching `database` need to run alone at the end. |
| `clot fast --isolate -j 6` | Every file needs a fresh V8 isolate. Add `--prewarm` to prepare up to two workers ahead. |

Workers share the filesystem and external services. Run trusted code only.

![Median time for 24 assertions under different test and file isolation settings](docs/startup.svg)

On 24 small tests in one file, isolating one case added **11 ms**. Four groups of six took **58 ms** against **242 ms** for 24 individual isolates. For heavier work, six reusable workers filtered and sorted a catalog across 24 files in **62 ms**, down from **125 ms** in one shared environment. See the [worker and V8 snapshot experiments](BENCHMARKS.md#worker-startup).

## Run an existing Node suite

For JavaScript files that import `node:test`, start with a fresh process per file. To rerun affected tests on save, use the shared engine.

```sh
clot list --root ../app
clot --root ../app -j 6
clot watch --root ../app --engine shared --changed
```

The [runner guide](docs/runner.md) covers `clot.json`, worker reuse, watch limits and splitting slow files. The [public suite benchmarks](BENCHMARKS.md#full-suite-runs) cover eight projects.

## Inspect a run

Generate an offline worker timeline and V8 flame graph for the bundled Node benchmark. From the checkout, run the following once with a new output directory.

```sh
node bench/run.cjs --profile profiles/demo
```

Open `profiles/demo/index.html` in a browser. Select a worker bar to inspect its file, then click a frame to zoom into the stack. See [profiles and reports](docs/runner.md#profiles-and-reports) for Chrome traces and OTLP JSON.

![Clot profiling six workers with a timeline and an interactive V8 flame graph](docs/profile.png)

## Development

```sh
npm ci --ignore-scripts
npm run format:check
npm run lint
blood check
blood lint
blood test
blood build --release clot.main -o ./clot
./native/build.sh
node --test test/*.test.cjs
node bench/run.cjs
ROUNDS=1 node bench/fast.cjs
ROUNDS=1 node bench/startup.cjs
```

The integration tests use temporary projects and exercise fast mode and all four node:test engines. The [benchmarks](BENCHMARKS.md) cover the fast API, watch performance and eight public node:test projects.

[MIT license](LICENSE)
