# Clot

A fast test runner for JavaScript and TypeScript, written in Blood.

**288 tests across 24 files in 24 ms.** The same small assertions took 32 ms in uvu and 210 ms in Vitest with one worker and file isolation off.

[![Median CLI times for Clot, uvu, Vitest and Node, with shared and isolated runs shown separately](docs/speed.svg)](BENCHMARKS.md#fast-mode)

Median launch-to-exit time over 12 runs on a Ryzen 9 9950X3D with Node 26.15.1. [Reproduce the benchmark](BENCHMARKS.md#fast-mode) · [Raw timings](bench/results/fast.json)

## Try it

Build from the checkout with Blood 0.0.25 and Node 26.15.1.

```sh
blood build --release clot.main -o ./clot
./clot fast --root examples/fast
```

The bundled example prints one passing test.

```js
import { test, expect } from 'clot';

test('addition', () => {
  expect(1 + 2).toBe(3);
});
```

Save the same test as `math.test.mjs` in your project and run `/path/to/clot/clot fast` from that directory.

For TypeScript, run `npm ci --ignore-scripts` in the Clot checkout to install Oxc. [Fast mode reference](docs/fast.md)

## When tests need their own state

`clot fast` runs files in one Node environment. Use `--pool -j 6` when the tests do enough CPU work to benefit from parallelism. Each worker can run several files.

Use `test.isolate(name, fn)` for one test or `test.isolate.group(name, define)` for tests that need to share state in a fresh worker. The worker loads the declaring file again, so keep its top-level setup repeatable. [Group example](examples/isolation/state.test.mjs) · [Isolation benchmarks](BENCHMARKS.md#worker-startup)

## Existing Node tests

Run `./clot --root ../app` for a suite that already uses `node:test`. Clot can watch affected files and record worker timelines and V8 flame graphs. [Node runner guide](docs/runner.md) · [Benchmarks on eight public projects](BENCHMARKS.md#full-suite-runs)

[Build and test checks](.github/workflows/ci.yml) · [MIT license](LICENSE)
