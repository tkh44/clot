'use strict';
// Shared workers retain installed packages, but give each job its own
// project module graph. This is a reuse policy, not a security boundary.
const diagnostics = require('node:diagnostics_channel');
const { registerHooks, syncBuiltinESMExports } = require('node:module');
const { sep } = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const root = process.cwd() + sep;
const base = pathToFileURL(root).href;
let generation = 0;
let inputs;

registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    if (!result.url.startsWith(base) || result.url.includes('/node_modules/')) return result;
    inputs?.add(fileURLToPath(result.url).slice(root.length));
    // ESM also caches namespace wrappers for imported CommonJS modules.
    // Keep plain require() URLs intact for Node's filename-based cache.
    if (
      !context.conditions.includes('import') &&
      result.format !== 'module' &&
      result.format !== 'module-typescript'
    )
      return result;
    const url = new URL(result.url);
    url.searchParams.set('__clot', String(generation));
    return { ...result, url: url.href };
  },
});

function restore(object, initial) {
  for (const key of Object.getOwnPropertyNames(object)) {
    if (!Object.hasOwn(initial, key) && !Reflect.deleteProperty(object, key)) {
      throw Error('Cannot reset shared worker property ' + String(key));
    }
  }
  Object.defineProperties(object, initial);
}

function enter(track) {
  inputs = track ? new Set() : undefined;
  generation++;
  const globals = Object.getOwnPropertyDescriptors(globalThis);
  const argv = process.argv.slice();
  const env = { ...process.env };
  const subscribe = diagnostics.subscribe;
  const registrations = [];
  // An observer left behind by a file can receive events from the next one.
  diagnostics.subscribe = function (name, listener) {
    const result = subscribe(name, listener);
    registrations.push([name, listener]);
    return result;
  };
  syncBuiltinESMExports();
  return () => {
    diagnostics.subscribe = subscribe;
    syncBuiltinESMExports();
    for (const [name, listener] of registrations) diagnostics.unsubscribe(name, listener);
    restore(globalThis, globals);
    process.argv = argv;
    for (const key of Object.keys(process.env)) {
      if (!Object.hasOwn(env, key)) delete process.env[key];
    }
    for (const key of Object.keys(env)) {
      if (process.env[key] !== env[key]) process.env[key] = env[key];
    }
    for (const path of Object.keys(require.cache)) {
      if (
        path !== __filename &&
        path.startsWith(root) &&
        !path.includes('/node_modules/') &&
        !path.endsWith('.node')
      ) {
        inputs?.add(path.slice(root.length));
        delete require.cache[path];
      }
    }
    return inputs ? [...inputs] : [];
  };
}

module.exports = { enter };
