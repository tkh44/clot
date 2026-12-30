const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
// Run the CLI as it would run in a terminal, without the parent runner’s binary IPC reporter.
const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
const bin = join(__dirname, '..', 'clot');
const pass = "require('node:test')('first case', () => {});\n";
const fail = "require('node:test')('broken', () => { throw Error('sentinel') });\n";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'clot test '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'test/unit');
  mkdirSync(dir, { recursive: true });
  return {
    write: (file, text) => writeFileSync(join(dir, file), text),
    run: (...args) => spawnSync(bin, args, { env, cwd: root, encoding: 'utf8', timeout: 10000 }),
    root,
  };
}

test('JSON, focused runs, empty matches and failure status', (t) => {
  const { write, run } = fixture(t);
  write('a.test.cjs', pass + fail);
  write('b.test.cjs', pass);
  const result = run('node', '--json');
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.failed, 1);
  assert.equal(report.tests, 3);
  assert.match(run('node', 'a.test').stderr, /sentinel/);
  assert.equal(run('node', 'a.test', '-t', '^first case').status, 0);
  assert.equal(run('node', 'a.test', '-t', 'missing').status, 2);
  assert.equal(run('no-such-file').status, 2);
  assert.equal(run('-j', '0').status, 2);
  write('b.test.cjs', 'process.exit(0)');
  assert.equal(run('node', 'b.test').status, 1);
});

test('recursive discovery and related paths across packages', (t) => {
  const { root, write, run } = fixture(t);
  write('a.test.cjs', "require('../../src/wrapper.js');" + pass);
  write('b.spec.js', pass);
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/parser.cjs'), 'module.exports = 1');
  writeFileSync(join(root, 'src/wrapper.js'), "require('./parser.cjs')");
  writeFileSync(
    join(root, 'smoke.test.mjs'),
    "import test from 'node:test'; test('smoke', () => {})"
  );
  for (const dir of ['node_modules', 'coverage', '.cache', 'build', 'dist', 'profiles']) {
    mkdirSync(join(root, dir));
    writeFileSync(join(root, dir, 'bad.test.cjs'), fail);
  }
  symlinkSync(root, join(root, 'loop'));
  const plan = run('list', '--first', 'b.spec', '--exclusive', 'smoke');
  assert.equal(plan.status, 0, plan.stderr);
  assert.deepEqual(plan.stdout.trim().split('\n'), [
    'test/unit/b.spec.js',
    'test/unit/a.test.cjs',
    'smoke.test.mjs (exclusive)',
  ]);
  assert.equal(run('list', '--related', 'src/parser.cjs').stdout.trim(), 'test/unit/a.test.cjs');
  assert.equal(run('list', 'test/unit/b').stdout.trim(), 'test/unit/b.spec.js');
  const result = run('--json', '--engine', 'pool', '-j', '4', '--exclusive', 'smoke');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.tests, 3);
  assert.equal(report.persistent_jobs, 1);
  assert.deepEqual(report.rows.map((r) => r.lane).sort(), ['exclusive', 'fresh', 'worker-0']);
  assert.equal(
    JSON.parse(run('--json', '--engine', 'pool', '--fresh', 'a.test').stdout).persistent_jobs,
    0
  );
});

test('watch re-runs a focused test after a write', { timeout: 10000 }, async (t) => {
  const { root, write } = fixture(t);
  write('a.test.cjs', pass);
  const child = spawn(bin, ['watch', 'a.test'], { env, cwd: root });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    let output = '',
      changed = false;
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error('early exit ' + code + output)));
    child.stderr.on('data', (chunk) => {
      output += chunk;
      if (!changed && output.includes('Watching')) {
        changed = true;
        write('a.test.cjs', fail);
      }
      if (output.includes('sentinel')) resolve();
    });
  });
});

test('project rules select custom names, preserve exclusions and reject typos', (t) => {
  const { root, write, run } = fixture(t);
  const config = (rules) => writeFileSync(join(root, 'clot.json'), JSON.stringify(rules));
  write('check-a.cjs', pass);
  write('check-b.cjs', pass);
  write('check-slow.cjs', fail);
  write('other.spec.cjs', pass);
  config({
    include: ['test/**/check-*.cjs'],
    exclude: ['**/*slow*'],
    exclusive: ['check-b'],
    fresh: ['check-a'],
  });
  const list = run('list');
  assert.equal(list.status, 0, list.stderr);
  assert.deepEqual(list.stdout.trim().split('\n'), [
    'test/unit/check-a.cjs',
    'test/unit/check-b.cjs (exclusive)',
  ]);
  assert.deepEqual(JSON.parse(run('list', '--json').stdout), {
    parallel: ['test/unit/check-a.cjs'],
    exclusive: ['test/unit/check-b.cjs'],
  });
  const result = run('--engine', 'pool', '--json', '-j', '4');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.tests, 2);
  assert.equal(report.persistent_jobs, 0);
  assert.equal(run('list', '--include', '**/*.spec.cjs').stdout.trim(), 'test/unit/other.spec.cjs');
  assert.equal(
    run('list', '--include', '**/*.cjs', '--exclude', '**/check-*').stdout.trim(),
    'test/unit/other.spec.cjs'
  );
  config({ exclude: ['**/check-*'] });
  assert.equal(run('list').stdout.trim(), 'test/unit/other.spec.cjs');
  for (const bad of [{ inlcude: ['**/*'] }, { include: 2 }, { exclude: [''] }]) {
    config(bad);
    const error = run('list');
    assert.equal(error.status, 2);
    assert.match(error.stderr, /clot\.json/);
  }
});

test('watch discovers new files and reloads rules', { timeout: 10000 }, async (t) => {
  const { root, write } = fixture(t);
  write('a.test.cjs', pass);
  const child = spawn(bin, ['watch', '--json', '--engine', 'pool', '-j', '2'], { env, cwd: root });
  t.after(() => child.kill());
  const lines = require('node:readline').createInterface({ input: child.stdout });
  const counts = [];
  for await (const line of lines) {
    const result = JSON.parse(line);
    counts.push([result.jobs, result.tests, result.persistent_jobs]);
    if (counts.length === 1) write('new.spec.cjs', pass);
    if (counts.length === 2)
      writeFileSync(join(root, 'clot.json'), '{"exclude":["**/*.spec.cjs"]}');
    if (counts.length === 3) break;
  }
  assert.deepEqual(counts, [
    [1, 1, 1],
    [2, 2, 2],
    [1, 1, 1],
  ]);
});

test('forked helpers run as ordinary scripts without inherited test flags', (t) => {
  const { write, run } = fixture(t);
  write('helper.cjs', "process.stdout.write('plain output')");
  write(
    'fork.test.cjs',
    `
    const { test } = require('node:test');
    const { fork } = require('node:child_process');
    const { once } = require('node:events');
    const assert = require('node:assert/strict');
    test('forks', async () => {
      const child = fork(require.resolve('./helper.cjs'), { silent: true });
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      const [code] = await once(child, 'close');
      assert.equal(code, 0);
      assert.equal(output, 'plain output');
    });
    test('filtered', () => assert.fail());
  `
  );
  const result = run('run', 'fork.test', '-t', '^forks$', '--json');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).tests, 1);
});

test('bare clot, filters and the legacy fast alias use the same Clot API', (t) => {
  const { write, run } = fixture(t);
  write('port.test.mjs', "import {test} from 'clot'; test('listens',()=>{});");
  write('math.test.cjs', "require('clot').test('adds',()=>{});");
  const bare = run();
  assert.equal(bare.status, 0, bare.stderr);
  assert.match(bare.stderr, /2 passed/);
  const focused = run('port', '--json');
  assert.equal(focused.status, 0, focused.stderr);
  assert.deepEqual(
    JSON.parse(focused.stdout).rows.map((row) => row.file),
    ['test/unit/port.test.mjs']
  );
  assert.equal(run('fast', 'port', '--json').stdout, focused.stdout);
  assert.equal(run('--reuse', '--engine', 'shared').status, 2);
  assert.equal(run('node', '--reuse').status, 2);
  assert.equal(run('--engine', 'shared', '--session').status, 2);
});
