'use strict';
// Pass the directory of pinned checkouts and the directory of release builds.
const { execFileSync } = require('node:child_process');
const { globSync } = require('node:fs');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const { signature } = require('./upstream.cjs');
const groups = [
  [
    'Commander.js',
    'tj/commander.js',
    '6d7d1143f1a681dae2116f216cf255212a6208f8',
    ['tests/*.test.js', 'tests/*.test.cjs', 'tests/*.test.mjs'],
    ['.test.cjs'],
  ],
  [
    'fast-json-stringify',
    'fastify/fast-json-stringify',
    '8ad2b5f6f4ef8f6aa6c154b58936b15f573bd93f',
    ['test/**/*.test.js'],
    ['allof.test.js', 'anyof.test.js', 'date.test.js', 'if-then-else.test.js'],
  ],
  [
    'GraphQL.js',
    'graphql/graphql-js',
    'c26e00088bdc4d048566da6d7015e985d0817ffc',
    ['src/**/__tests__/**/*-test.ts'],
    [],
  ],
  [
    'markdown-it',
    'markdown-it/markdown-it',
    '17d8b39b7b48b9f462048a2ca10af7b5c985e411',
    ['test/cmspec/*.test.mjs', 'test/markdown-it/*.test.mjs'],
    ['pathological.test.mjs'],
  ],
];
const [base, builds] = process.argv.slice(2);
function run([name, repo, rev, patterns, fresh]) {
  const cwd = resolve(base, repo.split('/')[1]),
    opts = { cwd, encoding: 'utf8', maxBuffer: 60 << 20, timeout: 60000 };
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], opts).trim(), rev);
  assert.equal(execFileSync('git', ['status', '--porcelain'], opts), '');
  const files = globSync(patterns, { cwd }).sort(),
    ts = name === 'GraphQL.js';
  const includes = patterns.flatMap((p) => ['--include', p]);
  const commands = {
    node: [process.execPath, '--test', '--test-concurrency=6', '--test-reporter=tap', ...files],
  };
  for (const [runner, build] of Object.entries({ before: '759e6a9', after: '1cbddd5' })) {
    const bin = resolve(builds, build + (ts ? '-ts' : ''), 'clot');
    assert.deepEqual(JSON.parse(execFileSync(bin, ['list', '--json', ...includes], opts)), {
      parallel: files,
      exclusive: [],
    });
    commands[runner] = [
      bin,
      '--engine',
      'shared',
      '--json',
      '-j',
      '6',
      ...fresh.flatMap((p) => ['--fresh', p]),
      ...includes,
    ];
  }
  if (ts)
    commands.single = [
      process.execPath,
      '--experimental-strip-types',
      '--throw-deprecation',
      '--test',
      '--test-isolation=none',
      '--test-concurrency=1',
      '--test-reporter=tap',
      ...patterns,
    ];
  let expected;
  const runs = [];
  for (let i = 0; i < 4; i++) {
    const times = {};
    const order = Object.keys(commands);
    if (i % 2) order.reverse();
    for (const key of order) {
      const [exe, ...args] = commands[key],
        start = performance.now();
      let text = execFileSync(exe, args, opts);
      times[key] = Math.round((performance.now() - start) * 10) / 10;
      if (key === 'before' || key === 'after') {
        const report = JSON.parse(text);
        assert.equal(report.failed, 0);
        assert.deepEqual(report.rows.map((r) => r.label).sort(), files);
        text = report.rows.map((r) => r.stdout).join('\n');
      }
      const result = signature(text);
      expected ??= result;
      assert.deepEqual(result, expected);
    }
    console.error(name, i + 1, times);
    runs.push(times);
  }
  return {
    name,
    repo,
    rev,
    patterns,
    fresh,
    files: files.length,
    tests: expected.totals.tests,
    runs,
  };
}
console.log(JSON.stringify({ node: process.version, slots: 6, results: groups.map(run) }, null, 2));
