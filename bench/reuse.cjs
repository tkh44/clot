'use strict';
// Same edit for every runner. Change the names of the first file's cases so
// checking the report also proves that the edit actually reached the runner.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { root, bin, env, workloads, catalog, prepare, median } = require('./fast.cjs');
const bun = join(__dirname, 'runners/node_modules/@oven/bun-linux-x64/bin/bun');
const baseline = process.argv[2];
assert(baseline, 'Usage: node bench/reuse.cjs --current | PATH_TO_PREVIOUS_CLOT');
const current = baseline === '--current';
const rounds = Number(process.env.ROUNDS ?? 162);
assert(Number.isInteger(rounds) && rounds > 0 && rounds < 10000);
const output = {
  node: process.version,
  bun: require('./runners/package.json').dependencies['@oven/bun-linux-x64'],
  rounds,
  workloads: {},
};
const elapsed = (start) => Math.round((performance.now() - start) * 1000) / 1000;

function check(cases, files, tag) {
  const expected = Array.from(
    { length: files * 12 },
    (_, i) => (i < 12 ? tag : 'file' + Math.floor(i / 12)) + '-case' + (i % 12)
  );
  assert.deepEqual(cases.sort(), expected.sort());
}

async function openRunner(key, dir, files) {
  const watch = key === 'watch';
  const args = ['--reuse'];
  if (!current) args.push('--recycle-mib', '512');
  if (key === 'parallel') args.push('-j', '6');
  const start = performance.now();
  const child = spawn(
    watch ? bun : key === 'before' ? resolve(baseline) : bin,
    watch
      ? ['test', '--watch']
      : key === 'before'
        ? ['fast', '--session', '--json']
        : ['--json', ...args],
    { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'] }
  );
  const exit = once(child, 'exit');
  const lines = createInterface({ input: watch ? child.stderr : child.stdout })[
    Symbol.asyncIterator
  ]();
  if (watch) child.stdout.resume();
  else child.stderr.pipe(process.stderr, { end: false });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 120000);
  async function line() {
    const r = await lines.next();
    assert(!r.done, 'Unexpected EOF from ' + key);
    return r.value;
  }
  async function watchResult() {
    const trace = [];
    for (;;) {
      const text = await line();
      trace.push(text);
      if (/^Ran \d+ tests? across /.test(text)) return trace.join('\n');
    }
  }
  async function ready() {
    assert.equal(JSON.parse(await line()).ready, true);
  }
  function close() {
    clearTimeout(timeout);
    child.kill();
    return exit;
  }
  try {
    if (watch) checkBun(await watchResult(), files, 'file0');
    else await ready();
    const startup = elapsed(start);
    return {
      startup,
      close,
      async run(edit, tag) {
        const start = performance.now();
        edit();
        if (!watch) child.stdin.write('run\n');
        const text = watch ? await watchResult() : await line();
        const ms = elapsed(start);
        const received = performance.now();
        if (!watch) await ready();
        const rearm = elapsed(received);
        if (watch) checkBun(text, files, tag);
        else checkClot(text, files, tag);
        return { ms, rearm };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
function checkClot(text, files, tag) {
  const r = JSON.parse(text);
  assert.equal(r.passed, files * 12);
  assert.equal(r.failed + r.skipped, 0);
  check(
    r.rows.flatMap((row) => row.cases.map((c) => c.name)),
    files,
    tag
  );
}
function checkBun(text, files, tag) {
  assert.match(text, /\b0 fail\b/);
  check(
    [...text.matchAll(/\(pass\) (\S+)/g)].map((match) => match[1]),
    files,
    tag
  );
}
async function measure(tmp, name, files) {
  const order = [current ? 'cold' : 'before', 'serial', 'parallel', 'watch', 'bun', 'bunPool'];
  const runners = {},
    samples = {},
    startupMs = {};
  try {
    for (const key of order) {
      const dir = join(tmp, name + key);
      fs.mkdirSync(dir);
      if (name === 'catalog') fs.writeFileSync(join(dir, 'catalog.mjs'), catalog);
      prepare(dir, key.startsWith('bun') || key === 'watch' ? 'bun' : 'fast', name, files, false);
      const file = join(dir, 'part-0.test.mjs');
      const source = fs.readFileSync(file, 'utf8');
      const client =
        key === 'cold' || key.startsWith('bun') ? null : await openRunner(key, dir, files);
      if (client) startupMs[key] = client.startup;
      samples[key] = [];
      if (client && key !== 'watch') samples[key + 'Ready'] = [];
      runners[key] = {
        client,
        async trial(i) {
          const tag = 'r' + String(i).padStart(4, '0');
          const content = source.replace('file0-case', tag + '-case');
          const edit = () => fs.writeFileSync(file, content);
          if (client) {
            const { ms, rearm } = await client.run(edit, tag);
            samples[key].push(ms);
            if (key !== 'watch') samples[key + 'Ready'].push(rearm);
          } else {
            const start = performance.now();
            edit();
            const args =
              key === 'cold'
                ? ['--json']
                : key === 'bunPool'
                  ? ['test', '--parallel=6', '--parallel-delay=0', '--no-isolate']
                  : ['test'];
            const r = spawnSync(key === 'cold' ? bin : bun, args, {
              cwd: dir,
              env,
              encoding: 'utf8',
              timeout: 30000,
            });
            samples[key].push(elapsed(start));
            assert.equal(r.status, 0, r.stderr);
            if (key === 'cold') checkClot(r.stdout, files, tag);
            else checkBun(r.stderr, files, tag);
          }
        },
      };
    }
    for (let i = 0; i < rounds; i++) {
      for (const key of order) await runners[key].trial(i);
      order.push(order.shift());
    }
    const medianMs = Object.fromEntries(
      Object.entries(samples).map(([k, v]) => [k, Number(median(v).toFixed(3))])
    );
    output.workloads[name] = { files, tests: files * 12, startupMs, medianMs, samples };
    console.error(name, medianMs, startupMs);
  } finally {
    await Promise.all(Object.values(runners).map(({ client }) => client?.close()));
  }
}
async function main() {
  const tmp = fs.mkdtempSync(join(root, '.clot-bench-reuse-'));
  try {
    for (const [name, files] of Object.entries(workloads)) await measure(tmp, name, files);
    console.log(JSON.stringify(output, null, 2));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
