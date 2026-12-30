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
const vitest = [node, join(modules, 'vitest/vitest.mjs'), 'run'];
const threads = [...vitest, '--pool=threads', '--reporter=dot'];
const extended = process.argv.includes('--extended');
const extra = join(__dirname, 'runners/node_modules');
const commands = {
  fast: [bin, 'fast'],
  uvu: [node, join(modules, 'uvu/bin.js'), '.', '[.]test[.]mjs$', '--no-color'],
  vitest: [...threads, '--maxWorkers=6'],
  isolated: [bin, 'fast', '--isolate', '-j', '6'],
  node: [node, '--test', '--test-concurrency=6', '--test-reporter=tap'],
  vitestSingle: [...threads, '--maxWorkers=1', '--no-isolate'],
  nodeDefault: [node, '--test'],
  nodeShared: [node, '--test', '--test-isolation=none'],
  vitestDefault: vitest,
  pool: [bin, 'fast', '--pool', '-j', '6'],
};
if (extended) {
  commands.bun = [join(extra, '@oven/bun-linux-x64/bin/bun'), 'test'];
  commands.mocha = [node, join(extra, 'mocha/bin/mocha.js'), '*.test.mjs'];
  commands.jest = [
    node,
    '--experimental-vm-modules',
    join(extra, 'jest/bin/jest.js'),
    '--config={"transform":{}}',
  ];
}
const rounds = Number(process.env.ROUNDS ?? Object.keys(commands).length);
assert(Number.isInteger(rounds) && rounds > 0);
const clotRunner = {
  registration: "import {test} from 'clot';",
  pattern: /(\d+) passed  ·  0 failed  ·  0 skipped/,
};
const nodeRunner = {
  registration: "import {test} from 'node:test';",
  pattern: /[ℹ#] (?:pass|passed) (\d+)/,
};
const vitestRunner = {
  registration: "import {test} from 'vitest';",
  pattern: /Tests\s+(\d+) passed/,
};
const adapters = {
  fast: clotRunner,
  isolated: clotRunner,
  pool: clotRunner,
  node: nodeRunner,
  nodeDefault: nodeRunner,
  nodeShared: nodeRunner,
  vitest: vitestRunner,
  vitestDefault: vitestRunner,
  vitestSingle: vitestRunner,
  uvu: { registration: "import {test} from 'uvu';", pattern: /Passed:\s+(\d+)/ },
  mocha: { registration: 'const test = it;', pattern: /(\d+) passing/ },
  jest: { registration: '', pattern: /Tests:\s+(\d+) passed/ },
  bun: { registration: "import {test} from 'bun:test';", pattern: /(\d+) pass\b/ },
};
const catalog = readFileSync(join(__dirname, 'catalog.cjs'), 'utf8').replace(
  'module.exports = { top };',
  'export { top };'
);
const workloads = { single: 1, tiny: 24, catalog: 6 };
const results = {
  node: process.version,
  cpus: require('node:os').availableParallelism(),
  ...(extended && { runners: require('./runners/package.json').dependencies }),
  uvu: require(join(modules, 'uvu/package.json')).version,
  vitest: require(join(modules, 'vitest/package.json')).version,
  rounds,
  workloads: {},
};
function prepare(cwd, runner, workload, files, witness) {
  const query = workload === 'catalog';
  for (let i = 0; i < files; i++) {
    const source = `
${adapters[runner].registration}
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
${runner === 'uvu' ? 'test.run();' : ''}
`;
    writeFileSync(join(cwd, 'part-' + i + '.test.mjs'), source);
  }
}
function trial(cwd, runner, total, command = commands[runner]) {
  const [exe, ...args] = command;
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
  const { pattern } = adapters[runner];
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
module.exports = { root, bin, env, workloads, catalog, prepare, trial, median };
if (require.main === module) {
  for (const [id, files] of Object.entries(workloads)) {
    const tmp = mkdtempSync(join(root, '.clot-bench-'));
    try {
      compare(id, files, tmp);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  console.log(JSON.stringify(results, null, 2));
}
