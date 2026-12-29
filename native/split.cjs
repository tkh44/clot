'use strict';
// Prepare only explicitly reviewed files. Suite boundaries are preserved
// unless the caller also opts in to splitting a named suite's children.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function cases(tap) {
  const stack = [],
    tests = [];
  let elapsed;
  for (const line of tap.split('\n')) {
    const start = /^( *)# Subtest: (.+)$/.exec(line);
    if (start) {
      stack.length = start[1].length / 4;
      stack.push(start[2].replaceAll('\\#', '#'));
    }
    const time = /^ +duration_ms: ([\d.]+)$/.exec(line);
    if (time) elapsed = Number(time[1]);
    const leaf = /^( +)type: 'test'$/.exec(line);
    if (leaf) {
      const path = stack.slice(0, (leaf[1].length - 2) / 4 + 1);
      tests.push({ path, ms: elapsed });
    }
  }
  if (
    !tests.length ||
    tests.length !== Number(tap.match(/^# tests (\d+)$/m)?.[1]) ||
    !/^# todo 0$/m.test(tap) ||
    !/^# skipped 0$/m.test(tap) ||
    tests.some((t) => !Number.isFinite(t.ms))
  )
    throw Error('Expected completed TAP with no skipped or pending tests');
  return tests;
}

function fingerprint(tests) {
  return digest(JSON.stringify(tests.map((t) => JSON.stringify(t.path)).sort()));
}

function partition(tap, count, suites) {
  if (!Number.isInteger(count) || count < 2 || count > 32) throw Error('Expected 2–32 shards');
  const units = new Map();
  for (const test of cases(tap)) {
    let name = test.path[0];
    for (const part of test.path.slice(1)) {
      if (!suites.includes(name)) break;
      name += ' ' + part;
    }
    if (!units.has(name)) units.set(name, { name, tests: [], ms: 0 });
    const unit = units.get(name);
    unit.tests.push(test);
    unit.ms += test.ms;
  }
  if (units.size < count)
    throw Error('Too few independent groups. Check the supplied suite names.');
  const bins = Array.from({ length: count }, () => ({ names: [], tests: [], ms: 0 }));
  for (const unit of [...units.values()].sort((a, b) => b.ms - a.ms)) {
    const bin = bins.reduce((a, b) => (a.ms <= b.ms ? a : b));
    bin.names.push(unit.name);
    bin.tests.push(...unit.tests);
    bin.ms += Math.max(0.01, unit.ms);
  }
  // The last shard runs the complement. Unexpected new cases cannot be
  // silently excluded by a list of positive filters.
  return bins.map((bin, i) => ({
    names: i === count - 1 ? bins.slice(0, -1).flatMap((b) => b.names) : bin.names,
    skip: i === count - 1,
    expected: fingerprint(bin.tests),
    ms: Math.ceil(bin.ms),
  }));
}

if (require.main === module) {
  const [root, report, ...specs] = process.argv.slice(2);
  if (!specs.length)
    throw Error('Usage: node native/split.cjs ROOT REPORT FILE=COUNT[::SUITE] ...');
  const run = JSON.parse(readFileSync(report, 'utf8'));
  if (run.failed || run.empty) throw Error('A successful full reference round is required');
  const plan = specs.map((spec) => {
    const [arg, ...suites] = spec.split('::');
    const file = arg.slice(0, arg.lastIndexOf('='));
    const count = Number(arg.slice(arg.lastIndexOf('=') + 1));
    const row = run.rows.find((r) => r.label === file);
    if (!row?.passed) throw Error('Missing reference for ' + file);
    return {
      file,
      sha: digest(readFileSync(join(root, file))),
      groups: partition(row.stdout, count, suites),
    };
  });
  console.log(JSON.stringify(plan, null, 2));
}
module.exports = { cases, fingerprint };
