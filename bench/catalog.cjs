'use strict';

// Build a read-only fixture once per module load. Each query still has to
// filter and rank the matching records on every run.
const rows = Array.from({ length: 24000 }, (_, id) => ({
  id,
  key: 'item-' + id.toString(36).padStart(4, '0'),
  score: (id * 8191) % 65537,
}));

function byScore(a, b) {
  return b.score - a.score;
}

function top(group, groups) {
  return rows
    .filter((row) => row.id % groups === group)
    .sort(byScore)
    .slice(0, 10);
}

module.exports = { top };
