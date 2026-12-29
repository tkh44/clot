'use strict';

// Run against prepared, unmodified checkouts. See BENCHMARKS.md for setup.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { globSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

const projects = [
  {
    name: 'Fastify',
    repo: 'fastify/fastify',
    rev: 'cacaf30e2d2b7e476baa06760ccf9aea4cd1d49a',
    patterns: ['test/diagnostics-channel/*.test.js', 'test/http-methods/*.test.js'],
  },
  {
    name: 'Marked',
    repo: 'markedjs/marked',
    rev: '3ce271c1048aa788e3c7225f9e523c9932e7db89',
    patterns: ['test/unit/*.test.js'],
  },
  {
    name: 'Nano ID',
    repo: 'ai/nanoid',
    rev: '194748e3074ecf4252bde95afabf28141b83aade',
    patterns: ['test/*.test.js'],
  },
  {
    name: 'Pino',
    repo: 'pinojs/pino',
    rev: '1cb7c3aeab6883cfa5b7ecdfc1cff6ecd590da40',
    patterns: ['test/*.test.js'],
    nodeImportsOnly: true,
  },
];

const slots = 6;
const pairs = 8;
const bin = join(__dirname, '..', 'clot');
const limit = { encoding: 'utf8', maxBuffer: 32 << 20, timeout: 120000 };

// These workloads have zero skips and todos. Keep duplicate names, including
// the enclosing suites. Fail closed if TAP structure or outcomes change.
function signature(tap) {
  const totals = {};
  const stack = [];
  const names = [];
  for (const line of tap.split('\n')) {
    const total = /^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);
    if (total) totals[total[1]] = (totals[total[1]] ?? 0) + Number(total[2]);
    const subtest = /^( *)# Subtest: (.*)$/s.exec(line);
    if (subtest) {
      stack.length = subtest[1].length / 4;
      stack.push(subtest[2]);
      names.push(JSON.stringify(stack));
    }
  }
  assert.ok(totals.tests > 0);
  assert.equal(totals.pass, totals.tests);
  for (const field of ['fail', 'cancelled', 'skipped', 'todo']) assert.equal(totals[field], 0);
  assert.equal(names.length, totals.tests + totals.suites);
  return { totals, names: names.sort() };
}

function prepare(project, base, concurrency = slots, runner = bin) {
  const { name, repo, rev, patterns, nodeImportsOnly } = project;
  const cwd = join(base, repo.split('/')[1]);
  const options = { ...limit, cwd };
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], options).trim(), rev);
  assert.equal(execFileSync('git', ['status', '--porcelain'], options), '');
  const files = globSync(patterns, { cwd })
    .filter(
      (file) => !nodeImportsOnly || /['"]node:test['"]/.test(readFileSync(join(cwd, file), 'utf8'))
    )
    .sort();
  assert.ok(files.length);
  const includes = (nodeImportsOnly ? files : patterns).flatMap((p) => ['--include', p]);
  const plan = JSON.parse(execFileSync(runner, ['list', '--json', ...includes], options));
  assert.deepEqual(plan, { parallel: files, exclusive: [] });
  const commands = {
    node: [
      process.execPath,
      ['--test', '--test-reporter=tap', '--test-concurrency=' + concurrency, ...files],
    ],
    clot: [runner, ['--json', '-j', String(concurrency), ...includes]],
  };
  return { cwd, files, options, commands, includes };
}

function measure(project, base) {
  const { name, repo, rev } = project;
  const { files, options, commands } = prepare(project, base);
  const runs = [];
  let reference;
  for (let i = -1; i < pairs; i++) {
    const times = {};
    for (const runner of i % 2 === 0 ? ['node', 'clot'] : ['clot', 'node']) {
      const [exe, args] = commands[runner];
      const start = performance.now();
      const output = execFileSync(exe, args, options);
      times[runner] = Math.round((performance.now() - start) * 10) / 10;
      const report = runner === 'clot' ? JSON.parse(output) : null;
      if (report) {
        assert.equal(report.failed, 0);
        assert.equal(report.persistent_jobs, 0);
        assert.deepEqual(report.rows.map((r) => r.label).sort(), files);
      }
      const observed = signature(report ? report.rows.map((r) => r.stdout).join('\n') : output);
      if (report) assert.equal(report.tests, observed.totals.tests);
      reference ??= observed;
      assert.deepEqual(observed, reference);
    }
    console.error(name, i < 0 ? 'warmup' : i + 1, times);
    if (i >= 0) runs.push(times);
  }
  return { name, repo, rev, files: files.length, tests: reference.totals.tests, runs };
}

module.exports = { signature, prepare, projects, slots, bin };
if (require.main === module) {
  if (process.argv.length !== 3) throw Error('usage: node bench/upstream.cjs CHECKOUTS_DIRECTORY');
  const results = projects.map((project) => measure(project, process.argv[2]));
  console.log(JSON.stringify({ node: process.version, slots, results }, null, 2));
}
