'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
const rootDir = join(__dirname, '..');
const bin = join(rootDir, 'clot');
const splitScript = join(rootDir, 'native', 'split.cjs');
const benchScript = join(rootDir, 'bench', 'run.cjs');
const { load } = require('../native/report.cjs');

function makeFixture(t, prefix = 'clot-hardening-') {
  const cwd = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const options = { cwd, env, encoding: 'utf8', timeout: 20000 };
  return {
    cwd,
    options,
    write: (rel, content) => {
      const full = join(cwd, rel);
      const dir = join(full, '..');
      mkdirSync(dir, { recursive: true });
      writeFileSync(full, content);
    },
    run: (...args) => spawnSync(bin, args, options),
  };
}

function findChildHostPids(parentPid) {
  const pids = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rparen = stat.lastIndexOf(')');
      if (rparen < 0) continue;
      const fields = stat.slice(rparen + 2).split(' ');
      const ppid = Number(fields[1]);
      if (ppid !== parentPid) continue;
      const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (cmdline.includes('host.cjs')) pids.push(pid);
    } catch {
      // Process may have exited between readdir and readFile.
    }
  }
  return pids;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

async function waitFor(predicate, timeoutMs = 5000, stepMs = 20) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return predicate();
}

// 1. Framed IPC / fd 1 immunity across pool, shared, and embedded
for (const engine of ['pool', 'shared', 'embedded']) {
  test(`${engine} survives raw fd 1 writes and inherited child stdout without corrupting IPC`, (t) => {
    const { write, run } = makeFixture(t, `clot-fd1-${engine}-`);
    write(
      'fd1.test.cjs',
      `
      const { test } = require('node:test');
      const fs = require('node:fs');
      const { execFileSync } = require('node:child_process');
      test('raw writeSync to fd 1 without newline', () => {
        fs.writeSync(1, 'raw-no-newline');
        fs.writeSync(1, Buffer.from([0xff, 0xfe, 0x00, 0x7b, 0x7d]));
      });
      test('inherited child stdout on fd 1', () => {
        execFileSync(process.execPath, ['-e', "process.stdout.write('child-fd1')"], {
          stdio: 'inherit',
        });
      });
      `
    );
    const jsonRes = run('--engine', engine, '--json', '-j', '1');
    assert.equal(jsonRes.status, 0, jsonRes.stderr + jsonRes.stdout);
    const report = JSON.parse(jsonRes.stdout);
    assert.equal(report.failed, 0);
    assert.equal(report.tests, 2);

    const termRes = run('--engine', engine, '-j', '1');
    assert.equal(termRes.status, 0, termRes.stderr + termRes.stdout);
  });
}

// 2. Node 26 RegExp & quote-in-path .cpuprofile sanitization across all 4 engines
for (const engine of ['fresh', 'pool', 'shared', 'embedded']) {
  test(`${engine} sanitizes RegExp frames and quotes-in-path in --profile --cpu '*'`, (t) => {
    const { cwd, write, run } = makeFixture(t, `clot-prof-${engine}-`);
    write(
      'quote"case.test.cjs',
      `
      const { test } = require('node:test');
      const re = /^\\s*(import|export)\\b/;
      test('hot regexp with quote in filename', () => {
        const start = Date.now();
        let hits = 0;
        while (Date.now() - start < 60) {
          for (let i = 0; i < 200; i++) {
            if (re.test('  import foo from "bar"')) hits++;
            if (re.test('  export const x = 1')) hits++;
          }
        }
        if (hits === 0) throw Error('unreachable');
      });
      `
    );
    const out = join(cwd, 'prof-out');
    const res = run('--engine', engine, '--profile', out, '--cpu', '*', '-j', '1');
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const trace = JSON.parse(readFileSync(join(out, 'trace.json'), 'utf8'));
    assert.ok(Array.isArray(trace.traceEvents) && trace.traceEvents.length > 0);
    const otlp = JSON.parse(readFileSync(join(out, 'otlp.json'), 'utf8'));
    assert.ok(otlp.resourceSpans[0].scopeSpans[0].spans.length >= 2);
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    assert.doesNotMatch(html, /\/\*CLOT_DATA\*\//);
    const rounds = load(out);
    assert.equal(rounds.length, 1);
    assert.ok(rounds[0].rows[0].cpu.total > 0);
  });
}

// 3. embedded ~Slot() fast shutdown (sibling crash & leaked ref'd timer in beforeExit)
test('embedded tears down rapidly when a sibling crashes while peer is busy', (t) => {
  const { write, run } = makeFixture(t, 'clot-embed-crash-');
  write(
    'a_crash.test.cjs',
    `
    const { test } = require('node:test');
    test('crash', () => { process.exit(1); });
    `
  );
  write(
    'b_busy.test.cjs',
    `
    const { test } = require('node:test');
    test('busy', () => new Promise((r) => setTimeout(r, 4000)));
    `
  );
  const started = Date.now();
  const res = run('--engine', 'embedded', '-j', '2', '--json');
  const elapsed = Date.now() - started;
  assert.equal(res.status, 2, res.stderr + res.stdout);
  assert.ok(elapsed < 1000, `expected embedded crash teardown < 1000ms, got ${elapsed}ms`);
});

test('embedded tears down rapidly when a test leaks a refd timer on beforeExit', (t) => {
  const { write, run } = makeFixture(t, 'clot-embed-timer-');
  write(
    'timer.test.cjs',
    `
    const { test } = require('node:test');
    test('leaks beforeExit timer', () => {
      process.once('beforeExit', () => {
        setTimeout(() => {}, 4000);
      });
    });
    `
  );
  const started = Date.now();
  const res = run('--engine', 'embedded', '-j', '1', '--json');
  const elapsed = Date.now() - started;
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.ok(elapsed < 1000, `expected embedded beforeExit teardown < 1000ms, got ${elapsed}ms`);
});

// 4. shared isolation tests
test('shared does not let process.exitCode = 1 poison a subsequent passing test on the same lane', (t) => {
  const { write, run } = makeFixture(t, 'clot-shared-exitcode-');
  write(
    'a.test.cjs',
    `
    const { test } = require('node:test');
    test('sets exitCode', () => { process.exitCode = 1; });
    `
  );
  write(
    'b.test.cjs',
    `
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    test('clean peer', () => { assert.equal(process.exitCode, undefined); });
    `
  );
  const res = run('--engine', 'shared', '--json', '-j', '1');
  assert.equal(res.status, 1, res.stderr + res.stdout);
  const report = JSON.parse(res.stdout);
  assert.equal(report.failed, 1);
  assert.equal(report.tests, 2);
  const rowA = report.rows.find((r) => r.label === 'a.test.cjs');
  const rowB = report.rows.find((r) => r.label === 'b.test.cjs');
  assert.equal(rowA.passed, false);
  assert.equal(rowB.passed, true);
  assert.equal(rowA.lane, rowB.lane);
});

test('shared isolates Node 26 require(esm) across files on the same lane', (t) => {
  const { write, run } = makeFixture(t, 'clot-shared-reqesm-');
  write('dep.mjs', 'export const box = { count: 0 };');
  write(
    'a.test.cjs',
    `
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { box } = require('./dep.mjs');
    test('mutates esm dep', () => { assert.equal(++box.count, 1); });
    `
  );
  write(
    'b.test.cjs',
    `
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { box } = require('./dep.mjs');
    test('sees fresh esm dep', () => { assert.equal(++box.count, 1); });
    `
  );
  const res = run('--engine', 'shared', '--json', '-j', '1', '--repeat', '2');
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const rounds = res.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(rounds.length, 2);
  for (const r of rounds) {
    assert.equal(r.failed, 0);
    assert.equal(r.tests, 2);
  }
});

test(
  'watch --engine shared --changed reloads edited require(esm) dependency immediately',
  { timeout: 15000 },
  async (t) => {
    const { write, options } = makeFixture(t, 'clot-shared-watch-esm-');
    write('dep.mjs', 'export const version = 1;');
    write(
      'a.test.cjs',
      `
      const { test } = require('node:test');
      const { version } = require('./dep.mjs');
      test('version ' + version, () => {});
      `
    );
    write('b.test.cjs', "require('node:test')('unrelated', () => {});");
    const child = spawn(
      bin,
      ['watch', '--engine', 'shared', '--changed', '--json', '-j', '1'],
      options
    );
    t.after(() => child.kill());
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    const rounds = [];
    for await (const line of createInterface({ input: child.stdout })) {
      const r = JSON.parse(line);
      rounds.push(r);
      if (rounds.length === 1) {
        assert.equal(r.failed, 0, stderr);
        assert.match(r.rows.find((row) => row.label === 'a.test.cjs').stdout, /version 1/);
        write('dep.mjs', 'export const version = 2;');
      }
      if (rounds.length === 2) {
        assert.equal(r.failed, 0, stderr);
        assert.equal(r.partial, true);
        assert.equal(r.jobs, 1);
        assert.equal(r.rows[0].label, 'a.test.cjs');
        assert.match(r.rows[0].stdout, /version 2/);
        break;
      }
    }
    assert.equal(rounds.length, 2, stderr);
  }
);

test('shared unwinds module.registerHooks() registered by earlier test on the same lane', (t) => {
  const { write, run } = makeFixture(t, 'clot-shared-hooks-');
  write('val.cjs', 'module.exports = "real";');
  write(
    'a.test.cjs',
    `
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const mod = require('node:module');
    test('registers hook', () => {
      mod.registerHooks({
        load(url, context, next) {
          if (url.endsWith('/val.cjs')) {
            return { format: 'commonjs', source: 'module.exports = "hooked";', shortCircuit: true };
          }
          return next(url, context);
        },
      });
      assert.equal(require('./val.cjs'), 'hooked');
    });
    `
  );
  write(
    'b.test.cjs',
    `
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    test('hook is unwound', () => {
      assert.equal(require('./val.cjs'), 'real');
    });
    `
  );
  const res = run('--engine', 'shared', '--json', '-j', '1');
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const report = JSON.parse(res.stdout);
  assert.equal(report.failed, 0);
  assert.equal(report.tests, 2);
});

for (const crashKind of ['exit', 'async-uncaught']) {
  test(`shared isolates worker ${crashKind} crash so queued peers pass and JSON stays valid`, (t) => {
    const { write, run } = makeFixture(t, `clot-shared-${crashKind}-`);
    const crashBody =
      crashKind === 'exit'
        ? `require('node:test')('crashes', () => { process.exit(1); });`
        : `
          const { test } = require('node:test');
          test('async uncaught', async () => {
            setTimeout(() => { throw new Error('async-boom'); }, 5);
            await new Promise((r) => setTimeout(r, 80));
          });
        `;
    write('a_crash.test.cjs', crashBody);
    write('b_peer.test.cjs', "require('node:test')('peer ok', () => {});");
    write('c_peer.test.cjs', "require('node:test')('peer two ok', () => {});");
    const res = run('--engine', 'shared', '--json', '-j', '1');
    assert.equal(res.status, 1, res.stderr + res.stdout);
    const report = JSON.parse(res.stdout);
    assert.equal(report.failed, 1);
    const crashed = report.rows.find((r) => r.label === 'a_crash.test.cjs');
    const peerB = report.rows.find((r) => r.label === 'b_peer.test.cjs');
    const peerC = report.rows.find((r) => r.label === 'c_peer.test.cjs');
    assert.ok(crashed && !crashed.passed, 'failing file must be named and marked failed');
    assert.ok(peerB && peerB.passed, 'queued peer b must pass');
    assert.ok(peerC && peerC.passed, 'queued peer c must pass');
  });
}

// 5. split.cjs fixes: escaping (\\, \n, \#) and rejecting non-suite / test+describe collisions
test('split.cjs unescapes \\\\, \\n, \\# in test names and runs sharded suite cleanly', (t) => {
  const { write, run, options } = makeFixture(t, 'clot-split-escape-');
  write(
    'special.test.cjs',
    `
    const { describe, test } = require('node:test');
    describe('suite #1', () => {
      test('has \\\\ slash', () => {});
      test('has # hash', () => {});
      test('has\\nnewline', () => {});
      test('plain case', () => {});
    });
    `
  );
  const baseline = run('--engine', 'shared', '--json', '-j', '1');
  assert.equal(baseline.status, 0, baseline.stderr + baseline.stdout);
  write('ref.json', baseline.stdout);
  const plan = spawnSync(
    process.execPath,
    [splitScript, '.', 'ref.json', 'special.test.cjs=2::suite #1'],
    options
  );
  assert.equal(plan.status, 0, plan.stderr);
  write('split.json', plan.stdout);
  const sharded = run('--engine', 'shared', '--shards', 'split.json', '--json', '-j', '2');
  assert.equal(sharded.status, 0, sharded.stderr + sharded.stdout);
  const report = JSON.parse(sharded.stdout);
  assert.equal(report.failed, 0);
  assert.equal(report.jobs, 2);
  assert.equal(report.tests, 4);
});

test('split.cjs rejects ::NON_SUITE (t.test) and test+describe name collisions at plan time', (t) => {
  const { write, run, options } = makeFixture(t, 'clot-split-reject-');
  write(
    'subtest.test.cjs',
    `
    const { test } = require('node:test');
    test('outer', async (t) => {
      await t.test('inner 1', () => {});
      await t.test('inner 2', () => {});
    });
    `
  );
  write(
    'collision.test.cjs',
    `
    const { describe, test } = require('node:test');
    test('dup', () => {});
    describe('dup', () => {
      test('child 1', () => {});
      test('child 2', () => {});
    });
    test('other', () => {});
    `
  );
  const baseline = run('--engine', 'shared', '--json', '-j', '1');
  assert.equal(baseline.status, 0, baseline.stderr + baseline.stdout);
  write('ref.json', baseline.stdout);

  const nonSuite = spawnSync(
    process.execPath,
    [splitScript, '.', 'ref.json', 'subtest.test.cjs=2::outer'],
    options
  );
  assert.notEqual(nonSuite.status, 0);
  assert.match(nonSuite.stderr, /Cannot split non-suite "outer"/);

  const collisionUnsplit = spawnSync(
    process.execPath,
    [splitScript, '.', 'ref.json', 'collision.test.cjs=2'],
    options
  );
  assert.notEqual(collisionUnsplit.status, 0);
  assert.match(collisionUnsplit.stderr, /Ambiguous test\/suite name "dup"/);

  const collisionSplit = spawnSync(
    process.execPath,
    [splitScript, '.', 'ref.json', 'collision.test.cjs=2::dup'],
    options
  );
  assert.notEqual(collisionSplit.status, 0);
  assert.match(collisionSplit.stderr, /Ambiguous split target "dup"/);
});

// 6. Timeouts, SIGTERM orphan cleanup, and CLI polish
test('fresh --timeout-ms 500 terminates a 3s hanging job with exit 2 and Timed out', (t) => {
  const { write, run } = makeFixture(t, 'clot-fresh-timeout-');
  write(
    'hang.test.cjs',
    "require('node:test')('hang', () => new Promise((r) => setTimeout(r, 3000)));"
  );
  const started = Date.now();
  const res = run('--engine', 'fresh', '--timeout-ms', '500');
  const elapsed = Date.now() - started;
  assert.equal(res.status, 2, res.stderr + res.stdout);
  assert.match(res.stderr, /Timed out/);
  assert.ok(elapsed < 2000, `expected fresh timeout < 2000ms, got ${elapsed}ms`);
});

for (const engine of ['pool', 'shared', 'embedded']) {
  test(`SIGTERM mid-round leaves 0 surviving host.cjs orphans in ${engine} mode`, async (t) => {
    const { write, options } = makeFixture(t, `clot-sigterm-${engine}-`);
    write(
      'slow.test.cjs',
      "require('node:test')('slow', () => new Promise((r) => setTimeout(r, 5000)));"
    );
    const child = spawn(bin, ['--engine', engine, '-j', '1'], options);
    t.after(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
    });
    const hostPids = await waitFor(() => {
      const pids = findChildHostPids(child.pid);
      return pids.length > 0 ? pids : null;
    }, 5000);
    assert.ok(hostPids && hostPids.length > 0, `expected host.cjs child for ${engine}`);
    // Give the round a brief moment to be in flight inside the worker.
    await new Promise((r) => setTimeout(r, 120));
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    const allDead = await waitFor(() => hostPids.every((pid) => !isAlive(pid)), 2000);
    assert.equal(allDead, true, `surviving host.cjs orphan PIDs for ${engine}: ${hostPids}`);
  });
}

test('clot -t -h runs regex -h instead of printing help, while -h prints help', (t) => {
  const { write, run } = makeFixture(t, 'clot-flag-h-');
  write(
    'flags.test.cjs',
    `
    const { test } = require('node:test');
    test('flag-h case', () => {});
    test('other case', () => {});
    `
  );
  const matched = run('node', '-t', '-h', '--json');
  assert.equal(matched.status, 0, matched.stderr + matched.stdout);
  const report = JSON.parse(matched.stdout);
  assert.equal(report.tests, 1);
  assert.equal(report.failed, 0);

  const help = run('-h');
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Run and profile node:test suites/);
});

for (const engine of ['fresh', 'pool', 'shared', 'embedded']) {
  test(`empty test file passes cleanly in ${engine} mode (JSON and terminal)`, (t) => {
    const { write, run } = makeFixture(t, `clot-empty-${engine}-`);
    write('empty.test.cjs', '');
    const jsonRes = run('--engine', engine, '--json', '-j', '1');
    assert.equal(jsonRes.status, 0, jsonRes.stderr + jsonRes.stdout);
    const report = JSON.parse(jsonRes.stdout);
    assert.equal(report.failed, 0);
    assert.equal(report.empty, false);

    const termRes = run('--engine', engine, '-j', '1');
    assert.equal(termRes.status, 0, termRes.stderr + termRes.stdout);
  });
}

test('--profile with empty selection exits 2 and removes the unused profile directory', (t) => {
  const { cwd, write, run } = makeFixture(t, 'clot-prof-empty-');
  write('ok.test.cjs', "require('node:test')('ok', () => {});");
  const newDir = join(cwd, 'unused-profile');
  const res = run('no-such-file', '--profile', newDir);
  assert.equal(res.status, 2, res.stderr + res.stdout);
  assert.equal(existsSync(newDir), false, 'unused profile dir should be cleaned up');

  // Pre-existing directory must be rejected with exit 2 and preserved.
  const existingDir = join(cwd, 'existing-profile');
  mkdirSync(existingDir);
  writeFileSync(join(existingDir, 'keep.txt'), 'keep');
  const existsRes = run('ok.test', '--profile', existingDir);
  assert.equal(existsRes.status, 2);
  assert.equal(existsSync(join(existingDir, 'keep.txt')), true);
});

test('bench/run.cjs --profile <existing> exits 2 cleanly and preserves existing dir', (t) => {
  const { cwd } = makeFixture(t, 'clot-bench-existing-');
  const existingDir = join(cwd, 'already-there');
  mkdirSync(existingDir);
  writeFileSync(join(existingDir, 'sentinel.txt'), 'ok');
  const res = spawnSync(process.execPath, [benchScript, '--profile', existingDir], {
    cwd: rootDir,
    env,
    encoding: 'utf8',
    timeout: 20000,
  });
  assert.equal(res.status, 2, res.stderr + res.stdout);
  assert.doesNotMatch(res.stderr, /Error: Command failed/);
  assert.equal(existsSync(join(existingDir, 'sentinel.txt')), true);
});

test('shared flushes a result larger than the stdout pipe before accepting another round', (t) => {
  const { write, run } = makeFixture(t, 'clot-large-frame-');
  write(
    'large.test.cjs',
    `
    require('node:test')('large output', () => {
      process.stderr.write('x'.repeat(300000) + ' end');
    });
  `
  );
  const res = run('--engine', 'shared', '--json', '--repeat', '2', '--timeout-ms', '3000');
  assert.equal(res.status, 0, res.stderr);
  const reports = res.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(reports.length, 2);
  for (const report of reports) {
    assert.equal(report.rows[0].stderr, 'x'.repeat(300000) + ' end');
  }
});
