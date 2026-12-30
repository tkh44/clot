const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createInterface } = require('node:readline');
const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
const bin = join(__dirname, '..', 'clot');
function fixture(t, engine) {
  const cwd = mkdtempSync(join(tmpdir(), 'clot-pool-'));
  const dir = join(cwd, 'test/unit');
  mkdirSync(dir, { recursive: true });
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const options = { env, cwd, encoding: 'utf8' };
  return {
    write: (name, text) => writeFileSync(join(dir, name), text),
    run: (...args) =>
      spawnSync(bin, ['--engine', engine, '--json', ...args], { ...options, timeout: 15000 }),
    watch: () => spawn(bin, ['watch', 'case.test', '--engine', engine, '--json'], options),
  };
}
const testFile = (suffix = '') => `
  const value = require('./data.js');
  const test = require('node:test');
  test('loads '+value+'${suffix}', async () => { await new Promise(r=>setTimeout(r,1)) });
  test('second', () => {});
`;
for (const engine of ['pool', 'embedded']) {
  test(engine + ' repeats real cases and propagates failures and empty selections', (t) => {
    const { run, write } = fixture(t, engine);
    write('data.js', 'module.exports = 1');
    write('case.test.cjs', testFile());
    const output = run('case.test', '--repeat', '3', '-t', 'loads');
    assert.equal(output.status, 0, output.stderr);
    const reports = output.stdout
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x));
    assert.deepEqual(
      reports.map((r) => [r.tests, r.round, r.persistent_jobs]),
      [
        [1, 1, 1],
        [1, 2, 1],
        [1, 3, 1],
      ]
    );
    assert.equal(run('case.test', '-t', 'nothing').status, 2);
    write('case.test.cjs', "require('node:test')('bad',()=>{throw Error('caught')})");
    const failure = run('case.test', '--repeat', '2');
    assert.equal(failure.status, 1);
    assert.match(JSON.parse(failure.stdout).rows[0].stdout, /caught/);
    write('case.test.cjs', "throw Error('load failure')");
    assert.equal(run('case.test').status, 1);
    write('case.test.cjs', 'process.exit(0)');
    assert.equal(run('case.test').status, 2);
    write('case.test.cjs', 'for(;;){}');
    const timeout = run('case.test', '--timeout-ms', '500');
    assert.equal(timeout.status, 2, timeout.stderr);
    assert.match(timeout.stderr, /Timed out/);
  });

  test(
    engine + ' reuses a test, reloads its dependencies and recovers after a failure',
    { timeout: 15000 },
    async (t) => {
      const { write, watch } = fixture(t, engine);
      write('data.js', 'module.exports = 1');
      write('case.test.cjs', testFile());
      const child = watch();
      t.after(() => child.kill());
      let log = '';
      child.stderr.on('data', (data) => {
        log += data;
      });
      const lines = createInterface({ input: child.stdout });
      const reports = [];
      try {
        for await (const line of lines) {
          const r = JSON.parse(line);
          reports.push([r.round, r.failed]);
          if (reports.length === 1) write('case.test.cjs', testFile(' edited'));
          if (reports.length === 2) {
            assert.match(r.rows[0].stdout, /loads 1 edited/);
            write('data.js', 'module.exports = 2');
          }
          if (reports.length === 3) {
            assert.match(r.rows[0].stdout, /loads 2 edited/);
            write('case.test.cjs', "require('node:test')('bad',()=>{throw Error('expected')})");
          }
          if (reports.length === 4) write('case.test.cjs', testFile());
          if (reports.length === 5) break;
        }
        assert.deepEqual(
          reports,
          [
            [1, 0],
            [2, 0],
            [1, 0],
            [2, 1],
            [1, 0],
          ],
          log
        );
      } finally {
        child.kill();
      }
    }
  );
}
