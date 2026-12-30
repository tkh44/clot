# Running node:test suites

## Run an existing project

Use `clot node` for tests importing `node:test`. Bare `clot` now runs tests importing `clot`. The original `clot run`, `clot watch` and `clot list` commands still work. Node-specific options such as `--engine` and `--profile` also select the Node runner when you omit the command.

Set `--root` to a project with its dependencies installed. It defaults to the current directory. Keep the `native/` folder next to the executable for worker and profiling support.

```sh
./clot list --root ../app
./clot node --root ../app -j 8
./clot node --root ../app parser -t 'accepts unicode'
./clot watch --root ../app parser --engine pool
./clot node --root ../app --engine pool --repeat 3 --profile profiles/parser --cpu parser
```

Clot runs test files directly. If your package scripts build fixtures, start services or run other validations, keep those steps in your workflow.

## Discovery

For `node:test`, Clot recursively finds `*.test.js`, `*.spec.js` and their `.cjs` and `.mjs` equivalents. [The Clot runner](fast.md) adds TypeScript extensions. Both commands skip hidden entries, symlinks, `node_modules`, `build`, `dist`, `coverage` and `profiles`. An optional positional substring narrows the selection by relative path. Use `-t` for a test name regex.

```sh
./clot list --root ../app --include 'packages/**/test/*.js' --exclude '**/fixtures/**'
./clot list --root ../app --json
```

Save project-specific choices in an optional `clot.json` at the project root. This example selects package tests and reserves the latency suite for the end of the run.

```json
{
  "include": ["packages/**/*.test.cjs", "packages/**/*.spec.mjs"],
  "exclude": ["**/fixtures/**"],
  "first": ["search-index"],
  "exclusive": ["latency"],
  "fresh": ["database"]
}
```

| Setting | Effect on node:test files |
| --- | --- |
| `include` | Replace the default filenames with one or more patterns matching supported files. |
| `exclude` | Remove matching files from the plan. Exclusions win. |
| `first` | Start matching files early and give them priority for worker reuse. |
| `exclusive` | Run matching files one at a time in fresh processes after the parallel queue drains. |
| `fresh` | Always run matching files in separate processes, even in a persistent engine. |

`include` and `exclude` match full paths relative to the root. Use `*` within a path segment and `**` for zero or more complete segments. Other characters are literal. The three scheduling settings match case-sensitive path substrings. Each setting has a repeatable CLI flag of the same name. CLI includes replace configured includes. Other flags add to the configured rules.

The Clot runner uses the same patterns. For `--fresh` and `--exclusive`, it starts a [new worker per file](fast.md#file-execution) in the same process.

## Choose an engine

| Engine | Execution model | Good fit |
| --- | --- | --- |
| `fresh` (default) | A new Node process per file | CI, first runs and tests with shared state |
| `shared` (opt-in) | Worker threads pull files from a shared queue and reuse installed packages | Independent CommonJS and ESM tests, fast watch feedback |
| `pool` | One Node worker thread per resident file | Frequent reruns of independent CommonJS tests |
| `embedded` (experimental) | A C++ addon hosts Node environments in separate V8 isolates | Comparing native worker overhead on Linux |

For `embedded`, run `./native/build.sh` with a C++20 compiler and headers matching your Node binary. Set `NODE_INCLUDE` to the directory containing `node.h` if needed. Rebuild after changing Node versions. Embedded workers disable native addons.

The `pool` and `embedded` engines keep only `.cjs` files resident. The `shared` engine reloads local modules between files, but installed packages and other process state can persist. Use `--fresh` for files that mutate shared state, leave open handles or import other test files. Check behavior against a clean run before relying on reuse.

## Planning and scheduling

Use `clot list --json` to inspect the plan in a script. Paths are relative to `--root`. Clot reads `clot.json` on each plan and rejects unknown keys. Each file appears in one queue, even if several include patterns match it. Node applies `-t` at execution time, so listing files never evaluates the test modules.

Blood controls a bounded queue. The default is half the online CPU count, rounded down and clamped to 1–16. Set `-j N` to choose 1–256 slots. Tests that start their own children can use more resources. Wide parallel queues with at least eight fresh slots use `--v8-pool-size=1` to limit background compilation threads per process.

Each fresh job runs Node with `--test --test-isolation=none --test-reporter=tap`. Clot already provides process isolation between files. After a successful round it orders the next fresh queue by measured duration, longest first. Estimates live only for this invocation. Exclusive jobs run last and never overlap each other.

## Persistent workers

Blood sends each round's assignments over pipes to a Node host. The pool engine pins each resident CommonJS test file to a worker thread. The embedded addon uses the Node embedder API and gives each native thread its own Node environment, V8 isolate and libuv loop. Both use the same test bootstrap and report format.

For pool and embedded engines, up to 16 eligible files can stay resident when the whole parallel plan fits. For a larger or mixed plan, Clot reserves at most half the slots for persistent jobs, capped at six by default. Set `--resident N` (0–16) to change the mixed-plan cap. The remaining slots process the fresh queue. Check `persistent_jobs` in the JSON report for the actual count.

With `--engine shared`, each available thread takes the next queued job. Up to 16 threads handle any number of files. For a mix of shared and fresh jobs, Clot divides slots in proportion to the job counts. It reserves at least one for each queue when possible, then applies the `--resident` cap. With one slot or `--resident 0`, a mixed queue runs entirely in fresh processes. The scheduler uses measured job durations to prioritize expensive work on later rounds. JSON distinguishes `persistent_jobs` (assignments) from `worker_slots` (concurrent lanes). The profiler records the actual thread lane for each assignment.

Shared workers clear local CommonJS cache entries, version local ESM URLs, restore global property descriptors, environment variables and arguments, remove subscriptions made through `diagnostics_channel.subscribe` and deregister module hooks installed during the job. This is partial isolation. A package may retain a reference to a project module. Mutated objects, native addons, process listeners and open handles can survive. Code that inspects `import.meta.url` may see query parameters. Use the default fresh engine or `--fresh TEXT` for sensitive files and compare results on your own project.

The `--timeout-ms N` limit applies to each fresh process, including exclusive jobs, and to the wait for persistent worker replies after the fresh queue completes. The default is 120000 ms. A timeout exits with code 2. A single file can contain multiple test cases that share the process deadline.

## Watch and reruns

`clot watch` polls regular JavaScript, TypeScript and JSON files in the discovery tree. Only JavaScript tests are executable. Ordinary watch polls every 300 ms for fresh runs and 75 ms for persistent workers. Restart after changing external dependencies, symlink targets, ignored directories or assets with other extensions.

In ordinary watch mode, when a standard test file changes, a persistent worker reloads its entry point. Other observed source changes replace the pool. Clot also replaces workers on reassignment, after a failed round in watch mode and every 64 rounds. Persistent runs discard results when input files change mid-run. Watch replans, while finite runs exit with code 2. Keep generated JSON output outside the watched tree.

### Rerun affected files

```sh
./clot watch --root ../app --engine shared --changed --json
```

Clot starts with the whole selection and records local modules loaded by each test, including transitive imports. Filesystem events wake the planner, with a one-second rescan as a fallback. Blood compares file metadata, reruns affected files and updates their dependencies. A report with `partial: true` covers only that selection, even if every file was affected.

A new or deleted tracked path, a changed manifest, an unknown change or a previous failure triggers a full run. Plans with fresh or exclusive jobs also run in full. File reads outside module loading, computed dependencies and external changes may escape tracking. Use this for local feedback and run a clean full check before merging. You cannot combine `--changed` with `--related`.

`--related src/parser.js` follows transitive references to the literal basename in JavaScript source. Comments and duplicate basenames can cause extra matches. Extensionless imports and computed paths can be missed. Use this shortcut for local feedback and run the full suite before merging.

## Split a slow test file

If one file keeps the last worker busy, verify that its groups can run independently. Create a plan from a successful, unfiltered fresh run. Use a private directory outside the project for reports and plans.

```sh
work=$(mktemp -d)
./clot node --root ../app --json > "$work/reference.json"
node native/split.cjs ../app "$work/reference.json" 'test/codec.test.js=3::parser' > "$work/plan.json"
./clot node --root ../app --engine shared --shards "$work/plan.json" -j 6 --repeat 3
```

Each `FILE=COUNT` argument balances top-level groups across 2–32 jobs using the reference timings. Append `::SUITE` to permit splitting that suite's direct children. The example opens the `parser` suite and keeps other top-level suites intact. Repeat the suffix for more suites, spelling nested names with spaces. The reference file must contain at least that many independent groups and no skipped or pending tests.

Each job loads the file again, so setup and teardown may execute multiple times. Keep groups that share files, ports or mutable state together. Clot cannot infer independence. The final group includes the remaining cases. Each job checks the full nested case names and duplicate counts against its reference. A mismatch fails the run. A changed test file falls back to whole-file execution. Regenerate the plan after changes. Plans work only with finite shared runs without `-t`. Files assigned to fresh processes always run whole.

## Profiles and reports

```sh
./clot node --root ../app --profile profiles/timing --repeat 3
./clot node --root ../app --engine pool --profile profiles/cpu --cpu parser --cpu codec
```

Profile paths are relative to the invoking directory. Pick a new output directory for each invocation. Existing directories are refused.

| File | Contents |
| --- | --- |
| `index.html` | Self-contained worker timeline, longest jobs and optional flame graphs |
| `round-N.json` | Durations, counts, outcomes and file labels with captured logs removed |
| `trace.json` | Chrome Trace Events for a trace viewer such as Perfetto |
| `otlp.json` | OTLP JSON trace payload with a parent span for each round and a child span per job |
| `*.cpuprofile` | Raw V8 samples for the selected jobs |

The report's wall time covers planning and execution. It excludes report generation and final host shutdown. Persistent workers use the Linux monotonic clock shared by Blood and Node. For fresh processes, Clot estimates start times from completion callbacks and elapsed milliseconds, then packs those intervals into logical slots. Callback delay and rounding can shift the bars slightly.

Slot occupancy is summed job duration divided by wall time and configured slots. It includes time waiting for I/O. Use CPU samples to investigate where code actually executes. Frame width counts samples across a function and its descendants. The hot functions table counts only samples in the function itself.

Fresh CPU profiles include process startup. Persistent profiles sample the selected invocation inside its isolate. Other threads and child processes need separate profiling. Measure speed with sampling disabled.

Clot sends no traces over the network. Inspect reports before sharing them. File paths, stack frames and test labels may contain private details. Regular `--json` output also includes captured logs. Check the exit status even if a profile directory exists.

### Reporting options

- `--repeat N` runs up to N rounds and stops on failure. Successful rounds teach the scheduler to start slower fresh and shared jobs earlier.
- `--profile DIR` writes a timeline, Chrome Trace Events and OTLP JSON to a new directory. Add `--cpu TEXT` to sample matching paths or `--cpu '*'` for every job. Everything stays local.
- `--json` writes one report per completed round, including captured output. `list --json` prints the parallel and exclusive file lists without running tests.
- Exit codes are `0` for success, `1` for failed jobs and `2` for invalid arguments, empty selections or runner errors.
