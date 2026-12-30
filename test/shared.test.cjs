'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
const bin = join(__dirname, '..', 'clot');
const cli = ['--engine', 'shared', '--json', '-j', '1'];

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'clot-shared-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const options = { cwd, env, encoding: 'utf8', timeout: 15000 };
  return {
    write: (name, source) => writeFileSync(join(cwd, name), source),
    run: (...args) => spawnSync(bin, [...cli, ...args], options),
    options,
  };
}

test('shared lanes refresh CommonJS, ESM, globals and subscriptions between files', (t) => {
  const { write, run } = fixture(t);
  write('data.cjs', 'module.exports={n:0}');
  write('data.mjs', 'export const state={n:0}');
  write(
    'a.test.js',
    `
    const test=require('node:test');
    const dc=require('node:diagnostics_channel');
    test('setup',()=> {
      require('node:assert/strict').equal(++require('./data.cjs').n,1);
      globalThis.leaked = 1;
      process.env.CLOT_TEMP_FLAG = 'yes';
      dc.subscribe('events',()=>{throw Error('stale listener')});
    })`
  );
  write(
    'b.test.mjs',
    `
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import dc from 'node:diagnostics_channel';
    import {state} from './data.mjs';
    import other from './data.cjs';
    await Promise.resolve();
    test('check',()=>{
      assert.equal(globalThis.leaked,undefined);
      assert.equal(process.env.CLOT_TEMP_FLAG,undefined);
      assert.equal(dc.hasSubscribers('events'),false);
      assert.equal(++other.n,1);
      assert.equal(++state.n,1);
    })`
  );
  const result = run('--repeat', '3');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const rounds = result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(rounds.length, 3);
  for (const r of rounds) {
    assert.equal(r.tests, 2);
    assert.equal(r.persistent_jobs, 2);
    assert.equal(r.worker_slots, 1);
    assert.ok(r.rows.every((row) => row.lane === 'worker-0'));
  }
  const mixed = run('-j', '2', '--fresh', 'a.test');
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.deepEqual(
    JSON.parse(mixed.stdout)
      .rows.map((r) => r.lane)
      .sort(),
    ['fresh', 'worker-0']
  );
});

test(
  'changed watch tracks transitive imports and falls back for unknown changes',
  { timeout: 15000 },
  async (t) => {
    const { write, options } = fixture(t);
    write('data.mjs', 'export default 1');
    write('middle.mjs', "export {default} from './data.mjs'");
    write(
      'a.test.mjs',
      "import test from 'node:test'; import n from './middle.mjs'; test('value '+n,()=>{});"
    );
    write('b.test.cjs', "require('node:test')('other '+require('./b.cjs'),()=>{})");
    write('b.cjs', 'module.exports=1');
    write('settings.json', '{}');
    const child = spawn(bin, ['watch', ...cli, '--changed'], options);
    t.after(() => child.kill());
    let stderr = '';
    child.stderr.on('data', (s) => {
      stderr += s;
    });
    const results = [];
    for await (const line of createInterface({ input: child.stdout })) {
      const result = JSON.parse(line);
      results.push([result.jobs, result.partial, result.failed]);
      if (results.length === 1) write('data.mjs', 'export default 2');
      if (results.length === 2) {
        assert.match(result.rows[0].stdout, /value 2/);
        write('b.cjs', 'module.exports=3');
      }
      if (results.length === 3) {
        assert.match(result.rows[0].stdout, /other 3/);
        write('settings.json', '{"new":true}');
      }
      if (results.length === 4) write('a.test.mjs', "throw Error('failure')");
      if (results.length === 5)
        write('a.test.mjs', "import test from 'node:test'; test('fixed',()=>{})");
      if (results.length === 6) break;
    }
    assert.deepEqual(
      results,
      [
        [2, false, 0],
        [1, true, 0],
        [1, true, 0],
        [2, false, 0],
        [1, true, 1],
        [2, false, 0],
      ],
      stderr
    );
  }
);

test('reviewed partitions preserve cases, reject drift and revert on file edits', (t) => {
  const { write, run, options } = fixture(t);
  const source = `
    const {describe,test}=require('node:test');
    describe('suite',()=> {
      for(let i=0;i<4;i++)test('case ['+i+']',()=>{});
      if(process.env.EXTRA)test('new case',()=>{});
    });`;
  write('first.test.cjs', source);
  const baseline = run();
  assert.equal(baseline.status, 0, baseline.stderr);
  write('ref.json', baseline.stdout);
  const plan = spawnSync(
    process.execPath,
    [join(__dirname, '../native/split.cjs'), '.', 'ref.json', 'first.test.cjs=2::suite'],
    options
  );
  assert.equal(plan.status, 0, plan.stderr);
  write('split.json', plan.stdout);
  const args = ['--shards', 'split.json', '-j', '2'];
  const split = run(...args);
  assert.equal(split.status, 0, split.stderr + split.stdout);
  const report = JSON.parse(split.stdout);
  assert.equal(report.jobs, 2);
  assert.equal(report.tests, 4);
  assert.ok(report.rows.every((r) => r.tests > 0));
  const drift = spawnSync(bin, [...cli, ...args], { ...options, env: { ...env, EXTRA: '1' } });
  assert.equal(drift.status, 1);
  assert.match(drift.stdout, /Shard case mismatch/);
  write('outside.test.cjs', "require('node:test')('outside', () => {})");
  const allFresh = run('--shards', 'split.json', '--fresh', 'outside');
  assert.equal(allFresh.status, 0, allFresh.stderr);
  assert.equal(JSON.parse(allFresh.stdout).tests, 5);
  write('first.test.cjs', source + "\ntest('extra',()=>{})");
  const edited = JSON.parse(run('first.test', ...args).stdout);
  assert.equal(edited.jobs, 1);
  assert.equal(edited.tests, 5);
});
