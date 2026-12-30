'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
} = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');
const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
const bin = join(__dirname, '..', 'clot');
const { load, flame } = require('../native/report.cjs');
function setup(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'clot profile '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dir = join(cwd, 'test/unit');
  mkdirSync(dir, { recursive: true });
  const write = (name, body) => writeFileSync(join(dir, name + '.test.cjs'), body);
  return {
    write,
    out: join(cwd, 'results', 'profile'),
    run: (...args) =>
      spawnSync(bin, ['--profile', 'results/profile', '--json', ...args], {
        cwd,
        env,
        encoding: 'utf8',
        timeout: 30000,
      }),
  };
}
for (const engine of ['fresh', 'pool', 'embedded', 'shared']) {
  test(engine + ' writes samples, private run data, nested spans and trace events', (t) => {
    const { write, out, run } = setup(t);
    write(
      'fixture',
      `
      const test=require('node:test');
      test('busy',()=>{
        console.log('sensitive-log');
        const start=Date.now();while(Date.now()-start < 40){}
      });`
    );
    const p = run('--engine', engine, 'fixture', '--repeat', '2', '--cpu', 'fixture');
    assert.equal(p.status, 0, p.stderr);
    const reports = p.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(reports.length, 2);
    const rounds = load(out);
    assert.deepEqual(
      rounds.map((r) => r.sequence),
      [1, 2]
    );
    const read = (file) => readFileSync(join(out, file), 'utf8');
    for (const r of rounds) {
      const j = r.rows[0];
      assert.ok(j.cpu.total > 0);
      assert.ok(j.offset_us + j.ms * 1000 <= r.ms * 1000 + 2000);
      assert.ok(existsSync(join(out, reports[r.sequence - 1].rows[0].cpu_file)));
      assert.doesNotMatch(read('round-' + r.sequence + '.json'), /sensitive-log/);
    }
    const spans = JSON.parse(read('otlp.json')).resourceSpans[0].scopeSpans[0].spans;
    assert.equal(spans.length, 4);
    for (const i of [0, 2]) {
      const root = spans[i],
        child = spans[i + 1];
      assert.match(root.traceId, /^[a-f0-9]{32}$/);
      assert.equal(root.traceId, child.traceId);
      assert.equal(child.parentSpanId, root.spanId);
      assert.ok(BigInt(child.startTimeUnixNano) >= BigInt(root.startTimeUnixNano));
      assert.ok(BigInt(child.endTimeUnixNano) <= BigInt(root.endTimeUnixNano));
      assert.equal(child.status.code, 1);
    }
    assert.equal(JSON.parse(read('trace.json')).traceEvents.filter((e) => e.ph === 'X').length, 2);
    assert.doesNotMatch(read('index.html'), /sensitive-log|\/\*CLOT_DATA\*\//);
    assert.equal(run('fixture').status, 2, 'cannot overwrite earlier run');
  });
}
test('fresh queue learns on rerun and keeps the exclusive check last', (t) => {
  const { write, out, run } = setup(t);
  const file = (ms) =>
    "require('node:test')('case', () => new Promise(r => setTimeout(r," + ms + ')))';
  write('a', file(1));
  write('z', file(300));
  write('timing', file(1));
  const p = run('--exclusive', 'timing', '-j', '1', '--repeat', '2');
  assert.equal(p.status, 0, p.stderr);
  const [a, b] = load(out);
  assert.match(a.rows[0].label, /a\.test/);
  assert.match(b.rows[0].label, /z\.test/);
  assert.equal(b.rows[2].lane, 'exclusive');
});
test('failed jobs retain their status in the report', (t) => {
  const { write, out, run } = setup(t);
  write('broken', "require('node:test')('fail',()=>{throw Error('private')})");
  const p = run('broken');
  assert.equal(p.status, 1);
  const spans = JSON.parse(readFileSync(join(out, 'otlp.json'))).resourceSpans[0].scopeSpans[0]
    .spans;
  assert.deepEqual(
    spans.map((s) => s.status.code),
    [2, 2]
  );
});
test('inclusive flame widths equal the sum of self samples in the subtree', () => {
  const nodes = [
    { id: 1, hitCount: 1, children: [2, 3] },
    { id: 2, hitCount: 3 },
    { id: 3, hitCount: 4 },
  ];
  const tree = flame({ nodes: nodes.map((n) => ({ ...n, callFrame: { functionName: 'hot' } })) });
  assert.equal(tree.total, 8);
  assert.deepEqual(
    tree.children.map((n) => n.total),
    [4, 3]
  );
});
