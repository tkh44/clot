# Clot

**Run Node tests in parallel, keep workers warm between edits, and see where the time goes.**

Clot is a native test runner written in [Blood](https://github.com/anomalyco/blood) for projects that use [`node:test`](https://nodejs.org/api/test.html). Keep your existing tests and assertions. Clot discovers files, schedules them across a bounded set of workers, and can turn a run into an offline timeline and CPU flame graph.

## Try it

Tested on Linux x86-64 with **Blood 0.0.25** and **Node 26.15.1**. Put both on your `PATH`, then run these commands from the repository root. There are no npm dependencies to install for Clot.

```sh
blood build --release clot.main -o ./clot
./clot list
./clot cli.test
node bench/run.cjs --profile profiles/demo
```

Open `profiles/demo/index.html` in a browser. Select a worker bar to inspect its file, then click a frame to zoom into the stack. The demo generates six test files in a temporary directory, runs them twice and removes the fixture.

![Clot profiling six workers with a timeline and an interactive V8 flame graph](docs/profile.png)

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
| `pool` | One Node worker thread per resident file | Frequent reruns of independent CommonJS tests |
| `embedded` (experimental) | A C++ addon hosts Node environments in separate V8 isolates | Comparing native worker overhead on Linux |

For `embedded`, run `./native/build.sh` with a C++20 compiler and headers matching your Node binary. Set `NODE_INCLUDE` to the directory containing `node.h` if needed. Rebuild after changing Node versions. Embedded workers disable native addons.

Only `.cjs` files can stay resident. Workers reload the test file on every run while imports, globals and JIT state can persist. Use `--fresh` for files that modify shared state, leave open handles or import other test files. Check behavior against a clean run before relying on worker reuse.

### Measure and automate

- `--repeat N` runs up to N rounds and stops on failure. Successful rounds teach the scheduler to start slower fresh jobs earlier.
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

The integration tests use temporary projects and exercise all three engines. The benchmark checks test names and counts on every round.

[MIT license](LICENSE)
