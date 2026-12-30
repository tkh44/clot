# Clot fast reference

```sh
clot fast [path substring] [--root DIR] [-t REGEX] [--list] [--json]
clot fast --session [--reuse [-j N] [--recycle-mib N]]
clot fast --pool [-j N]
clot fast --isolate [--prewarm] [-j N]
```

`clot fast` starts one Node process. Each selected file registers its cases while the module loads. Cases run in registration order within a file. A file that registers no cases fails. Keep files that use other test APIs out of this selection. For tests importing `node:test`, use the [Node runner](runner.md).

## Interactive reruns

Start a session in your project and press Enter at the ready prompt. Edit a test or a dependency, then press Enter again. Type `q` and press Enter to exit.

```sh
clot fast --session
```

Each request discovers files again, reads `clot.json` and executes all selected cases. By default, Clot waits for Node to exit before reporting the result, then starts a fresh process for the next request. Top-level code runs on every request. One idle Node process waits between requests. The [latency measurements](../BENCHMARKS.md#clot-and-bun) include the time it takes to prepare.

For editor integration, start `clot fast --session --json`. Wait for `{"ready":true}` on stdout, write `run` followed by a newline to stdin, then read one JSON report line. Wait for the next ready signal before requesting another run. Diagnostics use stderr. The timeout applies to Node startup and execution separately and excludes time waiting for input.

A failed assertion appears in the report and the session continues. Sending `q` or closing stdin returns the last run's status, initially zero. A timeout, missing report, empty file selection or abnormal Node exit ends the session. Treat EOF before a report as a failed request. The CLI rejects `--list` and `--verbose` in session mode.

### Reuse native isolates

Build the optional native host from the Clot checkout with a C++20 compiler and headers matching Node. Set `NODE_INCLUDE` if the headers live outside Node's installation.

```sh
./native/build.sh
./clot fast --session --reuse -j 6 --root /path/to/project
```

Press Enter after each edit. Blood rediscovers the files and sends the plan to a persistent Node process. Each slot owns a V8 isolate and event loop. Start with one slot (the default) and use `-j 2` through `-j 16` for independent files. Files assigned to the same slot share an environment during a run. The JSON protocol above also works with `--reuse`.

Clot reloads local project modules between requests, restores global property descriptors and resets the environment. Installed packages, nested mutations, listeners and unreferenced timers can survive. Use `--fresh TEXT` for files that need a new worker, register process exit hooks, import native addons or load TypeScript from JavaScript. TypeScript entry files already get fresh workers. Use plain `--session` for a new process per run. Omit `--pool` and `--isolate` with `--reuse`.

### Session memory

Each isolate loads its own Node environment and project dependencies. Start with one isolate to keep startup memory low. Node retains old ESM versions, so Clot replaces the host after 128 requests or when resident memory grows by 512 MiB from startup, whichever comes first.

To reclaim memory sooner, lower the growth threshold with `--recycle-mib` (1–512). For example, use this command when running several sessions on one machine.

```sh
clot fast --session --reuse --recycle-mib 128
```

The threshold applies to RSS growth across the entire Node host. It excludes the baseline and cannot cap peak memory during a run. Clot checks after each request, delivers the report, then starts the replacement before announcing readiness. A project that allocates more than the threshold on every run will restart every time. See [memory measurements](../BENCHMARKS.md#session-memory) and [edit timings](../BENCHMARKS.md#edit-to-result).

## Test API

Clot resolves `'clot'` for both ESM and CommonJS at runtime. For editor support, run `npm install --save-dev /path/to/clot` in the project under test to use the [type declarations](../native/api.d.ts).

| Call | Behavior |
| --- | --- |
| `test(name, fn)` | Register a nonempty string name and a function with zero declared parameters. A thrown error or rejected promise fails the case. |
| `test.isolate(name, fn)` | Run this callback in a new worker. |
| `test.isolate.group(name, define)` | Register a set of tests that run together in one new worker. |
| `test.skip(name)` | Report a skipped case. An optional callback is ignored. |
| `expect(actual).toBe(expected)` | Compare with `Object.is`. |
| `expect(actual).toEqual(expected)` | Use Node's strict deep equality check. |
| `expect(fn).toThrow(expected?)` | Check a synchronous throw, optionally matching a regular expression or error constructor. |
| `expect(actual).not` | Invert the next matcher. |

Return or await asynchronous work. For rejection checks, use Node's built-in assertions.

```js
import assert from 'node:assert/strict';
import { test } from 'clot';

test('rejects invalid input', async () => {
  await assert.rejects(Promise.reject(new TypeError('invalid input')), TypeError);
});
```

Fast mode has no test context, hooks, mocks or watch daemon.

## Isolated cases and groups

A group accepts a synchronous registration function containing `test` and `test.skip` calls. Its tests may be asynchronous. Empty groups, nested isolation and asynchronous registration fail. Clot prefixes each member with the group name, as in `cache > read`. Use `clot fast -t '^cache > '` to run that group or `clot fast -t '^cache > read$'` for one member. Selecting a single member skips the other callbacks, including earlier cases. Give each test the setup it needs.

Clot waits for the isolated case or group before continuing the file. The new worker inherits the invocation's environment. It imports the file again to recreate closures, checks registration at the requested position and executes the matching callbacks. **Top-level code and registration functions run again.** Keep them repeatable and put external side effects inside tests. Prefer `--fresh TEXT` for a whole file with expensive setup.

A group shares modules, globals and environment changes among its members. Separate groups get separate workers. A selection with only skipped cases creates no extra worker. Case isolation also applies inside pooled and isolated files, where the file worker waits for its child.

## File selection

Clot searches under `--root` (default current directory) for `*.test.*` and `*.spec.*` with extensions `.js`, `.mjs`, `.cjs`, `.ts`, `.mts` and `.cts`. The [discovery rules](runner.md#discovery) cover ignored directories, path patterns and `clot.json`.

- A positional substring filters relative paths. `-t REGEX` filters registered names with a JavaScript regular expression. Selected modules still load.
- `--list` prints paths without loading test files. With `--json` it returns the `parallel` and `exclusive` file lists. The first list includes files that run sequentially in the shared process.
- For TypeScript, run `npm ci --ignore-scripts` in the Clot checkout. Oxc transforms local TypeScript outside `node_modules` on demand. Use ESM in `.ts` and `.mts`, CommonJS in `.cts` and explicit extensions in local imports. Run your type checker separately.

## File execution

| Option | Behavior |
| --- | --- |
| Default | Run files sequentially in one environment. Module state, globals and changes to `process.env` can carry over. |
| `--pool` | Start up to `-j` workers. Each claims another file when it finishes. Modules, globals and environment changes persist within a worker. File assignment depends on completion order. |
| `--fresh TEXT` | After shared or pooled files finish, give each matching file its own worker. Workers inherit the environment from the start of the run. |
| `--isolate` | Give every file a new worker with its own V8 isolate. Incompatible with `--pool`. Each worker exits after its file. |
| `-j N` | Allow 1–256 active worker files. The default is half the online CPU count, rounded down and limited to 1–16. |
| `--prewarm` | With `--isolate`, start up to two extra workers ahead of the queue. Each waits for a free slot before importing its test file. |
| `--exclusive TEXT` | Run matching files last, one at a time, each in a new worker. These workers start on demand even with `--prewarm`. |

Prewarming can use extra CPU and memory. Node startup hooks can run in a waiting worker. The limit applies to active test files. When all files fit in one wave, no workers wait ahead. See the [startup measurements](../BENCHMARKS.md#worker-startup).

Workers share the OS process, filesystem and external services. Run trusted code only.

## Reports and exit status

`--timeout-ms N` sets a deadline for the entire fast run, including worker startup. The default is 120000 ms. `--verbose` forwards captured standard output to standard error. `--json` writes totals for `files`, `passed`, `failed` and `skipped` plus `rows` in plan order. Each row identifies the file and contains case names and outcomes or a file error.

| Exit code | Meaning |
| --- | --- |
| 0 | Successful run or listing. A selection containing only skipped cases succeeds. |
| 1 | Test failure, file error or incomplete Node report. |
| 2 | Invalid arguments, empty selection, timeout or runner error. |
