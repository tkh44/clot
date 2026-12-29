# Clot

**Run Node tests in parallel, keep workers warm between edits, and see where the time goes.**

Clot is a native test runner written in [Blood](https://github.com/anomalyco/blood) for projects that use [`node:test`](https://nodejs.org/api/test.html). Keep your existing tests and assertions. Clot discovers files, schedules them across a bounded set of workers, and can turn a run into an offline timeline and CPU flame graph.

[Quick start](#try-it) · [Benchmarks](BENCHMARKS.md) · [Runner guide](docs/runner.md) · [Profiler](#inspect-a-run)

## Performance

On a six-file ESM fixture, Clot ran all 72 tests in **77.1 ms** from the command line. Vitest took **222.7 ms** and Node took **78.9 ms**. After a shared module changed, Clot reran all 72 tests in **18.6 ms**. Editing one test file took **14.4 ms** for its 12 tests.

![Clot shared versus Vitest on a synthetic catalog. Median speedups of 2.89× at startup, 8.75× after a shared dependency edit and 10.63× after a test file edit.](docs/compare.svg)

The fixture uses identical assertions with different test registration imports. Watch timings include file detection and debounce. Clot runs JavaScript through Node directly. This comparison doesn't cover Vitest's transform pipeline, mocks or browser features.

### Existing Node projects

Across **1,251 tests in 64 files**, Clot's shared engine ran the selected suites **1.43–2.48× faster** than `node --test` at six slots. Fastify ran whole files. Marked, Nano ID and Pino used precomputed splits for independent groups inside slow files. Plan preparation is separate from CLI time. With splitting disabled, Marked and Nano ID were about 4% slower than Node.

![Median CLI speedups over Node with six slots. Fastify 2.31×, Marked 2.48×, Nano ID 1.43× and Pino 1.75×.](docs/targets.svg)

In watch mode, **53 of 64** test file edits finished in under 50 ms. The median was **10.2 ms**. The slowest took **1.41 s** to rerun Marked's CLI tests. Every edit ran the affected file in full.

These are measurements from one Linux workstation. Shared workers trade process isolation for speed. The default fresh engine reduced median CLI time by 3–9% in an earlier run. See the [benchmark notes](BENCHMARKS.md) for pinned projects, raw timings, setup costs and reproduction steps.

## Try it

Tested on Linux x86-64 with **Blood 0.0.25** and **Node 26.15.1**. Put both on your `PATH`, then run these commands from the repository root. There are no npm dependencies to install for Clot. Replace `../app` with your project path.

```sh
blood build --release clot.main -o ./clot
./clot list
./clot cli.test
./clot --root ../app
```

## Run your own tests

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
blood check
blood lint
blood test
blood build --release clot.main -o ./clot
./native/build.sh
node --test test/*.test.cjs
node bench/run.cjs
```

The integration tests use temporary projects and exercise all four engines. The benchmark checks test names and counts on every round.

[MIT license](LICENSE)
