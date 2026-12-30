'use strict';
// Shared workers retain installed packages, but give each job its own
// project module graph. This is a reuse policy, not a security boundary.
const diagnostics = require('node:diagnostics_channel');
const fs = require('node:fs');
const moduleApi = require('node:module');
const { dirname, join, sep } = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const root = process.cwd() + sep;
const base = pathToFileURL(root).href;
const MISSING = Symbol('missing');

let generation = 0;
let lastRound = -1;
let inScope = false;
let inputs;
let activeRegistrations = null;
let activeHooks = null;
const pkgTypeCache = new Map();
const localCjsLoads = new Set();
const requireEsmRealUrls = new Map();

function packageTypeFor(dir) {
  if (pkgTypeCache.has(dir)) return pkgTypeCache.get(dir);
  let cur = dir;
  const visited = [];
  let kind = 'commonjs';
  while (true) {
    if (pkgTypeCache.has(cur)) {
      kind = pkgTypeCache.get(cur);
      break;
    }
    visited.push(cur);
    try {
      const pkg = JSON.parse(fs.readFileSync(join(cur, 'package.json'), 'utf8'));
      if (pkg && typeof pkg.type === 'string') {
        kind = pkg.type;
        break;
      }
    } catch {
      // No readable package.json at this level.
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const d of visited) pkgTypeCache.set(d, kind);
  return kind;
}

function isEsmFile(filePath, result) {
  if (result.format === 'module' || result.format === 'module-typescript') return true;
  if (result.format === 'commonjs' || result.format === 'commonjs-typescript') return false;
  if (filePath.endsWith('.mjs') || filePath.endsWith('.mts')) return true;
  if (
    filePath.endsWith('.cjs') ||
    filePath.endsWith('.cts') ||
    filePath.endsWith('.json') ||
    filePath.endsWith('.node')
  )
    return false;
  if (filePath.endsWith('.js') || filePath.endsWith('.ts')) {
    return packageTypeFor(dirname(filePath)) === 'module';
  }
  return false;
}

// Register Clot's own resolve/load hooks before wrapping moduleApi.registerHooks
// so they are never deregistered by leave().
const origRegisterHooks = moduleApi.registerHooks;
origRegisterHooks.call(moduleApi, {
  resolve(specifier, context, next) {
    const mappedParent = requireEsmRealUrls.get(context.parentURL);
    const result = next(
      specifier,
      mappedParent ? { ...context, parentURL: mappedParent } : context
    );
    if (!result.url.startsWith(base) || result.url.includes('/node_modules/')) return result;
    const filePath = fileURLToPath(result.url);
    inputs?.add(filePath.slice(root.length));
    // Track every local file (including CJS imported from ESM) so leave() evicts
    // only touched local modules instead of scanning retained node_modules entries.
    if (filePath !== __filename && !filePath.endsWith('.node')) {
      localCjsLoads.add(filePath);
    }
    const isImport = context.conditions.includes('import');
    const esm = isImport || isEsmFile(filePath, result);
    if (!esm) return result;
    // Node 26 require(esm): CJS strips query params via fileURLToPath() before
    // calling importSyncForRequire(pathToFileURL(filename)), so ?__clot=N is lost.
    // Give each generation a distinct sibling virtual URL and delegate load() to
    // the real URL, while evicting the virtual path from require.cache in leave().
    if (!isImport) {
      const rawUrl = result.url;
      if (!rawUrl.includes('.__clot_')) {
        const dot = rawUrl.lastIndexOf('.');
        const slash = rawUrl.lastIndexOf('/');
        const vurl =
          dot > slash
            ? `${rawUrl.slice(0, dot)}.__clot_${generation}${rawUrl.slice(dot)}`
            : `${rawUrl}.__clot_${generation}`;
        requireEsmRealUrls.set(vurl, rawUrl);
        localCjsLoads.add(fileURLToPath(vurl));
        return { ...result, url: vurl, shortCircuit: true };
      }
      return result;
    }
    // ESM import(): version via query parameter.
    const rawUrl = result.url;
    if (rawUrl.indexOf('?') === -1 && rawUrl.indexOf('#') === -1) {
      return { ...result, url: `${rawUrl}?__clot=${generation}` };
    }
    const url = new URL(rawUrl);
    url.searchParams.set('__clot', String(generation));
    return { ...result, url: url.href };
  },
  load(url, context, next) {
    const realUrl = requireEsmRealUrls.get(url);
    if (realUrl) return next(realUrl, context);
    return next(url, context);
  },
});

// Wrap diagnostics.subscribe and module.registerHooks once per worker so we
// avoid calling syncBuiltinESMExports() twice on every file.
const origSubscribe = diagnostics.subscribe;
const wrappedSubscribe = function (name, listener) {
  const result = origSubscribe.call(this, name, listener);
  if (activeRegistrations) activeRegistrations.push([name, listener]);
  return result;
};
const wrappedRegisterHooks = function (...args) {
  const handle = origRegisterHooks.apply(this, args);
  if (activeHooks && handle && typeof handle.deregister === 'function') {
    activeHooks.push(handle);
  }
  return handle;
};
diagnostics.subscribe = wrappedSubscribe;
moduleApi.registerHooks = wrappedRegisterHooks;
moduleApi.syncBuiltinESMExports();

// Proxy process.env once per worker to record only mutated/deleted keys instead
// of copying all ~200 OS environment variables on every file.
const origEnv = process.env;
const envDirty = new Map();
function recordEnv(prop) {
  if (inScope && typeof prop === 'string' && !envDirty.has(prop)) {
    envDirty.set(prop, Object.hasOwn(origEnv, prop) ? origEnv[prop] : MISSING);
  }
}
const envProxy = new Proxy(origEnv, {
  set(target, prop, value) {
    recordEnv(prop);
    return Reflect.set(target, prop, value);
  },
  deleteProperty(target, prop) {
    recordEnv(prop);
    return Reflect.deleteProperty(target, prop);
  },
  defineProperty(target, prop, desc) {
    recordEnv(prop);
    return Reflect.defineProperty(target, prop, desc);
  },
});
process.env = envProxy;

// Snapshot globalThis descriptors once per worker and diff-restore only changed
// or newly added properties in leave().
let baseGlobalSet = null;
let baseMutableEntries = null;

function ensureBaseGlobals() {
  if (baseMutableEntries) return;
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  const names = Object.getOwnPropertyNames(descriptors);
  baseGlobalSet = new Set(names);
  baseMutableEntries = [];
  for (let i = 0; i < names.length; i++) {
    const key = names[i];
    const desc = descriptors[key];
    // Non-configurable, non-writable data properties (e.g. undefined, NaN, Infinity)
    // cannot be mutated in JS, so skip checking them on every file.
    if (!desc.configurable && !desc.writable && !desc.get && !desc.set) continue;
    baseMutableEntries.push([key, desc]);
  }
}

function descriptorChanged(cur, orig) {
  return (
    !cur ||
    cur.enumerable !== orig.enumerable ||
    cur.configurable !== orig.configurable ||
    cur.writable !== orig.writable ||
    !Object.is(cur.value, orig.value) ||
    cur.get !== orig.get ||
    cur.set !== orig.set
  );
}

function restoreGlobals() {
  for (const key of Object.getOwnPropertyNames(globalThis)) {
    if (!baseGlobalSet.has(key) && !Reflect.deleteProperty(globalThis, key)) {
      throw Error('Cannot reset shared worker property ' + String(key));
    }
  }
  for (let i = 0; i < baseMutableEntries.length; i++) {
    const entry = baseMutableEntries[i];
    const cur = Object.getOwnPropertyDescriptor(globalThis, entry[0]);
    if (descriptorChanged(cur, entry[1])) {
      Object.defineProperty(globalThis, entry[0], entry[1]);
    }
  }
}

function enter(track, sharedRound = 0) {
  ensureBaseGlobals();
  inputs = track ? new Set() : undefined;
  if (sharedRound !== lastRound) {
    pkgTypeCache.clear();
    lastRound = sharedRound;
  }
  generation++;
  localCjsLoads.clear();
  requireEsmRealUrls.clear();
  envDirty.clear();
  const argv = process.argv.slice();
  const registrations = [];
  const hookHandles = [];
  activeRegistrations = registrations;
  activeHooks = hookHandles;
  inScope = true;
  return () => {
    inScope = false;
    activeRegistrations = null;
    activeHooks = null;
    let needSync = false;
    if (diagnostics.subscribe !== wrappedSubscribe) {
      diagnostics.subscribe = wrappedSubscribe;
      needSync = true;
    }
    if (moduleApi.registerHooks !== wrappedRegisterHooks) {
      moduleApi.registerHooks = wrappedRegisterHooks;
      needSync = true;
    }
    if (needSync) moduleApi.syncBuiltinESMExports();
    for (const [name, listener] of registrations) diagnostics.unsubscribe(name, listener);
    for (const handle of hookHandles) {
      try {
        handle.deregister();
      } catch {
        // Ignore already-deregistered hooks.
      }
    }
    process.exitCode = undefined;
    restoreGlobals();
    process.argv = argv;
    if (process.env !== envProxy) process.env = envProxy;
    if (envDirty.size > 0) {
      for (const [key, had] of envDirty) {
        if (had === MISSING) delete origEnv[key];
        else origEnv[key] = had;
      }
      envDirty.clear();
    }
    for (const path of localCjsLoads) {
      delete require.cache[path];
    }
    localCjsLoads.clear();
    requireEsmRealUrls.clear();
    return inputs ? [...inputs] : [];
  };
}

module.exports = { enter };
