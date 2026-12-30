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
  function invoke(input, ...args) {
    const result = spawnSync(join(__dirname, '../clot'), ['fast', '--root', root, ...args], {
      input,
      encoding: 'utf8',
      env,
      timeout: 15000,
    });
    assert.ifError(result.error);
    return result;
  }
  const run = (...args) => invoke(undefined, ...args);
  function report(status, ...args) {
    const r = run('--json', ...args);
    assert.equal(r.status, status, r.stderr);
    return JSON.parse(r.stdout);
  }
  return { write: (file, source) => writeFileSync(join(root, file), source), run, report, invoke };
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

test('standbys wait for worker exit before importing, even after a late failure', (t) => {
  const { write, report, run } = fixture(t);
  assert.equal(run('--prewarm').status, 2);
  for (const name of ['a', 'b', 'c', 'last']) {
    write(
      name + '.test.mjs',
      `
      import {test,expect} from 'clot';
      import {mkdirSync,rmdirSync} from 'node:fs';
      import {threadId} from 'node:worker_threads';
      mkdirSync('busy');
      test('${name}',()=>{
        expect(globalThis.previous).toBe(undefined);
        globalThis.previous=threadId;
        setTimeout(()=>{
          rmdirSync('busy');
          if ('${name}'==='b') throw Error('late failure');
        },30);
      });
    `
    );
  }
  const args = ['--isolate', '-j', '1', '--exclusive', 'last'];
  const cold = report(1, ...args);
  const warm = report(1, ...args, '--prewarm');
  assert.equal(warm.passed, 3);
  assert.equal(warm.failed, 1);
  assert.deepEqual(
    warm.rows.map((row) => row.file),
    cold.rows.map((row) => row.file)
  );
  assert.match(warm.rows.find((row) => row.file === 'b.test.mjs').error, /late failure/);
  assert.equal(warm.rows.at(-1).file, 'last.test.mjs');
});

test('prewarming preserves case names, order and results across multiple waves', (t) => {
  const { write, report } = fixture(t);
  for (let i = 0; i < 13; i++)
    write(
      i + '.test.cjs',
      `
   const {test,expect}=require('clot');
   test('skip filter',()=>{throw Error('filtered')});
   test.skip('keep skipped');
   test('keep ${i}',async()=>{
     await new Promise(resolve=>setTimeout(resolve,${(i % 3) * 4}));
     expect(process.env.TOUCHED_BY_CLOT).toBe(undefined);
     process.env.TOUCHED_BY_CLOT='yes';
   });
  `
    );
  const args = ['--isolate', '-j', '3', '-t', '^keep'];
  const cold = report(0, ...args);
  assert.equal(cold.passed, 13);
  assert.deepEqual(report(0, '--prewarm', ...args), cold);
});

test('isolated cases and groups reload closures, share only group state and keep report order', (t) => {
  const { write, report } = fixture(t);
  write('counter.ts', 'export const counter={value:0};');
  write(
    'mix.test.ts',
    `
    import {test,expect} from 'clot';
    import {counter} from './counter.ts';
    import {threadId} from 'node:worker_threads';
    test('before',()=>{counter.value=10; process.env.CLOT_MAP='parent'});
    test.isolate('alone',()=>{
      expect(threadId > 0).toBe(true);
      expect(counter.value).toBe(0);
      expect(process.env.CLOT_MAP).toBe(undefined);
      counter.value=5;
    });
    test.isolate.group('cache',()=>{
      let id:number;
      test('open',async()=>{
        expect(counter.value).toBe(0);
        id=threadId;
        counter.value=await Promise.resolve(1);
      });
      test.skip('pending');
      test('read',()=>{expect(counter.value).toBe(1);expect(threadId).toBe(id)});
    });
    test('after',()=>expect(counter.value).toBe(10));
  `
  );
  const r = report(0);
  assert.equal(r.passed, 5);
  assert.equal(r.skipped, 1);
  assert.deepEqual(
    r.rows[0].cases.map((c) => c.name),
    ['before', 'alone', 'cache > open', 'cache > pending', 'cache > read', 'after']
  );
  for (const mode of ['--pool', '--isolate']) assert.deepEqual(report(0, mode), r);
  assert.equal(report(0, '-t', '^cache >').passed, 2);
  assert.equal(report(0, '-t', 'pending').skipped, 1);
});

test('isolation runs only matched callbacks once, even with duplicate names', (t) => {
  const { write, report } = fixture(t);
  write(
    'names.test.cjs',
    `
    const {test}=require('clot');
    const mark=name=>require('node:fs').writeFileSync(name,'',{flag:'wx'});
    test('other',()=>{throw Error('filtered')});
    test.isolate('same',()=>mark('one'));
    test.isolate('same',()=>mark('two'));
    test.isolate.group('db',()=>{
      test('other',()=>{throw Error('filtered')});
      test('same',()=>mark('three'));
    });
  `
  );
  assert.equal(report(0, '-t', 'same$').passed, 3);
});

test('isolated errors fail the right case and leave later tests runnable', (t) => {
  const { write, report } = fixture(t);
  write(
    'errors.test.cjs',
    `
    const {test}=require('clot');
    test.isolate('late',()=>setImmediate(()=>{throw Error('late')}));
    test.isolate('exit',()=>process.exit(0));
    test.isolate('unfinished',()=>new Promise(()=>{}));
    test.isolate.group('db',()=>{
      test('broken',async()=>{throw Error('oops')});
      test('okay',()=>{});
    });
    test('end',()=>{});
  `
  );
  const r = report(1);
  assert.equal(r.passed, 2);
  assert.deepEqual(
    r.rows[0].errors.map((e) => e.name),
    ['late', 'exit', 'unfinished', 'db > broken']
  );
  assert.match(r.rows[0].errors[0].error, /late/);
});

test('changing declarations, async groups, empty groups and nesting fail explicitly', (t) => {
  const { write, report } = fixture(t);
  for (const source of [
    "test.isolate(require('node:worker_threads').isMainThread?'a':'b',()=>{})",
    "test.isolate.group('empty',()=>{})",
    "test.isolate.group('async',async()=>test('x',()=>{}))",
    "test.isolate.group('outer',()=>test.isolate('inner',()=>{}))",
  ]) {
    write('bad.test.cjs', "const {test}=require('clot');" + source);
    assert.equal(report(1).failed, 1);
  }
});

test('pool reuses at most one worker per slot and keeps fresh files separate', (t) => {
  const { write, report, run } = fixture(t);
  for (let i = 0; i < 15; i++)
    write(
      'part' + i + '.test.cjs',
      `
    const {test}=require('clot');
    const {threadId}=require('node:worker_threads');
    process.env.CLOT_MAP='pooled';
    test('thread '+threadId,()=>require('node:fs').writeFileSync('part'+${i},'',{flag:'wx'}));
  `
    );
  write(
    'fresh.test.cjs',
    `
    const {test,expect}=require('clot');
    const {threadId}=require('node:worker_threads');
    test('thread '+threadId,()=>expect(process.env.CLOT_MAP).toBe(undefined));
  `
  );
  assert.equal(run('--pool', '--isolate').status, 2);
  const r = report(0, '--pool', '-j', '3', '--fresh', 'fresh.test');
  assert.equal(r.passed, 16);
  const names = r.rows.map((row) => row.cases[0].name);
  assert.equal(new Set(names.slice(1)).size, 3);
  assert.ok(!names.slice(1).includes(names[0]));
  assert.ok(!names.includes('thread 0'));
});

test('incomplete pool batches and late exceptions never pass', (t) => {
  const { write, report } = fixture(t);
  write('a.test.cjs', "require('clot').test('ok',()=>{})");
  for (const fn of [
    'process.exit(0)',
    'new Promise(()=>{})',
    "setImmediate(()=>{throw Error('late')})",
  ]) {
    write('b.test.cjs', "require('clot').test('stop',()=>" + fn + ')');
    const r = report(1, '--pool', '-j', '1');
    assert.equal(r.files, 2);
    assert.ok(r.failed > 0);
  }
});

test('a ready session rediscovers files, reloads imports and recovers from a failed test', (t) => {
  const { write, invoke } = fixture(t);
  write('value.mjs', 'export default 1;');
  write(
    'one.test.mjs',
    `
   import {test,expect} from 'clot';
   import value from './value.mjs';
   import {writeFileSync} from 'node:fs';
   console.log('extra output');
   test('state',()=>{
     expect(globalThis.previous).toBe(undefined);
     globalThis.previous=true;
     writeFileSync('value.mjs','export default 2;');
     writeFileSync('two.test.cjs',"require('clot').test('added',()=>{})");
     expect(value).toBe(2);
   });
 `
  );
  const r = invoke('run\n\nq\n', '--session', '--json');
  assert.equal(r.status, 0, r.stderr);
  const [ready, first, again, second, end] = r.stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual([ready, again, end], [{ ready: true }, { ready: true }, { ready: true }]);
  assert.equal(first.files, 1);
  assert.equal(first.failed, 1);
  assert.deepEqual(
    second.rows.map((row) => row.file),
    ['one.test.mjs', 'two.test.cjs']
  );
  assert.equal(second.passed, 2);
  assert.equal(second.failed, 0);
});

test('sessions wait for exit and reject incomplete reports and timeouts', (t) => {
  const { write, invoke } = fixture(t);
  const run = (...flags) => invoke('run\nq\n', '--session', '--json', ...flags);
  for (const body of [
    'process.exit(0)',
    'setImmediate(()=>{throw Error("late")})',
    'new Promise(()=>{})',
  ]) {
    write('bad.test.cjs', "require('clot').test('oops',()=>" + body + ')');
    const r = run();
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout.trim(), '{"ready":true}');
  }
  write('bad.test.cjs', "require('clot').test('loop',()=>{while(true){}})");
  assert.equal(run('--timeout-ms', '250').status, 2);
  write('bad.test.cjs', "require('clot').test('fail',()=>{throw Error('no')})");
  assert.equal(run().status, 1);
  assert.equal(run('--list').status, 2);
  assert.equal(run('--verbose').status, 2);
  assert.equal(invoke('q\n', '--session').status, 0);
});

test('native reuse reloads local ESM and CommonJS, resets state and rediscovers files', (t) => {
  const { write, invoke } = fixture(t);
  write('value.mjs', 'export default 1;');
  write('other.cjs', 'module.exports = 1;');
  write(
    'a.test.mjs',
    `
   import {test,expect} from 'clot';
   import value from './value.mjs';
   import other from './other.cjs';
   import {writeFileSync} from 'node:fs';
   import {threadId} from 'node:worker_threads';
   test('state '+process.pid+' '+threadId,()=>{
     expect(globalThis.previous).toBe(undefined);
     expect(process.env.CLOT_MAP).toBe(undefined);
     globalThis.previous=true;
     process.env.CLOT_MAP='changed';
     writeFileSync('value.mjs','export default 2;');
     writeFileSync('other.cjs','module.exports = 3;');
     writeFileSync('b.test.cjs',"require('clot').test('new',()=>{})");
     expect([value,other]).toEqual([2,3]);
   });
 `
  );
  const r = invoke('run\nrun\nq\n', '--session', '--reuse', '--json');
  assert.equal(r.status, 0, r.stderr);
  const [, a, , b] = r.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(a.failed, 1);
  assert.equal(b.passed, 2);
  assert.equal(a.rows[0].cases[0].name, b.rows[0].cases[0].name);
  assert.equal(b.rows[1].cases[0].name, 'new');
});

test('native sessions preserve order, filters, isolation and mixed plans across recycling', (t) => {
  const { write, invoke } = fixture(t);
  for (let i = 0; i < 5; i++)
    write(
      i + '.test.cjs',
      `
   const {test}=require('clot');
   const {threadId}=require('node:worker_threads');
   test('id '+process.pid+' '+threadId,()=>{});
   test('filtered',()=>{ throw Error('unexpected') });
 `
    );
  const r = invoke(
    'run\n'.repeat(129) + 'q\n',
    '--session',
    '--reuse',
    '-j',
    '2',
    '-t',
    '^id',
    '--json'
  );
  assert.equal(r.status, 0, r.stderr);
  const rounds = r.stdout
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((line) => !line.ready);
  assert.equal(rounds.length, 129);
  for (const round of rounds) {
    assert.equal(round.passed, 5);
    assert.deepEqual(
      round.rows.map((row) => row.file),
      [0, 1, 2, 3, 4].map((n) => n + '.test.cjs')
    );
    assert.equal(new Set(round.rows.map((row) => row.cases[0].name)).size, 2);
  }
  assert.deepEqual(rounds[0], rounds[127]);
  assert.notEqual(rounds[0].rows[0].cases[0].name, rounds[128].rows[0].cases[0].name);
  write(
    'typed.test.ts',
    "import {test} from 'clot';const name:string='id typed';test(name,()=>{});"
  );
  write('solo.test.mjs', "import {test} from 'clot';test('id solo',()=>{});");
  write('group.test.mjs', "import {test} from 'clot';test.isolate('id isolated',()=>{});");
  const mixed = invoke(
    'run\nq\n',
    '--session',
    '--reuse',
    '--json',
    '-t',
    '^id',
    '--fresh',
    '1.test',
    '--exclusive',
    'solo'
  );
  assert.equal(mixed.status, 0, mixed.stderr);
  const report = JSON.parse(mixed.stdout.split('\n')[1]);
  assert.equal(report.passed, 8);
  assert.equal(report.rows.at(-1).file, 'solo.test.mjs');
});

test('native sessions fail closed on unfinished or late work and reject process exit hooks', (t) => {
  const { write, invoke } = fixture(t);
  const run = (...flags) => invoke('run\nq\n', '--session', '--reuse', '--json', ...flags);
  for (const body of [
    'process.exit(0)',
    'new Promise(()=>{})',
    'setImmediate(()=>{throw Error("late")})',
    'process.exitCode=1',
  ]) {
    write('bad.test.cjs', "require('clot').test('oops',()=>" + body + ')');
    const r = run();
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout.trim(), '{"ready":true}');
  }
  for (const event of ['exit', 'beforeExit']) {
    write('bad.test.cjs', `require('clot').test('hook',()=>process.once('${event}',()=>{}))`);
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--fresh/);
    assert.equal(run('--fresh', 'bad').status, 0);
  }
  write('bad.test.cjs', "require('clot').test('hang',()=>{while(true){}})");
  assert.equal(run('--timeout-ms', '350').status, 2);
});

test('a low RSS growth threshold replaces the host after delivering the report', (t) => {
  const { write, invoke } = fixture(t);
  write(
    'memory.test.mjs',
    `
    import {test} from 'clot';
    const bytes = Buffer.alloc(16 * 1024 * 1024, 1);
    test(String(process.pid), () => { if (!bytes[0]) throw Error('fixture'); });
  `
  );
  const result = invoke('run\nrun\nq\n', '--session', '--reuse', '--recycle-mib', '1', '--json');
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    lines.map((line) => line.ready ?? line.passed),
    [true, 1, true, 1, true]
  );
  assert.notEqual(lines[1].rows[0].cases[0].name, lines[3].rows[0].cases[0].name);
});
