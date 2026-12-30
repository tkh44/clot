'use strict';

const { registerHooks } = require('node:module');
const { fileURLToPath, pathToFileURL } = require('node:url');
const {
  isMainThread,
  MessageChannel,
  receiveMessageOnPort,
  workerData,
  Worker,
} = require('node:worker_threads');
const { collect } = require('./api.cjs');
const scope = typeof globalThis.clotNext === 'function' ? require('./scope.cjs') : null;

// Resolve the same API in linked packages, CommonJS and ESM. No bundler or
// package installation is needed in the project under test.
const api = pathToFileURL(require.resolve('./api.cjs')).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'clot') return { url: api, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (
      !url.startsWith('file:') ||
      !/\.[cm]?ts(?:[?#]|$)/.test(url) ||
      url.includes('/node_modules/')
    )
      return next(url, context);
    const file = fileURLToPath(url);
    const source = require('node:fs').readFileSync(file, 'utf8');
    const { code, errors } = require('oxc-transform').transformSync(file, source, { lang: 'ts' });
    if (errors.length) throw SyntaxError(errors.map((e) => e.message).join('\n'));
    return {
      format: file.endsWith('.cts') ? 'commonjs' : 'module',
      shortCircuit: true,
      source: code,
    };
  },
});

function failure(file, error) {
  return { file, passed: 0, failed: 1, skipped: 0, error: String(error?.stack ?? error) };
}

// Capture the invocation environment before any file can mutate it.
const env = { ...process.env };

function recordError(result, name, error) {
  result.failed++;
  (result.errors ??= []).push({ name, error: String(error?.stack ?? error) });
  result.cases?.push({ name, status: 'failed' });
}

// Select by registration position so duplicate test names are safe. Reject a
// different declaration at that position instead of running unrelated cases.
function signature(entry) {
  return JSON.stringify(entry?.isolated?.map(({ name, fn }) => [name, !!fn]));
}

async function runIsolated(entry, index, pattern, result) {
  if (!entry.isolated.some((c) => c.fn && (!pattern || pattern.test(c.name)))) {
    // A selection containing only skips needs no new worker.
    return runCases(entry.isolated, pattern, result);
  }
  const child = await launchWorker(result.file, pattern, !!result.cases, {
    selection: { index, signature: signature(entry) },
  }).done;
  if (child.error) return recordError(result, entry.name, child.error);
  result.passed += child.passed;
  result.skipped += child.skipped;
  result.failed += child.failed;
  if (child.errors) for (const error of child.errors) (result.errors ??= []).push(error);
  if (result.cases) for (const c of child.cases) result.cases.push(c);
}

async function runCases(cases, pattern, result) {
  for (let i = 0; i < cases.length; i++) {
    const entry = cases[i];
    if (entry.isolated) {
      await runIsolated(entry, i, pattern, result);
      continue;
    }
    const { name, fn } = entry;
    if (pattern && !pattern.test(name)) continue;
    if (fn) {
      try {
        const value = fn();
        if (value != null && typeof value.then === 'function') await value;
      } catch (error) {
        recordError(result, name, error);
        continue;
      }
    }
    const status = fn ? 'passed' : 'skipped';
    result[status]++;
    result.cases?.push({ name, status });
  }
}

async function runFile(file, pattern, details, selection) {
  const result = { file, passed: 0, failed: 0, skipped: 0 };
  if (details) result.cases = [];
  try {
    const cases = await collect(() => import(pathToFileURL(file).href));
    if (selection && signature(cases[selection.index]) !== selection.signature)
      throw Error('Isolated test registration changed on reload');
    await runCases(selection ? cases[selection.index].isolated : cases, pattern, result);
    return result;
  } catch (error) {
    return failure(file, error);
  }
}

function launchWorker(file, pattern, details, options = {}) {
  // Keep the report separate from messages sent by test code on parentPort.
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(__filename, {
    env,
    workerData: { file, pattern, details, ...options, port: port2 },
    transferList: [port2],
  });
  const done = new Promise((resolve) => {
    let error;
    worker.on('error', (err) => {
      error = err;
    });
    // A late unhandled rejection must override a previously successful report.
    worker.once('exit', (code) => {
      const result = receiveMessageOnPort(port1)?.message;
      port1.close();
      if (error || code || !result)
        resolve(failure(file, error ?? 'Worker exited without completing (code ' + code + ')'));
      else resolve(result);
    });
  });
  return { done, activate: options.standby ? () => port1.postMessage(null) : undefined };
}

// Each slot owns its first file. Workers claim the remaining paths from a
// shared counter, without a round trip to the coordinator between files.
async function runPool(files, slots, pattern, details) {
  const first = files.slice(0, slots);
  const pool = { files: files.slice(slots), next: new Int32Array(new SharedArrayBuffer(4)) };
  const batches = await Promise.all(
    first.map((file) => launchWorker(file, pattern, details, { pool }).done)
  );
  const reports = new Map(batches.flat().map((row) => [row.file, row]));
  // A worker can die after claiming a file. Never rerun a partial batch.
  return files.map(
    (file) => reports.get(file) ?? failure(file, 'Pool worker exited without reporting this file')
  );
}

async function runWorker() {
  const { file, pattern, details, port, pool, selection } = workerData;
  const first = await runFile(file, pattern, details, selection);
  if (!pool) return port.postMessage(first);
  const batch = [first];
  for (;;) {
    const next = Atomics.add(pool.next, 0, 1);
    if (next >= pool.files.length) break;
    batch.push(await runFile(pool.files[next], pattern, details));
  }
  port.postMessage(batch);
}

async function main() {
  let [token, filter, slots, mode, ...jobs] = process.argv.splice(2);
  const pattern = filter ? new RegExp(filter) : null;
  const details = mode === 'json';
  if (jobs[0] === '--reuse') {
    return require('./reuse.cjs').host(
      __filename,
      token,
      +slots,
      pattern,
      details,
      execute,
      +jobs[1]
    );
  }
  if (jobs[0] === '--standby') {
    // Initialize ESM and Clot's CommonJS bridge before receiving any test paths.
    await Promise.all([import('clot'), import('node:assert/strict')]);
    process.stdout.write(token + ' ready\n');
    const paths = require('node:fs').readFileSync(0, 'utf8');
    if (!paths) return;
    jobs = JSON.parse(paths);
    token += ' ';
  }
  const counts = await execute(jobs, +slots, pattern, details);
  process.stdout.write('\n' + token + JSON.stringify(counts) + '\n');
}

async function execute(jobs, slots, pattern, details, reuse) {
  const prewarm = jobs[0] === '--prewarm';
  if (prewarm) jobs.shift();
  const pooled = [];
  const rows = [];
  const pending = [];
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    if (job[0] === 's') {
      if (!reuse) rows[i] = await runFile(job.slice(1), pattern, details);
      else if (/\.[cm]?ts$/.test(job)) pending.push(i);
      else pooled.push(i);
    }
    if (job[0] === 'p') pooled.push(i);
    if (job[0] === 'i') pending.push(i);
  }
  if (pooled.length) {
    const files = pooled.map((i) => jobs[i].slice(1));
    const reports = reuse ? reuse(files) : await runPool(files, slots, pattern, details);
    for (const [index, i] of pooled.entries()) rows[i] = reports[index];
  }
  const width = Math.min(+slots, pending.length);
  const ahead = prewarm ? 2 : 0;
  let cursor = 0;
  const waiting = [];
  function launch(i, standby) {
    return launchWorker(jobs[i].slice(1), pattern, details, { standby });
  }
  async function drain() {
    while (cursor < pending.length) {
      const i = pending[cursor++];
      const job = waiting.shift() ?? launch(i, false);
      job.activate?.();
      // Start the first wave before using spare CPU to prepare the next files.
      // Standbys cannot import a test until a slot opens on worker exit.
      if (cursor >= width) {
        while (waiting.length < ahead && cursor + waiting.length < pending.length) {
          waiting.push(launch(pending[cursor + waiting.length], true));
        }
      }
      rows[i] = await job.done;
    }
  }
  await Promise.all(Array.from({ length: width }, drain));
  for (let i = 0; i < jobs.length; i++) {
    if (jobs[i][0] === 'x') rows[i] = await launchWorker(jobs[i].slice(1), pattern, details).done;
  }
  const counts = { files: rows.length, passed: 0, failed: 0, skipped: 0 };
  for (const row of rows) {
    counts.passed += row.passed;
    counts.failed += row.failed;
    counts.skipped += row.skipped;
    if (row.error) console.error('FAIL', row.file, row.error);
    for (const issue of row.errors ?? []) console.error('FAIL', row.file, issue.name, issue.error);
  }
  if (details) counts.rows = rows;
  return counts;
}

if (scope) {
  require('./reuse.cjs').worker(scope, runFile);
} else if (isMainThread) {
  main().catch((err) => {
    console.error(err);
    // A failed worker launch can leave standbys waiting for a signal.
    process.exit(1);
  });
} else {
  if (workerData.standby) workerData.port.once('message', runWorker);
  else runWorker();
}
