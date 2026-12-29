# Clot

**Run Node tests in parallel, keep workers warm between edits, and see where the time goes.**

Clot is a native test runner written in [Blood](https://github.com/anomalyco/blood) for projects that use [`node:test`](https://nodejs.org/api/test.html). Keep your existing tests and assertions. Clot discovers files, schedules them across a bounded set of workers, and can turn a run into an offline timeline and CPU flame graph.

[Quick start](#try-it) · [Benchmarks](BENCHMARKS.md) · [Runner guide](docs/runner.md) · [Profiler](#inspect-a-run)

## Performance

We ran **8,073 tests in 433 files** from eight public projects on the same machine. In six-slot CLI runs the updated shared engine cut median time by **16.9% on fast-json-stringify** and **9.5% on Commander.js**. Nano ID took **3.8% longer**. The sum of the eight project medians fell from 7.82 s to 7.48 s.

![Before and after CLI times for eight public suites. The largest reduction was 268 ms on fast-json-stringify.](docs/revisions.svg)

Each project used the same files and settings on both revisions. Three projects used previously reviewed splits, and GraphQL.js required an experimental TypeScript discovery patch. The Node column uses process isolation. Clot's shared engine trades some isolation for reuse. The default engine still runs each file in a fresh process.

### How fast is the edit loop?

Across 64 test file edits in Fastify, Marked, Nano ID and Pino, the median went from **9.8 ms to 9.95 ms**. Both builds finished 54 edits in under 50 ms. The slowest edit reran Marked's CLI file in 1.21 s.

On a synthetic catalog with 72 ESM tests, Clot ran the full suite in **55.7 ms** from the command line. Vitest took **195.6 ms** and Node took **68.5 ms**. A shared module edit reran all 72 tests, and a test file edit reran 12.

![Catalog fixture with identical assertions. Vitest divided by Clot median time was 3.51× for CLI, 8.71× for a dependency edit and 10.55× for a test edit.](docs/vitest.svg)

Watch timings include file detection and debounce. This plain JavaScript fixture doesn't cover Vite transforms, plugins, mocks or browser features. See [benchmark details](BENCHMARKS.md) for the [watch results](docs/feedback.svg), [worker configurations](docs/controls.svg), raw trials and reproduction steps.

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
