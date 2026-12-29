# Benchmarks

## Reproduce the comparison

Build Clot as described in the [README](README.md). The embedded row is included when `native/embed.node` is present.

```sh
node bench/run.cjs
```

[The benchmark](bench/run.cjs) generates six independent CommonJS files in a temporary project. Each file imports a [read-only catalog](bench/catalog.cjs) of 24,000 rows and runs 12 queries that filter, rank and check the top ten records. The fixture makes module initialization a meaningful part of a fresh run. A persistent worker can retain the catalog while every query and assertion runs again.

Each engine gets six slots, one first round and ten reruns. The script verifies all 72 passing case names including duplicates, checks the worker count and rejects skipped or failed tests. It reports Clot's round time in milliseconds. This includes planning and worker startup on the first round and excludes CLI startup, printing and final shutdown. CPU sampling is off.

## Local measurements

Linux x86-64, Ryzen 9 9950X3D, Node 26.15.1 and Blood 0.0.25, release build. We ran the script ten times on a shared workstation. The first column of times is the median of the ten first rounds. Each invocation also contributes one median across its ten reruns. The last two columns summarize those ten medians.

| Clot engine | First round | Median rerun | Range of rerun medians |
| --- | ---: | ---: | ---: |
| Fresh processes | 71.5 ms | 77.8 ms | 45–191.5 ms |
| Node worker threads | 82.5 ms | 19 ms | 10–73 ms |
| Embedded V8 | 161 ms | 21.5 ms | 10–49.5 ms |

Worker reuse paid off on repeated queries. Fresh processes had the lowest median first-round time. The machine also ran other workloads during part of the measurement, which widened the ranges. The small difference between the two persistent engines is inconclusive.

For a visual breakdown, run `node bench/run.cjs --profile profiles/catalog` and open `profiles/catalog/index.html`. This separate run samples both rounds and adds profiler overhead.

## Larger project check

A project with 148 CommonJS test files, nested workers and a timing-sensitive test produced the same 1,029 cases, 22 additional nested cases and 10 skips under Node and Clot's fresh engine. The comparison checked names and skip status including duplicates, with zero failures. Both used 16 slots. Clot scheduled four heavy files early and ran the timing-sensitive file alone at the end. The comparison covered the Node test files only. The project is external to this repository.

## Measure your project

```sh
./clot list --root ../app --json
./clot --root ../app -j 6 --repeat 11 --json > fresh.jsonl
./clot --root ../app -j 6 --repeat 11 --engine pool --json > pool.jsonl
```

First check the selected files, names, skips and outcomes against the project's normal test command. Compare the first round separately from the median of rounds 2–11. Keep the source revision and worker count fixed, and run the engines sequentially on a quiet machine. Check `persistent_jobs` before attributing a difference to worker reuse. JSON logs may contain sensitive test output.
