'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const root = join(__dirname, '..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const help = (...args) =>
  execFileSync(join(root, 'clot'), args, { encoding: 'utf8', env: { ...process.env, PATH: '' } });

test('help is command-specific and works without Node or a project', () => {
  const text = help('--help');
  assert.equal(text, help('-h'));
  assert.equal(text, help('fast', '--help'));
  assert.equal(text, help('--root', '/missing/project', '--help'));
  assert.match(text, /--reuse/);
  assert.doesNotMatch(text, /--profile/);
  assert.match(help('watch', '--help'), /--changed/);
  assert.doesNotMatch(help('list', '--help'), /--changed|--profile|--isolate/);
  assert.match(help('node', '--help'), /--profile/);
  assert.equal(help('run', '--help'), help('node', '--help'));
  for (const args of [[], ['node'], ['list'], ['watch']]) {
    for (const line of help(...args, '--help').split('\n')) assert.ok(line.length <= 80, line);
  }
});

test('the JSON reference and man page cover every parsed option', () => {
  execFileSync(process.execPath, [join(root, 'docs/cli.cjs'), '--check']);
  const ref = JSON.parse(help('--help', '--json'));
  assert.deepEqual(JSON.parse(help('--json', '-h')), ref);
  assert.equal(ref.schemaVersion, 1);
  assert.deepEqual(Object.keys(ref.exitCodes), ['0', '1', '2']);
  assert.deepEqual(ref.defaults.reuse.recycleMiB, { single: 128, parallel: 256 });
  const option = (flag) => ref.options.find((o) => o.flags.includes(flag));
  assert.equal(option('--json').argument, null);
  assert.equal(option('-t').argument, 'REGEX');
  assert.deepEqual(option('--reuse').implies, ['--session']);
  assert.equal(option('--recycle-mib').max, 512);
  const parsed = new Set(
    Array.from(read('src/main.blood').matchAll(/"(--?[a-z-]+)"/g), (m) => m[1])
  );
  const documented = new Set(ref.options.flatMap((o) => o.flags));
  assert.deepEqual(documented, parsed);
  const man = read('man/clot.1').replaceAll('\\-', '-');
  for (const flag of parsed) assert.ok(man.includes(flag), flag);
  for (const [command] of Object.entries(ref.commands)) {
    const text = help(...(command === 'clot' ? [] : [command]), '--help');
    for (const option of ref.options.filter((o) => o.commands.includes(command)))
      assert.ok(text.includes(option.usage), option.usage);
  }
});
