'use strict';
// Linux only. Sample proportional memory at each ready signal, outside timing.
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const fs = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const { bin, root, env, prepare, catalog, median } = require('./fast.cjs');
const rounds = Number(process.env.ROUNDS ?? 64);
assert(Number.isSafeInteger(rounds) && rounds > 0);
function sample(pid) {
  const children = fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/);
  assert.equal(children.length, 1);
  const pss = [pid, ...children].reduce(
    (sum, id) =>
      sum +
      Number(fs.readFileSync(`/proc/${id}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/m)[1]) / 1024,
    0
  );
  return { host: children[0], pss };
}
async function run(cwd, slots, mib) {
  const child = spawn(
    bin,
    ['fast', '--session', '--reuse', '--json', '-j', String(slots), '--recycle-mib', String(mib)],
    { cwd, env, stdio: ['pipe', 'pipe', 'inherit'] }
  );
  const done = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  try {
    assert((await read()).ready);
    const initial = sample(child.pid);
    let previous = initial.host,
      restarts = 0,
      total = 0;
    const memory = [];
    for (let i = 0; i < rounds; i++) {
      const start = performance.now();
      child.stdin.write('run\n');
      const report = await read();
      assert((await read()).ready);
      total += performance.now() - start;
      assert.equal(report.passed, 72);
      assert.equal(report.failed + report.skipped, 0);
      const { host, pss } = sample(child.pid);
      if (previous !== host) restarts++;
      previous = host;
      memory.push(pss);
    }
    child.stdin.end('q\n');
    assert.equal((await done)[0], 0);
    return {
      slots,
      mib,
      rounds,
      startMiB: Math.round(initial.pss),
      medianMiB: Math.round(median(memory)),
      maxReadyMiB: Math.round(Math.max(...memory)),
      restarts,
      meanRunToReadyMs: Number((total / rounds).toFixed(2)),
    };
  } finally {
    if (child.exitCode === null) child.kill();
  }
}
async function main() {
  const dir = fs.mkdtempSync(join(root, '.clot-bench-memory-'));
  try {
    fs.writeFileSync(join(dir, 'catalog.mjs'), catalog);
    prepare(dir, 'fast', 'catalog', 6, false);
    for (const slots of [1, 6])
      for (const mib of [512, 256, 128]) console.log(JSON.stringify(await run(dir, slots, mib)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
