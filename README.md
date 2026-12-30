# Clot

A fast JavaScript and TypeScript test runner built in [Blood](https://github.com/anomalyco/blood).

Clot starts Node once and shares loaded modules across files. On our benchmark, it ran **288 tests in 24 ms**, including startup, discovery and reporting.

![Clot 24 ms, uvu 32 ms, Vitest 210 ms](docs/speed.svg)

Median of 12 runs on Node 26.15.1. All three ran the same small JavaScript assertions with file isolation off. Vitest used one thread. [Benchmark code and results](BENCHMARKS.md#fast-mode)

## Try it

With Blood 0.0.25 and Node 26.15.1 installed, run these commands from the Clot checkout.

```sh
blood build --release clot.main -o ./clot
export PATH="$PWD:$PATH"
clot fast --root examples/fast
```

For TypeScript, run `npm ci --ignore-scripts` in the same checkout to install Oxc.

## Isolate one test

The first test changes `PORT` in a fresh worker. The next test still sees the original value.

```js
// port.test.mjs
import { test, expect } from 'clot';

const original = process.env.PORT;

test.isolate('uses a custom port', () => {
  process.env.PORT = '8080';
  expect(Number(process.env.PORT)).toBe(8080);
});

test('keeps the original port', () => {
  expect(process.env.PORT).toBe(original);
});
```

Save this file in your project and run `clot fast port`. Use `test.isolate.group` to share one fresh worker across several tests. Each worker imports the file again, so keep top-level setup repeatable. [Test API](docs/fast.md)

## Existing Node suites

Run `clot --root ../app` to use your existing `node:test` files. The [runner guide](docs/runner.md) covers watch mode, worker timelines and flame graphs.

[Benchmarks on eight public projects](BENCHMARKS.md#full-suite-runs) · [MIT license](LICENSE)
