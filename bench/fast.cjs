'use strict';
// Fresh CLI invocations, including discovery, loading, reporting and exit.
// Unmeasured preflight checks every case identity before timing each runner.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { dirname, join, delimiter } = require('node:path');
const root = join(__dirname, '..');
const node = process.execPath;
const bin = join(root, 'clot');
const modules = join(root, 'node_modules');
const env = { ...process.env, PATH: dirname(node) + delimiter + process.env.PATH, NO_COLOR: '1' };
delete env.NODE_TEST_CONTEXT;
delete env.FORCE_COLOR;
const vitest = [
  node,
  join(modules, 'vitest/vitest.mjs'),
  'run',
  '--pool=threads',
  '--reporter=dot',
];
const rounds = Number(process.env.ROUNDS ?? 12);
assert(Number.isInteger(rounds) && rounds > 0);
const catalog = readFileSync(join(__dirname, 'catalog.cjs'), 'utf8').replace(
  'module.exports = { top };',
  'export { top };'
);
const commands = {
  fast: [bin, 'fast'],
  uvu: [node, join(modules, 'uvu/bin.js'), '.', '[.]test[.]mjs$', '--no-color'],
  vitest: [...vitest, '--maxWorkers=6'],
  isolated: [bin, 'fast', '--isolate', '-j', '6'],
  node: [node, '--test', '--test-concurrency=6', '--test-reporter=tap'],
  vitestSingle: [...vitest, '--maxWorkers=1', '--no-isolate'],
};
const workloads = { single: 1, tiny: 24, catalog: 6 };
const results = {
  node: process.version,
  uvu: require(join(modules, 'uvu/package.json')).version,
  vitest: require(join(modules, 'vitest/package.json')).version,
  rounds,
  workloads: {},
};
function prepare(cwd, runner, workload, files, witness) {
  const api = runner.startsWith('vitest')
    ? 'vitest'
    : runner === 'node'
      ? 'node:test'
      : runner === 'uvu'
        ? 'uvu'
        : 'clot';
  const query = workload === 'catalog';
  for (let i = 0; i < files; i++) {
    const source = `
import {test} from '${api}';
import assert from 'node:assert/strict';
${witness ? "import {appendFileSync} from 'node:fs';" : ''}
${query ? "import {top} from './catalog.mjs';" : ''}
for(let n=0;n<12;n++){
 const name='file${i}-case'+n;
 test(name,()=>{
  ${
    query
      ? `
  const group=n%${i + 2};
  const hits=top(group,${i + 2});
  assert.equal(hits.length,10);
  assert.ok(hits.every(row=>row.id%${i + 2}===group));
  assert.ok(hits.every((row,j)=>!j||hits[j-1].score>row.score));`
      : 'assert.equal(n*2,n+n);'
  }
  ${witness ? "appendFileSync('cases.txt',name+'\\n');" : ''}
 });
}
${api === 'uvu' ? 'test.run();' : ''}
`;
    writeFileSync(join(cwd, 'part-' + i + '.test.mjs'), source);
  }
}
function trial(cwd, runner, total) {
  const [exe, ...args] = commands[runner];
  const start = performance.now();
  const r = spawnSync(exe, args, {
    cwd,
    env,
    timeout: 60000,
    encoding: 'utf8',
    maxBuffer: 8 << 20,
  });
  const ms = performance.now() - start;
  const output = r.stdout + r.stderr;
  assert.equal(r.status, 0, runner + ' ' + (r.error ?? '') + output.slice(-1600));
  const pattern =
    runner === 'uvu'
      ? /Passed:\s+(\d+)/
      : runner.startsWith('vitest')
        ? /Tests\s+(\d+) passed/
        : runner === 'node'
          ? /# pass (\d+)/
          : /(\d+) passed  ·  0 failed  ·  0 skipped/;
  assert.equal(Number(output.match(pattern)?.[1]), total, runner + ' ' + output.slice(-650));
  return Math.round(ms * 100) / 100;
}
function median(values) {
  const xs = [...values].sort((a, b) => a - b);
  return (xs[Math.floor(xs.length / 2)] + xs[Math.floor((xs.length - 1) / 2)]) / 2;
}
function compare(workload, files, tmp) {
  const order = Object.keys(commands);
  const total = files * 12;
  const expected = Array.from(
    { length: total },
    (_, n) => 'file' + Math.floor(n / 12) + '-case' + (n % 12)
  ).sort();
  const samples = {};
  for (const runner of order) {
    const cwd = join(tmp, runner);
    mkdirSync(cwd);
    if (workload === 'catalog') writeFileSync(join(cwd, 'catalog.mjs'), catalog);
    prepare(cwd, runner, workload, files, true);
    trial(cwd, runner, total);
    assert.deepEqual(
      readFileSync(join(cwd, 'cases.txt'), 'utf8').trim().split('\n').sort(),
      expected
    );
    prepare(cwd, runner, workload, files, false);
    samples[runner] = [];
  }
  for (let i = 0; i < rounds; i++) {
    for (const runner of order) samples[runner].push(trial(join(tmp, runner), runner, total));
    order.push(order.shift());
  }
  const medianMs = Object.fromEntries(order.map((k) => [k, Number(median(samples[k]).toFixed(2))]));
  console.error(workload, medianMs);
  results.workloads[workload] = { files, total, medianMs, samples };
}
for (const [id, files] of Object.entries(workloads)) {
  const tmp = mkdtempSync(join(root, '.clot-bench-'));
  try {
    compare(id, files, tmp);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
console.log(JSON.stringify(results, null, 2));
