'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const bin = join(__dirname, '..', 'clot');
const root = mkdtempSync(join(tmpdir(), 'clot-bench-'));
const engines = ['fresh', 'pool'];
if (existsSync(join(__dirname, '..', 'native', 'embed.node'))) engines.push('embedded');
const files = ['books', 'games', 'music', 'tools', 'office', 'garden'];
const rounds = 11;

function generate() {
  copyFileSync(join(__dirname, 'catalog.cjs'), join(root, 'catalog.cjs'));
  for (const [index, name] of files.entries()) {
    const source = `
      const { test } = require('node:test');
      const assert = require('node:assert/strict');
      const { top } = require('./catalog.cjs');
      const groups = ${index + 2};
      for (let i = 0; i < 12; i++) {
        test('${name} query ' + i, () => {
          const group = i % groups;
          const hits = top(group, groups);
          assert.equal(hits.length, 10);
          assert.ok(hits.every(row => row.id % groups === group));
          assert.ok(hits.every((row, j) => !j || hits[j-1].score > row.score));
        });
      }
    `;
    writeFileSync(join(root, name + '.test.cjs'), source);
  }
}

function benchmark(order = engines, series = false) {
  const samples = {};
  let expected;
  for (const engine of order) {
    const args = [
      '--root',
      root,
      '--engine',
      engine,
      '-j',
      String(files.length),
      '--repeat',
      String(rounds),
      '--json',
    ];
    const result = execFileSync(bin, args, {
      encoding: 'utf8',
      maxBuffer: 8 << 20,
      timeout: 120000,
    });
    const reports = result.trim().split('\n').map(JSON.parse);
    assert.equal(reports.length, rounds);
    for (const report of reports) {
      assert.equal(report.failed, 0);
      assert.equal(report.skipped, 0);
      assert.equal(report.jobs, files.length);
      assert.equal(report.persistent_jobs, engine === 'fresh' ? 0 : files.length);
      const names = report.rows
        .flatMap((row) => Array.from(row.stdout.matchAll(/^ok \d+ - (.+)$/gm), (m) => m[1]))
        .sort();
      assert.equal(names.length, files.length * 12);
      assert.equal(names.length, report.tests);
      expected ??= names;
      assert.deepEqual(names, expected);
    }
    samples[engine] = reports.map((r) => r.ms);
    if (series) continue;
    const times = reports
      .slice(1)
      .map((r) => r.ms)
      .sort((a, b) => a - b);
    const mid = times.length / 2;
    console.log(engine, {
      firstMs: reports[0].ms,
      medianMs: (times[mid - 1] + times[mid]) / 2,
      minMs: times[0],
      maxMs: times.at(-1),
      cases: expected.length,
    });
  }
  return samples;
}

try {
  generate();
  if (process.argv[2] === '--profile' && process.argv.length === 4) {
    try {
      execFileSync(
        bin,
        [
          '--root',
          root,
          '--engine',
          'pool',
          '-j',
          '6',
          '--repeat',
          '2',
          '--profile',
          process.argv[3],
          '--cpu',
          '*',
        ],
        { stdio: 'inherit' }
      );
    } catch (error) {
      if (typeof error?.status !== 'number') console.error(error?.message || String(error));
      process.exitCode = error?.status ?? 1;
    }
  } else if (process.argv[2] === '--series' && process.argv.length === 3) {
    // Rotate the first engine to distribute startup and load effects.
    const runs = [];
    for (let i = 0; i < 9; i++) {
      runs.push(benchmark(engines, true));
      engines.push(engines.shift());
    }
    console.log(JSON.stringify({ node: process.version, slots: files.length, runs }, null, 2));
  } else if (process.argv.length === 2) {
    benchmark();
  } else {
    throw Error('usage: node bench/run.cjs [--profile NEW_DIRECTORY | --series]');
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
