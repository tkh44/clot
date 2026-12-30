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

async function runFile(file, pattern, details) {
  const result = { file, passed: 0, failed: 0, skipped: 0 };
  if (details) result.cases = [];
  try {
    const cases = await collect(() => import(pathToFileURL(file).href));
    for (const { name, fn } of cases) {
      if (pattern && !pattern.test(name)) continue;
      let status = fn ? 'passed' : 'skipped';
      if (fn) {
        try {
          const value = fn();
          if (value != null && typeof value.then === 'function') await value;
        } catch (error) {
          status = 'failed';
          (result.errors ??= []).push({ name, error: String(error?.stack ?? error) });
        }
      }
      result[status]++;
      if (details) result.cases.push({ name, status });
    }
    return result;
  } catch (error) {
    return failure(file, error);
  }
}

function isolated(file, pattern, details, env) {
  return new Promise((resolve) => {
    // Keep the report separate from messages sent by test code on parentPort.
    const { port1, port2 } = new MessageChannel();
    const worker = new Worker(__filename, {
      env,
      workerData: { file, pattern, details, port: port2 },
      transferList: [port2],
    });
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
}

async function main() {
  const [token, filter, slots, mode, ...jobs] = process.argv.splice(2);
  const pattern = filter ? new RegExp(filter) : null;
  const details = mode === 'json';
  // Selectively isolated files must inherit the invocation's environment
  // even if a shared file updates process.env during its tests.
  const env = jobs.some((j) => j[0] !== 's') ? { ...process.env } : undefined;
  const rows = [];
  const pending = [];
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    if (job[0] === 's') rows[i] = await runFile(job.slice(1), pattern, details);
    if (job[0] === 'i') pending.push(i);
  }
  let cursor = 0;
  async function drain() {
    while (cursor < pending.length) {
      const i = pending[cursor++];
      rows[i] = await isolated(jobs[i].slice(1), pattern, details, env);
    }
  }
  if (pending.length)
    await Promise.all(Array.from({ length: Math.min(+slots, pending.length) }, drain));
  for (let i = 0; i < jobs.length; i++) {
    if (jobs[i][0] === 'x') rows[i] = await isolated(jobs[i].slice(1), pattern, details, env);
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
  process.stdout.write('\n' + token + JSON.stringify(counts) + '\n');
}

if (isMainThread) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
} else {
  const { file, pattern, details, port } = workerData;
  runFile(file, pattern, details).then((row) => port.postMessage(row));
}
