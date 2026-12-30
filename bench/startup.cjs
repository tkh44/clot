'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { cpus } = require('node:os');
const { join } = require('node:path');

const root = join(__dirname, '..');
const rounds = Number(process.env.ROUNDS ?? 12);
assert(Number.isInteger(rounds) && rounds > 0);
const result = { node: process.version, cpu: cpus()[0].model, rounds, workloads: {} };
const temp = mkdtempSync(join(root, '.clot-bench-startup-'));
const blob = join(temp, 'clot.blob');

function timed(exe, args, options = '') {
  const env = { ...process.env, NODE_OPTIONS: options };
  delete env.NODE_TEST_CONTEXT;
  const start = performance.now();
  const run = spawnSync(exe, args, { cwd: root, env, timeout: 30000, encoding: 'utf8' });
  const ms = Math.round((performance.now() - start) * 100) / 100;
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  return { ms, stdout: run.stdout };
}

function measure(name, count, slots, kind = 'tiny') {
  const dir = join(temp, name);
  mkdirSync(dir);
  const expected = [];
  for (let i = 0; i < count; i++) {
    const file = i + '.test.' + (kind === 'typed' ? 'ts' : 'mjs');
    const body =
      kind === 'catalog'
        ? `import {top} from '../../bench/catalog.cjs';
         const check = () => {
           for (let n=0;n<12;n++) {
             const hits = top(n%4,4);
             expect(hits.length).toBe(10);
             expect(hits.every((v,j)=>v.id%4===n%4 && (!j||hits[j-1].score>v.score))).toBe(true);
           }
         };`
        : `const check = () => expect(2+2${kind === 'typed' ? ' as number' : ''}).toBe(4);`;
    writeFileSync(
      join(dir, file),
      `import {test,expect} from 'clot';\n${body}\ntest('case-${i}',check);`
    );
    expected.push({
      file,
      passed: 1,
      failed: 0,
      skipped: 0,
      cases: [{ name: 'case-' + i, status: 'passed' }],
    });
  }
  expected.sort((a, b) => a.file.localeCompare(b.file));
  const baseline = slots ? ['--isolate', '-j', String(slots)] : [];
  const commands = {
    stock: { dir, flags: baseline },
    custom: { dir, flags: baseline, options: '--snapshot-blob="' + blob + '"' },
  };
  if (slots) {
    commands.disabled = { dir, flags: baseline, options: '--no-worker-snapshot' };
    commands.prewarm = { dir, flags: [...baseline, '--prewarm'] };
    commands.pool = { dir, flags: ['--pool', '-j', String(slots)] };
    commands.shared = { dir };
  }
  compare(name, slots, commands, expected);
}

// Same names and assertions, varying only how many workers are requested.
function groups() {
  const commands = {};
  const file = 'groups.test.mjs';
  for (const mode of ['shared', 'single', 'groups', 'individual']) {
    const dir = join(temp, 'cases-' + mode);
    mkdirSync(dir);
    commands[mode] = { dir };
    const register =
      mode === 'groups'
        ? `
      test.isolate.group('set'+i,()=>{
        for(let j=0;j<6;j++) test('case'+j,check);
      });`
        : `
      for(let j=0;j<6;j++){
        const register=${mode === 'individual' ? 'test.isolate' : mode === 'single' ? 'i===0 && j===0 ? test.isolate : test' : 'test'};
        register('set'+i+' > case'+j,check);
      }`;
    writeFileSync(
      join(dir, file),
      `import {test,expect} from 'clot';
      const check=()=>expect(2+2).toBe(4);
      for(let i=0;i<4;i++){${register}}`
    );
  }
  const cases = Array.from({ length: 24 }, (_, i) => ({
    name: 'set' + Math.floor(i / 6) + ' > case' + (i % 6),
    status: 'passed',
  }));
  compare('cases', 0, commands, [{ file, passed: 24, failed: 0, skipped: 0, cases }]);
}

function compare(name, slots, commands, expected) {
  const count = expected.length;
  const passed = expected.reduce((sum, row) => sum + row.passed, 0);
  const variants = Object.keys(commands);
  const samples = Object.fromEntries(variants.map((key) => [key, []]));
  for (let round = 0; round < rounds; round++) {
    for (const variant of variants) {
      const { dir, flags = [], options } = commands[variant];
      const trial = timed(join(root, 'clot'), ['fast', '--root', dir, '--json', ...flags], options);
      const report = JSON.parse(trial.stdout);
      report.rows.sort((a, b) => a.file.localeCompare(b.file));
      assert.deepEqual(report, {
        files: count,
        passed,
        failed: 0,
        skipped: 0,
        rows: expected,
      });
      samples[variant].push(trial.ms);
    }
    variants.push(variants.shift());
  }
  const medians = {};
  for (const [key, series] of Object.entries(samples)) {
    const v = series.toSorted((a, b) => a - b);
    medians[key] = Number(((v[(rounds - 1) >> 1] + v[rounds >> 1]) / 2).toFixed(2));
  }
  result.workloads[name] = { files: count, passed, slots, medians, samples };
  console.error(name, medians);
}

try {
  const build = timed(process.execPath, [
    '--snapshot-blob=' + blob,
    '--build-snapshot',
    join(__dirname, 'snapshot.cjs'),
  ]);
  result.snapshot = { bytes: statSync(blob).size, buildMs: build.ms };
  measure('single', 1, 0);
  groups();
  measure('isolated', 24, 6);
  measure('serial', 24, 1);
  measure('typescript', 24, 6, 'typed');
  measure('catalog', 24, 6, 'catalog');
  console.log(JSON.stringify(result, null, 2));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
