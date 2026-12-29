'use strict';
// End-to-end paired runs, complete warm repeats and real file-write latency.
// Usage: node bench/targets.cjs PARENT_OF_PINNED_CHECKOUTS [--wide | --whole]
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const {
  cpSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  appendFileSync,
  existsSync,
  symlinkSync,
} = require('node:fs');
const { join, resolve, basename } = require('node:path');
const { tmpdir } = require('node:os');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { prepare, projects, slots: defaultSlots, bin } = require('./upstream.cjs');
const { cases } = require('../native/split.cjs');

const mode = process.argv[3];
const slots = mode === '--wide' ? 14 : defaultSlots;

// These are opt-in independence boundaries, not runner defaults. Keep all
// tests writing the same manual page together in their original suite.
const splits = {
  fastify: [],
  marked: ['test/unit/bin.test.js=4::bin/marked'],
  nanoid: [
    'test/index.test.js=2',
    'test/bin.test.js=2::CLI',
    'test/non-secure.test.js=2::non secure',
  ],
  pino: ['test/basic.test.js=4', 'test/exit.test.js=2', 'test/syncfalse.test.js=2'],
};
if (mode === '--wide') {
  splits.nanoid = [
    'test/index.test.js=6::node::browser',
    'test/bin.test.js=5::CLI',
    'test/non-secure.test.js=3::non secure',
  ];
}
const elapsed = (start) => Math.round((performance.now() - start) * 10) / 10;
const paths = (tap) =>
  cases(tap)
    .map((t) => JSON.stringify(t.path))
    .sort();
const key = (row) => row.label.replace(/ · \d+\/\d+$/, '');

async function edits(tmp, ctx, expected) {
  // Write only to a disposable copy. Every file receives a distinct edit.
  const cwd = join(tmp, 'copy');
  cpSync(ctx.cwd, cwd, {
    recursive: true,
    filter: (path) => !['node_modules', '.git'].includes(basename(path)),
  });
  if (existsSync(join(ctx.cwd, 'node_modules')))
    symlinkSync(join(ctx.cwd, 'node_modules'), join(cwd, 'node_modules'));
  const child = spawn(bin, ['watch', '--engine', 'shared', '--changed', ...ctx.commands.clot[1]], {
    cwd,
    timeout: 120000,
  });
  let log = '';
  child.stderr.on('data', (buf) => {
    log += buf;
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function read() {
    const { done, value } = await lines.next();
    assert.ok(!done, log);
    const result = JSON.parse(value);
    assert.equal(result.failed, 0);
    return result;
  }
  const samples = [];
  try {
    const initial = await read();
    assert.equal(initial.jobs, ctx.files.length);
    for (const row of initial.rows) assert.deepEqual(paths(row.stdout), expected.get(row.label));
    for (const file of ctx.files) {
      const start = performance.now();
      appendFileSync(join(cwd, file), '\n// watch benchmark\n');
      const report = await read();
      const ms = elapsed(start);
      assert.equal(report.partial, true);
      assert.deepEqual(report.rows.map(key), [file]);
      assert.deepEqual(paths(report.rows[0].stdout), expected.get(file));
      samples.push({ file, ms });
    }
  } finally {
    if (child.exitCode === null && !child.signalCode) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
  }
  return samples;
}

async function measure(project, base, tmp) {
  const ctx = prepare(project, base, slots);
  const { cwd, files, commands, options } = ctx;
  const { name, rev, repo } = project;
  const specs = mode === '--whole' ? [] : splits[basename(cwd)];
  const [node, nodeArgs] = commands.node;
  const args = [...commands.clot[1], '--engine', 'shared'];
  const start = performance.now();
  const baseline = execFileSync(bin, commands.clot[1], options);
  const expected = new Map(JSON.parse(baseline).rows.map((row) => [row.label, paths(row.stdout)]));
  const reference = [...expected.values()].flat().sort();
  assert.deepEqual([...expected.keys()].sort(), files);
  if (specs.length) {
    const report = join(tmp, 'reference.json'),
      plan = join(tmp, 'shards.json');
    writeFileSync(report, baseline);
    writeFileSync(
      plan,
      execFileSync(node, [join(__dirname, '../native/split.cjs'), cwd, report, ...specs], options)
    );
    args.push('--shards', plan);
  }
  const preparationMs = elapsed(start);
  function check(report) {
    assert.equal(report.failed, 0);
    assert.equal(report.tests, reference.length);
    assert.equal(report.persistent_jobs, report.jobs);
    assert.deepEqual([...new Set(report.rows.map(key))].sort(), files);
    for (const file of files) {
      const observed = report.rows
        .filter((r) => key(r) === file)
        .flatMap((r) => paths(r.stdout))
        .sort();
      assert.deepEqual(observed, expected.get(file));
    }
  }
  const runs = [];
  for (let i = 0; i < 6; i++) {
    const times = {};
    for (const runner of i % 2 === 0 ? ['node', 'clot'] : ['clot', 'node']) {
      const now = performance.now();
      const out =
        runner === 'node'
          ? execFileSync(node, nodeArgs, options)
          : execFileSync(bin, args, options);
      times[runner] = elapsed(now);
      if (runner === 'node') assert.deepEqual(paths(out), reference);
      else check(JSON.parse(out));
    }
    console.error(name, i + 1, times);
    runs.push(times);
  }
  const rounds = execFileSync(bin, [...args, '--repeat', '9'], options)
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.equal(rounds.length, 9);
  rounds.forEach(check);
  const warm = rounds.slice(1).map((r) => r.ms);
  console.error(name, 'warm', warm);
  const changes = mode ? [] : await edits(tmp, ctx, expected);
  console.error(name, 'edits', changes.length);
  return {
    name,
    repo,
    rev,
    files: files.length,
    tests: reference.length,
    specs,
    preparationMs,
    runs,
    warm,
    changes,
  };
}

async function main() {
  if (
    !process.argv[2] ||
    process.argv.length > 4 ||
    ![undefined, '--wide', '--whole'].includes(mode)
  )
    throw Error('Expected a directory of prepared projects and optionally --wide or --whole');
  const results = [];
  for (const project of projects) {
    const tmp = mkdtempSync(join(tmpdir(), 'clot-targets-'));
    try {
      results.push(await measure(project, resolve(process.argv[2]), tmp));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  console.log(JSON.stringify({ node: process.version, slots, results }, null, 2));
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
