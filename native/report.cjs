'use strict';
// Offline exporter. Only metadata goes into spans. V8 writes its raw samples
// next to the report, so a developer can also open them in DevTools.
const { readFileSync, writeFileSync, readdirSync } = require('node:fs');
const { basename, join } = require('node:path');
const { randomBytes } = require('node:crypto');
const { sanitizeCpuProfileJson } = require('./worker.cjs');
const id = (bytes) => randomBytes(bytes).toString('hex');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const readProfile = (file) => JSON.parse(sanitizeCpuProfileJson(readFileSync(file, 'utf8')));

function flame(profile) {
  // V8 can report both timing samples and ticks. Use the self hit count
  // once per node, never sum inclusive values across the same stack.
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  function visit(key) {
    const { callFrame, hitCount = 0, children = [] } = nodes.get(key);
    const nested = children
      .map(visit)
      .filter((n) => n.total)
      .sort((a, b) => b.total - a.total);
    const url = callFrame.url || '';
    const file = url.startsWith('node:') ? url : basename(url);
    return {
      name: callFrame.functionName || '(anonymous)',
      at: file && file + ':' + (callFrame.lineNumber + 1),
      self: hitCount,
      total: nested.reduce((sum, n) => sum + n.total, hitCount),
      children: nested,
    };
  }
  return visit(profile.nodes[0].id);
}

function normalize(dir, report) {
  const { sequence, round, slots, ms, tests, failed, skipped, engine, unix_us, persistent_jobs } =
    report;
  const available = [];
  const rows = report.rows
    .slice()
    .sort((a, b) => a.offset_us - b.offset_us)
    .map((r) => {
      const { label, ms, passed, tests, skipped, offset_us, cpu_file } = r;
      let lane = r.lane;
      // Batch callbacks supply monotonic completion times and millisecond
      // durations, but fresh processes have no thread affinity. Pack intervals
      // into logical slots, compensating for callback and rounding jitter.
      if (lane === 'fresh') {
        let i = available.findIndex((end) => end <= offset_us);
        if (i < 0 && available.length < slots - (report.worker_slots ?? persistent_jobs))
          i = available.length;
        if (i < 0) i = available.indexOf(Math.min(...available));
        available[i] = offset_us + ms * 1000;
        lane = 'fresh-' + i;
      }
      const row = { label, ms, passed, tests, skipped, offset_us, lane };
      if (cpu_file) {
        if (!/^r\d+-(worker|fresh|exclusive)-\d+\.cpuprofile$/.test(cpu_file))
          throw Error('Invalid sample name');
        row.cpu = flame(readProfile(join(dir, cpu_file)));
      }
      return row;
    });
  const lanes = [...new Set(rows.map((r) => r.lane))].sort((a, b) => {
    const rank = (name) => (name.startsWith('worker') ? 0 : name.startsWith('fresh') ? 1 : 2);
    return rank(a) - rank(b) || a.localeCompare(b, 'en', { numeric: true });
  });
  return {
    sequence,
    round,
    slots,
    ms,
    tests,
    failed,
    empty: report.empty,
    skipped,
    engine,
    unix_us,
    persistent_jobs,
    worker_slots: report.worker_slots ?? persistent_jobs,
    rows,
    lanes,
  };
}

function attributes(values) {
  return Object.entries(values).map(([key, v]) => ({
    key,
    value: typeof v === 'number' ? { intValue: String(v) } : { stringValue: v },
  }));
}

function traces(rounds) {
  const spans = [],
    events = [];
  const first = rounds[0].unix_us;
  for (const r of rounds) {
    const traceId = id(16),
      root = id(8);
    const common = { 'clot.engine': r.engine, 'clot.round': r.sequence };
    const nano = (us) => String((BigInt(r.unix_us) + BigInt(us)) * 1000n);
    const end = Math.max(r.ms * 1000, ...r.rows.map((j) => j.offset_us + j.ms * 1000));
    spans.push({
      name: 'clot.run',
      traceId,
      spanId: root,
      kind: 1,
      startTimeUnixNano: nano(0),
      endTimeUnixNano: nano(end),
      status: { code: r.failed || r.empty ? 2 : 1 },
      attributes: attributes({
        ...common,
        'clot.tests': r.tests,
        'clot.skipped': r.skipped,
        'clot.jobs': r.rows.length,
        'clot.slots': r.slots,
        'clot.resident': r.persistent_jobs,
        'clot.worker_slots': r.worker_slots,
      }),
    });
    const pid = r.sequence;
    events.push({
      name: 'process_name',
      ph: 'M',
      pid,
      tid: 0,
      args: { name: r.engine + ' round ' + pid },
    });
    r.lanes.forEach((name, i) =>
      events.push({ name: 'thread_name', ph: 'M', pid, tid: i + 1, args: { name } })
    );
    for (const j of r.rows) {
      const args = {
        ...common,
        'clot.lane': j.lane,
        'clot.tests': j.tests,
        'clot.skipped': j.skipped,
        'clot.outcome': j.passed ? 'pass' : 'fail',
      };
      spans.push({
        name: j.label,
        traceId,
        spanId: id(8),
        parentSpanId: root,
        kind: 1,
        startTimeUnixNano: nano(j.offset_us),
        endTimeUnixNano: nano(j.offset_us + j.ms * 1000),
        status: { code: j.passed ? 1 : 2 },
        attributes: attributes(args),
      });
      events.push({
        name: j.label,
        ph: 'X',
        cat: j.lane.split('-')[0],
        pid,
        tid: r.lanes.indexOf(j.lane) + 1,
        ts: r.unix_us - first + j.offset_us,
        dur: j.ms * 1000,
        args,
      });
    }
  }
  return {
    trace: { traceEvents: events },
    otlp: {
      resourceSpans: [
        {
          resource: { attributes: attributes({ 'service.name': 'clot' }) },
          scopeSpans: [{ scope: { name: 'clot.runner' }, spans }],
        },
      ],
    },
  };
}

function load(dir) {
  return readdirSync(dir)
    .filter((f) => /^round-\d+\.json$/.test(f))
    .map((f) => normalize(dir, read(join(dir, f))))
    .sort((a, b) => a.sequence - b.sequence);
}

function render(rounds) {
  const html = readFileSync(join(__dirname, 'report.html'), 'utf8');
  return html.replace('/*CLOT_DATA*/', () => JSON.stringify(rounds).replaceAll('<', '\\u003c'));
}

function exportRun(dir) {
  const rounds = load(dir);
  if (!rounds.length) throw Error('No completed rounds');
  const { trace, otlp } = traces(rounds);
  writeFileSync(join(dir, 'trace.json'), JSON.stringify(trace));
  writeFileSync(join(dir, 'otlp.json'), JSON.stringify(otlp));
  writeFileSync(join(dir, 'index.html'), render(rounds));
  console.error('Clot profile  ' + join(dir, 'index.html'));
}

if (require.main === module) exportRun(process.argv[2]);
module.exports = { load, render, traces, flame };
