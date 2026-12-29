'use strict';
const { run } = require('node:test');
const { resolve } = require('node:path');
const { parentPort } = require('node:worker_threads');

const turn = () => new Promise((done) => setImmediate(done));
const { pathToFileURL } = require('node:url');
let owner;
let rounds = 0;
let scopeApi;
let tapReporter;
let ReadableStream;

function getScope() {
  return (scopeApi ??= require('./scope.cjs'));
}

function getTap() {
  return (tapReporter ??= require('node:test/reporters').tap);
}

function getReadable() {
  return (ReadableStream ??= require('node:stream').Readable);
}

function repairJsonString(value) {
  try {
    JSON.parse(`"${value}"`);
    return value;
  } catch {
    // Escape unescaped quotes, control characters, and invalid backslash sequences.
  }
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\') {
      const next = value[i + 1];
      if (next && '"\\/bfnrt'.includes(next)) {
        out += ch + next;
        i++;
      } else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(value.slice(i + 2, i + 6))) {
        out += value.slice(i, i + 6);
        i += 5;
      } else {
        out += '\\\\';
      }
    } else if (ch === '"') {
      out += '\\"';
    } else if (ch.charCodeAt(0) < 0x20) {
      out += JSON.stringify(ch).slice(1, -1);
    } else {
      out += ch;
    }
  }
  return out;
}

// Node 26's v8.startCpuProfile().stop() can emit unescaped backslashes, quotes,
// or control chars inside callFrame.functionName / callFrame.url (for JIT RegExp
// frames or filenames containing quotes). Repair callFrame strings in both the
// v8.startCpuProfile() and node --cpu-prof inspector formats without crossing
// node boundaries.
function sanitizeCpuProfileJson(raw) {
  try {
    JSON.parse(raw);
    return raw;
  } catch {
    // Fall through to targeted callFrame repair.
  }
  const escapeRaw = (value) => JSON.stringify(value).slice(1, -1);
  // Format 1: v8.startCpuProfile().stop() emits raw unescaped strings with
  // key order functionName, lineNumber, columnNumber, scriptId (number), url.
  let fixed = raw.replace(
    /"callFrame":\{"functionName":"([\s\S]*?)","lineNumber":(-?\d+),"columnNumber":(-?\d+),"scriptId":(-?\d+),"url":"([\s\S]*?)"\}(?=(?:,"(?:children|positionTicks|deoptReason|hitCount)":|\},\{"id":|\}\](?:,"|\})))/g,
    (_, fn, line, col, scriptId, url) =>
      `"callFrame":{"functionName":"${escapeRaw(fn)}","lineNumber":${line},"columnNumber":${col},"scriptId":${scriptId},"url":"${escapeRaw(url)}"}`
  );
  try {
    JSON.parse(fixed);
    return fixed;
  } catch {
    // Format 2: node --cpu-prof (V8 inspector) uses quoted scriptId before url
    // and lineNumber/columnNumber after url.
    fixed = fixed.replace(
      /"callFrame":\{"functionName":"([\s\S]*?)","scriptId":"([^"]*)","url":"([\s\S]*?)","lineNumber":(-?\d+),"columnNumber":(-?\d+)\}/g,
      (_, fn, scriptId, url, line, col) =>
        `"callFrame":{"functionName":"${repairJsonString(fn)}","scriptId":"${scriptId}","url":"${repairJsonString(url)}","lineNumber":${line},"columnNumber":${col}}`
    );
  }
  try {
    JSON.parse(fixed);
    return fixed;
  } catch {
    // Final fallback: escape stray backslashes that are not valid JSON escapes.
    fixed = fixed.replace(/\\(?!(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))/g, '\\\\');
    JSON.parse(fixed);
    return fixed;
  }
}

async function execute(job) {
  const profile = job.sample && require('node:v8').startCpuProfile({ sampleInterval: 1 });
  try {
    const start_us = Number(process.hrtime.bigint() / 1000n);
    return { start_us, ...(await runJob(job)) };
  } finally {
    if (profile) {
      const raw = sanitizeCpuProfileJson(profile.stop());
      require('node:fs').writeFileSync(job.sample, raw, { flag: 'wx' });
    }
  }
}

async function runJob({ file, pattern, sharedRound, shard, track, tap = true, isolate = true }) {
  const start = performance.now();
  let stdout = '',
    stderr = '',
    failed = false,
    summary = false,
    tests = 0,
    skipped = 0,
    failedCount = 0,
    hasCounts = false;
  const target = resolve(file);
  let inputs = [];
  process.exitCode = undefined;
  const leave = sharedRound && isolate ? getScope().enter(track, sharedRound) : null;
  // Keep the host protocol separate from application output.
  const out = process.stdout.write;
  const err = process.stderr.write;
  const capture = (append) => (data, encoding, callback) => {
    append(String(data));
    const done = typeof encoding === 'function' ? encoding : callback;
    if (done) process.nextTick(done);
    return true;
  };
  process.stdout.write = capture((s) => {
    stderr += s;
  });
  process.stderr.write = capture((s) => {
    stderr += s;
  });
  try {
    if (!sharedRound && owner && target !== owner) throw Error('Worker ownership changed');
    owner = target;
    process.argv[1] = target;
    const selector = shard.expected
      ? new RegExp('^(?:' + shard.names.map((name) => RegExp.escape(name)).join('|') + ')$')
      : pattern
        ? new RegExp(pattern)
        : null;
    const wantTap = tap || Boolean(shard.expected);
    const events = run({
      files: [],
      isolation: 'none',
      testNamePatterns: selector && !shard.skip ? [selector] : undefined,
      testSkipPatterns: selector && shard.skip ? [selector] : undefined,
      async setup() {
        try {
          delete require.cache[target];
          if (target.endsWith('.cjs')) require(target);
          else await import(pathToFileURL(target).href + '?round=' + rounds);
        } catch (error) {
          failed = true;
          stderr += String(error.stack || error);
        }
      },
    });
    if (wantTap) {
      events.on('test:summary', (data) => {
        summary = true;
        if (!data.success) failed = true;
      });
      for await (const chunk of events.compose(getTap())) stdout += chunk;
    } else {
      const buffered = [];
      for await (const event of events) {
        buffered.push(event);
        if (event.type === 'test:summary') {
          summary = true;
          if (!event.data.success) failed = true;
          if (event.data.counts) {
            tests = event.data.counts.tests || 0;
            skipped = event.data.counts.skipped || 0;
            failedCount = event.data.counts.failed || 0;
            hasCounts = true;
          }
        }
      }
      if (!summary || failed || process.exitCode) {
        for await (const chunk of getReadable().from(buffered).compose(getTap())) stdout += chunk;
      }
    }
    if (!summary || process.exitCode) failed = true;
    if (!failed && shard.expected) {
      const { cases, fingerprint } = require('./split.cjs');
      if (fingerprint(cases(stdout)) !== shard.expected)
        throw Error('Shard case mismatch for ' + file);
    }
  } catch (error) {
    failed = true;
    stderr += String(error.stack || error);
  } finally {
    process.exitCode = undefined;
    process.stdout.write = out;
    process.stderr.write = err;
    if (leave) inputs = leave();
  }
  rounds++;
  return {
    file,
    ms: Math.round(performance.now() - start),
    stdout,
    stderr,
    ok: !failed,
    round: sharedRound || rounds,
    inputs,
    tests,
    skipped,
    failed_count: failedCount,
    has_counts: hasCounts,
  };
}

// node:test tears down the current tree at beforeExit. Give the next
// registration a fresh turn, with no referenced IPC handle during a run.
if (typeof globalThis.clotNext === 'function') {
  (async () => {
    let request = clotNext();
    while (request !== undefined) {
      await turn();
      const row = await execute(JSON.parse(request));
      request = clotNext(JSON.stringify(row));
    }
  })();
} else if (require.main === module && parentPort) {
  parentPort.on('message', async (job) => {
    parentPort.unref();
    await turn();
    const row = await execute(job);
    parentPort.ref();
    parentPort.postMessage(row);
  });
}

module.exports = { sanitizeCpuProfileJson };
