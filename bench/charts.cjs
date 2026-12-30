'use strict';

// Rebuild the README graphics from versioned timings, with no charting runtime.
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const upstream = require('./results/upstream.json');
const catalog = require('./results/catalog.json');
const ink = '#f2f4f8',
  muted = '#a6afbf',
  rule = '#323a45';
const lilac = '#a6b6ff',
  mint = '#65ddbc',
  coral = '#ff827f';

function median(series) {
  const values = [...series].sort((a, b) => a - b);
  const i = Math.floor(values.length / 2);
  return values.length % 2 ? values[i] : (values[i - 1] + values[i]) / 2;
}
const label = (x, y, text, size = 17, color = ink, anchor = 'start', weight = 400) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" text-anchor="${anchor}" font-weight="${weight}">${text}</text>`;
const box = (x, y, w, h, color, r = 0) =>
  `<rect x="${x}" y="${y}" width="${w.toFixed(2)}" height="${h}" rx="${r}" fill="${color}"/>`;
const key = (x, text, color) =>
  box(x, 38, 13, 13, color, 3) + label(x + 22, 51, text, 17, ink, 'start', 600);
const ms = (n) => Math.round((n + 1e-8) * 10) / 10 + ' ms';
function writeChart(file, title, height, description, elements) {
  const body = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="${height}" viewBox="0 0 1000 ${height}" role="img" aria-labelledby="title desc">`,
    `<title id="title">${title}</title><desc id="desc">${description}</desc>`,
    box(0, 0, 1000, height, '#12161c', 16),
    '<g font-family="Arial, Helvetica, sans-serif" style="font-variant-numeric:tabular-nums">',
    ...elements,
    '</g>',
    '</svg>',
    '',
  ];
  writeFileSync(join(__dirname, '..', 'docs', file), body.join('\n'));
}

function chart(file, title, height, description, elements) {
  writeChart(file, title, height, description, [
    label(32, 53, title, 25, ink, 'start', 700),
    label(32, 84, description, 17, muted),
    box(32, 108, 936, 1, rule),
    ...elements,
  ]);
}

function projects() {
  const rows = upstream.results
    .map(({ name, files, tests, runs }) => ({
      name,
      files,
      tests,
      node: median(runs.map((r) => r.node)),
      clot: median(runs.map((r) => r.clot)),
    }))
    .sort((a, b) => b.node - a.node);
  const largest = Math.max(...rows.flatMap((r) => [r.node, r.clot]));
  const step = Math.ceil(largest / 4 / 100) * 100;
  const scale = (n) => (560 * n) / (4 * step);
  const parts = [key(697, 'Node', lilac), key(813, 'Clot fresh', mint)];
  const bottom = 124 + rows.length * 82;
  for (let i = 0; i <= 4; i++) {
    const x = 240 + i * 140;
    parts.push(
      box(x, 124, 1, bottom - 124, rule),
      label(x, bottom + 27, ms(i * step), 15, muted, 'middle')
    );
  }
  rows.forEach((row, i) => {
    const y = 165 + i * 82;
    parts.push(
      label(32, y - 2, row.name, 21, ink, 'start', 700),
      label(32, y + 22, `${row.files} files · ${row.tests} tests`, 16, muted),
      box(240, y - 19, scale(row.node), 15, lilac, 3),
      box(240, y + 5, scale(row.clot), 15, mint, 3),
      label(962, y - 5, ms(row.node), 18, lilac, 'end', 600),
      label(962, y + 20, ms(row.clot), 18, mint, 'end', 600)
    );
  });
  chart(
    'upstream.svg',
    'Fresh process comparison',
    bottom + 50,
    `Median wall time · ${upstream.results[0].runs.length} paired runs · ${upstream.slots} slots · Lower is faster`,
    parts
  );
}

function workers() {
  const rows = [
    ['fresh', 'Fresh processes'],
    ['pool', 'Node threads'],
    ['embedded', 'Embedded V8'],
  ].map(([id, name]) => ({
    name,
    first: median(catalog.runs.map((r) => r[id][0])),
    warm: median(catalog.runs.map((r) => median(r[id].slice(1)))),
  }));
  const max = Math.max(...rows.flatMap((row) => [row.first, row.warm]));
  const scale = (n) => (n * 260) / max;
  const parts = [
    label(240, 146, 'First round', 18, coral, 'start', 600),
    label(628, 146, 'Reruns', 18, mint, 'start', 600),
    box(603, 130, 1, 199, rule),
  ];
  rows.forEach(({ name, first, warm }, i) => {
    const y = 185 + i * 59;
    parts.push(label(32, y + 6, name, 19, ink, 'start', 600));
    for (const [x, n, color] of [
      [240, first, coral],
      [628, warm, mint],
    ]) {
      parts.push(
        box(x, y - 9, scale(n), 18, color, 3),
        label(x + scale(n) + 10, y + 6, ms(n), 17, ink, 'start', 600)
      );
    }
  });
  chart(
    'workers.svg',
    'Worker reuse on the catalog benchmark',
    350,
    `72 tests · ${catalog.slots} slots · ${catalog.runs.length} trials of 11 rounds · Same time scale in both columns`,
    parts
  );
}
projects();
workers();

function comparison(file, data) {
  const rows = [
    ['CLI startup + run', '72 tests', data.fresh.vitest, data.fresh.clot],
    ['Shared module edit', '72 tests', data.watch.vitest.full, data.watch.clot.full],
    ['Single test file edit', '12 tests', data.watch.vitest.single, data.watch.clot.single],
  ].map(([name, detail, v, c]) => ({ name, detail, v: median(v), c: median(c) }));
  const width = 420 / Math.max(...rows.flatMap((r) => [r.v, r.c]));
  const parts = [key(694, 'Vitest', lilac), key(814, 'Clot shared', mint)];
  rows.forEach(({ name, detail, v, c }, i) => {
    const y = 161 + i * 90;
    parts.push(
      label(32, y - 3, name, 20, ink, 'start', 600),
      label(32, y + 21, detail, 16, muted),
      box(273, y - 21, width * v, 16, lilac, 3),
      box(273, y + 5, width * c, 16, mint, 3),
      label(826, y - 7, ms(v), 18, lilac, 'end', 600),
      label(826, y + 20, ms(c), 18, mint, 'end', 600),
      label(964, y + 8, (v / c).toFixed(2) + '×', 25, ink, 'end', 700)
    );
  });
  chart(
    file,
    'Catalog benchmark · ESM',
    397,
    'Median wall time · 6 slots · Same assertions · Vitest ' + data.vitest + ' with threads',
    parts
  );
}

function targets() {
  const data = require('./results/targets.json');
  const parts = [];
  const headers = [
    ['Project', 32],
    ['Node CLI', 347],
    ['Clot CLI', 500],
    ['Speedup', 640],
    ['Warm round', 811],
    ['Test edit', 965],
  ];
  headers.forEach(([title, x], i) =>
    parts.push(label(x, 144, title, 16, muted, i ? 'end' : 'start', 600))
  );
  data.results.forEach(({ name, tests, runs, warm, changes }, i) => {
    const n = median(runs.map((r) => r.node)),
      c = median(runs.map((r) => r.clot));
    const edit = median(changes.map((r) => r.ms));
    const y = 189 + i * 68;
    parts.push(
      label(32, y, name, 20, ink, 'start', 600),
      label(32, y + 20, tests + ' tests', 15, muted),
      label(347, y + 5, ms(n), 19, lilac, 'end'),
      label(500, y + 5, ms(c), 19, ink, 'end'),
      label(640, y + 5, (n / c).toFixed(2) + '×', 20, n / c >= 2 ? mint : ink, 'end', 700),
      label(811, y + 5, ms(median(warm)), 19, ink, 'end'),
      label(965, y + 5, ms(edit), 19, edit < 50 ? mint : ink, 'end', 600),
      box(32, y + 35, 936, 1, rule)
    );
  });
  parts.push(
    label(
      32,
      472,
      'Speedup compares CLI medians. Warm rounds use Clot’s internal clock. Edits run the affected file in full.',
      16,
      muted
    )
  );
  chart(
    'targets.svg',
    'Shared workers on public test suites',
    496,
    '1,251 tests · 64 files · 6 slots · Precomputed split plans for Marked, Nano ID and Pino',
    parts
  );
}
comparison('compare.svg', require('./results/compare.json'));
comparison('vitest.svg', require('./results/paired/compare-1cbddd5.json'));
targets();

require('./trends.cjs')({ chart, label, box, median, ms, rule, muted, ink, mint, coral, lilac });

function speedComparison() {
  const { workloads, rounds } = require('./results/fast.json');
  const { files, total, samples } = workloads.tiny;
  const runners = [
    ['bun', 'Bun'],
    ['fast', 'Clot'],
    ['uvu', 'uvu'],
    ['nodeShared', 'Node shared'],
    ['mocha', 'Mocha'],
    ['nodeDefault', 'node --test'],
    ['vitestDefault', 'Vitest'],
    ['jest', 'Jest'],
  ];
  const rows = runners
    .map(([key, name]) => ({ key, name, time: median(samples[key]) }))
    .sort((a, b) => a.time - b.time);
  const max = rows.at(-1).time;
  const title = `${total} tests in ${files} files`;
  const parts = [
    label(40, 70, title, 45, ink, 'start', 700),
    label(960, 68, 'Lower is faster', 35, muted, 'end'),
    box(40, 104, 920, 2, rule),
  ];
  for (const [i, { key, name, time }] of rows.entries()) {
    const y = 176 + i * 78;
    const color = key === 'fast' ? mint : key === 'nodeDefault' ? lilac : ink;
    parts.push(
      label(40, y, name, 40, color, 'start', 700),
      box(340, y - 31, (420 * time) / max, 31, color === ink ? muted : color, 3),
      label(960, y, Math.round(time) + ' ms', 43, color, 'end', 700)
    );
  }
  writeChart(
    'speed.svg',
    title,
    152 + rows.length * 78,
    `Median of ${rounds} CLI runs. Node shared disables file isolation. The node --test row uses Node defaults.`,
    parts
  );
}
speedComparison();

function fastComparison() {
  const { workloads, rounds } = require('./results/fast.json');
  const series = [
    ['bun', 'Bun', ink],
    ['fast', 'Clot', mint],
    ['uvu', 'uvu', ink],
    ['mocha', 'Mocha', ink],
    ['nodeDefault', 'node --test', lilac],
    ['vitestDefault', 'Vitest', ink],
    ['jest', 'Jest', ink],
    ['nodeShared', 'Node · shared', lilac],
    ['vitestSingle', 'Vitest · shared', ink],
    ['pool', 'Clot · pool', mint],
    ['isolated', 'Clot · isolated', mint],
    ['node', 'Node · 6 processes', lilac],
    ['vitest', 'Vitest · 6 threads', ink],
  ];
  const columns = [
    ['single', 'One file'],
    ['tiny', 'Tiny assertions'],
    ['catalog', 'Filter and sort'],
  ];
  const max = Math.max(
    ...Object.values(workloads).flatMap((w) => Object.values(w.samples).map(median))
  );
  const parts = [];
  for (const [i, [id, title]] of columns.entries()) {
    const x = 252 + i * 244;
    const w = workloads[id];
    parts.push(
      label(x, 145, title, 20, ink, 'start', 600),
      label(
        x,
        171,
        w.files + ' ' + (w.files === 1 ? 'file' : 'files') + ' · ' + w.total + ' tests',
        16,
        muted
      )
    );
    for (const [j, [runner, name, color]] of series.entries()) {
      const y = 215 + j * 49 + (j >= 7 ? 20 : 0);
      if (!i) parts.push(label(32, y, name, 19, color, 'start', 600));
      const value = median(w.samples[runner]);
      parts.push(
        box(x, y - 12, (value / max) * 130, 12, color, 3),
        label(x + 222, y, ms(value), 18, color, 'end', 600)
      );
    }
  }
  parts.push(box(32, 535, 936, 1, rule));
  chart(
    'fast.svg',
    'Time from launch to exit',
    863,
    `Median of ${rounds} fresh runs · Same assertions · Common scale across all three workloads · Lower is faster`,
    parts
  );
}
fastComparison();

function startupComparison() {
  const { workloads, rounds } = require('./results/startup.json');
  const parts = [box(500, 132, 1, 339, rule)];
  function panel(x, id, heading, rows) {
    const samples = workloads[id].samples;
    const max = Math.max(...rows.map(([key]) => median(samples[key])));
    parts.push(label(x, 154, heading, 21, ink, 'start', 600));
    for (const [i, [key, title, color]] of rows.entries()) {
      const v = median(samples[key]);
      const y = 208 + i * 71;
      parts.push(
        label(x, y, title, 18),
        label(x + 430, y, ms(v), 18, color, 'end', 600),
        box(x, y + 14, 430, 10, rule, 4),
        box(x, y + 14, (430 * v) / max, 10, color, 4)
      );
    }
  }
  panel(32, 'cases', '24 tests in one file', [
    ['shared', 'All shared', mint],
    ['single', 'One isolated test', lilac],
    ['groups', 'Four isolated groups of six', lilac],
    ['individual', 'Every test isolated', coral],
  ]);
  panel(534, 'isolated', '24 files with one test each', [
    ['shared', 'One shared environment', mint],
    ['pool', 'Six reusable workers', lilac],
    ['prewarm', 'Fresh per file · prewarmed', lilac],
    ['stock', 'Fresh per file · on demand', coral],
  ]);
  chart(
    'startup.svg',
    'The cost of isolation',
    496,
    `Median of ${rounds} CLI runs · Up to six active files · Each panel has its own scale · Lower is faster`,
    parts
  );
}
startupComparison();

function latencyComparison() {
  const { rounds, workloads } = require('./results/latency.json');
  const groups = [
    ['single', '12 tests · 1 file'],
    ['tiny', '288 tests · 24 files'],
    ['catalog', '72 catalog queries · 6 files'],
  ];
  const fresh = [
    ['before', 'Clot before', muted],
    ['after', 'Clot after', mint],
    ['bun', 'Bun', lilac],
  ];
  const ready = [
    ['after', 'Clot fresh', muted],
    ['session', 'Clot ready', mint],
    ['bun', 'Bun fresh', lilac],
  ];
  function draw(file, title, series) {
    const parts = [
      label(36, 59, title, 42, ink, 'start', 700),
      label(
        36,
        105,
        `${rounds} runs · Median time in ms · Each group has its own scale`,
        29,
        muted
      ),
    ];
    for (const [index, [id, name]] of groups.entries()) {
      const top = 135 + index * 272;
      const { samples } = workloads[id];
      const max = Math.max(...series.map(([key]) => median(samples[key])));
      parts.push(box(36, top, 928, 2, rule), label(36, top + 50, name, 35, ink, 'start', 600));
      for (const [i, [key, caption, color]] of series.entries()) {
        const y = top + 110 + i * 62;
        const time = median(samples[key]);
        parts.push(
          label(36, y, caption, 36, color, 'start', 600),
          box(294, y - 27, (470 * time) / max, 27, color, 4),
          label(964, y, time.toFixed(2) + ' ms', 36, color, 'end', 600)
        );
      }
    }
    writeChart(file, title, 953, 'Lower is faster. Bars start at zero within each group.', parts);
  }
  draw('launch.svg', 'Fresh CLI launches', fresh);
  draw('session.svg', 'After Node is ready', ready);
}
latencyComparison();

function reuseComparison() {
  const { rounds, workloads } = require('./results/reuse.json');
  const groups = [
    ['single', '12 tests · 1 file'],
    ['tiny', '288 tests · 24 files'],
    ['catalog', '72 catalog queries · 6 files'],
  ];
  const series = [
    ['before', 'Clot before', muted],
    ['serial', 'Clot · 1 isolate', ink],
    ['parallel', 'Clot · 6 isolates', mint],
    ['watch', 'Bun watch', lilac],
    ['bun', 'Bun CLI', ink],
    ['bunPool', 'Bun · 6 workers', ink],
  ];
  const parts = [
    label(36, 60, 'Edit to result', 44, ink, 'start', 700),
    label(36, 108, `${rounds} edits · Median time · Each group has its own scale`, 31, muted),
  ];
  const ready = [
    label(36, 60, 'Wait for the next run', 44, ink, 'start', 700),
    label(36, 108, 'Median delay from result to ready signal', 32, muted),
    label(36, 178, 'Workload', 33, muted),
    label(677, 178, 'Before', 33, muted, 'end'),
    label(962, 178, '6 isolates', 33, mint, 'end', 600),
  ];
  for (const [index, [id, title]] of groups.entries()) {
    const { samples } = workloads[id];
    const max = Math.max(...series.map(([key]) => median(samples[key])));
    const top = 140 + index * 408;
    parts.push(box(36, top, 928, 2, rule), label(36, top + 49, title, 37, ink, 'start', 700));
    for (const [j, [key, name, color]] of series.entries()) {
      const time = median(samples[key]);
      const y = top + 107 + j * 54;
      parts.push(
        label(36, y, name, 35, color, 'start', 600),
        box(352, y - 26, (397 * time) / max, 25, color, 4),
        label(962, y, time.toFixed(2) + ' ms', 36, color, 'end', 600)
      );
    }
    const y = 255 + index * 86;
    ready.push(
      box(36, y - 54, 928, 2, rule),
      label(36, y, ['1 file', '24 files', 'Catalog'][index], 38, ink, 'start', 600),
      label(677, y, median(samples.beforeReady).toFixed(3) + ' ms', 39, ink, 'end', 600),
      label(962, y, median(samples.parallelReady).toFixed(3) + ' ms', 39, mint, 'end', 700)
    );
  }
  const peak = Math.max(...Object.values(workloads).flatMap((w) => w.samples.parallelReady));
  ready.push(
    label(36, 503, `Longest wait during a host restart: ${peak.toFixed(1)} ms`, 31, muted)
  );
  writeChart(
    'reruns.svg',
    'Edit to result',
    1367,
    'Lower is faster. Both Clot sessions are already running.',
    parts
  );
  writeChart(
    'ready.svg',
    'Wait for the next run',
    540,
    'Time to prepare the next request, in milliseconds.',
    ready
  );
}
reuseComparison();

function currentComparison() {
  const { rounds, workloads } = require('./results/current.json');
  const columns = [
    ['single', '12 tests', '1 file'],
    ['tiny', '288 tests', '24 files'],
    ['catalog', '72 queries', '6 files'],
  ];
  const rows = [
    ['serial', 'Clot · 1 isolate', mint, 290],
    ['parallel', 'Clot · 6 isolates', mint, 370],
    ['watch', 'Bun watch', lilac, 450],
    ['cold', 'Clot CLI', mint, 610],
    ['bun', 'Bun CLI', lilac, 690],
    ['bunPool', 'Bun · 6 workers', lilac, 770],
  ];
  const parts = [
    label(36, 62, 'Clot vs Bun', 48, ink, 'start', 700),
    label(963, 58, 'Median milliseconds  ·  Lower is faster', 29, muted, 'end'),
    box(36, 90, 928, 2, rule),
    label(36, 212, 'WARM RERUNS', 26, muted, 'start', 700),
    box(36, 507, 928, 2, rule),
    label(36, 550, 'FRESH PROCESS', 26, muted, 'start', 700),
    box(36, 827, 928, 2, rule),
    label(
      36,
      877,
      `${rounds} edits per row and workload  ·  Each column has its own scale`,
      27,
      muted
    ),
  ];
  for (const [, name, color, y] of rows) parts.push(label(36, y, name, 34, color, 'start', 600));
  columns.forEach(([id, name, files], i) => {
    const x = 368 + i * 215;
    const { samples } = workloads[id];
    const max = Math.max(...rows.map(([key]) => median(samples[key])));
    parts.push(
      label(x + 80, 145, name, 33, ink, 'middle', 700),
      label(x + 80, 183, files, 26, muted, 'middle')
    );
    for (const [key, , color, y] of rows) {
      const time = median(samples[key]);
      parts.push(
        label(x, y, time.toFixed(2), 39, ink, 'start', 700),
        box(x, y + 15, 160, 10, rule, 4),
        box(x, y + 15, (160 * time) / max, 10, color, 4)
      );
    }
  });
  writeChart(
    'clot-vs-bun.svg',
    'Clot vs Bun',
    910,
    'Median time in milliseconds from editing a test to receiving a result. Fresh commands include startup and exit. Warm sessions are already running.',
    parts
  );
}
currentComparison();
