'use strict';
const { run } = require('node:test');
const { tap } = require('node:test/reporters');
const { resolve } = require('node:path');
const { parentPort } = require('node:worker_threads');

const turn = () => new Promise((done) => setImmediate(done));
let owner;
let rounds = 0;

async function execute(job) {
  const profile = job.sample && require('node:v8').startCpuProfile({ sampleInterval: 1 });
  try {
    const start_us = Number(process.hrtime.bigint() / 1000n);
    return { start_us, ...(await runJob(job)) };
  } finally {
    if (profile) require('node:fs').writeFileSync(job.sample, profile.stop(), { flag: 'wx' });
  }
}

async function runJob({ file, pattern }) {
  const start = performance.now();
  let stdout = '',
    stderr = '',
    failed = false,
    summary = false;
  const target = resolve(file);
  // Keep the host protocol separate from application output.
  const out = process.stdout.write;
  const err = process.stderr.write;
  const capture = (append) => (data, encoding, callback) => {
    append(String(data));
    const done = typeof encoding === 'function' ? encoding : callback;
    if (done) process.nextTick(done);
    return true;
  };
  process.stdout.write = capture((s) => {
    stderr += s;
  });
  process.stderr.write = capture((s) => {
    stderr += s;
  });
  try {
    if (owner && target !== owner) throw Error('Worker ownership changed');
    owner = target;
    process.argv[1] = target;
    const events = run({
      files: [],
      isolation: 'none',
      testNamePatterns: pattern ? [new RegExp(pattern)] : undefined,
      setup() {
        try {
          delete require.cache[target];
          require(target);
        } catch (error) {
          failed = true;
          stderr += String(error.stack || error);
        }
      },
    });
    events.on('test:summary', (data) => {
      summary = true;
      if (!data.success) failed = true;
    });
    for await (const chunk of events.compose(tap)) stdout += chunk;
    if (!summary || process.exitCode) failed = true;
  } catch (error) {
    failed = true;
    stderr += String(error.stack || error);
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
  return {
    file,
    ms: Math.round(performance.now() - start),
    stdout,
    stderr,
    ok: !failed,
    round: ++rounds,
  };
}

// node:test tears down the current tree at beforeExit. Give the next
// registration a fresh turn, with no referenced IPC handle during a run.
if (typeof globalThis.clotNext === 'function') {
  (async () => {
    let request = clotNext();
    while (request !== undefined) {
      await turn();
      const row = await execute(JSON.parse(request));
      request = clotNext(JSON.stringify(row));
    }
  })();
} else {
  parentPort.on('message', async (job) => {
    parentPort.unref();
    await turn();
    const row = await execute(job);
    parentPort.ref();
    parentPort.postMessage(row);
  });
}
