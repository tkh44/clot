'use strict';
// Each view uses a common symmetric scale for changes in median elapsed time.
const assert = require('node:assert/strict');
const read = (file) => require('./results/paired/' + file + '.json');
const versions = ['759e6a9', '1cbddd5'];
const cli = ({ name, tests, runs }) => ({
  name,
  quantity: tests.toLocaleString('en-US'),
  ...Object.fromEntries(['node', 'before', 'after'].map((k) => [k, runs.map((r) => r[k])])),
});
module.exports = ({ chart, label, box, median, ms, rule, muted, ink, mint, coral, lilac }) => {
  function plot(file, title, subtitle, groups, footer, quantity = 'Tests') {
    const time = (n) => (n < 100 ? Math.round(n * 100) / 100 + ' ms' : ms(n));
    const rows = groups.flatMap((g) => g.rows);
    const hasNode = rows.every((r) => r.node);
    for (const row of rows) {
      const samples = hasNode ? [row.node, row.before, row.after] : [row.before, row.after];
      for (const times of samples) {
        assert.ok(times.length && times.length === row.before.length, row.name);
        assert.ok(
          times.every((t) => Number.isFinite(t) && t > 0),
          row.name
        );
      }
    }
    const change = (r) => 100 * (median(r.after) / median(r.before) - 1);
    const extent = Math.max(
      5,
      Math.ceil(Math.max(...rows.map((r) => Math.abs(change(r)))) / 5) * 5
    );
    const origin = hasNode ? 762 : 707;
    const span = hasNode ? 118 : 166;
    const parts = [
      label(32, 144, 'Workload', 16, muted, 'start', 600),
      label(278, 144, quantity, 16, muted, 'end', 600),
      label(hasNode ? 490 : 419, 144, 'Before', 16, lilac, 'end', 600),
      label(hasNode ? 601 : 536, 144, 'After', 16, ink, 'end', 600),
      label(origin, 144, 'Change in time', 16, muted, 'middle', 600),
      box(32, 159, 936, 1, rule),
    ];
    if (hasNode) parts.push(label(380, 144, 'Node', 16, muted, 'end', 600));
    let y = 160;
    for (const group of groups) {
      if (group.title) {
        parts.push(
          box(32, y, 936, 38, '#1d242e', 3),
          label(46, y + 25, group.title, 16, ink, 'start', 600)
        );
        y += 38;
      }
      parts.push(box(origin, y, 1, group.rows.length * 54, '#566274'));
      for (const r of group.rows) {
        const delta = change(r);
        const color = Math.abs(delta) < 2 ? muted : delta < 0 ? mint : coral;
        const width = (Math.abs(delta) / extent) * span;
        const tag =
          (delta >= 0.05 ? '+' : delta <= -0.05 ? '−' : '') + Math.abs(delta).toFixed(1) + '%';
        if (hasNode) parts.push(label(380, y + 34, time(median(r.node)), 16, muted, 'end'));
        parts.push(
          label(32, y + 34, r.name, 18, ink, 'start', 600),
          label(278, y + 34, r.quantity, 16, muted, 'end'),
          label(hasNode ? 490 : 419, y + 34, time(median(r.before)), 17, lilac, 'end'),
          label(hasNode ? 601 : 536, y + 34, time(median(r.after)), 17, ink, 'end', 600),
          box(delta < 0 ? origin - width : origin, y + 19, width, 16, color, 3),
          label(966, y + 34, tag, 18, color, 'end', 600),
          box(32, y + 53, 936, 1, rule)
        );
        y += 54;
      }
    }
    parts.push(label(32, y + 34, footer, 16, muted));
    chart(file + '.svg', title, y + 56, subtitle, parts);
  }
  const targets = read('targets').results;
  const projects = [...targets, ...read('large').results];
  for (const project of targets) {
    const { before, after } = project.changes;
    assert.equal(new Set(before.map((e) => e.file)).size, project.files);
    assert.deepEqual(
      before.map((e) => e.file),
      after.map((e) => e.file)
    );
    for (const key of ['fresh', 'whole', 'wide']) {
      const control = read(key).results.find((p) => p.repo === project.repo);
      assert.equal(control.rev, project.rev);
      assert.equal(control.tests, project.tests);
      assert.equal(control.files, project.files);
    }
  }
  const sum = (key) => projects.reduce((total, p) => total + p[key], 0).toLocaleString('en-US');
  const suites = projects.map(cli).sort((a, b) => median(b.before) - median(a.before));
  plot(
    'revisions',
    'Clot shared  ·  CLI wall time',
    sum('tests') +
      ' tests in ' +
      sum('files') +
      ' files   /   Six slots   /   Medians in milliseconds   /   Lower is better',
    [{ rows: suites }],
    '759e6a9 → 1cbddd5   ·   Three suites use split plans. Both GraphQL.js builds use the same discovery patch.'
  );
  const pair = (r, metric) => Object.fromEntries(['before', 'after'].map((k) => [k, metric(r, k)]));
  const watch = targets.map((r) => ({
    name: r.name,
    quantity: String(r.files),
    ...pair(r, (v, k) => v.changes[k].map((e) => e.ms)),
  }));
  watch.push({
    name: 'All file edits',
    quantity: String(watch.flatMap((r) => r.before).length),
    ...pair(watch, (list, k) => list.flatMap((r) => r[k])),
  });
  plot(
    'feedback',
    'Reruns and file edits',
    'Shared workers   /   Six slots   /   Medians in milliseconds   /   Lower is better',
    [
      {
        title: 'Full warm rounds   ·   Eight reruns per project, internal clock',
        rows: targets.map((r) => ({ name: r.name, quantity: String(r.files), ...r.warm })),
      },
      {
        title: 'Watch mode   ·   File write to JSON report, one edit per file, external clock',
        rows: watch,
      },
    ],
    '759e6a9 → 1cbddd5   ·   Warm rounds use the CLI split plans. Edits run a single affected file in full.',
    'Files'
  );
  const make = (name, n, source, pick) => {
    const [before, after] = versions.map((id) => pick(read(source + '-' + id)));
    return { name, quantity: String(n), before, after };
  };
  const cjs = (first) =>
    ['fresh', 'pool', 'embedded'].map((engine) =>
      make(engine, 72, 'catalog', (data) =>
        data.runs.map((r) => (first ? r[engine][0] : median(r[engine].slice(1))))
      )
    );
  plot(
    'catalog-changes',
    'Catalog  ·  Clot before and after',
    'Six files   /   Six slots   /   Medians in milliseconds   /   Lower is better',
    [
      {
        title: 'ES modules   ·   Shared engine, external clock',
        rows: [
          make('CLI run', 72, 'compare', (d) => d.fresh.clot),
          make('Dependency edit', 72, 'compare', (d) => d.watch.clot.full),
          make('Test file edit', 12, 'compare', (d) => d.watch.clot.single),
        ],
      },
      { title: 'CommonJS   ·   First round, internal clock', rows: cjs(true) },
      { title: 'CommonJS   ·   Warm round, internal clock', rows: cjs(false) },
    ],
    '759e6a9 → 1cbddd5   ·   Internal times have millisecond resolution. Small differences may reflect rounding.'
  );
  plot(
    'controls',
    'Concurrency and isolation',
    'CLI wall time   /   Medians in milliseconds   /   Lower is better',
    [
      ['fresh', 'Fresh processes   ·   Six slots'],
      ['whole', 'Shared workers   ·   Six slots, whole files'],
      ['wide', 'Shared workers   ·   Fourteen slots, reviewed splits'],
    ].map(([key, title]) => ({ title, rows: read(key).results.map(cli) })),
    '759e6a9 → 1cbddd5   ·   Node uses the same slot limit in each group. Fastify always runs whole files.'
  );
};
