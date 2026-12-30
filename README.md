# Clot

A fast JavaScript and TypeScript test runner built in [Blood](https://github.com/anomalyco/blood).

Clot reran **288 tests in 2.04 ms** with one warm isolate and **1.36 ms** with six. Bun watch took **5.21 ms**. For a single run from the shell, Bun was faster on all three workloads.

![Median edit times in milliseconds. Six warm Clot isolates took 0.64, 1.36 and 16.07 ms against Bun watch at 3.58, 5.21 and 26.46 ms.](docs/clot-vs-bun.svg)

162 edits per workload on a Ryzen 9 9950X3D. Clot receives a run command after each write. Bun watch detects the edit. Warm timings start after setup. [Startup, restarts and raw results](BENCHMARKS.md#clot-vs-bun)

<details>
<summary>Compare fresh runs with node:test, uvu, Vitest, Mocha and Jest</summary>

In our [seven-runner comparison](BENCHMARKS.md#fast-mode), Clot ran **288 tests in 23 ms**. The same tests took **93 ms** with plain `node --test` and **41 ms** with Node's file isolation turned off.

![Median times in milliseconds for 288 tests. Bun 6, Clot 23, uvu 31, Node shared 41, Mocha 65, node --test 93, Vitest 246, Jest 364.](docs/speed.svg)

Median of 13 runs from launch to exit on a Ryzen 9 9950X3D. These small JavaScript tests share one environment in Clot. Node isolates files by default. Bun uses its own runtime. [Before and after startup tuning](BENCHMARKS.md#clot-and-bun)

</details>

## Try it

With Blood 0.0.25 and Node 26.15.1 installed, run these commands from the Clot checkout.

```sh
blood build --release clot.main -o ./clot
export PATH="$PWD:$PATH"
(cd examples/fast && clot)
```

For TypeScript, run `npm ci --ignore-scripts` in the same checkout to install Oxc.

From your project directory, run `clot` to discover and run every Clot test.

```sh
clot port           # files with port in the path
clot -t 'timeout'   # test names matching timeout
clot --list         # preview matching files
clot --session      # press Enter to rerun after an edit
```

Build the [optional native host](docs/fast.md#reuse-native-isolates) once, then use `clot --reuse` for one warm isolate or `clot --reuse -j 6` for six. Press Enter after each edit and type `q` to quit.

## Command reference

Run `clot --help` for Clot tests or `clot node --help` for Node suites. Each command has its own help, including `clot watch --help` and `clot list --help`.

Read the manual with `man -l ./man/clot.1`. To make `man clot` available from any directory, run `install -Dm644 man/clot.1 ~/.local/share/man/man1/clot.1` on Linux.

For agents and scripts, `clot --help --json` prints the CLI reference without loading tests. Use `clot --list --json` to inspect a plan and `clot --json` to run it. [Session protocol](docs/fast.md#interactive-reruns) · [Memory defaults](docs/fast.md#session-memory)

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

Save this file in your project and run `clot port`. Use `test.isolate.group` to share one fresh worker across several tests. Each worker imports the file again, so keep top-level setup repeatable. [Test API](docs/fast.md)

## Existing Node suites

If you used bare `clot` for `node:test`, switch to `clot node`. Existing `clot run` and `clot fast` scripts still work. The [runner guide](docs/runner.md) covers watch mode, worker timelines and flame graphs.

[Benchmarks on eight public projects](BENCHMARKS.md#full-suite-runs) · [MIT license](LICENSE)
