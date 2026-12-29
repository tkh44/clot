'use strict';
// Blood owns scheduling, file invalidation and the watchdog. One JSON line
// per round. In shared mode, a free thread takes the next file from the queue.
const { createInterface } = require('node:readline');
const { Worker } = require('node:worker_threads');
const entry = require.resolve('./worker.cjs');
const embedded = process.argv[2] === 'embedded' ? require('./embed.node') : null;
const pool = [];
// A watcher may be asleep when its supervisor exits. An event after the
// reader disappears is a normal shutdown, not a worker failure.
process.stdout.on('error', (error) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});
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

async function shared(jobs, round) {
  const rows = new Array(jobs.length);
  const width = Math.min(jobs.length, jobs[0].width);
  // The file inventory is only for the host's watcher.
  delete jobs[0].watch;
  let next = 0;
  async function drain(lane) {
    while (next < jobs.length) {
      const index = next++;
      const row = await request({ ...jobs[index], sharedRound: round }, lane);
      rows[index] = { ...row, lane };
    }
  }
  await Promise.all(Array.from({ length: width }, (_, i) => drain(i)));
  return rows;
}

// Events only wake the planner. Blood confirms every change from disk.
// A periodic wake also covers dropped events and newly created directories.
function watchTree(files) {
  let dirty = false,
    wake;
  function changed() {
    dirty = true;
    wake?.();
  }
  const dirs = new Set(files.map(require('node:path').dirname));
  dirs.add('.');
  for (const dir of dirs) {
    try {
      require('node:fs').watch(dir, { persistent: false }, changed).on('error', changed);
    } catch {
      // Fall back to the periodic rescan for unavailable directories.
    }
  }
  return async () => {
    if (!dirty) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1000);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    wake = undefined;
    dirty = false;
    if (!process.stdin.readableEnded) process.stdout.write('\n');
  };
}

async function main() {
  let wait;
  let round = 0;
  const input = createInterface({ input: process.stdin });
  try {
    for await (const line of input) {
      const jobs = JSON.parse(line);
      if (!jobs.length) {
        await wait();
        continue;
      }
      if (jobs[0].watch.length) wait ??= watchTree(jobs[0].watch);
      const rows =
        process.argv[2] === 'shared'
          ? await shared(jobs, ++round)
          : embedded
            ? embedded
                .round(
                  entry,
                  jobs.map((job) => JSON.stringify(job))
                )
                .map((x) => JSON.parse(x))
            : await Promise.all(jobs.map(request));
      process.stdout.write(JSON.stringify(rows.map((row, i) => ({ lane: i, ...row }))) + '\n');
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
