'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'clot fast '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.CLOT_MAP;
  function run(...args) {
    const result = spawnSync(join(__dirname, '../clot'), ['fast', '--root', root, ...args], {
      encoding: 'utf8',
      env,
      timeout: 15000,
    });
    assert.ifError(result.error);
    return result;
  }
  function report(status, ...args) {
    const r = run('--json', ...args);
    assert.equal(r.status, status, r.stderr);
    return JSON.parse(r.stdout);
  }
  return { write: (file, source) => writeFileSync(join(root, file), source), run, report };
}

test('one-process API, discovery, promises, filtering and machine-readable output', (t) => {
  const { write, report, run } = fixture(t);
  write(
    'a #1.test.mjs',
    `
 import {test,expect} from 'clot';
 console.log('arbitrary stdout');
 test('NaN',()=>expect(NaN).toBe(NaN));
 test('zero',()=>expect(-0).not.toBe(0));
 test('throws',()=>expect(()=>{throw Error('sample')}).toThrow(/sample/));
 test.skip('later',()=>{throw Error('must not run')});
 `
  );
  write(
    'b.spec.cjs',
    `
 const {test,expect}=require('clot');
 test('async',async()=>expect(await Promise.resolve({answer:42})).toEqual({answer:42}));
 `
  );
  const result = report(0);
  assert.equal(result.files, 2);
  assert.equal(result.passed, 4);
  assert.equal(result.skipped, 1);
  assert.deepEqual(
    result.rows.flatMap((row) => row.cases.map((c) => c.name)),
    ['NaN', 'zero', 'throws', 'later', 'async']
  );
  assert.equal(report(0, '-t', '^async$').passed, 1);
  assert.equal(report(0, 'a #1').passed, 3);
  assert.equal(run('-t', 'missing').status, 2);
  assert.equal(run('missing').status, 2);
  assert.match(run('--verbose').stderr, /arbitrary stdout/);
  assert.equal(run('-t', '[').status, 1);
});

test('Oxc transforms TypeScript tests and imports in both modes', (t) => {
  const { write, report } = fixture(t);
  write('source.ts', 'export enum Color { Blue=3 }');
  write(
    'a.test.mts',
    `import {test,expect} from 'clot'; import {Color} from './source.ts'; test('enum',()=>expect(Color.Blue).toBe(3));`
  );
  write(
    'b.spec.cts',
    `const {test,expect} = require('clot'); const value:number=5;test('typed',()=>expect(value).toBe(5));`
  );
  write(
    'c.test.ts',
    `import {test,expect} from 'clot';test('type',()=>expect(1 as number).toBe(1));`
  );
  assert.equal(report(0, '--list').parallel.length, 3);
  assert.equal(report(0).passed, 3);
  assert.equal(report(0, '--isolate').passed, 3);
  write('bad.test.ts', 'const a: = 1;');
  assert.match(report(1, 'bad.test').rows[0].error, /SyntaxError/);
});

test('fresh workers isolate module state, globals and environment even with one slot', (t) => {
  const { write, report } = fixture(t);
  write('config.mjs', 'export const map = process.env.CLOT_MAP;');
  for (const name of ['a', 'b'])
    write(
      name + '.test.mjs',
      `
 import {test,expect} from 'clot';
 test('map',async()=>{
   expect(globalThis.visited).toBe(undefined);
   expect(process.env.CLOT_MAP).toBe(undefined);
   globalThis.visited=true;
   process.env.CLOT_MAP='${name}';
   expect((await import('./config.mjs')).map).toBe('${name}');
 });
 `
    );
  assert.equal(report(1).failed, 1);
  assert.equal(report(0, '--isolate', '-j', '1').passed, 2);
  assert.equal(report(0, '--fresh', 'b.test').passed, 2);
  write('clot.json', JSON.stringify({ exclusive: ['b.test'] }));
  assert.equal(report(0).passed, 2);
});

test('sync and async assertion failures retain names without dropping subsequent tests', (t) => {
  const { write, report } = fixture(t);
  write(
    'cases.test.js',
    `
 const {test,expect}=require('clot');
 test('sync',()=>expect(1).toBe(2));
 test('async',async()=>{throw Error('expected rejection')});
 test('still ran',()=>expect([1]).not.toEqual([2]));
 `
  );
  for (const flags of [[], ['--isolate']]) {
    const r = report(1, ...flags);
    assert.equal(r.failed, 2);
    assert.equal(r.passed, 1);
    assert.deepEqual(
      r.rows[0].errors.map((e) => e.name),
      ['sync', 'async']
    );
    assert.match(r.rows[0].errors[1].error, /expected rejection/);
  }
});

test('empty files, incomplete runs, worker messages and late failures cannot produce a pass', (t) => {
  const { write, run } = fixture(t);
  for (const source of [
    '',
    "throw Error('load failed')",
    "require('clot').test('unfinished',()=>new Promise(()=>{}))",
    "require('clot').test('late',()=>{setImmediate(()=>{throw Error('late')})})",
    "require('node:worker_threads').parentPort?.postMessage({passed:1}); process.exit(0)",
    "require('clot').test('bad', done=>done())",
  ]) {
    write('bad.test.cjs', source);
    for (const flags of [[], ['--isolate']]) assert.equal(run(...flags).status, 1, source);
  }
  write('bad.test.cjs', "require('clot').test('loop',()=>{while(true){}})");
  assert.equal(run('--timeout-ms', '250', '--isolate').status, 2);
});
