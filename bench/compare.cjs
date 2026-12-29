'use strict';
// Matched ESM workload, two test registration APIs and real filesystem edits.
// Pass the path to a local Vitest installation's node_modules directory.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { cases } = require('../native/split.cjs');
const bin = join(__dirname, '..', 'clot');
const modules = resolve(process.argv[2]);
const vitest = join(modules, 'vitest', 'vitest.mjs');
const version = require(join(modules, 'vitest', 'package.json')).version;
const root = mkdtempSync(join(tmpdir(), 'clot-compare-'));
const catalog = readFileSync(join(__dirname, 'catalog.cjs'), 'utf8').replace(
  'module.exports = { top };',
  'export { top };'
);
const options = { cwd: root, timeout: 60000, env: { ...process.env, CI: '', NO_COLOR: '1' } };
const elapsed = (now) => Math.round((performance.now() - now) * 10) / 10;
const files = Array.from({ length: 6 }, (_, i) => 'part-' + i + '.test.mjs');
const source = (value) => catalog + '\nexport const version=' + value + ';\n';
const entry = (runner, i, edit = 0) => `
  import {test} from '${runner === 'vitest' ? 'vitest' : 'node:test'}';
  import assert from 'node:assert/strict';
  import {top,version} from './catalog.mjs';
  for(let n=0;n<12;n++){
    test('file${i}-case'+n+'-dep'+version+'-edit${edit}',()=>{
      const group=n%${i + 2};
      const hits=top(group,${i + 2});
      assert.equal(hits.length,10);
      assert.ok(hits.every(row=>row.id%${i + 2}===group));
      assert.ok(hits.every((row,j)=>!j || hits[j-1].score>row.score));
    });
  }
`;
function reset(runner) {
  writeFileSync(join(root, 'catalog.mjs'), source(0));
  files.forEach((file, i) => writeFileSync(join(root, file), entry(runner, i)));
}
function verify(names, dep = 0, edit = 0) {
  const expected = [];
  for (let i = 0; i < (edit ? 1 : 6); i++)
    for (let n = 0; n < 12; n++) expected.push(`file${i}-case${n}-dep${dep}-edit${edit}`);
  assert.deepEqual(names.sort(), expected.sort());
}
const vitestArgs = ['--maxWorkers=6', '--pool=threads', '--reporter=./reporter.mjs'];
const clotArgs = ['--engine', 'shared', '-j', '6', '--json'];
function unpack(runner, text) {
  if (runner === 'node') return cases(text).map((t) => t.path[0]);
  if (runner === 'vitest') {
    const data = JSON.parse(
      text
        .split('\n')
        .find((l) => l.startsWith('RESULT '))
        .slice(7)
    );
    assert.ok(data.passed);
    return data.names;
  }
  const report = JSON.parse(text);
  assert.equal(report.failed, 0);
  return report.rows.flatMap((r) => cases(r.stdout).map((t) => t.path[0]));
}
function fresh(runner) {
  reset(runner);
  const [exe, ...args] =
    runner === 'clot'
      ? [bin, ...clotArgs]
      : runner === 'vitest'
        ? [process.execPath, vitest, 'run', ...vitestArgs]
        : [process.execPath, '--test', '--test-reporter=tap', '--test-concurrency=6', ...files];
  const start = performance.now();
  const output = execFileSync(exe, args, { ...options, encoding: 'utf8' });
  const ms = elapsed(start);
  verify(unpack(runner, output));
  return ms;
}
async function watch(runner) {
  reset(runner);
  const proc =
    runner === 'clot'
      ? spawn(bin, ['watch', '--changed', ...clotArgs], options)
      : spawn(process.execPath, [vitest, 'watch', ...vitestArgs], options);
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  proc.stderr.pipe(process.stderr);
  async function report(dep, edit) {
    for (;;) {
      const { done, value } = await lines.next();
      if (done) throw new Error(runner + ' watch exited early');
      if (!value.startsWith(runner === 'vitest' ? 'RESULT ' : '{')) continue;
      verify(unpack(runner, value), dep, edit);
      return;
    }
  }
  const full = [],
    single = [];
  try {
    await report(0, 0);
    for (let step = 1; step <= 8; step++) {
      const start = performance.now();
      writeFileSync(join(root, 'catalog.mjs'), source(step));
      await report(step, 0);
      full.push(elapsed(start));
    }
    for (let step = 1; step <= 8; step++) {
      const start = performance.now();
      writeFileSync(join(root, files[0]), entry(runner, 0, step));
      await report(8, step);
      single.push(elapsed(start));
    }
  } finally {
    if (proc.exitCode === null && !proc.signalCode) {
      const closed = once(proc, 'close');
      proc.kill();
      await closed;
    }
  }
  return { full, single };
}
async function main() {
  symlinkSync(modules, join(root, 'node_modules'));
  writeFileSync(
    join(root, 'reporter.mjs'),
    `
    export default class {
      onTestRunEnd(modules,errors){
        const tests=modules.flatMap(m=>[...m.children.allTests()]);
        console.log('RESULT '+JSON.stringify({
          names:tests.map(t=>t.name),passed:!errors.length && tests.every(t=>t.result().state==='passed')
        }));
      }
    }
  `
  );
  const order = ['node', 'clot', 'vitest'];
  const results = {
    node: process.version,
    vitest: version,
    fresh: { node: [], clot: [], vitest: [] },
    watch: {},
  };
  for (let trial = 0; trial < 6; trial++) {
    for (const runner of order) results.fresh[runner].push(fresh(runner));
    order.push(order.shift());
  }
  for (const runner of ['clot', 'vitest']) results.watch[runner] = await watch(runner);
  console.log(JSON.stringify(results, null, 2));
}
main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => rmSync(root, { recursive: true, force: true }));
