# Runner guide

## Planning and scheduling

Use `clot list --json` to inspect the plan in a script. Paths are relative to `--root`. Clot reads `clot.json` on each plan and rejects unknown keys. Each file appears in one queue, even if several include patterns match it. Node applies `-t` at execution time, so listing files never evaluates the test modules.

Blood controls a bounded queue. The default is half the online CPU count, rounded down and clamped to 1–16. Set `-j N` to choose 1–256 slots. Tests that start their own children can use more resources. Wide parallel queues with at least eight fresh slots use `--v8-pool-size=1` to limit background compilation threads per process.

Each fresh job runs Node with `--test --test-isolation=none --test-reporter=tap`. Clot already provides process isolation between files. After a successful round it orders the next fresh queue by measured duration, longest first. Estimates live only for this invocation. Exclusive jobs run last and never overlap each other.

## Persistent workers

Blood sends each round's assignments over pipes to a Node host. The pool engine uses worker threads. The embedded addon uses the Node embedder API and gives each native thread its own Node environment, V8 isolate and libuv loop. Both use the same test bootstrap and report format.

Up to 16 eligible files can stay resident when the whole parallel plan fits. For a larger or mixed plan, Clot reserves at most half the slots for persistent jobs, capped at six by default. Set `--resident N` (0–16) to change the mixed-plan cap. The remaining slots process the fresh queue. Check `persistent_jobs` in the JSON report for the actual count.

Use `--timeout-ms N` to limit how long Clot waits for worker replies after the fresh queue completes. The default is 120000 ms. This timeout applies to the worker protocol. Fresh subprocesses have no per-test deadline.

## Watch and reruns

`clot watch` polls regular JavaScript, TypeScript and JSON files in the discovery tree. Only JavaScript tests are executable. The polling interval is 300 ms for fresh runs and 75 ms for persistent workers. Restart after changing external dependencies, symlink targets, ignored directories or assets with other extensions.

When a standard test file changes, a persistent worker reloads its entry point. Other observed source changes replace the pool. Clot also replaces workers on reassignment, after a failed round in watch mode and every 64 rounds. Persistent runs discard results when input files change mid-run. Watch replans, while finite runs exit with code 2. Keep generated JSON output outside the watched tree.

`--related src/parser.js` follows transitive references to the literal basename in JavaScript source. Comments and duplicate basenames can cause extra matches. Extensionless imports and computed paths can be missed. Use this shortcut for local feedback and run the full suite before merging.

## Profiles and reports

```sh
./clot --root ../app --profile profiles/timing --repeat 3
./clot --root ../app --engine pool --profile profiles/cpu --cpu parser --cpu codec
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
