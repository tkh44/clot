'use strict';

// Benchmark only. Node's snapshot builder accepts built-ins and a single
// entry script. Compile the two local modules and defer all user imports.
const { startupSnapshot } = require('node:v8');
if (startupSnapshot.isBuildingSnapshot()) {
  const { readFileSync } = require('node:fs');
  const loader = process.argv[1];
  const api = {};
  const init = new Function('exports', 'require', readFileSync('native/api.cjs', 'utf8'));
  init(api, require);
  api.expect(1).toBe(1);

  // A dynamic import needs a live module loader in the restored process.
  const source = readFileSync('native/fast.cjs', 'utf8');
  const dynamic = 'import(pathToFileURL(file).href)';
  if (!source.includes(dynamic)) throw Error('Update the fast runner import in the snapshot probe');
  const run = new Function(
    'require',
    '__filename',
    'load',
    source.replace(dynamic, 'load(pathToFileURL(file).href)')
  );
  startupSnapshot.setDeserializeMainFunction(() => {
    const file = process.argv[1];
    const local = require('node:module').createRequire(file);
    // Both the runner and test modules must see the same registration slot.
    const filename = local.resolve('./api.cjs');
    local.cache[filename] = { filename, exports: api, loaded: true };
    run(local, file, local(loader));
  });
} else {
  module.exports = (url) => import(url);
}
