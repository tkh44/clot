# Clot

**Write a test, run one command, get an answer.** Clot is a small JavaScript and TypeScript test runner built with [Blood](https://github.com/anomalyco/blood) and Node. It also runs existing [`node:test` suites](#existing-nodetest-suites) with no changes to their imports.

```js
// math.test.mjs
import { test, expect } from 'clot';

test('addition', () => {
  expect(1 + 2).toBe(3);
});
```

```sh
clot fast
```

## Try it

Tested on Linux x86-64 with Blood 0.0.25 and Node 26.15.1. From this checkout, build once and keep the binary beside `native/`.

```sh
blood build --release clot.main -o ./clot
export PATH="$PWD:$PATH"
clot fast --root examples/fast
```

Run `npm ci --ignore-scripts` in the Clot checkout for TypeScript, development and benchmarks. Plain JavaScript needs no npm install. Clot supplies the `clot` import at runtime. For editor types, install the checkout as a local development dependency in your project with `npm install --save-dev /path/to/clot`.

## How fast?

For 288 small assertions across 24 files, median time from command launch to exit was **24.55 ms** for Clot, **31.98 ms** for uvu and **209.13 ms** for single-threaded Vitest. With six files doing more CPU work, Clot's isolated workers finished in **47.54 ms** against **60.83 ms** in one shared environment.

![CLI medians across one file, 24 small files and six CPU-heavy files](docs/fast.svg)

These are synthetic workloads on one workstation. Vitest provides a much broader feature set. See the [test setup](BENCHMARKS.md#fast-mode), [raw trials](bench/results/fast.json) and [benchmark script](bench/fast.cjs).

## Choose how files run

- **`clot fast`** loads and runs each file in order in one Node process. Use this for small tests that can share modules, globals and environment variables.
- **`clot fast --isolate -j 6`** creates a new Node worker with its own V8 isolate for each file, with at most six active at once. Use this for independent CPU work or conflicting module state. Workers still share the OS process, filesystem and external services. Run trusted code only.
- **`clot fast --fresh config`** puts files whose paths contain `config` in their own workers after the shared files finish. Use `--exclusive` for files that need to run alone at the end.

```sh
clot fast --list
clot fast parser -t 'unicode'
clot fast --include 'packages/**/*.spec.ts' --json
```

Fast mode discovers `*.test.*` and `*.spec.*` files ending in `.js`, `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts`. It honors the [path rules](#discovery) in `clot.json`. Oxc transforms local TypeScript on demand. Use ESM syntax in `.ts` and `.mts`, CommonJS in `.cts` and explicit extensions in local imports. Run your type checker separately.

Register cases with `test(name, fn)` or `test.skip(name)`. Return a promise for asynchronous work. Use `expect(value).toBe(...)`, `.toEqual(...)`, `.toThrow(...)` and `.not`, or bring `node:assert/strict`. A file registering zero tests fails. Fast mode has no test context, hooks, mocks or watch daemon. Keep other test APIs in a separate selection.

`--timeout-ms` limits the entire fast run (120 seconds by default). `--verbose` shows captured output. `--json` includes file names, case names, outcomes and errors. A successful run exits 0, a failed test or incomplete run exits 1, and an empty selection or runner timeout exits 2.

## Existing node:test suites

Use `clot` without the `fast` subcommand for Node's built-in test API. This path still supports fresh processes, persistent workers, watch mode and the [offline profiler](#inspect-a-run).

### Run an existing project

Set `--root` to a project with its dependencies installed. It defaults to the current directory. Keep the `native/` folder next to the executable for worker and profiling support.

```sh
./clot list --root ../app
./clot --root ../app -j 8
./clot --root ../app parser -t 'accepts unicode'
./clot watch --root ../app parser --engine pool
./clot --root ../app --engine pool --repeat 3 --profile profiles/parser --cpu parser
```

Clot runs test files directly. If your package scripts build fixtures, start services or run other validations, keep those steps in your workflow.

### Discovery

Clot recursively finds `*.test.js`, `*.spec.js` and their `.cjs` and `.mjs` equivalents. It skips hidden entries, symlinks, `node_modules`, `build`, `dist`, `coverage` and `profiles`. An optional positional substring narrows the selection by relative path. Use `-t` for a test name regex.

```sh
./clot list --root ../app --include 'packages/**/test/*.js' --exclude '**/fixtures/**'
./clot list --root ../app --json
```

Save project-specific choices in an optional `clot.json` at the project root. For example, a monorepo with package tests, generated fixtures and a timing-sensitive suite could use the following.

```json
{
  "include": ["packages/**/*.test.cjs", "packages/**/*.spec.mjs"],
  "exclude": ["**/fixtures/**"],
  "first": ["search-index"],
  "exclusive": ["latency"],
  "fresh": ["database"]
}
```

| Setting | Effect |
| --- | --- |
| `include` | Replace the default filenames with one or more patterns matching JavaScript files. |
| `exclude` | Remove matching files from the plan. Exclusions win. |
| `first` | Start matching files early and give them priority for worker reuse. |
| `exclusive` | Run matching files one at a time in fresh processes after the parallel queue drains. |
| `fresh` | Always run matching files in separate processes, even in a persistent engine. |

`include` and `exclude` match full paths relative to the root. Use `*` within a path segment and `**` for zero or more complete segments. Other characters are literal. The three scheduling settings match case-sensitive path substrings. Each setting has a repeatable CLI flag of the same name. CLI includes replace configured includes. Other flags add to the configured rules.

### Choose an engine

| Engine | Execution model | Good fit |
| --- | --- | --- |
| `fresh` (default) | A new Node process per file | CI, first runs and tests with shared state |
| `shared` (opt-in) | Worker threads pull files from a shared queue and reuse installed packages | Independent CommonJS and ESM tests, fast watch feedback |
| `pool` | One Node worker thread per resident file | Frequent reruns of independent CommonJS tests |
| `embedded` (experimental) | A C++ addon hosts Node environments in separate V8 isolates | Comparing native worker overhead on Linux |

For `embedded`, run `./native/build.sh` with a C++20 compiler and headers matching your Node binary. Set `NODE_INCLUDE` to the directory containing `node.h` if needed. Rebuild after changing Node versions. Embedded workers disable native addons.

The `pool` and `embedded` engines keep only `.cjs` files resident. The `shared` engine reloads local modules between files, but installed packages and other process state can persist. Use `--fresh` for files that mutate shared state, leave open handles or import other test files. Check behavior against a clean run before relying on reuse.

### Get feedback on edits

```sh
./clot --root ../app --engine shared -j 6 --repeat 3
./clot watch --root ../app --engine shared --changed
```

The first watch round runs the full selection. After a save, Clot uses observed imports to pick affected tests. A partial report describes only the files just run. Run the full suite before merging, especially when tests read files directly. The [runner guide](docs/runner.md) covers watch limits and how to split a slow file across workers.

## Inspect a run

Generate a local profile from the bundled benchmark with no external project required.

```sh
node bench/run.cjs --profile profiles/demo
```

Open `profiles/demo/index.html` in a browser. Select a worker bar to inspect its file, then click a frame to zoom into the stack. The demo runs six temporary test files twice and removes the fixture.

![Clot profiling six workers with a timeline and an interactive V8 flame graph](docs/profile.png)

### Reporting options

- `--repeat N` runs up to N rounds and stops on failure. Successful rounds teach the scheduler to start slower fresh and shared jobs earlier.
- `--profile DIR` writes a timeline, Chrome Trace Events and OTLP JSON to a new directory. Add `--cpu TEXT` to sample matching paths or `--cpu '*'` for every job. Everything stays local.
- `--json` writes one report per completed round, including captured output. `list --json` prints the parallel and exclusive file lists without running tests.
- Exit codes are `0` for success, `1` for failed jobs and `2` for invalid arguments, empty selections or runner errors.

See the [runner guide](docs/runner.md) for watch behavior, worker limits and profiling details. The [benchmarks](BENCHMARKS.md) include the workload, checks and timing method.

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
node bench/fast.cjs
```

The integration tests use temporary projects and exercise fast mode and all four node:test engines. The [benchmarks](BENCHMARKS.md) cover the fast API, watch performance and eight public node:test projects.

[MIT license](LICENSE)
