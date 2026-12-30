'use strict';
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { root, bin, env, workloads, catalog, prepare, trial, median } = require('./fast.cjs');

const baseline = process.argv[2];
assert(baseline, 'Usage: node bench/latency.cjs PATH_TO_OLD_CLOT');
const bun = join(__dirname, 'runners/node_modules/@oven/bun-linux-x64/bin/bun');
const rounds = Number(process.env.ROUNDS ?? 24);
assert(Number.isInteger(rounds) && rounds > 0);
const output = {
  node: process.version,
  bun: require('./runners/package.json').dependencies['@oven/bun-linux-x64'],
  rounds,
  workloads: {},
};
const elapsed = (start) => Math.round((performance.now() - start) * 100) / 100;

function record(name, samples, info = {}) {
  const medianMs = Object.fromEntries(
    Object.entries(samples).map(([key, values]) => [key, Number(median(values).toFixed(2))])
  );
  output.workloads[name] = { ...info, medianMs, samples };
  console.error(name, medianMs);
}

function startup(cwd) {
  writeFileSync(join(cwd, 'empty.mjs'), '');
  writeFileSync(join(cwd, 'empty.test.mjs'), '');
  const commands = {
    node: [process.execPath, 'empty.mjs'],
    bun: [bun, 'empty.mjs'],
    discovery: [bin, 'fast', '--list'],
  };
  const samples = { node: [], bun: [], discovery: [] };
  const order = Object.keys(commands);
  for (let i = 0; i < rounds; i++) {
    for (const key of order) {
      const [exe, ...args] = commands[key];
      const start = performance.now();
      const r = spawnSync(exe, args, { cwd, env, encoding: 'utf8', timeout: 30000 });
      samples[key].push(elapsed(start));
      assert.equal(r.status, 0, r.stderr);
      if (key === 'discovery') assert.equal(r.stdout.trim(), 'empty.test.mjs');
    }
    order.push(order.shift());
  }
  record('startup', samples);
}

async function compare(name, files, tmp) {
  const total = files * 12;
  const commands = {
    before: [resolve(baseline), 'fast'],
    after: [bin, 'fast'],
    bun: [bun, 'test'],
  };
  const order = [...Object.keys(commands), 'session'];
  const expected = Array.from(
    { length: total },
    (_, i) => 'file' + Math.floor(i / 12) + '-case' + (i % 12)
  ).sort();
  const samples = { before: [], after: [], bun: [], session: [], rearm: [] };
  // The ordinary CLI comparisons use the same fixtures and checks as fast.cjs.
  for (const key of order) {
    const cwd = join(tmp, key);
    mkdirSync(cwd);
    if (name === 'catalog') writeFileSync(join(cwd, 'catalog.mjs'), catalog);
    const api = key === 'bun' ? 'bun' : 'fast';
    if (key !== 'session') {
      prepare(cwd, api, name, files, true);
      trial(cwd, api, total, commands[key]);
      assert.deepEqual(
        readFileSync(join(cwd, 'cases.txt'), 'utf8').trim().split('\n').sort(),
        expected
      );
    }
    prepare(cwd, api, name, files, false);
  }
  const start = performance.now();
  const child = spawn(bin, ['fast', '--session', '--json'], {
    cwd: join(tmp, 'session'),
    env,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  const timeout = setTimeout(() => child.kill(), 60000);
  try {
    assert.equal((await next()).ready, true);
    const firstReadyMs = elapsed(start);
    for (let i = 0; i < rounds; i++) {
      for (const key of order) {
        if (key !== 'session') {
          samples[key].push(
            trial(join(tmp, key), key === 'bun' ? 'bun' : 'fast', total, commands[key])
          );
          continue;
        }
        const sent = performance.now();
        child.stdin.write('run\n');
        const line = await lines.next();
        samples.session.push(elapsed(sent));
        const received = performance.now();
        assert.equal((await next()).ready, true);
        samples.rearm.push(elapsed(received));
        const r = JSON.parse(line.value);
        assert.equal(r.passed, total);
        assert.equal(r.failed + r.skipped, 0);
        assert.deepEqual(r.rows.flatMap((row) => row.cases.map((c) => c.name)).sort(), expected);
      }
      order.push(order.shift());
    }
    child.stdin.end('q\n');
    assert.equal((await exit)[0], 0);
    record(name, samples, { files, total, firstReadyMs });
  } finally {
    clearTimeout(timeout);
    child.kill();
  }
}
async function main() {
  const tmp = mkdtempSync(join(root, '.clot-bench-latency-'));
  try {
    startup(tmp);
    for (const [name, files] of Object.entries(workloads)) {
      const dir = join(tmp, name);
      mkdirSync(dir);
      await compare(name, files, dir);
    }
    console.log(JSON.stringify(output, null, 2));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
