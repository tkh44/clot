'use strict';

// The native pool keeps one Node environment and libuv loop per thread.
// Each call returns only after every active thread has drained its loop.
exports.host = async function host(entry, token, slots, pattern, details, execute, recycleMiB) {
  let pool;
  try {
    pool = require('./embed.node');
  } catch (cause) {
    throw Error('Build the native host with ./native/build.sh using the active Node version', {
      cause,
    });
  }
  const round = (batches) =>
    pool.round(
      entry,
      batches.map((batch) => JSON.stringify(batch))
    );
  const setup = { pattern: pattern?.source, details };
  const ready = round(Array(slots).fill(setup));
  if (!ready.every((value) => value === 'ready')) throw Error('Native pool failed to start');
  function dispatch(files) {
    const batches = Array.from({ length: slots }, () => []);
    files.forEach((file, i) => batches[i % slots].push(file));
    const reports = round(batches).map((value) => JSON.parse(value));
    return files.map((file, i) => {
      const row = reports[i % slots][Math.floor(i / slots)];
      if (row?.file !== file) throw Error('Missing native result for ' + file);
      return row;
    });
  }
  // Versioned ESM graphs can retain large fixtures. Ask Blood to replace
  // this host between requests if its resident memory grows past the requested threshold.
  const recycleAt = process.memoryUsage.rss() + recycleMiB * 1024 * 1024;
  const input = require('node:readline').createInterface({ input: process.stdin });
  process.stdout.write(token + ' ready\n');
  for await (const line of input) {
    const counts = await execute(JSON.parse(line), slots, pattern, details, dispatch);
    const prefix = process.memoryUsage.rss() >= recycleAt ? 'recycle ' : '';
    process.stdout.write('\n' + token + ' ' + prefix + JSON.stringify(counts) + '\n');
  }
};

exports.worker = async function worker(scope, runFile) {
  const next = globalThis.clotNext;
  delete globalThis.clotNext;
  const setup = JSON.parse(next());
  const pattern = setup.pattern ? new RegExp(setup.pattern) : null;
  let round = 0;
  function receive(response) {
    let message = next(response);
    while (message === '[]') message = next('[]');
    if (message !== undefined) setImmediate(run, JSON.parse(message));
  }
  // Exit hooks belong to a whole process. They cannot reliably finish
  // between two requests that keep the very same environment alive.
  function guardExitHooks(event) {
    if (event === 'exit' || event === 'beforeExit')
      throw Error('Use --fresh for files that register process exit hooks');
  }
  async function run(files) {
    const leave = scope.enter(false, ++round);
    const reports = [];
    let complete = false;
    process.once('beforeExit', () => {
      process.off('newListener', guardExitHooks);
      if (!complete || process.exitCode) return process.exit(1);
      leave();
      receive(JSON.stringify(reports));
    });
    process.on('newListener', guardExitHooks);
    for (const file of files) reports.push(await runFile(file, pattern, setup.details));
    complete = true;
  }
  // Taking the first snapshot of global descriptors initializes lazy Node
  // built-ins. Finish that work before announcing that this slot is ready.
  await Promise.all([import('clot'), import('node:assert/strict')]);
  const restore = scope.enter(false);
  restore();
  receive('ready');
};
