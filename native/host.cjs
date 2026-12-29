'use strict';
// Blood owns scheduling, file invalidation and the watchdog. One JSON line
// per round in each direction, with a fixed file per worker for its lifetime.
const { createInterface } = require('node:readline');
const { Worker } = require('node:worker_threads');
const entry = require.resolve('./worker.cjs');
const embedded = process.argv[2] === 'embedded' ? require('./embed.node') : null;
const pool = [];
function request(job, index) {
  const worker = (pool[index] ??= new Worker(entry));
  return new Promise((resolve, reject) => {
    const exit = (code) => finish(Error('Worker exited early, code ' + code));
    const message = (row) => finish(null, row);
    function finish(error, value) {
      worker.off('error', finish);
      worker.off('exit', exit);
      worker.off('message', message);
      if (error) reject(error);
      else resolve(value);
    }
    worker.once('error', finish);
    worker.once('exit', exit);
    worker.once('message', message);
    worker.postMessage(job);
  });
}

async function main() {
  const input = createInterface({ input: process.stdin });
  try {
    for await (const line of input) {
      const jobs = JSON.parse(line);
      const rows = embedded
        ? embedded
            .round(
              entry,
              jobs.map((job) => JSON.stringify(job))
            )
            .map((x) => JSON.parse(x))
        : await Promise.all(jobs.map(request));
      process.stdout.write(JSON.stringify(rows) + '\n');
    }
  } finally {
    input.close();
    process.stdin.destroy();
    await Promise.all(pool.map((worker) => worker.terminate()));
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
