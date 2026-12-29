'use strict';
// Blood owns scheduling, file invalidation and the watchdog. One framed JSON
// line per round. In shared mode, a free thread takes the next file from the queue.
const fs = require('node:fs');
const { createInterface } = require('node:readline');
const { Worker } = require('node:worker_threads');
const entry = require.resolve('./worker.cjs');
const mode = process.argv[2];
const ipcToken = process.argv[3] || '';
const embedded = mode === 'embedded' ? require('./embed.node') : null;
const pool = [];
let inRound = false;
let shuttingDown = false;

function writeFrame(payload) {
  const line = ipcToken ? `\n${ipcToken} ${payload}\n` : `${payload}\n`;
  // A single writeSync can send only a prefix to a nonblocking pipe.
  // Wait for the stream to flush the entire frame, including the newline.
  return new Promise((resolve, reject) => {
    process.stdout.write(line, (err) => err ? reject(err) : resolve());
  });
}

function terminateNow(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const worker of pool) {
    try {
      worker?.terminate();
    } catch {
      // Best-effort cleanup on supervisor death.
    }
  }
  process.exit(code);
}

// A watcher may be asleep when its supervisor exits. An event after the
// reader disappears is a normal shutdown, not a worker failure.
process.stdout.on('error', (error) => {
  if (error.code === 'EPIPE') terminateNow(0);
  throw error;
});

// If the supervisor dies (e.g. SIGTERM) while a round is mid-flight, stdin hits
// EOF/close immediately even while main() awaits workers. Exit promptly to avoid orphans.
process.stdin.on('end', () => {
  if (inRound) terminateNow(0);
});
process.stdin.on('close', () => {
  if (inRound) terminateNow(0);
});
process.on('SIGTERM', () => terminateNow(0));
process.on('SIGINT', () => terminateNow(0));

function request(job, index) {
  const worker = (pool[index] ??= new Worker(entry));
  return new Promise((resolve, reject) => {
    const exit = (code) => finish(Error('Worker exited early, code ' + code));
    const message = (row) => finish(null, row);
    function finish(error, value) {
      worker.off('error', finish);
      worker.off('exit', exit);
      worker.off('message', message);
      if (error) {
        if (pool[index] === worker) pool[index] = undefined;
        reject(error);
      } else {
        resolve(value);
      }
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
      const job = jobs[index];
      const startedUs = Number(process.hrtime.bigint() / 1000n);
      const startedMs = performance.now();
      try {
        const row = await request({ ...job, sharedRound: round }, lane);
        rows[index] = { ...row, lane };
      } catch (error) {
        // Isolate a crashing test in shared mode so queued peers still finish
        // and the failing file is named clearly in the report.
        rows[index] = {
          file: job.file,
          lane,
          inputs: [],
          stdout: '',
          stderr: String(error?.stack || error) + '\n',
          ms: Math.round(performance.now() - startedMs),
          ok: false,
          start_us: startedUs,
          round,
        };
      }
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
      fs.watch(dir, { persistent: false }, changed).on('error', changed);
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
    if (!process.stdin.readableEnded) await writeFrame('W');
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
        inRound = true;
        try {
          await wait();
        } finally {
          inRound = false;
        }
        continue;
      }
      if (jobs[0].watch.length) wait ??= watchTree(jobs[0].watch);
      inRound = true;
      let rows;
      try {
        rows =
          mode === 'shared'
            ? await shared(jobs, ++round)
            : embedded
              ? embedded
                  .round(
                    entry,
                    jobs.map((job) => JSON.stringify(job))
                  )
                  .map((x) => JSON.parse(x))
              : await Promise.all(jobs.map(request));
      } finally {
        inRound = false;
      }
      await writeFrame(JSON.stringify(rows.map((row, i) => ({ lane: i, ...row }))));
    }
    // Clean stdin EOF after all framed rounds have flushed.
    // Skipping async worker.terminate() avoids ~3-4 ms of idle teardown latency.
    if (!embedded) process.exit(0);
  } finally {
    input.close();
    process.stdin.destroy();
    await Promise.all(pool.filter(Boolean).map((worker) => worker.terminate()));
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
